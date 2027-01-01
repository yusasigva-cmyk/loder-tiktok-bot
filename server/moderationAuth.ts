import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import type { ModerationAdminAuthStatus } from '../src/types.ts';
import { getAuthenticatedOAuthOpenId, resolveAllowedRequestOrigin } from './tiktokOAuth.ts';

export const MODERATION_ADMIN_COOKIE_NAME = 'loder_mod_admin_session';
const ADMIN_SESSION_TTL_SEC = 24 * 60 * 60; // 24 hours
const ADMIN_SESSION_TTL_MS = ADMIN_SESSION_TTL_SEC * 1000;
const LOGIN_RATE_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const LOGIN_MAX_FAILURES_PER_IP = 8;

const failedLoginAttempts = new Map<string, { count: number; resetAtMs: number }>();

function getConfiguredAdminToken(): string {
  const raw = (process.env.MODERATION_ADMIN_TOKEN || '').trim();
  return raw.length >= 12 ? raw : '';
}

function getAllowedAdminOpenIds(): Set<string> {
  const raw = (process.env.MODERATION_ADMIN_OPEN_IDS || '').trim();
  if (!raw) return new Set();
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );
}

function getTokenFingerprint(token: string): string {
  return crypto.createHash('sha256').update(`loder-mod-fp-v1:${token}`).digest('hex').slice(0, 32);
}

function getSigningKey(configuredToken: string): Buffer {
  const sessionSecret = (process.env.SESSION_SECRET || '').trim();
  const base = sessionSecret.length >= 16 ? sessionSecret : configuredToken;
  return crypto.createHash('sha256').update(`loder-mod-sign-v1:${base}`).digest();
}

