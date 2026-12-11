-- ============================================================================
-- BLUE SPACE — SUPER_ADMIN / ADMIN / EMPLOYEE RBAC & LIVE CATALOGUE SYNC
-- ADDITIVE, IDEMPOTENT MIGRATION 007 (HARDENED FOR VERIFIED LIVE SCHEMA)
-- ============================================================================
-- Verified Live Database Baseline:
--   - public.employee_profiles.role is TEXT (not a PostgreSQL enum).
--   - 4 existing approved profiles (1 ADMIN + 3 EMPLOYEE) — all preserved.
--   - 1,606 existing rows in public.catalogue_products — all preserved.
--   - 9 existing RLS policies across catalogue_manufacturers, catalogue_products,
--     and catalogue_import_jobs rely on public.is_approved_admin() — all preserved.
--   - Existing supabase_realtime publication currently contains public.user_projects
--     — preserved intact (never dropped/recreated; no existing members removed).
--   - pgcrypto is installed in the extensions schema (extensions.digest,
--     extensions.crypt, extensions.gen_salt) — preserved in place (never moved
--     or reinstalled).
--   - Verified existing live RPCs (4):
--       1. public.is_approved_admin()                 — updated in place (preserves signature & grants)
--       2. public.admin_list_employee_profiles()      — preserved untouched (calls is_approved_admin())
--       3. public.admin_get_employee_profile(uuid)    — preserved untouched (calls is_approved_admin())
--       4. public.admin_update_employee_status(uuid, text) — updated in place (preserves signature & grants)
--   - Required application RPCs not yet present in live DB (migration 006 was
--     not applied):
--       5. public.admin_update_employee_profile(uuid, text, text, text, text, text, text)
--            — created safely (profile fields ONLY: full_name, employee_id,
--              username, mobile; NEVER writes to auth.users or auth.identities;
--              rejects email/password changes so Supabase Auth workflows apply)
--       6. public.admin_delete_employee_profile(uuid)
--            — created safely (deletes ONLY the authorized public.employee_profiles
--              row; NEVER deletes directly from auth.users; permanent Supabase Auth
--              user deletion is performed exclusively by the server-side
--              DELETE /api/admin/employees/:profileId endpoint via Supabase Auth
--              Admin API)
--   - New RBAC RPCs created safely:
--       7. public.is_approved_super_admin()
--       8. public.super_admin_set_employee_role(uuid, text)
--
-- ============================================================================
-- SECTION A: READ-ONLY PRE-DEPLOYMENT CHECKS
-- Run these read-only queries separately BEFORE executing this migration to
-- audit existing CHECK constraints, RPC signatures/owners/grants, pgcrypto
-- extension placement, Realtime publication membership, and target account.
-- ============================================================================
--
-- -- 1. Inspect public.employee_profiles.role column type and default
-- SELECT column_name, data_type, column_default, is_nullable
-- FROM information_schema.columns
-- WHERE table_schema = 'public'
--   AND table_name = 'employee_profiles'
--   AND column_name = 'role';
--
-- -- 2. Inspect ALL existing CHECK constraints on public.employee_profiles
-- SELECT
--   con.conname AS constraint_name,
--   array_agg(att.attname ORDER BY att.attnum) AS referenced_columns,
--   pg_get_constraintdef(con.oid) AS constraint_definition
-- FROM pg_constraint con
-- LEFT JOIN pg_attribute att
--   ON att.attrelid = con.conrelid
--  AND att.attnum = ANY(con.conkey)
-- WHERE con.conrelid = 'public.employee_profiles'::regclass
--   AND con.contype = 'c'
-- GROUP BY con.conname, con.oid
-- ORDER BY con.conname;
--
-- -- 3. Inspect existing RPC signatures, defaults, return types, SECURITY DEFINER,
-- --    search_path, owners, and EXECUTE grants
-- SELECT
--   p.proname AS function_name,
--   pg_get_function_identity_arguments(p.oid) AS identity_args,
--   pg_get_function_arguments(p.oid) AS full_args_with_defaults,
--   pg_get_function_result(p.oid) AS return_type,
--   p.prosecdef AS is_security_definer,
--   p.proconfig AS function_config,
--   pg_get_userbyid(p.proowner) AS owner_role,
--   has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_can_exec,
--   has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_can_exec,
--   has_function_privilege('public', p.oid, 'EXECUTE') AS public_can_exec
-- FROM pg_proc p
-- JOIN pg_namespace n ON n.oid = p.pronamespace
-- WHERE n.nspname = 'public'
--   AND p.proname IN (
--     'is_approved_admin',
--     'is_approved_super_admin',
--     'admin_list_employee_profiles',
--     'admin_get_employee_profile',
--     'admin_update_employee_status',
--     'admin_update_employee_profile',
--     'admin_delete_employee_profile',
--     'super_admin_set_employee_role'
--   )
-- ORDER BY p.proname;
--
-- -- 4. Verify pgcrypto extension in extensions schema and crypt/gen_salt/digest availability
-- SELECT
--   e.extname,
--   n.nspname AS extension_schema,
--   e.extversion,
--   to_regprocedure('extensions.crypt(text, text)') AS crypt_fn,
--   to_regprocedure('extensions.gen_salt(text, integer)') AS gen_salt_fn,
--   to_regprocedure('extensions.digest(bytea, text)') AS digest_fn
-- FROM pg_extension e
-- JOIN pg_namespace n ON n.oid = e.extnamespace
-- WHERE e.extname = 'pgcrypto';
--
-- -- 5. Inspect supabase_realtime publication existence and current membership
-- SELECT pubname, puballtables, pubinsert, pubupdate, pubdelete
-- FROM pg_publication
-- WHERE pubname = 'supabase_realtime';
--
-- SELECT pubname, schemaname, tablename
-- FROM pg_publication_tables
-- WHERE pubname = 'supabase_realtime'
-- ORDER BY schemaname, tablename;
--
-- -- 6. Inspect existing catalogue RLS policies and target Super Admin account
-- SELECT tablename, policyname, cmd, roles, qual, with_check
-- FROM pg_policies
-- WHERE schemaname = 'public'
--   AND tablename IN ('catalogue_manufacturers', 'catalogue_products', 'catalogue_import_jobs')
-- ORDER BY tablename, policyname;
--
-- SELECT ep.id, ep.auth_user_id, ep.email, ep.role, ep.account_status, u.email AS auth_email
-- FROM public.employee_profiles ep
-- LEFT JOIN auth.users u ON u.id = ep.auth_user_id
-- ORDER BY ep.role, ep.created_at;
--
-- ============================================================================
-- SECTION B: TRANSACTIONAL MIGRATION 007
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- STEP 0: Pre-flight Compatibility Guards
--   A. Verify pgcrypto extension is installed in schema "extensions" and
--      extensions.crypt, extensions.gen_salt, and extensions.digest exist.
--   B. Verify exact compatibility of the 2 existing live RPCs being updated
--      in place (public.is_approved_admin, public.admin_update_employee_status).
--   C. Verify the 2 existing read-only live RPCs (admin_list_employee_profiles,
--      admin_get_employee_profile) exist and remain preserved untouched.
--   D. Conditionally verify admin_update_employee_profile,
--      admin_delete_employee_profile, and super_admin_set_employee_role:
--      - If absent (verified live DB state), allow clean creation and ensure no
--        conflicting overload exists.
--      - If already present (e.g., idempotent re-run), verify exact signature,
--        defaults, return type, SECURITY DEFINER, search_path, owner, and grants.
--   E. Verify live schema column compatibility on public.employee_profiles and
--      auth.users (read-only join & Super Admin verification) before Step 4.
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_pgcrypto_schema text;
  v_proc record;
  v_search_path text;
  v_overload_count integer := 0;
  v_missing_cols text[];
