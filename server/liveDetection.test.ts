import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyLinkMicArmies,
  applyLinkMicBattle,
} from './livePk.ts';
import {
  classifyRoomInfoStatus,
  clearAllRoomIdCache,
  clearCachedRoomId,
  extractRoomIdFromAppLinksHtml,
  extractRoomIdFromProfileHtml,
  extractRoomStateFromSigiHtml,
  getCachedRoomId,
  isValidRoomId,
  normalizeResolverHandle,
  setCachedRoomId,
} from './tiktokLiveResolver.ts';

describe('tiktokLiveResolver helpers', () => {
  it('normalizes handles and URLs safely', () => {
    assert.equal(normalizeResolverHandle('@Real.Blex'), 'real.blex');
    assert.equal(
      normalizeResolverHandle('https://www.tiktok.com/@AlArabiya/live?ref=test'),
      'alarabiya'
    );
    assert.equal(normalizeResolverHandle('https://m.tiktok.com/@user_123'), 'user_123');
    assert.equal(normalizeResolverHandle('  @bad<script>  '), 'badscript');
  });

  it('validates numeric room IDs', () => {
    assert.equal(isValidRoomId('7725474984252050196'), true);
    assert.equal(isValidRoomId(7725474984252050196n.toString()), true);
    assert.equal(isValidRoomId('0'), false);
    assert.equal(isValidRoomId('12345'), false);
    assert.equal(isValidRoomId('abc7725474984252050196'), false);
    assert.equal(isValidRoomId(null), false);
    assert.equal(isValidRoomId(undefined), false);
  });

  it('extracts room_id from AppLinks meta tags and ignores og:title', () => {
    const androidHtml = `
      <html><head>
        <meta property="og:title" content="user is LIVE | TikTok" />
        <meta property="al:android:url" content="snssdk1233://live?room_id=7725474984252050196&amp;enter_from=share" />
      </head></html>
    `;
    assert.equal(extractRoomIdFromAppLinksHtml(androidHtml), '7725474984252050196');

    const iosReversedAttrs = `
      <meta content="snssdk1233://live?enter_method=link&amp;room_id=7412345678901234567" property="al:ios:url" />
    `;
    assert.equal(extractRoomIdFromAppLinksHtml(iosReversedAttrs), '7412345678901234567');

    // Offline pages still emit "is LIVE" in og:title — must return null!
    const ogTitleOnlyOffline = `
      <html><head>
        <meta property="og:title" content="trthaber is LIVE | TikTok" />
        <meta property="og:description" content="Watch LIVE!" />
      </head></html>
    `;
    assert.equal(extractRoomIdFromAppLinksHtml(ogTitleOnlyOffline), null);

    // Invalid/zero room_id must be rejected
    const zeroRoomId = `<meta property="al:android:url" content="snssdk1233://live?room_id=0" />`;
    assert.equal(extractRoomIdFromAppLinksHtml(zeroRoomId), null);
  });

  it('extracts roomId from profile __UNIVERSAL_DATA_FOR_REHYDRATION__ JSON', () => {
    const valid = `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({
      __DEFAULT_SCOPE__: {
        'webapp.user-detail': {
          userInfo: {
            user: { uniqueId: 'streamer', roomId: '7654321098765432109' },
          },
        },
      },
    })}</script>`;
    assert.equal(extractRoomIdFromProfileHtml(valid), '7654321098765432109');

    const empty = `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({
      __DEFAULT_SCOPE__: {
        'webapp.user-detail': {
          userInfo: { user: { uniqueId: 'offline_user', roomId: '' } },
        },
      },
    })}</script>`;
    assert.equal(extractRoomIdFromProfileHtml(empty), null);

    const malformed = `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">{broken json</script>`;
    assert.equal(extractRoomIdFromProfileHtml(malformed), null);
  });

  it('extracts SIGI_STATE room metadata and returns null on stripped shells', () => {
    const liveSigi = `<script id="SIGI_STATE" type="application/json">${JSON.stringify({
      LiveRoom: {
        liveRoomUserInfo: {
          user: { uniqueId: 'testlive', nickname: 'Test Live', roomId: '7700112233445566778' },
          liveRoom: {
            status: 2,
            title: 'Canlı Sohbet',
            startTime: 1735689600,
            liveRoomStats: { userCount: 152 },
          },
        },
      },
      CurrentRoom: { enableChat: true, showLiveChat: true },
    })}</script>`;
    const parsedLive = extractRoomStateFromSigiHtml(liveSigi);
    assert.ok(parsedLive);
    assert.equal(parsedLive.statusCode, 2);
    assert.equal(parsedLive.roomId, '7700112233445566778');
    assert.equal(parsedLive.viewerCount, 152);
    assert.equal(parsedLive.enableChat, true);

    const offlineSigi = `<script id="SIGI_STATE" type="application/json">${JSON.stringify({
      LiveRoom: {
        liveRoomUserInfo: {
          user: { uniqueId: 'testoff', roomId: '7700112233445566779' },
          liveRoom: { status: 4, title: 'Bitti' },
        },
      },
    })}</script>`;
    assert.equal(extractRoomStateFromSigiHtml(offlineSigi)?.statusCode, 4);

    // Modern stripped desktop shell (1,155 bytes, no SIGI_STATE)
    assert.equal(extractRoomStateFromSigiHtml('<html><body></body></html>'), null);
  });

  it('classifies Webcast room status codes strictly', () => {
    assert.equal(classifyRoomInfoStatus(2), 'live');
    assert.equal(classifyRoomInfoStatus(4), 'ended');
    assert.equal(classifyRoomInfoStatus(1), 'unknown');
    assert.equal(classifyRoomInfoStatus(0), 'unknown');
    assert.equal(classifyRoomInfoStatus(null), 'unknown');
    assert.equal(classifyRoomInfoStatus(undefined), 'unknown');
  });

  it('manages roomId cache without storing isLive', () => {
    clearAllRoomIdCache();
    assert.equal(getCachedRoomId('real.blex'), null);
    setCachedRoomId('@Real.Blex', '7725474984252050196');
    assert.equal(getCachedRoomId('real.blex'), '7725474984252050196');
    setCachedRoomId('invalid_user', '123');
    assert.equal(getCachedRoomId('invalid_user'), null);
    clearCachedRoomId('REAL.BLEX');
    assert.equal(getCachedRoomId('real.blex'), null);
  });
});

