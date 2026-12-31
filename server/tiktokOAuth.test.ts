import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import cookieParser from 'cookie-parser';
import express from 'express';
import {
  buildUserInfoUrl,
  consumeOAuthStateAndPkce,
  corsAllowlistMiddleware,
  createOAuthStateAndPkce,
  getAppUrl,
  getAuthStatusHandler,
  getAuthUrlHandler,
  getOAuthConfig,
  getRedirectUri,
  isAllowedRequestOrigin,
  loginRedirectHandler,
  logoutAuthHandler,
  oauthCallbackHandler,
  refreshAuthHandler,
} from './tiktokOAuth.ts';

const AISTUDIO_DEV_ORIGIN =
  'https://ais-dev-t445nhxae726hl4tf4q6j5-654097402433.europe-west2.run.app';
const AISTUDIO_PRE_ORIGIN =
  'https://ais-pre-t445nhxae726hl4tf4q6j5-654097402433.europe-west2.run.app';
const VERCEL_ORIGIN = 'https://loder-tiktok-bot.vercel.app';
const RENDER_ORIGIN = 'https://loder-tiktok-bot.onrender.com';

async function withTestServer<T>(fn: (baseUrl: string) => Promise<T>): Promise<T> {
  const app = express();
  app.use(corsAllowlistMiddleware);
  app.use(express.json());
  app.use(cookieParser());
  app.get('/api/auth/status', getAuthStatusHandler);
  app.get('/api/auth/url', getAuthUrlHandler);
  app.get('/api/auth/login', loginRedirectHandler);
  app.get('/auth/callback', oauthCallbackHandler);
  app.post('/api/auth/refresh', refreshAuthHandler);
  app.post('/api/auth/logout', logoutAuthHandler);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Test sunucusu adresi alınamadı.');
  }
  try {
    return await fn(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('TikTok OAuth 2.0 (Render backend)', () => {
  it('defaults to Render callback URI and user.info.basic scope even if APP_URL points to a preview host', () => {
    const prevAppUrl = process.env.APP_URL;
    const prevScopes = process.env.TIKTOK_OAUTH_SCOPES;
    delete process.env.APP_URL;
    delete process.env.TIKTOK_OAUTH_SCOPES;

    try {
      assert.equal(getRedirectUri('/auth/callback'), `${RENDER_ORIGIN}/auth/callback`);
      const cfg = getOAuthConfig();
      assert.deepEqual(cfg.scopes, ['user.info.basic']);
      assert.equal(cfg.redirectUri, `${RENDER_ORIGIN}/auth/callback`);

      // Preview frontend hosts must never override the backend OAuth callback URI
      process.env.APP_URL = AISTUDIO_DEV_ORIGIN;
      assert.equal(getAppUrl(), RENDER_ORIGIN);
      assert.equal(getRedirectUri('/auth/callback'), `${RENDER_ORIGIN}/auth/callback`);
    } finally {
      if (prevAppUrl !== undefined) process.env.APP_URL = prevAppUrl;
      else delete process.env.APP_URL;
      if (prevScopes !== undefined) process.env.TIKTOK_OAUTH_SCOPES = prevScopes;
      else delete process.env.TIKTOK_OAUTH_SCOPES;
    }
  });

  it('requests only authorized user/info fields per granted scope', () => {
    const basicUrl = new URL(buildUserInfoUrl(['user.info.basic']));
    assert.equal(
      basicUrl.searchParams.get('fields'),
      'open_id,union_id,avatar_url,display_name'
    );

    const fullUrl = new URL(
      buildUserInfoUrl(['user.info.basic', 'user.info.profile', 'user.info.stats'])
    );
    assert.equal(
      fullUrl.searchParams.get('fields'),
      'open_id,union_id,avatar_url,display_name,username,bio_description,profile_deep_link,is_verified,follower_count,following_count,likes_count,video_count'
    );
  });

  it('enforces single-use CSRF state, constant-time nonce, and PKCE verifier', () => {
    const pair = createOAuthStateAndPkce(AISTUDIO_DEV_ORIGIN);
    assert.ok(pair.state.length >= 32);
    assert.ok(pair.nonce.length >= 32);
    assert.ok(pair.codeChallenge.length >= 32);

    // Wrong nonce fails and consumes state (single-use)
    const bad = consumeOAuthStateAndPkce(pair.state, 'wrong_nonce');
    assert.equal(bad.valid, false);
    const replayAfterBad = consumeOAuthStateAndPkce(pair.state, pair.nonce);
    assert.equal(replayAfterBad.valid, false);

    // Valid pair succeeds once and returns verified returnOrigin
    const pair2 = createOAuthStateAndPkce(AISTUDIO_DEV_ORIGIN);
    const ok = consumeOAuthStateAndPkce(pair2.state, pair2.nonce);
    assert.equal(ok.valid, true);
    if (ok.valid) {
      assert.ok(ok.codeVerifier.length >= 40);
      assert.equal(ok.returnOrigin, AISTUDIO_DEV_ORIGIN);
    }
    // Replay rejected
    assert.equal(consumeOAuthStateAndPkce(pair2.state, pair2.nonce).valid, false);
  });

  it('validates strict origin allowlist incl. exact AI Studio origins and ALLOWED_ORIGINS, rejecting wildcards', () => {
    const prevAllowed = process.env.ALLOWED_ORIGINS;
    process.env.ALLOWED_ORIGINS =
      '*, https://custom-preview.example.app/, https://ais-dev-extra123.europe-west2.run.app';
    try {
      assert.equal(isAllowedRequestOrigin(VERCEL_ORIGIN), true);
      assert.equal(isAllowedRequestOrigin(RENDER_ORIGIN), true);
      assert.equal(isAllowedRequestOrigin(AISTUDIO_DEV_ORIGIN), true);
      assert.equal(isAllowedRequestOrigin(AISTUDIO_PRE_ORIGIN), true);
      assert.equal(isAllowedRequestOrigin('https://custom-preview.example.app'), true);
      assert.equal(isAllowedRequestOrigin('https://ais-dev-extra123.europe-west2.run.app'), true);
      assert.equal(isAllowedRequestOrigin('https://evil.example.com'), false);
      assert.equal(isAllowedRequestOrigin('https://*.example.com'), false);
      assert.equal(isAllowedRequestOrigin('*'), false);

      const pair = createOAuthStateAndPkce('https://evil.example.com');
      const consumed = consumeOAuthStateAndPkce(pair.state, pair.nonce);
      assert.equal(consumed.valid, true);
      if (consumed.valid) {
        assert.equal(consumed.returnOrigin, VERCEL_ORIGIN);
      }
    } finally {
      if (prevAllowed !== undefined) process.env.ALLOWED_ORIGINS = prevAllowed;
      else delete process.env.ALLOWED_ORIGINS;
    }
  });

  it('answers OPTIONS preflight with exact origin + credentials (never *) and blocks untrusted origins', async () => {
    const endpoints = [
      '/api/auth/status',
      '/api/auth/login',
      '/api/auth/url',
      '/api/auth/refresh',
      '/api/auth/logout',
    ];
    const allowedOrigins = [VERCEL_ORIGIN, AISTUDIO_DEV_ORIGIN, AISTUDIO_PRE_ORIGIN];

    await withTestServer(async (baseUrl) => {
      for (const origin of allowedOrigins) {
        for (const path of endpoints) {
          const res = await fetch(`${baseUrl}${path}`, {
            method: 'OPTIONS',
            headers: {
              Origin: origin,
              'Access-Control-Request-Method': path.endsWith('refresh') || path.endsWith('logout') ? 'POST' : 'GET',
            },
          });
          assert.equal(res.status, 204, `Expected 204 for OPTIONS ${path} from ${origin}`);
          assert.equal(res.headers.get('access-control-allow-origin'), origin);
          assert.notEqual(res.headers.get('access-control-allow-origin'), '*');
          assert.equal(res.headers.get('access-control-allow-credentials'), 'true');
          assert.match(res.headers.get('vary') || '', /Origin/i);
        }
      }

      const blocked = await fetch(`${baseUrl}/api/auth/status`, {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://evil.example.com',
          'Access-Control-Request-Method': 'GET',
        },
      });
      assert.equal(blocked.status, 403);
      assert.equal(blocked.headers.get('access-control-allow-origin'), null);
    });
  });

  it('handles OAuth status, authorize URL, login redirect, invalid callback, and logout origin enforcement', async () => {
    const prevKey = process.env.TIKTOK_CLIENT_KEY;
    const prevSecret = process.env.TIKTOK_CLIENT_SECRET;
    process.env.TIKTOK_CLIENT_KEY = 'test_dummy_key_not_real';
    process.env.TIKTOK_CLIENT_SECRET = 'test_dummy_secret_not_real';

    try {
      await withTestServer(async (baseUrl) => {
        // 1. Status with credentials CORS header
        const statusRes = await fetch(`${baseUrl}/api/auth/status`, {
          headers: { Origin: AISTUDIO_DEV_ORIGIN },
        });
        assert.equal(statusRes.status, 200);
        assert.equal(statusRes.headers.get('access-control-allow-origin'), AISTUDIO_DEV_ORIGIN);
        assert.equal(statusRes.headers.get('access-control-allow-credentials'), 'true');
        const statusJson = (await statusRes.json()) as {
          configured: boolean;
          authenticated: boolean;
          redirectUri: string;
        };
        assert.equal(statusJson.configured, true);
        assert.equal(statusJson.authenticated, false);
        assert.equal(statusJson.redirectUri, `${RENDER_ORIGIN}/auth/callback`);

        // 2. Authorize URL sets HttpOnly SameSite=None Secure state cookie & PKCE S256
        const urlRes = await fetch(`${baseUrl}/api/auth/url`, {
          headers: { Origin: AISTUDIO_DEV_ORIGIN },
        });
        assert.equal(urlRes.status, 200);
        assert.equal(urlRes.headers.get('access-control-allow-origin'), AISTUDIO_DEV_ORIGIN);
        const setCookie = urlRes.headers.get('set-cookie') || '';
        assert.match(setCookie, /oauth_state_nonce=/);
        assert.match(setCookie, /HttpOnly/i);
        assert.match(setCookie, /Secure/i);
        assert.match(setCookie, /SameSite=None/i);
        const urlJson = (await urlRes.json()) as { url: string; scopes: string[] };
        const parsedAuthUrl = new URL(urlJson.url);
        assert.equal(parsedAuthUrl.searchParams.get('scope'), 'user.info.basic');
        assert.equal(parsedAuthUrl.searchParams.get('code_challenge_method'), 'S256');
        assert.equal(
          parsedAuthUrl.searchParams.get('redirect_uri'),
          `${RENDER_ORIGIN}/auth/callback`
        );

        // 3. Top-level /api/auth/login returns 302 to TikTok authorize
        const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
          headers: { Origin: AISTUDIO_DEV_ORIGIN },
          redirect: 'manual',
        });
        assert.equal(loginRes.status, 302);
        const loc = loginRes.headers.get('location') || '';
        assert.match(loc, /^https:\/\/www\.tiktok\.com\/v2\/auth\/authorize\//);

        // 4. Callback rejects invalid state cleanly
        const badCb = await fetch(`${baseUrl}/auth/callback?code=fake&state=invalid_state`);
        assert.equal(badCb.status, 400);

        // 5. Logout rejects untrusted origin and succeeds + clears cookie for allowed AI Studio origin
        const badLogout = await fetch(`${baseUrl}/api/auth/logout`, {
          method: 'POST',
          headers: { Origin: 'https://evil.example.com' },
        });
        assert.equal(badLogout.status, 403);

        const okLogout = await fetch(`${baseUrl}/api/auth/logout`, {
          method: 'POST',
          headers: { Origin: AISTUDIO_DEV_ORIGIN },
        });
        assert.equal(okLogout.status, 200);
        assert.equal(okLogout.headers.get('access-control-allow-origin'), AISTUDIO_DEV_ORIGIN);
        assert.equal(okLogout.headers.get('access-control-allow-credentials'), 'true');
        assert.match(okLogout.headers.get('set-cookie') || '', /oauth_session=;/);
      });
    } finally {
      if (prevKey !== undefined) process.env.TIKTOK_CLIENT_KEY = prevKey;
      else delete process.env.TIKTOK_CLIENT_KEY;
      if (prevSecret !== undefined) process.env.TIKTOK_CLIENT_SECRET = prevSecret;
      else delete process.env.TIKTOK_CLIENT_SECRET;
    }
  });
});
