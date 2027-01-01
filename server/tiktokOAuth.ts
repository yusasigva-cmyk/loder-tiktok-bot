import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import { DATA_ROOT, DB_PATH } from './recorderDb.ts';
import { buildThumbnailProxyUrl } from './tiktok.ts';
import type { TikTokAuthStatus, TikTokConnectedUser } from '../src/types.ts';

const require = createRequire(import.meta.url);

const TIKTOK_AUTHORIZE_URL = 'https://www.tiktok.com/v2/auth/authorize/';
const TIKTOK_TOKEN_URL = 'https://open.tiktokapis.com/v2/oauth/token/';
const TIKTOK_REVOKE_URL = 'https://open.tiktokapis.com/v2/oauth/revoke/';
const TIKTOK_USER_INFO_BASE_URL = 'https://open.tiktokapis.com/v2/user/info/';

export function buildUserInfoUrl(scopes: string[]): string {
  const scopeSet = new Set(scopes.map((s) => s.trim().toLowerCase()).filter(Boolean));
  const fields = ['open_id', 'union_id', 'avatar_url', 'display_name'];
  if (scopeSet.has('user.info.profile')) {
    fields.push('username', 'bio_description', 'profile_deep_link', 'is_verified');
  }
  if (scopeSet.has('user.info.stats')) {
    fields.push('follower_count', 'following_count', 'likes_count', 'video_count');
  }
  return `${TIKTOK_USER_INFO_BASE_URL}?fields=${fields.join(',')}`;
}

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_PENDING_STATES = 1000;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MAX_SESSIONS = 2000;

export const STATE_COOKIE_NAME = 'oauth_state_nonce';
export const SESSION_COOKIE_NAME = 'oauth_session';

interface PendingStateEntry {
  nonceHash: string;
  codeVerifier: string;
  returnOrigin: string;
  expiresAt: number;
}

interface StoredSessionData {
  sessionId: string;
  openId: string;
  accessToken: string;
  refreshToken: string | null;
  scopes: string[];
  accessExpiresAtMs: number;
  refreshExpiresAtMs: number | null;
  user: TikTokConnectedUser;
  updatedAtMs: number;
  sessionExpiresAtMs: number;
}

interface SqliteStatement {
  run: (...params: unknown[]) => { changes?: number | bigint };
  get: (...params: unknown[]) => Record<string, unknown> | undefined;
  all: (...params: unknown[]) => Array<Record<string, unknown>>;
}

interface SqliteDatabase {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatement;
}

const globalStore = globalThis as typeof globalThis & {
  __tiktokOAuthPendingStates?: Map<string, PendingStateEntry>;
  __tiktokOAuthSessions?: Map<string, StoredSessionData>;
  __tiktokOAuthDb?: SqliteDatabase;
  __tiktokOAuthEncKey?: Buffer;
};

const pendingStates = (globalStore.__tiktokOAuthPendingStates ??= new Map());
const memorySessions = (globalStore.__tiktokOAuthSessions ??= new Map());

function getEncryptionKey(): Buffer {
  if (globalStore.__tiktokOAuthEncKey) return globalStore.__tiktokOAuthEncKey;
  const raw = process.env['SESSION_SECRET'] || '';
  if (raw.length >= 16) {
    globalStore.__tiktokOAuthEncKey = crypto.createHash('sha256').update(raw, 'utf8').digest();
  } else {
    globalStore.__tiktokOAuthEncKey = crypto.randomBytes(32);
  }
  return globalStore.__tiktokOAuthEncKey;
}

function encryptSecret(plaintext: string): string {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

function decryptSecret(payload: string): string | null {
  try {
    const parts = payload.split('.');
    if (parts.length !== 3) return null;
    const [ivB64, tagB64, encB64] = parts;
    const key = getEncryptionKey();
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(ivB64, 'base64url')
    );
    decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
    const dec = Buffer.concat([
      decipher.update(Buffer.from(encB64, 'base64url')),
      decipher.final(),
    ]);
    return dec.toString('utf8');
  } catch {
    return null;
  }
}