describe('livePk armies payload compatibility', () => {
  it('supports plain object map armies in applyLinkMicBattle', () => {
    const state = applyLinkMicBattle(
      null,
      {
        battleId: '9988776655',
        action: 4,
        battleSettings: { status: 1, startTimeMs: 1735689600000, duration: 300 },
        anchorsInfo: [
          {
            key: '1001',
            value: { user: { userId: '1001', displayId: 'host_user', nickName: 'Host' } },
          },
          {
            key: '1002',
            value: { user: { userId: '1002', displayId: 'opp_user', nickName: 'Opp' } },
          },
        ],
        armies: {
          '1001': { anchorIdStr: '1001', hostscore: '250' },
          '1002': { anchorIdStr: '1002', hostscore: 180 },
        },
      },
      1735689605000,
      'host_user'
    );

    assert.ok(state);
    assert.equal(state.active, true);
    assert.equal(state.participants[0].uniqueId, 'host_user');
    assert.equal(state.participants[0].score, 250);
    assert.equal(state.participants[1].uniqueId, 'opp_user');
    assert.equal(state.participants[1].score, 180);
    assert.equal(state.totalScore, 430);
  });

  it('supports wrapper array armies in applyLinkMicArmies', () => {
    const initial = applyLinkMicBattle(
      null,
      {
        battleId: '5544332211',
        action: 4,
        battleSettings: { status: 1, duration: 300 },
        anchorsInfo: [
          { key: '2001', value: { user: { userId: '2001', displayId: 'alpha' } } },
          { key: '2002', value: { user: { userId: '2002', displayId: 'beta' } } },
        ],
      },
      1735689600000,
      'alpha'
    );

    const updated = applyLinkMicArmies(
      initial,
      {
        battleId: '5544332211',
        armies: [
          { key: '2001', value: { anchorIdStr: '2001', hostscore: '900' } },
          { key: '2002', value: { anchorIdStr: '2002', hostscore: '650' } },
        ],
      },
      1735689610000,
      'alpha'
    );

    assert.ok(updated);
    assert.equal(updated.participants[0].score, 900);
    assert.equal(updated.participants[1].score, 650);
    assert.equal(updated.totalScore, 1550);
  });
});
