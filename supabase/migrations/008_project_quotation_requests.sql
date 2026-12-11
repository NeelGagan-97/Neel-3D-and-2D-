-- ============================================================================
-- Blue Space Contractor Quotation Requests (Additive Migration 008)
-- ============================================================================
-- Scope & Safety Guarantees:
--   - Strictly additive and idempotent.
--   - Preserves ALL existing tables, columns, triggers, RPCs, RLS policies,
--     table grants, and supabase_realtime publication members untouched.
--   - Does NOT modify user_projects, project_versions, project_attachments,
--     employee_profiles, catalogue_*, or auth.users.
--
-- Creates:
--   1. public.is_approved_employee()                          (non-recursive RBAC helper)
--   2. public.project_quotation_ref_seq                       (owner-only monotonic sequence)
--   3. public.generate_project_quote_ref_code()               (owner-only BSQ-YYYYMMDD-XXXXXX generator)
--   4. public.project_quotation_requests                      (immutable BOQ quotation ledger)
--   5. public.guard_project_quotation_request_mutations()     (SECURITY DEFINER immutability & workflow trigger)
--   6. public.project_quotation_requests_touch_updated_at()   (updated_at timestamp trigger)
--   7. Strict RLS policies, least-privilege grants, indexes, ownership/privilege
--      verification assertions, and additive Realtime publication entry
--
-- Canonical Workflow Statuses:
--   'SUBMITTED' | 'IN_REVIEW' | 'QUOTED' | 'CANCELLED'
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- STEP 0: Pre-flight Dependency Verification (Read-Only Guards)
--   Aborts cleanly without partial state if any prerequisite table, column,
--   RBAC helper, or Realtime publication is missing.
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_proc record;
  v_missing_cols text[];
BEGIN
  IF to_regclass('public.user_projects') IS NULL THEN
    RAISE EXCEPTION 'Migration 008 aborted: required table public.user_projects does not exist.';
  END IF;

  IF to_regclass('public.employee_profiles') IS NULL THEN
    RAISE EXCEPTION 'Migration 008 aborted: required table public.employee_profiles does not exist.';
  END IF;

  IF to_regclass('auth.users') IS NULL THEN
    RAISE EXCEPTION 'Migration 008 aborted: required table auth.users does not exist.';
  END IF;

  SELECT array_agg(req.col ORDER BY req.col)
  INTO v_missing_cols
  FROM unnest(ARRAY['id', 'owner_user_id', 'deleted_at']) AS req(col)
  WHERE NOT EXISTS (
    SELECT 1
    FROM pg_attribute a
    WHERE a.attrelid = 'public.user_projects'::regclass
      AND a.attname = req.col
      AND a.attnum > 0
      AND NOT a.attisdropped
  );

  IF v_missing_cols IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 008 aborted: public.user_projects is missing required column(s): %.',
      v_missing_cols;
  END IF;

  SELECT array_agg(req.col ORDER BY req.col)
  INTO v_missing_cols
  FROM unnest(ARRAY['auth_user_id', 'role', 'account_status']) AS req(col)
  WHERE NOT EXISTS (
    SELECT 1
    FROM pg_attribute a
    WHERE a.attrelid = 'public.employee_profiles'::regclass
      AND a.attname = req.col
      AND a.attnum > 0
      AND NOT a.attisdropped
  );

  IF v_missing_cols IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 008 aborted: public.employee_profiles is missing required column(s): %.',
      v_missing_cols;
  END IF;

  SELECT p.oid, p.prosecdef, pg_get_function_result(p.oid) AS return_type
  INTO v_proc
  FROM pg_proc p
  WHERE p.oid = to_regprocedure('public.is_approved_admin()');

  IF v_proc.oid IS NULL OR v_proc.prosecdef IS DISTINCT FROM true OR v_proc.return_type <> 'boolean' THEN
    RAISE EXCEPTION 'Migration 008 aborted: required SECURITY DEFINER boolean helper public.is_approved_admin() was not found or is incompatible.';
  END IF;

  IF NOT has_table_privilege('authenticated', 'public.user_projects', 'SELECT') THEN
    RAISE EXCEPTION 'Migration 008 aborted: role authenticated lacks SELECT privilege on public.user_projects required for RLS project ownership checks.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'user_projects'
      AND cmd IN ('SELECT', 'ALL')
      AND ('authenticated' = ANY(roles) OR 'public' = ANY(roles))
      AND coalesce(qual, '') ILIKE '%is_approved_admin%'
  ) THEN
    RAISE EXCEPTION 'Migration 008 aborted: expected a SELECT RLS policy on public.user_projects allowing approved admins (is_approved_admin()) to inspect target projects.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    RAISE EXCEPTION 'Migration 008 aborted: required publication "supabase_realtime" does not exist.';
  END IF;
