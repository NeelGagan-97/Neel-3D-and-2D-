-- ============================================================================
-- BlueSpace Migration 009: Approved-Employee RLS Hardening & Live Revocation
-- ============================================================================
-- PURPOSE:
--   1. Require an APPROVED employee profile (`public.is_approved_employee()`)
--      for direct Supabase access to protected workspace tables and storage:
--        - public.user_projects
--        - public.project_versions (preserving append-only: NO UPDATE grant/policy)
--        - public.project_attachments
--        - storage.objects (bucket: project-assets)
--        - public.catalogue_manufacturers (SELECT)
--        - public.catalogue_products (SELECT)
--        - public.catalogue_import_jobs (ADMIN-only, FORCE RLS)
--   2. Block PENDING, REJECTED, SUSPENDED, profile-missing authenticated users,
--      and anonymous visitors from reading or mutating workspace records via
--      direct PostgREST or Storage API calls.
--   3. Preserve full existing functionality for APPROVED EMPLOYEE, ADMIN, and
--      SUPER_ADMIN accounts, preserve `public.is_approved_admin()` untouched,
--      preserve public read and admin-only writes on `catalogue-images`,
--      preserve admin-only catalogue writes, and preserve append-only
--      immutability on `public.project_versions`.
--   4. Idempotently add `public.employee_profiles` to `supabase_realtime`
--      with REPLICA IDENTITY FULL while preserving all existing publication
--      members and keeping existing self-SELECT RLS (`auth.uid() = auth_user_id`)
--      strictly intact so live suspensions, rejections, deletions, and role
--      changes revoke active UI sessions immediately.
--
-- SAFETY NOTES:
--   - Transactional (BEGIN / COMMIT), additive, and idempotent.
--   - Does not drop tables, columns, triggers, RPCs, or user data.
--   - Does not replace or weaken `public.is_approved_admin()` or Super Admin
--     protection triggers.
--   - Does NOT add subscriptions, tiers, or usage quotas (deferred).
--   - Fails and rolls back if any pre-flight prerequisite, grant invariant,
--     Realtime preservation invariant, or exact final RLS policy inventory
--     assertion is violated (including any unexpected permissive policy).
--   - Prepared for review. Apply to BlueSpace-Sandbox first and verify.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- STEP 0: Pre-flight Sandbox Schema & Prerequisite Compatibility Guards
--   Aborts cleanly before any DDL if expected baseline tables, columns,
--   storage buckets, `public.is_approved_admin()`, `employee_profiles`
--   self-SELECT RLS, or `supabase_realtime` publication are missing/incompatible.
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_proc record;
  v_emp_proc record;
  v_search_path text;
  v_missing_cols text[];
  v_bucket_public boolean;
  v_emp_rls_enabled boolean;
  v_emp_rls_forced boolean;
