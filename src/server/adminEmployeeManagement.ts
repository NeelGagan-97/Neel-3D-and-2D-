import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Request } from 'express';
import type {
  AdminUpdateEmployeeInput,
  EmployeeProfile,
  EmployeeRole,
  ManageableEmployeeRole,
} from '../types/auth';
import {
  isValidUuid,
  normalizeEmail,
  normalizeEmployeeId,
  normalizeUsername,
  validateAdminEmployeeEditInput,
} from '../utils/authValidation';

export interface StrictAdminAuthResult {
  ok: boolean;
  status: number;
  code?: string;
  error?: string;
  sb?: SupabaseClient;
  adminAuthUserId?: string;
  adminProfileId?: string;
  adminRole?: 'SUPER_ADMIN' | 'ADMIN';
  isSuperAdmin?: boolean;
}

export interface AdminEmployeeMutationResult<T = void> {
  ok: boolean;
  status: number;
  code?: string;
  error?: string;
  fieldErrors?: Record<string, string>;
  data?: T;
}

const SOLE_SUPER_ADMIN_UID = '94fd4f13-09e4-4fa4-a83f-4900649b1ffc';
const SOLE_SUPER_ADMIN_EMAIL = 'neelgaganat97@gmail.com';

function isProtectedSuperAdminProfile(
  target: Pick<EmployeeProfile, 'role' | 'auth_user_id' | 'email'>
): boolean {
  return (
    target.role === 'SUPER_ADMIN' ||
    target.auth_user_id === SOLE_SUPER_ADMIN_UID ||
    normalizeEmail(target.email || '') === SOLE_SUPER_ADMIN_EMAIL
  );
}

function isAuthUserNotFoundError(err: { message?: string; status?: number; code?: string } | null | undefined): boolean {
  if (!err) return false;
  const lower = (err.message || '').toLowerCase();
  return lower.includes('user not found') || err.status === 404 || err.code === 'user_not_found';
}

function normalizeSupabaseUrl(raw: string | undefined): string {
  return (raw || '').trim().replace(/\/+$/, '');
}

function extractHostname(rawUrl: string | undefined): string | null {
  const normalized = normalizeSupabaseUrl(rawUrl);
  if (!normalized) return null;
  try {
    return new URL(normalized).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Extracts only the non-secret `iss` hostname from a JWT payload for diagnostic
 * mismatch reporting. NEVER used for authorization — user identity is always
 * verified via Supabase Auth (`sb.auth.getUser(token)`).
 */
function extractJwtIssuerHost(token: string): string | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
      iss?: unknown;
    };
    if (typeof payload?.iss === 'string') {
      return extractHostname(payload.iss);
    }
  } catch {
    // Ignore malformed/non-JWT tokens
  }
  return null;
}

function isUpstreamAuthConnectivityError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as { name?: unknown; status?: unknown; message?: unknown };
  const name = typeof record.name === 'string' ? record.name.toLowerCase() : '';
  const message = typeof record.message === 'string' ? record.message.toLowerCase() : '';
  const status = typeof record.status === 'number' && Number.isFinite(record.status) ? record.status : null;

  if (name === 'authretryablefetcherror') return true;
  if (status !== null && (status === 0 || status >= 500)) return true;

  return (
    message.includes('fetch failed') ||
    message.includes('failed to fetch') ||
    message.includes('enotfound') ||
    message.includes('econnrefused') ||
    message.includes('econnreset') ||
    message.includes('etimedout') ||
    message.includes('timed out') ||
    message.includes('network') ||
    message.includes('bad gateway') ||
    message.includes('service unavailable') ||
    message.includes('gateway timeout')
  );
}

function readServerSupabaseEnv(): {
  supabaseUrl: string;
  frontendSupabaseUrl: string;
  serviceRoleKey: string;
} {
  const frontendSupabaseUrl = normalizeSupabaseUrl(process.env.VITE_SUPABASE_URL);
  const supabaseUrl = normalizeSupabaseUrl(process.env.SUPABASE_URL) || frontendSupabaseUrl;
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  return { supabaseUrl, frontendSupabaseUrl, serviceRoleKey };
}

/**
 * Strictly authenticates a server-side admin employee-management request:
 * - Requires SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY on the server
 * - Requires a valid Supabase Authorization: Bearer <jwt>
 * - Verifies caller's public.employee_profiles row has role IN ('SUPER_ADMIN', 'ADMIN')
 *   AND account_status = 'APPROVED'
 * Never allows header-spoofed bypasses.
 */