function getOAuthDb(): SqliteDatabase | null {
  if (globalStore.__tiktokOAuthDb) return globalStore.__tiktokOAuthDb;
  try {
    if (!fs.existsSync(DATA_ROOT)) {
      fs.mkdirSync(DATA_ROOT, { recursive: true });
    }
    const sqlite = require('node:sqlite') as { DatabaseSync: new (p: string) => SqliteDatabase };
    const instance = new sqlite.DatabaseSync(DB_PATH);
    instance.exec('PRAGMA journal_mode = WAL;');
    instance.exec(`
      CREATE TABLE IF NOT EXISTS tiktok_oauth_sessions (
        session_id TEXT PRIMARY KEY,
        open_id TEXT NOT NULL,
        access_token_enc TEXT NOT NULL,
        refresh_token_enc TEXT,
        scopes TEXT NOT NULL,
        access_expires_at INTEGER NOT NULL,
        refresh_expires_at INTEGER,
        user_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        session_expires_at INTEGER NOT NULL
      );
    `);
    globalStore.__tiktokOAuthDb = instance;
    return instance;
  } catch {
    return null;
  }
}

const DEFAULT_RENDER_BACKEND_URL = 'https://loder-tiktok-bot.onrender.com';
const DEFAULT_VERCEL_FRONTEND_URL = 'https://loder-tiktok-bot.vercel.app';
const DEFAULT_AISTUDIO_DEV_ORIGIN =
  'https://ais-dev-t445nhxae726hl4tf4q6j5-654097402433.europe-west2.run.app';
const DEFAULT_AISTUDIO_PRE_ORIGIN =
  'https://ais-pre-t445nhxae726hl4tf4q6j5-654097402433.europe-west2.run.app';
const LEGACY_CLOUD_RUN_HOST_RE = /^ais-(?:dev|pre)-[^/]+\.run\.app$/i;

