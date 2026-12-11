import {
  AiDrawingAnalyzeRequest,
  AiDrawingAnalyzeResponse,
  AiDrawingProviderStatus,
} from '../types/aiDrawing';
import { buildAuthenticatedHeaders } from './apiAuthHeaders';

export class AiDrawingApiError extends Error {
  code: string;
  httpStatus: number;

  constructor(message: string, code: string, httpStatus: number) {
    super(message);
    this.name = 'AiDrawingApiError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

const DEFAULT_ANALYZE_TIMEOUT_MS = 120_000;
const DEFAULT_STATUS_TIMEOUT_MS = 15_000;

/**
 * Resolves the API endpoint URL for AI drawing requests.
 * Uses same-origin `/api/ai-drawing/*` by default, or `VITE_API_BASE_URL` when
 * explicitly configured for split frontend/backend deployments (e.g., Cloudflare Pages + Cloud Run).
 */
export function resolveAiDrawingEndpoint(path: '/api/ai-drawing/status' | '/api/ai-drawing/analyze'): string {
  const rawBase =
    typeof import.meta !== 'undefined' &&
    import.meta.env &&
    typeof import.meta.env.VITE_API_BASE_URL === 'string'
      ? import.meta.env.VITE_API_BASE_URL.trim()
      : '';
  if (!rawBase) return path;
  const cleaned = rawBase.replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(cleaned)) return path;
  return `${cleaned}${path}`;
}

function createCombinedSignal(
  externalSignal: AbortSignal | undefined,
  timeoutMs: number
): { signal: AbortSignal; cleanup: () => void; didTimeout: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

function isJsonContentType(res: Response): boolean {
  const ct = res.headers.get('content-type') || '';
  return /\bapplication\/json\b|\+json\b/i.test(ct);
}

export async function fetchAiDrawingStatus(
  signal?: AbortSignal,
  options?: { verify?: boolean }
): Promise<AiDrawingProviderStatus> {
  const baseUrl = resolveAiDrawingEndpoint('/api/ai-drawing/status');
  const url = options?.verify ? `${baseUrl}?verify=true` : baseUrl;
  const { signal: reqSignal, cleanup, didTimeout } = createCombinedSignal(
    signal,
    DEFAULT_STATUS_TIMEOUT_MS
  );

  try {
    const headers = await buildAuthenticatedHeaders({ Accept: 'application/json' });
    const res = await fetch(url, {
      method: 'GET',
      headers,
      signal: reqSignal,
    });

    if (res.status === 405) {
      return {
        configured: false,
        provider: 'none',
        model: 'gemini-4-hydrogen',
        statusCode: 'AI_METHOD_NOT_ALLOWED',
        httpStatus: 405,
        message:
          'AI analysis route returned HTTP 405 (Method Not Allowed). Ensure Cloudflare Pages Functions (/functions/api/ai-drawing/*) or the Blue Space API server is deployed and routing /api/ai-drawing/*.',
      };
    }

    if (!isJsonContentType(res)) {
      return {
        configured: false,
        provider: 'none',
        model: 'gemini-4-hydrogen',
        statusCode: 'AI_BACKEND_UNREACHABLE',
        httpStatus: res.status,
        message:
          'The /api/ai-drawing/status endpoint returned HTML instead of JSON. This deployment is serving static files without the API worker/backend; deploy /functions/api/ai-drawing/* or configure VITE_API_BASE_URL.',
      };
    }

    const data = (await res.json()) as Partial<AiDrawingProviderStatus>;
    if (!res.ok) {
      return {
        configured: false,
        provider: data.provider || 'none',
        availableProviders: Array.isArray(data.availableProviders) ? data.availableProviders : [],
        model: typeof data.model === 'string' ? data.model : 'gemini-4-hydrogen',
        statusCode: data.statusCode || (res.status === 401 ? 'AI_AUTH_FAILED' : 'AI_PROVIDER_ERROR'),
        httpStatus: res.status,
        verified: Boolean(data.verified),
        message:
          typeof data.message === 'string'
            ? data.message
            : `AI status check failed with HTTP ${res.status}.`,
      };
    }

    return {
      configured: Boolean(data.configured),
      provider: data.provider || (data.configured ? 'gemini' : 'none'),
      availableProviders: Array.isArray(data.availableProviders) ? data.availableProviders : [],
      model: typeof data.model === 'string' ? data.model : 'gemini-4-hydrogen',
      statusCode: data.statusCode || (data.configured ? 'READY' : 'AI_NOT_CONFIGURED'),
      httpStatus: res.status,
      verified: typeof data.verified === 'boolean' ? data.verified : undefined,
      message:
        typeof data.message === 'string'
          ? data.message
          : 'AI analysis status checked.',
    };
  } catch (err: unknown) {
    if (err instanceof DOMException && err.name === 'AbortError' && !didTimeout()) {
      throw err;
    }
    return {
      configured: false,
      provider: 'none',
      model: 'gemini-4-hydrogen',
      statusCode: 'AI_BACKEND_UNREACHABLE',
      message: didTimeout()
        ? 'Timed out while contacting the Blue Space AI backend service.'
        : 'Could not reach the Blue Space backend service for AI status.',
    };
  } finally {
    cleanup();
  }
}

export async function analyzeDrawingWithAi(
  payload: AiDrawingAnalyzeRequest,
  signal?: AbortSignal
): Promise<AiDrawingAnalyzeResponse> {
  const url = resolveAiDrawingEndpoint('/api/ai-drawing/analyze');
  const { signal: reqSignal, cleanup, didTimeout } = createCombinedSignal(
    signal,
    DEFAULT_ANALYZE_TIMEOUT_MS
  );

  try {
    const headers = await buildAuthenticatedHeaders({
      'Content-Type': 'application/json',
      Accept: 'application/json',
    });
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: reqSignal,
    });

    if (res.status === 405) {
      let jsonErr: string | null = null;
      if (isJsonContentType(res)) {
        try {
          const parsed = (await res.json()) as Record<string, unknown>;
          if (typeof parsed.error === 'string') jsonErr = parsed.error;
        } catch {
          // ignore
        }
      }
      throw new AiDrawingApiError(
        jsonErr ||
          'AI drawing analysis endpoint rejected POST with HTTP 405 (Method Not Allowed). Verify that /api/ai-drawing/analyze is routed to the Blue Space API server or Cloudflare Pages Function.',
        'AI_METHOD_NOT_ALLOWED',
        405
      );
    }

    if (!isJsonContentType(res)) {
      throw new AiDrawingApiError(
        `AI drawing analysis endpoint returned an unexpected non-JSON response (HTTP ${res.status}). Check that the backend API or Cloudflare Pages Functions are deployed.`,
        'AI_BACKEND_UNREACHABLE',
        res.status || 502
      );
    }

    let json: Record<string, unknown> | null = null;
    try {
      json = (await res.json()) as Record<string, unknown>;
    } catch {
      json = null;
    }

    if (!res.ok || !json || json.ok !== true) {
      const code = typeof json?.code === 'string' ? json.code : 'AI_ANALYSIS_FAILED';
      const message =
        typeof json?.error === 'string'
          ? json.error
          : `AI drawing analysis failed with HTTP ${res.status}.`;
      throw new AiDrawingApiError(message, code, res.status);
    }

    return json as unknown as AiDrawingAnalyzeResponse;
  } catch (err: unknown) {
    if (err instanceof AiDrawingApiError) {
      throw err;
    }
    if (err instanceof DOMException && err.name === 'AbortError') {
      if (didTimeout()) {
        throw new AiDrawingApiError(
          'AI vision analysis timed out after 120 seconds. Try cropping the drawing more tightly or retry.',
          'AI_TIMEOUT',
          504
        );
      }
      throw err;
    }
    throw new AiDrawingApiError(
      'Network error while contacting the Blue Space AI drawing backend. Check connectivity and try again.',
      'AI_BACKEND_UNREACHABLE',
      0
    );
  } finally {
    cleanup();
  }
}
