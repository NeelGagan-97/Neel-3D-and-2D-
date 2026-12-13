import type { WorkerAuthEnv } from './auth';
import { verifyWorkerAccess } from './auth';

const SOLE_SUPER_ADMIN_UID = '94fd4f13-09e4-4fa4-a83f-4900649b1ffc';
const SOLE_SUPER_ADMIN_EMAIL = 'neelgaganat97@gmail.com';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface ProfileRow { id: string; auth_user_id: string; full_name: string; employee_id: string; email: string; role: string; [key: string]: unknown; }
type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}
function headers(key: string, extra?: Record<string, string>): Headers {
  const out = new Headers({ apikey: key, Accept: 'application/json' });
  for (const [name, value] of Object.entries(extra ?? {})) out.set(name, value);
  return out;
}
async function bodyJson(response: Response): Promise<unknown> {
  try { return await response.json(); } catch { return null; }
}
function authMissing(status: number, payload: unknown): boolean {
  if (status === 404) return true;
  if (!payload || typeof payload !== 'object') return false;
  const row = payload as { code?: unknown; error_code?: unknown; msg?: unknown; message?: unknown };
  return String(row.code ?? row.error_code ?? '').toLowerCase() === 'user_not_found' ||
    String(row.msg ?? row.message ?? '').toLowerCase().includes('user not found');
}
async function restoreProfile(base: string, key: string, profile: ProfileRow, fetcher: FetchLike): Promise<boolean> {
  try {
    const res = await fetcher(new URL('/rest/v1/employee_profiles', base), {
      method: 'POST',
      headers: headers(key, { 'Content-Type': 'application/json', Prefer: 'return=minimal' }),
      body: JSON.stringify(profile),
    });
    return res.ok;
  } catch { return false; }
}