function normalizeHttpUrl(raw: string | undefined): string | null {
  const cleaned = (raw || '').trim().replace(/^['"]+|['"]+$/g, '');
  if (!cleaned || cleaned === '*') return null;
  const candidate = /^https?:\/\//i.test(cleaned)
    ? cleaned
    : /^[a-z0-9.-]+\.[a-z]{2,}(?:\/.*)?$/i.test(cleaned)
    ? `https://${cleaned}`
    : '';
  if (!candidate) return null;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (LEGACY_CLOUD_RUN_HOST_RE.test(parsed.hostname)) return null;
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${cleanPath}`;
  } catch {
    return null;
  }
}

export function getAppUrl(): string {
  return normalizeHttpUrl(process.env['APP_URL']) || DEFAULT_RENDER_BACKEND_URL;
}

export function getExpectedOrigin(): string {
  try {
    return new URL(getAppUrl()).origin;
  } catch {
    return DEFAULT_RENDER_BACKEND_URL;
  }
}

function normalizeOrigin(raw: string | undefined): string | null {
  const url = normalizeHttpUrl(raw);
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

function normalizeAllowedOrigin(raw: string | undefined): string | null {
  const cleaned = (raw || '').trim().replace(/^['"]+|['"]+$/g, '');
  if (!cleaned || cleaned === '*' || cleaned.includes('*')) return null;
  const candidate = /^https?:\/\//i.test(cleaned)
    ? cleaned
    : /^[a-z0-9.-]+(?::\d+)?(?:\/.*)?$/i.test(cleaned)
    ? `https://${cleaned}`
    : '';
  if (!candidate) return null;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (!parsed.hostname || parsed.hostname.includes('*')) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function getFrontendUrl(): string {
  return normalizeHttpUrl(process.env['FRONTEND_URL']) || DEFAULT_VERCEL_FRONTEND_URL;
}

export function getFrontendOrigin(): string {
  return normalizeAllowedOrigin(process.env['FRONTEND_URL']) || DEFAULT_VERCEL_FRONTEND_URL;
}

export function getAllowedOrigins(): Set<string> {
  const allowed = new Set<string>();
  const appOrigin = normalizeOrigin(getAppUrl());
  if (appOrigin) allowed.add(appOrigin);

  const frontendOrigin = getFrontendOrigin();
  if (frontendOrigin) allowed.add(frontendOrigin);

  // Exact production and AI Studio frontend origins (never wildcard "*")
  allowed.add(DEFAULT_RENDER_BACKEND_URL);
  allowed.add(DEFAULT_VERCEL_FRONTEND_URL);
  allowed.add(DEFAULT_AISTUDIO_DEV_ORIGIN);
  allowed.add(DEFAULT_AISTUDIO_PRE_ORIGIN);

  const extraRaw = (process.env['ALLOWED_ORIGINS'] || '').trim();
  if (extraRaw) {
    for (const part of extraRaw.split(',')) {
      const origin = normalizeAllowedOrigin(part);
      if (origin) allowed.add(origin);
    }
  }
  return allowed;
}

export function resolveAllowedRequestOrigin(originHeader: string | undefined): string | null {
  if (!originHeader) return null;
  const normalized = normalizeAllowedOrigin(originHeader);
  if (!normalized) return null;
  return getAllowedOrigins().has(normalized) ? normalized : null;
}

export function isAllowedRequestOrigin(originHeader: string | undefined): boolean {
  return Boolean(resolveAllowedRequestOrigin(originHeader));
}

export function corsAllowlistMiddleware(
  req: Request,
  res: Response,
  next: () => void
): void {
  const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  res.setHeader('Vary', 'Origin');

  const allowedOrigin = resolveAllowedRequestOrigin(originHeader);
  if (allowedOrigin) {
    res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS,HEAD');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, Range, X-Requested-With, X-Moderation-Admin-Token'
    );
    res.setHeader(
      'Access-Control-Expose-Headers',
      'Content-Length, Content-Range, Accept-Ranges, Content-Disposition, X-File-SHA256, X-Recording-State, X-MP4-FastStart, X-Backup-File-Count'
    );
  }

  if (req.method === 'OPTIONS') {
    if (originHeader && !allowedOrigin) {
      res.status(403).json({ error: 'Bu origin adresine CORS izni verilmiyor.' });
      return;
    }
    res.status(204).end();
    return;
  }

  next();
}

export function getRedirectUri(callbackPath = '/auth/callback'): string {
  return `${getAppUrl()}${callbackPath}`;
}

export function getOAuthConfig() {
  const clientKey = (process.env['TIKTOK_CLIENT_KEY'] || '').trim();
  const clientSecret = (process.env['TIKTOK_CLIENT_SECRET'] || '').trim();
  const scopesRaw = (process.env['TIKTOK_OAUTH_SCOPES'] || 'user.info.basic').trim();
  const scopes = scopesRaw
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const missingEnvVars: string[] = [];
  if (!clientKey) missingEnvVars.push('TIKTOK_CLIENT_KEY');
  if (!clientSecret) missingEnvVars.push('TIKTOK_CLIENT_SECRET');
  return {
    configured: Boolean(clientKey && clientSecret),
    clientKey,
    clientSecret,
    scopes: scopes.length > 0 ? scopes : ['user.info.basic'],
    missingEnvVars,
    redirectUri: getRedirectUri('/auth/callback'),
  };
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function createPkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = crypto.randomBytes(48).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeVerifier, codeChallenge };
}

export function createOAuthStateAndPkce(returnOrigin?: string): {
  state: string;
  nonce: string;
  codeChallenge: string;
} {
  const now = Date.now();
  for (const [k, v] of pendingStates.entries()) {
    if (v.expiresAt <= now) pendingStates.delete(k);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldest = pendingStates.keys().next().value;
    if (!oldest) break;
    pendingStates.delete(oldest);
  }
  const safeReturnOrigin = resolveAllowedRequestOrigin(returnOrigin) || getFrontendOrigin();
  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  const { codeVerifier, codeChallenge } = createPkcePair();
  pendingStates.set(state, {
    nonceHash: sha256Hex(nonce),
    codeVerifier,
    returnOrigin: safeReturnOrigin,
    expiresAt: now + STATE_TTL_MS,
  });
  return { state, nonce, codeChallenge };
}

export function consumeOAuthStateAndPkce(
  incomingState: string | undefined,
  cookieNonce: string | undefined
): { valid: true; codeVerifier: string; returnOrigin: string } | { valid: false } {
  if (!incomingState || !cookieNonce) return { valid: false };
  const entry = pendingStates.get(incomingState);
  if (!entry) return { valid: false };
  pendingStates.delete(incomingState); // Single-use
  if (entry.expiresAt <= Date.now()) return { valid: false };

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  if (
    expectedBuf.length !== actualBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, actualBuf)
  ) {
    return { valid: false };
  }
  return { valid: true, codeVerifier: entry.codeVerifier, returnOrigin: entry.returnOrigin };
}