BEGIN
  -- 0A. Verify pgcrypto is installed in the 'extensions' schema (never move or reinstall)
  --     and confirm extensions.crypt, extensions.gen_salt, and extensions.digest exist
  SELECT n.nspname
  INTO v_pgcrypto_schema
  FROM pg_extension e
  JOIN pg_namespace n ON n.oid = e.extnamespace
  WHERE e.extname = 'pgcrypto';

  IF v_pgcrypto_schema IS NULL THEN
    RAISE EXCEPTION 'Migration 007 aborted: pgcrypto extension is not installed in the "extensions" schema.';
  END IF;

  IF v_pgcrypto_schema <> 'extensions' THEN
    RAISE EXCEPTION 'Migration 007 aborted: expected pgcrypto in schema "extensions", found "%". Do not move or reinstall pgcrypto; inspect extension placement before applying.',
      v_pgcrypto_schema;
  END IF;

  IF to_regprocedure('extensions.crypt(text, text)') IS NULL
     OR to_regprocedure('extensions.gen_salt(text, integer)') IS NULL
     OR to_regprocedure('extensions.digest(bytea, text)') IS NULL
  THEN
    RAISE EXCEPTION 'Migration 007 aborted: required pgcrypto functions extensions.crypt(text, text), extensions.gen_salt(text, integer), and/or extensions.digest(bytea, text) were not found.';
  END IF;

  -- 0B. Verify public.is_approved_admin() compatibility
  SELECT
    p.oid,
    p.pronargs,
    p.pronargdefaults,
    p.prosecdef,
    p.proowner,
    p.proconfig,
    pg_get_function_result(p.oid) AS return_type
  INTO v_proc
  FROM pg_proc p
  WHERE p.oid = to_regprocedure('public.is_approved_admin()');

  IF v_proc.oid IS NULL THEN
    RAISE EXCEPTION 'Migration 007 aborted: expected existing function public.is_approved_admin() was not found.';
  END IF;

  SELECT replace(cfg, ' ', '')
  INTO v_search_path
  FROM unnest(coalesce(v_proc.proconfig, ARRAY[]::text[])) AS cfg
  WHERE cfg LIKE 'search_path=%'
  LIMIT 1;

  IF v_proc.return_type <> 'boolean'
     OR v_proc.prosecdef IS DISTINCT FROM true
     OR v_search_path IS DISTINCT FROM 'search_path=public,pg_temp'
     OR NOT pg_has_role(current_user, v_proc.proowner, 'MEMBER')
     OR NOT has_function_privilege('authenticated', v_proc.oid, 'EXECUTE')
  THEN
    RAISE EXCEPTION 'Migration 007 aborted: incompatible existing public.is_approved_admin() (return=%, secdef=%, config=%, owner=%, auth_exec=%).',
      v_proc.return_type, v_proc.prosecdef, coalesce(v_search_path, '<NONE>'),
      pg_get_userbyid(v_proc.proowner), has_function_privilege('authenticated', v_proc.oid, 'EXECUTE');
  END IF;

  -- 0C. Verify public.admin_update_employee_status(uuid, text) compatibility
  SELECT
    p.oid,
    p.proargnames,
    p.pronargdefaults,
    p.prorettype,
    p.prosecdef,
    p.proowner,
    p.proconfig
  INTO v_proc
  FROM pg_proc p
  WHERE p.oid = to_regprocedure('public.admin_update_employee_status(uuid, text)');

  IF v_proc.oid IS NULL THEN
    RAISE EXCEPTION 'Migration 007 aborted: expected existing function public.admin_update_employee_status(uuid, text) was not found.';
  END IF;

  SELECT replace(cfg, ' ', '')
  INTO v_search_path
  FROM unnest(coalesce(v_proc.proconfig, ARRAY[]::text[])) AS cfg
  WHERE cfg LIKE 'search_path=%'
  LIMIT 1;

  IF v_proc.proargnames IS DISTINCT FROM ARRAY['p_profile_id', 'p_new_status']
     OR v_proc.pronargdefaults <> 0
     OR v_proc.prorettype <> 'public.employee_profiles'::regtype
     OR v_proc.prosecdef IS DISTINCT FROM true
     OR v_search_path IS DISTINCT FROM 'search_path=public,pg_temp'
     OR NOT pg_has_role(current_user, v_proc.proowner, 'MEMBER')
     OR NOT has_function_privilege('authenticated', v_proc.oid, 'EXECUTE')
  THEN
    RAISE EXCEPTION 'Migration 007 aborted: incompatible existing public.admin_update_employee_status(uuid, text) (args=%, defaults=%, rettype=%, secdef=%, config=%, owner=%).',
      v_proc.proargnames, v_proc.pronargdefaults, v_proc.prorettype::regtype,
      v_proc.prosecdef, coalesce(v_search_path, '<NONE>'), pg_get_userbyid(v_proc.proowner);
  END IF;

  -- 0D. Verify the 2 existing read-only live RPCs exist (preserved untouched;
  --     both already delegate authorization to public.is_approved_admin())
  SELECT p.oid, p.prosecdef
  INTO v_proc
  FROM pg_proc p
  WHERE p.oid = to_regprocedure('public.admin_list_employee_profiles()');

  IF v_proc.oid IS NULL OR v_proc.prosecdef IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Migration 007 aborted: expected existing SECURITY DEFINER function public.admin_list_employee_profiles() was not found or is not SECURITY DEFINER.';
  END IF;

  SELECT p.oid, p.prosecdef
  INTO v_proc
  FROM pg_proc p
  WHERE p.oid = to_regprocedure('public.admin_get_employee_profile(uuid)');

  IF v_proc.oid IS NULL OR v_proc.prosecdef IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Migration 007 aborted: expected existing SECURITY DEFINER function public.admin_get_employee_profile(uuid) was not found or is not SECURITY DEFINER.';
  END IF;

  -- 0E. Conditional pre-flight for public.admin_update_employee_profile,
  --     public.admin_delete_employee_profile, and public.super_admin_set_employee_role.
  --     These functions are NOT required to pre-exist in the live database;
  --     if absent they will be created cleanly in Step 4, and if already present
  --     (e.g., idempotent re-run) their signature/security attributes must match.

  -- 0E-1. public.admin_update_employee_profile(uuid, text, text, text, text, text, text)
  SELECT count(*)
  INTO v_overload_count
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'admin_update_employee_profile'
    AND p.oid IS DISTINCT FROM to_regprocedure('public.admin_update_employee_profile(uuid, text, text, text, text, text, text)');

  IF v_overload_count > 0 THEN
    RAISE EXCEPTION 'Migration 007 aborted: found % unexpected overload(s) of public.admin_update_employee_profile with an incompatible signature.',
      v_overload_count;
  END IF;

  SELECT
    p.oid,
    p.proargnames,
    p.pronargdefaults,
    pg_get_expr(p.proargdefaults, 0) AS defaults_expr,
    pg_get_function_result(p.oid) AS return_type,
    p.prosecdef,
    p.proowner,
    p.proconfig
  INTO v_proc
  FROM pg_proc p
  WHERE p.oid = to_regprocedure('public.admin_update_employee_profile(uuid, text, text, text, text, text, text)');

  IF v_proc.oid IS NULL THEN
    RAISE NOTICE 'Blue Space RBAC: public.admin_update_employee_profile(uuid, text, text, text, text, text, text) not currently present; will be created in Step 4B.';
  ELSE
    SELECT replace(cfg, ' ', '')
    INTO v_search_path
    FROM unnest(coalesce(v_proc.proconfig, ARRAY[]::text[])) AS cfg
    WHERE cfg LIKE 'search_path=%'
    LIMIT 1;

    IF v_proc.proargnames[1:7] IS DISTINCT FROM ARRAY[
         'p_profile_id', 'p_full_name', 'p_employee_id', 'p_email', 'p_mobile', 'p_username', 'p_new_password'
       ]
       OR v_proc.pronargdefaults <> 2
       OR lower(replace(coalesce(v_proc.defaults_expr, ''), ' ', '')) NOT IN ('null::text,null::text', 'null,null')
       OR v_proc.return_type IS DISTINCT FROM
          'TABLE(id uuid, auth_user_id uuid, full_name text, employee_id text, username text, email text, mobile text, role text, account_status text, approved_at timestamp with time zone, approved_by uuid, created_at timestamp with time zone, updated_at timestamp with time zone, email_confirmed_at timestamp with time zone)'
       OR v_proc.prosecdef IS DISTINCT FROM true
       OR v_search_path IS DISTINCT FROM 'search_path=public,pg_temp'
       OR NOT pg_has_role(current_user, v_proc.proowner, 'MEMBER')
       OR NOT has_function_privilege('authenticated', v_proc.oid, 'EXECUTE')
    THEN
      RAISE EXCEPTION 'Migration 007 aborted: incompatible existing public.admin_update_employee_profile(...) (args=%, defaults=% [%], return=%, secdef=%, config=%, owner=%).',
        v_proc.proargnames[1:7], v_proc.pronargdefaults, coalesce(v_proc.defaults_expr, '<NONE>'),
        v_proc.return_type, v_proc.prosecdef, coalesce(v_search_path, '<NONE>'), pg_get_userbyid(v_proc.proowner);
    END IF;
  END IF;

  -- 0E-2. public.admin_delete_employee_profile(uuid)
  SELECT count(*)
  INTO v_overload_count
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'admin_delete_employee_profile'
    AND p.oid IS DISTINCT FROM to_regprocedure('public.admin_delete_employee_profile(uuid)');

  IF v_overload_count > 0 THEN
    RAISE EXCEPTION 'Migration 007 aborted: found % unexpected overload(s) of public.admin_delete_employee_profile with an incompatible signature.',
      v_overload_count;
  END IF;

  SELECT
    p.oid,
    p.proargnames,
    p.pronargdefaults,
    pg_get_function_result(p.oid) AS return_type,
    p.prosecdef,
    p.proowner,
    p.proconfig
  INTO v_proc
  FROM pg_proc p
  WHERE p.oid = to_regprocedure('public.admin_delete_employee_profile(uuid)');

  IF v_proc.oid IS NULL THEN
    RAISE NOTICE 'Blue Space RBAC: public.admin_delete_employee_profile(uuid) not currently present; will be created in Step 4C.';
  ELSE
    SELECT replace(cfg, ' ', '')
    INTO v_search_path
    FROM unnest(coalesce(v_proc.proconfig, ARRAY[]::text[])) AS cfg
    WHERE cfg LIKE 'search_path=%'
    LIMIT 1;

    IF v_proc.proargnames IS DISTINCT FROM ARRAY['p_profile_id']
       OR v_proc.pronargdefaults <> 0
       OR v_proc.return_type <> 'boolean'
       OR v_proc.prosecdef IS DISTINCT FROM true
       OR v_search_path IS DISTINCT FROM 'search_path=public,pg_temp'
       OR NOT pg_has_role(current_user, v_proc.proowner, 'MEMBER')
       OR NOT has_function_privilege('authenticated', v_proc.oid, 'EXECUTE')
    THEN
      RAISE EXCEPTION 'Migration 007 aborted: incompatible existing public.admin_delete_employee_profile(uuid) (args=%, defaults=%, return=%, secdef=%, config=%, owner=%).',
        v_proc.proargnames, v_proc.pronargdefaults, v_proc.return_type,
        v_proc.prosecdef, coalesce(v_search_path, '<NONE>'), pg_get_userbyid(v_proc.proowner);
    END IF;
  END IF;

  -- 0E-3. public.super_admin_set_employee_role(uuid, text)
  SELECT count(*)
  INTO v_overload_count
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'super_admin_set_employee_role'
    AND p.oid IS DISTINCT FROM to_regprocedure('public.super_admin_set_employee_role(uuid, text)');

  IF v_overload_count > 0 THEN
    RAISE EXCEPTION 'Migration 007 aborted: found % unexpected overload(s) of public.super_admin_set_employee_role with an incompatible signature.',
      v_overload_count;
  END IF;

  SELECT
    p.oid,
    p.proargnames,
    p.pronargdefaults,
    pg_get_function_result(p.oid) AS return_type,
    p.prosecdef,
    p.proowner,
    p.proconfig
  INTO v_proc
  FROM pg_proc p
  WHERE p.oid = to_regprocedure('public.super_admin_set_employee_role(uuid, text)');

  IF v_proc.oid IS NOT NULL THEN
    SELECT replace(cfg, ' ', '')
    INTO v_search_path
    FROM unnest(coalesce(v_proc.proconfig, ARRAY[]::text[])) AS cfg
    WHERE cfg LIKE 'search_path=%'
    LIMIT 1;

    IF v_proc.proargnames[1:2] IS DISTINCT FROM ARRAY['p_profile_id', 'p_new_role']
       OR v_proc.pronargdefaults <> 0
       OR v_proc.return_type IS DISTINCT FROM
          'TABLE(id uuid, auth_user_id uuid, full_name text, employee_id text, username text, email text, mobile text, role text, account_status text, approved_at timestamp with time zone, approved_by uuid, created_at timestamp with time zone, updated_at timestamp with time zone, email_confirmed_at timestamp with time zone)'
       OR v_proc.prosecdef IS DISTINCT FROM true
       OR v_search_path IS DISTINCT FROM 'search_path=public,pg_temp'
       OR NOT pg_has_role(current_user, v_proc.proowner, 'MEMBER')
       OR NOT has_function_privilege('authenticated', v_proc.oid, 'EXECUTE')
    THEN
      RAISE EXCEPTION 'Migration 007 aborted: incompatible existing public.super_admin_set_employee_role(uuid, text) (args=%, defaults=%, return=%, secdef=%, config=%, owner=%).',
        v_proc.proargnames[1:2], v_proc.pronargdefaults, v_proc.return_type,
        v_proc.prosecdef, coalesce(v_search_path, '<NONE>'), pg_get_userbyid(v_proc.proowner);
    END IF;
  END IF;

  -- 0F. Verify live schema column compatibility on public.employee_profiles and
  --     auth.users (read-only join & verification; migration 007 NEVER inserts,
  --     updates, or deletes rows in auth.users or auth.identities).
  --     Uses pg_attribute so Supabase auth schema ownership never filters results.
  IF to_regclass('public.employee_profiles') IS NULL THEN
    RAISE EXCEPTION 'Migration 007 aborted: required table public.employee_profiles does not exist.';
  END IF;

  IF to_regclass('auth.users') IS NULL THEN
    RAISE EXCEPTION 'Migration 007 aborted: required table auth.users does not exist.';
  END IF;

  SELECT array_agg(req.col ORDER BY req.col)
  INTO v_missing_cols
  FROM unnest(ARRAY[
    'id', 'auth_user_id', 'full_name', 'employee_id', 'username', 'email',
    'mobile', 'role', 'account_status', 'approved_at', 'approved_by',
    'created_at', 'updated_at'
  ]) AS req(col)
  WHERE NOT EXISTS (
    SELECT 1
    FROM pg_attribute a
    WHERE a.attrelid = 'public.employee_profiles'::regclass
      AND a.attname = req.col
      AND a.attnum > 0
      AND NOT a.attisdropped
  );

  IF v_missing_cols IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 007 aborted: public.employee_profiles is missing expected column(s): %.',
      v_missing_cols;
  END IF;

  SELECT array_agg(req.col ORDER BY req.col)
  INTO v_missing_cols
  FROM unnest(ARRAY['id', 'email', 'email_confirmed_at']) AS req(col)
  WHERE NOT EXISTS (
    SELECT 1
    FROM pg_attribute a
    WHERE a.attrelid = 'auth.users'::regclass
      AND a.attname = req.col
      AND a.attnum > 0
      AND NOT a.attisdropped
  );

  IF v_missing_cols IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 007 aborted: auth.users is missing expected column(s): %.',
      v_missing_cols;
  END IF;

  RAISE NOTICE 'Blue Space RBAC: Pre-flight verified pgcrypto in schema "%", all 4 existing live RPCs, and live schema column compatibility.',
    v_pgcrypto_schema;