BEGIN
  -- 0A. Verify required tables exist
  IF to_regclass('public.employee_profiles') IS NULL
     OR to_regclass('public.user_projects') IS NULL
     OR to_regclass('public.project_versions') IS NULL
     OR to_regclass('public.project_attachments') IS NULL
     OR to_regclass('public.catalogue_manufacturers') IS NULL
     OR to_regclass('public.catalogue_products') IS NULL
     OR to_regclass('public.catalogue_import_jobs') IS NULL
     OR to_regclass('storage.objects') IS NULL
     OR to_regclass('storage.buckets') IS NULL
  THEN
    RAISE EXCEPTION 'Migration 009 aborted: one or more required workspace, catalogue, employee, or storage tables do not exist.';
  END IF;

  -- 0B. Verify required columns on employee_profiles & workspace/catalogue tables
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
    RAISE EXCEPTION 'Migration 009 aborted: public.employee_profiles is missing required column(s): %.', v_missing_cols;
  END IF;

  SELECT array_agg(req.col ORDER BY req.col)
  INTO v_missing_cols
  FROM unnest(ARRAY['id', 'owner_user_id']) AS req(col)
  WHERE NOT EXISTS (
    SELECT 1
    FROM pg_attribute a
    WHERE a.attrelid = 'public.user_projects'::regclass
      AND a.attname = req.col
      AND a.attnum > 0
      AND NOT a.attisdropped
  );
  IF v_missing_cols IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 009 aborted: public.user_projects is missing required column(s): %.', v_missing_cols;
  END IF;

  SELECT array_agg(req.col ORDER BY req.col)
  INTO v_missing_cols
  FROM unnest(ARRAY['id', 'project_id', 'owner_user_id']) AS req(col)
  WHERE NOT EXISTS (
    SELECT 1
    FROM pg_attribute a
    WHERE a.attrelid = 'public.project_versions'::regclass
      AND a.attname = req.col
      AND a.attnum > 0
      AND NOT a.attisdropped
  );
  IF v_missing_cols IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 009 aborted: public.project_versions is missing required column(s): %.', v_missing_cols;
  END IF;

  SELECT array_agg(req.col ORDER BY req.col)
  INTO v_missing_cols
  FROM unnest(ARRAY['id', 'project_id', 'owner_user_id']) AS req(col)
  WHERE NOT EXISTS (
    SELECT 1
    FROM pg_attribute a
    WHERE a.attrelid = 'public.project_attachments'::regclass
      AND a.attname = req.col
      AND a.attnum > 0
      AND NOT a.attisdropped
  );
  IF v_missing_cols IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 009 aborted: public.project_attachments is missing required column(s): %.', v_missing_cols;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = 'public.catalogue_manufacturers'::regclass
      AND attname = 'is_active' AND attnum > 0 AND NOT attisdropped
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = 'public.catalogue_products'::regclass
      AND attname = 'is_active' AND attnum > 0 AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION 'Migration 009 aborted: expected is_active column on catalogue_manufacturers and catalogue_products.';
  END IF;

  -- 0C. Verify existing public.is_approved_admin() is intact (preserved untouched by 009)
  --     and verify current_user can safely create/replace public.is_approved_employee()
  --     with compatible ownership.
  SELECT
    p.oid,
    p.proowner,
    p.prosecdef,
    p.provolatile,
    p.proconfig,
    p.proacl,
    pg_get_function_result(p.oid) AS return_type
  INTO v_proc
  FROM pg_proc p
  WHERE p.oid = to_regprocedure('public.is_approved_admin()');

  IF v_proc.oid IS NULL THEN
    RAISE EXCEPTION 'Migration 009 aborted: required existing function public.is_approved_admin() was not found.';
  END IF;

  SELECT replace(replace(cfg, ' ', ''), '"', '')
  INTO v_search_path
  FROM unnest(coalesce(v_proc.proconfig, ARRAY[]::text[])) AS cfg
  WHERE cfg LIKE 'search_path=%'
  LIMIT 1;

  IF v_proc.return_type <> 'boolean'
     OR v_proc.prosecdef IS DISTINCT FROM true
     OR v_proc.provolatile IS DISTINCT FROM 's'
     OR v_search_path IS DISTINCT FROM 'search_path=public,pg_temp'
     OR v_proc.proacl IS NULL
     OR EXISTS (
       SELECT 1 FROM aclexplode(v_proc.proacl) a
       WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'
     )
     OR has_function_privilege('anon', v_proc.oid, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_proc.oid, 'EXECUTE')
  THEN
    RAISE EXCEPTION 'Migration 009 aborted: existing public.is_approved_admin() failed compatibility check (return=%, secdef=%, volatile=%, search_path=%).',
      v_proc.return_type, v_proc.prosecdef, v_proc.provolatile, coalesce(v_search_path, '<NONE>');
  END IF;

  IF NOT pg_has_role(current_user, v_proc.proowner, 'MEMBER') THEN
    RAISE EXCEPTION 'Migration 009 aborted: migration role (%) must be a member of public.is_approved_admin() owner (%).',
      current_user, pg_get_userbyid(v_proc.proowner);
  END IF;

  -- If public.is_approved_employee() already exists (idempotent re-run or post-008),
  -- ensure current_user can replace it without ownership conflict.
  SELECT p.oid, p.proowner
  INTO v_emp_proc
  FROM pg_proc p
  WHERE p.oid = to_regprocedure('public.is_approved_employee()');

  IF v_emp_proc.oid IS NOT NULL AND NOT pg_has_role(current_user, v_emp_proc.proowner, 'MEMBER') THEN
    RAISE EXCEPTION 'Migration 009 aborted: migration role (%) cannot replace existing public.is_approved_employee() owned by (%).',
      current_user, pg_get_userbyid(v_emp_proc.proowner);
  END IF;

  -- 0D. Verify storage buckets exist with expected visibility
  SELECT b.public INTO v_bucket_public
  FROM storage.buckets b
  WHERE b.id = 'project-assets';

  IF NOT FOUND OR v_bucket_public IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Migration 009 aborted: private storage bucket "project-assets" (public = false) is missing or misconfigured.';
  END IF;

  SELECT b.public INTO v_bucket_public
  FROM storage.buckets b
  WHERE b.id = 'catalogue-images';

  IF NOT FOUND OR v_bucket_public IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Migration 009 aborted: public storage bucket "catalogue-images" (public = true) is missing or misconfigured.';
  END IF;

  -- 0E. Verify employee_profiles strict RLS baseline before adding to Realtime
  SELECT c.relrowsecurity, c.relforcerowsecurity
    INTO v_emp_rls_enabled, v_emp_rls_forced
  FROM pg_class c
  WHERE c.oid = 'public.employee_profiles'::regclass;

  IF NOT coalesce(v_emp_rls_enabled, false) OR NOT coalesce(v_emp_rls_forced, false) THEN
    RAISE EXCEPTION 'Migration 009 aborted: public.employee_profiles must have ENABLE and FORCE ROW LEVEL SECURITY before enabling Realtime.';
  END IF;

  -- 0F. Verify supabase_realtime publication exists
  IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    RAISE EXCEPTION 'Migration 009 aborted: required publication "supabase_realtime" does not exist.';
  END IF;

  -- 0G. Verify required existing service_role table privileges used by backend
  --     diagnostics, project provisioner, central catalogue API/importer,
  --     workspace auth verification, and admin employee management.
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    RAISE EXCEPTION 'Migration 009 aborted: required role "service_role" does not exist.';
  END IF;

  IF NOT has_table_privilege('service_role', 'public.user_projects', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.project_versions', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.project_attachments', 'SELECT')
  THEN
    RAISE EXCEPTION 'Migration 009 aborted: service_role lacks required SELECT privilege on user_projects, project_versions, or project_attachments for cloud-status/provisioner checks.';
  END IF;

  IF NOT has_table_privilege('service_role', 'public.catalogue_manufacturers', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.catalogue_manufacturers', 'INSERT')
     OR NOT has_table_privilege('service_role', 'public.catalogue_manufacturers', 'UPDATE')
     OR NOT has_table_privilege('service_role', 'public.catalogue_manufacturers', 'DELETE')
     OR NOT has_table_privilege('service_role', 'public.catalogue_products', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.catalogue_products', 'INSERT')
     OR NOT has_table_privilege('service_role', 'public.catalogue_products', 'UPDATE')
     OR NOT has_table_privilege('service_role', 'public.catalogue_products', 'DELETE')
     OR NOT has_table_privilege('service_role', 'public.catalogue_import_jobs', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.catalogue_import_jobs', 'INSERT')
  THEN
    RAISE EXCEPTION 'Migration 009 aborted: service_role lacks required privileges on catalogue_manufacturers, catalogue_products, or catalogue_import_jobs for central catalogue API/importer/diagnostics.';
  END IF;

  IF NOT has_table_privilege('service_role', 'public.employee_profiles', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.employee_profiles', 'INSERT')
     OR NOT has_table_privilege('service_role', 'public.employee_profiles', 'UPDATE')
  THEN
    RAISE EXCEPTION 'Migration 009 aborted: service_role lacks required SELECT/INSERT/UPDATE privileges on public.employee_profiles for backend auth verification and admin employee management.';
  END IF;

  IF to_regclass('public.employee_deletion_reconciliation') IS NOT NULL
     AND (
       NOT has_table_privilege('service_role', 'public.employee_deletion_reconciliation', 'SELECT')
       OR NOT has_table_privilege('service_role', 'public.employee_deletion_reconciliation', 'INSERT')
       OR NOT has_table_privilege('service_role', 'public.employee_deletion_reconciliation', 'UPDATE')
     )
  THEN
    RAISE EXCEPTION 'Migration 009 aborted: service_role lacks required SELECT/INSERT/UPDATE privileges on public.employee_deletion_reconciliation.';
  END IF;
END
$$;

-- ----------------------------------------------------------------------------
-- STEP 1: Canonical Approved-Employee Authorization Helper
--   - SECURITY DEFINER with fixed safe search_path (`public, pg_temp`) so
--     `pg_temp` cannot shadow `public` objects (matches migrations 007 & 008).
--   - Checks `auth.uid() IS NOT NULL`, `ep.auth_user_id = auth.uid()`,
--     `ep.role IN ('EMPLOYEE', 'ADMIN', 'SUPER_ADMIN')`, and
--     `ep.account_status = 'APPROVED'`.
--   - Revokes EXECUTE from PUBLIC, anon, and service_role; grants strictly to
--     authenticated (consistent with is_approved_admin() and migration 008).
--   - Does NOT replace, alter, or weaken `public.is_approved_admin()`.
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
    WHERE auth.uid() IS NOT NULL
      AND ep.auth_user_id = auth.uid()
      AND ep.role IN ('EMPLOYEE', 'ADMIN', 'SUPER_ADMIN')
      AND ep.account_status = 'APPROVED'
  );
$$;

REVOKE ALL ON FUNCTION public.is_approved_employee() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.is_approved_employee() TO authenticated;

-- ----------------------------------------------------------------------------
-- STEP 2: Harden Table Grants (Least Privilege) & FORCE ROW LEVEL SECURITY
--   - Revokes ALL privileges from PUBLIC, anon, and authenticated first so no
--     default TRUNCATE, REFERENCES, TRIGGER, or stray UPDATE grants remain,
--     while leaving `service_role` grants intact for backend diagnostics and
--     catalogue importer operations.
--   - Re-grants only the exact required DML privileges to `authenticated`.
--   - Preserves append-only immutability on `public.project_versions` (NO UPDATE).
-- ----------------------------------------------------------------------------
REVOKE ALL ON TABLE public.user_projects FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.project_versions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.project_attachments FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.catalogue_manufacturers FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.catalogue_products FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.catalogue_import_jobs FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.user_projects TO authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.project_versions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.project_attachments TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.catalogue_manufacturers TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.catalogue_products TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.catalogue_import_jobs TO authenticated;

ALTER TABLE public.user_projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_projects FORCE ROW LEVEL SECURITY;

ALTER TABLE public.project_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_versions FORCE ROW LEVEL SECURITY;

ALTER TABLE public.project_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_attachments FORCE ROW LEVEL SECURITY;

ALTER TABLE public.catalogue_manufacturers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.catalogue_manufacturers FORCE ROW LEVEL SECURITY;

ALTER TABLE public.catalogue_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.catalogue_products FORCE ROW LEVEL SECURITY;

ALTER TABLE public.catalogue_import_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.catalogue_import_jobs FORCE ROW LEVEL SECURITY;

-- ----------------------------------------------------------------------------
-- STEP 3: Harden public.user_projects RLS Policies
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "Users and admins can select user_projects" ON public.user_projects;
CREATE POLICY "Users and admins can select user_projects"
  ON public.user_projects
  FOR SELECT
  TO authenticated
  USING (
    (owner_user_id = auth.uid() AND public.is_approved_employee())
    OR public.is_approved_admin()
  );

DROP POLICY IF EXISTS "Users and admins can insert user_projects" ON public.user_projects;
CREATE POLICY "Users and admins can insert user_projects"
  ON public.user_projects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    (owner_user_id = auth.uid() AND public.is_approved_employee())
    OR public.is_approved_admin()
  );

DROP POLICY IF EXISTS "Users and admins can update user_projects" ON public.user_projects;
CREATE POLICY "Users and admins can update user_projects"
  ON public.user_projects
  FOR UPDATE
  TO authenticated
  USING (
    (owner_user_id = auth.uid() AND public.is_approved_employee())
    OR public.is_approved_admin()
  )
  WITH CHECK (
    (owner_user_id = auth.uid() AND public.is_approved_employee())
    OR public.is_approved_admin()
  );

DROP POLICY IF EXISTS "Users and admins can delete user_projects" ON public.user_projects;
CREATE POLICY "Users and admins can delete user_projects"
  ON public.user_projects
  FOR DELETE
  TO authenticated
  USING (
    (owner_user_id = auth.uid() AND public.is_approved_employee())
    OR public.is_approved_admin()
  );

-- ----------------------------------------------------------------------------
-- STEP 4: Harden public.project_versions RLS Policies (Append-Only Preserved)
--   Intentionally NO UPDATE policy and NO UPDATE grant for authenticated/anon.
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "Users and admins can select project_versions" ON public.project_versions;
CREATE POLICY "Users and admins can select project_versions"
  ON public.project_versions
  FOR SELECT
  TO authenticated
  USING (
    (owner_user_id = auth.uid() AND public.is_approved_employee())
    OR public.is_approved_admin()
  );

DROP POLICY IF EXISTS "Users and admins can insert project_versions" ON public.project_versions;
CREATE POLICY "Users and admins can insert project_versions"
  ON public.project_versions
  FOR INSERT
  TO authenticated
  WITH CHECK (
    (
      (owner_user_id = auth.uid() AND public.is_approved_employee())
      OR public.is_approved_admin()
    )
    AND EXISTS (
      SELECT 1
      FROM public.user_projects p
      WHERE p.id = project_versions.project_id
        AND (
          (p.owner_user_id = auth.uid() AND public.is_approved_employee())
          OR public.is_approved_admin()
        )
    )
  );

DROP POLICY IF EXISTS "Users and admins can delete project_versions" ON public.project_versions;
CREATE POLICY "Users and admins can delete project_versions"
  ON public.project_versions
  FOR DELETE
  TO authenticated
  USING (
    (owner_user_id = auth.uid() AND public.is_approved_employee())
    OR public.is_approved_admin()
  );

-- ----------------------------------------------------------------------------
-- STEP 5: Harden public.project_attachments RLS Policies
--   Includes parent-project ownership check in both INSERT and UPDATE WITH CHECK
--   to prevent cross-project attachment reparenting by non-admin employees.
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "Users and admins can select project_attachments" ON public.project_attachments;
CREATE POLICY "Users and admins can select project_attachments"
  ON public.project_attachments
  FOR SELECT
  TO authenticated
  USING (
    (owner_user_id = auth.uid() AND public.is_approved_employee())
    OR public.is_approved_admin()
  );

DROP POLICY IF EXISTS "Users and admins can insert project_attachments" ON public.project_attachments;
CREATE POLICY "Users and admins can insert project_attachments"
  ON public.project_attachments
  FOR INSERT
  TO authenticated
  WITH CHECK (
    (
      (owner_user_id = auth.uid() AND public.is_approved_employee())
      OR public.is_approved_admin()
    )
    AND EXISTS (
      SELECT 1
      FROM public.user_projects p
      WHERE p.id = project_attachments.project_id
        AND (
          (p.owner_user_id = auth.uid() AND public.is_approved_employee())
          OR public.is_approved_admin()
        )
    )
  );

DROP POLICY IF EXISTS "Users and admins can update project_attachments" ON public.project_attachments;
CREATE POLICY "Users and admins can update project_attachments"
  ON public.project_attachments
  FOR UPDATE
  TO authenticated
  USING (
    (owner_user_id = auth.uid() AND public.is_approved_employee())
    OR public.is_approved_admin()
  )
  WITH CHECK (
    (
      (owner_user_id = auth.uid() AND public.is_approved_employee())
      OR public.is_approved_admin()
    )
    AND EXISTS (
      SELECT 1
      FROM public.user_projects p
      WHERE p.id = project_attachments.project_id
        AND (
          (p.owner_user_id = auth.uid() AND public.is_approved_employee())
          OR public.is_approved_admin()
        )
    )
  );

DROP POLICY IF EXISTS "Users and admins can delete project_attachments" ON public.project_attachments;
CREATE POLICY "Users and admins can delete project_attachments"
  ON public.project_attachments
  FOR DELETE
  TO authenticated
  USING (
    (owner_user_id = auth.uid() AND public.is_approved_employee())
    OR public.is_approved_admin()
  );

-- ----------------------------------------------------------------------------
-- STEP 6: Harden storage.objects Policies for Private Bucket: project-assets
--   Replaces ONLY the 4 named project-assets policies.
--   Preserves catalogue-images public read, catalogue-images admin write
--   policies, and any unrelated storage.objects policies completely untouched.
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "Project assets select by owner or admin" ON storage.objects;
CREATE POLICY "Project assets select by owner or admin"
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'project-assets'
    AND (
      ((storage.foldername(name))[1] = auth.uid()::text AND public.is_approved_employee())
      OR public.is_approved_admin()
    )
  );

DROP POLICY IF EXISTS "Project assets insert by owner or admin" ON storage.objects;
CREATE POLICY "Project assets insert by owner or admin"
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'project-assets'
    AND (
      ((storage.foldername(name))[1] = auth.uid()::text AND public.is_approved_employee())
      OR public.is_approved_admin()
    )
  );