function saveSession(data: StoredSessionData): void {
  const now = Date.now();
  for (const [k, v] of memorySessions.entries()) {
    if (v.sessionExpiresAtMs <= now) memorySessions.delete(k);
  }
  while (memorySessions.size >= MAX_SESSIONS) {
    const oldest = memorySessions.keys().next().value;
    if (!oldest) break;
    memorySessions.delete(oldest);
  }
  memorySessions.set(data.sessionId, data);

  // Persist encrypted tokens in SQLite when SESSION_SECRET is configured so restarts preserve login
  if ((process.env['SESSION_SECRET'] || '').length >= 16) {
    const db = getOAuthDb();
    if (db) {
      db.prepare(
        `INSERT INTO tiktok_oauth_sessions (
          session_id, open_id, access_token_enc, refresh_token_enc, scopes,
          access_expires_at, refresh_expires_at, user_json, updated_at, session_expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_id) DO UPDATE SET
          open_id = excluded.open_id,
          access_token_enc = excluded.access_token_enc,
          refresh_token_enc = excluded.refresh_token_enc,
          scopes = excluded.scopes,
          access_expires_at = excluded.access_expires_at,
          refresh_expires_at = excluded.refresh_expires_at,
          user_json = excluded.user_json,
          updated_at = excluded.updated_at,
          session_expires_at = excluded.session_expires_at`
      ).run(
        data.sessionId,
        data.openId,
        encryptSecret(data.accessToken),
        data.refreshToken ? encryptSecret(data.refreshToken) : null,
        JSON.stringify(data.scopes),
        data.accessExpiresAtMs,
        data.refreshExpiresAtMs,
        JSON.stringify(data.user),
        data.updatedAtMs,
        data.sessionExpiresAtMs
      );
    }
  }
}

function loadSession(sessionId: string | undefined): StoredSessionData | null {
  if (!sessionId || sessionId.length < 16) return null;
  const now = Date.now();
  const mem = memorySessions.get(sessionId);
  if (mem) {
    if (mem.sessionExpiresAtMs <= now) {
      deleteSession(sessionId);
      return null;
    }
    return mem;
  }

  const db = getOAuthDb();
  if (!db) return null;
  try {
    const row = db
      .prepare('SELECT * FROM tiktok_oauth_sessions WHERE session_id = ?')
      .get(sessionId);
    if (!row) return null;
    const sessionExpiresAtMs = Number(row.session_expires_at || 0);
    if (sessionExpiresAtMs <= now) {
      deleteSession(sessionId);
      return null;
    }
    const accessToken = decryptSecret(String(row.access_token_enc || ''));
    if (!accessToken) return null;
    const refreshToken = row.refresh_token_enc
      ? decryptSecret(String(row.refresh_token_enc))
      : null;
    const parsedScopes = JSON.parse(String(row.scopes || '[]')) as string[];
    const user = JSON.parse(String(row.user_json || '{}')) as TikTokConnectedUser;
    const data: StoredSessionData = {
      sessionId,
      openId: String(row.open_id || ''),
      accessToken,
      refreshToken,
      scopes: Array.isArray(parsedScopes) ? parsedScopes : [],
      accessExpiresAtMs: Number(row.access_expires_at || 0),
      refreshExpiresAtMs: row.refresh_expires_at ? Number(row.refresh_expires_at) : null,
      user,
      updatedAtMs: Number(row.updated_at || now),
      sessionExpiresAtMs,
    };
    memorySessions.set(sessionId, data);
    return data;
  } catch {
    return null;
  }
}

export function getAuthenticatedOAuthOpenId(req: Request): string | null {
  const sessionId = (req.cookies as Record<string, string | undefined> | undefined)?.[
    SESSION_COOKIE_NAME
  ];
  const session = loadSession(sessionId);
  if (!session || session.sessionExpiresAtMs <= Date.now()) return null;
  return session.openId || null;
}

function deleteSession(sessionId: string | undefined): void {
  if (!sessionId) return;
  memorySessions.delete(sessionId);
  const db = getOAuthDb();
  if (db) {
    try {
      db.prepare('DELETE FROM tiktok_oauth_sessions WHERE session_id = ?').run(sessionId);
    } catch {
      // ignore
    }
  }
}

function buildCapabilities(scopes: string[]) {
  const hasBasic = scopes.includes('user.info.basic');
  const liveChatAuthorized = Boolean((process.env['TIKTOK_LIVE_CHAT_PROVIDER_URL'] || '').trim());
  const officialLiveApiAuthorized = scopes.some((s) => s.toLowerCase().includes('live'));
  const note = liveChatAuthorized
    ? 'Yetkili canlı sohbet aktarımı tanımlı. Normal TikTok OAuth girişi yayın kayıt yetkisi yerine kimlik ve profil erişimi sağlar.'
    : 'TikTok Login Kit (OAuth 2.0) yalnızca izin verdiğiniz profil bilgilerini sağlar; resmî canlı sohbet veya özel yayın akışı yetkisi vermez.';
  return {
    profileAccess: hasBasic,
    liveChatAuthorized,
    officialLiveApiAuthorized,
    note,
  };
}