export async function verifyStrictSupabaseAdminRequest(
  req: Pick<Request, 'headers'>,
  options?: {
    createSupabaseClient?: (url: string, key: string) => SupabaseClient;
  }
): Promise<StrictAdminAuthResult> {
  const { supabaseUrl, frontendSupabaseUrl, serviceRoleKey } = readServerSupabaseEnv();
  if (!supabaseUrl || !serviceRoleKey) {
    return {
      ok: false,
      status: 503,
      code: 'SERVER_ADMIN_NOT_CONFIGURED',
      error:
        'Server-side Supabase admin credentials (SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY) are not configured.',
    };
  }

  const authHeader = String(req.headers.authorization || '').trim();
  const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
  const token = bearerMatch ? bearerMatch[1].trim() : '';
  if (!token) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_REQUIRED',
      error: 'Authentication bearer token is required.',
    };
  }

  const sb = options?.createSupabaseClient
    ? options.createSupabaseClient(supabaseUrl, serviceRoleKey)
    : createClient(supabaseUrl, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });

  const serverHost = extractHostname(supabaseUrl);
  const expectedClientHost = extractJwtIssuerHost(token) ?? extractHostname(frontendSupabaseUrl);
  const hasProjectMismatch = Boolean(
    serverHost && expectedClientHost && serverHost !== expectedClientHost
  );

  let userData: { user: { id: string } | null } | null = null;
  let userErr: unknown = null;

  try {
    const res = await sb.auth.getUser(token);
    userData = res.data;
    userErr = res.error;
  } catch (err) {
    userErr = err;
  }

  if (userErr || !userData?.user?.id) {
    if (hasProjectMismatch) {
      return {
        ok: false,
        status: 503,
        code: 'SERVER_SUPABASE_PROJECT_MISMATCH',
        error: `Server Supabase configuration (${serverHost}) does not match the active sign-in project (${expectedClientHost}). Update server SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY to match.`,
      };
    }

    if (isUpstreamAuthConnectivityError(userErr)) {
      return {
        ok: false,
        status: 503,
        code: 'SERVER_AUTH_UNREACHABLE',
        error: serverHost
          ? `Unable to reach the configured Supabase authentication server (${serverHost}). Verify server SUPABASE_URL and connectivity.`
          : 'Unable to reach the configured Supabase authentication server. Verify server SUPABASE_URL and connectivity.',
      };
    }

    return {
      ok: false,
      status: 401,
      code: 'INVALID_SESSION',
      error: 'Invalid or expired authentication session.',
    };
  }

  const adminAuthUserId = userData.user.id;
  const { data: profile, error: profErr } = await sb
    .from('employee_profiles')
    .select('id, auth_user_id, email, role, account_status')
    .eq('auth_user_id', adminAuthUserId)
    .maybeSingle();

  const verifiedRole =
    profile?.role === 'SUPER_ADMIN' || profile?.role === 'ADMIN' ? profile.role : null;

  const isImpersonatedSuperAdmin =
    verifiedRole === 'SUPER_ADMIN' &&
    (profile?.auth_user_id !== SOLE_SUPER_ADMIN_UID ||
      normalizeEmail(String(profile?.email || '')) !== SOLE_SUPER_ADMIN_EMAIL);

  if (
    profErr ||
    !profile ||
    profile.auth_user_id !== adminAuthUserId ||
    !verifiedRole ||
    profile.account_status !== 'APPROVED' ||
    isImpersonatedSuperAdmin
  ) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      error: 'Forbidden: Approved administrator privileges are required.',
    };
  }

  return {
    ok: true,
    status: 200,
    sb,
    adminAuthUserId,
    adminProfileId: String(profile.id),
    adminRole: verifiedRole,
    isSuperAdmin: verifiedRole === 'SUPER_ADMIN',
  };
}

