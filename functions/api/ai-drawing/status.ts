/**
 * Cloudflare Pages Function: GET /api/ai-drawing/status
 * Eliminates static-asset HTML fallback / HTTP 405 errors on Cloudflare Pages deployments.
 * Supports either:
 *  - Direct Vision AI credentials stored as Cloudflare Pages Secrets (GEMINI_API_KEY or KIMI_API_KEY / MOONSHOT_API_KEY)
 *  - Secure HTTPS proxy to AI_BACKEND_ORIGIN when running a separate Blue Space Express backend.
 */

interface CfEnv {
  GEMINI_API_KEY?: string;
  KIMI_API_KEY?: string;
  MOONSHOT_API_KEY?: string;
  KIMI_VISION_MODEL?: string;
  KIMI_API_BASE_URL?: string;
  AI_DRAWING_PROVIDER?: string;
  AI_BACKEND_ORIGIN?: string;
  ALLOWED_CORS_ORIGINS?: string;
  SUPABASE_URL?: string;
  VITE_SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  SUPABASE_ANON_KEY?: string;
  VITE_SUPABASE_ANON_KEY?: string;
  VITE_SUPABASE_PUBLISHABLE_KEY?: string;
}

export interface EdgeAuthResult {
  ok: boolean;
  status: number;
  code: string;
  error?: string;
}

interface CfPagesContext {
  request: Request;
  env: CfEnv;
  /** Optional auth verifier override strictly for isolated unit tests. */
  verifyEdgeAuth?: (request: Request, env: CfEnv) => Promise<EdgeAuthResult>;
}

const DEFAULT_GEMINI_MODEL = 'gemini-4-hydrogen';
const DEFAULT_KIMI_MODEL = 'moonshot-v1-32k-vision-preview';
const DEFAULT_KIMI_BASE_URL = 'https://api.moonshot.ai/v1';

function isSafeHttpsOrigin(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      /^169\.254\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function buildCorsHeaders(request: Request, env: CfEnv): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization',
  };
  const origin = request.headers.get('Origin')?.trim() || '';
  if (!origin) return headers;

  const allowList = (env.ALLOWED_CORS_ORIGINS || '').trim();
  const reqOrigin = new URL(request.url).origin;
  const allowed = new Set(
    allowList
      .split(',')
      .map((s) => s.trim())
      .filter((s) => Boolean(s) && s !== '*')
  );
  allowed.add(reqOrigin);
  if (allowed.has(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Vary'] = 'Origin';
  }
  return headers;
}

async function verifyApprovedEdgeUser(request: Request, env: CfEnv): Promise<EdgeAuthResult> {
  const supabaseUrl = (env.SUPABASE_URL || env.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const serviceRoleKey = (env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const anonKey = (
    env.SUPABASE_ANON_KEY ||
    env.VITE_SUPABASE_ANON_KEY ||
    env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    ''
  ).trim();
  const apiKey = serviceRoleKey || anonKey;

  if (!supabaseUrl || !isSafeHttpsOrigin(supabaseUrl) || !apiKey) {
    return {
      ok: false,
      status: 503,
      code: 'AUTH_SERVICE_NOT_CONFIGURED',
      error: 'Server-side Supabase authentication is not configured for AI Drawing status.',
    };
  }

  const authHeader = (request.headers.get('Authorization') || '').trim();
  const token = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_REQUIRED',
      error: 'Authentication bearer token is required.',
    };
  }

  try {
    const userRes = await fetch(`${supabaseUrl}/auth/v1/user`, {
      method: 'GET',
      headers: {
        apikey: apiKey,
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
    });
    if (!userRes.ok) {
      return {
        ok: false,
        status: 401,
        code: 'INVALID_SESSION',
        error: 'Invalid or expired authentication session.',
      };
    }
    const userJson = (await userRes.json()) as { id?: string };
    const userId = typeof userJson?.id === 'string' ? userJson.id.trim() : '';
    if (!userId) {
      return {
        ok: false,
        status: 401,
        code: 'INVALID_SESSION',
        error: 'Invalid or expired authentication session.',
      };
    }

    const profRes = await fetch(
      `${supabaseUrl}/rest/v1/employee_profiles?select=auth_user_id,role,account_status&auth_user_id=eq.${encodeURIComponent(userId)}&limit=1`,
      {
        method: 'GET',
        headers: {
          apikey: apiKey,
          Authorization: `Bearer ${serviceRoleKey ? serviceRoleKey : token}`,
          Accept: 'application/json',
        },
      }
    );
    if (!profRes.ok) {
      return {
        ok: false,
        status: 503,
        code: 'PROFILE_VERIFICATION_FAILED',
        error: 'Unable to verify employee authorization profile.',
      };
    }
    const rows = (await profRes.json()) as Array<{
      auth_user_id?: string;
      role?: string;
      account_status?: string;
    }>;
    const profile = Array.isArray(rows) ? rows[0] : null;
    if (!profile || profile.auth_user_id !== userId) {
      return {
        ok: false,
        status: 403,
        code: 'PROFILE_MISSING',
        error: 'Forbidden: No employee profile is linked to this account.',
      };
    }
    const role = typeof profile.role === 'string' ? profile.role.trim().toUpperCase() : '';
    const status =
      typeof profile.account_status === 'string' ? profile.account_status.trim().toUpperCase() : '';
    if (
      (role !== 'SUPER_ADMIN' && role !== 'ADMIN' && role !== 'EMPLOYEE') ||
      status !== 'APPROVED'
    ) {
      return {
        ok: false,
        status: 403,
        code: 'ACCOUNT_NOT_APPROVED',
        error: 'Forbidden: An approved employee account is required.',
      };
    }
    return { ok: true, status: 200, code: 'OK' };
  } catch {
    return {
      ok: false,
      status: 503,
      code: 'AUTH_VERIFICATION_UNAVAILABLE',
      error: 'Unable to verify authentication session with Supabase.',
    };
  }
}

function jsonResponse(
  body: unknown,
  status: number,
  request: Request,
  env: CfEnv,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...buildCorsHeaders(request, env),
      ...(extraHeaders || {}),
    },
  });
}