function mapTikTokUser(raw: Record<string, unknown>, fallbackOpenId: string): TikTokConnectedUser {
  const avatarUrl = typeof raw.avatar_url === 'string' && raw.avatar_url.startsWith('https://')
    ? raw.avatar_url
    : null;
  return {
    openId: typeof raw.open_id === 'string' && raw.open_id ? raw.open_id : fallbackOpenId,
    username: typeof raw.username === 'string' && raw.username ? raw.username : null,
    displayName:
      typeof raw.display_name === 'string' && raw.display_name
        ? raw.display_name
        : typeof raw.username === 'string' && raw.username
        ? raw.username
        : 'TikTok Kullanıcısı',
    avatarUrl,
    avatarProxyUrl: avatarUrl ? buildThumbnailProxyUrl(avatarUrl) : null,
    bio: typeof raw.bio_description === 'string' ? raw.bio_description : null,
    profileUrl:
      typeof raw.profile_deep_link === 'string' && raw.profile_deep_link.startsWith('https://')
        ? raw.profile_deep_link
        : typeof raw.username === 'string' && raw.username
        ? `https://www.tiktok.com/@${encodeURIComponent(raw.username)}`
        : null,
    isVerified: Boolean(raw.is_verified),
    followerCount: typeof raw.follower_count === 'number' ? raw.follower_count : null,
    followingCount: typeof raw.following_count === 'number' ? raw.following_count : null,
    likesCount: typeof raw.likes_count === 'number' ? raw.likes_count : null,
    videoCount: typeof raw.video_count === 'number' ? raw.video_count : null,
  };
}

async function fetchTikTokAuthorizedUser(
  accessToken: string,
  fallbackOpenId: string,
  scopes: string[] = ['user.info.basic']
): Promise<{ ok: true; user: TikTokConnectedUser } | { ok: false; error: string }> {
  try {
    const resp = await fetch(buildUserInfoUrl(scopes), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(12000),
    });
    const text = await resp.text();
    let json: {
      data?: { user?: Record<string, unknown> };
      error?: { code?: string; message?: string };
    } = {};
    try {
      json = JSON.parse(text);
    } catch {
      return { ok: false, error: 'TikTok kullanıcı bilgisi yanıtı okunamadı.' };
    }
    if (!resp.ok || (json.error?.code && json.error.code !== 'ok')) {
      return {
        ok: false,
        error: json.error?.message || `TikTok profil verisi alınamadı (HTTP ${resp.status}).`,
      };
    }
    const rawUser = json.data?.user || {};
    return { ok: true, user: mapTikTokUser(rawUser, fallbackOpenId) };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'TikTok API bağlantı hatası.',
    };
  }
}

async function refreshSessionTokens(session: StoredSessionData): Promise<StoredSessionData | null> {
  const cfg = getOAuthConfig();
  if (!cfg.configured || !session.refreshToken) return null;
  if (session.refreshExpiresAtMs && session.refreshExpiresAtMs <= Date.now()) return null;

  try {
    const body = new URLSearchParams({
      client_key: cfg.clientKey,
      client_secret: cfg.clientSecret,
      grant_type: 'refresh_token',
      refresh_token: session.refreshToken,
    });
    const resp = await fetch(TIKTOK_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(12000),
    });
    const json = (await resp.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      refresh_expires_in?: number;
      scope?: string;
      open_id?: string;
      error?: string;
    };
    if (!resp.ok || !json.access_token) return null;

    const now = Date.now();
    const updated: StoredSessionData = {
      ...session,
      accessToken: json.access_token,
      refreshToken: json.refresh_token || session.refreshToken,
      scopes: json.scope
        ? json.scope.split(/[,\s]+/).filter(Boolean)
        : session.scopes,
      accessExpiresAtMs: now + Math.max(60, Number(json.expires_in) || 86400) * 1000,
      refreshExpiresAtMs: json.refresh_expires_in
        ? now + Number(json.refresh_expires_in) * 1000
        : session.refreshExpiresAtMs,
      updatedAtMs: now,
      sessionExpiresAtMs: now + SESSION_TTL_MS,
    };
    saveSession(updated);
    return updated;
  } catch {
    return null;
  }
}