END
$$;

-- ----------------------------------------------------------------------------
-- STEP 1: Verify employee_profiles.role is TEXT and replace ONLY the exact
-- single-column role-value CHECK constraint. All unrelated CHECK constraints
-- (including multi-column constraints or non-allowlist constraints) are preserved.
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_data_type text;
  v_role_attnum smallint;
  v_match_count integer := 0;
  v_conname text;
  v_condef text;
BEGIN
  SELECT c.data_type
  INTO v_data_type
  FROM information_schema.columns c
  WHERE c.table_schema = 'public'
    AND c.table_name = 'employee_profiles'
    AND c.column_name = 'role';

  IF v_data_type IS NULL THEN
    RAISE EXCEPTION 'Migration 007 aborted: column public.employee_profiles.role does not exist.';
  END IF;

  IF v_data_type NOT IN ('text', 'character varying') THEN
    RAISE EXCEPTION 'Migration 007 aborted: expected public.employee_profiles.role to be TEXT, found "%".', v_data_type;
  END IF;

  SELECT a.attnum
  INTO v_role_attnum
  FROM pg_attribute a
  WHERE a.attrelid = 'public.employee_profiles'::regclass
    AND a.attname = 'role'
    AND NOT a.attisdropped;

  IF v_role_attnum IS NULL THEN
    RAISE EXCEPTION 'Migration 007 aborted: could not resolve attnum for public.employee_profiles.role.';
  END IF;

  -- Identify ONLY the exact single-column role-value allowlist CHECK constraint
  -- (con.conkey = ARRAY[v_role_attnum] excludes every multi-column or unrelated constraint)
  SELECT count(*)
  INTO v_match_count
  FROM pg_constraint con
  WHERE con.conrelid = 'public.employee_profiles'::regclass
    AND con.contype = 'c'
    AND con.conkey = ARRAY[v_role_attnum]
    AND (
      con.conname = 'employee_profiles_role_check'
      OR (
        pg_get_constraintdef(con.oid) ~* '''ADMIN'''
        AND pg_get_constraintdef(con.oid) ~* '''EMPLOYEE'''
      )
    );

  IF v_match_count <> 1 THEN
    RAISE EXCEPTION 'Migration 007 aborted: expected exactly 1 single-column role-value CHECK constraint on public.employee_profiles, found %. Run the pre-deployment CHECK constraint query to inspect before applying.',
      v_match_count;
  END IF;

  SELECT con.conname, pg_get_constraintdef(con.oid)
  INTO v_conname, v_condef
  FROM pg_constraint con
  WHERE con.conrelid = 'public.employee_profiles'::regclass
    AND con.contype = 'c'
    AND con.conkey = ARRAY[v_role_attnum]
    AND (
      con.conname = 'employee_profiles_role_check'
      OR (
        pg_get_constraintdef(con.oid) ~* '''ADMIN'''
        AND pg_get_constraintdef(con.oid) ~* '''EMPLOYEE'''
      )
    );

  -- Idempotent re-run: if the exact constraint already allows SUPER_ADMIN, ADMIN, EMPLOYEE, leave untouched
  IF v_conname = 'employee_profiles_role_check'
     AND v_condef ~* '''SUPER_ADMIN'''
     AND v_condef ~* '''ADMIN'''
     AND v_condef ~* '''EMPLOYEE'''
  THEN
    RAISE NOTICE 'Blue Space RBAC: Role CHECK constraint "%" already allows SUPER_ADMIN, ADMIN, EMPLOYEE; leaving unchanged.', v_conname;
  ELSE
    EXECUTE format(
      'ALTER TABLE public.employee_profiles DROP CONSTRAINT %I',
      v_conname
    );

    ALTER TABLE public.employee_profiles
      ADD CONSTRAINT employee_profiles_role_check
      CHECK (role IN ('SUPER_ADMIN', 'ADMIN', 'EMPLOYEE'));

    RAISE NOTICE 'Blue Space RBAC: Replaced single-column role-value constraint "%" with employee_profiles_role_check.', v_conname;
  END IF;

  ALTER TABLE public.employee_profiles
    ALTER COLUMN role SET DEFAULT 'EMPLOYEE';