function mapServerConstraintError(
  message: string,
  code?: string | null,
  details?: string | null
): { status: number; error: string; fieldErrors: Record<string, string> } {
  const combined = `${message ?? ''} ${details ?? ''}`.toLowerCase();
  const normCode = (code ?? '').trim().toLowerCase();

  if (
    normCode === 'email_exists' ||
    combined.includes('already been registered') ||
    combined.includes('already registered') ||
    combined.includes('employee_profiles_email_key') ||
    combined.includes('idx_employee_profiles_email') ||
    (normCode === '23505' && combined.includes('email'))
  ) {
    return {
      status: 409,
      error: 'An account with this email address already exists.',
      fieldErrors: { email: 'This email address is already registered.' },
    };
  }

  if (
    combined.includes('employee_profiles_employee_id_key') ||
    combined.includes('idx_employee_profiles_employee_id') ||
    (normCode === '23505' && combined.includes('employee_id'))
  ) {
    return {
      status: 409,
      error: 'This Employee ID is already registered.',
      fieldErrors: { employeeId: 'This Employee ID is already registered.' },
    };
  }

  if (
    combined.includes('employee_profiles_username_key') ||
    combined.includes('idx_employee_profiles_username') ||
    (normCode === '23505' && combined.includes('username'))
  ) {
    return {
      status: 409,
      error: 'This username is already taken.',
      fieldErrors: { username: 'This username is already in use.' },
    };
  }

  if (combined.includes('password') && (combined.includes('weak') || combined.includes('at least'))) {
    return {
      status: 400,
      error: 'The new password does not meet strength requirements.',
      fieldErrors: { password: 'Choose a stronger password with at least 8 characters.' },
    };
  }

  return {
    status: normCode === '23505' ? 409 : 400,
    error: message || 'Unable to update employee account.',
    fieldErrors: {},
  };
}

/**
 * Updates an employee's profile fields (name, employee ID, optional username, email, mobile)
 * and optionally updates their stored password in Supabase Auth (hashed by GoTrue).
 * Enforces strict role hierarchy:
 * - SUPER_ADMIN manages ADMIN and EMPLOYEE accounts
 * - ADMIN manages EMPLOYEE accounts only
 * - Nobody can modify self or any SUPER_ADMIN account, and this handler never alters role or account_status.
 */
