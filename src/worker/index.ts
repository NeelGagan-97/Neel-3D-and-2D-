import type { WorkerAuthEnv } from './auth';
import { handleAdminEmployeeDelete } from './employeeDeletion';

interface BlueSpaceWorkerEnv extends WorkerAuthEnv {
  ASSETS: { fetch(request: Request): Promise<Response> };
}

export default {
  async fetch(request: Request, env: BlueSpaceWorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    const match = url.pathname.match(/^\/api\/admin\/employees\/([^/]+)$/);
    if (match && request.method === 'DELETE') {
      let id: string;
      try { id = decodeURIComponent(match[1]); }
      catch {
        return Response.json({ ok: false, code: 'INVALID_PROFILE_ID', error: 'Invalid employee profile ID.' }, {
          status: 400, headers: { 'Cache-Control': 'no-store' },
        });
      }
      return handleAdminEmployeeDelete(request, env, id);
    }
    return env.ASSETS.fetch(request);
  },
};
