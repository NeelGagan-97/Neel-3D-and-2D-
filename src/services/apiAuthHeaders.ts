import { isSupabaseConfigured, supabase } from '../lib/supabase';

const TOKEN_EXPIRY_SKEW_SECONDS = 30;

/**
 * Returns the current user's valid Supabase JWT access token for authenticated
 * server API requests. Refreshes the session if the token is close to expiry.
 * Never fabricates role headers or falls back to spoofable client identity.
 */
export async function getSupabaseAccessToken(): Promise<string | null> {
  if (!supabase || !isSupabaseConfigured) {
    return null;
  }

  try {
    const { data, error } = await supabase.auth.getSession();
    if (error || !data?.session) {
      return null;
    }

    const session = data.session;
    const nowSeconds = Math.floor(Date.now() / 1000);
    const expiresAt = typeof session.expires_at === 'number' ? session.expires_at : null;

    if (expiresAt !== null && expiresAt - TOKEN_EXPIRY_SKEW_SECONDS <= nowSeconds) {
      const { data: refreshed, error: refreshError } = await supabase.auth.refreshSession();
      if (!refreshError && refreshed?.session?.access_token) {
        return refreshed.session.access_token;
      }
      return null;
    }

    return session.access_token || null;
  } catch {
    return null;
  }
}

/**
 * Builds request headers including `Authorization: Bearer <jwt>` from the active
 * Supabase session when signed in.
 */
export async function buildAuthenticatedHeaders(
  baseHeaders: Record<string, string> = {}
): Promise<Record<string, string>> {
  const headers: Record<string, string> = { ...baseHeaders };
  const token = await getSupabaseAccessToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}
