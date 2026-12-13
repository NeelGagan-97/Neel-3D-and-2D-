import { verifyWorkerAccess, type WorkerAuthEnv } from '../../../src/worker/auth';

interface PagesContext {
  request: Request;
  env: WorkerAuthEnv;
}

/**
 * GET /api/worker/session
 *
 * A small authenticated vertical slice for the Cloudflare Pages runtime.
 * Returns only the caller's verified identity and server-read role; never
 * returns Supabase keys, tokens, or profile contact details.
 */
export async function onRequestGet(context: PagesContext): Promise<Response> {
  const result = await verifyWorkerAccess(context.request, context.env, 'approved_user');

  if (!result.ok) {
    return Response.json(
      { ok: false, code: result.code, error: result.error },
      { status: result.status, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  return Response.json(
    {
      ok: true,
      user: {
        id: result.userId,
        profileId: result.profileId,
        role: result.role,
        isAdmin: result.isAdmin,
        isSuperAdmin: result.isSuperAdmin,
      },
    },
    {
      status: 200,
      headers: {
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    }
  );
}