DROP POLICY IF EXISTS "Project assets update by owner or admin" ON storage.objects;
CREATE POLICY "Project assets update by owner or admin"
  ON storage.objects
  FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'project-assets'
    AND (
      ((storage.foldername(name))[1] = auth.uid()::text AND public.is_approved_employee())
      OR public.is_approved_admin()
    )
  )
  WITH CHECK (
    bucket_id = 'project-assets'
    AND (
      ((storage.foldername(name))[1] = auth.uid()::text AND public.is_approved_employee())
      OR public.is_approved_admin()
    )
  );

DROP POLICY IF EXISTS "Project assets delete by owner or admin" ON storage.objects;
CREATE POLICY "Project assets delete by owner or admin"
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'project-assets'
    AND (
      ((storage.foldername(name))[1] = auth.uid()::text AND public.is_approved_employee())
      OR public.is_approved_admin()
    )
  );

-- ----------------------------------------------------------------------------
-- STEP 7: Harden Central Catalogue SELECT Policies (Require Approved Employee)
--   Admin-only write policies on catalogue_manufacturers, catalogue_products,
--   and catalogue_import_jobs remain completely untouched.
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "catalogue_manufacturers_select_authenticated" ON public.catalogue_manufacturers;
CREATE POLICY "catalogue_manufacturers_select_authenticated"
  ON public.catalogue_manufacturers
  FOR SELECT
  TO authenticated
  USING (
    (is_active = true AND public.is_approved_employee())
    OR public.is_approved_admin()
  );