export async function handleAdminUpdateEmployee(
  sb: SupabaseClient,
  adminAuthUserId: string,
  profileId: string,
  rawBody: unknown,
  actingRole: EmployeeRole = 'ADMIN'
): Promise<AdminEmployeeMutationResult<{ profile: EmployeeProfile; passwordUpdated: boolean }>> {
  if (actingRole !== 'SUPER_ADMIN' && actingRole !== 'ADMIN') {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      error: 'Forbidden: Approved administrator privileges are required.',
    };
  }

  const cleanProfileId = String(profileId || '').trim();
  if (!isValidUuid(cleanProfileId)) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_PROFILE_ID',
      error: 'Invalid employee profile ID.',
    };
  }

  if (!rawBody || typeof rawBody !== 'object') {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_PAYLOAD',
      error: 'Request body must be a JSON object.',
    };
  }

  const body = rawBody as Record<string, unknown>;
  const input: AdminUpdateEmployeeInput = {
    fullName: typeof body.fullName === 'string' ? body.fullName : '',
    employeeId: typeof body.employeeId === 'string' ? body.employeeId : '',
    ...(body.username !== undefined
      ? { username: typeof body.username === 'string' ? body.username : '' }
      : {}),
    email: typeof body.email === 'string' ? body.email : '',
    mobile: typeof body.mobile === 'string' ? body.mobile : '',
    password: typeof body.password === 'string' ? body.password : '',
    confirmPassword: typeof body.confirmPassword === 'string' ? body.confirmPassword : '',
  };

  const validation = validateAdminEmployeeEditInput(input);
  if (!validation.valid) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      error: 'Please correct the highlighted fields before saving.',
      fieldErrors: validation.fieldErrors,
    };
  }

  const { data: targetRow, error: targetErr } = await sb
    .from('employee_profiles')
    .select('*')
    .eq('id', cleanProfileId)
    .maybeSingle();

  if (targetErr) {
    return {
      ok: false,
      status: 500,
      code: 'LOOKUP_FAILED',
      error: 'Unable to load the target employee profile.',
    };
  }

  if (!targetRow) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      error: 'Employee profile not found.',
    };
  }

  const target = targetRow as EmployeeProfile;
  if (target.auth_user_id === adminAuthUserId) {
    return {
      ok: false,
      status: 403,
      code: 'SELF_MODIFICATION_FORBIDDEN',
      error: 'Administrators cannot modify their own account through employee management.',
    };
  }

  if (isProtectedSuperAdminProfile(target)) {
    return {
      ok: false,
      status: 403,
      code: 'SUPER_ADMIN_PROTECTED',
      error: 'The Super Admin profile is immutable and cannot be modified.',
    };
  }

  if (target.role === 'ADMIN' && actingRole !== 'SUPER_ADMIN') {
    return {
      ok: false,
      status: 403,
      code: 'ADMIN_PROTECTED',
      error: 'Only the Super Admin can modify Administrator accounts.',
    };
  }

  if (target.role !== 'EMPLOYEE' && target.role !== 'ADMIN') {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      error: 'Target account role cannot be modified.',
    };
  }

  const nextFullName = input.fullName.trim();
  const nextEmployeeId = normalizeEmployeeId(input.employeeId);
  const nextUsername =
    input.username !== undefined ? normalizeUsername(input.username) : target.username;
  const nextEmail = normalizeEmail(input.email);
  const nextMobile = input.mobile.trim();
  const newPassword = input.password && input.password.length > 0 ? input.password : null;

  if (nextEmail === SOLE_SUPER_ADMIN_EMAIL) {
    return {
      ok: false,
      status: 403,
      code: 'SUPER_ADMIN_PROTECTED',
      error: 'The Super Admin email address cannot be assigned to another account.',
      fieldErrors: { email: 'This email address is reserved for the Super Admin account.' },
    };
  }

  // Pre-check uniqueness against other employee_profiles rows
  const [emailDup, empIdDup, userDup] = await Promise.all([
    sb
      .from('employee_profiles')
      .select('id')
      .ilike('email', nextEmail)
      .neq('id', cleanProfileId)
      .limit(1),
    sb
      .from('employee_profiles')
      .select('id')
      .ilike('employee_id', nextEmployeeId)
      .neq('id', cleanProfileId)
      .limit(1),
    sb
      .from('employee_profiles')
      .select('id')
      .ilike('username', nextUsername)
      .neq('id', cleanProfileId)
      .limit(1),
  ]);

  const conflictErrors: Record<string, string> = {};
  if (Array.isArray(emailDup.data) && emailDup.data.length > 0) {
    conflictErrors.email = 'This email address is already registered to another employee.';
  }
  if (Array.isArray(empIdDup.data) && empIdDup.data.length > 0) {
    conflictErrors.employeeId = 'This Employee ID is already assigned to another employee.';
  }
  if (Array.isArray(userDup.data) && userDup.data.length > 0) {
    conflictErrors.username = 'This username is already taken by another employee.';
  }

  if (Object.keys(conflictErrors).length > 0) {
    return {
      ok: false,
      status: 409,
      code: 'DUPLICATE_VALUE',
      error: Object.values(conflictErrors)[0],
      fieldErrors: conflictErrors,
    };
  }

  // Verify the target Auth account exists via Supabase Auth Admin API BEFORE mutating anything
  let existingMeta: Record<string, unknown> = {};
  let previousEmailConfirmedAt: string | null | undefined = undefined;
  try {
    const existingAuthRes = await sb.auth.admin.getUserById(target.auth_user_id);
    if (existingAuthRes.error || !existingAuthRes.data?.user) {
      const notFound = isAuthUserNotFoundError(
        existingAuthRes.error as { message?: string; status?: number; code?: string } | null
      );
      return {
        ok: false,
        status: notFound ? 404 : 502,
        code: notFound ? 'AUTH_USER_NOT_FOUND' : 'AUTH_LOOKUP_FAILED',
        error: notFound
          ? 'Associated Supabase Auth account was not found; no changes were saved.'
          : existingAuthRes.error?.message ||
            'Unable to verify the employee authentication account; no changes were saved.',
      };
    }

    const meta = existingAuthRes.data.user.user_metadata;
    if (meta && typeof meta === 'object') {
      existingMeta = { ...(meta as Record<string, unknown>) };
    }
    previousEmailConfirmedAt = existingAuthRes.data.user.email_confirmed_at ?? null;
  } catch (err) {
    return {
      ok: false,
      status: 502,
      code: 'AUTH_LOOKUP_FAILED',
      error:
        err instanceof Error
          ? err.message
          : 'Unable to reach Supabase Auth Admin API; no changes were saved.',
    };
  }

  // Phase 1: Update employee_profiles FIRST so any DB constraint/trigger/concurrency failure
  // leaves Supabase Auth (including irreversible password hashes) completely untouched.
  const { data: updatedProfileRow, error: profileUpdateErr } = await sb
    .from('employee_profiles')
    .update({
      full_name: nextFullName,
      employee_id: nextEmployeeId,
      username: nextUsername,
      email: nextEmail,
      mobile: nextMobile,
      updated_at: new Date().toISOString(),
    })
    .eq('id', cleanProfileId)
    .eq('role', target.role)
    .neq('role', 'SUPER_ADMIN')
    .neq('auth_user_id', SOLE_SUPER_ADMIN_UID)
    .select('*')
    .maybeSingle();

  if (profileUpdateErr || !updatedProfileRow) {
    const mapped = mapServerConstraintError(
      profileUpdateErr?.message || 'Unable to save updated employee profile.',
      profileUpdateErr?.code,
      profileUpdateErr?.details
    );
    return {
      ok: false,
      status: !profileUpdateErr && !updatedProfileRow ? 409 : mapped.status,
      code: !profileUpdateErr && !updatedProfileRow ? 'TARGET_CHANGED' : 'PROFILE_UPDATE_FAILED',
      error:
        !profileUpdateErr && !updatedProfileRow
          ? 'Target employee role or status changed concurrently; please refresh and retry.'
          : mapped.error,
      fieldErrors: mapped.fieldErrors,
    };
  }

  // Phase 2: Synchronize email, password, and user_metadata via Supabase Auth Admin API.
  // If Auth Admin API fails, losslessly roll back employee_profiles to the exact pre-update snapshot.
  const emailChanged = normalizeEmail(target.email) !== nextEmail;
  const authUpdatePayload: {
    email?: string;
    email_confirm?: boolean;
    password?: string;
    user_metadata: Record<string, unknown>;
  } = {
    user_metadata: {
      ...existingMeta,
      full_name: nextFullName,
      employee_id: nextEmployeeId,
      username: nextUsername,
      mobile: nextMobile,
    },
  };

  if (emailChanged) {
    authUpdatePayload.email = nextEmail;
    authUpdatePayload.email_confirm = true;
  }
  if (newPassword) {
    authUpdatePayload.password = newPassword;
  }

  let updatedAuthData: { user: { email_confirmed_at?: string | null } | null } | null = null;
  let authUpdateErr: { message?: string; code?: string; status?: number } | null = null;
  try {
    const authRes = await sb.auth.admin.updateUserById(target.auth_user_id, authUpdatePayload);
    updatedAuthData = authRes.data as { user: { email_confirmed_at?: string | null } | null } | null;
    authUpdateErr = authRes.error as { message?: string; code?: string; status?: number } | null;
  } catch (err) {
    authUpdateErr = {
      message: err instanceof Error ? err.message : 'Supabase Auth Admin API update threw an error.',
      status: 502,
    };
  }

  if (authUpdateErr) {
    let rollbackFailed = false;
    try {
      const { error: rollbackErr } = await sb
        .from('employee_profiles')
        .update({
          full_name: target.full_name,
          employee_id: target.employee_id,
          username: target.username,
          email: target.email,
          mobile: target.mobile,
          updated_at: target.updated_at,
        })
        .eq('id', cleanProfileId)
        .eq('role', target.role)
        .neq('role', 'SUPER_ADMIN')
        .neq('auth_user_id', SOLE_SUPER_ADMIN_UID);
      if (rollbackErr) {
        rollbackFailed = true;
        console.error('[AdminEmployeeManagement] Profile rollback failed after Auth update error:', {
          profileId: cleanProfileId,
          code: rollbackErr.code ?? null,
          message: rollbackErr.message ?? null,
        });
      }
    } catch (rollbackErr) {
      rollbackFailed = true;
      console.error('[AdminEmployeeManagement] Profile rollback threw after Auth update error:', {
        profileId: cleanProfileId,
        message: rollbackErr instanceof Error ? rollbackErr.message : 'Unknown rollback error',
      });
    }

    if (rollbackFailed) {
      return {
        ok: false,
        status: 500,
        code: 'AUTH_UPDATE_ROLLBACK_FAILED',
        error:
          'Authentication update failed and automatic profile rollback did not complete. Please inspect this employee record immediately.',
      };
    }

    const mapped = mapServerConstraintError(
      authUpdateErr.message || 'Unable to update employee credentials.',
      authUpdateErr.code
    );
    return {
      ok: false,
      status: authUpdateErr.status && authUpdateErr.status >= 500 ? authUpdateErr.status : mapped.status,
      code: 'AUTH_UPDATE_FAILED',
      error: mapped.error,
      fieldErrors: mapped.fieldErrors,
    };
  }

  const emailConfirmedAt =
    updatedAuthData?.user?.email_confirmed_at ?? previousEmailConfirmedAt;

  const finalProfile: EmployeeProfile = {
    ...(updatedProfileRow as EmployeeProfile),
    ...(emailConfirmedAt !== undefined ? { email_confirmed_at: emailConfirmedAt } : {}),
  };

  return {
    ok: true,
    status: 200,
    data: {
      profile: finalProfile,
      passwordUpdated: Boolean(newPassword),
    },
  };
}

