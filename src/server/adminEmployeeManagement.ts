import { randomUUID } from 'node:crypto';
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
  /** Caller-scoped authenticated Supabase client (runs RPCs under the caller's real auth.uid()). */
  callerSb?: SupabaseClient;
  adminAuthUserId?: string;
  adminProfileId?: string;
  adminRole?: 'SUPER_ADMIN' | 'ADMIN';
}

export interface AdminEmployeeMutationResult<T = void> {
  ok: boolean;
  status: number;
  code?: string;
  error?: string;
  fieldErrors?: Record<string, string>;
  data?: T;
}

function isServiceRoleKeyValue(key: string): boolean {
  const trimmed = key.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('sb_secret_')) return true;
  const parts = trimmed.split('.');
  if (parts.length === 3) {
    try {
      const payloadJson = Buffer.from(parts[1], 'base64url').toString('utf8');
      const payload = JSON.parse(payloadJson) as { role?: unknown };
      if (typeof payload.role === 'string' && payload.role.toLowerCase() === 'service_role') {
        return true;
      }
    } catch {
      // Non-JWT key format
    }
  }
  return false;
}

function readServerSupabaseEnv(): {
  supabaseUrl: string;
  serviceRoleKey: string;
  anonKey: string;
  anonKeyIsInvalidServiceKey: boolean;
} {
  const supabaseUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const rawAnonKey = (
    process.env.SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    ''
  ).trim();
  const anonKeyIsInvalidServiceKey =
    Boolean(rawAnonKey) &&
    (rawAnonKey === serviceRoleKey || isServiceRoleKeyValue(rawAnonKey));
  const anonKey = anonKeyIsInvalidServiceKey ? '' : rawAnonKey;
  return { supabaseUrl, serviceRoleKey, anonKey, anonKeyIsInvalidServiceKey };
}

export interface StrictAdminAuthOptions {
  /**
   * When true, requires a valid anon/publishable key on the server so a caller-scoped
   * Supabase client carrying the verified user's Bearer JWT can be constructed.
   * If unavailable, fails closed with 503 before any database or Auth mutation.
   */
  requireCallerClient?: boolean;
}

/**
 * Strictly authenticates a server-side admin employee-management request:
 * - Requires SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY on the server
 * - When requireCallerClient is true, also requires SUPABASE_ANON_KEY (or
 *   VITE_SUPABASE_ANON_KEY / VITE_SUPABASE_PUBLISHABLE_KEY) to build callerSb
 *   and refuses any service_role key in place of the anon/publishable key
 * - Requires a valid Supabase Authorization: Bearer <jwt>
 * - Verifies caller's live public.employee_profiles row has role IN ('SUPER_ADMIN', 'ADMIN')
 *   AND account_status = 'APPROVED'
 * Never allows header-spoofed bypasses.
 */
export async function verifyStrictSupabaseAdminRequest(
  req: Request,
  options?: StrictAdminAuthOptions
): Promise<StrictAdminAuthResult> {
  const { supabaseUrl, serviceRoleKey, anonKey, anonKeyIsInvalidServiceKey } =
    readServerSupabaseEnv();
  if (!supabaseUrl || !serviceRoleKey) {
    return {
      ok: false,
      status: 503,
      code: 'SERVER_ADMIN_NOT_CONFIGURED',
      error:
        'Server-side Supabase admin credentials (SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY) are not configured.',
    };
  }

  if (options?.requireCallerClient && !anonKey) {
    return {
      ok: false,
      status: 503,
      code: 'SERVER_CALLER_CLIENT_NOT_CONFIGURED',
      error: anonKeyIsInvalidServiceKey
        ? 'Invalid server configuration: SUPABASE_ANON_KEY must be the public anon/publishable key, never the service_role key. No database or Auth changes were made.'
        : 'Server-side Supabase anon/publishable key (SUPABASE_ANON_KEY, VITE_SUPABASE_ANON_KEY, or VITE_SUPABASE_PUBLISHABLE_KEY) is required for caller-scoped admin RPC execution. No database or Auth changes were made.',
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

  const normalizedRole =
    typeof profile?.role === 'string' ? profile.role.trim().toUpperCase() : '';
  const isRoleAuthorized = normalizedRole === 'SUPER_ADMIN' || normalizedRole === 'ADMIN';

  if (
    profErr ||
    !profile ||
    profile.auth_user_id !== adminAuthUserId ||
    !isRoleAuthorized ||
    profile.account_status !== 'APPROVED'
  ) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      error: 'Forbidden: Approved administrator privileges are required.',
    };
  }

  const callerSb = anonKey
    ? createClient(supabaseUrl, anonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        },
      })
    : undefined;

  return {
    ok: true,
    status: 200,
    sb,
    ...(callerSb ? { callerSb } : {}),
    adminAuthUserId,
    adminProfileId: String(profile.id),
    adminRole: normalizedRole as 'SUPER_ADMIN' | 'ADMIN',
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
  rawBody: unknown,
  adminRole: 'SUPER_ADMIN' | 'ADMIN' = 'ADMIN'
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

  if (target.role === 'SUPER_ADMIN') {
    return {
      ok: false,
      status: 403,
      code: 'SUPER_ADMIN_PROTECTED',
      error: 'Super Admin accounts cannot be modified through employee management actions.',
    };
  }

  if (target.role === 'ADMIN' && adminRole !== 'SUPER_ADMIN') {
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

  const updateQuery = sb
    .from('employee_profiles')
    .update({
      full_name: nextFullName,
      employee_id: nextEmployeeId,
      username: nextUsername,
      email: nextEmail,
      mobile: nextMobile,
      updated_at: new Date().toISOString(),
    })
    .eq('id', cleanProfileId);

  const scopedUpdateQuery =
    adminRole === 'SUPER_ADMIN'
      ? updateQuery.neq('role', 'SUPER_ADMIN')
      : updateQuery.eq('role', 'EMPLOYEE');

  const { data: updatedProfileRow, error: profileUpdateErr } = await scopedUpdateQuery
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

export type DeletionReconciliationStatus =
  | 'DELETE_REQUESTED'
  | 'PROFILE_DELETED'
  | 'AUTH_DELETE_PENDING'
  | 'RESOLVED_DELETED'
  | 'MANUAL_REVIEW_REQUIRED';

type AuthUserDeletionState = 'DELETED' | 'STILL_EXISTS' | 'UNKNOWN';
type AuthDeleteAttemptOutcome =
  | 'OK'
  | 'ALREADY_MISSING'
  | 'API_ERROR'
  | 'PERMANENT_API_ERROR'
  | 'NETWORK_THROWN';

export interface DeletionReconciliationRecord {
  profile_id: string;
  auth_user_id: string;
  target_role: 'ADMIN' | 'EMPLOYEE';
  target_employee_id: string;
  target_full_name: string;
  initiated_by_auth_user_id: string;
  status: DeletionReconciliationStatus;
  in_flight_token: string | null;
  lease_expires_at: string | null;
  last_delete_outcome: string;
  last_error_code: string | null;
  attempt_count: number;
  version: number;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
}

export type DeletionWorkflowStageHook =
  | 'DELETE_REQUESTED'
  | 'BEFORE_PROFILE_RPC'
  | 'AFTER_PROFILE_RPC'
  | 'PROFILE_DELETED'
  | 'AUTH_DELETE_PENDING'
  | 'BEFORE_AUTH_DELETE'
  | 'AFTER_AUTH_DELETE'
  | 'BEFORE_PROFILE_RESTORE'
  | 'AFTER_PROFILE_RESTORE'
  | 'RESOLVED_DELETED';

export interface HandleAdminDeleteEmployeeOptions {
  /** Lease duration in milliseconds for active concurrent-request locking (default: 30_000). */
  leaseTtlMs?: number;
  /**
   * Periodic lease-renewal interval in milliseconds while long-running operations
   * execute (default: Math.max(1_000, Math.floor(leaseTtlMs / 3))). Set to 0 to disable
   * background heartbeat timers while retaining mandatory pre-operation lease verification.
   */
  leaseRenewIntervalMs?: number;
  /** Clock provider for deterministic lease expiry / crash-recovery testing (default: Date.now). */
  now?: () => number;
  /** Maximum automatic reconciliation attempts before escalating to MANUAL_REVIEW_REQUIRED (default: 5). */
  maxAutoReconciliationAttempts?: number;
  /** Optional lifecycle hook (used by crash-recovery & lease-expiry tests). */
  onStageCommitted?: (stage: DeletionWorkflowStageHook) => void | Promise<void>;
}

const DEFAULT_LEASE_TTL_MS = 30_000;
const DEFAULT_MAX_AUTO_RECONCILIATION_ATTEMPTS = 5;

const VALID_RECONCILIATION_TRANSITIONS: Record<
  DeletionReconciliationStatus,
  readonly DeletionReconciliationStatus[]
> = {
  DELETE_REQUESTED: ['DELETE_REQUESTED', 'PROFILE_DELETED', 'MANUAL_REVIEW_REQUIRED'],
  PROFILE_DELETED: [
    'PROFILE_DELETED',
    'AUTH_DELETE_PENDING',
    'RESOLVED_DELETED',
    'MANUAL_REVIEW_REQUIRED',
  ],
  AUTH_DELETE_PENDING: [
    'AUTH_DELETE_PENDING',
    'RESOLVED_DELETED',
    'DELETE_REQUESTED',
    'MANUAL_REVIEW_REQUIRED',
  ],
  RESOLVED_DELETED: [],
  MANUAL_REVIEW_REQUIRED: ['MANUAL_REVIEW_REQUIRED'],
};

export function isValidReconciliationTransition(
  from: DeletionReconciliationStatus,
  to: DeletionReconciliationStatus
): boolean {
  return VALID_RECONCILIATION_TRANSITIONS[from].includes(to);
}

// Non-authoritative process-local observability cache ONLY.
// NEVER read for control flow, state recovery, or correctness.
const nonAuthoritativeDeletionStatusCache = new Map<
  string,
  { status: DeletionReconciliationStatus; version: number; updatedAt: string }
>();

/** Clears the non-authoritative observability cache (never affects correctness). */
export function clearPendingDeletionReconciliationMemoryForTests(): void {
  nonAuthoritativeDeletionStatusCache.clear();
}

function updateNonAuthoritativeCache(rec: DeletionReconciliationRecord): void {
  nonAuthoritativeDeletionStatusCache.set(rec.profile_id, {
    status: rec.status,
    version: rec.version,
    updatedAt: rec.updated_at,
  });
}

function isMissingRpcError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || '').toLowerCase();
  return (
    code === 'PGRST202' ||
    code === '42883' ||
    msg.includes('could not find the function') ||
    (msg.includes('function') && msg.includes('does not exist'))
  );
}

function isAuthUserNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { message?: string; status?: number; code?: string };
  const lower = String(e.message || '').toLowerCase();
  const code = String(e.code || '').toLowerCase();
  return (
    e.status === 404 ||
    code === 'user_not_found' ||
    lower.includes('user not found') ||
    lower.includes('not_found')
  );
}

function isPermanentAuthApiError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { status?: number };
  return (
    typeof e.status === 'number' &&
    e.status >= 400 &&
    e.status < 500 &&
    e.status !== 404 &&
    e.status !== 408 &&
    e.status !== 429
  );
}

function isUniqueViolationError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; message?: string };
  return (
    String(e.code || '') === '23505' ||
    String(e.message || '')
      .toLowerCase()
      .includes('duplicate key')
  );
}

function sanitizeErrorCode(err: unknown): string {
  if (!err || typeof err !== 'object') return 'UNKNOWN';
  const e = err as { code?: string; status?: number; name?: string };
  if (typeof e.code === 'string' && e.code.trim()) return e.code.trim().slice(0, 64);
  if (typeof e.status === 'number') return `HTTP_${e.status}`;
  if (typeof e.name === 'string' && e.name.trim()) return e.name.trim().slice(0, 64);
  return 'UNKNOWN';
}

function safeLogAdminDeleteEvent(
  stage: string,
  meta: {
    profileId: string;
    authUserId?: string;
    status?: DeletionReconciliationStatus;
    code?: string;
    outcome?: string;
    version?: number;
  }
): void {
  // Never log Authorization headers, JWTs, service-role keys, or raw SDK error objects.
  console.error(
    `[AdminDelete] stage=${stage} profileId=${meta.profileId}` +
      (meta.authUserId ? ` authUserId=${meta.authUserId}` : '') +
      (meta.status ? ` status=${meta.status}` : '') +
      (meta.version !== undefined ? ` version=${meta.version}` : '') +
      (meta.outcome ? ` outcome=${meta.outcome}` : '') +
      (meta.code ? ` code=${meta.code}` : '')
  );
}

function isLeaseCurrentlyActive(record: DeletionReconciliationRecord, nowMs: number): boolean {
  if (!record.in_flight_token || !record.lease_expires_at) return false;
  const expiresMs = Date.parse(record.lease_expires_at);
  return Number.isFinite(expiresMs) && expiresMs > nowMs;
}

async function verifyAuthUserDeletionState(
  sb: SupabaseClient,
  authUserId: string
): Promise<AuthUserDeletionState> {
  try {
    const res = await sb.auth.admin.getUserById(authUserId);
    if (res.error) {
      if (isAuthUserNotFoundError(res.error)) {
        return 'DELETED';
      }
      return 'UNKNOWN';
    }
    if (!res.data?.user) {
      return 'DELETED';
    }
    if (res.data.user.id === authUserId) {
      return 'STILL_EXISTS';
    }
    return 'UNKNOWN';
  } catch {
    return 'UNKNOWN';
  }
}

async function attemptAuthUserDelete(
  sb: SupabaseClient,
  authUserId: string
): Promise<{
  outcome: AuthDeleteAttemptOutcome;
  errorCode?: string;
  errorMessage: string;
}> {
  try {
    const { error: deleteAuthErr } = await sb.auth.admin.deleteUser(authUserId);
    if (deleteAuthErr) {
      if (isAuthUserNotFoundError(deleteAuthErr)) {
        return { outcome: 'ALREADY_MISSING', errorMessage: '' };
      }
      return {
        outcome: isPermanentAuthApiError(deleteAuthErr) ? 'PERMANENT_API_ERROR' : 'API_ERROR',
        errorCode: sanitizeErrorCode(deleteAuthErr),
        errorMessage: String(deleteAuthErr.message || '').trim(),
      };
    }
    return { outcome: 'OK', errorMessage: '' };
  } catch (err) {
    return {
      outcome: 'NETWORK_THROWN',
      errorCode: sanitizeErrorCode(err),
      errorMessage: err instanceof Error ? err.message : '',
    };
  }
}

