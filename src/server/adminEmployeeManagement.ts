import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Request } from 'express';
import type { AdminUpdateEmployeeInput, EmployeeProfile } from '../types/auth';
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
}

export interface AdminEmployeeMutationResult<T = void> {
  ok: boolean;
  status: number;
  code?: string;
  error?: string;
  fieldErrors?: Record<string, string>;
  data?: T;
}

function readServerSupabaseEnv(): { supabaseUrl: string; serviceRoleKey: string } {
  const supabaseUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  return { supabaseUrl, serviceRoleKey };
}

/**
 * Strictly authenticates a server-side admin employee-management request:
 * - Requires SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY on the server
 * - Requires a valid Supabase Authorization: Bearer <jwt>
 * - Verifies caller's public.employee_profiles row has role = 'ADMIN' AND account_status = 'APPROVED'
 * Never allows header-spoofed bypasses.
 */
export async function verifyStrictSupabaseAdminRequest(
  req: Request
): Promise<StrictAdminAuthResult> {
  const { supabaseUrl, serviceRoleKey } = readServerSupabaseEnv();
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
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_REQUIRED',
      error: 'Authentication bearer token is required.',
    };
  }

  const sb = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: userData, error: userErr } = await sb.auth.getUser(token);
  if (userErr || !userData?.user?.id) {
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
    .select('id, auth_user_id, role, account_status')
    .eq('auth_user_id', adminAuthUserId)
    .maybeSingle();

  if (
    profErr ||
    !profile ||
    profile.auth_user_id !== adminAuthUserId ||
    profile.role !== 'ADMIN' ||
    profile.account_status !== 'APPROVED'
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
 * Strictly forbids editing self or any ADMIN account, and never alters role or account_status.
 */
export async function handleAdminUpdateEmployee(
  sb: SupabaseClient,
  adminAuthUserId: string,
  profileId: string,
  rawBody: unknown
): Promise<AdminEmployeeMutationResult<{ profile: EmployeeProfile; passwordUpdated: boolean }>> {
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

  if (target.role === 'ADMIN') {
    return {
      ok: false,
      status: 403,
      code: 'ADMIN_PROTECTED',
      error: 'Administrator accounts cannot be modified through employee management actions.',
    };
  }

  const nextFullName = input.fullName.trim();
  const nextEmployeeId = normalizeEmployeeId(input.employeeId);
  const nextUsername =
    input.username !== undefined ? normalizeUsername(input.username) : target.username;
  const nextEmail = normalizeEmail(input.email);
  const nextMobile = input.mobile.trim();
  const newPassword = input.password && input.password.length > 0 ? input.password : null;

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

  // Fetch existing auth user metadata so we preserve unrelated keys & capture email_confirmed_at
  let existingMeta: Record<string, unknown> = {};
  let previousEmailConfirmedAt: string | null | undefined = undefined;
  try {
    const existingAuthRes = await sb.auth.admin.getUserById(target.auth_user_id);
    if (!existingAuthRes.error && existingAuthRes.data?.user) {
      const meta = existingAuthRes.data.user.user_metadata;
      if (meta && typeof meta === 'object') {
        existingMeta = { ...(meta as Record<string, unknown>) };
      }
      previousEmailConfirmedAt = existingAuthRes.data.user.email_confirmed_at ?? null;
    }
  } catch {
    // Non-fatal: proceed with fresh metadata payload
  }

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

  const { data: updatedAuthData, error: authUpdateErr } = await sb.auth.admin.updateUserById(
    target.auth_user_id,
    authUpdatePayload
  );

  if (authUpdateErr) {
    const mapped = mapServerConstraintError(
      authUpdateErr.message || 'Unable to update employee credentials.',
      (authUpdateErr as { code?: string }).code
    );
    return {
      ok: false,
      status: mapped.status,
      code: 'AUTH_UPDATE_FAILED',
      error: mapped.error,
      fieldErrors: mapped.fieldErrors,
    };
  }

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
    .eq('role', 'EMPLOYEE')
    .select('*')
    .maybeSingle();

  if (profileUpdateErr || !updatedProfileRow) {
    // Best-effort rollback of email & metadata if DB update failed
    try {
      await sb.auth.admin.updateUserById(target.auth_user_id, {
        ...(emailChanged ? { email: target.email, email_confirm: true } : {}),
        user_metadata: {
          ...existingMeta,
          full_name: target.full_name,
          employee_id: target.employee_id,
          username: target.username,
          mobile: target.mobile,
        },
      });
    } catch {
      // Ignore rollback errors
    }

    const mapped = mapServerConstraintError(
      profileUpdateErr?.message || 'Unable to save updated employee profile.',
      profileUpdateErr?.code,
      profileUpdateErr?.details
    );
    return {
      ok: false,
      status: mapped.status,
      code: 'PROFILE_UPDATE_FAILED',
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
 * Permanently deletes an employee's public.employee_profiles record AND their
 * Supabase Auth account (email/password credentials & active sessions).
 * Strictly forbids deleting self or any ADMIN account.
 */
export async function handleAdminDeleteEmployee(
  sb: SupabaseClient,
  adminAuthUserId: string,
  profileId: string
): Promise<
  AdminEmployeeMutationResult<{
    deletedProfileId: string;
    deletedAuthUserId: string;
    deletedEmployeeName: string;
    deletedEmployeeId: string;
  }>
> {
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

  if (target.role === 'ADMIN') {
    return {
      ok: false,
      status: 403,
      code: 'ADMIN_PROTECTED',
      error: 'Administrator accounts cannot be deleted through employee management.',
    };
  }

  // Delete profile row first so RESTRICT foreign keys to auth.users never block auth deletion
  const { error: deleteProfileErr } = await sb
    .from('employee_profiles')
    .delete()
    .eq('id', cleanProfileId)
    .eq('role', 'EMPLOYEE');

  if (deleteProfileErr) {
    return {
      ok: false,
      status: 500,
      code: 'PROFILE_DELETE_FAILED',
      error: deleteProfileErr.message || 'Unable to delete employee profile record.',
    };
  }

  const { error: deleteAuthErr } = await sb.auth.admin.deleteUser(target.auth_user_id);
  if (deleteAuthErr) {
    const lower = (deleteAuthErr.message || '').toLowerCase();
    const isAlreadyMissing =
      lower.includes('user not found') ||
      (deleteAuthErr as { status?: number }).status === 404 ||
      (deleteAuthErr as { code?: string }).code === 'user_not_found';

    if (!isAlreadyMissing) {
      // Best-effort restore profile row so profile & auth account remain consistent
      try {
        await sb.from('employee_profiles').insert({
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
      } catch {
        // Ignore rollback failure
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