END
$$;

-- ----------------------------------------------------------------------------
-- STEP 2: Non-recursive SECURITY DEFINER RBAC helper functions
--   - public.is_approved_super_admin(): true ONLY for APPROVED SUPER_ADMIN
--   - public.is_approved_admin():       true for APPROVED SUPER_ADMIN or ADMIN
--     (exact signature, return type, SECURITY DEFINER, search_path, owner, and
--      grants preserved; automatically grants central catalogue, storage, cloud
--      project, and dashboard access to both SUPER_ADMIN and ADMIN across all 9
--      existing catalogue RLS policies without altering those policies)
-- ----------------------------------------------------------------------------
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
      AND ep.role = 'SUPER_ADMIN'
      AND ep.account_status = 'APPROVED'
  );
$$;

REVOKE ALL ON FUNCTION public.is_approved_super_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_approved_super_admin() TO authenticated;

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
      AND ep.role IN ('SUPER_ADMIN', 'ADMIN')
      AND ep.account_status = 'APPROVED'
  );
$$;

REVOKE ALL ON FUNCTION public.is_approved_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_approved_admin() TO authenticated;

-- ----------------------------------------------------------------------------
-- STEP 3: Defense-in-depth mutation & deletion trigger guards on
-- public.employee_profiles
--   - Prevents privilege escalation to SUPER_ADMIN from any authenticated call
--   - Protects SUPER_ADMIN from modification, suspension, demotion, or deletion
--   - Restricts role changes (EMPLOYEE <-> ADMIN) strictly to APPROVED SUPER_ADMIN
--   - Requires target account_status = 'APPROVED' when assigning role = 'ADMIN'
--   - Prevents ordinary ADMIN from modifying or deleting peer ADMINs or self
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_employee_profile_mutations()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_is_super_admin boolean := false;
  v_is_admin boolean := false;
BEGIN
  -- Trusted SQL Editor / migration / service-role operations execute with auth.uid() IS NULL
  IF v_uid IS NULL THEN
    RETURN NEW;
  END IF;

  v_is_super_admin := public.is_approved_super_admin();
  v_is_admin := public.is_approved_admin();

  IF TG_OP = 'INSERT' THEN
    IF NEW.role = 'SUPER_ADMIN' THEN
      RAISE EXCEPTION 'Forbidden: SUPER_ADMIN accounts cannot be created via client API.'
        USING ERRCODE = '42501';
    END IF;

    IF NOT v_is_admin THEN
      IF NEW.auth_user_id IS DISTINCT FROM v_uid THEN
        RAISE EXCEPTION 'Forbidden: cannot create a profile for another user.'
          USING ERRCODE = '42501';
      END IF;
      NEW.role := 'EMPLOYEE';
      NEW.account_status := 'PENDING';
      NEW.approved_at := NULL;
      NEW.approved_by := NULL;
      RETURN NEW;
    END IF;

    IF NEW.role = 'ADMIN' AND NOT v_is_super_admin THEN
      RAISE EXCEPTION 'Forbidden: Only an approved Super Admin may assign the ADMIN role.'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.role = 'ADMIN' AND NEW.account_status IS DISTINCT FROM 'APPROVED' THEN
      RAISE EXCEPTION 'Forbidden: ADMIN accounts must have account_status = ''APPROVED'' when inserted.'
        USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id THEN
      RAISE EXCEPTION 'Forbidden: auth_user_id cannot be changed.'
        USING ERRCODE = '42501';
    END IF;

    -- Keep employee profile editing separate from authentication credentials:
    -- email changes must go through Supabase Auth's verification workflow,
    -- never direct authenticated SQL/RPC updates.
    IF NEW.email IS DISTINCT FROM OLD.email THEN
      RAISE EXCEPTION 'Forbidden: email changes must be performed through the Supabase Auth verification workflow.'
        USING ERRCODE = '42501';
    END IF;

    -- Unconditionally prevent escalating any row to SUPER_ADMIN via authenticated API
    IF OLD.role IS DISTINCT FROM 'SUPER_ADMIN' AND NEW.role = 'SUPER_ADMIN' THEN
      RAISE EXCEPTION 'Forbidden: SUPER_ADMIN role cannot be granted via client API.'
        USING ERRCODE = '42501';
    END IF;

    -- Unconditionally protect SUPER_ADMIN accounts from modification, suspension, or demotion
    IF OLD.role = 'SUPER_ADMIN' THEN
      IF OLD.auth_user_id IS DISTINCT FROM v_uid THEN
        RAISE EXCEPTION 'Forbidden: Super Admin accounts cannot be modified by other users.'
          USING ERRCODE = '42501';
      END IF;
      IF NEW.role IS DISTINCT FROM OLD.role
        OR NEW.account_status IS DISTINCT FROM OLD.account_status
        OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
        OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
      THEN
        RAISE EXCEPTION 'Forbidden: Super Admin role and status cannot be modified via client API.'
          USING ERRCODE = '42501';
      END IF;
      RETURN NEW;
    END IF;

    -- Prevent self-modification of role or account_status
    IF OLD.auth_user_id = v_uid THEN
      IF NEW.role IS DISTINCT FROM OLD.role
        OR NEW.account_status IS DISTINCT FROM OLD.account_status
        OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
        OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
      THEN
        RAISE EXCEPTION 'Forbidden: users cannot modify their own role or account status.'
          USING ERRCODE = '42501';
      END IF;
      RETURN NEW;
    END IF;

    -- Non-admins cannot update other users' profiles
    IF NOT v_is_admin THEN
      RAISE EXCEPTION 'Forbidden: Approved administrator privileges required.'
        USING ERRCODE = '42501';
    END IF;

    -- Only SUPER_ADMIN may change role between EMPLOYEE and ADMIN
    IF NEW.role IS DISTINCT FROM OLD.role THEN
      IF NOT v_is_super_admin THEN
        RAISE EXCEPTION 'Forbidden: Only an approved Super Admin can promote or demote Admins.'
          USING ERRCODE = '42501';
      END IF;
      IF NEW.role NOT IN ('ADMIN', 'EMPLOYEE') THEN
        RAISE EXCEPTION 'Invalid target role: %', NEW.role;
      END IF;
      IF NEW.role = 'ADMIN' AND NEW.account_status IS DISTINCT FROM 'APPROVED' THEN
        RAISE EXCEPTION 'Only approved employees can be promoted to Admin.'
          USING ERRCODE = '42501';
      END IF;
    END IF;

    -- Ordinary ADMIN cannot modify another ADMIN
    IF OLD.role = 'ADMIN' AND NOT v_is_super_admin THEN
      RAISE EXCEPTION 'Forbidden: Only an approved Super Admin can modify Administrator accounts.'
        USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_employee_profile_mutations ON public.employee_profiles;
