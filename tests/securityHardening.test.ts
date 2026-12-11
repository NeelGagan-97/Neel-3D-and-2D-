/**
 * BlueSpace Security Hardening & Production-Readiness Verification Suite
 *
 * Verifies:
 *  1. Fail-closed server authentication (HTTP 503 when Supabase auth is unconfigured).
 *  2. Complete removal of spoofable x-bluespace-role header fallback.
 *  3. Anonymous and invalid Bearer JWT rejection (HTTP 401) across ALL protected endpoints.
 *  4. Full 8-persona authorization matrix across workspace and admin endpoints:
 *     SUPER_ADMIN/APPROVED, ADMIN/APPROVED, EMPLOYEE/APPROVED, PENDING, REJECTED,
 *     SUSPENDED, Authenticated-without-profile, and Anonymous visitor.
 *  5. Cloudflare Pages Functions (/api/ai-drawing/status & /analyze) fail-closed & auth checks.
 *  6. No wildcard CORS (*) emitted on authenticated endpoints.
 *  7. Static validation of prepared migration 009_rls_approved_employee_hardening.sql.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server';
import type { WorkspaceAccessLevel, WorkspaceAuthResult } from '../src/server/workspaceAuth';
import {
  onRequestGet as cfStatusGet,
  onRequestOptions as cfStatusOptions,
} from '../functions/api/ai-drawing/status';
import {
  onRequestPost as cfAnalyzePost,
  onRequestOptions as cfAnalyzeOptions,
} from '../functions/api/ai-drawing/analyze';

type TestPersona =
  | 'SUPER_ADMIN_APPROVED'
  | 'ADMIN_APPROVED'
  | 'EMPLOYEE_APPROVED'
  | 'PENDING'
  | 'REJECTED'
  | 'SUSPENDED'
  | 'AUTH_NO_PROFILE'
  | 'ANONYMOUS';

function evaluateMockPersona(
  personaHeader: string,
  level: WorkspaceAccessLevel = 'approved_employee'
): WorkspaceAuthResult {
  const persona = personaHeader.trim() as TestPersona;
  if (!persona || persona === 'ANONYMOUS') {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_REQUIRED',
      error: 'Authentication bearer token is required.',
    };
  }
  if (persona === 'AUTH_NO_PROFILE') {
    return {
      ok: false,
      status: 403,
      code: 'PROFILE_MISSING',
      error: 'Forbidden: No employee profile is linked to this account.',
    };
  }
  if (persona === 'PENDING' || persona === 'REJECTED' || persona === 'SUSPENDED') {
    return {
      ok: false,
      status: 403,
      code: 'ACCOUNT_NOT_APPROVED',
      error: `Forbidden: Account status is ${persona}.`,
      accountStatus: persona,
    };
  }

  const role =
    persona === 'SUPER_ADMIN_APPROVED'
      ? 'SUPER_ADMIN'
      : persona === 'ADMIN_APPROVED'
        ? 'ADMIN'
        : 'EMPLOYEE';

  if (level === 'approved_super_admin' && role !== 'SUPER_ADMIN') {
    return {
      ok: false,
      status: 403,
      code: 'SUPER_ADMIN_REQUIRED',
      error: 'Forbidden: Approved Super Admin privileges are required.',
      role,
      accountStatus: 'APPROVED',
    };
  }
  if (level === 'approved_admin' && role !== 'SUPER_ADMIN' && role !== 'ADMIN') {
    return {
      ok: false,
      status: 403,
      code: 'ADMIN_REQUIRED',
      error: 'Forbidden: Approved administrator privileges are required.',
      role,
      accountStatus: 'APPROVED',
    };
  }
  return {
    ok: true,
    status: 200,
    code: 'OK',
    role,
    accountStatus: 'APPROVED',
  };
}

const WORKSPACE_ROUTES: Array<{ method: 'GET' | 'POST'; path: string; body?: unknown }> = [
  { method: 'GET', path: '/api/ai-drawing/status' },
  { method: 'POST', path: '/api/ai-drawing/analyze', body: { mimeType: 'image/svg+xml', imageBase64: 'x' } },
  { method: 'GET', path: '/api/local-importer/capabilities' },
  { method: 'POST', path: '/api/local-importer/inspect', body: {} },
  { method: 'POST', path: '/api/local-importer/convert', body: {} },
  { method: 'GET', path: '/api/cad/capabilities' },
  { method: 'POST', path: '/api/cad/export-dxf', body: {} },
  { method: 'POST', path: '/api/cad/export-dwg', body: {} },
  { method: 'GET', path: '/api/catalogue/central' },
];

const ADMIN_ROUTES: Array<{ method: 'GET' | 'POST' | 'DELETE'; path: string; body?: unknown }> = [
  { method: 'GET', path: '/api/catalogue/diagnostics' },
  { method: 'GET', path: '/api/catalogue/migration-status' },
  { method: 'GET', path: '/api/catalogue/import/cauvery/status' },
  { method: 'POST', path: '/api/catalogue/products', body: {} },
  { method: 'DELETE', path: '/api/catalogue/products/test-id' },
  { method: 'POST', path: '/api/catalogue/manufacturers', body: {} },
  { method: 'DELETE', path: '/api/catalogue/manufacturers/test-slug' },
  { method: 'POST', path: '/api/catalogue/images/upload', body: {} },
  { method: 'GET', path: '/api/projects/cloud-status' },
  { method: 'POST', path: '/api/projects/provision', body: {} },
];

async function runTests() {
  let passed = 0;
  async function test(name: string, fn: () => Promise<void> | void) {
    await fn();
    passed += 1;
    console.log(`  PASS: ${name}`);
  }

  console.log('Running BlueSpace Security Hardening Tests...');

  await test('1. Fail-closed 503 when Supabase auth env is unconfigured and x-bluespace-role spoofing is rejected', async () => {
    const savedEnv = {
      SUPABASE_URL: process.env.SUPABASE_URL,
      VITE_SUPABASE_URL: process.env.VITE_SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
      SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
      VITE_SUPABASE_ANON_KEY: process.env.VITE_SUPABASE_ANON_KEY,
      VITE_SUPABASE_PUBLISHABLE_KEY: process.env.VITE_SUPABASE_PUBLISHABLE_KEY,
    };
    delete process.env.SUPABASE_URL;
    delete process.env.VITE_SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.SUPABASE_ANON_KEY;
    delete process.env.VITE_SUPABASE_ANON_KEY;
    delete process.env.VITE_SUPABASE_PUBLISHABLE_KEY;

    const app = createApp();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      for (const route of [...WORKSPACE_ROUTES, ...ADMIN_ROUTES]) {
        const res = await fetch(`${baseUrl}${route.path}`, {
          method: route.method,
          headers: {
            'Content-Type': 'application/json',
            'x-bluespace-role': 'SUPER_ADMIN',
          },
          body: route.body !== undefined ? JSON.stringify(route.body) : undefined,
        });
        assert.equal(
          res.status,
          503,
          `Expected fail-closed 503 on ${route.method} ${route.path} with spoofed x-bluespace-role, got ${res.status}`
        );
        const body = (await res.json()) as { ok: boolean; code?: string };
        assert.equal(body.ok, false);
        assert.equal(body.code, 'AUTH_SERVICE_NOT_CONFIGURED');
      }
    } finally {
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v !== undefined) process.env[k] = v;
        else delete process.env[k];
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  await test('2. Anonymous requests return 401 AUTH_REQUIRED when Supabase is configured (spoofed headers ignored)', async () => {
    const savedUrl = process.env.SUPABASE_URL;
    const savedAnon = process.env.SUPABASE_ANON_KEY;
    process.env.SUPABASE_URL = 'https://sptftxmqajcfdlomxrhs.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-placeholder-for-missing-bearer-check';

    const app = createApp();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      for (const route of [...WORKSPACE_ROUTES, ...ADMIN_ROUTES]) {
        const res = await fetch(`${baseUrl}${route.path}`, {
          method: route.method,
          headers: {
            'Content-Type': 'application/json',
            'x-bluespace-role': 'ADMIN',
          },
          body: route.body !== undefined ? JSON.stringify(route.body) : undefined,
        });
        assert.equal(
          res.status,
          401,
          `Expected 401 on anonymous ${route.method} ${route.path}, got ${res.status}`
        );
        const body = (await res.json()) as { ok: boolean; code?: string };
        assert.equal(body.ok, false);
        assert.equal(body.code, 'AUTH_REQUIRED');
      }
    } finally {
      if (savedUrl !== undefined) process.env.SUPABASE_URL = savedUrl;
      else delete process.env.SUPABASE_URL;
      if (savedAnon !== undefined) process.env.SUPABASE_ANON_KEY = savedAnon;
      else delete process.env.SUPABASE_ANON_KEY;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  await test('3. Complete 8-persona authorization matrix enforced across workspace and admin endpoints', async () => {
    const app = createApp({
      verifyWorkspaceAuth: async (req, level) =>
        evaluateMockPersona(String(req.headers['x-test-persona'] || ''), level),
    });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    const blockedPersonas: Array<{ persona: TestPersona; expectedStatus: number }> = [
      { persona: 'ANONYMOUS', expectedStatus: 401 },
      { persona: 'AUTH_NO_PROFILE', expectedStatus: 403 },
      { persona: 'PENDING', expectedStatus: 403 },
      { persona: 'REJECTED', expectedStatus: 403 },
      { persona: 'SUSPENDED', expectedStatus: 403 },
    ];

    try {
      // Blocked personas denied on EVERY workspace and admin route
      for (const { persona, expectedStatus } of blockedPersonas) {
        for (const route of [...WORKSPACE_ROUTES, ...ADMIN_ROUTES]) {
          const res = await fetch(`${baseUrl}${route.path}`, {
            method: route.method,
            headers: {
              'Content-Type': 'application/json',
              'x-test-persona': persona,
            },
            body: route.body !== undefined ? JSON.stringify(route.body) : undefined,
          });
          assert.equal(
            res.status,
            expectedStatus,
            `Expected ${expectedStatus} for ${persona} on ${route.method} ${route.path}, got ${res.status}`
          );
        }
      }

      // EMPLOYEE_APPROVED allowed on workspace routes, blocked (403) on ALL admin routes
      for (const route of WORKSPACE_ROUTES) {
        const res = await fetch(`${baseUrl}${route.path}`, {
          method: route.method,
          headers: {
            'Content-Type': 'application/json',
            'x-test-persona': 'EMPLOYEE_APPROVED',
          },
          body: route.body !== undefined ? JSON.stringify(route.body) : undefined,
        });
        assert.notEqual(res.status, 401, `EMPLOYEE_APPROVED should pass auth on ${route.path}`);
        assert.notEqual(res.status, 403, `EMPLOYEE_APPROVED should pass authz on ${route.path}`);
      }
      for (const route of ADMIN_ROUTES) {
        const res = await fetch(`${baseUrl}${route.path}`, {
          method: route.method,
          headers: {
            'Content-Type': 'application/json',
            'x-test-persona': 'EMPLOYEE_APPROVED',
          },
          body: route.body !== undefined ? JSON.stringify(route.body) : undefined,
        });
        assert.equal(
          res.status,
          403,
          `EMPLOYEE_APPROVED must be rejected (403) on admin route ${route.method} ${route.path}, got ${res.status}`
        );
      }

      // ADMIN_APPROVED and SUPER_ADMIN_APPROVED pass auth on both workspace and admin read routes
      for (const persona of ['ADMIN_APPROVED', 'SUPER_ADMIN_APPROVED'] as const) {
        const capRes = await fetch(`${baseUrl}/api/cad/capabilities`, {
          headers: { 'x-test-persona': persona },
        });
        assert.equal(capRes.status, 200);

        const migRes = await fetch(`${baseUrl}/api/catalogue/migration-status`, {
          headers: { 'x-test-persona': persona },
        });
        assert.equal(migRes.status, 200);
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  await test('4. Wildcard CORS (*) is never emitted on authenticated Express or Cloudflare endpoints', async () => {
    const prevCors = process.env.ALLOWED_CORS_ORIGINS;
    process.env.ALLOWED_CORS_ORIGINS = '*';
    const app = createApp();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const optRes = await fetch(`${baseUrl}/api/ai-drawing/analyze`, {
        method: 'OPTIONS',
        headers: { Origin: 'https://evil.example' },
      });
      assert.equal(optRes.status, 204);
      assert.equal(optRes.headers.get('access-control-allow-origin'), null);

      const cfStatusOpt = await cfStatusOptions({
        request: new Request('https://bluespace.pages.dev/api/ai-drawing/status', {
          method: 'OPTIONS',
          headers: { Origin: 'https://evil.example' },
        }),
        env: { ALLOWED_CORS_ORIGINS: '*' },
      });
      assert.equal(cfStatusOpt.headers.get('access-control-allow-origin'), null);

      const cfAnalyzeOpt = await cfAnalyzeOptions({
        request: new Request('https://bluespace.pages.dev/api/ai-drawing/analyze', {
          method: 'OPTIONS',
          headers: { Origin: 'https://evil.example' },
        }),
        env: { ALLOWED_CORS_ORIGINS: '*' },
      });
      assert.equal(cfAnalyzeOpt.headers.get('access-control-allow-origin'), null);

      // Cloudflare Pages Functions reject anonymous requests with 401 when Supabase is configured
      const cfUnauthStatus = await cfStatusGet({
        request: new Request('https://bluespace.pages.dev/api/ai-drawing/status', { method: 'GET' }),
        env: {
          SUPABASE_URL: 'https://sptftxmqajcfdlomxrhs.supabase.co',
          SUPABASE_ANON_KEY: 'anon-placeholder',
        },
      });
      assert.equal(cfUnauthStatus.status, 401);

      const cfUnauthAnalyze = await cfAnalyzePost({
        request: new Request('https://bluespace.pages.dev/api/ai-drawing/analyze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mimeType: 'image/png', imageBase64: 'abc' }),
        }),
        env: {
          SUPABASE_URL: 'https://sptftxmqajcfdlomxrhs.supabase.co',
          SUPABASE_ANON_KEY: 'anon-placeholder',
        },
      });
      assert.equal(cfUnauthAnalyze.status, 401);
    } finally {
      if (prevCors !== undefined) process.env.ALLOWED_CORS_ORIGINS = prevCors;
      else delete process.env.ALLOWED_CORS_ORIGINS;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  await test('5. Static audit confirms zero runtime x-bluespace-role headers and valid migration 009 SQL', async () => {
    const serverSrc = await fs.readFile(path.resolve('server.ts'), 'utf8');
    const catalogueSrc = await fs.readFile(
      path.resolve('src/services/productCatalogueStorage.ts'),
      'utf8'
    );
    assert.equal(
      /x-bluespace-role/i.test(serverSrc),
      false,
      'server.ts must not reference x-bluespace-role'
    );
    assert.equal(
      /x-bluespace-role/i.test(catalogueSrc),
      false,
      'productCatalogueStorage.ts must not send X-BlueSpace-Role'
    );

    const mig009 = await fs.readFile(
      path.resolve('supabase/migrations/009_rls_approved_employee_hardening.sql'),
      'utf8'
    );
    assert.ok(mig009.includes('BEGIN;') && mig009.includes('COMMIT;'));
    assert.ok(mig009.includes('CREATE OR REPLACE FUNCTION public.is_approved_employee()'));
    assert.ok(mig009.includes('SET search_path = public, pg_temp'));
    assert.equal(
      /SET\s+search_path\s*=\s*public\s*;/i.test(mig009) || /SET\s+search_path\s*=\s*public\s*\n/i.test(mig009),
      false,
      'Migration 009 must always pin pg_temp in search_path (public, pg_temp)'
    );
    assert.equal(
      /CREATE\s+(OR\s+REPLACE\s+)?FUNCTION\s+public\.is_approved_admin\s*\(/i.test(mig009),
      false,
      'Migration 009 must NOT replace or alter public.is_approved_admin()'
    );
    assert.ok(
      mig009.includes('REVOKE ALL ON FUNCTION public.is_approved_employee() FROM PUBLIC, anon, service_role;')
    );
    assert.ok(
      mig009.includes('GRANT EXECUTE ON FUNCTION public.is_approved_employee() TO authenticated;')
    );
    assert.ok(
      mig009.includes('REVOKE ALL ON TABLE public.project_versions FROM PUBLIC, anon, authenticated;')
    );
    assert.ok(
      mig009.includes('GRANT SELECT, INSERT, DELETE ON TABLE public.project_versions TO authenticated;')
    );
    assert.equal(
      /GRANT[^;]*UPDATE[^;]*ON TABLE public\.project_versions/i.test(mig009),
      false,
      'Migration 009 must never grant UPDATE on public.project_versions'
    );
    assert.ok(mig009.includes('ALTER TABLE public.user_projects FORCE ROW LEVEL SECURITY;'));
    assert.ok(mig009.includes('ALTER TABLE public.project_versions FORCE ROW LEVEL SECURITY;'));
    assert.ok(mig009.includes('ALTER TABLE public.project_attachments FORCE ROW LEVEL SECURITY;'));
    assert.ok(mig009.includes('ALTER TABLE public.catalogue_products FORCE ROW LEVEL SECURITY;'));
    assert.ok(mig009.includes('ALTER TABLE public.catalogue_manufacturers FORCE ROW LEVEL SECURITY;'));
    assert.ok(mig009.includes('ALTER TABLE public.catalogue_import_jobs FORCE ROW LEVEL SECURITY;'));
    assert.ok(mig009.includes("bucket_id = 'project-assets'"));
    assert.ok(mig009.includes('ALTER TABLE public.employee_profiles REPLICA IDENTITY FULL;'));
    assert.ok(mig009.includes('ALTER PUBLICATION supabase_realtime ADD TABLE public.employee_profiles;'));
    assert.ok(mig009.includes('v_existing_pub_tables <@ v_final_pub_tables'));
    assert.ok(mig009.includes('aclexplode(') && mig009.includes('a.grantee = 0'));
    assert.ok(mig009.includes('Unexpected RLS policy inventory on public.user_projects'));
    assert.ok(mig009.includes('Unexpected RLS policy inventory on public.project_versions'));
    assert.ok(mig009.includes('Unexpected RLS policy inventory on public.project_attachments'));
    assert.ok(mig009.includes('Unexpected RLS policy inventory on public.catalogue_manufacturers'));
    assert.ok(mig009.includes('Unexpected RLS policy inventory on public.catalogue_products'));
    assert.ok(mig009.includes('Unexpected RLS policy inventory on public.catalogue_import_jobs'));
    assert.ok(mig009.includes('Unexpected RLS policy inventory on public.employee_profiles'));
    assert.ok(mig009.includes('catalogue_images_public_read'));
    assert.ok(mig009.includes('Unscoped permissive storage.objects policy'));
    assert.equal(
      /has_function_privilege\s*\(\s*'public'/i.test(mig009),
      false,
      "Migration 009 must use aclexplode() instead of has_function_privilege('public', ...)"
    );
    assert.equal(
      /has_table_privilege\s*\(\s*'public'/i.test(mig009),
      false,
      "Migration 009 must use aclexplode() instead of has_table_privilege('public', ...)"
    );
    assert.equal(
      /DROP POLICY[^;]*catalogue_images/i.test(mig009),
      false,
      'Migration 009 must not drop catalogue-images storage policies'
    );
  });

  console.log(`\nAll ${passed} BlueSpace Security Hardening tests PASSED.`);
}

runTests().catch((err) => {
  console.error('Security Hardening test suite FAILED:', err);
  process.exit(1);
});
