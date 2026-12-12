-- ============================================================================
-- BLUE SPACE — SUPER ADMIN RBAC, LIVE REVOCATION & RLS HARDENING
-- Additive Migration 007 (NON-DESTRUCTIVE, TRANSACTIONAL, IDEMPOTENT)
-- ============================================================================
-- TARGET ENVIRONMENT: BlueSpace-Sandbox first, then Production (REVIEW BEFORE EXECUTING)
-- SOLE SUPER ADMIN  : neelgaganat97@gmail.com
-- EXPECTED AUTH UID : 94fd4f13-09e4-4fa4-a83f-4900649b1ffc (from Migration 003; NOT yet verified against live Production — run Step 0B first)
--
-- Guarantees:
--   1. ZERO DATA LOSS: Never drops/recreates tables, never truncates or deletes
--      records, and preserves all existing projects, versions, attachments,
--      catalogue items, and employee/admin accounts.
--   2. LOCKOUT-SAFE ORDERING: Updates public.is_approved_admin() to recognize
--      both 'ADMIN' and 'SUPER_ADMIN' BEFORE promoting neelgaganat97@gmail.com.
--   3. SOLE SUPER ADMIN IMMUTABILITY: Enforces max 1 SUPER_ADMIN via partial
--      unique index + identity CHECK constraint + BEFORE INSERT/UPDATE/DELETE
--      trigger. After the one-time ADMIN -> SUPER_ADMIN promotion in Step 5,
--      EVERY subsequent UPDATE and DELETE on that profile is rejected (including
--      by the Super Admin itself and service_role). No other account can
--      acquire, transfer, or impersonate the SUPER_ADMIN role or identity.
--   4. PHASE 2 ROLE HIERARCHY & SAFE AUTH ADMIN API BOUNDARY:
--      - SUPER_ADMIN manages ADMIN and EMPLOYEE accounts + promotes/demotes
--        EMPLOYEE <-> ADMIN via super_admin_set_employee_role().
--      - ADMIN manages EMPLOYEE accounts only (cannot edit/delete/promote ADMIN
--        or SUPER_ADMIN).
--      - EMPLOYEE has zero administrative privileges.
--      - Drops legacy Migration 006 RPCs that directly mutated auth.users and
--        auth.identities; credential edits and account deletions run strictly
--        through authenticated server-side endpoints using the Supabase Auth
--        Admin API.
--   5. CATALOGUE & PROJECT RLS HARDENING:
--      - Approved employees/admins/Super Admin read active catalogue items;
--        only approved ADMIN & SUPER_ADMIN write catalogue items/manufacturers.
--      - Unapproved (PENDING/REJECTED/SUSPENDED) users are blocked at DB RLS
--        from reading catalogue items or accessing project tables/storage.
--      - Only SUPER_ADMIN receives cross-user project management privileges;
--        standard ADMIN and EMPLOYEE manage their own projects only.
--      - Fixes project_attachments UPDATE cross-project reparenting check and
--        keeps project_versions protected against UPDATE (no UPDATE privilege or
--        policy) while preserving Migration 005's DELETE policy narrowed to
--        approved owner or SUPER_ADMIN.
--   6. LIVE ACCESS REVOCATION: Enables REPLICA IDENTITY FULL and adds
--      public.employee_profiles to supabase_realtime while keeping SELECT RLS
--      strictly non-recursive (auth.uid() = auth_user_id).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- STEP 0 (READ-ONLY PRODUCTION PRE-FLIGHT AUDIT — Run separately BEFORE
-- executing this migration in Supabase SQL Editor)
-- ----------------------------------------------------------------------------
-- -- 0A. Inspect exact role CHECK constraint(s) and column type on employee_profiles:
-- SELECT c.conname, c.contype, pg_get_constraintdef(c.oid) AS definition
-- FROM pg_constraint c
-- WHERE c.conrelid = 'public.employee_profiles'::regclass
-- ORDER BY c.contype, c.conname;
--
-- -- 0B. Verify neelgaganat97@gmail.com and all existing ADMIN / SUPER_ADMIN accounts:
-- SELECT
--   ep.id AS profile_id,
--   ep.auth_user_id,
--   u.id AS auth_users_id,
--   (ep.auth_user_id = u.id) AS uid_matches,
--   ep.email,
--   u.email AS auth_email,
--   ep.role,
--   ep.account_status,
--   ep.approved_at,
--   u.email_confirmed_at
-- FROM public.employee_profiles ep
-- LEFT JOIN auth.users u ON u.id = ep.auth_user_id
-- WHERE lower(trim(ep.email)) = 'neelgaganat97@gmail.com'
--    OR ep.role IN ('ADMIN', 'SUPER_ADMIN')
-- ORDER BY ep.created_at ASC;
--
-- -- 0C. Inspect active triggers, RLS policies, and Realtime membership:
-- SELECT tgname, tgrelid::regclass AS table_name, proname AS function_name
-- FROM pg_trigger t
-- JOIN pg_proc p ON p.oid = t.tgfoid
-- WHERE NOT t.tgisinternal
--   AND tgrelid IN (
--     'public.employee_profiles'::regclass,
--     'public.user_projects'::regclass
--   );
--
-- SELECT schemaname, tablename, policyname, cmd, roles, qual, with_check
-- FROM pg_policies
-- WHERE (schemaname = 'public' AND tablename IN (
--     'employee_profiles', 'catalogue_manufacturers', 'catalogue_products',
--     'catalogue_import_jobs', 'user_projects', 'project_versions', 'project_attachments'
--   ))
--   OR (schemaname = 'storage' AND tablename = 'objects')
-- ORDER BY schemaname, tablename, policyname;
--
-- SELECT pubname, schemaname, tablename
-- FROM pg_publication_tables
-- WHERE pubname = 'supabase_realtime'
--   AND schemaname = 'public'
--   AND tablename IN ('employee_profiles', 'user_projects');

BEGIN;

-- ----------------------------------------------------------------------------
-- STEP 1: Fail-fast preflight verification of the sole Super Admin identity
-- Aborts cleanly with zero modifications if Production state does not match.
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_expected_uid constant uuid := '94fd4f13-09e4-4fa4-a83f-4900649b1ffc'::uuid;
  v_expected_email constant text := 'neelgaganat97@gmail.com';
  v_profile_count integer;
  v_profile public.employee_profiles;
  v_auth_email text;
  v_other_super_admins integer;
  v_unexpected_roles integer;
  v_role_typtype "char";