function resolveProvider(env: CfEnv) {
  const rawGemini = (env.GEMINI_API_KEY || '').trim();
  const geminiKey = rawGemini && rawGemini !== 'MY_GEMINI_API_KEY' && rawGemini.length >= 10 ? rawGemini : null;
  const rawKimi = (env.KIMI_API_KEY || env.MOONSHOT_API_KEY || '').trim();
  const kimiKey = rawKimi && rawKimi !== 'MY_KIMI_API_KEY' && rawKimi.length >= 10 ? rawKimi : null;
  const kimiModel = (env.KIMI_VISION_MODEL || DEFAULT_KIMI_MODEL).trim() || DEFAULT_KIMI_MODEL;
  const rawKimiBase = (env.KIMI_API_BASE_URL || DEFAULT_KIMI_BASE_URL).trim().replace(/\/+$/, '');
  const kimiBaseUrl = isSafeHttpsOrigin(rawKimiBase) ? rawKimiBase : DEFAULT_KIMI_BASE_URL;

  const availableProviders: Array<'gemini' | 'kimi'> = [];
  if (geminiKey) availableProviders.push('gemini');
  if (kimiKey) availableProviders.push('kimi');

  const preferred = (env.AI_DRAWING_PROVIDER || 'auto').trim().toLowerCase();
  if (preferred === 'kimi') {
    return {
      configured: Boolean(kimiKey),
      provider: kimiKey ? ('kimi' as const) : ('none' as const),
      availableProviders,
      model: kimiModel,
      geminiKey,
      kimiKey,
      kimiBaseUrl,
    };
  }
  if (preferred === 'gemini') {
    return {
      configured: Boolean(geminiKey),
      provider: geminiKey ? ('gemini' as const) : ('none' as const),
      availableProviders,
      model: DEFAULT_GEMINI_MODEL,
      geminiKey,
      kimiKey,
      kimiBaseUrl,
    };
  }
  if (geminiKey) {
    return {
      configured: true,
      provider: 'gemini' as const,
      availableProviders,
      model: DEFAULT_GEMINI_MODEL,
      geminiKey,
      kimiKey,
      kimiBaseUrl,
    };
  }
  if (kimiKey) {
    return {
      configured: true,
      provider: 'kimi' as const,
      availableProviders,
      model: kimiModel,
      geminiKey,
      kimiKey,
      kimiBaseUrl,
    };
  }
  return {
    configured: false,
    provider: 'none' as const,
    availableProviders,
    model: DEFAULT_GEMINI_MODEL,
    geminiKey: null,
    kimiKey: null,
    kimiBaseUrl,
  };
}

export async function onRequestOptions(context: CfPagesContext): Promise<Response> {
  return new Response(null, {
    status: 204,
    headers: buildCorsHeaders(context.request, context.env),
  });
}