function timingSafeMatch(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function signAdminSessionCookie(configuredToken: string, nowMs = Date.now()): string {
  const payload = {
    exp: nowMs + ADMIN_SESSION_TTL_MS,
    fp: getTokenFingerprint(configuredToken),
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSigningKey(configuredToken))
    .update(encodedPayload)
    .digest('base64url');
  return `${encodedPayload}.${sig}`;
}

function verifyAdminSessionCookie(
  rawCookie: string | undefined,
  configuredToken: string,
  nowMs = Date.now()
): boolean {
  if (!rawCookie || !configuredToken) return false;
  const parts = rawCookie.split('.');
  if (parts.length !== 2) return false;
  const [encodedPayload, providedSig] = parts;
  if (!encodedPayload || !providedSig) return false;

  const expectedSig = crypto
    .createHmac('sha256', getSigningKey(configuredToken))
    .update(encodedPayload)
    .digest('base64url');

  if (!timingSafeMatch(providedSig, expectedSig)) return false;

  try {
    const parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as {
      exp?: unknown;
      fp?: unknown;
    };
    if (typeof parsed.exp !== 'number' || !Number.isFinite(parsed.exp) || parsed.exp <= nowMs) {
      return false;
    }
    const expectedFp = getTokenFingerprint(configuredToken);
    if (typeof parsed.fp !== 'string' || !timingSafeMatch(parsed.fp, expectedFp)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function extractRequestToken(req: Request): string {
  // Explicitly NEVER read admin tokens from URL query parameters
  const auth = typeof req.headers.authorization === 'string' ? req.headers.authorization.trim() : '';
  if (auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  const headerToken = req.headers['x-moderation-admin-token'];
  if (typeof headerToken === 'string') return headerToken.trim();
  return '';
}

function extractCookieValue(req: Request, name: string): string | undefined {
  const cookies = req.cookies as Record<string, string | undefined> | undefined;
  if (cookies && typeof cookies[name] === 'string' && cookies[name]) {
    return cookies[name];
  }
  const header = typeof req.headers.cookie === 'string' ? req.headers.cookie : '';
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(eqIdx + 1).trim());
    }
  }
  return undefined;
}

export function hasValidCsrfGuard(req: Request): boolean {
  const xrw = req.headers['x-requested-with'];
  if (typeof xrw === 'string' && xrw.trim().length > 0) {
    return true;
  }
  const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  if (!originHeader) return false;
  if (resolveAllowedRequestOrigin(originHeader)) return true;

  const host = (
    (typeof req.headers['x-forwarded-host'] === 'string' ? req.headers['x-forwarded-host'] : '') ||
    (typeof req.headers.host === 'string' ? req.headers.host : '')
  )
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (!host) return false;
  try {
    return new URL(originHeader).host.toLowerCase() === host;
  } catch {
    return false;
  }
}

function setAdminSessionCookie(res: Response, value: string): void {
  const cookie = `${MODERATION_ADMIN_COOKIE_NAME}=${value}; Path=/; Max-Age=${ADMIN_SESSION_TTL_SEC}; HttpOnly; Secure; SameSite=None; Partitioned`;
  res.append('Set-Cookie', cookie);
}

function clearAdminSessionCookie(res: Response): void {
  const cookie = `${MODERATION_ADMIN_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned`;
  res.append('Set-Cookie', cookie);
}

function getClientIp(req: Request): string {
  const fwd = typeof req.headers['x-forwarded-for'] === 'string' ? req.headers['x-forwarded-for'] : '';
  const first = fwd.split(',')[0]?.trim();
  return first || req.socket?.remoteAddress || 'unknown';
}

function isLoginRateLimited(ip: string, nowMs = Date.now()): boolean {
  const entry = failedLoginAttempts.get(ip);
  if (!entry) return false;
  if (entry.resetAtMs <= nowMs) {
    failedLoginAttempts.delete(ip);
    return false;
  }
  return entry.count >= LOGIN_MAX_FAILURES_PER_IP;
}

function recordFailedLogin(ip: string, nowMs = Date.now()): void {
  const existing = failedLoginAttempts.get(ip);
  if (!existing || existing.resetAtMs <= nowMs) {
    failedLoginAttempts.set(ip, { count: 1, resetAtMs: nowMs + LOGIN_RATE_WINDOW_MS });
  } else {
    existing.count += 1;
  }
  // Bound memory usage
  if (failedLoginAttempts.size > 1000) {
    for (const [key, val] of failedLoginAttempts.entries()) {
      if (val.resetAtMs <= nowMs) failedLoginAttempts.delete(key);
    }
  }
}

export function resetModerationAuthRateLimitsForTests(): void {
  failedLoginAttempts.clear();
}

export function getModerationAdminAuthStatus(req: Request): ModerationAdminAuthStatus {
  const configuredToken = getConfiguredAdminToken();
  const allowedOpenIds = getAllowedAdminOpenIds();
  const providedToken = extractRequestToken(req);

  if (configuredToken && providedToken && timingSafeMatch(providedToken, configuredToken)) {
    return {
      required: true,
      authorized: true,
      method: 'admin_token',
      tokenConfigured: true,
      openIdRestrictionActive: allowedOpenIds.size > 0,
      cookieSession: false,
    };
  }

  const cookieVal = extractCookieValue(req, MODERATION_ADMIN_COOKIE_NAME);
  if (configuredToken && verifyAdminSessionCookie(cookieVal, configuredToken)) {
    return {
      required: true,
      authorized: true,
      method: 'admin_token',
      tokenConfigured: true,
      openIdRestrictionActive: allowedOpenIds.size > 0,
      cookieSession: true,
    };
  }

  const openId = getAuthenticatedOAuthOpenId(req);
  if (openId) {
    const allowed = allowedOpenIds.size === 0 || allowedOpenIds.has(openId);
    return {
      required: true,
      authorized: allowed,
      method: allowed ? 'oauth_session' : null,
      tokenConfigured: Boolean(configuredToken),
      openIdRestrictionActive: allowedOpenIds.size > 0,
      cookieSession: false,
    };
  }

  return {
    required: true,
    authorized: false,
    method: null,
    tokenConfigured: Boolean(configuredToken),
    openIdRestrictionActive: allowedOpenIds.size > 0,
    cookieSession: false,
  };
}

export function adminTokenLoginHandler(req: Request, res: Response): void {
  const configuredToken = getConfiguredAdminToken();
  const allowedOpenIds = getAllowedAdminOpenIds();

  if (!configuredToken) {
    res.status(503).json({
      ok: false,
      error: 'Sunucuda MODERATION_ADMIN_TOKEN tanımlı değil (en az 12 karakter olmalıdır).',
      adminAuth: getModerationAdminAuthStatus(req),
    });
    return;
  }

  const ip = getClientIp(req);
  if (isLoginRateLimited(ip)) {
    res.status(429).json({
      ok: false,
      error: 'Çok fazla hatalı deneme yapıldı. Lütfen birkaç dakika bekleyip tekrar deneyin.',
      adminAuth: getModerationAdminAuthStatus(req),
    });
    return;
  }

  const bodyToken = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  const providedToken = bodyToken || extractRequestToken(req);

  if (!providedToken) {
    res.status(400).json({
      ok: false,
      error: 'Lütfen yönetici anahtarını girin.',
      adminAuth: getModerationAdminAuthStatus(req),
    });
    return;
  }

  if (!timingSafeMatch(providedToken, configuredToken)) {
    recordFailedLogin(ip);
    clearAdminSessionCookie(res);
    res.status(401).json({
      ok: false,
      error: 'Yönetici anahtarı hatalı. Lütfen kontrol edip tekrar deneyin.',
      adminAuth: {
        required: true,
        authorized: false,
        method: null,
        tokenConfigured: true,
        openIdRestrictionActive: allowedOpenIds.size > 0,
        cookieSession: false,
      } satisfies ModerationAdminAuthStatus,
    });
    return;
  }

  failedLoginAttempts.delete(ip);
  const signedCookie = signAdminSessionCookie(configuredToken);
  setAdminSessionCookie(res, signedCookie);

  res.setHeader('Cache-Control', 'no-store');
  res.json({
    ok: true,
    adminAuth: {
      required: true,
      authorized: true,
      method: 'admin_token',
      tokenConfigured: true,
      openIdRestrictionActive: allowedOpenIds.size > 0,
      cookieSession: true,
    } satisfies ModerationAdminAuthStatus,
  });
}

export function adminTokenLogoutHandler(req: Request, res: Response): void {
  const cookieVal = extractCookieValue(req, MODERATION_ADMIN_COOKIE_NAME);
  if (cookieVal && !hasValidCsrfGuard(req)) {
    res.status(403).json({
      ok: false,
      error: 'Güvenlik doğrulaması başarısız oldu.',
    });
    return;
  }
  clearAdminSessionCookie(res);
  res.setHeader('Cache-Control', 'no-store');
  // Re-evaluate without the cleared cookie
  const openId = getAuthenticatedOAuthOpenId(req);
  const allowedOpenIds = getAllowedAdminOpenIds();
  const oauthAllowed = openId ? allowedOpenIds.size === 0 || allowedOpenIds.has(openId) : false;
  res.json({
    ok: true,
    adminAuth: {
      required: true,
      authorized: oauthAllowed,
      method: oauthAllowed ? 'oauth_session' : null,
      tokenConfigured: Boolean(getConfiguredAdminToken()),
      openIdRestrictionActive: allowedOpenIds.size > 0,
      cookieSession: false,
    } satisfies ModerationAdminAuthStatus,
  });
}

export function requireModerationAdmin(
  req: Request,
  res: Response,
  next: () => void
): void {
  const status = getModerationAdminAuthStatus(req);
  if (status.authorized) {
    // Require CSRF guard (Origin match or custom header) for cookie-authenticated mutations
    const isMutating =
      req.method === 'POST' ||
      req.method === 'PUT' ||
      req.method === 'PATCH' ||
      req.method === 'DELETE';
    if (isMutating && status.cookieSession && !hasValidCsrfGuard(req)) {
      res.status(403).json({
        error: 'İstek güvenlik doğrulamasından geçemedi. Lütfen uygulamadan tekrar deneyin.',
        adminAuth: status,
      });
      return;
    }
    next();
    return;
  }

  const signedInButRestricted =
    Boolean(getAuthenticatedOAuthOpenId(req)) && status.openIdRestrictionActive;

  res.status(signedInButRestricted ? 403 : 401).json({
    error: signedInButRestricted
      ? 'Bu TikTok hesabının moderasyon ayarlarını değiştirme yetkisi yok.'
      : 'Bu işlem için yönetici doğrulaması gerekiyor. Yönetici anahtarıyla giriş yapın veya yetkili TikTok hesabınızla oturum açın.',
    adminAuth: status,
  });
}