export async function handleAdminEmployeeDelete(
  request: Request, env: WorkerAuthEnv, profileId: string, fetcher: FetchLike = fetch,
): Promise<Response> {
  const access = await verifyWorkerAccess(request, env, 'strict_admin', fetcher);
  if (!access.ok) return json({ ok: false, code: access.code, error: access.error }, access.status);

  const base = (env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = (env.SUPABASE_SECRET_KEY || '').trim();
  if (!base || !key) {
    return json({ ok: false, code: 'SERVER_AUTH_NOT_CONFIGURED', error: 'Production Supabase server credentials are not configured as Worker bindings.' }, 503);
  }
  const id = String(profileId || '').trim();
  if (!UUID.test(id)) return json({ ok: false, code: 'INVALID_PROFILE_ID', error: 'Invalid employee profile ID.' }, 400);

  const lookupUrl = new URL('/rest/v1/employee_profiles', base);
  lookupUrl.searchParams.set('select', '*');
  lookupUrl.searchParams.set('id', `eq.${id}`);
  lookupUrl.searchParams.set('limit', '1');
  let lookup: Response;
  try { lookup = await fetcher(lookupUrl, { headers: headers(key) }); }
  catch { return json({ ok: false, code: 'LOOKUP_UNAVAILABLE', error: 'Unable to reach the employee database.' }, 502); }
  if (!lookup.ok) return json({ ok: false, code: 'LOOKUP_FAILED', error: 'Unable to load the selected employee profile.' }, 502);

  const rows = await bodyJson(lookup);
  const target = Array.isArray(rows) ? rows[0] as ProfileRow | undefined : undefined;
  if (!target) return json({ ok: false, code: 'NOT_FOUND', error: 'Employee profile not found.' }, 404);

  const role = String(target.role || '').toUpperCase();
  const authId = String(target.auth_user_id || '');
  const email = String(target.email || '').trim().toLowerCase();
  if (authId === access.userId) return json({ ok: false, code: 'SELF_DELETE_FORBIDDEN', error: 'Administrators cannot delete their own account.' }, 403);
  if (role === 'SUPER_ADMIN' || authId === SOLE_SUPER_ADMIN_UID || email === SOLE_SUPER_ADMIN_EMAIL) {
    return json({ ok: false, code: 'SUPER_ADMIN_PROTECTED', error: 'The Super Admin account cannot be deleted.' }, 403);
  }
  if (role === 'ADMIN' && access.role !== 'SUPER_ADMIN') {
    return json({ ok: false, code: 'ADMIN_PROTECTED', error: 'Only the Super Admin can delete Administrator accounts.' }, 403);
  }
  if (role !== 'ADMIN' && role !== 'EMPLOYEE') return json({ ok: false, code: 'FORBIDDEN', error: 'Target account role cannot be deleted.' }, 403);
  if (!UUID.test(authId)) return json({ ok: false, code: 'INVALID_TARGET_AUTH_ID', error: 'The selected employee has no valid linked login account.' }, 409);

  const authUrl = new URL(`/auth/v1/admin/users/${encodeURIComponent(authId)}`, base);
  let authLookup: Response;
  try { authLookup = await fetcher(authUrl, { headers: headers(key) }); }
  catch { return json({ ok: false, code: 'AUTH_LOOKUP_FAILED', error: 'Unable to reach Supabase Auth; no records were changed.' }, 502); }
  const authMissingAlready = !authLookup.ok && authMissing(authLookup.status, await bodyJson(authLookup));
  if (!authLookup.ok && !authMissingAlready) {
    return json({ ok: false, code: 'AUTH_LOOKUP_FAILED', error: 'Unable to verify the employee login account; no records were changed.' }, 502);
  }

  const deleteProfileUrl = new URL('/rest/v1/employee_profiles', base);
  deleteProfileUrl.searchParams.set('id', `eq.${id}`);
  deleteProfileUrl.searchParams.set('role', `eq.${role}`);
  deleteProfileUrl.searchParams.set('auth_user_id', `neq.${SOLE_SUPER_ADMIN_UID}`);
  deleteProfileUrl.searchParams.set('select', 'id');
  let profileDelete: Response;
  try {
    profileDelete = await fetcher(deleteProfileUrl, {
      method: 'DELETE', headers: headers(key, { Prefer: 'return=representation' }),
    });
  } catch { return json({ ok: false, code: 'PROFILE_DELETE_FAILED', error: 'Unable to delete the employee profile record.' }, 502); }
  if (!profileDelete.ok) return json({ ok: false, code: 'PROFILE_DELETE_FAILED', error: 'The database rejected deletion of the employee profile.' }, 500);
  const deletedRows = await bodyJson(profileDelete);
  if (!Array.isArray(deletedRows) || deletedRows.length !== 1 || deletedRows[0]?.id !== id) {
    return json({ ok: false, code: 'TARGET_CHANGED', error: 'The employee profile changed or was already deleted; no login account was removed.' }, 409);
  }

  if (!authMissingAlready) {
    let authDelete: Response;
    try { authDelete = await fetcher(authUrl, { method: 'DELETE', headers: headers(key) }); }
    catch {
      const restored = await restoreProfile(base, key, target, fetcher);
      return json({
        ok: false, code: restored ? 'AUTH_DELETE_FAILED' : 'AUTH_DELETE_ROLLBACK_FAILED',
        error: restored ? 'Supabase Auth could not confirm account deletion. The employee profile was restored.' : 'Auth deletion could not be confirmed and profile restoration failed. Immediate administrator review is required.',
      }, 502);
    }
    if (!authDelete.ok && !authMissing(authDelete.status, await bodyJson(authDelete))) {
      const restored = await restoreProfile(base, key, target, fetcher);
      return json({
        ok: false, code: restored ? 'AUTH_DELETE_FAILED' : 'AUTH_DELETE_ROLLBACK_FAILED',
        error: restored ? 'Supabase Auth rejected account deletion. The employee profile was restored.' : 'Auth deletion failed and profile restoration also failed. Immediate administrator review is required.',
      }, 502);
    }

    let authVerify: Response;
    try {
      authVerify = await fetcher(authUrl, { headers: headers(key) });
    } catch {
      const restored = await restoreProfile(base, key, target, fetcher);
      return json({
        ok: false, code: restored ? 'AUTH_VERIFY_FAILED' : 'AUTH_DELETE_ROLLBACK_FAILED',
        error: restored ? 'Could not verify Auth account deletion. The employee profile was restored.' : 'Auth deletion verification and profile restoration both failed. Immediate administrator review is required.',
      }, 502);
    }
    if (!authMissing(authVerify.status, authVerify.ok ? null : await bodyJson(authVerify))) {
      const restored = await restoreProfile(base, key, target, fetcher);
      return json({
        ok: false, code: restored ? 'AUTH_VERIFY_FAILED' : 'AUTH_DELETE_ROLLBACK_FAILED',
        error: restored ? 'Supabase Auth still reports the login account. The employee profile was restored.' : 'Auth deletion could not be verified and profile restoration failed. Immediate administrator review is required.',
      }, 502);
    }
  }

  return json({
    ok: true, deletedProfileId: target.id, deletedAuthUserId: target.auth_user_id,
    deletedEmployeeName: target.full_name, deletedEmployeeId: target.employee_id,
    authUserAlreadyMissing: authMissingAlready,
  });
}
