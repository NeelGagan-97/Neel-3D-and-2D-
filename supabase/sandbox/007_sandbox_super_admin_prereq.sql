-- ============================================================================
-- Blue Space — SANDBOX-ONLY Prerequisite for Migration 007
-- File: supabase/sandbox/007_sandbox_super_admin_prereq.sql
--
-- WARNING: SANDBOX ENVIRONMENT ONLY — DO NOT RUN IN PRODUCTION.
--
-- Purpose:
--   Satisfies Migration 007 Step 6 prerequisites in a fresh/unseeded Sandbox
--   Supabase project where 'neelgaganat97@gmail.com' has no employee_profiles
--   record yet (or only has an auto-created EMPLOYEE / PENDING record).
--
-- Safety guarantees:
--   - NEVER inserts into, updates, or deletes from auth.users.
--     If 'neelgaganat97@gmail.com' does not yet exist in auth.users, create it
--     first via Supabase Sandbox Dashboard -> Authentication -> Users ->
--     Add user (with "Auto Confirm User" enabled).
--   - NEVER weakens or disables RLS policies, triggers, or foreign keys.
--   - Compatible with Migrations 001–005 (sets role = 'ADMIN', which satisfies
--     the pre-007 role CHECK constraint) and Migration 007 Step 6 (which then
--     promotes that verified APPROVED ADMIN to 'SUPER_ADMIN').
--   - Strictly idempotent: safe to re-run before or after Migration 007
--     (will never demote an existing APPROVED SUPER_ADMIN).
--   - Does NOT touch any other employee_profiles rows, catalogue tables, or
--     project tables.
--
-- Execution order in Supabase SANDBOX SQL Editor:
--   1. Run the Section A diagnostic query below to inspect auth.users and
--      public.employee_profiles in Sandbox.
--   2. If auth_users_count = 0, create 'neelgaganat97@gmail.com' in
--      Supabase Sandbox Dashboard -> Authentication -> Users -> Add user
--      (enable "Auto Confirm User"). Do NOT insert directly into auth.users.
--   3. Run this file (Section B) in Supabase Sandbox SQL Editor.
--   4. Run the Section C verification query to confirm readiness.
--   5. Run supabase/migrations/007_super_admin_rbac_and_catalogue_sync.sql
--      in Supabase Sandbox SQL Editor.
-- ============================================================================

-- ============================================================================
-- SECTION A: READ-ONLY DIAGNOSTIC QUERY (Run first in Supabase Sandbox)
-- ============================================================================
-- SELECT
--   u.id AS auth_user_id,
--   u.email AS auth_email,
--   u.email_confirmed_at,
--   ep.id AS profile_id,
--   ep.email AS profile_email,
--   ep.role,
--   ep.account_status,
--   ep.employee_id,
--   ep.username
-- FROM auth.users u
-- FULL OUTER JOIN public.employee_profiles ep
--   ON ep.auth_user_id = u.id
-- WHERE lower(coalesce(u.email, '')) = 'neelgaganat97@gmail.com'
--    OR lower(coalesce(ep.email, '')) = 'neelgaganat97@gmail.com';
-- ============================================================================

-- ============================================================================
-- SECTION B: IDEMPOTENT SANDBOX-ONLY PREREQUISITE BOOTSTRAP
-- ============================================================================
BEGIN;

DO $$
DECLARE
  v_target_email CONSTANT text := 'neelgaganat97@gmail.com';
  v_auth_count integer := 0;
  v_auth_user_id uuid;
  v_auth_meta jsonb;
  v_email_confirmed_at timestamptz;
  v_profile_by_email_count integer := 0;
  v_profile_by_uid_count integer := 0;
  v_profile_id uuid;
  v_profile_email text;
  v_current_role text;
  v_current_status text;
  v_uid_suffix text;
  v_full_name text;
  v_employee_id text;
  v_username text;
  v_mobile text;
  v_verified_count integer := 0;
