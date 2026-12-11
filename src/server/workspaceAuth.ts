import { createClient } from '@supabase/supabase-js';
import type { Request } from 'express';
import type { EmployeeRole } from '../types/auth';

export type WorkspaceAccessLevel = 'approved_employee' | 'approved_admin' | 'approved_super_admin';

export interface WorkspaceAuthResult {
  ok: boolean;
  status: number;
  code: string;
  error?: string;
  authUserId?: string;
  profileId?: string;
  role?: EmployeeRole;
  accountStatus?: string;
}

export type WorkspaceAuthVerifier = (
  req: Request,
  level?: WorkspaceAccessLevel
) => Promise<WorkspaceAuthResult>;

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

function readServerSupabaseAuthConfig(): {
  supabaseUrl: string;
  serviceRoleKey: string;
  anonKey: string;
  anonKeyIsMisconfiguredServiceKey: boolean;
} {
  const supabaseUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const rawAnonKey = (
    process.env.SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    ''
  ).trim();
  const anonKeyIsMisconfiguredServiceKey =
    Boolean(rawAnonKey) &&
    (rawAnonKey === serviceRoleKey || isServiceRoleKeyValue(rawAnonKey));
  const anonKey = anonKeyIsMisconfiguredServiceKey ? '' : rawAnonKey;

  return {
    supabaseUrl,
    serviceRoleKey,
    anonKey,
    anonKeyIsMisconfiguredServiceKey,
  };
}

export function extractBearerToken(req: Request): string {
  const authHeader = String(req.headers.authorization || '').trim();
  if (!authHeader.toLowerCase().startsWith('bearer ')) {
    return '';
  }
  return authHeader.slice(7).trim();
}

/**
 * Authoritative, fail-closed server-side authentication and authorization check.
 *
 * Security invariants:
 * - Always requires configured Supabase credentials (SUPABASE_URL + service_role or anon key).
 *   Fails closed with HTTP 503 when unconfigured — NEVER falls back to unauthenticated access
 *   or client-supplied role headers (such as x-bluespace-role).
 * - Requires a valid Supabase `Authorization: Bearer <jwt>` verified via `supabase.auth.getUser(token)`.
 * - Queries the caller's live `public.employee_profiles` row in Supabase on every request.
 * - Rejects missing profiles, non-APPROVED statuses (`PENDING`, `REJECTED`, `SUSPENDED`),
 *   and unauthorized roles (`EMPLOYEE` attempting admin routes, `ADMIN` attempting Super Admin routes).
 */
export async function verifyWorkspaceRequest(
  req: Request,
  level: WorkspaceAccessLevel = 'approved_employee'
): Promise<WorkspaceAuthResult> {
  const { supabaseUrl, serviceRoleKey, anonKey } = readServerSupabaseAuthConfig();

  if (!supabaseUrl || (!serviceRoleKey && !anonKey)) {
    return {
      ok: false,
      status: 503,
      code: 'AUTH_SERVICE_NOT_CONFIGURED',
      error:
        'Server-side Supabase authentication is not configured. Requests cannot be authorized.',
    };
  }

  const token = extractBearerToken(req);
  if (!token) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_REQUIRED',
      error: 'Authentication bearer token is required.',
    };
  }

  const useServiceKey = Boolean(serviceRoleKey);
  const sb = createClient(supabaseUrl, useServiceKey ? serviceRoleKey : anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(!useServiceKey
      ? {
          global: {
            headers: {
              Authorization: `Bearer ${token}`,
            },
          },
        }
      : {}),
  });

  let userId: string | null = null;
  try {
    const { data: userData, error: userErr } = await sb.auth.getUser(token);
    if (userErr || !userData?.user?.id) {
      return {
        ok: false,
        status: 401,
        code: 'INVALID_SESSION',
        error: 'Invalid or expired authentication session. Please sign in again.',
      };
    }
    userId = userData.user.id;
  } catch {
    return {
      ok: false,
      status: 503,
      code: 'AUTH_VERIFICATION_UNAVAILABLE',
      error: 'Unable to verify authentication session with Supabase.',
    };
  }

  let profile: {
    id?: string;
    auth_user_id?: string;
    role?: string;
    account_status?: string;
  } | null = null;
  try {
    const { data, error: profErr } = await sb
      .from('employee_profiles')
      .select('id, auth_user_id, role, account_status')
      .eq('auth_user_id', userId)
      .maybeSingle();

    if (profErr) {
      return {
        ok: false,
        status: 503,
        code: 'PROFILE_VERIFICATION_FAILED',
        error: 'Unable to verify employee authorization profile.',
      };
    }
    profile = data;
  } catch {
    return {
      ok: false,
      status: 503,
      code: 'PROFILE_VERIFICATION_FAILED',
      error: 'Unable to verify employee authorization profile.',
    };
  }

  if (!profile || profile.auth_user_id !== userId) {
    return {
      ok: false,
      status: 403,
      code: 'PROFILE_MISSING',
      error: 'Forbidden: No employee profile is linked to this account.',
    };
  }

  const normalizedRole =
    typeof profile.role === 'string' ? profile.role.trim().toUpperCase() : '';
  const normalizedStatus =
    typeof profile.account_status === 'string'
      ? profile.account_status.trim().toUpperCase()
      : '';

  if (
    normalizedRole !== 'SUPER_ADMIN' &&
    normalizedRole !== 'ADMIN' &&
    normalizedRole !== 'EMPLOYEE'
  ) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      error: 'Forbidden: Account does not have an authorized workspace role.',
    };
  }

  if (normalizedStatus !== 'APPROVED') {
    const statusMessage =
      normalizedStatus === 'SUSPENDED'
        ? 'Forbidden: Your employee account has been suspended.'
        : normalizedStatus === 'REJECTED'
          ? 'Forbidden: Your employee registration was rejected.'
          : 'Forbidden: Your employee account is pending administrator approval.';
    return {
      ok: false,
      status: 403,
      code: 'ACCOUNT_NOT_APPROVED',
      error: statusMessage,
      authUserId: userId,
      profileId: String(profile.id || ''),
      role: normalizedRole,
      accountStatus: normalizedStatus,
    };
  }

  if (level === 'approved_super_admin' && normalizedRole !== 'SUPER_ADMIN') {
    return {
      ok: false,
      status: 403,
      code: 'SUPER_ADMIN_REQUIRED',
      error: 'Forbidden: Approved Super Admin privileges are required.',
      authUserId: userId,
      profileId: String(profile.id || ''),
      role: normalizedRole,
      accountStatus: normalizedStatus,
    };
  }

  if (
    level === 'approved_admin' &&
    normalizedRole !== 'SUPER_ADMIN' &&
    normalizedRole !== 'ADMIN'
  ) {
    return {
      ok: false,
      status: 403,
      code: 'ADMIN_REQUIRED',
      error: 'Forbidden: Approved administrator privileges are required.',
      authUserId: userId,
      profileId: String(profile.id || ''),
      role: normalizedRole,
      accountStatus: normalizedStatus,
    };
  }

  return {
    ok: true,
    status: 200,
    code: 'OK',
    authUserId: userId,
    profileId: String(profile.id || ''),
    role: normalizedRole,
    accountStatus: normalizedStatus,
  };
}
