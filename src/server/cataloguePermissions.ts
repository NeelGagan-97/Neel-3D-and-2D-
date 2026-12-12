import type { Request } from 'express';
import { createClient } from '@supabase/supabase-js';
import type { EmployeeRole } from '../types/auth';

export type CatalogueAccessLevel = 'approved_user' | 'approved_admin';

export interface CatalogueAuthVerificationResult {
  ok: boolean;
  status: number;
  error?: string;
  userId?: string;
  role?: EmployeeRole;
  isSuperAdmin?: boolean;
  isAdmin?: boolean;
}

export interface CatalogueAuthClientLike {
  auth: {
    getUser: (token: string) => Promise<{
      data: { user: { id: string } | null };
      error: { message?: string } | null;
    }>;
  };
  from: (table: string) => {
    select: (columns: string) => {
      eq: (column: string, value: string) => {
        maybeSingle: () => Promise<{
          data: {
            auth_user_id?: string | null;
            role?: string | null;
            account_status?: string | null;
          } | null;
          error: { message?: string } | null;
        }>;
      };
    };
  };
}

/**
 * Extracts a Bearer token from the Authorization header.
 * Strictly ignores any client-provided role headers (e.g. X-BlueSpace-Role).
 */
export function extractBearerTokenFromRequest(
  req: Pick<Request, 'headers'>
): string {
  const authHeader = String(req.headers.authorization || '').trim();
  return authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
}

/**
 * Verifies a catalogue API request against Supabase Auth and public.employee_profiles.
 * - Never trusts client-provided role headers, localStorage, or hardcoded roles.
 * - 'approved_user' permits APPROVED SUPER_ADMIN, ADMIN, or EMPLOYEE (read-only catalogue access).
 * - 'approved_admin' permits APPROVED SUPER_ADMIN or ADMIN only (write/delete/import access).
 */
export async function verifyCatalogueRequestWithClient(
  req: Pick<Request, 'headers'>,
  sb: CatalogueAuthClientLike,
  requiredAccess: CatalogueAccessLevel
): Promise<CatalogueAuthVerificationResult> {
  const token = extractBearerTokenFromRequest(req);
  if (!token) {
    return {
      ok: false,
      status: 401,
      error: 'Authentication bearer token is required to access the product catalogue.',
    };
  }

  const { data: userData, error: userErr } = await sb.auth.getUser(token);
  const authUserId = userData?.user?.id;
  if (userErr || !authUserId) {
    return {
      ok: false,
      status: 401,
      error: 'Invalid or expired authentication session. Please sign in again.',
    };
  }

  const { data: profile, error: profErr } = await sb
    .from('employee_profiles')
    .select('auth_user_id, role, account_status')
    .eq('auth_user_id', authUserId)
    .maybeSingle();

  if (profErr) {
    return {
      ok: false,
      status: 500,
      error: 'Unable to verify employee profile permissions against Supabase.',
    };
  }

  if (!profile || profile.auth_user_id !== authUserId) {
    return {
      ok: false,
      status: 403,
      error: 'Forbidden: A verified employee profile is required to access the product catalogue.',
    };
  }

  if (profile.account_status !== 'APPROVED') {
    return {
      ok: false,
      status: 403,
      error: 'Forbidden: Your account must be approved by an administrator to access the product catalogue.',
    };
  }

  const role: EmployeeRole | null =
    profile.role === 'SUPER_ADMIN' ||
    profile.role === 'ADMIN' ||
    profile.role === 'EMPLOYEE'
      ? profile.role
      : null;

  if (!role) {
    return {
      ok: false,
      status: 403,
      error: 'Forbidden: Unrecognized account role.',
    };
  }

  const isAdmin = role === 'SUPER_ADMIN' || role === 'ADMIN';
  if (requiredAccess === 'approved_admin' && !isAdmin) {
    return {
      ok: false,
      status: 403,
      error: 'Forbidden: Approved Administrator or Super Admin privileges are required to modify the product catalogue.',
    };
  }

  return {
    ok: true,
    status: 200,
    userId: authUserId,
    role,
    isAdmin,
    isSuperAdmin: role === 'SUPER_ADMIN',
  };
}

/**
 * Runtime Supabase-backed verifier for Express catalogue routes.
 */
export async function verifyCatalogueApiRequest(
  req: Pick<Request, 'headers'>,
  requiredAccess: CatalogueAccessLevel
): Promise<CatalogueAuthVerificationResult> {
  const sbUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const sbServiceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const sbAnonKey = (
    process.env.VITE_SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    ''
  ).trim();

  if (!sbUrl || (!sbServiceKey && !sbAnonKey)) {
    return {
      ok: false,
      status: 503,
      error:
        'Server authentication is not configured. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.',
    };
  }

  const token = extractBearerTokenFromRequest(req);
  if (!token) {
    return {
      ok: false,
      status: 401,
      error: 'Authentication bearer token is required to access the product catalogue.',
    };
  }

  const sb = createClient(sbUrl, sbServiceKey || sbAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(!sbServiceKey
      ? {
          global: {
            headers: {
              Authorization: `Bearer ${token}`,
            },
          },
        }
      : {}),
  }) as unknown as CatalogueAuthClientLike;

  return verifyCatalogueRequestWithClient(req, sb, requiredAccess);
}
