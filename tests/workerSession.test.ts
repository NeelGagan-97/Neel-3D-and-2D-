import assert from 'node:assert/strict';
import test from 'node:test';
import { onRequestGet } from '../functions/api/worker/session';

test('Cloudflare session route rejects missing bearer token', async () => {
  const response = await onRequestGet({
    request: new Request('https://bluespace.example/api/worker/session'),
    env: {
      SUPABASE_URL: 'https://example-project.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'test-only-secret',
    },
  });
  assert.equal(response.status, 401);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const body = await response.json() as { ok: boolean; code: string };
  assert.equal(body.ok, false);
  assert.equal(body.code, 'AUTH_REQUIRED');
});

test('Cloudflare session route fails closed when Worker secrets are absent', async () => {
  const response = await onRequestGet({
    request: new Request('https://bluespace.example/api/worker/session', {
      headers: { Authorization: 'Bearer some-token' },
    }),
    env: {},
  });
  assert.equal(response.status, 503);
  const body = await response.json() as { ok: boolean; code: string };
  assert.equal(body.ok, false);
  assert.equal(body.code, 'SERVER_AUTH_NOT_CONFIGURED');
});