/**
 * Permanently deletes a user's public.employee_profiles record AND their
 * Supabase Auth account (email/password credentials & active sessions).
 * Enforces strict role hierarchy:
 * - SUPER_ADMIN may delete ADMIN and EMPLOYEE accounts
 * - ADMIN may delete EMPLOYEE accounts only
 * - Nobody can delete self or any SUPER_ADMIN account.
 */
export async function handleAdminDeleteEmployee(
  sb: SupabaseClient,
  adminAuthUserId: string,
  profileId: string,
  actingRole: EmployeeRole = 'ADMIN'
): Promise<
  AdminEmployeeMutationResult<{
    deletedProfileId: string;
    deletedAuthUserId: string;
    deletedEmployeeName: string;
    deletedEmployeeId: string;
  }>
> {
  if (actingRole !== 'SUPER_ADMIN' && actingRole !== 'ADMIN') {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      error: 'Forbidden: Approved administrator privileges are required.',
    };
  }

  const cleanProfileId = String(profileId || '').trim();
  if (!isValidUuid(cleanProfileId)) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_PROFILE_ID',
      error: 'Invalid employee profile ID.',
    };
  }

  const { data: targetRow, error: targetErr } = await sb
    .from('employee_profiles')
    .select('*')
    .eq('id', cleanProfileId)
    .maybeSingle();

  if (targetErr) {
    return {
      ok: false,
      status: 500,
      code: 'LOOKUP_FAILED',
      error: 'Unable to load the target employee profile.',
    };
  }

  if (!targetRow) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      error: 'Employee profile not found.',
    };
  }

  const target = targetRow as EmployeeProfile;
  if (target.auth_user_id === adminAuthUserId) {
    return {
      ok: false,
      status: 403,
      code: 'SELF_DELETE_FORBIDDEN',
      error: 'Administrators cannot delete their own account.',
    };
  }

  if (isProtectedSuperAdminProfile(target)) {
    return {
      ok: false,
      status: 403,
      code: 'SUPER_ADMIN_PROTECTED',
      error: 'The Super Admin profile is immutable and cannot be deleted.',
    };
  }

  if (target.role === 'ADMIN' && actingRole !== 'SUPER_ADMIN') {
    return {
      ok: false,
      status: 403,
      code: 'ADMIN_PROTECTED',
      error: 'Only the Super Admin can delete Administrator accounts.',
    };
  }

  if (target.role !== 'EMPLOYEE' && target.role !== 'ADMIN') {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      error: 'Target account role cannot be deleted.',
    };
  }

  // Pre-verify Auth Admin API reachability before deleting the profile row.
  // If Auth user is already absent (404), proceed cleanly to remove the orphaned profile row.
  let authUserAlreadyMissing = false;
  try {
    const authLookupRes = await sb.auth.admin.getUserById(target.auth_user_id);
    if (authLookupRes.error) {
      if (
        isAuthUserNotFoundError(
          authLookupRes.error as { message?: string; status?: number; code?: string }
        )
      ) {
        authUserAlreadyMissing = true;
      } else {
        return {
          ok: false,
          status: 502,
          code: 'AUTH_LOOKUP_FAILED',
          error:
            authLookupRes.error.message ||
            'Unable to verify the employee authentication account before deletion; no records were deleted.',
        };
      }
    } else if (!authLookupRes.data?.user) {
      authUserAlreadyMissing = true;
    }
  } catch (err) {
    return {
      ok: false,
      status: 502,
      code: 'AUTH_LOOKUP_FAILED',
      error:
        err instanceof Error
          ? err.message
          : 'Unable to reach Supabase Auth Admin API before deletion; no records were deleted.',
    };
  }

  // Delete profile row first (with atomic role/Super-Admin guards + RETURNING check) so RESTRICT
  // foreign keys to auth.users never block Auth deletion, while preventing Auth deletion if 0 rows matched.
  const { data: deletedProfileRow, error: deleteProfileErr } = await sb
    .from('employee_profiles')
    .delete()
    .eq('id', cleanProfileId)
    .eq('role', target.role)
    .neq('role', 'SUPER_ADMIN')
    .neq('auth_user_id', SOLE_SUPER_ADMIN_UID)
    .select('id')
    .maybeSingle();

  if (deleteProfileErr) {
    return {
      ok: false,
      status: 500,
      code: 'PROFILE_DELETE_FAILED',
      error: deleteProfileErr.message || 'Unable to delete employee profile record.',
    };
  }

  if (!deletedProfileRow) {
    return {
      ok: false,
      status: 409,
      code: 'TARGET_CHANGED',
      error: 'Target employee account changed concurrently or was already deleted; no authentication record was deleted.',
    };
  }

  if (!authUserAlreadyMissing) {
    let deleteAuthErr: { message?: string; status?: number; code?: string } | null = null;
    try {
      const authDelRes = await sb.auth.admin.deleteUser(target.auth_user_id);
      deleteAuthErr = authDelRes.error as { message?: string; status?: number; code?: string } | null;
    } catch (err) {
      deleteAuthErr = {
        message: err instanceof Error ? err.message : 'Supabase Auth Admin API delete threw an error.',
        status: 502,
      };
    }

    if (deleteAuthErr && !isAuthUserNotFoundError(deleteAuthErr)) {
      // Restore the deleted profile row so employee_profiles and auth.users remain consistent
      let restoreFailed = false;
      try {
        const { error: restoreErr } = await sb.from('employee_profiles').insert({
          id: target.id,
          auth_user_id: target.auth_user_id,
          full_name: target.full_name,
          employee_id: target.employee_id,
          username: target.username,
          email: target.email,
          mobile: target.mobile,
          role: target.role,
          account_status: target.account_status,
          approved_at: target.approved_at,
          approved_by: target.approved_by,
          created_at: target.created_at,
          updated_at: target.updated_at,
        });
        if (restoreErr) {
          restoreFailed = true;
          console.error('[AdminEmployeeManagement] Profile restore failed after Auth delete error:', {
            profileId: target.id,
            code: restoreErr.code ?? null,
            message: restoreErr.message ?? null,
          });
        }
      } catch (restoreErr) {
        restoreFailed = true;
        console.error('[AdminEmployeeManagement] Profile restore threw after Auth delete error:', {
          profileId: target.id,
          message: restoreErr instanceof Error ? restoreErr.message : 'Unknown restore error',
        });
      }

      if (restoreFailed) {
        return {
          ok: false,
          status: 500,
          code: 'AUTH_DELETE_ROLLBACK_FAILED',
          error:
            'Authentication account deletion failed and automatic profile restoration did not complete. Please inspect this employee record immediately.',
        };
      }

      return {
        ok: false,
        status: 500,
        code: 'AUTH_DELETE_FAILED',
        error:
          deleteAuthErr.message ||
          'Unable to remove the employee login account from authentication storage.',
      };
    }
  }

  return {
    ok: true,
    status: 200,
    data: {
      deletedProfileId: target.id,
      deletedAuthUserId: target.auth_user_id,
      deletedEmployeeName: target.full_name,
      deletedEmployeeId: target.employee_id,
    },
  };
}