END
$$;

-- ----------------------------------------------------------------------------
-- STEP 1: Non-recursive SECURITY DEFINER Approved User Helper
--   Returns TRUE only when auth.uid() maps to an APPROVED employee_profiles
--   record (role IN ('EMPLOYEE', 'ADMIN', 'SUPER_ADMIN')).
--   Returns FALSE for PENDING, REJECTED, SUSPENDED, unprofiled, or anonymous callers.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_approved_employee()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.employee_profiles ep
    WHERE ep.auth_user_id = auth.uid()
      AND ep.account_status = 'APPROVED'
      AND ep.role IN ('EMPLOYEE', 'ADMIN', 'SUPER_ADMIN')
  );
$$;

REVOKE ALL ON FUNCTION public.is_approved_employee() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.is_approved_employee() TO authenticated;

-- ----------------------------------------------------------------------------
-- STEP 2: Collision-Safe Quotation Reference Code Generator (Owner-Only)
--   Uses a dedicated monotonic PostgreSQL sequence (atomic & lock-free across
--   concurrent transactions) to generate BSQ-YYYYMMDD-XXXXXX codes (expanding
--   naturally to 7+ digits past 999,999 with zero lpad truncation).
--
--   Privilege Boundary:
--     - PUBLIC, anon, authenticated, and service_role have ZERO privileges on
--       both the sequence and the generator function.
--     - Authenticated clients CANNOT call generate_project_quote_ref_code()
--       directly via RPC or advance the sequence.
--     - The SECURITY DEFINER trigger guard_project_quotation_request_mutations()
--       shares the exact same owner and invokes generate_project_quote_ref_code()
--       internally using the owner's privileges.
-- ----------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS public.project_quotation_ref_seq
  AS bigint
  START WITH 1
  INCREMENT BY 1
  MINVALUE 1
  NO MAXVALUE
  CACHE 1
  NO CYCLE;

REVOKE ALL ON SEQUENCE public.project_quotation_ref_seq
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.generate_project_quote_ref_code()
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_seq bigint;
  v_seq_str text;
BEGIN
  v_seq := nextval('public.project_quotation_ref_seq');
  v_seq_str := CASE
    WHEN v_seq < 1000000 THEN lpad(v_seq::text, 6, '0')
    ELSE v_seq::text
  END;
  RETURN 'BSQ-' || to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDD') || '-' || v_seq_str;
END;
$$;

REVOKE ALL ON FUNCTION public.generate_project_quote_ref_code()
  FROM PUBLIC, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- STEP 3: public.project_quotation_requests Table
