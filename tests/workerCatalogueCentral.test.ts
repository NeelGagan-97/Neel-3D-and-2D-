import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestGet } from '../functions/api/catalogue/central';

test('central catalogue rejects requests without a bearer token', async () => {
  const response = await onRequestGet({
    request: new Request('https://example.test/api/catalogue/central'),
    env: {
      SUPABASE_URL: 'https://sandbox-project.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
    },
  });
  assert.equal(response.status, 401);
  const body = await response.json() as { ok: boolean; code: string };
  assert.equal(body.ok, false);
  assert.equal(body.code, 'AUTH_REQUIRED');
});
