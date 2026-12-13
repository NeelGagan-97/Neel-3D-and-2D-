export type WorkerEmployeeRole = 'SUPER_ADMIN' | 'ADMIN' | 'EMPLOYEE';
export type WorkerAccessLevel = 'approved_user' | 'approved_admin' | 'strict_admin';

export interface WorkerAuthEnv {
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
}

export interface WorkerAuthResult {
  ok: boolean;
  status: number;
  code?: string;
  error?: string;
  userId?: string;
  profileId?: string;
  role?: WorkerEmployeeRole;
  isAdmin?: boolean;
  isSuperAdmin?: boolean;
}

interface EmployeeProfileRow {
  id?: string;
  auth_user_id?: string;
  email?: string;
  role?: string;
  account_status?: string;
}

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const SOLE_SUPER_ADMIN_UID = '94fd4f13-09e4-4fa4-a83f-4900649b1ffc';
const SOLE_SUPER_ADMIN_EMAIL = 'neelgaganat97@gmail.com';

function normalizeEmail(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function readBearerToken(request: Request): string {
  const value = request.headers.get('Authorization') || '';
  const match = value.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || '';
}

function failure(status: number, code: string, error: string): WorkerAuthResult {
  return { ok: false, status, code, error };
}

/**
 * Cloudflare Workers-compatible Supabase authorization.
 *
 * The access token is validated by Supabase Auth's /auth/v1/user endpoint;
 * decoded JWT claims and client-supplied role headers are never trusted.
 * The employee profile is read server-side with the service-role key, which
 * must exist only as a Worker secret and must never be sent to a browser.
 */
export async function verifyWorkerAccess(
  request: Request,
  env: WorkerAuthEnv,
  requiredAccess: WorkerAccessLevel,
  fetcher: FetchLike = fetch
): Promise<WorkerAuthResult> {
  const baseUrl = (env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const serviceKey = (env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

  if (!baseUrl || !serviceKey) {
    return failure(
      503,
      'SERVER_AUTH_NOT_CONFIGURED',
      'Server authentication is not configured. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY as Worker secrets.'
    );
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(baseUrl);
    if (parsedUrl.protocol !== 'https:') throw new Error('HTTPS is required');
  } catch {
    return failure(503, 'SERVER_AUTH_NOT_CONFIGURED', 'SUPABASE_URL must be a valid HTTPS URL.');
  }

  const token = readBearerToken(request);
  if (!token) {
    return failure(401, 'AUTH_REQUIRED', 'Authentication bearer token is required.');
  }

  let authResponse: Response;
  try {
    authResponse = await fetcher(new URL('/auth/v1/user', baseUrl), {
      method: 'GET',
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
    });
  } catch {
    return failure(503, 'SERVER_AUTH_UNREACHABLE', 'Unable to reach the configured Supabase authentication server.');
  }

  if (!authResponse.ok) {
    if (authResponse.status >= 500) {
      return failure(503, 'SERVER_AUTH_UNREACHABLE', 'Supabase authentication is temporarily unavailable.');
    }
    return failure(401, 'INVALID_SESSION', 'Invalid or expired authentication session.');
  }

  let authUser: { id?: unknown };
  try {
    authUser = await authResponse.json() as { id?: unknown };
  } catch {
    return failure(503, 'SERVER_AUTH_INVALID_RESPONSE', 'Supabase authentication returned an invalid response.');
  }

  const userId = typeof authUser.id === 'string' ? authUser.id : '';
  if (!userId) {
    return failure(401, 'INVALID_SESSION', 'Invalid or expired authentication session.');
  }

  const profileUrl = new URL('/rest/v1/employee_profiles', baseUrl);
  profileUrl.searchParams.set('select', 'id,auth_user_id,email,role,account_status');
  profileUrl.searchParams.set('auth_user_id', `eq.${userId}`);
  profileUrl.searchParams.set('limit', '1');

  let profileResponse: Response;
  try {
    profileResponse = await fetcher(profileUrl, {
      method: 'GET',
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        Accept: 'application/json',
      },
    });
  } catch {
    return failure(503, 'PROFILE_LOOKUP_UNAVAILABLE', 'Unable to verify employee profile permissions against Supabase.');
  }

  if (!profileResponse.ok) {
    return profileResponse.status >= 500
      ? failure(503, 'PROFILE_LOOKUP_UNAVAILABLE', 'Unable to verify employee profile permissions against Supabase.')
      : failure(403, 'PROFILE_LOOKUP_FAILED', 'Forbidden: Employee profile permissions could not be verified.');
  }

  let rows: EmployeeProfileRow[];
  try {
    const payload: unknown = await profileResponse.json();
    rows = Array.isArray(payload) ? payload as EmployeeProfileRow[] : [];
  } catch {
    return failure(503, 'PROFILE_LOOKUP_INVALID_RESPONSE', 'Supabase returned an invalid employee profile response.');
  }

  const profile = rows[0];
  if (!profile || profile.auth_user_id !== userId) {
    return failure(403, 'EMPLOYEE_PROFILE_REQUIRED', 'Forbidden: A verified employee profile is required.');
  }

  if (profile.account_status !== 'APPROVED') {
    return failure(403, 'ACCOUNT_NOT_APPROVED', 'Forbidden: Your account must be approved by an administrator.');
  }

  const role = profile.role;
  if (role !== 'SUPER_ADMIN' && role !== 'ADMIN' && role !== 'EMPLOYEE') {
    return failure(403, 'UNRECOGNIZED_ROLE', 'Forbidden: Unrecognized account role.');
  }

  const isAdmin = role === 'SUPER_ADMIN' || role === 'ADMIN';
  if (requiredAccess !== 'approved_user' && !isAdmin) {
    return failure(403, 'ADMIN_REQUIRED', 'Forbidden: Approved Administrator or Super Admin privileges are required.');
  }

  if (
    requiredAccess === 'strict_admin' &&
    role === 'SUPER_ADMIN' &&
    (profile.auth_user_id !== SOLE_SUPER_ADMIN_UID ||
      normalizeEmail(profile.email) !== SOLE_SUPER_ADMIN_EMAIL)
  ) {
    return failure(403, 'SUPER_ADMIN_IDENTITY_PROTECTED', 'Forbidden: The protected Super Admin identity could not be verified.');
  }

  return {
    ok: true,
    status: 200,
    userId,
    profileId: typeof profile.id === 'string' ? profile.id : undefined,
    role,
    isAdmin,
    isSuperAdmin: role === 'SUPER_ADMIN',
  };
}