BEGIN
  -- Verify role column is text/varchar (not a PostgreSQL ENUM requiring out-of-tx ALTER TYPE)
  SELECT t.typtype INTO v_role_typtype
  FROM pg_attribute a
  JOIN pg_type t ON t.oid = a.atttypid
  WHERE a.attrelid = 'public.employee_profiles'::regclass
    AND a.attname = 'role'
    AND NOT a.attisdropped;

  IF v_role_typtype IS NULL THEN
    RAISE EXCEPTION 'Migration 007 aborted: public.employee_profiles.role column not found.';
  END IF;

  IF v_role_typtype = 'e' THEN
    RAISE EXCEPTION 'Migration 007 aborted: public.employee_profiles.role is a PostgreSQL ENUM type; run ALTER TYPE ... ADD VALUE ''SUPER_ADMIN'' outside a transaction before applying this migration.';
  END IF;

  -- Verify exactly one profile row exists for neelgaganat97@gmail.com and matches expected auth_user_id
  SELECT count(*) INTO v_profile_count
  FROM public.employee_profiles ep
  WHERE lower(trim(ep.email)) = v_expected_email;

  IF v_profile_count <> 1 THEN
    RAISE EXCEPTION 'Migration 007 aborted: expected exactly 1 employee_profiles row for %, found %.',
      v_expected_email, v_profile_count;
  END IF;

  SELECT * INTO v_profile
  FROM public.employee_profiles ep
  WHERE lower(trim(ep.email)) = v_expected_email;

  IF v_profile.auth_user_id IS DISTINCT FROM v_expected_uid THEN
    RAISE EXCEPTION 'Migration 007 aborted: % auth_user_id (%) does not match expected configured UUID (%). Run Step 0B to verify live identity before executing.',
      v_expected_email, v_profile.auth_user_id, v_expected_uid;
  END IF;

  IF (
    SELECT count(*)
    FROM public.employee_profiles ep
    WHERE ep.auth_user_id = v_expected_uid
  ) <> 1 THEN
    RAISE EXCEPTION 'Migration 007 aborted: expected exactly 1 employee_profiles row for auth_user_id %.',
      v_expected_uid;
  END IF;

  -- Verify matching auth.users record exists with the same email and UUID
  SELECT lower(trim(u.email)) INTO v_auth_email
  FROM auth.users u
  WHERE u.id = v_expected_uid;

  IF NOT FOUND OR v_auth_email IS DISTINCT FROM v_expected_email THEN
    RAISE EXCEPTION 'Migration 007 aborted: auth.users record for UUID % is missing or does not match %.',
      v_expected_uid, v_expected_email;
  END IF;

  IF v_profile.account_status IS DISTINCT FROM 'APPROVED' THEN
    RAISE EXCEPTION 'Migration 007 aborted: % must have account_status = APPROVED (found %).',
      v_expected_email, v_profile.account_status;
  END IF;

  IF v_profile.role NOT IN ('ADMIN', 'SUPER_ADMIN') THEN
    RAISE EXCEPTION 'Migration 007 aborted: % must currently have role ADMIN or SUPER_ADMIN (found %).',
      v_expected_email, v_profile.role;
  END IF;

  -- Ensure no other account holds SUPER_ADMIN
  SELECT count(*) INTO v_other_super_admins
  FROM public.employee_profiles ep
  WHERE ep.role = 'SUPER_ADMIN'
    AND ep.auth_user_id <> v_expected_uid;

  IF v_other_super_admins > 0 THEN
    RAISE EXCEPTION 'Migration 007 aborted: found % unexpected SUPER_ADMIN row(s) belonging to other accounts.',
      v_other_super_admins;
  END IF;

  -- Ensure no unrecognized role values exist before updating the CHECK constraint
  SELECT count(*) INTO v_unexpected_roles
  FROM public.employee_profiles ep
  WHERE ep.role NOT IN ('SUPER_ADMIN', 'ADMIN', 'EMPLOYEE');

  IF v_unexpected_roles > 0 THEN
    RAISE EXCEPTION 'Migration 007 aborted: found % row(s) with unrecognized role values outside (SUPER_ADMIN, ADMIN, EMPLOYEE).',
      v_unexpected_roles;
  END IF;
END
$$;

-- ----------------------------------------------------------------------------
-- STEP 2: Replace intended role CHECK constraint & enforce sole SUPER_ADMIN invariants
-- NOTE: Base CREATE TABLE public.employee_profiles predates Migration 001 and is
-- not present in migrations 001-006. This step NEVER dynamically drops CHECK
-- constraints. Instead, it aborts cleanly if any unexpected single-column CHECK
-- constraint on `role` exists besides `employee_profiles_role_check`, preserving
-- all unrelated constraints and replacing ONLY `employee_profiles_role_check`.
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_role_attnum smallint;
  v_unexpected_constraints text;
BEGIN
  SELECT a.attnum INTO v_role_attnum
  FROM pg_attribute a
  WHERE a.attrelid = 'public.employee_profiles'::regclass
    AND a.attname = 'role'
    AND NOT a.attisdropped;

  SELECT string_agg(format('%I (%s)', c.conname, pg_get_constraintdef(c.oid)), '; ' ORDER BY c.conname)
  INTO v_unexpected_constraints
  FROM pg_constraint c
  WHERE c.conrelid = 'public.employee_profiles'::regclass
    AND c.contype = 'c'
    AND c.conkey = ARRAY[v_role_attnum]
    AND c.conname <> 'employee_profiles_role_check';

  IF v_unexpected_constraints IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 007 aborted: found unexpected single-column CHECK constraint(s) on public.employee_profiles.role: %. Run Step 0A to inspect and replace only the intended constraint by exact name.',
      v_unexpected_constraints;
  END IF;
END
$$;

ALTER TABLE public.employee_profiles
  DROP CONSTRAINT IF EXISTS employee_profiles_role_check;

ALTER TABLE public.employee_profiles
  ADD CONSTRAINT employee_profiles_role_check
  CHECK (role IN ('SUPER_ADMIN', 'ADMIN', 'EMPLOYEE'));

-- Restrict SUPER_ADMIN strictly to configured identity (neelgaganat97@gmail.com + expected auth_user_id + APPROVED status)
ALTER TABLE public.employee_profiles
  DROP CONSTRAINT IF EXISTS employee_profiles_super_admin_identity_check;

ALTER TABLE public.employee_profiles
  ADD CONSTRAINT employee_profiles_super_admin_identity_check
  CHECK (
    role <> 'SUPER_ADMIN'
    OR (
      lower(btrim(email)) = 'neelgaganat97@gmail.com'
      AND auth_user_id = '94fd4f13-09e4-4fa4-a83f-4900649b1ffc'::uuid
      AND account_status = 'APPROVED'
    )
  );

-- Enforce a maximum of one SUPER_ADMIN row across the entire table
CREATE UNIQUE INDEX IF NOT EXISTS employee_profiles_single_super_admin_idx
  ON public.employee_profiles ((true))
  WHERE role = 'SUPER_ADMIN';

-- Preserve safe defaults for new accounts
ALTER TABLE public.employee_profiles
  ALTER COLUMN role SET DEFAULT 'EMPLOYEE',
  ALTER COLUMN account_status SET DEFAULT 'PENDING';