--   Stores immutable contractor quotation requests linked to cloud projects.
--   - owner_user_id matches the project owner in public.user_projects.
--   - requested_by_user_id records the authenticated submitter (ON DELETE SET NULL
--     so future Auth Admin user deletion is never blocked by historical quotes;
--     enforced NOT NULL on insert via RLS + trigger).
--   - UNIQUE(project_id, idempotency_key) prevents duplicate submissions on retries.
--   - Status values are strictly: SUBMITTED, IN_REVIEW, QUOTED, CANCELLED.
--   - boq_snapshot JSONB is immutable once submitted.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.project_quotation_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quote_ref_code text NOT NULL DEFAULT ''
    CONSTRAINT project_quotation_requests_quote_ref_code_key UNIQUE
    CONSTRAINT project_quotation_requests_quote_ref_code_len_chk CHECK (char_length(btrim(quote_ref_code)) BETWEEN 4 AND 64),

  project_id uuid NOT NULL
    REFERENCES public.user_projects(id) ON DELETE CASCADE,
  owner_user_id uuid NOT NULL
    REFERENCES auth.users(id) ON DELETE CASCADE,
  requested_by_user_id uuid
    REFERENCES auth.users(id) ON DELETE SET NULL,

  idempotency_key text NOT NULL
    CONSTRAINT project_quotation_requests_idempotency_key_len_chk CHECK (char_length(btrim(idempotency_key)) BETWEEN 8 AND 128),

  status text NOT NULL DEFAULT 'SUBMITTED'
    CONSTRAINT project_quotation_requests_status_chk CHECK (status IN ('SUBMITTED', 'IN_REVIEW', 'QUOTED', 'CANCELLED')),
  status_updated_at timestamptz,
  status_updated_by uuid
    REFERENCES auth.users(id) ON DELETE SET NULL,
  admin_notes text NOT NULL DEFAULT ''
    CONSTRAINT project_quotation_requests_admin_notes_len_chk CHECK (char_length(admin_notes) <= 2000),

  -- Customer contact fields (phone optional for future extensibility)
  client_name text NOT NULL
    CONSTRAINT project_quotation_requests_client_name_len_chk CHECK (char_length(btrim(client_name)) BETWEEN 2 AND 120),
  client_email text NOT NULL
    CONSTRAINT project_quotation_requests_client_email_chk CHECK (
      char_length(btrim(client_email)) BETWEEN 5 AND 254
      AND btrim(client_email) ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'
    ),
  client_city text NOT NULL
    CONSTRAINT project_quotation_requests_client_city_len_chk CHECK (char_length(btrim(client_city)) BETWEEN 2 AND 120),
  client_phone text
    CONSTRAINT project_quotation_requests_client_phone_len_chk CHECK (
      client_phone IS NULL OR char_length(btrim(client_phone)) BETWEEN 7 AND 30
    ),
  notes text NOT NULL DEFAULT ''
    CONSTRAINT project_quotation_requests_notes_len_chk CHECK (char_length(notes) <= 2000),

  -- Project metadata snapshots at submission time
  project_name_snapshot text NOT NULL
    CONSTRAINT project_quotation_requests_project_name_len_chk CHECK (char_length(btrim(project_name_snapshot)) BETWEEN 1 AND 200),
  project_ref_code_snapshot text NOT NULL DEFAULT ''
    CONSTRAINT project_quotation_requests_project_ref_len_chk CHECK (char_length(project_ref_code_snapshot) <= 100),
  project_version_snapshot integer NOT NULL
    CONSTRAINT project_quotation_requests_project_version_chk CHECK (project_version_snapshot >= 1),

  -- Wire allowance & effective BOQ financial/load totals at submission time
  wire_allowance_pct numeric(5,2) NOT NULL DEFAULT 10.00
    CONSTRAINT project_quotation_requests_wire_allowance_chk CHECK (wire_allowance_pct >= 0 AND wire_allowance_pct <= 50),
  total_points integer NOT NULL DEFAULT 0
    CONSTRAINT project_quotation_requests_total_points_chk CHECK (total_points >= 0),
  connected_load_kw numeric(12,2) NOT NULL DEFAULT 0
    CONSTRAINT project_quotation_requests_connected_load_chk CHECK (connected_load_kw >= 0),
  estimated_cost_inr numeric(14,2) NOT NULL DEFAULT 0
    CONSTRAINT project_quotation_requests_estimated_cost_chk CHECK (estimated_cost_inr >= 0),
  configured_gst_inr numeric(14,2) NOT NULL DEFAULT 0
    CONSTRAINT project_quotation_requests_configured_gst_chk CHECK (configured_gst_inr >= 0),
  grand_total_inr numeric(14,2) NOT NULL DEFAULT 0
    CONSTRAINT project_quotation_requests_grand_total_chk CHECK (grand_total_inr >= 0),

  -- Immutable effective BOQ & wire consumption snapshot (capped at 2 MB)
  boq_snapshot jsonb NOT NULL
    CONSTRAINT project_quotation_requests_boq_snapshot_chk CHECK (
      jsonb_typeof(boq_snapshot) = 'object'
      AND octet_length(boq_snapshot::text) <= 2097152
    ),

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT project_quotation_requests_project_idempotency_key UNIQUE (project_id, idempotency_key),
  CONSTRAINT project_quotation_requests_grand_total_consistent_chk CHECK (
    abs(grand_total_inr - (estimated_cost_inr + configured_gst_inr)) <= 0.05
  )
);