export async function onRequestGet(context: CfPagesContext): Promise<Response> {
  const { request, env } = context;

  const authCheck = await (context.verifyEdgeAuth ?? verifyApprovedEdgeUser)(request, env);
  if (!authCheck.ok) {
    return jsonResponse(
      {
        ok: false,
        configured: false,
        provider: 'none',
        model: DEFAULT_GEMINI_MODEL,
        code: authCheck.code,
        statusCode: authCheck.code,
        error: authCheck.error ?? 'Unauthorized.',
        message: authCheck.error ?? 'Unauthorized.',
      },
      authCheck.status,
      request,
      env
    );
  }

  // Optional secure proxy mode to an external Blue Space Express server
  const rawUpstream = (env.AI_BACKEND_ORIGIN || '').trim().replace(/\/+$/, '');
  if (rawUpstream && isSafeHttpsOrigin(rawUpstream)) {
    try {
      const reqUrl = new URL(request.url);
      const authHeader = request.headers.get('Authorization');
      const upstreamHeaders: Record<string, string> = { Accept: 'application/json' };
      if (authHeader) upstreamHeaders.Authorization = authHeader;
      const upstreamRes = await fetch(`${rawUpstream}/api/ai-drawing/status${reqUrl.search}`, {
        method: 'GET',
        headers: upstreamHeaders,
      });
      const text = await upstreamRes.text();
      return new Response(text, {
        status: upstreamRes.status,
        headers: buildCorsHeaders(request, env),
      });
    } catch {
      return jsonResponse(
        {
          configured: false,
          provider: 'none',
          model: DEFAULT_GEMINI_MODEL,
          statusCode: 'AI_BACKEND_UNREACHABLE',
          message: 'Configured AI_BACKEND_ORIGIN upstream server could not be reached.',
        },
        502,
        request,
        env
      );
    }
  }

  const resolved = resolveProvider(env);
  const reqUrl = new URL(request.url);
  const shouldVerify = reqUrl.searchParams.get('verify') === 'true' || reqUrl.searchParams.get('verify') === '1';

  if (shouldVerify) {
    if (!resolved.configured || resolved.provider === 'none') {
      return jsonResponse(
        {
          configured: false,
          provider: 'none',
          availableProviders: resolved.availableProviders,
          model: resolved.model,
          statusCode: 'AI_NOT_CONFIGURED',
          verified: true,
          message:
            'No server Vision AI API key is configured in Cloudflare Pages Secrets. Set GEMINI_API_KEY or KIMI_API_KEY to enable automatic AI drawing analysis.',
        },
        503,
        request,
        env
      );
    }
    try {
      const probeRes =
        resolved.provider === 'kimi' && resolved.kimiKey
          ? await fetch(`${resolved.kimiBaseUrl}/models`, {
              method: 'GET',
              headers: {
                Authorization: `Bearer ${resolved.kimiKey}`,
                Accept: 'application/json',
              },
            })
          : await fetch(
              `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(DEFAULT_GEMINI_MODEL)}`,
              {
                method: 'GET',
                headers: {
                  'x-goog-api-key': resolved.geminiKey || '',
                  'User-Agent': 'aistudio-build',
                  Accept: 'application/json',
                },
              }
            );
      if (probeRes.ok) {
        return jsonResponse(
          {
            configured: true,
            provider: resolved.provider,
            availableProviders: resolved.availableProviders,
            model: resolved.model,
            statusCode: 'READY',
            verified: true,
            message: `${resolved.provider === 'kimi' ? 'Kimi' : 'Gemini'} Vision AI (${resolved.model}) verified and ready.`,
          },
          200,
          request,
          env
        );
      }
      const statusCode =
        probeRes.status === 401 || probeRes.status === 400
          ? 'AI_AUTH_FAILED'
          : probeRes.status === 403
            ? 'AI_PERMISSION_DENIED'
            : 'AI_PROVIDER_ERROR';
      return jsonResponse(
        {
          configured: false,
          provider: resolved.provider,
          availableProviders: resolved.availableProviders,
          model: resolved.model,
          statusCode,
          verified: true,
          message: `Vision AI provider verification failed with HTTP ${probeRes.status}. Check your API key in Cloudflare Pages Secrets.`,
        },
        probeRes.status === 401 || probeRes.status === 400 ? 401 : probeRes.status === 403 ? 403 : 502,
        request,
        env
      );
    } catch {
      return jsonResponse(
        {
          configured: false,
          provider: resolved.provider,
          availableProviders: resolved.availableProviders,
          model: resolved.model,
          statusCode: 'AI_PROVIDER_ERROR',
          verified: true,
          message: 'Could not reach upstream Vision AI provider during verification.',
        },
        502,
        request,
        env
      );
    }
  }

  return jsonResponse(
    {
      configured: resolved.configured,
      provider: resolved.provider,
      availableProviders: resolved.availableProviders,
      model: resolved.model,
      statusCode: resolved.configured ? 'READY' : 'AI_NOT_CONFIGURED',
      message: resolved.configured
        ? resolved.provider === 'kimi'
          ? `Kimi Vision AI (${resolved.model}) is configured and ready.`
          : 'Vision AI analysis is configured and ready.'
        : 'Server Vision AI key (GEMINI_API_KEY or KIMI_API_KEY) is not configured in Cloudflare Pages Secrets. Configure a server secret to enable automatic AI drawing analysis.',
    },
    200,
    request,
    env
  );
}

export async function onRequest(context: CfPagesContext): Promise<Response> {
  return jsonResponse(
    {
      ok: false,
      code: 'AI_METHOD_NOT_ALLOWED',
      error: `HTTP ${context.request.method} is not allowed on /api/ai-drawing/status. Use GET.`,
    },
    405,
    context.request,
    context.env,
    { Allow: 'GET, OPTIONS' }
  );
}