-- ----------------------------------------------------------------------------
-- STEP 3: Update & add SECURITY DEFINER authorization helpers
-- Executed BEFORE promoting neelgaganat97@gmail.com so admin access is never
-- interrupted at any point.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_approved_admin()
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
      AND ep.role IN ('ADMIN', 'SUPER_ADMIN')
      AND ep.account_status = 'APPROVED'
  );
$$;

REVOKE ALL ON FUNCTION public.is_approved_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_approved_admin() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.is_approved_super_admin()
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
      AND ep.auth_user_id = '94fd4f13-09e4-4fa4-a83f-4900649b1ffc'::uuid
      AND lower(trim(ep.email)) = 'neelgaganat97@gmail.com'
      AND ep.role = 'SUPER_ADMIN'
      AND ep.account_status = 'APPROVED'
  );
$$;

REVOKE ALL ON FUNCTION public.is_approved_super_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_approved_super_admin() TO authenticated, service_role;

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
      AND ep.role IN ('EMPLOYEE', 'ADMIN', 'SUPER_ADMIN')
      AND ep.account_status = 'APPROVED'
  );
$$;

REVOKE ALL ON FUNCTION public.is_approved_employee() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_approved_employee() TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- STEP 4: Update employee_profiles mutation guard trigger (INSERT/UPDATE/DELETE)
-- Enforces sole SUPER_ADMIN immutability & Phase 2 role hierarchy in PostgreSQL.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_employee_profile_mutations()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_super_admin_uid constant uuid := '94fd4f13-09e4-4fa4-a83f-4900649b1ffc'::uuid;
  v_super_admin_email constant text := 'neelgaganat97@gmail.com';
  v_caller_uid uuid := auth.uid();
  v_is_admin boolean := false;
  v_is_super_admin boolean := false;
BEGIN
  IF v_caller_uid IS NOT NULL THEN
    v_is_admin := public.is_approved_admin();
    v_is_super_admin := public.is_approved_super_admin();
  END IF;

  -- Unconditionally reject DELETE on the sole SUPER_ADMIN (including self and service_role)
  IF TG_OP = 'DELETE' THEN
    IF OLD.role = 'SUPER_ADMIN'
       OR OLD.auth_user_id = v_super_admin_uid
       OR lower(trim(coalesce(OLD.email, ''))) = v_super_admin_email THEN
      RAISE EXCEPTION 'The sole Super Admin profile is immutable and cannot be deleted.'
        USING ERRCODE = '42501';
    END IF;

    IF v_caller_uid IS NOT NULL THEN
      IF NOT v_is_admin THEN
        RAISE EXCEPTION 'Forbidden: Approved administrator privileges required.'
          USING ERRCODE = '42501';
      END IF;
      IF OLD.auth_user_id = v_caller_uid THEN
        RAISE EXCEPTION 'Administrators cannot delete their own account.'
          USING ERRCODE = '42501';
      END IF;
      IF OLD.role = 'ADMIN' AND NOT v_is_super_admin THEN
        RAISE EXCEPTION 'Only the Super Admin can delete Administrator accounts.'
          USING ERRCODE = '42501';
      END IF;
    END IF;

    RETURN OLD;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.email := lower(trim(coalesce(NEW.email, '')));
    NEW.username := lower(trim(coalesce(NEW.username, '')));
    NEW.employee_id := upper(trim(coalesce(NEW.employee_id, '')));
    NEW.full_name := trim(coalesce(NEW.full_name, ''));
    NEW.mobile := trim(coalesce(NEW.mobile, ''));

    -- Never allow creating a SUPER_ADMIN via INSERT or impersonating the Super Admin identity
    IF NEW.role = 'SUPER_ADMIN' THEN
      RAISE EXCEPTION 'The SUPER_ADMIN role cannot be created via INSERT; only the one-time migration promotion of the designated ADMIN account is permitted.'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.auth_user_id = v_super_admin_uid OR NEW.email = v_super_admin_email THEN
      RAISE EXCEPTION 'The designated Super Admin identity cannot be impersonated.'
        USING ERRCODE = '42501';
    END IF;

    -- Any authenticated non-admin insert MUST strictly be own EMPLOYEE + PENDING row
    IF v_caller_uid IS NOT NULL AND NOT v_is_admin THEN
      IF NEW.auth_user_id IS DISTINCT FROM v_caller_uid THEN
        RAISE EXCEPTION 'Cannot create an employee profile for another user.'
          USING ERRCODE = '42501';
      END IF;
      IF NEW.role IS DISTINCT FROM 'EMPLOYEE' THEN
        RAISE EXCEPTION 'Self-registration must use EMPLOYEE role.'
          USING ERRCODE = '42501';
      END IF;
      IF NEW.account_status IS DISTINCT FROM 'PENDING' THEN
        RAISE EXCEPTION 'Self-registration must start with PENDING status.'
          USING ERRCODE = '42501';
      END IF;
      IF NEW.approved_at IS NOT NULL OR NEW.approved_by IS NOT NULL THEN
        RAISE EXCEPTION 'Self-registration cannot set approval metadata.'
          USING ERRCODE = '42501';
      END IF;
    END IF;

    IF v_caller_uid IS NOT NULL AND v_is_admin AND NOT v_is_super_admin THEN
      IF NEW.role IS DISTINCT FROM 'EMPLOYEE' THEN
        RAISE EXCEPTION 'Only the Super Admin can assign Administrator roles.'
          USING ERRCODE = '42501';
      END IF;
    END IF;

    NEW.updated_at := now();
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id OR NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id THEN
      RAISE EXCEPTION 'Profile identity linkage cannot be modified.'
        USING ERRCODE = '42501';
    END IF;

    NEW.email := lower(trim(coalesce(NEW.email, '')));
    NEW.username := lower(trim(coalesce(NEW.username, '')));
    NEW.employee_id := upper(trim(coalesce(NEW.employee_id, '')));
    NEW.full_name := trim(coalesce(NEW.full_name, ''));
    NEW.mobile := trim(coalesce(NEW.mobile, ''));

    -- Complete post-promotion immutability: reject EVERY subsequent UPDATE on the SUPER_ADMIN
    -- profile (including by the Super Admin itself and by service_role).
    IF OLD.role = 'SUPER_ADMIN' THEN
      RAISE EXCEPTION 'The sole Super Admin profile is immutable and cannot be modified.'
        USING ERRCODE = '42501';
    END IF;

    -- Block any other account from impersonating the designated Super Admin email
    IF NEW.email = v_super_admin_email AND OLD.auth_user_id IS DISTINCT FROM v_super_admin_uid THEN
      RAISE EXCEPTION 'The Super Admin email address cannot be assigned to another account.'
        USING ERRCODE = '42501';
    END IF;

    -- Allow ONLY the one-time trusted migration promotion (APPROVED ADMIN -> SUPER_ADMIN)
    -- for the exact configured Super Admin identity, with zero unrelated profile changes.
    IF NEW.role = 'SUPER_ADMIN'
       OR OLD.auth_user_id = v_super_admin_uid
       OR lower(trim(coalesce(OLD.email, ''))) = v_super_admin_email THEN
      IF NOT (
        v_caller_uid IS NULL
        AND OLD.role = 'ADMIN'
        AND OLD.account_status = 'APPROVED'
        AND OLD.auth_user_id = v_super_admin_uid
        AND lower(trim(coalesce(OLD.email, ''))) = v_super_admin_email
        AND NEW.role = 'SUPER_ADMIN'
        AND NEW.account_status = 'APPROVED'
        AND NEW.email = v_super_admin_email
        AND NEW.full_name = trim(coalesce(OLD.full_name, ''))
        AND NEW.employee_id = upper(trim(coalesce(OLD.employee_id, '')))
        AND NEW.username = lower(trim(coalesce(OLD.username, '')))
        AND NEW.mobile = trim(coalesce(OLD.mobile, ''))
      ) THEN
        RAISE EXCEPTION 'The SUPER_ADMIN role cannot be assigned, transferred, or modified outside the one-time migration promotion.'
          USING ERRCODE = '42501';
      END IF;
    END IF;

    -- Authenticated non-admins cannot alter role, status, approval metadata, or identifiers
    IF v_caller_uid IS NOT NULL AND NOT v_is_admin THEN
      IF NEW.role IS DISTINCT FROM OLD.role
         OR NEW.account_status IS DISTINCT FROM OLD.account_status
         OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
         OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
         OR NEW.email IS DISTINCT FROM OLD.email
         OR NEW.username IS DISTINCT FROM OLD.username
         OR NEW.employee_id IS DISTINCT FROM OLD.employee_id THEN
        RAISE EXCEPTION 'Employees are not authorized to modify role, status, or account identifiers.'
          USING ERRCODE = '42501';
      END IF;
    END IF;

    -- Authenticated administrators (ADMIN and SUPER_ADMIN)
    IF v_caller_uid IS NOT NULL AND v_is_admin THEN
      IF OLD.auth_user_id = v_caller_uid THEN
        IF NEW.role IS DISTINCT FROM OLD.role OR NEW.account_status IS DISTINCT FROM OLD.account_status THEN
          RAISE EXCEPTION 'Administrators cannot modify their own role or account status.'
            USING ERRCODE = '42501';
        END IF;
      END IF;

      -- Standard ADMIN cannot modify other ADMIN accounts
      IF OLD.role = 'ADMIN' AND OLD.auth_user_id <> v_caller_uid AND NOT v_is_super_admin THEN
        RAISE EXCEPTION 'Only the Super Admin can modify Administrator accounts.'
          USING ERRCODE = '42501';
      END IF;

      -- Role changes strictly reserved for SUPER_ADMIN between EMPLOYEE and ADMIN
      IF NEW.role IS DISTINCT FROM OLD.role THEN
        IF NOT v_is_super_admin THEN
          RAISE EXCEPTION 'Only the Super Admin can change user roles.'
            USING ERRCODE = '42501';
        END IF;
        IF NEW.role NOT IN ('ADMIN', 'EMPLOYEE') THEN
          RAISE EXCEPTION 'Role can only be set to ADMIN or EMPLOYEE.'
            USING ERRCODE = '42501';
        END IF;
        IF NEW.role = 'ADMIN' AND NEW.account_status IS DISTINCT FROM 'APPROVED' THEN
          RAISE EXCEPTION 'Only approved accounts can be promoted to Administrator.'
            USING ERRCODE = '22023';
        END IF;
      END IF;

      IF NEW.account_status = 'APPROVED' AND OLD.account_status IS DISTINCT FROM 'APPROVED' THEN
        NEW.approved_at := now();
        NEW.approved_by := v_caller_uid;
      END IF;
    END IF;

    NEW.updated_at := now();
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_employee_profile_mutations ON public.employee_profiles;
CREATE TRIGGER trg_guard_employee_profile_mutations
  BEFORE INSERT OR UPDATE OR DELETE ON public.employee_profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_employee_profile_mutations();

