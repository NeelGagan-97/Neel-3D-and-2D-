import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyWorkerAccess } from '../src/worker/auth';

const env = {
  SUPABASE_URL: 'https://example-project.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'server-only-test-key',
};

function makeFetch(profile: Record<string, unknown> | null, authStatus = 200) {
  const calls: Array<{ url: string; authorization: string | null }> = [];
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    calls.push({ url, authorization: headers.get('Authorization') });
    if (url.includes('/auth/v1/user')) {
      return new Response(authStatus === 200 ? JSON.stringify({ id: 'user-123' }) : '{}', {
        status: authStatus,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify(profile ? [profile] : []), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  return { fetcher, calls };
}

test('requires bearer authentication and ignores spoofed role headers', async () => {
  const request = new Request('https://worker.example/api/catalogue/central', {
    headers: { 'X-BlueSpace-Role': 'SUPER_ADMIN' },
  });
  const result = await verifyWorkerAccess(request, env, 'approved_user', async () => {
    throw new Error('must not call fetch without bearer token');
  });
  assert.equal(result.status, 401);
  assert.equal(result.code, 'AUTH_REQUIRED');
});

test('allows approved employees read access but not admin access', async () => {
  const profile = { id: 'profile-1', auth_user_id: 'user-123', role: 'EMPLOYEE', account_status: 'APPROVED' };
  const { fetcher } = makeFetch(profile);
  const request = new Request('https://worker.example/api/catalogue/central', {
    headers: { Authorization: 'Bearer valid-user-token', 'X-BlueSpace-Role': 'SUPER_ADMIN' },
  });
  const read = await verifyWorkerAccess(request, env, 'approved_user', fetcher);
  const write = await verifyWorkerAccess(request, env, 'approved_admin', fetcher);
  assert.equal(read.ok, true);
  assert.equal(read.role, 'EMPLOYEE');
  assert.equal(write.ok, false);
  assert.equal(write.status, 403);
});

test('allows approved admins and the configured Super Admin identity', async () => {
  const admin = { id: 'profile-2', auth_user_id: 'user-123', role: 'ADMIN', account_status: 'APPROVED' };
  const adminFetch = makeFetch(admin).fetcher;
  const request = new Request('https://worker.example/api/admin/employees', {
    headers: { Authorization: 'Bearer valid-user-token' },
  });
  assert.equal((await verifyWorkerAccess(request, env, 'strict_admin', adminFetch)).ok, true);

  const superAdmin = {
    id: 'profile-3',
    auth_user_id: '94fd4f13-09e4-4fa4-a83f-4900649b1ffc',
    email: 'neelgaganat97@gmail.com',
    role: 'SUPER_ADMIN',
    account_status: 'APPROVED',
  };
  const superFetch = makeFetch(superAdmin).fetcher;
  const superRequest = new Request('https://worker.example/api/admin/employees', {
    headers: { Authorization: 'Bearer valid-user-token' },
  });
  const result = await verifyWorkerAccess(superRequest, env, 'strict_admin', async (input, init) => {
    const url = String(input);
    if (url.includes('/auth/v1/user')) {
      return new Response(JSON.stringify({ id: superAdmin.auth_user_id }), { status: 200 });
    }
    return superFetch(input, init);
  });
  assert.equal(result.ok, true);
  assert.equal(result.isSuperAdmin, true);
});

test('rejects pending profiles and impersonated Super Admin role rows', async () => {
  const pending = { id: 'profile-4', auth_user_id: 'user-123', role: 'EMPLOYEE', account_status: 'PENDING' };
  const request = new Request('https://worker.example/api/private', {
    headers: { Authorization: 'Bearer valid-user-token' },
  });
  assert.equal((await verifyWorkerAccess(request, env, 'approved_user', makeFetch(pending).fetcher)).status, 403);

  const impersonated = {
    id: 'profile-5',
    auth_user_id: 'user-123',
    email: 'attacker@example.com',
    role: 'SUPER_ADMIN',
    account_status: 'APPROVED',
  };
  assert.equal((await verifyWorkerAccess(request, env, 'strict_admin', makeFetch(impersonated).fetcher)).status, 403);
});

test('rejects invalid sessions and missing Worker secrets safely', async () => {
  const request = new Request('https://worker.example/api/private', {
    headers: { Authorization: 'Bearer expired-token' },
  });
  assert.equal((await verifyWorkerAccess(request, env, 'approved_user', makeFetch(null, 401).fetcher)).status, 401);
  assert.equal((await verifyWorkerAccess(request, {}, 'approved_user')).status, 503);
});