export function renderOAuthCallbackHtml(
  success: boolean,
  errorMessage?: string,
  returnOrigin?: string
): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS' }
    : { type: 'OAUTH_AUTH_ERROR', error: errorMessage || 'TikTok doğrulaması başarısız oldu.' };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const safeTargetOrigin = resolveAllowedRequestOrigin(returnOrigin) || getFrontendOrigin();
  const safeTargetOriginJson = JSON.stringify(safeTargetOrigin).replace(/</g, '\\u003c');
  const fallbackHref = `${safeTargetOrigin}/?tiktok_auth=${success ? 'success' : 'error'}`;
  const safeFallbackHrefJson = JSON.stringify(fallbackHref).replace(/</g, '\\u003c');
  const text = success
    ? 'TikTok hesabı başarıyla bağlandı. Bu pencere otomatik kapanacaktır.'
    : 'TikTok bağlantısı tamamlanamadı. Bu pencereyi kapatıp tekrar deneyebilirsiniz.';
  return `<!doctype html>
<html lang="tr">
  <head><meta charset="utf-8" /><title>TikTok OAuth</title></head>
  <body style="background:#050507;color:#fff;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;text-align:center;">
    <div>
      <p style="font-size:15px;font-weight:600;margin:0 0 8px;">${text}</p>
      <p style="font-size:12px;color:#9ca3af;margin:0;">Güvenli OAuth 2.0 oturumu doğrulandı.</p>
    </div>
    <script>
      (function () {
        var msg = ${safeJson};
        var targetOrigin = ${safeTargetOriginJson};
        var fallbackHref = ${safeFallbackHrefJson};
        if (window.opener) {
          try {
            window.opener.postMessage(msg, targetOrigin || window.location.origin);
          } catch (e) {}
          window.close();
        } else {
          window.location.href = fallbackHref;
        }
      })();
    </script>
  </body>
</html>`;
}

