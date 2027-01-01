import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Request, Response } from 'express';
import {
  getLiveChatConnectorStatus,
  getLiveChatSendCapability,
  handleLiveChatSend,
} from './liveChat.ts';
import {
  isAppModerator,
  isUserWhitelisted,
  updateModerationSettings,
} from './moderationSettings.ts';

function createMockRes() {
  let statusCode = 200;
  let body: Record<string, unknown> | null = null;
  const res = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(payload: Record<string, unknown>) {
      body = payload;
      return this;
    },
  } as unknown as Response;
  return {
    res,
    getStatus: () => statusCode,
    getBody: () => body,
  };
}

function withEnv(
  overrides: Record<string, string | undefined>,
  fn: () => Promise<void> | void
): Promise<void> | void {
  const prev: Record<string, string | undefined> = {};
  for (const key of Object.keys(overrides)) {
    prev[key] = process.env[key];
    const next = overrides[key];
    if (next === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = next;
    }
  }
  const restore = () => {
    for (const key of Object.keys(overrides)) {
      if (prev[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = prev[key];
      }
    }
  };
  try {
    const out = fn();
    if (out && typeof (out as Promise<void>).finally === 'function') {
      return (out as Promise<void>).finally(restore);
    }
    restore();
    return out;
  } catch (err) {
    restore();
    throw err;
  }
}

describe('LIVE screen honest chat send & app moderators', () => {
  it('normalizes and tracks appModerators separately from whitelistUsers', () => {
    const updated = updateModerationSettings({
      appModerators: ['@Mod_One', 'mod_one', '  @Second.Mod! '],
      whitelistUsers: ['white_only_user'],
    });
    assert.deepEqual(updated.appModerators, ['mod_one', 'second.mod']);
    assert.equal(isAppModerator('@MOD_ONE'), true);
    assert.equal(isAppModerator('second.mod'), true);
    assert.equal(isAppModerator('white_only_user'), false);
    assert.equal(isUserWhitelisted('mod_one'), false);

    // Clean up test list
    updateModerationSettings({ appModerators: [], whitelistUsers: [] });
    assert.equal(isAppModerator('mod_one'), false);
  });

  it('exposes honest chatSendSupported: false and officialChatSendSupported: false when unconfigured', () => {
    withEnv(
      {
        EULERSTREAM_API_KEY: undefined,
        TIKTOK_SESSION_ID: undefined,
        TIKTOK_TT_TARGET_IDC: undefined,
      },
      () => {
        const cap = getLiveChatSendCapability();
        assert.equal(cap.officialChatSendSupported, false);
        assert.equal(cap.chatSendSupported, false);
        assert.equal(cap.chatSendMode, 'none');

        const status = getLiveChatConnectorStatus('real.blex') as {
          officialChatSendSupported?: boolean;
          chatSendSupported?: boolean;
          chatSendMode?: string;
          chatSendReason?: string;
        };
        assert.equal(status.officialChatSendSupported, false);
        assert.equal(status.chatSendSupported, false);
        assert.equal(status.chatSendMode, 'none');
        assert.ok(typeof status.chatSendReason === 'string' && status.chatSendReason.length > 10);
      }
    );
  });

  it('only enables unofficial_euler_session when all 3 session credentials are set', () => {
    withEnv(
      {
        EULERSTREAM_API_KEY: 'test_key_placeholder',
        TIKTOK_SESSION_ID: undefined,
        TIKTOK_TT_TARGET_IDC: undefined,
      },
      () => {
        const partial = getLiveChatSendCapability();
        assert.equal(partial.officialChatSendSupported, false);
        assert.equal(partial.chatSendSupported, false);
        assert.equal(partial.chatSendMode, 'none');
      }
    );

    withEnv(
      {
        EULERSTREAM_API_KEY: 'test_key_placeholder',
        TIKTOK_SESSION_ID: 'test_session_placeholder',
        TIKTOK_TT_TARGET_IDC: 'useast2a',
      },
      () => {
        const full = getLiveChatSendCapability();
        assert.equal(full.officialChatSendSupported, false);
        assert.equal(full.chatSendSupported, true);
        assert.equal(full.chatSendMode, 'unofficial_euler_session');
      }
    );
  });

  it('rejects chat send attempts honestly with 400/403 when unconfigured and never fakes success', async () => {
    await withEnv(
      {
        EULERSTREAM_API_KEY: undefined,
        TIKTOK_SESSION_ID: undefined,
        TIKTOK_TT_TARGET_IDC: undefined,
      },
      async () => {
        const badHandle = createMockRes();
        await handleLiveChatSend(
          { params: { handle: '!!!' }, body: { text: 'selam' }, headers: {} } as unknown as Request,
          badHandle.res
        );
        assert.equal(badHandle.getStatus(), 400);
        assert.equal(badHandle.getBody()?.supported, false);

        const emptyText = createMockRes();
        await handleLiveChatSend(
          { params: { handle: 'real.blex' }, body: { text: '   ' }, headers: {} } as unknown as Request,
          emptyText.res
        );
        assert.equal(emptyText.getStatus(), 400);

        const tooLong = createMockRes();
        await handleLiveChatSend(
          {
            params: { handle: 'real.blex' },
            body: { text: 'a'.repeat(201) },
            headers: {},
          } as unknown as Request,
          tooLong.res
        );
        assert.equal(tooLong.getStatus(), 400);

        const honestReject = createMockRes();
        await handleLiveChatSend(
          {
            params: { handle: 'real.blex' },
            body: { text: 'Merhaba yayın!' },
            headers: {},
          } as unknown as Request,
          honestReject.res
        );
        assert.equal(honestReject.getStatus(), 403);
        assert.equal(honestReject.getBody()?.ok, false);
        assert.equal(honestReject.getBody()?.supported, false);
        assert.equal(honestReject.getBody()?.officialSupported, false);
        assert.equal(honestReject.getBody()?.mode, 'none');
      }
    );
  });

  it('requires admin auth (401) and active room session (409) when send credentials are set', async () => {
    const adminToken = 'test-admin-token-12345';
    await withEnv(
      {
        EULERSTREAM_API_KEY: 'test_key_placeholder',
        TIKTOK_SESSION_ID: 'test_session_placeholder',
        TIKTOK_TT_TARGET_IDC: 'useast2a',
        MODERATION_ADMIN_TOKEN: adminToken,
      },
      async () => {
        const unauth = createMockRes();
        await handleLiveChatSend(
          {
            params: { handle: 'real.blex' },
            body: { text: 'Merhaba!' },
            headers: {},
          } as unknown as Request,
          unauth.res
        );
        assert.equal(unauth.getStatus(), 401);
        assert.equal(unauth.getBody()?.ok, false);

        const noSession = createMockRes();
        await handleLiveChatSend(
          {
            params: { handle: 'offline_test_room_999' },
            body: { text: 'Merhaba!' },
            headers: { 'x-moderation-admin-token': adminToken },
          } as unknown as Request,
          noSession.res
        );
        assert.equal(noSession.getStatus(), 409);
        assert.equal(noSession.getBody()?.ok, false);

        const { adminTokenLoginHandler } = await import('./moderationAuth.ts');
        let setCookie = '';
        const loginMockRes = {
          setHeader() {
            return this;
          },
          append(name: string, val: string) {
            if (name.toLowerCase() === 'set-cookie') setCookie = val;
            return this;
          },
          status() {
            return this;
          },
          json() {
            return this;
          },
        } as unknown as Response;
        adminTokenLoginHandler(
          { body: { token: adminToken }, headers: {} } as unknown as Request,
          loginMockRes
        );
        const cookiePair = setCookie.split(';')[0];
        assert.ok(cookiePair.includes('='));

        const cookieNoCsrf = createMockRes();
        await handleLiveChatSend(
          {
            params: { handle: 'offline_test_room_999' },
            body: { text: 'Merhaba!' },
            headers: { cookie: cookiePair },
          } as unknown as Request,
          cookieNoCsrf.res
        );
        assert.equal(cookieNoCsrf.getStatus(), 403);

        const cookieWithCsrf = createMockRes();
        await handleLiveChatSend(
          {
            params: { handle: 'offline_test_room_999' },
            body: { text: 'Merhaba!' },
            headers: { cookie: cookiePair, 'x-requested-with': 'LODER' },
          } as unknown as Request,
          cookieWithCsrf.res
        );
        assert.equal(cookieWithCsrf.getStatus(), 409);
      }
    );
  });
});