DROP POLICY IF EXISTS "catalogue_products_select_authenticated" ON public.catalogue_products;
CREATE POLICY "catalogue_products_select_authenticated"
  ON public.catalogue_products
  FOR SELECT
  TO authenticated
  USING (
    (is_active = true AND public.is_approved_employee())
    OR public.is_approved_admin()
  );

-- ----------------------------------------------------------------------------
-- STEP 8: Idempotently Enable Realtime on public.employee_profiles
--   - Sets REPLICA IDENTITY FULL so WAL DELETE/UPDATE payloads include
--     `auth_user_id` for Supabase Realtime RLS + `auth_user_id=eq.<uid>` filter
--     evaluation on live employee suspension, rejection, role change, or delete.
--   - Preserves ALL pre-existing `supabase_realtime` publication members.
--   - Does NOT modify or weaken `employee_profiles` self-SELECT RLS.
-- ----------------------------------------------------------------------------
ALTER TABLE public.employee_profiles REPLICA IDENTITY FULL;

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
      AND tablename = 'employee_profiles'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.employee_profiles;
  END IF;

  SELECT coalesce(
    array_agg(schemaname || '.' || tablename ORDER BY schemaname, tablename),
    ARRAY[]::text[]
  )
  INTO v_final_pub_tables
  FROM pg_publication_tables
  WHERE pubname = 'supabase_realtime';

  IF NOT (v_existing_pub_tables <@ v_final_pub_tables) THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: One or more pre-existing supabase_realtime members were not preserved (before=%, after=%).',
      v_existing_pub_tables, v_final_pub_tables;
  END IF;

  IF NOT ('public.employee_profiles' = ANY(v_final_pub_tables)) THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: public.employee_profiles was not registered in supabase_realtime (members=%).',
      v_final_pub_tables;
  END IF;