async function restoreDeletedProfileSnapshot(
  sb: SupabaseClient,
  target: EmployeeProfile
): Promise<boolean> {
  try {
    const restoreRes = await sb.from('employee_profiles').insert({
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
    return !restoreRes?.error;
  } catch {
    return false;
  }
}

async function fetchDurableReconciliationRecord(
  sb: SupabaseClient,
  profileId: string
): Promise<
  | {
      ok: true;
      record: DeletionReconciliationRecord | null;
    }
  | {
      ok: false;
      code: string;
    }
> {
  try {
    const { data, error } = await sb
      .from('employee_deletion_reconciliation')
      .select('*')
      .eq('profile_id', profileId)
      .maybeSingle();

    if (error) {
      return { ok: false, code: sanitizeErrorCode(error) };
    }
    if (!data) {
      return { ok: true, record: null };
    }
    const rec = data as DeletionReconciliationRecord;
    updateNonAuthoritativeCache(rec);
    return { ok: true, record: rec };
  } catch (err) {
    return { ok: false, code: sanitizeErrorCode(err) };
  }
}

async function insertDurableDeletionIntent(
  sb: SupabaseClient,
  params: {
    profileId: string;
    authUserId: string;
    targetRole: 'ADMIN' | 'EMPLOYEE';
    targetEmployeeId: string;
    targetFullName: string;
    initiatedByAuthUserId: string;
    leaseToken: string;
    nowIso: string;
    leaseExpiresIso: string;
  }
): Promise<
  | { ok: true; record: DeletionReconciliationRecord }
  | { ok: false; conflict: boolean; code: string }
> {
  const newRecord: DeletionReconciliationRecord = {
    profile_id: params.profileId,
    auth_user_id: params.authUserId,
    target_role: params.targetRole,
    target_employee_id: params.targetEmployeeId,
    target_full_name: params.targetFullName,
    initiated_by_auth_user_id: params.initiatedByAuthUserId,
    status: 'DELETE_REQUESTED',
    in_flight_token: params.leaseToken,
    lease_expires_at: params.leaseExpiresIso,
    last_delete_outcome: 'INTENT_CREATED',
    last_error_code: null,
    attempt_count: 1,
    version: 1,
    created_at: params.nowIso,
    updated_at: params.nowIso,
    resolved_at: null,
  };

  try {
    const { data, error } = await sb
      .from('employee_deletion_reconciliation')
      .insert(newRecord)
      .select('*')
      .maybeSingle();

    if (error) {
      if (isUniqueViolationError(error)) {
        return { ok: false, conflict: true, code: '23505' };
      }
      return { ok: false, conflict: false, code: sanitizeErrorCode(error) };
    }

    const persisted = (data as DeletionReconciliationRecord | null) ?? newRecord;
    updateNonAuthoritativeCache(persisted);
    return { ok: true, record: persisted };
  } catch (err) {
    return { ok: false, conflict: false, code: sanitizeErrorCode(err) };
  }
}

async function acquireReconciliationLease(
  sb: SupabaseClient,
  existing: DeletionReconciliationRecord,
  params: {
    leaseToken: string;
    nowIso: string;
    leaseExpiresIso: string;
    initiatedByAuthUserId: string;
    refreshedLiveTarget?: {
      targetRole: 'ADMIN' | 'EMPLOYEE';
      targetEmployeeId: string;
      targetFullName: string;
    };
  }
): Promise<
  | { ok: true; record: DeletionReconciliationRecord }
  | { ok: false; conflict: boolean; code: string }
> {
  const patch: Record<string, unknown> = {
    in_flight_token: params.leaseToken,
    lease_expires_at: params.leaseExpiresIso,
    initiated_by_auth_user_id: params.initiatedByAuthUserId,
    attempt_count: existing.attempt_count + 1,
    version: existing.version + 1,
    updated_at: params.nowIso,
  };

  if (params.refreshedLiveTarget && existing.status === 'DELETE_REQUESTED') {
    patch.target_role = params.refreshedLiveTarget.targetRole;
    patch.target_employee_id = params.refreshedLiveTarget.targetEmployeeId;
    patch.target_full_name = params.refreshedLiveTarget.targetFullName;
  }

  try {
    const { data, error } = await sb
      .from('employee_deletion_reconciliation')
      .update(patch)
      .eq('profile_id', existing.profile_id)
      .eq('version', existing.version)
      .eq('status', existing.status)
      .select('*')
      .maybeSingle();

    if (error) {
      const code = sanitizeErrorCode(error);
      if (code === '40001') {
        return { ok: false, conflict: true, code };
      }
      return { ok: false, conflict: false, code };
    }
    if (!data) {
      return { ok: false, conflict: true, code: 'VERSION_CONFLICT' };
    }
    const updated = data as DeletionReconciliationRecord;
    updateNonAuthoritativeCache(updated);
    return { ok: true, record: updated };
  } catch (err) {
    return { ok: false, conflict: false, code: sanitizeErrorCode(err) };
  }
}

type LeaseOperationResult =
  | { ok: true; record: DeletionReconciliationRecord }
  | { ok: false; lost: boolean; conflict: boolean; code: string };

async function transitionReconciliationState(
  sb: SupabaseClient,
  current: DeletionReconciliationRecord,
  nextStatus: DeletionReconciliationStatus,
  params: {
    leaseToken: string;
    keepLease: boolean;
    nowMs: number;
    leaseTtlMs: number;
    lastDeleteOutcome: string;
    lastErrorCode?: string | null;
  }
): Promise<LeaseOperationResult> {
  if (!isValidReconciliationTransition(current.status, nextStatus)) {
    return { ok: false, lost: false, conflict: false, code: 'INVALID_STATE_TRANSITION' };
  }

  if (
    current.in_flight_token !== params.leaseToken ||
    !isLeaseCurrentlyActive(current, params.nowMs)
  ) {
    return { ok: false, lost: true, conflict: true, code: 'LEASE_EXPIRED' };
  }

  const nowIso = new Date(params.nowMs).toISOString();
  const isTerminal =
    nextStatus === 'RESOLVED_DELETED' || nextStatus === 'MANUAL_REVIEW_REQUIRED';
  const keepLease = !isTerminal && params.keepLease;
  const leaseExpiresIso = keepLease
    ? new Date(params.nowMs + params.leaseTtlMs).toISOString()
    : null;

  const patch: Record<string, unknown> = {
    status: nextStatus,
    in_flight_token: keepLease ? params.leaseToken : null,
    lease_expires_at: leaseExpiresIso,
    last_delete_outcome: params.lastDeleteOutcome,
    last_error_code: params.lastErrorCode ?? null,
    version: current.version + 1,
    updated_at: nowIso,
    ...(nextStatus === 'RESOLVED_DELETED' ? { resolved_at: nowIso } : {}),
  };

  try {
    const { data, error } = await sb
      .from('employee_deletion_reconciliation')
      .update(patch)
      .eq('profile_id', current.profile_id)
      .eq('version', current.version)
      .eq('status', current.status)
      .eq('in_flight_token', params.leaseToken)
      .gt('lease_expires_at', nowIso)
      .select('*')
      .maybeSingle();

    if (error) {
      const code = sanitizeErrorCode(error);
      if (code === '40001') {
        return { ok: false, lost: true, conflict: true, code: 'LEASE_LOST' };
      }
      return { ok: false, lost: false, conflict: false, code };
    }
    if (!data) {
      return { ok: false, lost: true, conflict: true, code: 'LEASE_LOST' };
    }
    const updated = data as DeletionReconciliationRecord;
    updateNonAuthoritativeCache(updated);
    return { ok: true, record: updated };
  } catch (err) {
    return { ok: false, lost: false, conflict: false, code: sanitizeErrorCode(err) };
  }
}

/**
 * Serialized lease-ownership controller for a single deletion worker.
 * - Verifies and renews lease ownership atomically against durable DB state
 *   (profile_id, version, status, in_flight_token, lease_expires_at > nowIso)
 *   immediately before every consequential operation and transition.
 * - Supports periodic heartbeat renewal while awaiting long-running RPC / Auth API
 *   calls without racing against state transitions.
 * - Once lease ownership is lost or expired, permanently fences this worker from
 *   initiating further mutations or corrupting durable state.
 */
class ReconciliationLeaseController {
  private current: DeletionReconciliationRecord;
  private leaseLost = false;
  private leaseLostCode: string | null = null;
  private opChain: Promise<void> = Promise.resolve();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatPaused = false;

  constructor(
    private readonly sb: SupabaseClient,
    initialRecord: DeletionReconciliationRecord,
    private readonly leaseToken: string,
    private readonly leaseTtlMs: number,
    private readonly leaseRenewIntervalMs: number,
    private readonly nowFn: () => number
  ) {
    this.current = initialRecord;
  }

  get record(): DeletionReconciliationRecord {
    return this.current;
  }

  get isLost(): boolean {
    return this.leaseLost;
  }

  get lostCode(): string | null {
    return this.leaseLostCode;
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.opChain.then(fn, fn);
    this.opChain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  async verifyAndRenew(
    stageLabel: string,
    extraPatch?: { lastDeleteOutcome?: string; lastErrorCode?: string | null }
  ): Promise<LeaseOperationResult> {
    return this.enqueue(async () => {
      if (this.leaseLost) {
        return {
          ok: false,
          lost: true,
          conflict: true,
          code: this.leaseLostCode ?? 'LEASE_LOST',
        };
      }

      const nowMs = this.nowFn();
      if (
        this.current.in_flight_token !== this.leaseToken ||
        !isLeaseCurrentlyActive(this.current, nowMs)
      ) {
        this.leaseLost = true;
        this.leaseLostCode = 'LEASE_EXPIRED';
        this.stopHeartbeat();
        safeLogAdminDeleteEvent('lease_expired_local_fence', {
          profileId: this.current.profile_id,
          authUserId: this.current.auth_user_id,
          status: this.current.status,
          version: this.current.version,
          outcome: stageLabel,
          code: 'LEASE_EXPIRED',
        });
        return { ok: false, lost: true, conflict: true, code: 'LEASE_EXPIRED' };
      }

      const nowIso = new Date(nowMs).toISOString();
      const leaseExpiresIso = new Date(nowMs + this.leaseTtlMs).toISOString();
      const patch: Record<string, unknown> = {
        lease_expires_at: leaseExpiresIso,
        version: this.current.version + 1,
        updated_at: nowIso,
        ...(extraPatch?.lastDeleteOutcome !== undefined
          ? { last_delete_outcome: extraPatch.lastDeleteOutcome }
          : {}),
        ...(extraPatch?.lastErrorCode !== undefined
          ? { last_error_code: extraPatch.lastErrorCode }
          : {}),
      };

      try {
        const { data, error } = await this.sb
          .from('employee_deletion_reconciliation')
          .update(patch)
          .eq('profile_id', this.current.profile_id)
          .eq('version', this.current.version)
          .eq('status', this.current.status)
          .eq('in_flight_token', this.leaseToken)
          .gt('lease_expires_at', nowIso)
          .select('*')
          .maybeSingle();

        if (error) {
          const code = sanitizeErrorCode(error);
          if (code === '40001') {
            this.leaseLost = true;
            this.leaseLostCode = 'LEASE_LOST';
            this.stopHeartbeat();
            safeLogAdminDeleteEvent('lease_lost_conflict', {
              profileId: this.current.profile_id,
              authUserId: this.current.auth_user_id,
              status: this.current.status,
              version: this.current.version,
              outcome: stageLabel,
              code: 'LEASE_LOST',
            });
            return { ok: false, lost: true, conflict: true, code: 'LEASE_LOST' };
          }
          safeLogAdminDeleteEvent('lease_renewal_failed', {
            profileId: this.current.profile_id,
            authUserId: this.current.auth_user_id,
            status: this.current.status,
            version: this.current.version,
            outcome: stageLabel,
            code,
          });
          return { ok: false, lost: false, conflict: false, code };
        }

        if (!data) {
          this.leaseLost = true;
          this.leaseLostCode = 'LEASE_LOST';
          this.stopHeartbeat();
          safeLogAdminDeleteEvent('lease_lost_replaced_or_expired', {
            profileId: this.current.profile_id,
            authUserId: this.current.auth_user_id,
            status: this.current.status,
            version: this.current.version,
            outcome: stageLabel,
            code: 'LEASE_LOST',
          });
          return { ok: false, lost: true, conflict: true, code: 'LEASE_LOST' };
        }

        const updated = data as DeletionReconciliationRecord;
        this.current = updated;
        updateNonAuthoritativeCache(updated);
        return { ok: true, record: updated };
      } catch (err) {
        const code = sanitizeErrorCode(err);
        safeLogAdminDeleteEvent('lease_renewal_exception', {
          profileId: this.current.profile_id,
          authUserId: this.current.auth_user_id,
          status: this.current.status,
          version: this.current.version,
          outcome: stageLabel,
          code,
        });
        return { ok: false, lost: false, conflict: false, code };
      }
    });
  }

  async transition(
    nextStatus: DeletionReconciliationStatus,
    params: {
      keepLease: boolean;
      lastDeleteOutcome: string;
      lastErrorCode?: string | null;
    }
  ): Promise<LeaseOperationResult> {
    return this.enqueue(async () => {
      if (this.leaseLost) {
        return {
          ok: false,
          lost: true,
          conflict: true,
          code: this.leaseLostCode ?? 'LEASE_LOST',
        };
      }

      const res = await transitionReconciliationState(this.sb, this.current, nextStatus, {
        leaseToken: this.leaseToken,
        keepLease: params.keepLease,
        nowMs: this.nowFn(),
        leaseTtlMs: this.leaseTtlMs,
        lastDeleteOutcome: params.lastDeleteOutcome,
        lastErrorCode: params.lastErrorCode,
      });

      if (res.ok) {
        this.current = res.record;
        if (!res.record.in_flight_token) {
          this.stopHeartbeat();
        }
      } else if (res.lost) {
        this.leaseLost = true;
        this.leaseLostCode = res.code;
        this.stopHeartbeat();
      }
      return res;
    });
  }

  private startHeartbeat(): void {
    if (this.leaseRenewIntervalMs <= 0 || this.leaseLost || this.heartbeatTimer) {
      return;
    }
    this.heartbeatPaused = false;
    this.heartbeatTimer = setInterval(() => {
      if (this.heartbeatPaused || this.leaseLost) {
        return;
      }
      void this.verifyAndRenew('heartbeat');
    }, this.leaseRenewIntervalMs);
    if (typeof (this.heartbeatTimer as { unref?: () => void }).unref === 'function') {
      (this.heartbeatTimer as { unref: () => void }).unref();
    }
  }

  stopHeartbeat(): void {
    this.heartbeatPaused = true;
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  async runWithHeartbeat<T>(fn: () => Promise<T>): Promise<T> {
    this.startHeartbeat();
    try {
      return await fn();
    } finally {
      this.stopHeartbeat();
      // Drain any in-flight heartbeat renewal so `this.record.version` is exact before next step
      await this.opChain;
    }
  }
}

function buildLeaseFailureResult(
  op: Extract<LeaseOperationResult, { ok: false }>,
  operationContext: string
): AdminEmployeeMutationResult<never> {
  if (op.lost) {
    return {
      ok: false,
      status: 409,
      code: 'DELETE_LEASE_LOST',
      error: `Worker lease expired or was replaced by another request before ${operationContext}. Aborted safely without corrupting durable state; refresh and retry if needed.`,
    };
  }
  return {
    ok: false,
    status: 503,
    code: 'RECONCILIATION_LEASE_RENEWAL_FAILED',
    error: `Unable to verify and renew durable deletion lease before ${operationContext}. Aborted safely without initiating further changes; retry safely.`,
  };
}

function checkDeletionRbac(
  adminAuthUserId: string,
  adminRole: 'SUPER_ADMIN' | 'ADMIN',
  targetAuthUserId: string,
  rawTargetRole: string
): (AdminEmployeeMutationResult<never> & { ok: false }) | { ok: true; targetRole: 'ADMIN' | 'EMPLOYEE' } {
  if (targetAuthUserId === adminAuthUserId) {
    return {
      ok: false,
      status: 403,
      code: 'SELF_DELETE_FORBIDDEN',
      error: 'Administrators cannot delete their own account.',
    };
  }

  const targetRole = String(rawTargetRole || '').trim().toUpperCase();
  if (targetRole === 'SUPER_ADMIN') {
    return {
      ok: false,
      status: 403,
      code: 'SUPER_ADMIN_PROTECTED',
      error: 'Super Admin accounts cannot be deleted.',
    };
  }

  if (targetRole !== 'ADMIN' && targetRole !== 'EMPLOYEE') {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      error: 'Target employee account has an unrecognized role and cannot be deleted.',
    };
  }

  if (targetRole === 'ADMIN' && adminRole !== 'SUPER_ADMIN') {
    return {
      ok: false,
      status: 403,
      code: 'ADMIN_PROTECTED',
      error: 'Only an approved Super Admin can delete Administrator accounts.',
    };
  }

  if (!isValidUuid(String(targetAuthUserId || '').trim())) {
    return {
      ok: false,
      status: 500,
      code: 'INVALID_TARGET_AUTH_ID',
      error: 'Target employee profile is missing a valid linked Supabase Auth account ID.',
    };
  }

  return { ok: true, targetRole };
}

/**
 * Permanently deletes an employee's public.employee_profiles record AND their
 * Supabase Auth account via a crash-safe, lease-fenced durable intent workflow:
 *
 * 1. Mandatory Caller-Scoped Client & Pre-Flight Validation (zero mutations on failure):
 *    - Requires callerSb (authenticated with verified admin's Bearer JWT).
 *    - Enforces approved SUPER_ADMIN or ADMIN caller role and valid UUID.
 * 2. Durable Record Lookup First (zero reliance on process-local memory):
 *    - Reads public.employee_deletion_reconciliation FIRST, plus live employee_profiles.
 *    - If reconciliation table cannot be read or written before deletion begins,
 *      aborts with HTTP 503 and makes ZERO profile or Auth changes.
 *    - Enforces current RBAC rules against live role whenever liveTarget exists
 *      (including restored profiles) or durable target_role when profile is already deleted.
 *    - Returns idempotent 200 OK if already RESOLVED_DELETED; returns 409 if
 *      MANUAL_REVIEW_REQUIRED or another request holds an active in-flight lease.
 * 3. Write-Ahead Intent, Atomic Lease & Continuous Lease Fencing:
 *    - Persists DELETE_REQUESTED with a unique lease token and version BEFORE
 *      invoking admin_delete_employee_profile(uuid).
 *    - Verifies and renews lease ownership atomically in DB immediately BEFORE
 *      profile deletion RPC, Auth user deletion, profile restoration, and EVERY
 *      reconciliation state transition, plus periodic serialized heartbeat renewal
 *      for long-running calls.
 *    - Stale workers whose lease expired or was replaced are strictly fenced off
 *      (409 DELETE_LEASE_LOST) and never corrupt durable state.
 * 4. Checked Transitions & Restored-Profile Rollback Safety:
 *    - Every reconciliation transition result is checked and explicitly handled.
 *    - Before restoring a snapshotted profile on confirmed Auth STILL_EXISTS,
 *      verifies lease ownership and records PROFILE_RESTORE_IN_PROGRESS.
 *    - If profile restoration succeeds but transitioning back to DELETE_REQUESTED
 *      fails (or the server crashes before that write commits), retries recognize
 *      the restored profile + intact Auth account and repair durable state back to
 *      DELETE_REQUESTED (409 PROFILE_RESTORED_RECONCILED) without accidentally
 *      deleting the restored profile.
 */
export async function handleAdminDeleteEmployee(
  sb: SupabaseClient,
  adminAuthUserId: string,
  profileId: string,
  adminRole: 'SUPER_ADMIN' | 'ADMIN',
  callerSb: SupabaseClient,
  options?: HandleAdminDeleteEmployeeOptions
): Promise<
  AdminEmployeeMutationResult<{
    deletedProfileId: string;
    deletedAuthUserId: string;
    deletedEmployeeName: string;
    deletedEmployeeId: string;
    reconciledFromPending?: boolean;
    alreadyResolved?: boolean;
    resumedFromState?: DeletionReconciliationStatus;
  }>
> {
  if (!callerSb || typeof callerSb.rpc !== 'function') {
    return {
      ok: false,
      status: 503,
      code: 'SERVER_CALLER_CLIENT_NOT_CONFIGURED',
      error:
        'Caller-scoped Supabase client is not configured (missing SUPABASE_ANON_KEY, VITE_SUPABASE_ANON_KEY, or VITE_SUPABASE_PUBLISHABLE_KEY). No database or Auth changes were made.',
    };
  }

  if (adminRole !== 'SUPER_ADMIN' && adminRole !== 'ADMIN') {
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

  const nowFn = options?.now ?? Date.now;
  const leaseTtlMs = options?.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS;
  const leaseRenewIntervalMs =
    options?.leaseRenewIntervalMs !== undefined
      ? options.leaseRenewIntervalMs
      : Math.max(1_000, Math.floor(leaseTtlMs / 3));
  const maxAutoAttempts =
    options?.maxAutoReconciliationAttempts ?? DEFAULT_MAX_AUTO_RECONCILIATION_ATTEMPTS;
  const leaseToken = randomUUID();

  // Step 1: Always inspect durable reconciliation state FIRST (zero dependence on process memory)
  const existingRecLookup = await fetchDurableReconciliationRecord(sb, cleanProfileId);
  if (!existingRecLookup.ok) {
    safeLogAdminDeleteEvent('reconciliation_lookup_failed', {
      profileId: cleanProfileId,
      code: existingRecLookup.code,
    });
    return {
      ok: false,
      status: 503,
      code: 'RECONCILIATION_UNAVAILABLE',
      error:
        'Unable to read durable deletion reconciliation state. No profile or Auth changes were made.',
    };
  }

  // Step 2: Inspect live employee_profiles row
  const { data: targetRow, error: targetErr } = await sb
    .from('employee_profiles')
    .select('*')
    .eq('id', cleanProfileId)
    .maybeSingle();

  if (targetErr) {
    safeLogAdminDeleteEvent('target_lookup_failed', {
      profileId: cleanProfileId,
      code: sanitizeErrorCode(targetErr),
    });
    return {
      ok: false,
      status: 500,
      code: 'LOOKUP_FAILED',
      error: 'Unable to load the target employee profile.',
    };
  }

  const liveTarget = (targetRow as EmployeeProfile | null) ?? null;
  const existingRec = existingRecLookup.record;
  let initialLeaseRecord: DeletionReconciliationRecord;
  let resumedFromState: DeletionReconciliationStatus | undefined = undefined;
  let canRollbackFreshProfileSnapshot = false;

  if (existingRec) {
    // Verify acting administrator's current approved role against authoritative live role
    // whenever liveTarget exists (including DELETE_REQUESTED and restored profiles),
    // or against the durable target_role when resuming after profile deletion.
    const authCheckRole = liveTarget ? liveTarget.role : existingRec.target_role;
    const authCheckUserId = liveTarget ? liveTarget.auth_user_id : existingRec.auth_user_id;

    const rbacCheck = checkDeletionRbac(
      adminAuthUserId,
      adminRole,
      authCheckUserId,
      authCheckRole
    );
    if (!rbacCheck.ok) {
      return rbacCheck;
    }

    // Terminal state: RESOLVED_DELETED
    if (existingRec.status === 'RESOLVED_DELETED') {
      if (liveTarget) {
        safeLogAdminDeleteEvent('resolved_record_profile_anomaly', {
          profileId: cleanProfileId,
          authUserId: existingRec.auth_user_id,
          status: existingRec.status,
          code: 'PROFILE_STILL_PRESENT_AFTER_RESOLVED',
        });
        return {
          ok: false,
          status: 409,
          code: 'DELETE_MANUAL_REVIEW_REQUIRED',
          error:
            'Deletion record is marked RESOLVED_DELETED, but an employee profile row still exists for this ID. Manual operator review is required.',
        };
      }
      return {
        ok: true,
        status: 200,
        data: {
          deletedProfileId: existingRec.profile_id,
          deletedAuthUserId: existingRec.auth_user_id,
          deletedEmployeeName: existingRec.target_full_name,
          deletedEmployeeId: existingRec.target_employee_id,
          alreadyResolved: true,
        },
      };
    }

    // Terminal automated state: MANUAL_REVIEW_REQUIRED
    if (existingRec.status === 'MANUAL_REVIEW_REQUIRED') {
      return {
        ok: false,
        status: 409,
        code: 'DELETE_MANUAL_REVIEW_REQUIRED',
        error:
          'This deletion requires manual administrator review in Supabase Auth and Postgres. No automatic profile or Auth changes were made.',
      };
    }

    // Active concurrent-request guard
    const nowMs = nowFn();
    if (isLeaseCurrentlyActive(existingRec, nowMs)) {
      return {
        ok: false,
        status: 409,
        code: 'DELETE_IN_PROGRESS',
        error:
          'A deletion request for this employee account is already in progress. Please wait a moment and refresh.',
      };
    }

    // Acquire exclusive lease atomically via optimistic concurrency (version CAS)
    const nowIso = new Date(nowMs).toISOString();
    const leaseExpiresIso = new Date(nowMs + leaseTtlMs).toISOString();
    const leaseAcquire = await acquireReconciliationLease(sb, existingRec, {
      leaseToken,
      nowIso,
      leaseExpiresIso,
      initiatedByAuthUserId: adminAuthUserId,
      ...(existingRec.status === 'DELETE_REQUESTED' && liveTarget
        ? {
            refreshedLiveTarget: {
              targetRole: rbacCheck.targetRole,
              targetEmployeeId: liveTarget.employee_id,
              targetFullName: liveTarget.full_name,
            },
          }
        : {}),
    });

    if (!leaseAcquire.ok) {
      if (leaseAcquire.conflict) {
        return {
          ok: false,
          status: 409,
          code: 'DELETE_IN_PROGRESS',
          error:
            'A concurrent deletion request acquired the workflow lock for this employee account. Please refresh and retry if needed.',
        };
      }
      safeLogAdminDeleteEvent('lease_acquire_failed', {
        profileId: cleanProfileId,
        authUserId: existingRec.auth_user_id,
        status: existingRec.status,
        code: leaseAcquire.code,
      });
      return {
        ok: false,
        status: 503,
        code: 'RECONCILIATION_WRITE_FAILED',
        error:
          'Unable to persist durable deletion lease before resuming. No profile or Auth changes were made.',
      };
    }

    initialLeaseRecord = leaseAcquire.record;
    resumedFromState = existingRec.status;

    if (initialLeaseRecord.status === 'DELETE_REQUESTED' && liveTarget) {
      canRollbackFreshProfileSnapshot = true;
    }
  } else {
    // Fresh deletion request — no prior durable reconciliation record
    if (!liveTarget) {
      return {
        ok: false,
        status: 404,
        code: 'NOT_FOUND',
        error: 'Employee profile not found.',
      };
    }

    const rbacCheck = checkDeletionRbac(
      adminAuthUserId,
      adminRole,
      liveTarget.auth_user_id,
      liveTarget.role
    );
    if (!rbacCheck.ok) {
      return rbacCheck;
    }

    // Write-ahead durable intent BEFORE invoking profile deletion RPC
    const nowMs = nowFn();
    const nowIso = new Date(nowMs).toISOString();
    const leaseExpiresIso = new Date(nowMs + leaseTtlMs).toISOString();

    const intentRes = await insertDurableDeletionIntent(sb, {
      profileId: cleanProfileId,
      authUserId: liveTarget.auth_user_id,
      targetRole: rbacCheck.targetRole,
      targetEmployeeId: liveTarget.employee_id,
      targetFullName: liveTarget.full_name,
      initiatedByAuthUserId: adminAuthUserId,
      leaseToken,
      nowIso,
      leaseExpiresIso,
    });

    if (!intentRes.ok) {
      if (intentRes.conflict) {
        return {
          ok: false,
          status: 409,
          code: 'DELETE_IN_PROGRESS',
          error:
            'A concurrent deletion request for this employee account is already in progress. Please wait a moment and refresh.',
        };
      }
      safeLogAdminDeleteEvent('intent_write_failed', {
        profileId: cleanProfileId,
        authUserId: liveTarget.auth_user_id,
        code: intentRes.code,
      });
      return {
        ok: false,
        status: 503,
        code: 'RECONCILIATION_WRITE_FAILED',
        error:
          'Unable to persist durable deletion intent before deletion. No profile or Auth changes were made.',
      };
    }

    initialLeaseRecord = intentRes.record;
    canRollbackFreshProfileSnapshot = true;
    await options?.onStageCommitted?.('DELETE_REQUESTED');
  }

  const lease = new ReconciliationLeaseController(
    sb,
    initialLeaseRecord,
    leaseToken,
    leaseTtlMs,
    leaseRenewIntervalMs,
    nowFn
  );

  try {
    // ============================================================================
    // RESTORED-PROFILE & ANOMALY RECONCILIATION GUARD
    // Handles retries where liveTarget EXISTS even though durable state is already
    // PROFILE_DELETED or AUTH_DELETE_PENDING (e.g., profile restoration succeeded
    // in a prior attempt, but transitioning back to DELETE_REQUESTED failed or the
    // server crashed right after restoring the profile).
    // NEVER accidentally deletes a restored profile.
    // ============================================================================
    if (
      liveTarget &&
      (lease.record.status === 'PROFILE_DELETED' || lease.record.status === 'AUTH_DELETE_PENDING')
    ) {
      if (liveTarget.auth_user_id !== lease.record.auth_user_id) {
        const anomalyRes = await lease.transition('MANUAL_REVIEW_REQUIRED', {
          keepLease: false,
          lastDeleteOutcome: 'PROFILE_REAPPEARED_ANOMALY',
          lastErrorCode: 'AUTH_USER_ID_MISMATCH',
        });
        if (!anomalyRes.ok) {
          return buildLeaseFailureResult(anomalyRes, 'recording auth_user_id anomaly');
        }
        safeLogAdminDeleteEvent('profile_reappeared_anomaly', {
          profileId: lease.record.profile_id,
          authUserId: lease.record.auth_user_id,
          status: 'MANUAL_REVIEW_REQUIRED',
          code: 'AUTH_USER_ID_MISMATCH',
        });
        return {
          ok: false,
          status: 409,
          code: 'DELETE_MANUAL_REVIEW_REQUIRED',
          error:
            'Durable deletion state indicates the profile was already deleted, and the existing profile row has a mismatched auth_user_id. Marked MANUAL_REVIEW_REQUIRED; no automatic mutations were performed.',
        };
      }

      if (
        lease.record.status === 'AUTH_DELETE_PENDING' &&
        lease.record.last_delete_outcome === 'PROFILE_RESTORE_IN_PROGRESS'
      ) {
        // Prior attempt restored the employee profile after confirming Auth STILL_EXISTS,
        // but failed/crashed before transitioning back to DELETE_REQUESTED.
        const authState = await lease.runWithHeartbeat(() =>
          verifyAuthUserDeletionState(sb, lease.record.auth_user_id)
        );
        if (lease.isLost) {
          return buildLeaseFailureResult(
            { ok: false, lost: true, conflict: true, code: lease.lostCode ?? 'LEASE_LOST' },
            'reconciling restored profile state'
          );
        }

        if (authState === 'STILL_EXISTS') {
          const repairRes = await lease.transition('DELETE_REQUESTED', {
            keepLease: false,
            lastDeleteOutcome: 'RESTORED_PROFILE_RECONCILED',
            lastErrorCode: 'PRIOR_ROLLBACK_STATE_RECOVERED',
          });
          if (!repairRes.ok) {
            safeLogAdminDeleteEvent('restored_profile_reconcile_write_failed', {
              profileId: lease.record.profile_id,
              authUserId: lease.record.auth_user_id,
              status: lease.record.status,
              code: repairRes.code,
            });
            return repairRes.lost
              ? buildLeaseFailureResult(repairRes, 'reconciling restored profile state')
              : {
                  ok: false,
                  status: 503,
                  code: 'RECONCILIATION_WRITE_FAILED',
                  error:
                    'Detected a restored employee profile with an intact Auth account, but updating durable state back to DELETE_REQUESTED failed. No profile or Auth deletion was performed; retry safely.',
                };
          }

          safeLogAdminDeleteEvent('restored_profile_reconciled', {
            profileId: lease.record.profile_id,
            authUserId: lease.record.auth_user_id,
            status: 'DELETE_REQUESTED',
            version: lease.record.version,
            outcome: 'RESTORED_PROFILE_RECONCILED',
          });
          return {
            ok: false,
            status: 409,
            code: 'PROFILE_RESTORED_RECONCILED',
            error:
              'A prior deletion rollback restored this employee profile while the Auth account remained intact. Durable state has been safely reconciled back to DELETE_REQUESTED without deleting the restored profile. Review the account and submit a new delete request if you still intend to delete it.',
          };
        }

        // Restored profile exists, but Auth user is DELETED or UNKNOWN -> escalate safely
        const escalateRes = await lease.transition('MANUAL_REVIEW_REQUIRED', {
          keepLease: false,
          lastDeleteOutcome: 'PROFILE_RESTORED_AUTH_INCONSISTENT',
          lastErrorCode: authState === 'DELETED' ? 'AUTH_DELETED_WITH_PROFILE' : 'AUTH_STATE_UNKNOWN',
        });
        if (!escalateRes.ok) {
          return escalateRes.lost
            ? buildLeaseFailureResult(escalateRes, 'escalating restored-profile inconsistency')
            : {
                ok: false,
                status: 503,
                code: 'RECONCILIATION_WRITE_FAILED',
                error:
                  'Detected restored profile with inconsistent Auth state, and updating durable state to MANUAL_REVIEW_REQUIRED failed. No automatic deletion was performed.',
              };
        }
        safeLogAdminDeleteEvent('restored_profile_auth_inconsistent', {
          profileId: lease.record.profile_id,
          authUserId: lease.record.auth_user_id,
          status: 'MANUAL_REVIEW_REQUIRED',
          code: authState === 'DELETED' ? 'AUTH_DELETED_WITH_PROFILE' : 'AUTH_STATE_UNKNOWN',
        });
        return {
          ok: false,
          status: 409,
          code: 'DELETE_MANUAL_REVIEW_REQUIRED',
          error:
            'A restored employee profile exists, but the linked Supabase Auth account is deleted or unverifiable. Marked MANUAL_REVIEW_REQUIRED; no automatic mutations were performed.',
        };
      }

      // Unexpected profile row present without an active rollback marker
      const unexpectedRes = await lease.transition('MANUAL_REVIEW_REQUIRED', {
        keepLease: false,
        lastDeleteOutcome: 'PROFILE_REAPPEARED_ANOMALY',
        lastErrorCode: 'UNEXPECTED_PROFILE_EXISTS',
      });
      if (!unexpectedRes.ok) {
        return unexpectedRes.lost
          ? buildLeaseFailureResult(unexpectedRes, 'escalating unexpected profile presence')
          : {
              ok: false,
              status: 503,
              code: 'RECONCILIATION_WRITE_FAILED',
              error:
                'Durable deletion state indicates the profile was already deleted, but a profile row currently exists and recording MANUAL_REVIEW_REQUIRED failed. No automatic deletion was performed.',
            };
      }
      safeLogAdminDeleteEvent('profile_reappeared_anomaly', {
        profileId: lease.record.profile_id,
        authUserId: lease.record.auth_user_id,
        status: 'MANUAL_REVIEW_REQUIRED',
        code: 'UNEXPECTED_PROFILE_EXISTS',
      });
      return {
        ok: false,
        status: 409,
        code: 'DELETE_MANUAL_REVIEW_REQUIRED',
        error:
          'Durable deletion state indicates the profile was already deleted, but a profile row currently exists. Marked MANUAL_REVIEW_REQUIRED; no automatic mutations were performed.',
      };
    }

    // ============================================================================
    // STAGE A: DELETE_REQUESTED -> PROFILE_DELETED
    // ============================================================================
    if (lease.record.status === 'DELETE_REQUESTED') {
      if (!liveTarget) {
        // Crash recovery: server terminated after the profile RPC committed in a prior run
        // but before PROFILE_DELETED was written. Advance durably to PROFILE_DELETED now.
        const advanceRes = await lease.transition('PROFILE_DELETED', {
          keepLease: true,
          lastDeleteOutcome: 'PROFILE_CONFIRMED_ABSENT_ON_RESUME',
          lastErrorCode: null,
        });
        if (!advanceRes.ok) {
          return advanceRes.lost
            ? buildLeaseFailureResult(advanceRes, 'advancing resumed deletion state to PROFILE_DELETED')
            : {
                ok: false,
                status: 503,
                code: 'RECONCILIATION_WRITE_FAILED',
                error:
                  'Unable to advance durable deletion state after confirming profile absence. Please retry.',
              };
        }
        await options?.onStageCommitted?.('PROFILE_DELETED');
      } else {
        await options?.onStageCommitted?.('BEFORE_PROFILE_RPC');

        // Mandatory lease ownership verification & renewal immediately BEFORE profile RPC
        const preRpcLease = await lease.verifyAndRenew('before_profile_rpc');
        if (!preRpcLease.ok) {
          return buildLeaseFailureResult(preRpcLease, 'executing profile deletion RPC');
        }

        // Phase 1: Authorized profile deletion EXCLUSIVELY via caller-scoped RPC
        // under the verified administrator's Bearer JWT (auth.uid()).
        // Zero service-role direct DELETE fallback exists.
        let rpcRes: { data: unknown; error: { code?: string; message?: string } | null };
        try {
          rpcRes = await lease.runWithHeartbeat(() =>
            Promise.resolve(
              callerSb.rpc('admin_delete_employee_profile', {
                p_profile_id: cleanProfileId,
              })
            )
          );
        } catch (err) {
          const errCode = sanitizeErrorCode(err);
          const releaseRes = await lease.transition('DELETE_REQUESTED', {
            keepLease: false,
            lastDeleteOutcome: 'RPC_NETWORK_ERROR',
            lastErrorCode: errCode,
          });
          safeLogAdminDeleteEvent('rpc_network_error', {
            profileId: cleanProfileId,
            authUserId: lease.record.auth_user_id,
            status: lease.record.status,
            code: releaseRes.ok ? errCode : `${errCode}/${releaseRes.code}`,
          });
          if (!releaseRes.ok && releaseRes.lost) {
            return buildLeaseFailureResult(releaseRes, 'releasing lease after RPC network error');
          }
          return {
            ok: false,
            status: 503,
            code: 'PROFILE_DELETE_RPC_UNAVAILABLE',
            error:
              'Unable to reach the authorized profile deletion RPC. Durable deletion intent was preserved; retry safely.',
          };
        }

        if (rpcRes.error) {
          const rpcErrCode = sanitizeErrorCode(rpcRes.error);
          const releaseRes = await lease.transition('DELETE_REQUESTED', {
            keepLease: false,
            lastDeleteOutcome: isMissingRpcError(rpcRes.error) ? 'RPC_MISSING' : 'RPC_REJECTED',
            lastErrorCode: rpcErrCode,
          });
          if (!releaseRes.ok) {
            safeLogAdminDeleteEvent('rpc_error_lease_release_failed', {
              profileId: cleanProfileId,
              authUserId: lease.record.auth_user_id,
              status: lease.record.status,
              code: releaseRes.code,
            });
          }

          if (isMissingRpcError(rpcRes.error)) {
            safeLogAdminDeleteEvent('rpc_missing', {
              profileId: cleanProfileId,
              status: 'DELETE_REQUESTED',
              code: rpcErrCode,
            });
            return {
              ok: false,
              status: 503,
              code: 'DELETE_RPC_NOT_AVAILABLE',
              error:
                'Database RPC admin_delete_employee_profile(uuid) is not deployed. Apply Migration 007 before deleting accounts. No database or Auth changes were made.',
            };
          }

          const rpcCode = String(rpcRes.error.code || '').toUpperCase();
          const rpcMsg = String(rpcRes.error.message || '');
          const lowerMsg = rpcMsg.toLowerCase();

          if (lowerMsg.includes('not found')) {
            return {
              ok: false,
              status: 404,
              code: 'NOT_FOUND',
              error: 'Employee profile not found (it may have been deleted concurrently).',
            };
          }

          if (rpcCode === '55P03' || rpcCode === '40001' || rpcCode === '40P01') {
            return {
              ok: false,
              status: 409,
              code: 'DELETE_CONFLICT',
              error:
                'This employee account is currently being modified by another request. Please refresh and try again.',
            };
          }

          const isForbidden =
            rpcCode === '42501' ||
            lowerMsg.includes('forbidden') ||
            lowerMsg.includes('cannot be deleted') ||
            lowerMsg.includes('cannot delete') ||
            lowerMsg.includes('only an approved super admin');

          if (isForbidden) {
            return {
              ok: false,
              status: 403,
              code: 'FORBIDDEN',
              error: rpcMsg || 'Forbidden: You are not authorized to delete this employee profile.',
            };
          }

          safeLogAdminDeleteEvent('rpc_failed', {
            profileId: cleanProfileId,
            authUserId: lease.record.auth_user_id,
            status: 'DELETE_REQUESTED',
            code: rpcErrCode,
          });
          return {
            ok: false,
            status: 500,
            code: 'PROFILE_DELETE_FAILED',
            error: rpcMsg || 'Unable to delete employee profile record.',
          };
        }

        if (rpcRes.data !== true) {
          const releaseRes = await lease.transition('DELETE_REQUESTED', {
            keepLease: false,
            lastDeleteOutcome: 'RPC_NON_TRUE_RETURN',
            lastErrorCode: 'NON_TRUE_RESULT',
          });
          if (!releaseRes.ok) {
            safeLogAdminDeleteEvent('rpc_non_true_lease_release_failed', {
              profileId: cleanProfileId,
              authUserId: lease.record.auth_user_id,
              status: lease.record.status,
              code: releaseRes.code,
            });
          }
          safeLogAdminDeleteEvent('rpc_unexpected_return', {
            profileId: cleanProfileId,
            authUserId: lease.record.auth_user_id,
            status: 'DELETE_REQUESTED',
            code: 'NON_TRUE_RESULT',
          });
          return {
            ok: false,
            status: 500,
            code: 'PROFILE_DELETE_FAILED',
            error:
              'Authorized employee profile deletion did not return true. No Auth user was modified.',
          };
        }

        await options?.onStageCommitted?.('AFTER_PROFILE_RPC');

        const toProfileDeleted = await lease.transition('PROFILE_DELETED', {
          keepLease: true,
          lastDeleteOutcome: 'PROFILE_RPC_DELETED',
          lastErrorCode: null,
        });

        if (!toProfileDeleted.ok) {
          safeLogAdminDeleteEvent('profile_deleted_state_write_failed', {
            profileId: cleanProfileId,
            authUserId: lease.record.auth_user_id,
            status: lease.record.status,
            code: toProfileDeleted.code,
          });
          return toProfileDeleted.lost
            ? buildLeaseFailureResult(toProfileDeleted, 'recording PROFILE_DELETED state')
            : {
                ok: false,
                status: 503,
                code: 'RECONCILIATION_WRITE_FAILED',
                error:
                  'Employee profile was deleted, but updating durable state failed. Because deletion intent was persisted before profile deletion, retry safely to complete Auth cleanup.',
              };
        }

        await options?.onStageCommitted?.('PROFILE_DELETED');
      }
    }

    // ============================================================================
    // STAGE B: PROFILE_DELETED -> AUTH_DELETE_PENDING
    // ============================================================================
    if (lease.record.status === 'PROFILE_DELETED') {
      const toAuthPending = await lease.transition('AUTH_DELETE_PENDING', {
        keepLease: true,
        lastDeleteOutcome: 'AUTH_DELETE_STARTED',
        lastErrorCode: null,
      });
      if (!toAuthPending.ok) {
        safeLogAdminDeleteEvent('auth_pending_state_write_failed', {
          profileId: lease.record.profile_id,
          authUserId: lease.record.auth_user_id,
          status: lease.record.status,
          code: toAuthPending.code,
        });
        return toAuthPending.lost
          ? buildLeaseFailureResult(toAuthPending, 'recording AUTH_DELETE_PENDING state')
          : {
              ok: false,
              status: 503,
              code: 'RECONCILIATION_WRITE_FAILED',
              error:
                'Unable to persist AUTH_DELETE_PENDING state. Retry safely to complete Auth cleanup without recreating the profile.',
            };
      }
      await options?.onStageCommitted?.('AUTH_DELETE_PENDING');
    }

    // ============================================================================
    // STAGE C: AUTH_DELETE_PENDING -> RESOLVED_DELETED | DELETE_REQUESTED (rollback)
    //                               | AUTH_DELETE_PENDING | MANUAL_REVIEW_REQUIRED
    // ============================================================================
    let deleteAttempt: {
      outcome: AuthDeleteAttemptOutcome;
      errorCode?: string;
      errorMessage: string;
    };
    let finalAuthState: AuthUserDeletionState;

    if (resumedFromState === 'AUTH_DELETE_PENDING') {
      // On resume from AUTH_DELETE_PENDING, check current Auth state FIRST so we avoid
      // unnecessary deleteUser calls if the prior attempt already succeeded before a crash.
      const preCheckState = await lease.runWithHeartbeat(() =>
        verifyAuthUserDeletionState(sb, lease.record.auth_user_id)
      );
      if (lease.isLost) {
        return buildLeaseFailureResult(
          { ok: false, lost: true, conflict: true, code: lease.lostCode ?? 'LEASE_LOST' },
          'continuing resumed Auth deletion'
        );
      }

      if (preCheckState === 'DELETED') {
        deleteAttempt = { outcome: 'ALREADY_MISSING', errorMessage: '' };
        finalAuthState = 'DELETED';
      } else if (preCheckState === 'STILL_EXISTS') {
        await options?.onStageCommitted?.('BEFORE_AUTH_DELETE');

        // Mandatory lease ownership verification & renewal immediately BEFORE Auth deletion
        const preAuthLease = await lease.verifyAndRenew('before_auth_delete_resumed');
        if (!preAuthLease.ok) {
          return buildLeaseFailureResult(preAuthLease, 'deleting Supabase Auth account');
        }

        deleteAttempt = await lease.runWithHeartbeat(() =>
          attemptAuthUserDelete(sb, lease.record.auth_user_id)
        );
        await options?.onStageCommitted?.('AFTER_AUTH_DELETE');
        if (lease.isLost) {
          return buildLeaseFailureResult(
            { ok: false, lost: true, conflict: true, code: lease.lostCode ?? 'LEASE_LOST' },
            'verifying Auth deletion outcome'
          );
        }

        finalAuthState = await lease.runWithHeartbeat(() =>
          verifyAuthUserDeletionState(sb, lease.record.auth_user_id)
        );
      } else {
        deleteAttempt = {
          outcome: 'NETWORK_THROWN',
          errorCode: 'VERIFICATION_FAILED',
          errorMessage: '',
        };
        finalAuthState = 'UNKNOWN';
      }
    } else {
      await options?.onStageCommitted?.('BEFORE_AUTH_DELETE');

      // Mandatory lease ownership verification & renewal immediately BEFORE Auth deletion
      const preAuthLease = await lease.verifyAndRenew('before_auth_delete');
      if (!preAuthLease.ok) {
        return buildLeaseFailureResult(preAuthLease, 'deleting Supabase Auth account');
      }

      deleteAttempt = await lease.runWithHeartbeat(() =>
        attemptAuthUserDelete(sb, lease.record.auth_user_id)
      );
      await options?.onStageCommitted?.('AFTER_AUTH_DELETE');
      if (lease.isLost) {
        return buildLeaseFailureResult(
          { ok: false, lost: true, conflict: true, code: lease.lostCode ?? 'LEASE_LOST' },
          'verifying Auth deletion outcome'
        );
      }

      finalAuthState = await lease.runWithHeartbeat(() =>
        verifyAuthUserDeletionState(sb, lease.record.auth_user_id)
      );
    }

    if (lease.isLost) {
      return buildLeaseFailureResult(
        { ok: false, lost: true, conflict: true, code: lease.lostCode ?? 'LEASE_LOST' },
        'finalizing deletion reconciliation state'
      );
    }

    // Branch 1: Auth user independently confirmed DELETED -> RESOLVED_DELETED
    if (finalAuthState === 'DELETED') {
      if (
        deleteAttempt.outcome === 'API_ERROR' ||
        deleteAttempt.outcome === 'PERMANENT_API_ERROR' ||
        deleteAttempt.outcome === 'NETWORK_THROWN'
      ) {
        safeLogAdminDeleteEvent('auth_delete_verified_after_uncertain_response', {
          profileId: lease.record.profile_id,
          authUserId: lease.record.auth_user_id,
          status: lease.record.status,
          outcome: deleteAttempt.outcome,
          code: deleteAttempt.errorCode,
        });
      }

      const resolvedRes = await lease.transition('RESOLVED_DELETED', {
        keepLease: false,
        lastDeleteOutcome:
          deleteAttempt.outcome === 'ALREADY_MISSING' ? 'AUTH_ALREADY_DELETED' : 'AUTH_DELETED',
        lastErrorCode: null,
      });
      if (!resolvedRes.ok) {
        safeLogAdminDeleteEvent('resolved_state_write_failed', {
          profileId: lease.record.profile_id,
          authUserId: lease.record.auth_user_id,
          status: lease.record.status,
          code: resolvedRes.code,
        });
        return resolvedRes.lost
          ? buildLeaseFailureResult(resolvedRes, 'recording RESOLVED_DELETED state')
          : {
              ok: false,
              status: 503,
              code: 'RECONCILIATION_WRITE_FAILED',
              error:
                'Both profile and Auth user were confirmed deleted, but recording RESOLVED_DELETED failed. Retry safely to finalize reconciliation.',
            };
      }

      await options?.onStageCommitted?.('RESOLVED_DELETED');

      return {
        ok: true,
        status: 200,
        data: {
          deletedProfileId: lease.record.profile_id,
          deletedAuthUserId: lease.record.auth_user_id,
          deletedEmployeeName: lease.record.target_full_name,
          deletedEmployeeId: lease.record.target_employee_id,
          ...(resumedFromState ? { reconciledFromPending: true, resumedFromState } : {}),
        },
      };
    }

    // Branch 2: Auth user independently confirmed STILL_EXISTS
    if (finalAuthState === 'STILL_EXISTS') {
      // Only attempt profile rollback on a fresh run where we still hold the exact live snapshot
      // and Auth was never previously in an uncertain/deleted state.
      if (canRollbackFreshProfileSnapshot && liveTarget) {
        await options?.onStageCommitted?.('BEFORE_PROFILE_RESTORE');

        // Mandatory lease ownership verification & renewal AND durable restore-intent marker
        // immediately BEFORE restoring the deleted profile snapshot.
        // Prevents a stale worker from ever resurrecting a profile after losing its lease,
        // and marks PROFILE_RESTORE_IN_PROGRESS so retries recognize a restored profile
        // if the subsequent transition back to DELETE_REQUESTED fails or the server crashes.
        const preRestoreLease = await lease.verifyAndRenew('before_profile_restore', {
          lastDeleteOutcome: 'PROFILE_RESTORE_IN_PROGRESS',
          lastErrorCode: deleteAttempt.errorCode ?? 'STILL_EXISTS_AFTER_DELETE',
        });
        if (!preRestoreLease.ok) {
          return buildLeaseFailureResult(preRestoreLease, 'restoring employee profile snapshot');
        }

        const rollbackOk = await lease.runWithHeartbeat(() =>
          restoreDeletedProfileSnapshot(sb, liveTarget)
        );
        if (rollbackOk) {
          await options?.onStageCommitted?.('AFTER_PROFILE_RESTORE');

          const rollbackTransition = await lease.transition('DELETE_REQUESTED', {
            keepLease: false,
            lastDeleteOutcome: 'AUTH_DELETE_ROLLED_BACK',
            lastErrorCode: deleteAttempt.errorCode ?? 'STILL_EXISTS_AFTER_DELETE',
          });

          if (!rollbackTransition.ok) {
            safeLogAdminDeleteEvent('rollback_transition_failed', {
              profileId: lease.record.profile_id,
              authUserId: lease.record.auth_user_id,
              status: lease.record.status,
              version: lease.record.version,
              outcome: 'PROFILE_RESTORED_TRANSITION_FAILED',
              code: rollbackTransition.code,
            });
            if (rollbackTransition.lost) {
              return {
                ok: false,
                status: 409,
                code: 'DELETE_LEASE_LOST',
                error:
                  'Supabase Auth deletion did not complete and the employee profile was restored, but this worker lost its lease before updating durable state back to DELETE_REQUESTED. Retry safely to reconcile the restored profile without deleting it.',
              };
            }
            return {
              ok: false,
              status: 503,
              code: 'AUTH_DELETE_ROLLBACK_STATE_FAILED',
              error:
                'Supabase Auth deletion did not complete. The employee profile was restored, but updating durable reconciliation state back to DELETE_REQUESTED failed. Retry safely to reconcile the restored profile before attempting another deletion.',
            };
          }

          safeLogAdminDeleteEvent('auth_delete_failed_profile_restored', {
            profileId: lease.record.profile_id,
            authUserId: lease.record.auth_user_id,
            status: 'DELETE_REQUESTED',
            version: lease.record.version,
            outcome: deleteAttempt.outcome,
            code: deleteAttempt.errorCode ?? 'STILL_EXISTS_AFTER_DELETE',
          });
          return {
            ok: false,
            status: 500,
            code: 'AUTH_DELETE_FAILED',
            error: deleteAttempt.errorMessage
              ? `${deleteAttempt.errorMessage} The employee profile was safely restored because the Auth account was confirmed still present.`
              : 'Supabase Auth account deletion did not complete. The employee profile was safely restored because the Auth account was confirmed still present.',
          };
        }

        // Profile is gone while Auth still exists AND rollback restore failed.
        const escalateManual =
          deleteAttempt.outcome === 'PERMANENT_API_ERROR' ||
          lease.record.attempt_count >= maxAutoAttempts;
        const nextStatus: DeletionReconciliationStatus = escalateManual
          ? 'MANUAL_REVIEW_REQUIRED'
          : 'AUTH_DELETE_PENDING';

        const rollbackFailTransition = await lease.transition(nextStatus, {
          keepLease: false,
          lastDeleteOutcome: 'ROLLBACK_FAILED',
          lastErrorCode: deleteAttempt.errorCode ?? 'ROLLBACK_INSERT_FAILED',
        });
        safeLogAdminDeleteEvent('auth_delete_failed_and_rollback_failed', {
          profileId: lease.record.profile_id,
          authUserId: lease.record.auth_user_id,
          status: rollbackFailTransition.ok ? nextStatus : lease.record.status,
          outcome: deleteAttempt.outcome,
          code: rollbackFailTransition.ok
            ? (deleteAttempt.errorCode ?? 'ROLLBACK_INSERT_FAILED')
            : rollbackFailTransition.code,
        });
        if (!rollbackFailTransition.ok) {
          return rollbackFailTransition.lost
            ? buildLeaseFailureResult(rollbackFailTransition, 'recording failed rollback state')
            : {
                ok: false,
                status: 503,
                code: 'RECONCILIATION_WRITE_FAILED',
                error:
                  'Auth deletion and profile restoration both failed, and updating durable reconciliation state also failed. Retry safely to finish Auth cleanup without recreating the profile.',
              };
        }
        return {
          ok: false,
          status: escalateManual ? 409 : 500,
          code: escalateManual ? 'DELETE_MANUAL_REVIEW_REQUIRED' : 'AUTH_DELETE_ROLLBACK_FAILED',
          error: escalateManual
            ? 'Auth deletion failed permanently and automatic profile restoration failed. Marked MANUAL_REVIEW_REQUIRED for operator intervention.'
            : 'Failed to delete the Supabase Auth account and could not automatically restore the employee profile. Durable AUTH_DELETE_PENDING state was preserved; retry safely to finish Auth deletion.',
        };
      }

      // Resumed attempt where profile is already deleted and Auth still exists:
      // NEVER recreate the profile. Keep AUTH_DELETE_PENDING or escalate to MANUAL_REVIEW_REQUIRED.
      const escalateManual =
        deleteAttempt.outcome === 'PERMANENT_API_ERROR' ||
        lease.record.attempt_count >= maxAutoAttempts;
      const nextStatus: DeletionReconciliationStatus = escalateManual
        ? 'MANUAL_REVIEW_REQUIRED'
        : 'AUTH_DELETE_PENDING';

      const retryTransition = await lease.transition(nextStatus, {
        keepLease: false,
        lastDeleteOutcome: deleteAttempt.outcome,
        lastErrorCode: deleteAttempt.errorCode ?? 'STILL_EXISTS_AFTER_RETRY',
      });
      safeLogAdminDeleteEvent('reconciliation_retry_still_exists', {
        profileId: lease.record.profile_id,
        authUserId: lease.record.auth_user_id,
        status: retryTransition.ok ? nextStatus : lease.record.status,
        outcome: deleteAttempt.outcome,
        code: retryTransition.ok
          ? (deleteAttempt.errorCode ?? 'STILL_EXISTS_AFTER_RETRY')
          : retryTransition.code,
      });
      if (!retryTransition.ok) {
        return retryTransition.lost
          ? buildLeaseFailureResult(retryTransition, 'updating pending Auth deletion state')
          : {
              ok: false,
              status: 503,
              code: 'RECONCILIATION_WRITE_FAILED',
              error:
                'Pending Auth deletion could not complete and updating durable reconciliation state failed. The deleted profile was not recreated; retry safely.',
            };
      }
      return {
        ok: false,
        status: escalateManual ? 409 : 503,
        code: escalateManual
          ? 'DELETE_MANUAL_REVIEW_REQUIRED'
          : 'AUTH_DELETE_RECONCILIATION_PENDING',
        error: escalateManual
          ? 'Auth deletion could not be completed after maximum reconciliation attempts. Marked MANUAL_REVIEW_REQUIRED; the deleted employee profile was not recreated.'
          : 'Pending Auth deletion reconciliation could not delete the Auth account yet. The deleted employee profile was not recreated; retry safely.',
      };
    }

    // Branch 3: finalAuthState === 'UNKNOWN'
    // Final Auth state could not be established. NEVER restore the profile.
    const escalateManual = lease.record.attempt_count >= maxAutoAttempts;
    const nextStatus: DeletionReconciliationStatus = escalateManual
      ? 'MANUAL_REVIEW_REQUIRED'
      : 'AUTH_DELETE_PENDING';

    const unknownTransition = await lease.transition(nextStatus, {
      keepLease: false,
      lastDeleteOutcome: deleteAttempt.outcome,
      lastErrorCode: deleteAttempt.errorCode ?? 'VERIFICATION_FAILED',
    });

    safeLogAdminDeleteEvent('auth_delete_reconciliation_pending', {
      profileId: lease.record.profile_id,
      authUserId: lease.record.auth_user_id,
      status: unknownTransition.ok ? nextStatus : lease.record.status,
      outcome: deleteAttempt.outcome,
      code: unknownTransition.ok
        ? (deleteAttempt.errorCode ?? 'VERIFICATION_FAILED')
        : unknownTransition.code,
    });

    if (!unknownTransition.ok) {
      return unknownTransition.lost
        ? buildLeaseFailureResult(unknownTransition, 'recording uncertain Auth deletion state')
        : {
            ok: false,
            status: 503,
            code: 'RECONCILIATION_WRITE_FAILED',
            error:
              'Final Auth deletion state could not be verified and updating durable reconciliation state failed. The deleted employee profile was not restored; retry safely.',
          };
    }

    if (escalateManual) {
      return {
        ok: false,
        status: 409,
        code: 'DELETE_MANUAL_REVIEW_REQUIRED',
        error:
          'Final Auth deletion state could not be verified after maximum reconciliation attempts. Marked MANUAL_REVIEW_REQUIRED; the deleted employee profile was not recreated.',
      };
    }

    if (deleteAttempt.outcome === 'OK' || deleteAttempt.outcome === 'ALREADY_MISSING') {
      return {
        ok: false,
        status: 502,
        code: 'AUTH_DELETE_VERIFICATION_PENDING',
        error:
          'The employee profile was deleted and Auth deletion was submitted, but final Auth verification could not confirm state due to a transient error. Durable AUTH_DELETE_PENDING state was saved and the profile was not restored; retry safely to verify completion.',
      };
    }

    return {
      ok: false,
      status: 503,
      code: 'AUTH_DELETE_RECONCILIATION_PENDING',
      error:
        'The employee profile was deleted, but Supabase Auth deletion encountered an uncertain network or service error and final state could not be established. Durable AUTH_DELETE_PENDING state was saved and the profile was not restored; retry safely to complete Auth cleanup.',
    };
  } finally {
    lease.stopHeartbeat();
  }
}

/**
 * Super Admin-only role management: promotes an APPROVED EMPLOYEE to ADMIN
 * ("Make Admin") or demotes an ADMIN to EMPLOYEE ("Remove Admin").
 *
 * Security boundary:
 * - Requires callerSb (a caller-scoped Supabase client authenticated with the
 *   verified Super Admin's Bearer JWT).
 * - Executes public.super_admin_set_employee_role(uuid, text) EXCLUSIVELY under
 *   the authenticated caller's JWT so PostgreSQL enforces auth.uid(),
 *   public.is_approved_super_admin(), SELECT ... FOR UPDATE row locking, and
 *   trg_guard_employee_profile_mutations.
 * - Never performs a direct service-role UPDATE against public.employee_profiles.
 */
export async function handleSuperAdminSetEmployeeRole(
  sb: SupabaseClient,
  adminAuthUserId: string,
  adminRole: 'SUPER_ADMIN' | 'ADMIN',
  profileId: string,
  rawBody: unknown,
  callerSb: SupabaseClient
): Promise<AdminEmployeeMutationResult<{ profile: EmployeeProfile }>> {
  if (!callerSb || typeof callerSb.rpc !== 'function') {
    return {
      ok: false,
      status: 503,
      code: 'SERVER_CALLER_CLIENT_NOT_CONFIGURED',
      error:
        'Caller-scoped Supabase client is not configured (missing SUPABASE_ANON_KEY, VITE_SUPABASE_ANON_KEY, or VITE_SUPABASE_PUBLISHABLE_KEY). No role changes were made.',
    };
  }

  if (adminRole !== 'SUPER_ADMIN') {
    return {
      ok: false,
      status: 403,
      code: 'SUPER_ADMIN_REQUIRED',
      error: 'Forbidden: Only an approved Super Admin can promote or demote Admins.',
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
      error: 'Request body must be a JSON object with a target role.',
    };
  }

  const requestedRole = String((rawBody as Record<string, unknown>).role ?? '')
    .trim()
    .toUpperCase();
  if (requestedRole !== 'ADMIN' && requestedRole !== 'EMPLOYEE') {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_ROLE',
      error: 'Invalid target role. Only ADMIN or EMPLOYEE can be assigned.',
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
      error: 'Super Admin cannot change their own role.',
    };
  }

  if (target.role === 'SUPER_ADMIN') {
    return {
      ok: false,
      status: 403,
      code: 'SUPER_ADMIN_PROTECTED',
      error: 'Super Admin accounts cannot be demoted or modified.',
    };
  }

  if (requestedRole === 'ADMIN' && target.account_status !== 'APPROVED') {
    return {
      ok: false,
      status: 400,
      code: 'ACCOUNT_NOT_APPROVED',
      error: 'Only approved employees can be promoted to Admin. Approve this account first.',
    };
  }

  // Execute role change EXCLUSIVELY through the caller-scoped RPC using the
  // verified Super Admin's Bearer JWT so DB auth.uid() and trigger guards run.
  let rpcRes: { data: unknown; error: { code?: string; message?: string } | null };
  try {
    rpcRes = await callerSb.rpc('super_admin_set_employee_role', {
      p_profile_id: cleanProfileId,
      p_new_role: requestedRole,
    });
  } catch {
    return {
      ok: false,
      status: 503,
      code: 'ROLE_RPC_UNAVAILABLE',
      error: 'Unable to reach super_admin_set_employee_role RPC. No role changes were made.',
    };
  }

  if (rpcRes.error) {
    if (isMissingRpcError(rpcRes.error)) {
      return {
        ok: false,
        status: 503,
        code: 'ROLE_RPC_NOT_AVAILABLE',
        error:
          'Database RPC super_admin_set_employee_role(uuid, text) is not deployed. Apply Migration 007 before modifying Admin roles.',
      };
    }

    const rpcCode = String(rpcRes.error.code || '').toUpperCase();
    const rpcMsg = String(rpcRes.error.message || '');
    const lowerMsg = rpcMsg.toLowerCase();

    if (lowerMsg.includes('not found')) {
      return {
        ok: false,
        status: 404,
        code: 'NOT_FOUND',
        error: 'Employee profile not found.',
      };
    }

    if (rpcCode === '55P03' || rpcCode === '40001' || rpcCode === '40P01') {
      return {
        ok: false,
        status: 409,
        code: 'ROLE_UPDATE_CONFLICT',
        error:
          'This employee account is currently being modified by another request. Please refresh and try again.',
      };
    }

    if (lowerMsg.includes('only approved employees can be promoted')) {
      return {
        ok: false,
        status: 400,
        code: 'ACCOUNT_NOT_APPROVED',
        error: rpcMsg,
      };
    }

    if (rpcCode === '22023' || lowerMsg.includes('invalid target role')) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_ROLE',
        error: rpcMsg || 'Invalid target role. Only ADMIN or EMPLOYEE can be assigned.',
      };
    }

    if (
      rpcCode === '42501' ||
      lowerMsg.includes('forbidden') ||
      lowerMsg.includes('super admin') ||
      lowerMsg.includes('cannot change their own role')
    ) {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        error: rpcMsg || 'Forbidden: Only an approved Super Admin can promote or demote Admins.',
      };
    }

    return {
      ok: false,
      status: 500,
      code: 'ROLE_UPDATE_FAILED',
      error: rpcMsg || 'Unable to update user role.',
    };
  }

  const updatedRow = Array.isArray(rpcRes.data) ? rpcRes.data[0] : rpcRes.data;
  if (!updatedRow || typeof updatedRow !== 'object') {
    return {
      ok: false,
      status: 500,
      code: 'ROLE_UPDATE_FAILED',
      error: 'super_admin_set_employee_role did not return an updated employee profile.',
    };
  }

  const finalProfile = updatedRow as EmployeeProfile;
  return {
    ok: true,
    status: 200,
    data: { profile: finalProfile },
  };
}