-- ----------------------------------------------------------------------------
-- STEP 4: Indexes
-- ----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_project_quotation_requests_project_created
  ON public.project_quotation_requests (project_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_project_quotation_requests_owner_created
  ON public.project_quotation_requests (owner_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_project_quotation_requests_status_created
  ON public.project_quotation_requests (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_project_quotation_requests_requested_by
  ON public.project_quotation_requests (requested_by_user_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- STEP 5: Immutability, Normalization, Ownership & Timestamp Triggers
--   Execution order is deterministic by alphabetical trigger name:
--     1. trg_01_guard_project_quotation_request_mutations
--     2. trg_02_project_quotation_requests_touch_updated_at
--
--   trg_01 runs SECURITY DEFINER as its owner, allowing it to call owner-only
--   public.generate_project_quote_ref_code() during INSERT without granting
--   EXECUTE or sequence access to authenticated, anon, PUBLIC, or service_role.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_project_quotation_request_mutations()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_project_owner uuid;
  v_project_deleted_at timestamptz;
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Normalize contact & idempotency inputs
    NEW.idempotency_key := btrim(coalesce(NEW.idempotency_key, ''));
    NEW.client_name := btrim(coalesce(NEW.client_name, ''));
    NEW.client_email := lower(btrim(coalesce(NEW.client_email, '')));
    NEW.client_city := btrim(coalesce(NEW.client_city, ''));
    NEW.client_phone := nullif(btrim(coalesce(NEW.client_phone, '')), '');
    NEW.notes := btrim(coalesce(NEW.notes, ''));
    NEW.project_name_snapshot := btrim(coalesce(NEW.project_name_snapshot, ''));
    NEW.project_ref_code_snapshot := btrim(coalesce(NEW.project_ref_code_snapshot, ''));

    -- Verify target project exists, is active (not soft-deleted), and owner_user_id matches
    SELECT p.owner_user_id, p.deleted_at
    INTO v_project_owner, v_project_deleted_at
    FROM public.user_projects p
    WHERE p.id = NEW.project_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Target project not found for quotation request.'
        USING ERRCODE = '23503';
    END IF;

    IF v_project_deleted_at IS NOT NULL THEN
      RAISE EXCEPTION 'Cannot submit a quotation request for a deleted project.'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.owner_user_id IS DISTINCT FROM v_project_owner THEN
      RAISE EXCEPTION 'Quotation owner_user_id must match the target project owner.'
        USING ERRCODE = '42501';
    END IF;

    -- Always generate a collision-safe quote_ref_code via owner-only generator
    -- for authenticated callers (and whenever omitted/blank in trusted SQL operations)
    IF v_uid IS NOT NULL OR NEW.quote_ref_code IS NULL OR btrim(NEW.quote_ref_code) = '' THEN
      NEW.quote_ref_code := public.generate_project_quote_ref_code();
    ELSE
      NEW.quote_ref_code := btrim(NEW.quote_ref_code);
    END IF;

    -- Enforce initial workflow fields & requester identity on authenticated inserts
    IF v_uid IS NOT NULL THEN
      IF NOT public.is_approved_employee() THEN
        RAISE EXCEPTION 'Forbidden: Approved account status is required to submit quotation requests.'
          USING ERRCODE = '42501';
      END IF;

      IF NEW.requested_by_user_id IS DISTINCT FROM v_uid THEN
        RAISE EXCEPTION 'Forbidden: requested_by_user_id must match the authenticated user.'
          USING ERRCODE = '42501';
      END IF;

      IF v_project_owner IS DISTINCT FROM v_uid AND NOT public.is_approved_admin() THEN
        RAISE EXCEPTION 'Forbidden: Employees can submit quotation requests only for projects they own.'
          USING ERRCODE = '42501';
      END IF;

      IF NEW.status IS DISTINCT FROM 'SUBMITTED'
         OR NEW.status_updated_at IS NOT NULL
         OR NEW.status_updated_by IS NOT NULL
         OR btrim(coalesce(NEW.admin_notes, '')) <> ''
      THEN
        RAISE EXCEPTION 'Forbidden: New quotation requests must start in SUBMITTED status without admin workflow metadata.'
          USING ERRCODE = '42501';
      END IF;

      NEW.admin_notes := '';
    ELSE
      IF NEW.requested_by_user_id IS NULL THEN
        RAISE EXCEPTION 'requested_by_user_id is required on quotation request creation.'
          USING ERRCODE = '23502';
      END IF;
    END IF;

    NEW.created_at := now();
    NEW.updated_at := NEW.created_at;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    -- Only approved admins (or trusted SQL/FK-cascade operations where auth.uid() IS NULL) may update
    IF v_uid IS NOT NULL AND NOT public.is_approved_admin() THEN
      RAISE EXCEPTION 'Forbidden: Only approved administrators may update quotation request status.'
        USING ERRCODE = '42501';
    END IF;

    -- Allow PostgreSQL ON DELETE SET NULL FK cascades on requested_by_user_id only when
    -- auth.uid() IS NULL and the previously referenced auth.users record has been deleted.
    IF NEW.requested_by_user_id IS DISTINCT FROM OLD.requested_by_user_id THEN
      IF NOT (
        v_uid IS NULL
        AND OLD.requested_by_user_id IS NOT NULL
        AND NEW.requested_by_user_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = OLD.requested_by_user_id)
      ) THEN
        RAISE EXCEPTION 'Submitted quotation details and BOQ snapshot are immutable and cannot be modified.'
          USING ERRCODE = '42501';
      END IF;
    END IF;

    -- Strictly enforce immutability of submitted quotation identity, contact, project, totals, and BOQ snapshot
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.quote_ref_code IS DISTINCT FROM OLD.quote_ref_code
       OR NEW.project_id IS DISTINCT FROM OLD.project_id
       OR NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id
       OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
       OR NEW.client_name IS DISTINCT FROM OLD.client_name
       OR NEW.client_email IS DISTINCT FROM OLD.client_email
       OR NEW.client_city IS DISTINCT FROM OLD.client_city
       OR NEW.client_phone IS DISTINCT FROM OLD.client_phone
       OR NEW.notes IS DISTINCT FROM OLD.notes
       OR NEW.project_name_snapshot IS DISTINCT FROM OLD.project_name_snapshot
       OR NEW.project_ref_code_snapshot IS DISTINCT FROM OLD.project_ref_code_snapshot
       OR NEW.project_version_snapshot IS DISTINCT FROM OLD.project_version_snapshot
       OR NEW.wire_allowance_pct IS DISTINCT FROM OLD.wire_allowance_pct
       OR NEW.total_points IS DISTINCT FROM OLD.total_points
       OR NEW.connected_load_kw IS DISTINCT FROM OLD.connected_load_kw
       OR NEW.estimated_cost_inr IS DISTINCT FROM OLD.estimated_cost_inr
       OR NEW.configured_gst_inr IS DISTINCT FROM OLD.configured_gst_inr
       OR NEW.grand_total_inr IS DISTINCT FROM OLD.grand_total_inr
       OR NEW.boq_snapshot IS DISTINCT FROM OLD.boq_snapshot
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
    THEN
      RAISE EXCEPTION 'Submitted quotation details and BOQ snapshot are immutable and cannot be modified.'
        USING ERRCODE = '42501';
    END IF;

    NEW.admin_notes := btrim(coalesce(NEW.admin_notes, ''));

    IF NEW.status IS DISTINCT FROM OLD.status THEN
      NEW.status_updated_at := now();
      NEW.status_updated_by := coalesce(v_uid, NEW.status_updated_by);
    ELSE
      NEW.status_updated_at := OLD.status_updated_at;
      -- Preserve NULL when an internal ON DELETE SET NULL FK cascade clears a deleted admin's ID
      IF v_uid IS NULL
         AND OLD.status_updated_by IS NOT NULL
         AND NEW.status_updated_by IS NULL
         AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = OLD.status_updated_by)
      THEN
        NEW.status_updated_by := NULL;
      ELSE
        NEW.status_updated_by := OLD.status_updated_by;
      END IF;
    END IF;

    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_project_quotation_request_mutations()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.project_quotation_requests_touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.project_quotation_requests_touch_updated_at()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_01_guard_project_quotation_request_mutations ON public.project_quotation_requests;
CREATE TRIGGER trg_01_guard_project_quotation_request_mutations
  BEFORE INSERT OR UPDATE ON public.project_quotation_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_project_quotation_request_mutations();

DROP TRIGGER IF EXISTS trg_02_project_quotation_requests_touch_updated_at ON public.project_quotation_requests;
CREATE TRIGGER trg_02_project_quotation_requests_touch_updated_at
  BEFORE UPDATE ON public.project_quotation_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.project_quotation_requests_touch_updated_at();

-- ----------------------------------------------------------------------------
-- STEP 6: Least-Privilege Table & Column Grants
--   - PUBLIC and anon: NO privileges at all.
--   - authenticated: SELECT, INSERT, and column-scoped UPDATE (status, admin_notes)
--     ONLY (zero DELETE; zero UPDATE on immutable snapshot/contact/totals columns).
--     Row-level authorization further restricts UPDATE strictly to approved admins.
--   - service_role: READ-ONLY (SELECT) solely for server-side schema/health
--     readiness checks (e.g., /api/projects/cloud-status). All quotation writes
--     use caller-scoped authenticated JWT clients under RLS, so INSERT, UPDATE,
--     and DELETE are intentionally NOT granted to service_role.
-- ----------------------------------------------------------------------------
REVOKE ALL ON TABLE public.project_quotation_requests
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.project_quotation_requests TO authenticated;
GRANT UPDATE (status, admin_notes) ON TABLE public.project_quotation_requests TO authenticated;
GRANT SELECT ON TABLE public.project_quotation_requests TO service_role;

-- ----------------------------------------------------------------------------
-- STEP 7: Strict Row Level Security (RLS) Policies
-- ----------------------------------------------------------------------------
ALTER TABLE public.project_quotation_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_quotation_requests FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Approved owners and admins can select project_quotation_requests"
  ON public.project_quotation_requests;
CREATE POLICY "Approved owners and admins can select project_quotation_requests"
  ON public.project_quotation_requests
  FOR SELECT
  TO authenticated
  USING (
    public.is_approved_admin()
    OR (
      public.is_approved_employee()
      AND owner_user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Approved owners and admins can insert project_quotation_requests"
  ON public.project_quotation_requests;
CREATE POLICY "Approved owners and admins can insert project_quotation_requests"
  ON public.project_quotation_requests
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_approved_employee()
    AND requested_by_user_id = auth.uid()
    AND status = 'SUBMITTED'
    AND status_updated_at IS NULL
    AND status_updated_by IS NULL
    AND admin_notes = ''
    AND EXISTS (
      SELECT 1
      FROM public.user_projects p
      WHERE p.id = project_quotation_requests.project_id
        AND p.deleted_at IS NULL
        AND p.owner_user_id = project_quotation_requests.owner_user_id
        AND (
          p.owner_user_id = auth.uid()
          OR public.is_approved_admin()
        )
    )
  );

DROP POLICY IF EXISTS "Approved admins can update project_quotation_requests status"
  ON public.project_quotation_requests;
CREATE POLICY "Approved admins can update project_quotation_requests status"
  ON public.project_quotation_requests
  FOR UPDATE
  TO authenticated
  USING (public.is_approved_admin())
  WITH CHECK (public.is_approved_admin());

-- Intentionally NO DELETE policy for authenticated users (and no DELETE grant).

-- ----------------------------------------------------------------------------
-- STEP 8: Explicit Function Owner, Sequence, Function & Table Privilege Audit
--   Verifies inside the transaction that:
--     1. Sequence, generator function, and SECURITY DEFINER trigger share the
--        exact same owner and that owner holds EXECUTE + USAGE privileges.
--     2. PUBLIC (inspected properly via aclexplode() with grantee OID 0, plus
--        non-NULL proacl check for functions) has NO EXECUTE on the generator,
--        NO USAGE/SELECT/UPDATE on the sequence, and NO privileges on the table.
--     3. anon, authenticated, and service_role CANNOT directly call
--        generate_project_quote_ref_code() or touch project_quotation_ref_seq.
--     4. authenticated has column-scoped UPDATE only on (status, admin_notes)
--        and NO DELETE privilege; service_role has SELECT only (no writes).
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_seq_oid oid;
  v_seq_owner_oid oid;
  v_seq_acl aclitem[];
  v_gen_oid oid;
  v_gen_owner_oid oid;
  v_gen_secdef boolean;
  v_gen_acl aclitem[];
  v_trig_oid oid;
  v_trig_owner_oid oid;
  v_trig_secdef boolean;
  v_tbl_acl aclitem[];
BEGIN
  SELECT c.oid, c.relowner, c.relacl
  INTO v_seq_oid, v_seq_owner_oid, v_seq_acl
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = 'project_quotation_ref_seq'
    AND c.relkind = 'S';

  SELECT p.oid, p.proowner, p.prosecdef, p.proacl
  INTO v_gen_oid, v_gen_owner_oid, v_gen_secdef, v_gen_acl
  FROM pg_proc p
  WHERE p.oid = to_regprocedure('public.generate_project_quote_ref_code()');

  SELECT p.oid, p.proowner, p.prosecdef
  INTO v_trig_oid, v_trig_owner_oid, v_trig_secdef
  FROM pg_proc p
  WHERE p.oid = to_regprocedure('public.guard_project_quotation_request_mutations()');

  SELECT c.relacl
  INTO v_tbl_acl
  FROM pg_class c
  WHERE c.oid = 'public.project_quotation_requests'::regclass;

  IF v_seq_oid IS NULL OR v_gen_oid IS NULL OR v_trig_oid IS NULL THEN
    RAISE EXCEPTION 'Migration 008 aborted: sequence, generator function, or trigger function missing during verification.';
  END IF;

  IF v_gen_secdef IS DISTINCT FROM true OR v_trig_secdef IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Migration 008 aborted: both generate_project_quote_ref_code() and guard_project_quotation_request_mutations() must be SECURITY DEFINER.';
  END IF;

  IF v_seq_owner_oid IS DISTINCT FROM v_gen_owner_oid OR v_gen_owner_oid IS DISTINCT FROM v_trig_owner_oid THEN
    RAISE EXCEPTION 'Migration 008 aborted: owner mismatch across sequence (%), generator (%), and trigger (%).',
      pg_get_userbyid(v_seq_owner_oid), pg_get_userbyid(v_gen_owner_oid), pg_get_userbyid(v_trig_owner_oid);
  END IF;

  IF NOT has_function_privilege(v_trig_owner_oid, v_gen_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'Migration 008 aborted: trigger owner (%) lacks EXECUTE privilege on public.generate_project_quote_ref_code().',
      pg_get_userbyid(v_trig_owner_oid);
  END IF;

  IF NOT has_sequence_privilege(v_gen_owner_oid, v_seq_oid, 'USAGE') THEN
    RAISE EXCEPTION 'Migration 008 aborted: generator owner (%) lacks USAGE privilege on public.project_quotation_ref_seq.',
      pg_get_userbyid(v_gen_owner_oid);
  END IF;

  -- Verify PUBLIC (grantee OID 0) has NO EXECUTE on generate_project_quote_ref_code().
  -- Note: proacl IS NULL on a PostgreSQL function means default PUBLIC EXECUTE is still active.
  IF v_gen_acl IS NULL
     OR EXISTS (
       SELECT 1
       FROM aclexplode(v_gen_acl) a
       WHERE a.grantee = 0
         AND a.privilege_type = 'EXECUTE'
     )
  THEN
    RAISE EXCEPTION 'Migration 008 aborted: PUBLIC (grantee OID 0) must have no EXECUTE privilege on public.generate_project_quote_ref_code().';
  END IF;

  -- Verify anon, authenticated, and service_role have NO direct EXECUTE on generate_project_quote_ref_code().
  IF has_function_privilege('anon', v_gen_oid, 'EXECUTE')
     OR has_function_privilege('authenticated', v_gen_oid, 'EXECUTE')
     OR has_function_privilege('service_role', v_gen_oid, 'EXECUTE')
  THEN
    RAISE EXCEPTION 'Migration 008 aborted: direct EXECUTE on public.generate_project_quote_ref_code() must remain revoked from anon, authenticated, and service_role.';
  END IF;

  -- Verify PUBLIC (grantee OID 0) has NO USAGE, SELECT, or UPDATE on project_quotation_ref_seq.
  IF EXISTS (
    SELECT 1
    FROM aclexplode(coalesce(v_seq_acl, ARRAY[]::aclitem[])) a
    WHERE a.grantee = 0
      AND a.privilege_type IN ('USAGE', 'SELECT', 'UPDATE')
  ) THEN
    RAISE EXCEPTION 'Migration 008 aborted: PUBLIC (grantee OID 0) must have no USAGE, SELECT, or UPDATE privilege on public.project_quotation_ref_seq.';
  END IF;

  -- Verify anon, authenticated, and service_role have NO USAGE, SELECT, or UPDATE on project_quotation_ref_seq.
  IF has_sequence_privilege('anon', v_seq_oid, 'USAGE')
     OR has_sequence_privilege('anon', v_seq_oid, 'SELECT')
     OR has_sequence_privilege('anon', v_seq_oid, 'UPDATE')
     OR has_sequence_privilege('authenticated', v_seq_oid, 'USAGE')
     OR has_sequence_privilege('authenticated', v_seq_oid, 'SELECT')
     OR has_sequence_privilege('authenticated', v_seq_oid, 'UPDATE')
     OR has_sequence_privilege('service_role', v_seq_oid, 'USAGE')
     OR has_sequence_privilege('service_role', v_seq_oid, 'SELECT')
     OR has_sequence_privilege('service_role', v_seq_oid, 'UPDATE')
  THEN
    RAISE EXCEPTION 'Migration 008 aborted: direct sequence privileges on public.project_quotation_ref_seq must remain revoked from anon, authenticated, and service_role.';
  END IF;

  -- Verify PUBLIC (grantee OID 0) has NO privileges on public.project_quotation_requests.
  IF EXISTS (
    SELECT 1
    FROM aclexplode(coalesce(v_tbl_acl, ARRAY[]::aclitem[])) a
    WHERE a.grantee = 0
  ) THEN
    RAISE EXCEPTION 'Migration 008 aborted: PUBLIC (grantee OID 0) must have no privileges on public.project_quotation_requests.';
  END IF;

  IF has_table_privilege('anon', 'public.project_quotation_requests', 'SELECT')
     OR has_table_privilege('anon', 'public.project_quotation_requests', 'INSERT')
     OR has_table_privilege('anon', 'public.project_quotation_requests', 'UPDATE')
     OR has_table_privilege('anon', 'public.project_quotation_requests', 'DELETE')
     OR has_table_privilege('authenticated', 'public.project_quotation_requests', 'DELETE')
     OR has_table_privilege('service_role', 'public.project_quotation_requests', 'INSERT')
     OR has_table_privilege('service_role', 'public.project_quotation_requests', 'UPDATE')
     OR has_table_privilege('service_role', 'public.project_quotation_requests', 'DELETE')
  THEN
    RAISE EXCEPTION 'Migration 008 aborted: table grant least-privilege verification failed on public.project_quotation_requests.';
  END IF;

  IF NOT has_column_privilege('authenticated', 'public.project_quotation_requests', 'status', 'UPDATE')
     OR NOT has_column_privilege('authenticated', 'public.project_quotation_requests', 'admin_notes', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.project_quotation_requests', 'boq_snapshot', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.project_quotation_requests', 'quote_ref_code', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.project_quotation_requests', 'estimated_cost_inr', 'UPDATE')
  THEN
    RAISE EXCEPTION 'Migration 008 aborted: column-level UPDATE grant verification failed on public.project_quotation_requests.';
  END IF;

  RAISE NOTICE 'Blue Space Migration 008: Verified unified owner (%) and strict least-privilege grants across sequence, generator, trigger, and table.',
    pg_get_userbyid(v_trig_owner_oid);
END
$$;

-- ----------------------------------------------------------------------------
-- STEP 9: Additive Supabase Realtime Publication Configuration
--   Preserves ALL pre-existing supabase_realtime publication members untouched
--   and idempotently adds public.project_quotation_requests with REPLICA IDENTITY FULL.
-- ----------------------------------------------------------------------------
ALTER TABLE public.project_quotation_requests REPLICA IDENTITY FULL;

DO $$
DECLARE
  v_existing_pub_tables text[] := ARRAY[]::text[];
  v_final_pub_tables text[] := ARRAY[]::text[];
BEGIN
  SELECT coalesce(
    array_agg(schemaname || '.' || tablename ORDER BY schemaname, tablename),
    ARRAY[]::text[]
  )
  INTO v_existing_pub_tables
  FROM pg_publication_tables
  WHERE pubname = 'supabase_realtime';

  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'project_quotation_requests'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.project_quotation_requests;
  END IF;

  SELECT coalesce(
    array_agg(schemaname || '.' || tablename ORDER BY schemaname, tablename),
    ARRAY[]::text[]
  )
  INTO v_final_pub_tables
  FROM pg_publication_tables
  WHERE pubname = 'supabase_realtime';

  IF NOT (v_existing_pub_tables <@ v_final_pub_tables) THEN
    RAISE EXCEPTION 'Migration 008 aborted: one or more pre-existing supabase_realtime members were not preserved (before=%, after=%).',
      v_existing_pub_tables, v_final_pub_tables;
  END IF;

  IF NOT ('public.project_quotation_requests' = ANY(v_final_pub_tables)) THEN
    RAISE EXCEPTION 'Migration 008 aborted: failed to register public.project_quotation_requests in supabase_realtime (members=%).',
      v_final_pub_tables;
  END IF;
END
$$;

COMMIT;