END
$$;

-- ----------------------------------------------------------------------------
-- STEP 9: Comprehensive Transactional Security & Final Policy Inventory Audit
--   Fails and rolls back the entire transaction if ANY invariant is violated:
--     9A. Function security & ACLs (is_approved_employee + is_approved_admin).
--     9B. ENABLE + FORCE ROW LEVEL SECURITY on all 7 protected public tables.
--     9C. Least-privilege grants (no PUBLIC/anon table grants, no authenticated
--         TRUNCATE/REFERENCES/TRIGGER, no project_versions UPDATE, employee_profiles
--         remains SELECT-only for authenticated).
--     9D. Exact final policy inventory across all 6 hardened tables +
--         employee_profiles (zero legacy/unexpected permissive policies allowed).
--     9E. Exact storage.objects policy audit for project-assets & catalogue-images
--         plus guard against unscoped permissive storage.objects policies.
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_proc record;
  v_admin_proc record;
  v_search_path text;
  v_tbl text;
  v_rls_enabled boolean;
  v_rls_forced boolean;
  v_tbl_acl aclitem[];
  v_actual_policies text[];
  v_expected_policies text[];
  v_unexpected_storage text[];
  v_unscoped_storage text[];
  v_count integer;
BEGIN
  -- 9A-1. Verify public.is_approved_employee() security attributes, ownership & ACLs
  SELECT
    p.oid,
    p.proowner,
    p.prosecdef,
    p.provolatile,
    p.proconfig,
    p.proacl,
    pg_get_function_result(p.oid) AS return_type
  INTO v_proc
  FROM pg_proc p
  WHERE p.oid = to_regprocedure('public.is_approved_employee()');

  IF v_proc.oid IS NULL
     OR v_proc.return_type <> 'boolean'
     OR v_proc.prosecdef IS DISTINCT FROM true
     OR v_proc.provolatile IS DISTINCT FROM 's'
  THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: public.is_approved_employee() must be a STABLE SECURITY DEFINER boolean function.';
  END IF;

  SELECT replace(replace(cfg, ' ', ''), '"', '')
  INTO v_search_path
  FROM unnest(coalesce(v_proc.proconfig, ARRAY[]::text[])) AS cfg
  WHERE cfg LIKE 'search_path=%'
  LIMIT 1;

  IF v_search_path IS DISTINCT FROM 'search_path=public,pg_temp' THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: public.is_approved_employee() must pin SET search_path = public, pg_temp (found %).',
      coalesce(v_search_path, '<NONE>');
  END IF;

  -- Verify function owner has RLS-bypassing/privileged ownership and SELECT on employee_profiles
  IF NOT EXISTS (
       SELECT 1 FROM pg_roles r
       WHERE r.oid = v_proc.proowner
         AND (r.rolbypassrls OR r.rolsuper)
     )
     OR NOT has_table_privilege(v_proc.proowner, 'public.employee_profiles', 'SELECT')
     OR NOT has_function_privilege(v_proc.proowner, v_proc.oid, 'EXECUTE')
  THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: public.is_approved_employee() owner (%) lacks required privileged ownership or SELECT on public.employee_profiles.',
      pg_get_userbyid(v_proc.proowner);
  END IF;

  -- proacl IS NULL on a PostgreSQL function means default PUBLIC EXECUTE is still active
  IF v_proc.proacl IS NULL
     OR EXISTS (
       SELECT 1 FROM aclexplode(v_proc.proacl) a
       WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'
     )
  THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: PUBLIC (grantee OID 0) must not have EXECUTE on public.is_approved_employee().';
  END IF;

  IF has_function_privilege('anon', v_proc.oid, 'EXECUTE')
     OR has_function_privilege('service_role', v_proc.oid, 'EXECUTE')
  THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: anon and service_role must not have EXECUTE on public.is_approved_employee().';
  END IF;

  IF NOT has_function_privilege('authenticated', v_proc.oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: authenticated must have EXECUTE on public.is_approved_employee().';
  END IF;

  -- 9A-2. Verify public.is_approved_admin() remains preserved, intact, and shares owner
  SELECT
    p.oid,
    p.proowner,
    p.prosecdef,
    p.provolatile,
    p.proconfig,
    p.proacl,
    pg_get_function_result(p.oid) AS return_type
  INTO v_admin_proc
  FROM pg_proc p
  WHERE p.oid = to_regprocedure('public.is_approved_admin()');

  SELECT replace(replace(cfg, ' ', ''), '"', '')
  INTO v_search_path
  FROM unnest(coalesce(v_admin_proc.proconfig, ARRAY[]::text[])) AS cfg
  WHERE cfg LIKE 'search_path=%'
  LIMIT 1;

  IF v_admin_proc.oid IS NULL
     OR v_admin_proc.return_type <> 'boolean'
     OR v_admin_proc.prosecdef IS DISTINCT FROM true
     OR v_admin_proc.provolatile IS DISTINCT FROM 's'
     OR v_search_path IS DISTINCT FROM 'search_path=public,pg_temp'
     OR v_admin_proc.proacl IS NULL
     OR EXISTS (
       SELECT 1 FROM aclexplode(v_admin_proc.proacl) a
       WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'
     )
     OR has_function_privilege('anon', v_admin_proc.oid, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_admin_proc.oid, 'EXECUTE')
  THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: public.is_approved_admin() preservation check failed.';
  END IF;

  IF v_proc.proowner IS DISTINCT FROM v_admin_proc.proowner THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: public.is_approved_employee() owner (%) must match public.is_approved_admin() owner (%).',
      pg_get_userbyid(v_proc.proowner), pg_get_userbyid(v_admin_proc.proowner);
  END IF;

  -- 9B & 9C. Verify ENABLE + FORCE RLS and least-privilege grants across all 7 tables
  FOREACH v_tbl IN ARRAY ARRAY[
    'user_projects',
    'project_versions',
    'project_attachments',
    'catalogue_manufacturers',
    'catalogue_products',
    'catalogue_import_jobs',
    'employee_profiles'
  ] LOOP
    SELECT c.relrowsecurity, c.relforcerowsecurity, c.relacl
      INTO v_rls_enabled, v_rls_forced, v_tbl_acl
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = v_tbl;

    IF NOT coalesce(v_rls_enabled, false) OR NOT coalesce(v_rls_forced, false) THEN
      RAISE EXCEPTION 'SECURITY ASSERTION FAILED: Table public.% must have ENABLE and FORCE ROW LEVEL SECURITY.', v_tbl;
    END IF;

    IF EXISTS (
      SELECT 1
      FROM aclexplode(coalesce(v_tbl_acl, ARRAY[]::aclitem[])) a
      WHERE a.grantee = 0
    ) THEN
      RAISE EXCEPTION 'SECURITY ASSERTION FAILED: PUBLIC (grantee OID 0) must have zero privileges on public.%.', v_tbl;
    END IF;

    IF has_table_privilege('anon', format('public.%I', v_tbl), 'SELECT')
       OR has_table_privilege('anon', format('public.%I', v_tbl), 'INSERT')
       OR has_table_privilege('anon', format('public.%I', v_tbl), 'UPDATE')
       OR has_table_privilege('anon', format('public.%I', v_tbl), 'DELETE')
       OR has_table_privilege('anon', format('public.%I', v_tbl), 'TRUNCATE')
       OR has_table_privilege('anon', format('public.%I', v_tbl), 'REFERENCES')
       OR has_table_privilege('anon', format('public.%I', v_tbl), 'TRIGGER')
    THEN
      RAISE EXCEPTION 'SECURITY ASSERTION FAILED: anon must have zero privileges on public.%.', v_tbl;
    END IF;

    IF v_tbl <> 'employee_profiles' AND (
         has_table_privilege('authenticated', format('public.%I', v_tbl), 'TRUNCATE')
         OR has_table_privilege('authenticated', format('public.%I', v_tbl), 'REFERENCES')
         OR has_table_privilege('authenticated', format('public.%I', v_tbl), 'TRIGGER')
       )
    THEN
      RAISE EXCEPTION 'SECURITY ASSERTION FAILED: authenticated must not hold TRUNCATE, REFERENCES, or TRIGGER on public.%.', v_tbl;
    END IF;
  END LOOP;

  -- Preserve Phase 5 append-only project_versions guarantee (no UPDATE grant or policy)
  IF has_table_privilege('authenticated', 'public.project_versions', 'UPDATE') THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: authenticated must not have UPDATE on public.project_versions.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'project_versions'
      AND cmd IN ('UPDATE', 'ALL')
  ) THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: public.project_versions must not have any UPDATE or ALL RLS policy.';
  END IF;

  -- Preserve employee_profiles SELECT-only table grant boundary for authenticated
  IF NOT has_table_privilege('authenticated', 'public.employee_profiles', 'SELECT')
     OR has_table_privilege('authenticated', 'public.employee_profiles', 'INSERT')
     OR has_table_privilege('authenticated', 'public.employee_profiles', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.employee_profiles', 'DELETE')
  THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: public.employee_profiles authenticated grant boundary (SELECT-only) was violated.';
  END IF;

  -- 9C-2. Confirm all required existing service_role table privileges were preserved intact
  IF NOT has_table_privilege('service_role', 'public.user_projects', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.project_versions', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.project_attachments', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.catalogue_manufacturers', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.catalogue_manufacturers', 'INSERT')
     OR NOT has_table_privilege('service_role', 'public.catalogue_manufacturers', 'UPDATE')
     OR NOT has_table_privilege('service_role', 'public.catalogue_manufacturers', 'DELETE')
     OR NOT has_table_privilege('service_role', 'public.catalogue_products', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.catalogue_products', 'INSERT')
     OR NOT has_table_privilege('service_role', 'public.catalogue_products', 'UPDATE')
     OR NOT has_table_privilege('service_role', 'public.catalogue_products', 'DELETE')
     OR NOT has_table_privilege('service_role', 'public.catalogue_import_jobs', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.catalogue_import_jobs', 'INSERT')
     OR NOT has_table_privilege('service_role', 'public.employee_profiles', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.employee_profiles', 'INSERT')
     OR NOT has_table_privilege('service_role', 'public.employee_profiles', 'UPDATE')
     OR (
       to_regclass('public.employee_deletion_reconciliation') IS NOT NULL
       AND (
         NOT has_table_privilege('service_role', 'public.employee_deletion_reconciliation', 'SELECT')
         OR NOT has_table_privilege('service_role', 'public.employee_deletion_reconciliation', 'INSERT')
         OR NOT has_table_privilege('service_role', 'public.employee_deletion_reconciliation', 'UPDATE')
       )
     )
  THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: One or more required service_role table privileges were not preserved.';
  END IF;

  -- 9D. Exact final policy inventory checks on all 6 hardened tables + employee_profiles
  --     Prevents any legacy or unexpected permissive policy from OR-bypassing hardened RLS.

  -- 9D-1. public.user_projects
  v_expected_policies := ARRAY[
    'Users and admins can select user_projects',
    'Users and admins can insert user_projects',
    'Users and admins can update user_projects',
    'Users and admins can delete user_projects'
  ];
  SELECT coalesce(array_agg(policyname::text), ARRAY[]::text[])
  INTO v_actual_policies
  FROM pg_policies
  WHERE schemaname = 'public' AND tablename = 'user_projects';

  IF NOT (v_actual_policies <@ v_expected_policies
          AND v_expected_policies <@ v_actual_policies
          AND coalesce(array_length(v_actual_policies, 1), 0) = array_length(v_expected_policies, 1))
  THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: Unexpected RLS policy inventory on public.user_projects (expected=%, actual=%).',
      v_expected_policies, v_actual_policies;
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'user_projects'
      AND (
        roles::text[] <> ARRAY['authenticated']
        OR (coalesce(qual, '') NOT ILIKE '%is_approved_employee%' AND coalesce(with_check, '') NOT ILIKE '%is_approved_employee%')
        OR (coalesce(qual, '') NOT ILIKE '%is_approved_admin%' AND coalesce(with_check, '') NOT ILIKE '%is_approved_admin%')
      )
  ) THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: One or more public.user_projects policies do not strictly enforce authenticated + is_approved_employee/is_approved_admin.';
  END IF;

  -- 9D-2. public.project_versions
  v_expected_policies := ARRAY[
    'Users and admins can select project_versions',
    'Users and admins can insert project_versions',
    'Users and admins can delete project_versions'
  ];
  SELECT coalesce(array_agg(policyname::text), ARRAY[]::text[])
  INTO v_actual_policies
  FROM pg_policies
  WHERE schemaname = 'public' AND tablename = 'project_versions';

  IF NOT (v_actual_policies <@ v_expected_policies
          AND v_expected_policies <@ v_actual_policies
          AND coalesce(array_length(v_actual_policies, 1), 0) = array_length(v_expected_policies, 1))
  THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: Unexpected RLS policy inventory on public.project_versions (expected=%, actual=%).',
      v_expected_policies, v_actual_policies;
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'project_versions'
      AND (
        roles::text[] <> ARRAY['authenticated']
        OR (coalesce(qual, '') NOT ILIKE '%is_approved_employee%' AND coalesce(with_check, '') NOT ILIKE '%is_approved_employee%')
        OR (coalesce(qual, '') NOT ILIKE '%is_approved_admin%' AND coalesce(with_check, '') NOT ILIKE '%is_approved_admin%')
      )
  ) THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: One or more public.project_versions policies do not strictly enforce authenticated + is_approved_employee/is_approved_admin.';
  END IF;

  -- 9D-3. public.project_attachments
  v_expected_policies := ARRAY[
    'Users and admins can select project_attachments',
    'Users and admins can insert project_attachments',
    'Users and admins can update project_attachments',
    'Users and admins can delete project_attachments'
  ];
  SELECT coalesce(array_agg(policyname::text), ARRAY[]::text[])
  INTO v_actual_policies
  FROM pg_policies
  WHERE schemaname = 'public' AND tablename = 'project_attachments';

  IF NOT (v_actual_policies <@ v_expected_policies
          AND v_expected_policies <@ v_actual_policies
          AND coalesce(array_length(v_actual_policies, 1), 0) = array_length(v_expected_policies, 1))
  THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: Unexpected RLS policy inventory on public.project_attachments (expected=%, actual=%).',
      v_expected_policies, v_actual_policies;
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'project_attachments'
      AND (
        roles::text[] <> ARRAY['authenticated']
        OR (coalesce(qual, '') NOT ILIKE '%is_approved_employee%' AND coalesce(with_check, '') NOT ILIKE '%is_approved_employee%')
        OR (coalesce(qual, '') NOT ILIKE '%is_approved_admin%' AND coalesce(with_check, '') NOT ILIKE '%is_approved_admin%')
      )
  ) THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: One or more public.project_attachments policies do not strictly enforce authenticated + is_approved_employee/is_approved_admin.';
  END IF;

  -- 9D-4. public.catalogue_manufacturers
  v_expected_policies := ARRAY[
    'catalogue_manufacturers_select_authenticated',
    'catalogue_manufacturers_admin_insert',
    'catalogue_manufacturers_admin_update',
    'catalogue_manufacturers_admin_delete'
  ];
  SELECT coalesce(array_agg(policyname::text), ARRAY[]::text[])
  INTO v_actual_policies
  FROM pg_policies
  WHERE schemaname = 'public' AND tablename = 'catalogue_manufacturers';

  IF NOT (v_actual_policies <@ v_expected_policies
          AND v_expected_policies <@ v_actual_policies
          AND coalesce(array_length(v_actual_policies, 1), 0) = array_length(v_expected_policies, 1))
  THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: Unexpected RLS policy inventory on public.catalogue_manufacturers (expected=%, actual=%).',
      v_expected_policies, v_actual_policies;
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'catalogue_manufacturers'
      AND (
        roles::text[] <> ARRAY['authenticated']
        OR (cmd = 'SELECT' AND (coalesce(qual, '') NOT ILIKE '%is_approved_employee%' OR coalesce(qual, '') NOT ILIKE '%is_approved_admin%'))
        OR (cmd <> 'SELECT' AND coalesce(qual, '') NOT ILIKE '%is_approved_admin%' AND coalesce(with_check, '') NOT ILIKE '%is_approved_admin%')
      )
  ) THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: public.catalogue_manufacturers policies failed approved-employee SELECT / admin-only write verification.';
  END IF;

  -- 9D-5. public.catalogue_products
  v_expected_policies := ARRAY[
    'catalogue_products_select_authenticated',
    'catalogue_products_admin_insert',
    'catalogue_products_admin_update',
    'catalogue_products_admin_delete'
  ];
  SELECT coalesce(array_agg(policyname::text), ARRAY[]::text[])
  INTO v_actual_policies
  FROM pg_policies
  WHERE schemaname = 'public' AND tablename = 'catalogue_products';

  IF NOT (v_actual_policies <@ v_expected_policies
          AND v_expected_policies <@ v_actual_policies
          AND coalesce(array_length(v_actual_policies, 1), 0) = array_length(v_expected_policies, 1))
  THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: Unexpected RLS policy inventory on public.catalogue_products (expected=%, actual=%).',
      v_expected_policies, v_actual_policies;
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'catalogue_products'
      AND (
        roles::text[] <> ARRAY['authenticated']
        OR (cmd = 'SELECT' AND (coalesce(qual, '') NOT ILIKE '%is_approved_employee%' OR coalesce(qual, '') NOT ILIKE '%is_approved_admin%'))
        OR (cmd <> 'SELECT' AND coalesce(qual, '') NOT ILIKE '%is_approved_admin%' AND coalesce(with_check, '') NOT ILIKE '%is_approved_admin%')
      )
  ) THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: public.catalogue_products policies failed approved-employee SELECT / admin-only write verification.';
  END IF;

  -- 9D-6. public.catalogue_import_jobs (strictly ADMIN-only)
  v_expected_policies := ARRAY['catalogue_import_jobs_admin_all'];
  SELECT coalesce(array_agg(policyname::text), ARRAY[]::text[])
  INTO v_actual_policies
  FROM pg_policies
  WHERE schemaname = 'public' AND tablename = 'catalogue_import_jobs';

  IF NOT (v_actual_policies <@ v_expected_policies
          AND v_expected_policies <@ v_actual_policies
          AND coalesce(array_length(v_actual_policies, 1), 0) = array_length(v_expected_policies, 1))
  THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: Unexpected RLS policy inventory on public.catalogue_import_jobs (expected=%, actual=%).',
      v_expected_policies, v_actual_policies;
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'catalogue_import_jobs'
      AND (
        roles::text[] <> ARRAY['authenticated']
        OR coalesce(qual, '') NOT ILIKE '%is_approved_admin%'
        OR coalesce(with_check, '') NOT ILIKE '%is_approved_admin%'
      )
  ) THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: public.catalogue_import_jobs must remain strictly admin-only.';
  END IF;

  -- 9D-7. public.employee_profiles (verify single self-SELECT policy untouched)
  v_expected_policies := ARRAY['Users can view own profile'];
  SELECT coalesce(array_agg(policyname::text), ARRAY[]::text[])
  INTO v_actual_policies
  FROM pg_policies
  WHERE schemaname = 'public' AND tablename = 'employee_profiles';

  IF NOT (v_actual_policies <@ v_expected_policies
          AND v_expected_policies <@ v_actual_policies
          AND coalesce(array_length(v_actual_policies, 1), 0) = array_length(v_expected_policies, 1))
  THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: Unexpected RLS policy inventory on public.employee_profiles (expected=%, actual=%).',
      v_expected_policies, v_actual_policies;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'employee_profiles'
      AND policyname = 'Users can view own profile'
      AND cmd = 'SELECT'
      AND roles::text[] = ARRAY['authenticated']
      AND coalesce(qual, '') ILIKE '%auth.uid()%'
      AND coalesce(qual, '') ILIKE '%auth_user_id%'
  ) THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: public.employee_profiles self-SELECT RLS policy was altered or weakened.';
  END IF;

  -- 9E. storage.objects policy inventory audit (project-assets + catalogue-images)
  --     Verifies all 4 hardened project-assets policies, preserves all 4
  --     catalogue-images policies (public read + admin-only writes), rejects
  --     any extra/legacy policy referencing either bucket, and rejects any
  --     unscoped permissive storage.objects policy lacking a bucket_id guard.
  SELECT count(*)
  INTO v_count
  FROM pg_policies
  WHERE schemaname = 'storage'
    AND tablename = 'objects'
    AND policyname IN (
      'Project assets select by owner or admin',
      'Project assets insert by owner or admin',
      'Project assets update by owner or admin',
      'Project assets delete by owner or admin'
    )
    AND roles::text[] = ARRAY['authenticated']
    AND (coalesce(qual, '') ILIKE '%project-assets%' OR coalesce(with_check, '') ILIKE '%project-assets%')
    AND (coalesce(qual, '') ILIKE '%is_approved_employee%' OR coalesce(with_check, '') ILIKE '%is_approved_employee%')
    AND (coalesce(qual, '') ILIKE '%is_approved_admin%' OR coalesce(with_check, '') ILIKE '%is_approved_admin%');

  IF v_count <> 4 THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: Expected exactly 4 hardened project-assets policies on storage.objects, found %.', v_count;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage'
      AND tablename = 'objects'
      AND policyname = 'catalogue_images_public_read'
      AND cmd = 'SELECT'
      AND 'public' = ANY(roles::text[])
      AND coalesce(qual, '') ILIKE '%catalogue-images%'
  ) THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: Public read policy catalogue_images_public_read on storage.objects was not preserved.';
  END IF;

  SELECT count(*)
  INTO v_count
  FROM pg_policies
  WHERE schemaname = 'storage'
    AND tablename = 'objects'
    AND policyname IN (
      'catalogue_images_admin_insert',
      'catalogue_images_admin_update',
      'catalogue_images_admin_delete'
    )
    AND roles::text[] = ARRAY['authenticated']
    AND (coalesce(qual, '') ILIKE '%catalogue-images%' OR coalesce(with_check, '') ILIKE '%catalogue-images%')
    AND (coalesce(qual, '') ILIKE '%is_approved_admin%' OR coalesce(with_check, '') ILIKE '%is_approved_admin%');

  IF v_count <> 3 THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: Expected all 3 admin-only catalogue-images write policies on storage.objects, found %.', v_count;
  END IF;

  SELECT array_agg(policyname::text ORDER BY policyname::text)
  INTO v_unexpected_storage
  FROM pg_policies
  WHERE schemaname = 'storage'
    AND tablename = 'objects'
    AND (
      coalesce(qual, '') ILIKE '%project-assets%'
      OR coalesce(with_check, '') ILIKE '%project-assets%'
      OR coalesce(qual, '') ILIKE '%catalogue-images%'
      OR coalesce(with_check, '') ILIKE '%catalogue-images%'
    )
    AND policyname NOT IN (
      'Project assets select by owner or admin',
      'Project assets insert by owner or admin',
      'Project assets update by owner or admin',
      'Project assets delete by owner or admin',
      'catalogue_images_public_read',
      'catalogue_images_admin_insert',
      'catalogue_images_admin_update',
      'catalogue_images_admin_delete'
    );

  IF v_unexpected_storage IS NOT NULL THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: Unexpected storage.objects policy(ies) targeting project-assets or catalogue-images found: %.',
      v_unexpected_storage;
  END IF;

  SELECT array_agg(policyname::text ORDER BY policyname::text)
  INTO v_unscoped_storage
  FROM pg_policies
  WHERE schemaname = 'storage'
    AND tablename = 'objects'
    AND permissive = 'PERMISSIVE'
    AND (
      'public' = ANY(roles::text[])
      OR 'anon' = ANY(roles::text[])
      OR 'authenticated' = ANY(roles::text[])
    )
    AND coalesce(qual, '') NOT ILIKE '%bucket_id%'
    AND coalesce(with_check, '') NOT ILIKE '%bucket_id%';

  IF v_unscoped_storage IS NOT NULL THEN
    RAISE EXCEPTION 'SECURITY ASSERTION FAILED: Unscoped permissive storage.objects policy(ies) without a bucket_id guard could bypass project-assets isolation: %.',
      v_unscoped_storage;
  END IF;

  RAISE NOTICE 'BlueSpace Migration 009: Verified authorization helpers, FORCE RLS, least-privilege grants, append-only project_versions, exact policy inventory, storage isolation, and Realtime membership.';
END
$$;

COMMIT;
