-- ============================================================================
-- BLUE SPACE — ADMIN EMPLOYEE EDIT & DELETE RPCs (ADDITIVE MIGRATION 006)
-- ============================================================================
-- Guarantees:
--   1. NON-DESTRUCTIVE & IDEMPOTENT: Preserves existing tables, triggers,
--      non-recursive RLS, and Super Admin accounts.
--   2. STRICT ADMIN RBAC: Every RPC checks `auth.uid() IS NOT NULL AND
--      public.is_approved_admin()`, blocks modifying/deleting self or any
--      ADMIN account, and pins `SET search_path`.
--   3. SYNCHRONIZED CREDENTIALS: Updates both `public.employee_profiles` and
--      `auth.users` (email, metadata, and bcrypt-hashed password via pgcrypto
--      when provided) and deletes both `public.employee_profiles` and
--      `auth.users` on employee deletion.
-- ============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. Admin RPC: Update an employee's profile details and optional password
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_update_employee_profile(
  p_profile_id uuid,
  p_full_name text,
  p_employee_id text,
  p_email text,
  p_mobile text,
  p_username text DEFAULT NULL,
  p_new_password text DEFAULT NULL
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
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_admin_uid uuid := auth.uid();
  v_target public.employee_profiles;
  v_full_name text;
  v_employee_id text;
  v_username text;
  v_email text;
  v_mobile text;
  v_password text;
BEGIN
  IF v_admin_uid IS NULL OR NOT public.is_approved_admin() THEN
    RAISE EXCEPTION 'Forbidden: Approved administrator privileges required.'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_target
  FROM public.employee_profiles ep
  WHERE ep.id = p_profile_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Employee profile not found.';
  END IF;

  IF v_target.auth_user_id = v_admin_uid THEN
    RAISE EXCEPTION 'Administrators cannot modify their own account through employee management.'
      USING ERRCODE = '42501';
  END IF;

  IF v_target.role = 'ADMIN' THEN
    RAISE EXCEPTION 'Administrator accounts cannot be modified through employee management actions.'
      USING ERRCODE = '42501';
  END IF;

  v_full_name := trim(coalesce(p_full_name, ''));
  v_employee_id := upper(trim(coalesce(p_employee_id, '')));
  v_username := coalesce(nullif(lower(trim(coalesce(p_username, ''))), ''), v_target.username);
  v_email := lower(trim(coalesce(p_email, '')));
  v_mobile := trim(coalesce(p_mobile, ''));
  v_password := nullif(coalesce(p_new_password, ''), '');

  IF char_length(v_full_name) < 2 OR char_length(v_full_name) > 100 THEN
    RAISE EXCEPTION 'Employee name must be between 2 and 100 characters.';
  END IF;

  IF v_employee_id = '' THEN
    RAISE EXCEPTION 'Employee ID is required.';
  END IF;

  IF v_username = '' THEN
    RAISE EXCEPTION 'Username is required.';
  END IF;

  IF v_email = '' OR position('@' in v_email) = 0 THEN
    RAISE EXCEPTION 'A valid email address is required.';
  END IF;

  IF v_mobile = '' THEN
    RAISE EXCEPTION 'Mobile number is required.';
  END IF;

  IF v_password IS NOT NULL AND char_length(v_password) < 8 THEN
    RAISE EXCEPTION 'Password must be at least 8 characters long.';
  END IF;

  -- Uniqueness checks across other profiles & auth accounts
  IF EXISTS (
    SELECT 1 FROM public.employee_profiles ep
    WHERE ep.id <> p_profile_id AND lower(ep.email) = v_email
  ) OR EXISTS (
    SELECT 1 FROM auth.users u
    WHERE u.id <> v_target.auth_user_id AND lower(u.email) = v_email
  ) THEN
    RAISE EXCEPTION 'An account with this email address already exists.'
      USING ERRCODE = '23505', DETAIL = 'employee_profiles_email_key';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.employee_profiles ep
    WHERE ep.id <> p_profile_id AND upper(ep.employee_id) = v_employee_id
  ) THEN
    RAISE EXCEPTION 'This Employee ID is already registered.'
      USING ERRCODE = '23505', DETAIL = 'employee_profiles_employee_id_key';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.employee_profiles ep
    WHERE ep.id <> p_profile_id AND lower(ep.username) = v_username
  ) THEN
    RAISE EXCEPTION 'This username is already taken.'
      USING ERRCODE = '23505', DETAIL = 'employee_profiles_username_key';
  END IF;

  -- Update public.employee_profiles (never alters role or account_status)
  UPDATE public.employee_profiles ep
  SET
    full_name = v_full_name,
    employee_id = v_employee_id,
    username = v_username,
    email = v_email,
    mobile = v_mobile,
    updated_at = now()
  WHERE ep.id = p_profile_id
    AND ep.role = 'EMPLOYEE';

  -- Synchronize auth.users email, user metadata, and optional bcrypt password hash
  UPDATE auth.users u
  SET
    email = v_email,
    email_confirmed_at = CASE
      WHEN lower(coalesce(u.email, '')) <> v_email THEN coalesce(u.email_confirmed_at, now())
      ELSE u.email_confirmed_at
    END,
    raw_user_meta_data = coalesce(u.raw_user_meta_data, '{}'::jsonb) || jsonb_build_object(
      'full_name', v_full_name,
      'employee_id', v_employee_id,
      'username', v_username,
      'mobile', v_mobile
    ),
    encrypted_password = CASE
      WHEN v_password IS NOT NULL THEN crypt(v_password, gen_salt('bf', 10))
      ELSE u.encrypted_password
    END,
    updated_at = now()
  WHERE u.id = v_target.auth_user_id;

  -- Keep email identity payload synchronized when email changed
  IF lower(coalesce(v_target.email, '')) <> v_email THEN
    UPDATE auth.identities i
    SET
      identity_data = coalesce(i.identity_data, '{}'::jsonb) || jsonb_build_object('email', v_email),
      updated_at = now()
    WHERE i.user_id = v_target.auth_user_id
      AND i.provider = 'email';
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

REVOKE ALL ON FUNCTION public.admin_update_employee_profile(uuid, text, text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_employee_profile(uuid, text, text, text, text, text, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 2. Admin RPC: Permanently delete an employee profile & stored auth account
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_delete_employee_profile(
  p_profile_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_admin_uid uuid := auth.uid();
  v_target public.employee_profiles;
BEGIN
  IF v_admin_uid IS NULL OR NOT public.is_approved_admin() THEN
    RAISE EXCEPTION 'Forbidden: Approved administrator privileges required.'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_target
  FROM public.employee_profiles ep
  WHERE ep.id = p_profile_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Employee profile not found.';
  END IF;

  IF v_target.auth_user_id = v_admin_uid THEN
    RAISE EXCEPTION 'Administrators cannot delete their own account.'
      USING ERRCODE = '42501';
  END IF;

  IF v_target.role = 'ADMIN' THEN
    RAISE EXCEPTION 'Administrator accounts cannot be deleted through employee management.'
      USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.employee_profiles ep
  WHERE ep.id = p_profile_id
    AND ep.role = 'EMPLOYEE';

  DELETE FROM auth.users u
  WHERE u.id = v_target.auth_user_id;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_delete_employee_profile(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_delete_employee_profile(uuid) TO authenticated;

COMMIT;
