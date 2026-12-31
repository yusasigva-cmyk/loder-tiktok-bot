/**
 * Configurable backend base URL helper for split frontend (Vercel) + backend (Render) deployments.
 * Reads APP_API_BASE_URL (injected at build time via vite.config.ts) with fallback to VITE_API_BASE_URL.
 * When empty (same-origin single-server mode), relative /api/* and /auth/* paths are preserved.
 */
const DEFAULT_RENDER_API_BASE_URL = 'https://loder-tiktok-bot.onrender.com';
const LEGACY_CLOUD_RUN_HOST_RE = /^ais-(?:dev|pre)-[^/]+\.run\.app$/i;

function normalizeApiBaseUrl(raw: string | undefined): string {
  const trimmed = (raw || '').trim().replace(/^['"]+|['"]+$/g, '');
  if (!trimmed) return '';
  const candidate = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : /^[a-z0-9.-]+\.[a-z]{2,}(?:\/.*)?$/i.test(trimmed)
    ? `https://${trimmed}`
    : '';
  if (!candidate) return '';
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return '';
    }
    if (LEGACY_CLOUD_RUN_HOST_RE.test(parsed.hostname)) {
      return '';
    }
    // Strip trailing slashes and ignore query/hash on a base URL
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${cleanPath}`;
  } catch {
    return '';
  }
}

const injectedAppApiBase =
  typeof __APP_API_BASE_URL__ !== 'undefined' ? __APP_API_BASE_URL__ : '';
const envAppApiBase =
  (import.meta.env as Record<string, string | undefined>).APP_API_BASE_URL ||
  (import.meta.env as Record<string, string | undefined>).VITE_API_BASE_URL ||
  '';

const configuredApiBase = normalizeApiBaseUrl(injectedAppApiBase || envAppApiBase);
const isVercelHost =
  typeof window !== 'undefined' && window.location.hostname.toLowerCase().endsWith('.vercel.app');

export const API_BASE_URL =
  configuredApiBase || (isVercelHost ? DEFAULT_RENDER_API_BASE_URL : '');

export function getApiOrigin(): string {
  if (API_BASE_URL) {
    try {
      return new URL(API_BASE_URL).origin;
    } catch {
      // fall through
    }
  }
  return DEFAULT_RENDER_API_BASE_URL;
}

export function isExternalApiConfigured(): boolean {
  if (!API_BASE_URL || typeof window === 'undefined') return false;
  return getApiOrigin() !== window.location.origin;
}

/**
 * Resolves a relative backend path (e.g. "/api/feed" or "/api/recordings/rec_1/file")
 * against APP_API_BASE_URL. Absolute http(s) URLs are returned as-is.
 */
export function apiUrl(pathOrUrl: string): string {
  if (!pathOrUrl) return pathOrUrl;
  if (/^https?:\/\//i.test(pathOrUrl)) {
    return pathOrUrl;
  }
  if (!API_BASE_URL) {
    return pathOrUrl;
  }
  const normalizedPath = pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`;
  return `${API_BASE_URL}${normalizedPath}`;
}

export function apiUrlOrNull(pathOrUrl: string | null | undefined): string | null {
  if (!pathOrUrl) return null;
  return apiUrl(pathOrUrl);
}

export const OAUTH_API_BASE_URL = configuredApiBase || DEFAULT_RENDER_API_BASE_URL;

export function getOAuthApiOrigin(): string {
  try {
    return new URL(OAUTH_API_BASE_URL).origin;
  } catch {
    return DEFAULT_RENDER_API_BASE_URL;
  }
}

/**
 * Resolves a TikTok OAuth endpoint path (e.g. "/api/auth/status" or "/api/auth/url")
 * strictly against the configured Render OAuth backend origin so cookies, PKCE state,
 * and /auth/callback stay bound to the same domain.
 */
export function oauthApiUrl(pathOrUrl: string): string {
  if (!pathOrUrl) return pathOrUrl;
  if (/^https?:\/\//i.test(pathOrUrl)) {
    return pathOrUrl;
  }
  const normalizedPath = pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`;
  return `${OAUTH_API_BASE_URL}${normalizedPath}`;
}

/**
 * Allowed postMessage origins for OAuth popup communication.
 * Permits exact match against the current page origin, configured backend origin, or Render OAuth origin.
 */
export function isAllowedOAuthOrigin(origin: string): boolean {
  if (!origin || typeof window === 'undefined') return false;
  if (origin === window.location.origin) return true;
  if (API_BASE_URL && origin === getApiOrigin()) return true;
  if (origin === getOAuthApiOrigin()) return true;
  return false;
}
