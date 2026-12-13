import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleAdminEmployeeDelete } from '../src/worker/employeeDeletion';

const BASE = 'https://bluespace-test.supabase.co';
const KEY = 'sb_secret_test_only';
const ADMIN = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const PROFILE = '33333333-3333-4333-8333-333333333333';
const ROOT_ADMIN = '94fd4f13-09e4-4fa4-a83f-4900649b1ffc';

type Options = { actorRole?: string; targetRole?: string; targetAuthId?: string; targetEmail?: string; authLookupStatus?: number; authDeleteStatus?: number };
function profile(overrides: Record<string, unknown> = {}) {
  return {
    id: PROFILE, auth_user_id: USER, full_name: 'Sample Employee', employee_id: 'EMP-100',
    username: 'sample.employee', email: 'sample@example.com', mobile: '+911234567890',
    role: 'EMPLOYEE', account_status: 'APPROVED', approved_at: null, approved_by: null,
    created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z', ...overrides,
  };
}
function harness(options: Options = {}) {
  const calls: Array<{ method: string; path: string }> = [];
  let authUserDeleted = false;
  let profileLookupBearer: string | null = null;
  const target = profile({ role: options.targetRole ?? 'EMPLOYEE', auth_user_id: options.targetAuthId ?? USER, email: options.targetEmail ?? 'sample@example.com' });
  const fetcher = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(input instanceof URL ? input.href : typeof input === 'string' ? input : input.url);
    const method = String(init.method ?? 'GET').toUpperCase();
    calls.push({ method, path: url.pathname });
    if (url.pathname === '/auth/v1/user' && method === 'GET') return Response.json({ id: ADMIN });
    if (url.pathname === '/rest/v1/employee_profiles' && method === 'GET') {
      if (url.searchParams.has('auth_user_id')) {
        profileLookupBearer = new Headers(init.headers).get('Authorization');
        return Response.json([{
        id: '44444444-4444-4444-8444-444444444444', auth_user_id: ADMIN,
        email: 'admin@example.com', role: options.actorRole ?? 'ADMIN', account_status: 'APPROVED',
      }]);
      }
      return Response.json([target]);
    }
    if (url.pathname === `/auth/v1/admin/users/${USER}` && method === 'GET') {
      if (authUserDeleted) return Response.json({ code: 'user_not_found', message: 'User not found' }, { status: 404 });
      const status = options.authLookupStatus ?? 200;
      return status === 404 ? Response.json({ code: 'user_not_found', message: 'User not found' }, { status })
        : Response.json({ user: { id: USER } }, { status });
    }
    if (url.pathname === '/rest/v1/employee_profiles' && method === 'DELETE') return Response.json([{ id: PROFILE }]);
    if (url.pathname === `/auth/v1/admin/users/${USER}` && method === 'DELETE') {
      const status = options.authDeleteStatus ?? 200;
      if (status >= 400) return Response.json({ message: 'Auth deletion failed' }, { status });
      authUserDeleted = true;
      return new Response(null, { status: 204 });
    }
    if (url.pathname === '/rest/v1/employee_profiles' && method === 'POST') return new Response(null, { status: 201 });
    return Response.json({ error: `Unexpected mock request: ${method} ${url.pathname}` }, { status: 500 });
  };
  const env = { SUPABASE_URL: BASE, SUPABASE_SECRET_KEY: KEY };
  const request = (id = PROFILE) => new Request(`https://bluespace.example/api/admin/employees/${id}`, {
    method: 'DELETE', headers: { Authorization: 'Bearer admin-access-token' },
  });
  return { calls, fetcher, env, request, getProfileLookupBearer: () => profileLookupBearer };
}

test('approved Admin can delete Employee profile and linked Auth user', async () => {
  const h = harness();
  const response = await handleAdminEmployeeDelete(h.request(), h.env, PROFILE, h.fetcher);
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.deletedProfileId, PROFILE);
  assert.equal(body.deletedAuthUserId, USER);
  assert.ok(h.calls.some((c) => c.method === 'DELETE' && c.path === '/rest/v1/employee_profiles'));
  assert.ok(h.calls.some((c) => c.method === 'DELETE' && c.path === `/auth/v1/admin/users/${USER}`));
  assert.equal(h.getProfileLookupBearer(), null, 'new secret API key must not be sent as an Authorization bearer');
  assert.ok(h.calls.filter((c) => c.path === `/auth/v1/admin/users/${USER}`).some((c) => c.method === 'GET'), 'Auth user is re-queried after DELETE');
});

test('Admin cannot delete another Admin', async () => {
  const h = harness({ targetRole: 'ADMIN' });
  const response = await handleAdminEmployeeDelete(h.request(), h.env, PROFILE, h.fetcher);
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 403);
  assert.equal(body.code, 'ADMIN_PROTECTED');
  assert.equal(h.calls.some((c) => c.method === 'DELETE'), false);
});

test('administrator cannot delete their own account', async () => {
  const h = harness({ targetAuthId: ADMIN });
  const response = await handleAdminEmployeeDelete(h.request(), h.env, PROFILE, h.fetcher);
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 403);
  assert.equal(body.code, 'SELF_DELETE_FORBIDDEN');
  assert.equal(h.calls.some((c) => c.method === 'DELETE'), false);
});

test('Super Admin identity is protected even if target role is mislabelled', async () => {
  const h = harness({ targetRole: 'EMPLOYEE', targetAuthId: ROOT_ADMIN });
  const response = await handleAdminEmployeeDelete(h.request(), h.env, PROFILE, h.fetcher);
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 403);
  assert.equal(body.code, 'SUPER_ADMIN_PROTECTED');
  assert.equal(h.calls.some((c) => c.method === 'DELETE'), false);
});

test('orphaned profile is cleaned up when its Auth user is already missing', async () => {
  const h = harness({ authLookupStatus: 404 });
  const response = await handleAdminEmployeeDelete(h.request(), h.env, PROFILE, h.fetcher);
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.authUserAlreadyMissing, true);
  assert.equal(h.calls.some((c) => c.method === 'DELETE' && c.path.startsWith('/auth/v1/admin/users/')), false);
});

test('profile is restored if Supabase Auth rejects account deletion', async () => {
  const h = harness({ authDeleteStatus: 500 });
  const response = await handleAdminEmployeeDelete(h.request(), h.env, PROFILE, h.fetcher);
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 502);
  assert.equal(body.ok, false);
  assert.equal(body.code, 'AUTH_DELETE_FAILED');
  assert.ok(h.calls.some((c) => c.method === 'POST' && c.path === '/rest/v1/employee_profiles'));
});

test('non-admin account cannot invoke employee deletion', async () => {
  const h = harness({ actorRole: 'EMPLOYEE' });
  const response = await handleAdminEmployeeDelete(h.request(), h.env, PROFILE, h.fetcher);
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 403);
  assert.equal(body.code, 'ADMIN_REQUIRED');
  assert.equal(h.calls.some((c) => c.method === 'DELETE'), false);
});

test('missing server credentials fails closed before any Supabase request', async () => {
  const h = harness();
  const response = await handleAdminEmployeeDelete(h.request(), { SUPABASE_URL: BASE }, PROFILE, h.fetcher);
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 503);
  assert.equal(body.code, 'SERVER_AUTH_NOT_CONFIGURED');
  assert.equal(h.calls.length, 0);
});