CREATE TRIGGER trg_guard_employee_profile_mutations
  BEFORE INSERT OR UPDATE ON public.employee_profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_employee_profile_mutations();

CREATE OR REPLACE FUNCTION public.guard_employee_profile_deletes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  -- Trusted SQL Editor / migration / service-role operations execute with auth.uid() IS NULL
  IF v_uid IS NULL THEN
    RETURN OLD;
  END IF;

  IF OLD.auth_user_id = v_uid THEN
    RAISE EXCEPTION 'Forbidden: users cannot delete their own account.'
      USING ERRCODE = '42501';
  END IF;

  IF OLD.role = 'SUPER_ADMIN' THEN
    RAISE EXCEPTION 'Forbidden: Super Admin accounts cannot be deleted.'
      USING ERRCODE = '42501';
  END IF;

  IF NOT public.is_approved_admin() THEN
    RAISE EXCEPTION 'Forbidden: Approved administrator privileges required.'
      USING ERRCODE = '42501';
  END IF;

  IF OLD.role = 'ADMIN' AND NOT public.is_approved_super_admin() THEN
    RAISE EXCEPTION 'Forbidden: Only an approved Super Admin can delete Administrator accounts.'
      USING ERRCODE = '42501';
  END IF;

  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_employee_profile_deletes ON public.employee_profiles;
CREATE TRIGGER trg_guard_employee_profile_deletes
  BEFORE DELETE ON public.employee_profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_employee_profile_deletes();

-- ----------------------------------------------------------------------------
-- STEP 4: Privileged Admin RPCs
--   - Existing live RPCs preserved/updated cleanly:
--       * admin_list_employee_profiles() and admin_get_employee_profile(uuid)
--         already delegate to public.is_approved_admin() and are left untouched.
--       * admin_update_employee_status(uuid, text) updated in place with exact
--         existing signature, return type, SECURITY DEFINER, search_path, and grants.
--   - Required application RPCs created safely (idempotent CREATE OR REPLACE):
--       * admin_update_employee_profile(...) — updates non-credential profile
--         fields ONLY (never touches auth.users or auth.identities).
--       * admin_delete_employee_profile(uuid) — authorized employee_profiles
--         deletion ONLY (never deletes from auth.users; permanent Auth user
--         deletion is handled exclusively by the server-side Auth Admin API
--         endpoint DELETE /api/admin/employees/:profileId).
--       * super_admin_set_employee_role(uuid, text) — SUPER_ADMIN Make/Remove Admin.
-- ----------------------------------------------------------------------------