/**
 * Super-Admin-only role promotion/demotion handler (EMPLOYEE <-> ADMIN).
 * Enforces:
 * - Caller must be an approved SUPER_ADMIN (verified both from caller context and DB row)
 * - Never allows self-promotion or self-demotion
 * - Never allows modifying, demoting, or assigning SUPER_ADMIN
 * - Requires target to be APPROVED before promotion to ADMIN
 */
export async function handleSuperAdminSetEmployeeRole(
  sb: SupabaseClient,
  actorAuthUserId: string,
  actingRole: EmployeeRole,
  profileId: string,
  rawBody: unknown
): Promise<
  AdminEmployeeMutationResult<{
    profile: EmployeeProfile;
    previousRole: EmployeeRole;
    roleChanged: boolean;
  }>
> {
  if (actingRole !== 'SUPER_ADMIN') {
    return {
      ok: false,
      status: 403,
      code: 'SUPER_ADMIN_REQUIRED',
      error: 'Forbidden: Only the approved Super Admin can change user roles.',
    };
  }

  const cleanProfileId = String(profileId || '').trim();
  if (!isValidUuid(cleanProfileId)) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_PROFILE_ID',
      error: 'Invalid employee profile ID.',
    };
  }

  if (!rawBody || typeof rawBody !== 'object') {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_PAYLOAD',
      error: 'Request body must be a JSON object.',
    };
  }

  const body = rawBody as Record<string, unknown>;
  const rawRole = typeof body.role === 'string' ? body.role.trim().toUpperCase() : '';
  if (rawRole === 'SUPER_ADMIN') {
    return {
      ok: false,
      status: 403,
      code: 'SUPER_ADMIN_ROLE_PROTECTED',
      error: 'The Super Admin role cannot be assigned or transferred.',
    };
  }
  if (rawRole !== 'ADMIN' && rawRole !== 'EMPLOYEE') {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_ROLE',
      error: 'Target role must be either ADMIN or EMPLOYEE.',
    };
  }
  const nextRole: ManageableEmployeeRole = rawRole;

  // Defense-in-depth: re-verify caller is still the exact approved SUPER_ADMIN in the database
  const { data: actorRow, error: actorErr } = await sb
    .from('employee_profiles')
    .select('id, auth_user_id, email, role, account_status')
    .eq('auth_user_id', actorAuthUserId)
    .maybeSingle();

  if (
    actorErr ||
    !actorRow ||
    actorRow.auth_user_id !== actorAuthUserId ||
    actorRow.auth_user_id !== SOLE_SUPER_ADMIN_UID ||
    normalizeEmail(String(actorRow.email || '')) !== SOLE_SUPER_ADMIN_EMAIL ||
    actorRow.role !== 'SUPER_ADMIN' ||
    actorRow.account_status !== 'APPROVED'
  ) {
    return {
      ok: false,
      status: 403,
      code: 'SUPER_ADMIN_REQUIRED',
      error: 'Forbidden: Only the approved Super Admin can change user roles.',
    };
  }

  const { data: targetRow, error: targetErr } = await sb
    .from('employee_profiles')
    .select('*')
    .eq('id', cleanProfileId)
    .maybeSingle();

  if (targetErr) {
    return {
      ok: false,
      status: 500,
      code: 'LOOKUP_FAILED',
      error: 'Unable to load the target employee profile.',
    };
  }

  if (!targetRow) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      error: 'Employee profile not found.',
    };
  }

  const target = targetRow as EmployeeProfile;
  if (target.auth_user_id === actorAuthUserId) {
    return {
      ok: false,
      status: 403,
      code: 'SELF_ROLE_CHANGE_FORBIDDEN',
      error: 'Super Admin cannot promote or demote their own account.',
    };
  }

  if (isProtectedSuperAdminProfile(target)) {
    return {
      ok: false,
      status: 403,
      code: 'SUPER_ADMIN_PROTECTED',
      error: 'The Super Admin profile is immutable and its role cannot be modified or demoted.',
    };
  }

  if (target.role !== 'EMPLOYEE' && target.role !== 'ADMIN') {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      error: 'Target account role cannot be modified.',
    };
  }

  if (nextRole === 'ADMIN' && target.account_status !== 'APPROVED') {
    return {
      ok: false,
      status: 400,
      code: 'TARGET_NOT_APPROVED',
      error: 'Only approved accounts can be promoted to Administrator.',
    };
  }

  if (target.role === nextRole) {
    return {
      ok: true,
      status: 200,
      data: {
        profile: target,
        previousRole: target.role,
        roleChanged: false,
      },
    };
  }

  const { data: updatedRow, error: updateErr } = await sb
    .from('employee_profiles')
    .update({
      role: nextRole,
      updated_at: new Date().toISOString(),
    })
    .eq('id', cleanProfileId)
    .eq('role', target.role)
    .neq('role', 'SUPER_ADMIN')
    .neq('auth_user_id', SOLE_SUPER_ADMIN_UID)
    .select('*')
    .maybeSingle();

  if (updateErr || !updatedRow) {
    return {
      ok: false,
      status: updateErr?.code === '42501' || updateErr?.code === 'P0001' ? 403 : 500,
      code: 'ROLE_UPDATE_FAILED',
      error:
        updateErr?.message ||
        'Unable to update user role. Verify the Super Admin database migration has been applied.',
    };
  }

  return {
    ok: true,
    status: 200,
    data: {
      profile: updatedRow as EmployeeProfile,
      previousRole: target.role,
      roleChanged: true,
    },
  };
}
