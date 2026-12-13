import { createClient } from '@supabase/supabase-js';
import { handleSuperAdminSetEmployeeRole } from '../../../../../src/server/adminEmployeeManagement';
import { verifyWorkerAccess, type WorkerAuthEnv } from '../../../../../src/worker/auth';

interface PagesContext {
  request: Request;
  env: WorkerAuthEnv;
  params: { profileId?: string };
}

export async function onRequestPatch(context: PagesContext): Promise<Response> {
  const auth = await verifyWorkerAccess(context.request, context.env, 'strict_admin');
  if (!auth.ok) {
    return Response.json({ ok: false, code: auth.code, error: auth.error }, {
      status: auth.status, headers: { 'Cache-Control': 'no-store' },
    });
  }
  if (!auth.isSuperAdmin) {
    return Response.json({ ok: false, code: 'SUPER_ADMIN_REQUIRED', error: 'Only the Super Admin can change employee roles.' }, {
      status: 403, headers: { 'Cache-Control': 'no-store' },
    });
  }

  let body: unknown;
  try {
    const text = await context.request.text();
    if (text.length > 16 * 1024) throw new Error('Request body exceeds 16 KB.');
    body = JSON.parse(text);
  } catch {
    return Response.json({ ok: false, code: 'INVALID_PAYLOAD', error: 'A valid JSON request body is required.' }, {
      status: 400, headers: { 'Cache-Control': 'no-store' },
    });
  }

  const sb = createClient(context.env.SUPABASE_URL!, context.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const result = await handleSuperAdminSetEmployeeRole(
    sb,
    auth.userId!,
    auth.role!,
    context.params.profileId || '',
    body
  );
  return Response.json(result.ok ? { ok: true, data: result.data } : {
    ok: false, code: result.code, error: result.error,
  }, { status: result.status, headers: { 'Cache-Control': 'no-store' } });
}