BEGIN
  -- Guard 1: Must run from trusted SQL Editor / service maintenance context
  IF auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'Sandbox bootstrap aborted: must be executed from Supabase Sandbox SQL Editor (auth.uid() must be NULL).';
  END IF;

  -- Guard 2: Verify public.employee_profiles exists (Migrations 001-003 applied)
  IF to_regclass('public.employee_profiles') IS NULL THEN
    RAISE EXCEPTION 'Sandbox bootstrap aborted: public.employee_profiles does not exist. Apply Migrations 001-005 first.';
  END IF;

  -- Guard 3: Verify exact auth.users account already exists (never insert into auth.users)
  SELECT count(*)
  INTO v_auth_count
  FROM auth.users u
  WHERE lower(u.email) = v_target_email;

  IF v_auth_count = 0 THEN
    RAISE EXCEPTION 'Sandbox bootstrap aborted: % does not exist in auth.users. Create this user first in Supabase Sandbox Dashboard -> Authentication -> Users -> Add user (with Auto Confirm User enabled), then re-run this script.',
      v_target_email;
  ELSIF v_auth_count > 1 THEN
    RAISE EXCEPTION 'Sandbox bootstrap aborted: found % auth.users rows for % (expected exactly 1). Resolve duplicate Auth accounts before proceeding.',
      v_auth_count, v_target_email;
  END IF;

  SELECT u.id, coalesce(u.raw_user_meta_data, '{}'::jsonb), u.email_confirmed_at
  INTO v_auth_user_id, v_auth_meta, v_email_confirmed_at
  FROM auth.users u
  WHERE lower(u.email) = v_target_email;

  IF v_email_confirmed_at IS NULL THEN
    RAISE NOTICE 'Blue Space Sandbox Notice: auth.users account % (%) is not email-confirmed yet. Confirm it in Supabase Sandbox Dashboard -> Authentication -> Users before signing in.',
      v_target_email, v_auth_user_id;
  END IF;

  -- Guard 4: Detect any orphaned or mismatched profile linkage
  SELECT count(*)
  INTO v_profile_by_email_count
  FROM public.employee_profiles ep
  WHERE lower(ep.email) = v_target_email;

  SELECT count(*)
  INTO v_profile_by_uid_count
  FROM public.employee_profiles ep
  WHERE ep.auth_user_id = v_auth_user_id;

  IF v_profile_by_email_count > 1 THEN
    RAISE EXCEPTION 'Sandbox bootstrap aborted: found % employee_profiles rows with email % (expected 0 or 1).',
      v_profile_by_email_count, v_target_email;
  END IF;

  IF v_profile_by_email_count = 1 AND v_profile_by_uid_count = 0 THEN
    RAISE EXCEPTION 'Sandbox bootstrap aborted: an employee_profiles row for % already exists but is linked to a different auth_user_id (expected %). Inspect manually before proceeding.',
      v_target_email, v_auth_user_id;
  END IF;

  IF v_profile_by_uid_count = 1 THEN
    SELECT ep.id, lower(trim(ep.email)), ep.role, ep.account_status
    INTO v_profile_id, v_profile_email, v_current_role, v_current_status
    FROM public.employee_profiles ep
    WHERE ep.auth_user_id = v_auth_user_id;

    IF v_profile_email <> v_target_email THEN
      RAISE EXCEPTION 'Sandbox bootstrap aborted: employee_profiles row % for auth_user_id % has email "%" instead of "%". Inspect manually before proceeding.',
        v_profile_id, v_auth_user_id, coalesce(v_profile_email, '<NULL>'), v_target_email;
    END IF;

    IF v_current_role IN ('ADMIN', 'SUPER_ADMIN') AND v_current_status = 'APPROVED' THEN
      RAISE NOTICE 'Blue Space Sandbox Bootstrap: % (profile %, auth %) is already APPROVED with role=% — no changes needed.',
        v_target_email, v_profile_id, v_auth_user_id, v_current_role;
    ELSE
      -- Upgrade existing linked profile (e.g., auto-created EMPLOYEE/PENDING from
      -- Migration 003 trigger when user was created in Supabase Auth Dashboard)
      -- to APPROVED ADMIN so Migration 007 Step 6 can promote it to SUPER_ADMIN.
      UPDATE public.employee_profiles
      SET
        email = v_target_email,
        role = CASE WHEN role = 'SUPER_ADMIN' THEN 'SUPER_ADMIN' ELSE 'ADMIN' END,
        account_status = 'APPROVED',
        approved_at = coalesce(approved_at, now()),
        approved_by = coalesce(approved_by, v_auth_user_id),
        updated_at = now()
      WHERE id = v_profile_id
        AND auth_user_id = v_auth_user_id;

      RAISE NOTICE 'Blue Space Sandbox Bootstrap: Upgraded linked profile % for % (auth %) from (role=%, status=%) to APPROVED ADMIN.',
        v_profile_id, v_target_email, v_auth_user_id, coalesce(v_current_role, '<NULL>'), coalesce(v_current_status, '<NULL>');
    END IF;
  ELSE
    -- No employee_profiles row exists yet for this verified auth.users account;
    -- create a single linked APPROVED ADMIN profile compatible with Migrations 001-005.
    v_uid_suffix := substr(replace(v_auth_user_id::text, '-', ''), 1, 8);

    v_full_name := coalesce(
      nullif(trim(coalesce(v_auth_meta->>'full_name', '')), ''),
      split_part(v_target_email, '@', 1)
    );

    v_employee_id := upper(trim(coalesce(v_auth_meta->>'employee_id', '')));
    IF v_employee_id = '' OR EXISTS (
      SELECT 1 FROM public.employee_profiles WHERE upper(employee_id) = v_employee_id
    ) THEN
      v_employee_id := 'ADMIN-' || upper(v_uid_suffix);
      IF EXISTS (SELECT 1 FROM public.employee_profiles WHERE upper(employee_id) = v_employee_id) THEN
        v_employee_id := 'ADMIN-' || upper(substr(replace(v_auth_user_id::text, '-', ''), 1, 12));
      END IF;
    END IF;

    v_username := lower(trim(coalesce(v_auth_meta->>'username', '')));
    IF v_username = '' OR EXISTS (
      SELECT 1 FROM public.employee_profiles WHERE lower(username) = v_username
    ) THEN
      v_username := 'admin_' || lower(v_uid_suffix);
      IF EXISTS (SELECT 1 FROM public.employee_profiles WHERE lower(username) = v_username) THEN
        v_username := 'admin_' || lower(substr(replace(v_auth_user_id::text, '-', ''), 1, 12));
      END IF;
    END IF;

    v_mobile := trim(coalesce(v_auth_meta->>'mobile', ''));

    INSERT INTO public.employee_profiles (
      auth_user_id,
      full_name,
      employee_id,
      username,
      email,
      mobile,
      role,
      account_status,
      approved_at,
      approved_by
    )
    VALUES (
      v_auth_user_id,
      v_full_name,
      v_employee_id,
      v_username,
      v_target_email,
      v_mobile,
      'ADMIN',
      'APPROVED',
      now(),
      v_auth_user_id
    )
    RETURNING id INTO v_profile_id;

    RAISE NOTICE 'Blue Space Sandbox Bootstrap: Created linked APPROVED ADMIN profile % for % (auth %).',
      v_profile_id, v_target_email, v_auth_user_id;
  END IF;

  -- Post-check: Confirm exact Migration 007 Step 6 preconditions are satisfied
  SELECT count(*)
  INTO v_verified_count
  FROM public.employee_profiles ep
  INNER JOIN auth.users u ON u.id = ep.auth_user_id
  WHERE lower(ep.email) = v_target_email
    AND lower(u.email) = v_target_email
    AND ep.account_status = 'APPROVED'
    AND ep.role IN ('ADMIN', 'SUPER_ADMIN');

  IF v_verified_count <> 1 THEN
    RAISE EXCEPTION 'Sandbox bootstrap verification failed: expected 1 verified APPROVED ADMIN/SUPER_ADMIN linkage for %, found %.',
      v_target_email, v_verified_count;
  END IF;
END
$$;

COMMIT;

-- ============================================================================
-- SECTION C: READ-ONLY PRE-MIGRATION 007 VERIFICATION (Run before Migration 007)
-- ============================================================================
-- SELECT
--   ep.id AS profile_id,
--   ep.auth_user_id,
--   ep.full_name,
--   ep.employee_id,
--   ep.username,
--   ep.email AS profile_email,
--   u.email AS auth_email,
--   u.email_confirmed_at,
--   ep.role,
--   ep.account_status,
--   ep.approved_at
-- FROM public.employee_profiles ep
-- INNER JOIN auth.users u ON u.id = ep.auth_user_id
-- WHERE lower(ep.email) = 'neelgaganat97@gmail.com'
--   AND lower(u.email) = 'neelgaganat97@gmail.com';
-- Expected: exactly 1 row with role = 'ADMIN' (or 'SUPER_ADMIN') and account_status = 'APPROVED'.
-- ============================================================================
