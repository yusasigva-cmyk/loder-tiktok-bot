import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildUserInfoUrl,
  consumeOAuthStateAndPkce,
  createOAuthStateAndPkce,
  getOAuthConfig,
  getRedirectUri,
  isAllowedRequestOrigin,
} from './tiktokOAuth.ts';

describe('TikTok OAuth 2.0 (Render backend)', () => {
  it('defaults to Render callback URI and user.info.basic scope', () => {
    const prevAppUrl = process.env.APP_URL;
    const prevScopes = process.env.TIKTOK_OAUTH_SCOPES;
    delete process.env.APP_URL;
    delete process.env.TIKTOK_OAUTH_SCOPES;

    try {
      assert.equal(
        getRedirectUri('/auth/callback'),
        'https://loder-tiktok-bot.onrender.com/auth/callback'
      );
      const cfg = getOAuthConfig();
      assert.deepEqual(cfg.scopes, ['user.info.basic']);
      assert.equal(cfg.redirectUri, 'https://loder-tiktok-bot.onrender.com/auth/callback');
    } finally {
      if (prevAppUrl !== undefined) process.env.APP_URL = prevAppUrl;
      if (prevScopes !== undefined) process.env.TIKTOK_OAUTH_SCOPES = prevScopes;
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
    const pair = createOAuthStateAndPkce('https://loder-tiktok-bot.vercel.app');
    assert.ok(pair.state.length >= 32);
    assert.ok(pair.nonce.length >= 32);
    assert.ok(pair.codeChallenge.length >= 32);

    // Wrong nonce fails and consumes state (single-use)
    const bad = consumeOAuthStateAndPkce(pair.state, 'wrong_nonce');
    assert.equal(bad.valid, false);
    const replayAfterBad = consumeOAuthStateAndPkce(pair.state, pair.nonce);
    assert.equal(replayAfterBad.valid, false);

    // Valid pair succeeds once and returns verified returnOrigin
    const pair2 = createOAuthStateAndPkce('https://loder-tiktok-bot.vercel.app');
    const ok = consumeOAuthStateAndPkce(pair2.state, pair2.nonce);
    assert.equal(ok.valid, true);
    if (ok.valid) {
      assert.ok(ok.codeVerifier.length >= 40);
      assert.equal(ok.returnOrigin, 'https://loder-tiktok-bot.vercel.app');
    }
    // Replay rejected
    assert.equal(consumeOAuthStateAndPkce(pair2.state, pair2.nonce).valid, false);
  });

  it('validates strict origin allowlist and falls back safely for untrusted returnOrigin', () => {
    assert.equal(isAllowedRequestOrigin('https://loder-tiktok-bot.vercel.app'), true);
    assert.equal(isAllowedRequestOrigin('https://loder-tiktok-bot.onrender.com'), true);
    assert.equal(isAllowedRequestOrigin('https://evil.example.com'), false);
    assert.equal(isAllowedRequestOrigin('*'), false);

    const pair = createOAuthStateAndPkce('https://evil.example.com');
    const consumed = consumeOAuthStateAndPkce(pair.state, pair.nonce);
    assert.equal(consumed.valid, true);
    if (consumed.valid) {
      assert.equal(consumed.returnOrigin, 'https://loder-tiktok-bot.vercel.app');
    }
  });
});
