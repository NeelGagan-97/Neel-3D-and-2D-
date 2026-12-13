import { createClient } from '@supabase/supabase-js';
import {
  handleAdminDeleteEmployee,
  handleAdminUpdateEmployee,
} from '../../../../src/server/adminEmployeeManagement';
import { verifyWorkerAccess, type WorkerAuthEnv } from '../../../../src/worker/auth';

interface PagesContext {
  request: Request;
  env: WorkerAuthEnv;
  params: { profileId?: string };
}

function json(body: unknown, status: number): Response {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}

function serverClient(env: WorkerAuthEnv) {
  return createClient(env.SUPABASE_URL!, env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function authorize(context: PagesContext) {
  const auth = await verifyWorkerAccess(context.request, context.env, 'strict_admin');
  if (!auth.ok) return { response: json({ ok: false, code: auth.code, error: auth.error }, auth.status) };
  return { auth, sb: serverClient(context.env) };
}

async function readJson(request: Request): Promise<unknown> {
  const contentLength = Number(request.headers.get('content-length') || '0');
  if (contentLength > 64 * 1024) throw new Error('Request body exceeds 64 KB.');
  const text = await request.text();
  if (text.length > 64 * 1024) throw new Error('Request body exceeds 64 KB.');
  return JSON.parse(text);
}

/** PATCH /api/admin/employees/:profileId — preserves existing employee edit/password behavior. */
export async function onRequestPatch(context: PagesContext): Promise<Response> {
  const gate = await authorize(context);
  if ('response' in gate) return gate.response;
  let body: unknown;
  try { body = await readJson(context.request); }
  catch (error) { return json({ ok: false, code: 'INVALID_PAYLOAD', error: error instanceof Error ? error.message : 'Invalid JSON body.' }, 400); }

  const result = await handleAdminUpdateEmployee(
    gate.sb,
    gate.auth.userId!,
    context.params.profileId || '',
    body,
    gate.auth.role
  );
  return json(result.ok ? { ok: true, data: result.data } : {
    ok: false, code: result.code, error: result.error, fieldErrors: result.fieldErrors,
  }, result.status);
}

/** DELETE /api/admin/employees/:profileId — preserves self-delete and Super Admin protections. */
export async function onRequestDelete(context: PagesContext): Promise<Response> {
  const gate = await authorize(context);
  if ('response' in gate) return gate.response;
  const result = await handleAdminDeleteEmployee(
    gate.sb,
    gate.auth.userId!,
    context.params.profileId || '',
    gate.auth.role
  );
  return json(result.ok ? { ok: true, data: result.data } : {
    ok: false, code: result.code, error: result.error,
  }, result.status);
}