-- 4A. public.admin_update_employee_status(uuid, text)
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
  WHERE id = p_profile_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Employee profile not found.';
  END IF;

  IF v_target.auth_user_id = v_admin_uid THEN
    RAISE EXCEPTION 'Administrators cannot modify their own account status.'
      USING ERRCODE = '42501';
  END IF;

  IF v_target.role = 'SUPER_ADMIN' THEN
    RAISE EXCEPTION 'Super Admin accounts cannot be suspended, rejected, or modified.'
      USING ERRCODE = '42501';
  END IF;

  IF v_target.role = 'ADMIN' AND NOT v_is_super_admin THEN
    RAISE EXCEPTION 'Only an approved Super Admin can modify Administrator accounts.'
      USING ERRCODE = '42501';
  END IF;

  UPDATE public.employee_profiles
  SET
    account_status = p_new_status,
    approved_at = CASE WHEN p_new_status = 'APPROVED' THEN now() ELSE approved_at END,
    approved_by = CASE WHEN p_new_status = 'APPROVED' THEN v_admin_uid ELSE approved_by END,
    updated_at = now()
  WHERE id = p_profile_id
    AND role <> 'SUPER_ADMIN'
    AND auth_user_id <> v_admin_uid
    AND (v_is_super_admin OR role = 'EMPLOYEE')
  RETURNING * INTO v_updated;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Forbidden or target account status could not be updated.'
      USING ERRCODE = '42501';
  END IF;

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_update_employee_status(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_employee_status(uuid, text) TO authenticated;

-- 4B. CREATE OR REPLACE public.admin_update_employee_profile(uuid, text, text, text, text, text, text)
--     Strictly scoped to EMPLOYEE PROFILE fields ONLY (full_name, employee_id,
--     username, mobile) in public.employee_profiles.
--     SECURITY BOUNDARY:
--       - NEVER writes to auth.users or auth.identities.
--       - NEVER modifies email, email_confirmed_at, or encrypted_password.
--       - Explicitly rejects any email change or password value so all email
--         and password changes go exclusively through the secure Supabase Auth
--         verification and password-management workflows.
--       - Preserves the 7-parameter RPC signature for client compatibility when
--         editing non-credential profile fields.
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
SET search_path = public, pg_temp
AS $$
DECLARE
  v_admin_uid uuid := auth.uid();
  v_is_super_admin boolean := false;
  v_target public.employee_profiles;
  v_full_name text;
  v_employee_id text;
  v_username text;
  v_email text;
  v_current_email text;
  v_mobile text;
  v_password text;
  v_updated_rows integer := 0;
BEGIN
  IF v_admin_uid IS NULL OR NOT public.is_approved_admin() THEN
    RAISE EXCEPTION 'Forbidden: Approved administrator privileges required.'
      USING ERRCODE = '42501';
  END IF;

  v_is_super_admin := public.is_approved_super_admin();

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

  IF v_target.role = 'SUPER_ADMIN' THEN
    RAISE EXCEPTION 'Super Admin accounts cannot be modified through employee management actions.'
      USING ERRCODE = '42501';
  END IF;

  IF v_target.role = 'ADMIN' AND NOT v_is_super_admin THEN
    RAISE EXCEPTION 'Only an approved Super Admin can modify Administrator accounts.'
      USING ERRCODE = '42501';
  END IF;

  v_full_name := trim(coalesce(p_full_name, ''));
  v_employee_id := upper(trim(coalesce(p_employee_id, '')));
  v_username := coalesce(nullif(lower(trim(coalesce(p_username, ''))), ''), v_target.username);
  v_email := lower(trim(coalesce(p_email, '')));
  v_current_email := lower(trim(coalesce(v_target.email, '')));
  v_mobile := trim(coalesce(p_mobile, ''));
  v_password := nullif(coalesce(p_new_password, ''), '');

  -- Keep employee profile editing strictly separate from authentication credentials.
  -- Reject email changes and password changes here; use Supabase Auth workflows instead.
  IF v_password IS NOT NULL THEN
    RAISE EXCEPTION 'Password changes are not permitted via employee profile editing. Use the secure Supabase Auth password reset or Auth Admin workflow.'
      USING ERRCODE = '42501';
  END IF;

  IF v_email <> '' AND v_email IS DISTINCT FROM v_current_email THEN
    RAISE EXCEPTION 'Email changes are not permitted via employee profile editing. Use the secure Supabase Auth email change and verification workflow.'
      USING ERRCODE = '42501';
  END IF;

  IF char_length(v_full_name) < 2 OR char_length(v_full_name) > 100 THEN
    RAISE EXCEPTION 'Employee name must be between 2 and 100 characters.';
  END IF;

  IF v_employee_id = '' THEN
    RAISE EXCEPTION 'Employee ID is required.';
  END IF;

  IF v_username = '' THEN
    RAISE EXCEPTION 'Username is required.';
  END IF;

  IF v_mobile = '' THEN
    RAISE EXCEPTION 'Mobile number is required.';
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

  -- Update ONLY non-credential profile fields in public.employee_profiles.
  -- Never alters email, role, account_status, auth.users, or auth.identities.
  UPDATE public.employee_profiles ep
  SET
    full_name = v_full_name,
    employee_id = v_employee_id,
    username = v_username,
    mobile = v_mobile,
    updated_at = now()
  WHERE ep.id = p_profile_id
    AND ep.role <> 'SUPER_ADMIN'
    AND ep.auth_user_id <> v_admin_uid
    AND (v_is_super_admin OR ep.role = 'EMPLOYEE');

  GET DIAGNOSTICS v_updated_rows = ROW_COUNT;
  IF v_updated_rows <> 1 THEN
    RAISE EXCEPTION 'Forbidden or target employee profile could not be updated.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    ep.id,
    ep.auth_user_id,
    ep.full_name::text,
    ep.employee_id::text,
    ep.username::text,
    ep.email::text,
    ep.mobile::text,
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

-- 4C. CREATE OR REPLACE public.admin_delete_employee_profile(uuid)
--     Responsible strictly for authorized public.employee_profiles deletion.
--     SECURITY BOUNDARY:
--       - Enforces approved ADMIN or SUPER_ADMIN caller identity via auth.uid().
--       - Locks the target row with SELECT ... FOR UPDATE to serialize against
--         concurrent role changes (e.g., EMPLOYEE -> ADMIN) or duplicate deletes.
--       - Blocks self-deletion unconditionally.
--       - Blocks SUPER_ADMIN deletion unconditionally (neither ADMIN nor SUPER_ADMIN
--         may delete a SUPER_ADMIN account).
--       - Restricts ADMIN account deletion strictly to approved SUPER_ADMIN.
--       - Verifies exactly 1 row deleted (ROW_COUNT = 1) and relies on
--         trg_guard_employee_profile_deletes as defense-in-depth.
--       - NEVER executes DELETE against auth.users; permanent Supabase Auth user
--         deletion is performed exclusively by the secure server-side endpoint
--         DELETE /api/admin/employees/:profileId via Supabase Auth Admin API.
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
  v_is_super_admin boolean := false;
  v_target public.employee_profiles;
  v_deleted_rows integer := 0;
BEGIN
  IF v_admin_uid IS NULL OR NOT public.is_approved_admin() THEN
    RAISE EXCEPTION 'Forbidden: Approved administrator privileges required.'
      USING ERRCODE = '42501';
  END IF;

  -- Lock target profile row first to prevent concurrent role-change or delete races
  SELECT * INTO v_target
  FROM public.employee_profiles ep
  WHERE ep.id = p_profile_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Employee profile not found.';
  END IF;

  -- Re-check live caller privileges after acquiring row lock
  IF NOT public.is_approved_admin() THEN
    RAISE EXCEPTION 'Forbidden: Approved administrator privileges required.'
      USING ERRCODE = '42501';
  END IF;

  v_is_super_admin := public.is_approved_super_admin();

  IF v_target.auth_user_id = v_admin_uid THEN
    RAISE EXCEPTION 'Administrators cannot delete their own account.'
      USING ERRCODE = '42501';
  END IF;

  IF v_target.role = 'SUPER_ADMIN' THEN
    RAISE EXCEPTION 'Super Admin accounts cannot be deleted.'
      USING ERRCODE = '42501';
  END IF;

  IF v_target.role = 'ADMIN' AND NOT v_is_super_admin THEN
    RAISE EXCEPTION 'Only an approved Super Admin can delete Administrator accounts.'
      USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.employee_profiles ep
  WHERE ep.id = p_profile_id
    AND ep.role <> 'SUPER_ADMIN'
    AND ep.auth_user_id <> v_admin_uid
    AND (v_is_super_admin OR ep.role = 'EMPLOYEE');

  GET DIAGNOSTICS v_deleted_rows = ROW_COUNT;
  IF v_deleted_rows <> 1 THEN
    RAISE EXCEPTION 'Forbidden or target employee profile could not be deleted.'
      USING ERRCODE = '42501';
  END IF;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_delete_employee_profile(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_delete_employee_profile(uuid) TO authenticated;

-- 4D. NEW RPC: public.super_admin_set_employee_role(uuid, text)
--     Strictly restricted to APPROVED SUPER_ADMIN. Promotes an APPROVED
--     EMPLOYEE to ADMIN ("Make Admin") or demotes an ADMIN to EMPLOYEE
--     ("Remove Admin"). Never modifies self or SUPER_ADMIN, and never assigns
--     SUPER_ADMIN.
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
  v_admin_uid uuid := auth.uid();
  v_target public.employee_profiles;
  v_next_role text := upper(trim(coalesce(p_new_role, '')));
  v_updated_rows integer := 0;
BEGIN
  IF v_admin_uid IS NULL OR NOT public.is_approved_super_admin() THEN
    RAISE EXCEPTION 'Forbidden: Only an approved Super Admin can promote or demote Admins.'
      USING ERRCODE = '42501';
  END IF;

  IF v_next_role NOT IN ('ADMIN', 'EMPLOYEE') THEN
    RAISE EXCEPTION 'Invalid target role. Only ADMIN or EMPLOYEE can be assigned.'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_target
  FROM public.employee_profiles ep
  WHERE ep.id = p_profile_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Employee profile not found.';
  END IF;

  IF v_target.auth_user_id = v_admin_uid THEN
    RAISE EXCEPTION 'Super Admin cannot change their own role.'
      USING ERRCODE = '42501';
  END IF;

  IF v_target.role = 'SUPER_ADMIN' THEN
    RAISE EXCEPTION 'Super Admin accounts cannot be demoted or modified.'
      USING ERRCODE = '42501';
  END IF;

  IF v_next_role = 'ADMIN' AND v_target.account_status <> 'APPROVED' THEN
    RAISE EXCEPTION 'Only approved employees can be promoted to Admin. Approve this account first.'
      USING ERRCODE = '42501';
  END IF;

  UPDATE public.employee_profiles ep
  SET
    role = v_next_role,
    updated_at = now()
  WHERE ep.id = p_profile_id
    AND ep.role <> 'SUPER_ADMIN'
    AND ep.auth_user_id <> v_admin_uid;

  GET DIAGNOSTICS v_updated_rows = ROW_COUNT;
  IF v_updated_rows <> 1 THEN
    RAISE EXCEPTION 'Forbidden or target account role could not be updated.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    ep.id,
    ep.auth_user_id,
    ep.full_name::text,
    ep.employee_id::text,
    ep.username::text,
    ep.email::text,
    ep.mobile::text,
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

-- 4E. ADDITIVE DURABLE DELETION-INTENT TABLE: public.employee_deletion_reconciliation
--     Write-ahead durable workflow log persisted BEFORE executing
--     admin_delete_employee_profile(uuid) so server crashes or restarts at ANY
--     stage can safely resume from the last confirmed state without relying on
--     process-local memory.
--     STATES:
--       - DELETE_REQUESTED       : Write-ahead intent persisted before profile RPC
--       - PROFILE_DELETED        : Profile RPC committed (or profile confirmed gone)
--       - AUTH_DELETE_PENDING    : Auth deletion submitted / timed out / awaiting verification
--       - RESOLVED_DELETED       : Terminal state — both profile and Auth confirmed deleted
--       - MANUAL_REVIEW_REQUIRED : Terminal automated state — operator inspection required
--     SECURITY & INTEGRITY BOUNDARIES:
--       - RLS enabled and ALL privileges revoked from PUBLIC, anon, and
--         authenticated (strictly server-side service_role access only).
--       - Never stores credentials, passwords, JWTs, or secrets.
--       - CHECK (target_role IN ('ADMIN', 'EMPLOYEE')) prevents SUPER_ADMIN rows.
--       - Optimistic concurrency (`version`) + atomic lease (`in_flight_token`,
--         `lease_expires_at`) prevent concurrent duplicate request races.
--       - BEFORE UPDATE trigger enforces valid state transitions and immutability.
CREATE TABLE IF NOT EXISTS public.employee_deletion_reconciliation (
  profile_id uuid PRIMARY KEY,
  auth_user_id uuid NOT NULL,
  target_role text NOT NULL CHECK (target_role IN ('ADMIN', 'EMPLOYEE')),
  target_employee_id text NOT NULL,
  target_full_name text NOT NULL,
  initiated_by_auth_user_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'DELETE_REQUESTED'
    CONSTRAINT employee_deletion_reconciliation_status_check
    CHECK (status IN (
      'DELETE_REQUESTED',
      'PROFILE_DELETED',
      'AUTH_DELETE_PENDING',
      'RESOLVED_DELETED',
      'MANUAL_REVIEW_REQUIRED'
    )),
  in_flight_token uuid,
  lease_expires_at timestamptz,
  last_delete_outcome text NOT NULL DEFAULT 'INTENT_CREATED',
  last_error_code text,
  attempt_count integer NOT NULL DEFAULT 1 CHECK (attempt_count >= 1),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);

-- Idempotent additive column alignment if an earlier draft of the table already existed
ALTER TABLE public.employee_deletion_reconciliation
  ADD COLUMN IF NOT EXISTS in_flight_token uuid,
  ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1;

DO $$
DECLARE
  v_status_attnum smallint;
  v_conname text;
BEGIN
  SELECT a.attnum
  INTO v_status_attnum
  FROM pg_attribute a
  WHERE a.attrelid = 'public.employee_deletion_reconciliation'::regclass
    AND a.attname = 'status'
    AND NOT a.attisdropped;

  FOR v_conname IN
    SELECT con.conname
    FROM pg_constraint con
    WHERE con.conrelid = 'public.employee_deletion_reconciliation'::regclass
      AND con.contype = 'c'
      AND con.conkey = ARRAY[v_status_attnum]
      AND pg_get_constraintdef(con.oid) NOT LIKE '%DELETE_REQUESTED%'
  LOOP
    EXECUTE format(
      'ALTER TABLE public.employee_deletion_reconciliation DROP CONSTRAINT %I',
      v_conname
    );
  END LOOP;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint con
    WHERE con.conrelid = 'public.employee_deletion_reconciliation'::regclass
      AND con.contype = 'c'
      AND con.conname = 'employee_deletion_reconciliation_status_check'
  ) THEN
    ALTER TABLE public.employee_deletion_reconciliation
      ADD CONSTRAINT employee_deletion_reconciliation_status_check
      CHECK (status IN (
        'DELETE_REQUESTED',
        'PROFILE_DELETED',
        'AUTH_DELETE_PENDING',
        'RESOLVED_DELETED',
        'MANUAL_REVIEW_REQUIRED'
      ));
  END IF;

  ALTER TABLE public.employee_deletion_reconciliation
    ALTER COLUMN status SET DEFAULT 'DELETE_REQUESTED',
    ALTER COLUMN last_delete_outcome SET DEFAULT 'INTENT_CREATED';
END
$$;

CREATE INDEX IF NOT EXISTS idx_employee_deletion_reconciliation_status
  ON public.employee_deletion_reconciliation (status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_employee_deletion_reconciliation_lease
  ON public.employee_deletion_reconciliation (lease_expires_at)
  WHERE in_flight_token IS NOT NULL;

CREATE OR REPLACE FUNCTION public.guard_employee_deletion_reconciliation_transitions()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.profile_id IS DISTINCT FROM OLD.profile_id THEN
    RAISE EXCEPTION 'profile_id is immutable on employee_deletion_reconciliation.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id THEN
    RAISE EXCEPTION 'auth_user_id is immutable on employee_deletion_reconciliation.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.target_role NOT IN ('ADMIN', 'EMPLOYEE') THEN
    RAISE EXCEPTION 'Invalid target_role "%" on employee_deletion_reconciliation.', NEW.target_role
      USING ERRCODE = '22023';
  END IF;

  IF NEW.target_role IS DISTINCT FROM OLD.target_role
     AND NOT (OLD.status = 'DELETE_REQUESTED' AND NEW.status = 'DELETE_REQUESTED')
  THEN
    RAISE EXCEPTION 'target_role cannot change after leaving DELETE_REQUESTED.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.version IS DISTINCT FROM (OLD.version + 1) THEN
    RAISE EXCEPTION 'Optimistic concurrency violation on employee_deletion_reconciliation (expected version %, got %).',
      OLD.version + 1, NEW.version
      USING ERRCODE = '40001';
  END IF;

  IF NEW.in_flight_token IS NOT NULL AND NEW.lease_expires_at IS NULL THEN
    RAISE EXCEPTION 'lease_expires_at is required whenever in_flight_token is set on employee_deletion_reconciliation.'
      USING ERRCODE = '22023';
  END IF;

  IF OLD.in_flight_token IS NOT NULL
     AND OLD.lease_expires_at IS NOT NULL
     AND OLD.lease_expires_at > now()
     AND NEW.in_flight_token IS NOT NULL
     AND NEW.in_flight_token IS DISTINCT FROM OLD.in_flight_token
  THEN
    RAISE EXCEPTION 'Active lease held by another worker cannot be replaced before expiry.'
      USING ERRCODE = '40001';
  END IF;

  IF OLD.status = 'RESOLVED_DELETED' THEN
    RAISE EXCEPTION 'RESOLVED_DELETED is a terminal reconciliation state and cannot be modified.'
      USING ERRCODE = '42501';
  END IF;

  IF OLD.status = 'MANUAL_REVIEW_REQUIRED' AND NEW.status <> 'MANUAL_REVIEW_REQUIRED' THEN
    RAISE EXCEPTION 'MANUAL_REVIEW_REQUIRED cannot automatically transition to "%".', NEW.status
      USING ERRCODE = '42501';
  END IF;

  IF OLD.status = 'DELETE_REQUESTED'
     AND NEW.status NOT IN ('DELETE_REQUESTED', 'PROFILE_DELETED', 'MANUAL_REVIEW_REQUIRED')
  THEN
    RAISE EXCEPTION 'Invalid reconciliation transition: % -> %.', OLD.status, NEW.status
      USING ERRCODE = '22023';
  END IF;

  IF OLD.status = 'PROFILE_DELETED'
     AND NEW.status NOT IN ('PROFILE_DELETED', 'AUTH_DELETE_PENDING', 'RESOLVED_DELETED', 'MANUAL_REVIEW_REQUIRED')
  THEN
    RAISE EXCEPTION 'Invalid reconciliation transition: % -> %.', OLD.status, NEW.status
      USING ERRCODE = '22023';
  END IF;

  IF OLD.status = 'AUTH_DELETE_PENDING'
     AND NEW.status NOT IN ('AUTH_DELETE_PENDING', 'RESOLVED_DELETED', 'DELETE_REQUESTED', 'MANUAL_REVIEW_REQUIRED')
  THEN
    RAISE EXCEPTION 'Invalid reconciliation transition: % -> %.', OLD.status, NEW.status
      USING ERRCODE = '22023';
  END IF;

  IF NEW.status = 'RESOLVED_DELETED' THEN
    NEW.in_flight_token := NULL;
    NEW.lease_expires_at := NULL;
    NEW.resolved_at := coalesce(NEW.resolved_at, now());
  END IF;

  IF NEW.status = 'MANUAL_REVIEW_REQUIRED' THEN
    NEW.in_flight_token := NULL;
    NEW.lease_expires_at := NULL;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_employee_deletion_reconciliation_transitions
  ON public.employee_deletion_reconciliation;
CREATE TRIGGER trg_guard_employee_deletion_reconciliation_transitions
  BEFORE UPDATE ON public.employee_deletion_reconciliation
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_employee_deletion_reconciliation_transitions();

ALTER TABLE public.employee_deletion_reconciliation ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.employee_deletion_reconciliation FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- STEP 5: Preserve Existing Central Catalogue RLS Policies & Enforce Realtime Sync
--   - All 9 existing catalogue RLS policies on catalogue_manufacturers,
--     catalogue_products, and catalogue_import_jobs use public.is_approved_admin()
--     and remain completely untouched.
--   - Preserves existing publication "supabase_realtime" and all pre-existing
--     members (including public.user_projects) without dropping, recreating,
--     or removing any member.
--   - Fails clearly if publication "supabase_realtime" or required tables do
--     not exist.
--   - Sets REPLICA IDENTITY FULL, idempotently adds public.catalogue_products
--     and public.catalogue_manufacturers, and verifies all three tables
--     (public.user_projects, public.catalogue_products,
--     public.catalogue_manufacturers) plus every pre-existing member are in
--     supabase_realtime after setup.
-- ----------------------------------------------------------------------------
ALTER TABLE IF EXISTS public.catalogue_manufacturers ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.catalogue_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.catalogue_import_jobs ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  v_catalogue_policy_count integer := 0;
  v_existing_pub_tables text[] := ARRAY[]::text[];
  v_final_pub_tables text[] := ARRAY[]::text[];
  v_pub_table_count integer := 0;
BEGIN
  SELECT count(*)
  INTO v_catalogue_policy_count
  FROM pg_policies
  WHERE schemaname = 'public'
    AND tablename IN ('catalogue_manufacturers', 'catalogue_products', 'catalogue_import_jobs')
    AND (
      coalesce(qual, '') ILIKE '%is_approved_admin%'
      OR coalesce(with_check, '') ILIKE '%is_approved_admin%'
    );

  IF v_catalogue_policy_count < 9 THEN
    RAISE EXCEPTION 'Migration 007 aborted: expected at least 9 existing central catalogue RLS policies using is_approved_admin(), found %.',
      v_catalogue_policy_count;
  END IF;

  IF to_regclass('public.user_projects') IS NULL THEN
    RAISE EXCEPTION 'Migration 007 aborted: required table public.user_projects does not exist.';
  END IF;

  IF to_regclass('public.catalogue_products') IS NULL THEN
    RAISE EXCEPTION 'Migration 007 aborted: required table public.catalogue_products does not exist.';
  END IF;

  IF to_regclass('public.catalogue_manufacturers') IS NULL THEN
    RAISE EXCEPTION 'Migration 007 aborted: required table public.catalogue_manufacturers does not exist.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    RAISE EXCEPTION 'Migration 007 aborted: required publication "supabase_realtime" does not exist. Enable Supabase Realtime before running migration 007.';
  END IF;

  -- Snapshot all pre-existing supabase_realtime members to guarantee none are removed
  SELECT coalesce(
    array_agg(schemaname || '.' || tablename ORDER BY schemaname, tablename),
    ARRAY[]::text[]
  )
  INTO v_existing_pub_tables
  FROM pg_publication_tables
  WHERE pubname = 'supabase_realtime';

  IF NOT ('public.user_projects' = ANY(v_existing_pub_tables)) THEN
    RAISE EXCEPTION 'Migration 007 aborted: expected existing member "public.user_projects" in supabase_realtime, found %.',
      v_existing_pub_tables;
  END IF;

  ALTER TABLE public.catalogue_products REPLICA IDENTITY FULL;
  ALTER TABLE public.catalogue_manufacturers REPLICA IDENTITY FULL;

  -- Additive only: never drops/recreates publication and never removes existing members
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'catalogue_products'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.catalogue_products;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'catalogue_manufacturers'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.catalogue_manufacturers;
  END IF;

  -- Post-setup verification:
  --   1. Every pre-existing publication member (including public.user_projects) is preserved
  --   2. All three required tables are confirmed members of supabase_realtime
  SELECT coalesce(
    array_agg(schemaname || '.' || tablename ORDER BY schemaname, tablename),
    ARRAY[]::text[]
  )
  INTO v_final_pub_tables
  FROM pg_publication_tables
  WHERE pubname = 'supabase_realtime';

  IF NOT (v_existing_pub_tables <@ v_final_pub_tables) THEN
    RAISE EXCEPTION 'Migration 007 aborted: one or more pre-existing supabase_realtime members were not preserved (before=%, after=%).',
      v_existing_pub_tables, v_final_pub_tables;
  END IF;

  SELECT count(*)
  INTO v_pub_table_count
  FROM pg_publication_tables
  WHERE pubname = 'supabase_realtime'
    AND schemaname = 'public'
    AND tablename IN ('user_projects', 'catalogue_products', 'catalogue_manufacturers');

  IF v_pub_table_count <> 3 THEN
    RAISE EXCEPTION 'Migration 007 aborted: Realtime publication verification failed (expected all 3 tables public.user_projects, public.catalogue_products, and public.catalogue_manufacturers in supabase_realtime, found %; current members=%).',
      v_pub_table_count, v_final_pub_tables;
  END IF;

  RAISE NOTICE 'Blue Space RBAC: Verified % catalogue RLS policies intact and confirmed supabase_realtime members: %.',
    v_catalogue_policy_count, v_final_pub_tables;
END
$$;

-- ----------------------------------------------------------------------------
-- STEP 6: Strict, Exact Promotion of 'neelgaganat97@gmail.com' to SUPER_ADMIN
--   - Promotes ONLY the existing authenticated and approved account
--     'neelgaganat97@gmail.com'.
--   - NO fallback to any other Admin account.
--   - Verifies exactly 1 matching employee_profiles row and 1 linked auth.users
--     account exist before promotion; aborts and rolls back the migration with
--     a clear error if any verification fails.
--   - Idempotent if 'neelgaganat97@gmail.com' is already an APPROVED SUPER_ADMIN.
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_target_email CONSTANT text := 'neelgaganat97@gmail.com';
  v_profile_count integer := 0;
  v_auth_count integer := 0;
  v_linked_count integer := 0;
  v_profile_id uuid;
  v_auth_user_id uuid;
  v_current_role text;
  v_current_status text;
  v_updated_rows integer := 0;
  v_super_admin_count integer := 0;
BEGIN
  SELECT count(*)
  INTO v_profile_count
  FROM public.employee_profiles ep
  WHERE lower(ep.email) = v_target_email;

  IF v_profile_count <> 1 THEN
    RAISE EXCEPTION 'Migration 007 aborted: expected exactly 1 employee_profiles record for %, found %. No account was promoted.',
      v_target_email, v_profile_count;
  END IF;

  SELECT count(*)
  INTO v_auth_count
  FROM auth.users u
  WHERE lower(u.email) = v_target_email;

  IF v_auth_count <> 1 THEN
    RAISE EXCEPTION 'Migration 007 aborted: expected exactly 1 auth.users account for %, found %. No account was promoted.',
      v_target_email, v_auth_count;
  END IF;

  SELECT count(*)
  INTO v_linked_count
  FROM public.employee_profiles ep
  INNER JOIN auth.users u ON u.id = ep.auth_user_id
  WHERE lower(ep.email) = v_target_email
    AND lower(u.email) = v_target_email;

  IF v_linked_count <> 1 THEN
    RAISE EXCEPTION 'Migration 007 aborted: employee_profiles record and auth.users account for % are not uniquely linked (matched %). No account was promoted.',
      v_target_email, v_linked_count;
  END IF;

  SELECT ep.id, ep.auth_user_id, ep.role, ep.account_status
  INTO v_profile_id, v_auth_user_id, v_current_role, v_current_status
  FROM public.employee_profiles ep
  INNER JOIN auth.users u ON u.id = ep.auth_user_id
  WHERE lower(ep.email) = v_target_email
    AND lower(u.email) = v_target_email;

  IF v_current_status <> 'APPROVED' THEN
    RAISE EXCEPTION 'Migration 007 aborted: account % has account_status = "%" (expected "APPROVED"). No account was promoted.',
      v_target_email, coalesce(v_current_status, '<NULL>');
  END IF;

  IF v_current_role = 'SUPER_ADMIN' THEN
    RAISE NOTICE 'Blue Space RBAC: Account % (profile %, auth %) is already an APPROVED SUPER_ADMIN; leaving unchanged.',
      v_target_email, v_profile_id, v_auth_user_id;
  ELSIF v_current_role = 'ADMIN' THEN
    UPDATE public.employee_profiles
    SET
      role = 'SUPER_ADMIN',
      updated_at = now()
    WHERE id = v_profile_id
      AND auth_user_id = v_auth_user_id
      AND role = 'ADMIN'
      AND account_status = 'APPROVED';

    GET DIAGNOSTICS v_updated_rows = ROW_COUNT;
    IF v_updated_rows <> 1 THEN
      RAISE EXCEPTION 'Migration 007 aborted: failed to promote % to SUPER_ADMIN (updated % rows).',
        v_target_email, v_updated_rows;
    END IF;

    RAISE NOTICE 'Blue Space RBAC: Promoted verified APPROVED ADMIN % (profile %, auth %) to SUPER_ADMIN.',
      v_target_email, v_profile_id, v_auth_user_id;
  ELSE
    RAISE EXCEPTION 'Migration 007 aborted: account % has unexpected role = "%" (expected "ADMIN" or "SUPER_ADMIN"). No account was promoted.',
      v_target_email, coalesce(v_current_role, '<NULL>');
  END IF;

  SELECT count(*)
  INTO v_super_admin_count
  FROM public.employee_profiles ep
  WHERE ep.role = 'SUPER_ADMIN'
    AND ep.account_status = 'APPROVED'
    AND lower(ep.email) = v_target_email;

  IF v_super_admin_count <> 1 THEN
    RAISE EXCEPTION 'Migration 007 aborted: post-promotion verification failed for % (found % approved SUPER_ADMIN rows).',
      v_target_email, v_super_admin_count;
  END IF;
END
$$;

COMMIT;

-- ============================================================================
-- SECTION C: READ-ONLY POST-DEPLOYMENT VERIFICATION QUERIES
--   SELECT id, auth_user_id, full_name, employee_id, email, role, account_status
--     FROM public.employee_profiles
--     ORDER BY role, created_at;
--   SELECT conname, pg_get_constraintdef(oid)
--     FROM pg_constraint
--     WHERE conrelid = 'public.employee_profiles'::regclass AND contype = 'c'
--     ORDER BY conname;
--   SELECT count(*) AS catalogue_products_count FROM public.catalogue_products;
--   SELECT tablename, policyname, cmd
--     FROM pg_policies
--     WHERE schemaname = 'public'
--       AND tablename IN ('catalogue_manufacturers', 'catalogue_products', 'catalogue_import_jobs')
--     ORDER BY tablename, policyname;
--   SELECT tablename FROM pg_publication_tables
--     WHERE pubname = 'supabase_realtime'
--     ORDER BY tablename;
--   SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args, p.prosecdef
--     FROM pg_proc p
--     JOIN pg_namespace n ON n.oid = p.pronamespace
--     WHERE n.nspname = 'public'
--       AND p.proname IN (
--         'is_approved_admin',
--         'is_approved_super_admin',
--         'admin_list_employee_profiles',
--         'admin_get_employee_profile',
--         'admin_update_employee_status',
--         'admin_update_employee_profile',
--         'admin_delete_employee_profile',
--         'super_admin_set_employee_role'
--       )
--     ORDER BY p.proname;
--   SELECT to_regclass('public.employee_deletion_reconciliation') AS reconciliation_table,
--          relrowsecurity AS rls_enabled
--     FROM pg_class
--     WHERE oid = 'public.employee_deletion_reconciliation'::regclass;
-- ============================================================================