function resolveRequestOrigin(req: Request): string | undefined {
  if (typeof req.headers.origin === 'string' && req.headers.origin) {
    return req.headers.origin;
  }
  if (typeof req.headers.referer === 'string' && req.headers.referer) {
    try {
      return new URL(req.headers.referer).origin;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function buildAuthorizeUrlForRequest(req: Request, res: Response): {
  url: string;
  redirectUri: string;
  scopes: string[];
} | null {
  const cfg = getOAuthConfig();
  if (!cfg.configured) return null;

  const { state, nonce, codeChallenge } = createOAuthStateAndPkce(resolveRequestOrigin(req));
  res.cookie(STATE_COOKIE_NAME, nonce, {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    path: '/auth/callback',
    maxAge: STATE_TTL_MS,
  });

  const url = new URL(TIKTOK_AUTHORIZE_URL);
  url.searchParams.set('client_key', cfg.clientKey);
  url.searchParams.set('scope', cfg.scopes.join(','));
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('redirect_uri', cfg.redirectUri);
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');

  return { url: url.toString(), redirectUri: cfg.redirectUri, scopes: cfg.scopes };
}

export function getAuthUrlHandler(req: Request, res: Response): void {
  const cfg = getOAuthConfig();
  const payload = buildAuthorizeUrlForRequest(req, res);
  if (!payload) {
    res.status(503).json({
      error:
        'TikTok OAuth kimlik bilgileri (TIKTOK_CLIENT_KEY ve TIKTOK_CLIENT_SECRET) sunucuda tanımlı değil.',
      missingEnvVars: cfg.missingEnvVars,
      redirectUri: cfg.redirectUri,
    });
    return;
  }
  res.json(payload);
}

export function loginRedirectHandler(req: Request, res: Response): void {
  const payload = buildAuthorizeUrlForRequest(req, res);
  if (!payload) {
    res
      .status(503)
      .send(renderOAuthCallbackHtml(false, 'Sunucuda TikTok OAuth anahtarları yapılandırılmamış.'));
    return;
  }
  res.redirect(302, payload.url);
}

export async function oauthCallbackHandler(req: Request, res: Response): Promise<void> {
  const clearNonce = () =>
    res.clearCookie(STATE_COOKIE_NAME, {
      httpOnly: true,
      secure: true,
      sameSite: 'none',
      path: '/auth/callback',
    });

  const incomingError = typeof req.query.error === 'string' ? req.query.error : undefined;
  const incomingErrorDesc =
    typeof req.query.error_description === 'string' ? req.query.error_description : undefined;
  if (incomingError) {
    clearNonce();
    res
      .status(400)
      .send(renderOAuthCallbackHtml(false, incomingErrorDesc || `TikTok yetkilendirme reddedildi (${incomingError}).`));
    return;
  }

  const code = typeof req.query.code === 'string' ? req.query.code : undefined;
  const incomingState = typeof req.query.state === 'string' ? req.query.state : undefined;
  const cookieNonce = (req.cookies as Record<string, string | undefined> | undefined)?.[
    STATE_COOKIE_NAME
  ];

  const check = consumeOAuthStateAndPkce(incomingState, cookieNonce);
  clearNonce();

  if (!check.valid || !code) {
    res
      .status(400)
      .send(
        renderOAuthCallbackHtml(
          false,
          'Güvenlik doğrulaması (state/PKCE) başarısız veya süresi doldu. Lütfen tekrar giriş yapın.'
        )
      );
    return;
  }

  const cfg = getOAuthConfig();
  if (!cfg.configured) {
    res
      .status(500)
      .send(renderOAuthCallbackHtml(false, 'Sunucuda TikTok OAuth anahtarları yapılandırılmamış.'));
    return;
  }

  try {
    const body = new URLSearchParams({
      client_key: cfg.clientKey,
      client_secret: cfg.clientSecret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: cfg.redirectUri,
      code_verifier: check.codeVerifier,
    });

    const tokenResp = await fetch(TIKTOK_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(15000),
    });

    const rawText = await tokenResp.text();
    let tokenJson: {
      access_token?: string;
      refresh_token?: string;
      open_id?: string;
      scope?: string;
      expires_in?: number;
      refresh_expires_in?: number;
      error?: string;
      error_description?: string;
    } = {};
    try {
      tokenJson = JSON.parse(rawText);
    } catch {
      res
        .status(500)
        .send(renderOAuthCallbackHtml(false, 'TikTok token yanıtı çözümlenemedi.'));
      return;
    }

    if (!tokenResp.ok || !tokenJson.access_token || !tokenJson.open_id) {
      res
        .status(400)
        .send(
          renderOAuthCallbackHtml(
            false,
            tokenJson.error_description || tokenJson.error || 'TikTok erişim anahtarı alınamadı.'
          )
        );
      return;
    }

    const grantedScopes = tokenJson.scope
      ? tokenJson.scope.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean)
      : cfg.scopes;

    const userRes = await fetchTikTokAuthorizedUser(
      tokenJson.access_token,
      tokenJson.open_id,
      grantedScopes
    );
    const user: TikTokConnectedUser = userRes.ok
      ? userRes.user
      : mapTikTokUser({ open_id: tokenJson.open_id }, tokenJson.open_id);

    const now = Date.now();
    const sessionId = crypto.randomBytes(32).toString('hex');
    const sessionData: StoredSessionData = {
      sessionId,
      openId: tokenJson.open_id,
      accessToken: tokenJson.access_token,
      refreshToken: tokenJson.refresh_token || null,
      scopes: grantedScopes,
      accessExpiresAtMs: now + Math.max(60, Number(tokenJson.expires_in) || 86400) * 1000,
      refreshExpiresAtMs: tokenJson.refresh_expires_in
        ? now + Number(tokenJson.refresh_expires_in) * 1000
        : null,
      user,
      updatedAtMs: now,
      sessionExpiresAtMs: now + SESSION_TTL_MS,
    };
    saveSession(sessionData);

    res.cookie(SESSION_COOKIE_NAME, sessionId, {
      httpOnly: true,
      secure: true,
      sameSite: 'none',
      path: '/',
      maxAge: SESSION_TTL_MS,
    });
    res.send(renderOAuthCallbackHtml(true, undefined, check.returnOrigin));
  } catch (err) {
    console.error('TikTok OAuth callback error:', err);
    res
      .status(500)
      .send(
        renderOAuthCallbackHtml(
          false,
          'TikTok sunucusuyla iletişim sırasında hata oluştu.',
          check.returnOrigin
        )
      );
  }
}

export async function getAuthStatusHandler(req: Request, res: Response): Promise<void> {
  const cfg = getOAuthConfig();
  const sessionId = (req.cookies as Record<string, string | undefined> | undefined)?.[
    SESSION_COOKIE_NAME
  ];
  let session = loadSession(sessionId);

  if (!cfg.configured) {
    const status: TikTokAuthStatus = {
      configured: false,
      authenticated: false,
      sessionStatus: 'not_configured',
      user: null,
      grantedScopes: [],
      expiresAt: null,
      refreshExpiresAt: null,
      redirectUri: cfg.redirectUri,
      capabilities: buildCapabilities([]),
      missingEnvVars: cfg.missingEnvVars,
    };
    res.json(status);
    return;
  }

  if (!session) {
    const status: TikTokAuthStatus = {
      configured: true,
      authenticated: false,
      sessionStatus: 'unauthenticated',
      user: null,
      grantedScopes: [],
      expiresAt: null,
      refreshExpiresAt: null,
      redirectUri: cfg.redirectUri,
      capabilities: buildCapabilities([]),
    };
    res.json(status);
    return;
  }

  // Silently refresh access token if expiring within 5 minutes
  if (session.accessExpiresAtMs <= Date.now() + 5 * 60 * 1000) {
    const refreshed = await refreshSessionTokens(session);
    if (refreshed) {
      session = refreshed;
    } else if (session.accessExpiresAtMs <= Date.now()) {
      const status: TikTokAuthStatus = {
        configured: true,
        authenticated: false,
        sessionStatus: 'expired',
        user: session.user,
        grantedScopes: session.scopes,
        expiresAt: new Date(session.accessExpiresAtMs).toISOString(),
        refreshExpiresAt: session.refreshExpiresAtMs
          ? new Date(session.refreshExpiresAtMs).toISOString()
          : null,
        redirectUri: cfg.redirectUri,
        capabilities: buildCapabilities(session.scopes),
        lastError: 'Oturum süresi doldu. Lütfen yeniden giriş yapın.',
      };
      res.json(status);
      return;
    }
  }

  const status: TikTokAuthStatus = {
    configured: true,
    authenticated: true,
    sessionStatus: 'active',
    user: session.user,
    grantedScopes: session.scopes,
    expiresAt: new Date(session.accessExpiresAtMs).toISOString(),
    refreshExpiresAt: session.refreshExpiresAtMs
      ? new Date(session.refreshExpiresAtMs).toISOString()
      : null,
    redirectUri: cfg.redirectUri,
    capabilities: buildCapabilities(session.scopes),
  };
  res.json(status);
}

export async function refreshAuthHandler(req: Request, res: Response): Promise<void> {
  if (!isAllowedRequestOrigin(resolveRequestOrigin(req))) {
    res.status(403).json({ error: 'Geçersiz istek kaynağı.' });
    return;
  }
  const sessionId = (req.cookies as Record<string, string | undefined> | undefined)?.[
    SESSION_COOKIE_NAME
  ];
  let session = loadSession(sessionId);
  if (!session) {
    res.status(401).json({ error: 'Aktif TikTok oturumu bulunamadı.' });
    return;
  }

  if (session.refreshToken && session.accessExpiresAtMs <= Date.now() + 30 * 60 * 1000) {
    const refreshed = await refreshSessionTokens(session);
    if (refreshed) session = refreshed;
  }

  const userRes = await fetchTikTokAuthorizedUser(
    session.accessToken,
    session.openId,
    session.scopes
  );
  if (!userRes.ok) {
    // Try refresh once on token failure
    const refreshed = await refreshSessionTokens(session);
    if (refreshed) {
      session = refreshed;
      const retry = await fetchTikTokAuthorizedUser(
        session.accessToken,
        session.openId,
        session.scopes
      );
      if (retry.ok) {
        session = { ...session, user: retry.user, updatedAtMs: Date.now() };
        saveSession(session);
        await getAuthStatusHandler(req, res);
        return;
      }
    }
    res.status(401).json({ error: userRes.error });
    return;
  }

  session = { ...session, user: userRes.user, updatedAtMs: Date.now() };
  saveSession(session);
  await getAuthStatusHandler(req, res);
}

export async function logoutAuthHandler(req: Request, res: Response): Promise<void> {
  if (!isAllowedRequestOrigin(resolveRequestOrigin(req))) {
    res.status(403).json({ error: 'Geçersiz istek kaynağı.' });
    return;
  }
  const sessionId = (req.cookies as Record<string, string | undefined> | undefined)?.[
    SESSION_COOKIE_NAME
  ];
  const session = loadSession(sessionId);
  const cfg = getOAuthConfig();

  if (session && cfg.configured) {
    try {
      const body = new URLSearchParams({
        client_key: cfg.clientKey,
        client_secret: cfg.clientSecret,
        token: session.accessToken,
      });
      await fetch(TIKTOK_REVOKE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      // Best-effort revoke; always clear local session
    }
  }

  deleteSession(sessionId);
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    path: '/',
  });
  res.json({ ok: true });
}
