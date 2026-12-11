/**
 * Cloudflare Pages Function: POST /api/ai-drawing/analyze
 * Eliminates HTTP 405 Method Not Allowed on Cloudflare Pages static deployments.
 * Supports direct Vision AI calls (Gemini 4 Hydrogen / Gemini 3.1 Flash Lite or Kimi Vision)
 * using Cloudflare Pages Secrets, OR secure HTTPS proxy forwarding to AI_BACKEND_ORIGIN.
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
const FALLBACK_GEMINI_MODEL = 'gemini-3.1-flash-lite';
const DEFAULT_KIMI_MODEL = 'moonshot-v1-32k-vision-preview';
const DEFAULT_KIMI_BASE_URL = 'https://api.moonshot.ai/v1';
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_SAMPLE_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_SYMBOLS = 80;
const MAX_SAMPLES = 12;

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
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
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
      error: 'Server-side Supabase authentication is not configured for AI Drawing analysis.',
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

function sanitizeText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').trim().slice(0, maxLen);
}

function isAllowedRasterMime(mime: unknown): mime is 'image/png' | 'image/jpeg' {
  return mime === 'image/png' || mime === 'image/jpeg';
}

function validateBase64RasterEdge(
  base64: unknown,
  mimeType: 'image/png' | 'image/jpeg',
  maxBytes: number
): { valid: true; cleanBase64: string } | { valid: false; error: string } {
  if (typeof base64 !== 'string' || base64.length < 32) {
    return { valid: false, error: 'Missing or invalid base64 image payload.' };
  }
  const clean = base64.replace(/^data:image\/(?:png|jpeg);base64,/i, '').replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/=]+$/.test(clean)) {
    return { valid: false, error: 'Image payload contains invalid base64 characters.' };
  }
  const approxBytes = Math.floor((clean.length * 3) / 4);
  if (approxBytes > maxBytes) {
    return {
      valid: false,
      error: `Image payload exceeds maximum allowed size of ${Math.round(maxBytes / (1024 * 1024))} MB.`,
    };
  }
  try {
    const sample = atob(clean.slice(0, 16));
    const bytes = Array.from(sample, (c) => c.charCodeAt(0));
    if (mimeType === 'image/png') {
      if (!(bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47)) {
        return { valid: false, error: 'Uploaded PNG image header does not match PNG signature.' };
      }
    } else if (!(bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)) {
      return { valid: false, error: 'Uploaded JPEG image header does not match JPEG signature.' };
    }
  } catch {
    return { valid: false, error: 'Image base64 could not be decoded.' };
  }
  return { valid: true, cleanBase64: clean };
}

function extractJsonObject(rawText: string): unknown {
  const trimmed = rawText.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced && fenced[1]) {
      return JSON.parse(fenced[1].trim());
    }
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(trimmed.slice(start, end + 1));
    }
    throw new Error('Malformed JSON');
  }
}

function buildEdgePrompt(
  metadata: {
    projectName: string;
    drawingType: string;
    measurementUnit: string;
    scaleLabel: string;
    notes: string;
  },
  symbols: Array<{ id: string; name: string; code: string; domain: string; description: string; visualNotes: string }>
): string {
  const symbolCatalogText =
    symbols.length > 0
      ? symbols
          .map(
            (s, i) =>
              `${i + 1}. id="${s.id}" | code="${s.code}" | name="${s.name}" | domain="${s.domain}"` +
              (s.description ? ` | desc="${s.description}"` : '') +
              (s.visualNotes ? ` | notes="${s.visualNotes}"` : '')
          )
          .join('\n')
      : '(No custom symbols provided — detect architectural geometry, legend entries, and visible electrical symbols honestly.)';

  return [
    'You are an architectural & electrical CAD drawing reconstruction assistant.',
    'Extract ONLY what is genuinely visible in the provided technical drawing. Use normalized coordinates [0.0, 1.0] (origin top-left).',
    '',
    `Project Name: ${metadata.projectName || 'Untitled Drawing'}`,
    `Drawing Type: ${metadata.drawingType}`,
    `Measurement Unit: ${metadata.measurementUnit}`,
    `Scale: ${metadata.scaleLabel || 'Not specified'}`,
    metadata.notes ? `Notes: ${metadata.notes}` : '',
    '',
    'USER-DEFINED SYMBOL LIBRARY:',
    symbolCatalogText,
    '',
    'Return strictly valid JSON with keys: summary (string), warnings (string[]), titleBlock (object), legendEntries (array), walls (array of {x1,y1,x2,y2,wallKind,isCurvedSegment?,confidence,note?}), rooms (array of {name,roomType,x,y,width,height,polygon?,confidence,note?}), openings (array of {kind:"door"|"window",x,y,widthNorm,rotationDeg,confidence,note?}), columns (array), staircases (array), furniture (array), symbols (array of {symbolMappingId?,symbolName,symbolCode,domain,x,y,rotationDeg,confidence,note?}), wiringPaths (array), dimensions (array of {x1,y1,x2,y2,labelText,confidence}), textLabels (array of {text,x,y,kind,confidence}).',
    'Never fabricate missing dimensions, rooms, or symbols. Assign realistic confidence in [0.0, 1.0] and exclude title block/sheet border lines from walls.',
  ]
    .filter(Boolean)
    .join('\n');
}

export async function onRequestOptions(context: CfPagesContext): Promise<Response> {
  return new Response(null, {
    status: 204,
    headers: buildCorsHeaders(context.request, context.env),
  });
}

export async function onRequestPost(context: CfPagesContext): Promise<Response> {
  const { request, env } = context;

  const authCheck = await (context.verifyEdgeAuth ?? verifyApprovedEdgeUser)(request, env);
  if (!authCheck.ok) {
    return jsonResponse(
      {
        ok: false,
        code: authCheck.code,
        error: authCheck.error ?? 'Unauthorized.',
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
      const bodyText = await request.text();
      const authHeader = request.headers.get('Authorization');
      const upstreamHeaders: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      };
      if (authHeader) upstreamHeaders.Authorization = authHeader;
      const upstreamRes = await fetch(`${rawUpstream}/api/ai-drawing/analyze`, {
        method: 'POST',
        headers: upstreamHeaders,
        body: bodyText,
      });
      const text = await upstreamRes.text();
      return new Response(text, {
        status: upstreamRes.status,
        headers: buildCorsHeaders(request, env),
      });
    } catch {
      return jsonResponse(
        {
          ok: false,
          code: 'AI_BACKEND_UNREACHABLE',
          error: 'Could not reach configured AI_BACKEND_ORIGIN upstream server.',
        },
        502,
        request,
        env
      );
    }
  }

  let body: Record<string, unknown>;
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== 'object') {
      return jsonResponse(
        { ok: false, code: 'INVALID_REQUEST', error: 'Request body must be a JSON object.' },
        400,
        request,
        env
      );
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonResponse(
      { ok: false, code: 'INVALID_REQUEST', error: 'Request body must be valid JSON.' },
      400,
      request,
      env
    );
  }

  const mimeType = body.mimeType;
  if (!isAllowedRasterMime(mimeType)) {
    return jsonResponse(
      {
        ok: false,
        code: 'UNSUPPORTED_IMAGE_TYPE',
        error: 'Only PNG and JPEG prepared drawing images are supported for vision analysis.',
      },
      400,
      request,
      env
    );
  }

  const imgCheck = validateBase64RasterEdge(body.imageBase64, mimeType, MAX_IMAGE_BYTES);
  if (!imgCheck.valid) {
    return jsonResponse(
      { ok: false, code: 'INVALID_IMAGE_PAYLOAD', error: imgCheck.error },
      400,
      request,
      env
    );
  }

  const rawSymbols = Array.isArray(body.symbolDefinitions) ? body.symbolDefinitions : [];
  if (rawSymbols.length > MAX_SYMBOLS) {
    return jsonResponse(
      {
        ok: false,
        code: 'TOO_MANY_SYMBOLS',
        error: `At most ${MAX_SYMBOLS} symbol definitions may be sent in a single analysis request.`,
      },
      400,
      request,
      env
    );
  }

  const rawGemini = (env.GEMINI_API_KEY || '').trim();
  const geminiKey = rawGemini && rawGemini !== 'MY_GEMINI_API_KEY' && rawGemini.length >= 10 ? rawGemini : null;
  const rawKimi = (env.KIMI_API_KEY || env.MOONSHOT_API_KEY || '').trim();
  const kimiKey = rawKimi && rawKimi !== 'MY_KIMI_API_KEY' && rawKimi.length >= 10 ? rawKimi : null;
  const preferred = (env.AI_DRAWING_PROVIDER || 'auto').trim().toLowerCase();

  const useKimi = preferred === 'kimi' ? Boolean(kimiKey) : preferred === 'gemini' ? false : !geminiKey && Boolean(kimiKey);
  const useGemini = preferred === 'gemini' ? Boolean(geminiKey) : preferred === 'kimi' ? false : Boolean(geminiKey);

  if (!useGemini && !useKimi) {
    return jsonResponse(
      {
        ok: false,
        code: 'AI_NOT_CONFIGURED',
        error:
          'Automatic AI drawing analysis requires GEMINI_API_KEY or KIMI_API_KEY to be configured in Cloudflare Pages Secrets.',
      },
      503,
      request,
      env
    );
  }

  const rawMeta = (body.metadata && typeof body.metadata === 'object' ? body.metadata : {}) as Record<string, unknown>;
  const metadata = {
    projectName: sanitizeText(rawMeta.projectName, 120),
    drawingType: sanitizeText(rawMeta.drawingType, 60) || 'Architectural Floor Plan',
    measurementUnit: sanitizeText(rawMeta.measurementUnit, 12) || 'm',
    scaleLabel: sanitizeText(rawMeta.scaleLabel, 40),
    notes: sanitizeText(rawMeta.notes, 500),
  };

  const symbols: Array<{
    id: string;
    name: string;
    code: string;
    domain: string;
    description: string;
    visualNotes: string;
    sampleBase64?: string;
    sampleMime?: 'image/png' | 'image/jpeg';
  }> = [];

  let sampleCount = 0;
  for (const item of rawSymbols) {
    if (!item || typeof item !== 'object') continue;
    const sym = item as Record<string, unknown>;
    const id = sanitizeText(sym.id, 80);
    const name = sanitizeText(sym.name, 80);
    if (!id || !name) continue;
    let sampleBase64: string | undefined;
    let sampleMime: 'image/png' | 'image/jpeg' | undefined;
    if (sampleCount < MAX_SAMPLES && typeof sym.sampleImageBase64 === 'string' && isAllowedRasterMime(sym.sampleMimeType)) {
      const sampleCheck = validateBase64RasterEdge(sym.sampleImageBase64, sym.sampleMimeType, MAX_SAMPLE_IMAGE_BYTES);
      if (sampleCheck.valid) {
        sampleBase64 = sampleCheck.cleanBase64;
        sampleMime = sym.sampleMimeType;
        sampleCount += 1;
      }
    }
    symbols.push({
      id,
      name,
      code: sanitizeText(sym.code, 24) || name.slice(0, 6).toUpperCase(),
      domain: sanitizeText(sym.domain, 30) || 'custom',
      description: sanitizeText(sym.description, 240),
      visualNotes: sanitizeText(sym.visualNotes, 240),
      sampleBase64,
      sampleMime,
    });
  }

  const promptText = buildEdgePrompt(metadata, symbols);

  try {
    if (useKimi && kimiKey) {
      const kimiModel = (env.KIMI_VISION_MODEL || DEFAULT_KIMI_MODEL).trim() || DEFAULT_KIMI_MODEL;
      const rawBase = (env.KIMI_API_BASE_URL || DEFAULT_KIMI_BASE_URL).trim().replace(/\/+$/, '');
      const baseUrl = isSafeHttpsOrigin(rawBase) ? rawBase : DEFAULT_KIMI_BASE_URL;
      const content: Array<Record<string, unknown>> = [
        { type: 'text', text: promptText },
        { type: 'image_url', image_url: { url: `data:${mimeType};base64,${imgCheck.cleanBase64}` } },
      ];
      for (const s of symbols) {
        if (s.sampleBase64 && s.sampleMime) {
          content.push({ type: 'text', text: `Reference symbol id="${s.id}" code="${s.code}" name="${s.name}":` });
          content.push({ type: 'image_url', image_url: { url: `data:${s.sampleMime};base64,${s.sampleBase64}` } });
        }
      }
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${kimiKey}`,
        },
        body: JSON.stringify({
          model: kimiModel,
          temperature: 0.1,
          response_format: { type: 'json_object' },
          messages: [{ role: 'user', content }],
        }),
      });
      if (!res.ok) {
        const code =
          res.status === 401
            ? 'AI_AUTH_FAILED'
            : res.status === 403
              ? 'AI_PERMISSION_DENIED'
              : res.status === 429
                ? 'AI_RATE_LIMITED'
                : res.status === 503
                  ? 'AI_SERVICE_UNAVAILABLE'
                  : 'AI_PROVIDER_ERROR';
        return jsonResponse(
          { ok: false, code, error: `Kimi Vision API returned HTTP ${res.status}.` },
          res.status >= 400 && res.status < 600 ? res.status : 502,
          request,
          env
        );
      }
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const rawText = data.choices?.[0]?.message?.content || '';
      const parsed = extractJsonObject(rawText);
      return jsonResponse(
        {
          ok: true,
          provider: 'kimi',
          model: kimiModel,
          analyzedAt: new Date().toISOString(),
          rawAnalysis: parsed,
        },
        200,
        request,
        env
      );
    }

    // Direct Gemini REST call (edge-compatible, no Node SDK dependencies)
    const parts: Array<Record<string, unknown>> = [
      { text: promptText },
      { inlineData: { mimeType, data: imgCheck.cleanBase64 } },
    ];
    for (const s of symbols) {
      if (s.sampleBase64 && s.sampleMime) {
        parts.push({ text: `Reference symbol id="${s.id}" code="${s.code}" name="${s.name}":` });
        parts.push({ inlineData: { mimeType: s.sampleMime, data: s.sampleBase64 } });
      }
    }

    const modelsToTry = [DEFAULT_GEMINI_MODEL, FALLBACK_GEMINI_MODEL];
    let lastStatus = 502;
    for (const modelName of modelsToTry) {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': geminiKey || '',
            'User-Agent': 'aistudio-build',
          },
          body: JSON.stringify({
            contents: [{ role: 'user', parts }],
            generationConfig: {
              responseMimeType: 'application/json',
            },
          }),
        }
      );

      if (!res.ok) {
        lastStatus = res.status;
        if (res.status === 503 || res.status === 429 || res.status === 500 || res.status === 502) {
          continue;
        }
        const code =
          res.status === 401
            ? 'AI_AUTH_FAILED'
            : res.status === 403
              ? 'AI_PERMISSION_DENIED'
              : 'AI_PROVIDER_ERROR';
        return jsonResponse(
          { ok: false, code, error: `Gemini Vision API returned HTTP ${res.status}.` },
          res.status >= 400 && res.status < 600 ? res.status : 502,
          request,
          env
        );
      }

      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const rawText = data.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
      const parsed = extractJsonObject(rawText);
      return jsonResponse(
        {
          ok: true,
          provider: 'gemini',
          model: modelName,
          analyzedAt: new Date().toISOString(),
          rawAnalysis: parsed,
        },
        200,
        request,
        env
      );
    }

    const code =
      lastStatus === 503 ? 'AI_SERVICE_UNAVAILABLE' : lastStatus === 429 ? 'AI_RATE_LIMITED' : 'AI_PROVIDER_ERROR';
    return jsonResponse(
      { ok: false, code, error: `Vision AI provider failed after retries (HTTP ${lastStatus}).` },
      lastStatus === 503 || lastStatus === 429 ? lastStatus : 502,
      request,
      env
    );
  } catch {
    return jsonResponse(
      {
        ok: false,
        code: 'AI_ANALYSIS_FAILED',
        error: 'Vision AI analysis failed while parsing or contacting the provider. Please retry.',
      },
      502,
      request,
      env
    );
  }
}

export async function onRequest(context: CfPagesContext): Promise<Response> {
  return jsonResponse(
    {
      ok: false,
      code: 'AI_METHOD_NOT_ALLOWED',
      error: `HTTP ${context.request.method} is not allowed on /api/ai-drawing/analyze. Use POST with Content-Type: application/json.`,
    },
    405,
    context.request,
    context.env,
    { Allow: 'POST, OPTIONS' }
  );
}