-- ----------------------------------------------------------------------------
-- STEP 5: Promote neelgaganat97@gmail.com to sole SUPER_ADMIN
-- Safe because is_approved_admin() already recognizes SUPER_ADMIN (Step 3).
-- Leaves all other ADMIN and EMPLOYEE rows completely untouched.
-- ----------------------------------------------------------------------------
UPDATE public.employee_profiles
SET
  role = 'SUPER_ADMIN',
  account_status = 'APPROVED',
  approved_at = coalesce(approved_at, now()),
  updated_at = now()
WHERE auth_user_id = '94fd4f13-09e4-4fa4-a83f-4900649b1ffc'::uuid
  AND lower(trim(email)) = 'neelgaganat97@gmail.com'
  AND role IS DISTINCT FROM 'SUPER_ADMIN';

-- ----------------------------------------------------------------------------
-- STEP 6: Update Administrative RPCs & Add super_admin_set_employee_role()
-- Enforces Phase 2 role hierarchy consistently with server.ts and authService.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_list_employee_profiles()
RETURNS TABLE (
  id uuid,
  auth_user_id uuid,
  full_name text,
  employee_id text,
  username text,
  email text,
  mobile text,
  role text,
  account_status text,
  approved_at timestamptz,
  approved_by uuid,
  created_at timestamptz,
  updated_at timestamptz,
  email_confirmed_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_approved_admin() THEN
    RAISE EXCEPTION 'Forbidden: Approved administrator privileges required.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    ep.id,
    ep.auth_user_id,
    ep.full_name,
    ep.employee_id,
    ep.username,
    ep.email,
    ep.mobile,
    ep.role::text,
    ep.account_status::text,
    ep.approved_at,
    ep.approved_by,
    ep.created_at,
    ep.updated_at,
    u.email_confirmed_at
  FROM public.employee_profiles ep
  LEFT JOIN auth.users u ON u.id = ep.auth_user_id
  ORDER BY
    CASE WHEN ep.account_status = 'PENDING' THEN 0 ELSE 1 END,
    ep.created_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_employee_profiles() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_employee_profiles() TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_get_employee_profile(
  p_profile_id uuid
)
RETURNS TABLE (
  id uuid,
  auth_user_id uuid,
  full_name text,
  employee_id text,
  username text,
  email text,
  mobile text,
  role text,
  account_status text,
  approved_at timestamptz,
  approved_by uuid,
  created_at timestamptz,
  updated_at timestamptz,
  email_confirmed_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_approved_admin() THEN
    RAISE EXCEPTION 'Forbidden: Approved administrator privileges required.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    ep.id,
    ep.auth_user_id,
    ep.full_name,
    ep.employee_id,
    ep.username,
    ep.email,
    ep.mobile,
    ep.role::text,
    ep.account_status::text,
    ep.approved_at,
    ep.approved_by,
    ep.created_at,
    ep.updated_at,
    u.email_confirmed_at
  FROM public.employee_profiles ep
  LEFT JOIN auth.users u ON u.id = ep.auth_user_id
  WHERE ep.id = p_profile_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Employee profile not found.';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_get_employee_profile(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_get_employee_profile(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_update_employee_status(
  p_profile_id uuid,
  p_new_status text
)
RETURNS public.employee_profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_super_admin_uid constant uuid := '94fd4f13-09e4-4fa4-a83f-4900649b1ffc'::uuid;
  v_super_admin_email constant text := 'neelgaganat97@gmail.com';
  v_admin_uid uuid := auth.uid();
  v_is_super_admin boolean := false;
  v_target public.employee_profiles;
  v_updated public.employee_profiles;
BEGIN
  IF v_admin_uid IS NULL OR NOT public.is_approved_admin() THEN
    RAISE EXCEPTION 'Forbidden: Approved administrator privileges required.'
      USING ERRCODE = '42501';
  END IF;

  v_is_super_admin := public.is_approved_super_admin();

  IF p_new_status NOT IN ('APPROVED', 'REJECTED', 'SUSPENDED') THEN
    RAISE EXCEPTION 'Invalid target account status: %', p_new_status;
  END IF;

  SELECT * INTO v_target
  FROM public.employee_profiles
  WHERE id = p_profile_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Employee profile not found.';
  END IF;

  IF v_target.auth_user_id = v_admin_uid THEN
    RAISE EXCEPTION 'Administrators cannot modify their own account status.'
      USING ERRCODE = '42501';
  END IF;

  IF v_target.role = 'SUPER_ADMIN'
     OR v_target.auth_user_id = v_super_admin_uid
     OR lower(trim(coalesce(v_target.email, ''))) = v_super_admin_email THEN
    RAISE EXCEPTION 'The Super Admin account cannot be modified through employee management actions.'
      USING ERRCODE = '42501';
  END IF;

  IF v_target.role = 'ADMIN' AND NOT v_is_super_admin THEN
    RAISE EXCEPTION 'Only the Super Admin can modify Administrator accounts.'
      USING ERRCODE = '42501';
  END IF;

  IF v_target.role NOT IN ('EMPLOYEE', 'ADMIN') THEN
    RAISE EXCEPTION 'Target account role cannot be modified.'
      USING ERRCODE = '42501';
  END IF;

  UPDATE public.employee_profiles
  SET
    account_status = p_new_status,
    approved_at = CASE WHEN p_new_status = 'APPROVED' THEN now() ELSE approved_at END,
    approved_by = CASE WHEN p_new_status = 'APPROVED' THEN v_admin_uid ELSE approved_by END,
    updated_at = now()
  WHERE id = p_profile_id
    AND role = v_target.role
    AND role <> 'SUPER_ADMIN'
  RETURNING * INTO v_updated;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target employee profile could not be updated.'
      USING ERRCODE = '42501';
  END IF;

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_update_employee_status(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_employee_status(uuid, text) TO authenticated;

-- Remove legacy Migration 006 RPCs that directly mutated Supabase Auth internal
-- tables (UPDATE auth.users / UPDATE auth.identities / DELETE FROM auth.users).
-- All employee email/password edits and account deletions MUST go through the
-- authenticated server-side Express routes using the Supabase Auth Admin API
-- (PATCH /api/admin/employees/:profileId and DELETE /api/admin/employees/:profileId).
DROP FUNCTION IF EXISTS public.admin_update_employee_profile(uuid, text, text, text, text, text, text);
DROP FUNCTION IF EXISTS public.admin_delete_employee_profile(uuid);

-- Super-Admin-only role transition RPC (EMPLOYEE <-> ADMIN)
CREATE OR REPLACE FUNCTION public.super_admin_set_employee_role(
  p_profile_id uuid,
  p_new_role text
)
RETURNS TABLE (
  id uuid,
  auth_user_id uuid,
  full_name text,
  employee_id text,
  username text,
  email text,
  mobile text,
  role text,
  account_status text,
  approved_at timestamptz,
  approved_by uuid,
  created_at timestamptz,
  updated_at timestamptz,
  email_confirmed_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_super_admin_uid constant uuid := '94fd4f13-09e4-4fa4-a83f-4900649b1ffc'::uuid;
  v_super_admin_email constant text := 'neelgaganat97@gmail.com';
  v_caller_uid uuid := auth.uid();
  v_next_role text := upper(trim(coalesce(p_new_role, '')));
  v_target public.employee_profiles;
BEGIN
  IF v_caller_uid IS NULL OR NOT public.is_approved_super_admin() THEN
    RAISE EXCEPTION 'Forbidden: Only the approved Super Admin can change user roles.'
      USING ERRCODE = '42501';
  END IF;

  IF v_next_role = 'SUPER_ADMIN' THEN
    RAISE EXCEPTION 'The Super Admin role cannot be assigned or transferred.'
      USING ERRCODE = '42501';
  END IF;

  IF v_next_role NOT IN ('ADMIN', 'EMPLOYEE') THEN
    RAISE EXCEPTION 'Target role must be either ADMIN or EMPLOYEE.'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_target
  FROM public.employee_profiles ep
  WHERE ep.id = p_profile_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Employee profile not found.';
  END IF;

  IF v_target.auth_user_id = v_caller_uid THEN
    RAISE EXCEPTION 'Super Admin cannot promote or demote their own account.'
      USING ERRCODE = '42501';
  END IF;

  IF v_target.role = 'SUPER_ADMIN'
     OR v_target.auth_user_id = v_super_admin_uid
     OR lower(trim(coalesce(v_target.email, ''))) = v_super_admin_email THEN
    RAISE EXCEPTION 'The Super Admin account role cannot be modified or demoted.'
      USING ERRCODE = '42501';
  END IF;

  IF v_target.role NOT IN ('EMPLOYEE', 'ADMIN') THEN
    RAISE EXCEPTION 'Target account role cannot be modified.'
      USING ERRCODE = '42501';
  END IF;

  IF v_next_role = 'ADMIN' AND v_target.account_status IS DISTINCT FROM 'APPROVED' THEN
    RAISE EXCEPTION 'Only approved accounts can be promoted to Administrator.'
      USING ERRCODE = '22023';
  END IF;

  IF v_target.role IS DISTINCT FROM v_next_role THEN
    UPDATE public.employee_profiles ep
    SET
      role = v_next_role,
      updated_at = now()
    WHERE ep.id = p_profile_id
      AND ep.role = v_target.role
      AND ep.role <> 'SUPER_ADMIN';

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Target employee role could not be updated.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN QUERY
  SELECT
    ep.id,
    ep.auth_user_id,
    ep.full_name,
    ep.employee_id,
    ep.username,
    ep.email,
    ep.mobile,
    ep.role::text,
    ep.account_status::text,
    ep.approved_at,
    ep.approved_by,
    ep.created_at,
    ep.updated_at,
    u.email_confirmed_at
  FROM public.employee_profiles ep
  LEFT JOIN auth.users u ON u.id = ep.auth_user_id
  WHERE ep.id = p_profile_id;
END;
$$;

REVOKE ALL ON FUNCTION public.super_admin_set_employee_role(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.super_admin_set_employee_role(uuid, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- STEP 7: Preserve non-recursive employee_profiles RLS & enable Realtime
-- Allows AuthContext to receive instant UPDATE/DELETE revocation events for
-- the signed-in user's own row while keeping RLS strictly non-recursive.
-- ----------------------------------------------------------------------------
REVOKE ALL ON TABLE public.employee_profiles FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.employee_profiles FROM authenticated;
GRANT SELECT ON TABLE public.employee_profiles TO authenticated;
GRANT ALL ON TABLE public.employee_profiles TO service_role;

ALTER TABLE public.employee_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_profiles FORCE ROW LEVEL SECURITY;
ALTER TABLE public.employee_profiles REPLICA IDENTITY FULL;

-- Remove known conflicting legacy policies from Migrations 001-003 (if any remain)
DROP POLICY IF EXISTS "Employees can read own profile" ON public.employee_profiles;
DROP POLICY IF EXISTS "Admins can read all employee profiles" ON public.employee_profiles;
DROP POLICY IF EXISTS "Employees can insert own pending profile" ON public.employee_profiles;
DROP POLICY IF EXISTS "Admins can update employee profiles" ON public.employee_profiles;
DROP POLICY IF EXISTS "employee_profiles_select_own" ON public.employee_profiles;
DROP POLICY IF EXISTS "employee_profiles_select_admin" ON public.employee_profiles;
DROP POLICY IF EXISTS "employee_profiles_insert_own_pending" ON public.employee_profiles;
DROP POLICY IF EXISTS "employee_profiles_update_admin" ON public.employee_profiles;
DROP POLICY IF EXISTS "Users can view own profile" ON public.employee_profiles;

CREATE POLICY "Users can view own profile"
  ON public.employee_profiles
  FOR SELECT
  TO authenticated
  USING (auth.uid() = auth_user_id);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.employee_profiles;
    EXCEPTION
      WHEN duplicate_object THEN NULL;
    END;
  END IF;
END
$$;

-- ----------------------------------------------------------------------------
-- STEP 8: Harden Central Product Catalogue RLS (Migration 004 tables)
-- - Blocks PENDING/REJECTED/SUSPENDED users from reading catalogue tables.
-- - Preserves read-only access for approved EMPLOYEE accounts.
-- - Grants full write access to approved ADMIN and SUPER_ADMIN accounts
--   (via updated public.is_approved_admin()).
-- ----------------------------------------------------------------------------
GRANT ALL ON TABLE public.catalogue_manufacturers TO service_role;
GRANT ALL ON TABLE public.catalogue_products TO service_role;
GRANT ALL ON TABLE public.catalogue_import_jobs TO service_role;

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
-- STEP 9: Harden Cloud Project Storage RLS & Owner Guard (Migration 005)
-- - Blocks PENDING/REJECTED/SUSPENDED users from accessing projects/storage.
-- - Restricts cross-user project management strictly to SUPER_ADMIN
--   (standard ADMIN and EMPLOYEE access their own projects only).
-- - Fixes project_attachments UPDATE policy to verify parent project ownership.
-- - Protects project_versions against UPDATE (REVOKE UPDATE + no UPDATE policy)
--   while preserving Migration 005's DELETE policy narrowed to approved owner or SUPER_ADMIN.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.bluespace_guard_project_owner()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id THEN
    IF auth.uid() IS NOT NULL AND NOT public.is_approved_super_admin() THEN
      RAISE EXCEPTION 'Only the approved Super Admin may reassign project ownership.'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_user_projects_guard_owner ON public.user_projects;
CREATE TRIGGER trg_user_projects_guard_owner
  BEFORE UPDATE ON public.user_projects
  FOR EACH ROW
  EXECUTE FUNCTION public.bluespace_guard_project_owner();

REVOKE ALL ON TABLE public.user_projects FROM PUBLIC, anon;
REVOKE ALL ON TABLE public.project_versions FROM PUBLIC, anon;
REVOKE ALL ON TABLE public.project_attachments FROM PUBLIC, anon;
REVOKE UPDATE ON TABLE public.project_versions FROM authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.user_projects TO authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.project_versions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.project_attachments TO authenticated;
GRANT ALL ON TABLE public.user_projects TO service_role;
GRANT ALL ON TABLE public.project_versions TO service_role;
GRANT ALL ON TABLE public.project_attachments TO service_role;

ALTER TABLE public.user_projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_attachments ENABLE ROW LEVEL SECURITY;

-- user_projects policies
DROP POLICY IF EXISTS "Users and admins can select user_projects" ON public.user_projects;
CREATE POLICY "Users and admins can select user_projects"
  ON public.user_projects
  FOR SELECT
  TO authenticated
  USING (
    (owner_user_id = auth.uid() AND public.is_approved_employee())
    OR public.is_approved_super_admin()
  );

DROP POLICY IF EXISTS "Users and admins can insert user_projects" ON public.user_projects;
CREATE POLICY "Users and admins can insert user_projects"
  ON public.user_projects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    (owner_user_id = auth.uid() AND public.is_approved_employee())
    OR public.is_approved_super_admin()
  );

DROP POLICY IF EXISTS "Users and admins can update user_projects" ON public.user_projects;
CREATE POLICY "Users and admins can update user_projects"
  ON public.user_projects
  FOR UPDATE
  TO authenticated
  USING (
    (owner_user_id = auth.uid() AND public.is_approved_employee())
    OR public.is_approved_super_admin()
  )
  WITH CHECK (
    (owner_user_id = auth.uid() AND public.is_approved_employee())
    OR public.is_approved_super_admin()
  );

DROP POLICY IF EXISTS "Users and admins can delete user_projects" ON public.user_projects;
CREATE POLICY "Users and admins can delete user_projects"
  ON public.user_projects
  FOR DELETE
  TO authenticated
  USING (
    (owner_user_id = auth.uid() AND public.is_approved_employee())
    OR public.is_approved_super_admin()
  );

-- project_versions policies:
-- Strictly protected against UPDATE (REVOKE UPDATE + no UPDATE policy).
-- Preserves Migration 005's pre-existing DELETE policy narrowed to approved owner
-- or SUPER_ADMIN without adding any new version deletion capability.
DROP POLICY IF EXISTS "Users and admins can select project_versions" ON public.project_versions;
CREATE POLICY "Users and admins can select project_versions"
  ON public.project_versions
  FOR SELECT
  TO authenticated
  USING (
    (owner_user_id = auth.uid() AND public.is_approved_employee())
    OR public.is_approved_super_admin()
  );

DROP POLICY IF EXISTS "Users and admins can insert project_versions" ON public.project_versions;
CREATE POLICY "Users and admins can insert project_versions"
  ON public.project_versions
  FOR INSERT
  TO authenticated
  WITH CHECK (
    (
      (owner_user_id = auth.uid() AND public.is_approved_employee())
      OR public.is_approved_super_admin()
    )
    AND EXISTS (
      SELECT 1
      FROM public.user_projects p
      WHERE p.id = project_versions.project_id
        AND p.owner_user_id = project_versions.owner_user_id
        AND (
          (p.owner_user_id = auth.uid() AND public.is_approved_employee())
          OR public.is_approved_super_admin()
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
    OR public.is_approved_super_admin()
  );

-- project_attachments policies (strictly verifies parent project & owner match)
DROP POLICY IF EXISTS "Users and admins can select project_attachments" ON public.project_attachments;
CREATE POLICY "Users and admins can select project_attachments"
  ON public.project_attachments
  FOR SELECT
  TO authenticated
  USING (
    (owner_user_id = auth.uid() AND public.is_approved_employee())
    OR public.is_approved_super_admin()
  );

DROP POLICY IF EXISTS "Users and admins can insert project_attachments" ON public.project_attachments;
CREATE POLICY "Users and admins can insert project_attachments"
  ON public.project_attachments
  FOR INSERT
  TO authenticated
  WITH CHECK (
    (
      (owner_user_id = auth.uid() AND public.is_approved_employee())
      OR public.is_approved_super_admin()
    )
    AND EXISTS (
      SELECT 1
      FROM public.user_projects p
      WHERE p.id = project_attachments.project_id
        AND p.owner_user_id = project_attachments.owner_user_id
        AND (
          (p.owner_user_id = auth.uid() AND public.is_approved_employee())
          OR public.is_approved_super_admin()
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
    OR public.is_approved_super_admin()
  )
  WITH CHECK (
    (
      (owner_user_id = auth.uid() AND public.is_approved_employee())
      OR public.is_approved_super_admin()
    )
    AND EXISTS (
      SELECT 1
      FROM public.user_projects p
      WHERE p.id = project_attachments.project_id
        AND p.owner_user_id = project_attachments.owner_user_id
        AND (
          (p.owner_user_id = auth.uid() AND public.is_approved_employee())
          OR public.is_approved_super_admin()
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
    OR public.is_approved_super_admin()
  );

-- Private storage bucket 'project-assets' policies (owner if approved, or sole SUPER_ADMIN)
DROP POLICY IF EXISTS "Project assets select by owner or admin" ON storage.objects;
CREATE POLICY "Project assets select by owner or admin"
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'project-assets'
    AND (
      ((storage.foldername(name))[1] = auth.uid()::text AND public.is_approved_employee())
      OR public.is_approved_super_admin()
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
      OR public.is_approved_super_admin()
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
      OR public.is_approved_super_admin()
    )
  )
  WITH CHECK (
    bucket_id = 'project-assets'
    AND (
      ((storage.foldername(name))[1] = auth.uid()::text AND public.is_approved_employee())
      OR public.is_approved_super_admin()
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
      OR public.is_approved_super_admin()
    )
  );

-- ----------------------------------------------------------------------------
-- STEP 10: In-transaction post-migration security & integrity assertions
-- Rolls back the entire transaction automatically if any invariant fails.
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_super_admin_count integer;
  v_super_admin_uid uuid;
  v_super_admin_email text;
  v_super_admin_status text;
  v_fn_sig text;
  v_fn_oid oid;
  v_public_exec boolean;
  v_rls_enabled boolean;
  v_rls_forced boolean;
  v_replident "char";
  v_tbl text;
  v_conflicting_policies text;
BEGIN
  -- 1. Verify sole SUPER_ADMIN row and constraints/index
  SELECT count(*) INTO v_super_admin_count
  FROM public.employee_profiles
  WHERE role = 'SUPER_ADMIN';

  IF v_super_admin_count <> 1 THEN
    RAISE EXCEPTION 'Post-check failed: expected exactly 1 SUPER_ADMIN, found %.', v_super_admin_count;
  END IF;

  SELECT auth_user_id, lower(trim(email)), account_status
  INTO v_super_admin_uid, v_super_admin_email, v_super_admin_status
  FROM public.employee_profiles
  WHERE role = 'SUPER_ADMIN';

  IF v_super_admin_uid IS DISTINCT FROM '94fd4f13-09e4-4fa4-a83f-4900649b1ffc'::uuid
     OR v_super_admin_email IS DISTINCT FROM 'neelgaganat97@gmail.com'
     OR v_super_admin_status IS DISTINCT FROM 'APPROVED' THEN
    RAISE EXCEPTION 'Post-check failed: sole SUPER_ADMIN identity mismatch.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.employee_profiles'::regclass
      AND conname = 'employee_profiles_role_check'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.employee_profiles'::regclass
      AND conname = 'employee_profiles_super_admin_identity_check'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public'
      AND tablename = 'employee_profiles'
      AND indexname = 'employee_profiles_single_super_admin_idx'
  ) THEN
    RAISE EXCEPTION 'Post-check failed: required SUPER_ADMIN constraints or unique index missing on public.employee_profiles.';
  END IF;

  -- 2. Verify PUBLIC (grantee OID 0) and anon have NO EXECUTE on privileged helpers/RPCs
  --    and confirm legacy direct auth.users/auth.identities mutating RPCs are removed.
  FOREACH v_fn_sig IN ARRAY ARRAY[
    'public.is_approved_admin()',
    'public.is_approved_super_admin()',
    'public.is_approved_employee()',
    'public.admin_list_employee_profiles()',
    'public.admin_get_employee_profile(uuid)',
    'public.admin_update_employee_status(uuid, text)',
    'public.super_admin_set_employee_role(uuid, text)'
  ]
  LOOP
    v_fn_oid := v_fn_sig::regprocedure::oid;

    SELECT EXISTS (
      SELECT 1
      FROM pg_proc p
      CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
      WHERE p.oid = v_fn_oid
        AND a.grantee = 0
        AND a.privilege_type = 'EXECUTE'
    ) INTO v_public_exec;

    IF v_public_exec THEN
      RAISE EXCEPTION 'Post-check failed: PUBLIC retains EXECUTE on %.', v_fn_sig;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
       AND has_function_privilege('anon', v_fn_oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'Post-check failed: anon retains EXECUTE on %.', v_fn_sig;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated')
       AND NOT has_function_privilege('authenticated', v_fn_oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'Post-check failed: authenticated is missing EXECUTE on %.', v_fn_sig;
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname IN ('admin_update_employee_profile', 'admin_delete_employee_profile')
  ) THEN
    RAISE EXCEPTION 'Post-check failed: legacy direct auth-mutating RPCs still exist in public schema.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND (
        p.prosrc ~* 'update\s+auth\.(users|identities)\y'
        OR p.prosrc ~* 'delete\s+from\s+auth\.(users|identities)\y'
        OR p.prosrc ~* 'insert\s+into\s+auth\.(users|identities)\y'
      )
  ) THEN
    RAISE EXCEPTION 'Post-check failed: found public schema function directly mutating auth.users or auth.identities.';
  END IF;

  -- 3. Verify employee_profiles RLS + FORCE RLS + REPLICA IDENTITY FULL + no conflicting policies/grants
  SELECT relrowsecurity, relforcerowsecurity, relreplident
  INTO v_rls_enabled, v_rls_forced, v_replident
  FROM pg_class
  WHERE oid = 'public.employee_profiles'::regclass;

  IF NOT v_rls_enabled OR NOT v_rls_forced OR v_replident <> 'f' THEN
    RAISE EXCEPTION 'Post-check failed: employee_profiles RLS/FORCE RLS/REPLICA IDENTITY FULL check failed.';
  END IF;

  SELECT string_agg(policyname, ', ' ORDER BY policyname)
  INTO v_conflicting_policies
  FROM pg_policies
  WHERE schemaname = 'public'
    AND tablename = 'employee_profiles'
    AND policyname <> 'Users can view own profile';

  IF v_conflicting_policies IS NOT NULL THEN
    RAISE EXCEPTION 'Post-check failed: conflicting RLS policy/policies found on public.employee_profiles: %.',
      v_conflicting_policies;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated')
     AND (
       has_table_privilege('authenticated', 'public.employee_profiles', 'INSERT')
       OR has_table_privilege('authenticated', 'public.employee_profiles', 'UPDATE')
       OR has_table_privilege('authenticated', 'public.employee_profiles', 'DELETE')
     ) THEN
    RAISE EXCEPTION 'Post-check failed: authenticated retains direct write privileges on public.employee_profiles.';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
     AND (
       has_table_privilege('anon', 'public.employee_profiles', 'SELECT')
       OR has_table_privilege('anon', 'public.employee_profiles', 'INSERT')
       OR has_table_privilege('anon', 'public.employee_profiles', 'UPDATE')
       OR has_table_privilege('anon', 'public.employee_profiles', 'DELETE')
     ) THEN
    RAISE EXCEPTION 'Post-check failed: anon retains table privileges on public.employee_profiles.';
  END IF;

  -- 4. Verify Realtime publication includes employee_profiles & user_projects when publication exists
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'employee_profiles'
    ) THEN
      RAISE EXCEPTION 'Post-check failed: public.employee_profiles missing from supabase_realtime.';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'user_projects'
    ) THEN
      RAISE EXCEPTION 'Post-check failed: public.user_projects missing from supabase_realtime.';
    END IF;
  END IF;

  -- 5. Verify RLS enabled on project tables and project_versions stays protected against UPDATE
  FOREACH v_tbl IN ARRAY ARRAY['public.user_projects', 'public.project_versions', 'public.project_attachments']
  LOOP
    SELECT relrowsecurity INTO v_rls_enabled
    FROM pg_class
    WHERE oid = v_tbl::regclass;

    IF NOT coalesce(v_rls_enabled, false) THEN
      RAISE EXCEPTION 'Post-check failed: RLS is not enabled on %.', v_tbl;
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'project_versions'
      AND cmd = 'UPDATE'
  ) THEN
    RAISE EXCEPTION 'Post-check failed: unexpected UPDATE policy found on public.project_versions.';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated')
     AND has_table_privilege('authenticated', 'public.project_versions', 'UPDATE') THEN
    RAISE EXCEPTION 'Post-check failed: authenticated retains UPDATE privilege on public.project_versions.';
  END IF;

  -- 6. Verify no conflicting or legacy is_approved_admin() RLS policies on project tables
  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN ('user_projects', 'project_versions', 'project_attachments')
      AND (
        coalesce(qual, '') ILIKE '%is_approved_admin%'
        OR coalesce(with_check, '') ILIKE '%is_approved_admin%'
      )
  ) THEN
    RAISE EXCEPTION 'Post-check failed: found legacy is_approved_admin() reference in project RLS policies.';
  END IF;

  SELECT string_agg(tablename || '.' || policyname, ', ' ORDER BY tablename, policyname)
  INTO v_conflicting_policies
  FROM pg_policies
  WHERE schemaname = 'public'
    AND (
      (tablename = 'user_projects' AND policyname NOT IN (
        'Users and admins can select user_projects',
        'Users and admins can insert user_projects',
        'Users and admins can update user_projects',
        'Users and admins can delete user_projects'
      ))
      OR (tablename = 'project_versions' AND policyname NOT IN (
        'Users and admins can select project_versions',
        'Users and admins can insert project_versions',
        'Users and admins can delete project_versions'
      ))
      OR (tablename = 'project_attachments' AND policyname NOT IN (
        'Users and admins can select project_attachments',
        'Users and admins can insert project_attachments',
        'Users and admins can update project_attachments',
        'Users and admins can delete project_attachments'
      ))
    );

  IF v_conflicting_policies IS NOT NULL THEN
    RAISE EXCEPTION 'Post-check failed: unexpected/conflicting RLS policy/policies found on project tables: %.',
      v_conflicting_policies;
  END IF;

  -- 7. Verify project-assets Storage policies have no legacy is_approved_admin() or conflicting bypasses
  --    (intentionally ignores unrelated buckets such as catalogue-images)
  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage'
      AND tablename = 'objects'
      AND (
        coalesce(qual, '') ILIKE '%project-assets%'
        OR coalesce(with_check, '') ILIKE '%project-assets%'
      )
      AND (
        coalesce(qual, '') ILIKE '%is_approved_admin%'
        OR coalesce(with_check, '') ILIKE '%is_approved_admin%'
      )
  ) THEN
    RAISE EXCEPTION 'Post-check failed: found legacy is_approved_admin() reference in project-assets Storage policies.';
  END IF;

  SELECT string_agg(policyname, ', ' ORDER BY policyname)
  INTO v_conflicting_policies
  FROM pg_policies
  WHERE schemaname = 'storage'
    AND tablename = 'objects'
    AND (
      coalesce(qual, '') ILIKE '%project-assets%'
      OR coalesce(with_check, '') ILIKE '%project-assets%'
    )
    AND policyname NOT IN (
      'Project assets select by owner or admin',
      'Project assets insert by owner or admin',
      'Project assets update by owner or admin',
      'Project assets delete by owner or admin'
    );

  IF v_conflicting_policies IS NOT NULL THEN
    RAISE EXCEPTION 'Post-check failed: unexpected/conflicting project-assets Storage policy/policies found: %.',
      v_conflicting_policies;
  END IF;
END
$$;

COMMIT;
