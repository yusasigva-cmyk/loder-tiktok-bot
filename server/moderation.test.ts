import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ModerationSettings } from '../src/types.ts';
import {
  ModerationActionManager,
  type ModerationActionExecutor,
} from './moderationActions.ts';
import {
  detectContentViolation,
  ModerationEngine,
} from './moderationEngine.ts';
import {
  clearModerationLogs,
  getModerationAggregateFromLogs,
  listUserViolationHistory,
  recordModerationLog,
} from './moderationLogs.ts';

function makeSettings(overrides: Partial<ModerationSettings> = {}): ModerationSettings {
  return {
    enabled: true,
    autoPunishEnabled: true,
    spamEnabled: true,
    spamThreshold: 3,
    spamWindowMs: 5000,
    spamMaxIntervening: 1,
    muteDurationMinutes: 5,
    punishmentCooldownSec: 300,
    escalationEnabled: false,
    escalationWarnThreshold: 1,
    escalationShortMuteThreshold: 2,
    escalationShortMuteMinutes: 1,
    escalationLongMuteThreshold: 3,
    escalationLongMuteMinutes: 5,
    escalationBlacklistThreshold: 5,
    profanityEnabled: true,
    linkAdEnabled: true,
    aiClassifierEnabled: false,
    bannedWords: ['scamkelime'],
    whitelistUsers: ['guvenli_uye'],
    blacklistUsers: ['kara_uye'],
    updatedAt: new Date(1_700_000_000_000).toISOString(),
    ...overrides,
  };
}

function makeNoApiExecutor(): ModerationActionExecutor {
  return {
    supportsOfficialMute: false,
    async muteUser() {
      throw new Error('Must never be called when supportsOfficialMute is false');
    },
  };
}

function makeSuccessExecutor(calls: Array<{ uniqueId: string; durationMinutes: number }>): ModerationActionExecutor {
  return {
    supportsOfficialMute: true,
    async muteUser(req) {
      calls.push({ uniqueId: req.uniqueId, durationMinutes: req.durationMinutes });
      return {
        ok: true,
        detail: `Mock API: ${req.durationMinutes} dk susturma onaylandı.`,
      };
    },
  };
}

function makeFailingExecutor(shouldThrow = false): ModerationActionExecutor {
  return {
    supportsOfficialMute: true,
    async muteUser() {
      if (shouldThrow) throw new Error('Network timeout');
      return {
        ok: false,
        detail: 'Mock API: HTTP 403 yetki reddedildi.',
      };
    },
  };
}

describe('LODER AI Moderator — Spam & Window Rules', () => {
  it('detects 3 repeated Turkish/emoji messages within 5 seconds and reports honest no-API status', async () => {
    const engine = new ModerationEngine({
      settingsProvider: () => makeSettings(),
      actionManager: new ModerationActionManager(makeNoApiExecutor()),
      persistLogs: false,
    });
    engine.setRoomConnectionState('real.blex', true);
    const base = 1_700_000_000_000;

    const r1 = await engine.evaluateMessage({
      roomHandle: 'real.blex',
      uniqueId: 'ahmet',
      nickname: 'Ahmet',
      messageId: 'm1',
      text: 'İSTANBUL 🔥',
      isHost: false,
      isModerator: false,
      timestampMs: base,
    });
    assert.equal(r1.flagged, false);

    const r2 = await engine.evaluateMessage({
      roomHandle: 'real.blex',
      uniqueId: 'ahmet',
      nickname: 'Ahmet',
      messageId: 'm2',
      text: 'istanbul!! 🔥',
      isHost: false,
      isModerator: false,
      timestampMs: base + 1500,
    });
    assert.equal(r2.flagged, false);

    const r3 = await engine.evaluateMessage({
      roomHandle: 'real.blex',
      uniqueId: 'ahmet',
      nickname: 'Ahmet',
      messageId: 'm3',
      text: 'istanbul 🔥',
      isHost: false,
      isModerator: false,
      timestampMs: base + 4200,
    });
    assert.equal(r3.flagged, true);
    assert.equal(r3.category, 'spam');
    assert.equal(r3.actionStatus, 'unsupported_no_api_permission');
    assert.equal(r3.logEntry?.officialApiSupported, false);
    assert.equal(r3.logEntry?.notifierSent, true);
    assert.equal(r3.logEntry?.muteDurationMinutes, 5);
  });

  it('allows 1 different intervening message but breaks streak on 2 different messages', async () => {
    const engine = new ModerationEngine({
      settingsProvider: () => makeSettings(),
      actionManager: new ModerationActionManager(makeNoApiExecutor()),
      persistLogs: false,
    });
    engine.setRoomConnectionState('real.blex', true);
    const base = 1_700_000_000_000;

    // User 1: A, B, A, A -> flagged
    await engine.evaluateMessage({ roomHandle: 'real.blex', uniqueId: 'u1', nickname: 'U1', messageId: 'a1', text: 'abone olun', isHost: false, isModerator: false, timestampMs: base });
    await engine.evaluateMessage({ roomHandle: 'real.blex', uniqueId: 'u1', nickname: 'U1', messageId: 'a2', text: 'harika yayın', isHost: false, isModerator: false, timestampMs: base + 500 });
    await engine.evaluateMessage({ roomHandle: 'real.blex', uniqueId: 'u1', nickname: 'U1', messageId: 'a3', text: 'ABONE OLUN!', isHost: false, isModerator: false, timestampMs: base + 1200 });
    const hit = await engine.evaluateMessage({ roomHandle: 'real.blex', uniqueId: 'u1', nickname: 'U1', messageId: 'a4', text: 'abone olun', isHost: false, isModerator: false, timestampMs: base + 2000 });
    assert.equal(hit.flagged, true);
    assert.equal(hit.category, 'spam');

    // User 2: A, B, C, A, A -> NOT flagged
    await engine.evaluateMessage({ roomHandle: 'real.blex', uniqueId: 'u2', nickname: 'U2', messageId: 'b1', text: 'abone olun', isHost: false, isModerator: false, timestampMs: base });
    await engine.evaluateMessage({ roomHandle: 'real.blex', uniqueId: 'u2', nickname: 'U2', messageId: 'b2', text: 'birinci ara', isHost: false, isModerator: false, timestampMs: base + 300 });
    await engine.evaluateMessage({ roomHandle: 'real.blex', uniqueId: 'u2', nickname: 'U2', messageId: 'b3', text: 'ikinci ara', isHost: false, isModerator: false, timestampMs: base + 600 });
    await engine.evaluateMessage({ roomHandle: 'real.blex', uniqueId: 'u2', nickname: 'U2', messageId: 'b4', text: 'abone olun', isHost: false, isModerator: false, timestampMs: base + 900 });
    const noHit = await engine.evaluateMessage({ roomHandle: 'real.blex', uniqueId: 'u2', nickname: 'U2', messageId: 'b5', text: 'abone olun', isHost: false, isModerator: false, timestampMs: base + 1200 });
    assert.equal(noHit.flagged, false);
  });

  it('enforces the 5-second time window strictly', async () => {
    const engine = new ModerationEngine({
      settingsProvider: () => makeSettings(),
      actionManager: new ModerationActionManager(makeNoApiExecutor()),
      persistLogs: false,
    });
    engine.setRoomConnectionState('real.blex', true);
    const base = 1_700_000_000_000;

    await engine.evaluateMessage({ roomHandle: 'real.blex', uniqueId: 'slow', nickname: 'Slow', messageId: 's1', text: 'merhaba', isHost: false, isModerator: false, timestampMs: base });
    await engine.evaluateMessage({ roomHandle: 'real.blex', uniqueId: 'slow', nickname: 'Slow', messageId: 's2', text: 'merhaba', isHost: false, isModerator: false, timestampMs: base + 2500 });
    const late = await engine.evaluateMessage({ roomHandle: 'real.blex', uniqueId: 'slow', nickname: 'Slow', messageId: 's3', text: 'merhaba', isHost: false, isModerator: false, timestampMs: base + 5600 });
    assert.equal(late.flagged, false);
  });

  it('analyzes different users independently', async () => {
    const engine = new ModerationEngine({
      settingsProvider: () => makeSettings(),
      actionManager: new ModerationActionManager(makeNoApiExecutor()),
      persistLogs: false,
    });
    engine.setRoomConnectionState('real.blex', true);
    const base = 1_700_000_000_000;

    const r1 = await engine.evaluateMessage({ roomHandle: 'real.blex', uniqueId: 'ali', nickname: 'Ali', messageId: 'u_1', text: 'selam', isHost: false, isModerator: false, timestampMs: base });
    const r2 = await engine.evaluateMessage({ roomHandle: 'real.blex', uniqueId: 'veli', nickname: 'Veli', messageId: 'u_2', text: 'selam', isHost: false, isModerator: false, timestampMs: base + 200 });
    const r3 = await engine.evaluateMessage({ roomHandle: 'real.blex', uniqueId: 'ayse', nickname: 'Ayşe', messageId: 'u_3', text: 'selam', isHost: false, isModerator: false, timestampMs: base + 400 });

    assert.equal(r1.flagged, false);
    assert.equal(r2.flagged, false);
    assert.equal(r3.flagged, false);
  });
});

describe('LODER AI Moderator — Safe Mode, Exemptions & Action Outcomes', () => {
  it('switches to safe mode on broadcast disconnect and clears transient spam buffers', async () => {
    const calls: Array<{ uniqueId: string; durationMinutes: number }> = [];
    const engine = new ModerationEngine({
      settingsProvider: () => makeSettings(),
      actionManager: new ModerationActionManager(makeSuccessExecutor(calls)),
      persistLogs: false,
    });

    engine.setRoomConnectionState('real.blex', true);
    const base = 1_700_000_000_000;
    await engine.evaluateMessage({ roomHandle: 'real.blex', uniqueId: 'u_dc', nickname: 'DC', messageId: 'd1', text: 'spam mesaj', isHost: false, isModerator: false, timestampMs: base });
    await engine.evaluateMessage({ roomHandle: 'real.blex', uniqueId: 'u_dc', nickname: 'DC', messageId: 'd2', text: 'spam mesaj', isHost: false, isModerator: false, timestampMs: base + 500 });

    // Disconnect clears buffered spam samples and activates safe mode
    engine.setRoomConnectionState('real.blex', false);
    assert.equal(engine.isRoomConnected('real.blex'), false);
    assert.equal(engine.getStats('real.blex').safeModeActive, true);

    // 3rd repeat after disconnect must NOT trigger spam (buffer was cleared)
    const afterDc = await engine.evaluateMessage({ roomHandle: 'real.blex', uniqueId: 'u_dc', nickname: 'DC', messageId: 'd3', text: 'spam mesaj', isHost: false, isModerator: false, timestampMs: base + 1000 });
    assert.equal(afterDc.flagged, false);

    // Content violation while disconnected logs disconnected_safe and NEVER calls executor
    const profWhileDc = await engine.evaluateMessage({ roomHandle: 'real.blex', uniqueId: 'u_dc2', nickname: 'DC2', messageId: 'd4', text: 'https://bit.ly/testlink', isHost: false, isModerator: false, timestampMs: base + 1200 });
    assert.equal(profWhileDc.flagged, true);
    assert.equal(profWhileDc.actionStatus, 'disconnected_safe');
    assert.equal(calls.length, 0);
  });

  it('handles punishment success, failure, thrown errors, and duplicate cooldown guard', async () => {
    const calls: Array<{ uniqueId: string; durationMinutes: number }> = [];
    const okEngine = new ModerationEngine({
      settingsProvider: () => makeSettings({ muteDurationMinutes: 5, punishmentCooldownSec: 300 }),
      actionManager: new ModerationActionManager(makeSuccessExecutor(calls)),
      persistLogs: false,
    });
    okEngine.setRoomConnectionState('real.blex', true);
    const base = 1_700_000_000_000;

    const first = await okEngine.evaluateMessage({
      roomHandle: 'real.blex',
      uniqueId: 'bad_user',
      nickname: 'Bad',
      messageId: 'ok1',
      text: 'https://bit.ly/bedavajeton',
      isHost: false,
      isModerator: false,
      timestampMs: base,
    });
    assert.equal(first.actionStatus, 'applied');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].durationMinutes, 5);

    // Second violation within cooldown -> skipped_duplicate, no duplicate API call
    const dup = await okEngine.evaluateMessage({
      roomHandle: 'real.blex',
      uniqueId: 'bad_user',
      nickname: 'Bad',
      messageId: 'ok2',
      text: 'scamkelime burada',
      isHost: false,
      isModerator: false,
      timestampMs: base + 5000,
    });
    assert.equal(dup.flagged, true);
    assert.equal(dup.actionStatus, 'skipped_duplicate');
    assert.equal(calls.length, 1);

    // Failure response from executor
    const failEngine = new ModerationEngine({
      settingsProvider: () => makeSettings(),
      actionManager: new ModerationActionManager(makeFailingExecutor(false)),
      persistLogs: false,
    });
    failEngine.setRoomConnectionState('real.blex', true);
    const failRes = await failEngine.evaluateMessage({
      roomHandle: 'real.blex',
      uniqueId: 'u_fail',
      nickname: 'Fail',
      messageId: 'f1',
      text: 'https://bit.ly/dolandirici',
      isHost: false,
      isModerator: false,
      timestampMs: base,
    });
    assert.equal(failRes.actionStatus, 'failed');
    assert.equal(failRes.logEntry?.notifierSent, true);

    // Thrown network error from executor
    const throwEngine = new ModerationEngine({
      settingsProvider: () => makeSettings(),
      actionManager: new ModerationActionManager(makeFailingExecutor(true)),
      persistLogs: false,
    });
    throwEngine.setRoomConnectionState('real.blex', true);
    const throwRes = await throwEngine.evaluateMessage({
      roomHandle: 'real.blex',
      uniqueId: 'u_throw',
      nickname: 'Throw',
      messageId: 't1',
      text: 'https://bit.ly/dolandirici',
      isHost: false,
      isModerator: false,
      timestampMs: base,
    });
    assert.equal(throwRes.actionStatus, 'failed');
    assert.match(throwRes.logEntry?.actionDetail || '', /Network timeout/);
  });

  it('strictly protects host, moderators, and whitelisted users, and flags blacklisted users', async () => {
    const calls: Array<{ uniqueId: string; durationMinutes: number }> = [];
    const engine = new ModerationEngine({
      settingsProvider: () => makeSettings(),
      actionManager: new ModerationActionManager(makeSuccessExecutor(calls)),
      persistLogs: false,
    });
    engine.setRoomConnectionState('real.blex', true);
    const base = 1_700_000_000_000;

    const host = await engine.evaluateMessage({ roomHandle: 'real.blex', uniqueId: 'real.blex', nickname: 'Host', messageId: 'h1', text: 'https://bit.ly/host', isHost: true, isModerator: false, timestampMs: base });
    const mod = await engine.evaluateMessage({ roomHandle: 'real.blex', uniqueId: 'mod1', nickname: 'Mod', messageId: 'm1', text: 'scamkelime', isHost: false, isModerator: true, timestampMs: base });
    const vip = await engine.evaluateMessage({ roomHandle: 'real.blex', uniqueId: 'guvenli_uye', nickname: 'VIP', messageId: 'v1', text: 'scamkelime', isHost: false, isModerator: false, timestampMs: base });

    assert.equal(host.exempt, true);
    assert.equal(host.actionStatus, 'skipped_exempt');
    assert.equal(mod.exempt, true);
    assert.equal(mod.actionStatus, 'skipped_exempt');
    assert.equal(vip.exempt, true);
    assert.equal(vip.actionStatus, 'skipped_exempt');
    assert.equal(calls.length, 0);

    const black = await engine.evaluateMessage({ roomHandle: 'real.blex', uniqueId: 'kara_uye', nickname: 'Black', messageId: 'bl1', text: 'selam', isHost: false, isModerator: false, timestampMs: base });
    assert.equal(black.flagged, true);
    assert.equal(black.category, 'blacklisted_user');
    assert.equal(black.actionStatus, 'applied');
  });

  it('respects master enabled toggle and autoPunishEnabled alert-only mode', async () => {
    const disabledEngine = new ModerationEngine({
      settingsProvider: () => makeSettings({ enabled: false }),
      actionManager: new ModerationActionManager(makeNoApiExecutor()),
      persistLogs: false,
    });
    const offRes = await disabledEngine.evaluateMessage({
      roomHandle: 'real.blex',
      uniqueId: 'any',
      nickname: 'Any',
      messageId: 'off1',
      text: 'https://bit.ly/test',
      isHost: false,
      isModerator: false,
    });
    assert.equal(offRes.flagged, false);
    assert.equal(offRes.actionStatus, 'skipped_disabled');

    const alertOnlyEngine = new ModerationEngine({
      settingsProvider: () => makeSettings({ autoPunishEnabled: false }),
      actionManager: new ModerationActionManager(makeNoApiExecutor()),
      persistLogs: false,
    });
    alertOnlyEngine.setRoomConnectionState('real.blex', true);
    const alertRes = await alertOnlyEngine.evaluateMessage({
      roomHandle: 'real.blex',
      uniqueId: 'any',
      nickname: 'Any',
      messageId: 'al1',
      text: 'https://bit.ly/test',
      isHost: false,
      isModerator: false,
    });
    assert.equal(alertRes.flagged, true);
    assert.equal(alertRes.actionStatus, 'alert_only');
  });
});

describe('detectContentViolation — Turkish Content Rules', () => {
  const settings = {
    profanityEnabled: true,
    linkAdEnabled: true,
    bannedWords: ['yasakkelime'],
  };

  it('flags banned words, profanity (incl. obfuscated), harassment, scam links, and ads', () => {
    assert.equal(detectContentViolation('Bu bir yasakkelime mesajıdır', settings)?.category, 'blacklisted_word');
    assert.equal(detectContentViolation('s.i.k.t.i.r git', settings)?.category, 'profanity');
    assert.equal(detectContentViolation('seni bulurum bekle', settings)?.category, 'harassment');
    assert.equal(detectContentViolation('bedava jeton için https://bit.ly/fake', settings)?.category, 'scam_link');
    assert.equal(detectContentViolation('ücretsiz takipçi kazanmak için dm gel', settings)?.category, 'advertising');
  });

  it('avoids false positives on normal Turkish chat messages', () => {
    const cleanMessages = [
      'Selamlar iyi yayınlar!',
      'Bugün hava çok güzel',
      'Müzik harika çalıyor 👏',
      'Eline sağlık abi teşekkürler',
      'Kocaeli selamlar',
      'Normal bir sohbet mesajı',
    ];
    for (const msg of cleanMessages) {
      assert.equal(detectContentViolation(msg, settings), null, `Unexpected flag for: ${msg}`);
    }
  });
});

describe('LODER AI Moderator — Faz 1 Integrity Fixes', () => {
  it('keeps cooldown lookup and duplicate protection consistent across userId and uniqueId', async () => {
    const calls: Array<{ uniqueId: string; durationMinutes: number }> = [];
    const actions = new ModerationActionManager(makeSuccessExecutor(calls));
    const engine = new ModerationEngine({
      settingsProvider: () => makeSettings({ punishmentCooldownSec: 300 }),
      actionManager: actions,
      persistLogs: false,
    });
    engine.setRoomConnectionState('real.blex', true);
    const base = Date.now();

    const first = await engine.evaluateMessage({
      roomHandle: 'real.blex',
      roomId: 'room_100',
      userId: 'uid_77',
      uniqueId: 'eski_ad',
      nickname: 'User 77',
      messageId: 'c1',
      text: 'https://bit.ly/spam1',
      isHost: false,
      isModerator: false,
      timestampMs: base,
    });
    assert.equal(first.actionStatus, 'applied');
    assert.equal(calls.length, 1);

    // Lookup by uniqueId only (how older callers/UI query) must still find cooldown recorded under userId
    assert.ok(engine.getCooldownUntil('real.blex', 'eski_ad'));
    // Lookup by userId even after handle rename must also find cooldown
    assert.ok(engine.getCooldownUntil('real.blex', 'yeni_ad', 'uid_77'));

    // Duplicate violation by same userId under a renamed uniqueId must be blocked
    const dupRenamed = await engine.evaluateMessage({
      roomHandle: 'real.blex',
      roomId: 'room_100',
      userId: 'uid_77',
      uniqueId: 'yeni_ad',
      nickname: 'User 77',
      messageId: 'c2',
      text: 'https://bit.ly/spam2',
      isHost: false,
      isModerator: false,
      timestampMs: base + 2000,
    });
    assert.equal(dupRenamed.actionStatus, 'skipped_duplicate');
    assert.equal(calls.length, 1);

    // resetRoom clears both spam buffer and action cooldowns + aliases
    engine.resetRoom('real.blex');
    assert.equal(engine.getCooldownUntil('real.blex', 'eski_ad'), null);
    assert.equal(engine.getCooldownUntil('real.blex', 'yeni_ad', 'uid_77'), null);
  });

  it('fails closed (disconnected_safe) when room connection state has not been explicitly set', async () => {
    const calls: Array<{ uniqueId: string; durationMinutes: number }> = [];
    const engine = new ModerationEngine({
      settingsProvider: () => makeSettings(),
      actionManager: new ModerationActionManager(makeSuccessExecutor(calls)),
      persistLogs: false,
    });

    const res = await engine.evaluateMessage({
      roomHandle: 'bilinmeyen_oda',
      uniqueId: 'spammer',
      nickname: 'Spammer',
      messageId: 'u_unk_1',
      text: 'https://bit.ly/test',
      isHost: false,
      isModerator: false,
    });
    assert.equal(res.flagged, true);
    assert.equal(res.actionStatus, 'disconnected_safe');
    assert.equal(calls.length, 0);
  });

  it('aggregates more than 200 SQLite moderation logs accurately via GROUP BY and filters by roomId', () => {
    const roomHandle = 'faz1_test_room_230';
    clearModerationLogs(roomHandle);
    try {
      const baseMs = 1_710_000_000_000;
      for (let i = 0; i < 230; i++) {
        const isRoomA = i < 150;
        recordModerationLog({
          id: `faz1_log_${i}`,
          handle: roomHandle,
          roomId: isRoomA ? 'room_A' : 'room_B',
          userId: i < 220 ? 'uid_heavy' : 'uid_other',
          uniqueId: i < 220 ? 'heavy_user' : 'other_user',
          nickname: i < 220 ? 'Heavy' : 'Other',
          messageId: `faz1_msg_${i}`,
          messageText: `test violation ${i}`,
          normalizedText: `test violation ${i}`,
          category: i % 2 === 0 ? 'spam' : 'profanity',
          severity: 'medium',
          reason: 'test',
          confidence: 0.9,
          repeatCount: i % 2 === 0 ? 3 : null,
          targetAction: 'mute',
          muteDurationMinutes: 5,
          actionStatus: 'unsupported_no_api_permission',
          actionDetail: 'Test log — API yetkisi yok',
          officialApiSupported: false,
          notifierSent: true,
          detectedAt: new Date(baseMs + i * 1000).toISOString(),
        });
      }

      const fullAgg = getModerationAggregateFromLogs(roomHandle);
      assert.equal(fullAgg.totalViolations, 230);
      assert.equal(fullAgg.byCategory.spam, 115);
      assert.equal(fullAgg.byCategory.profanity, 115);
      assert.equal(fullAgg.unsupportedCount, 230);

      const roomBAgg = getModerationAggregateFromLogs(roomHandle, 'room_B');
      assert.equal(roomBAgg.totalViolations, 80);

      const fullHistory = listUserViolationHistory(roomHandle, 50, (h, u, uid) =>
        uid === 'uid_heavy' ? `cd:${h}:${u}` : null
      );
      const heavy = fullHistory.find((u) => u.uniqueId === 'heavy_user');
      assert.ok(heavy);
      assert.equal(heavy.totalViolations, 220);
      assert.equal(heavy.categories.spam, 110);
      assert.equal(heavy.categories.profanity, 110);
      assert.equal(heavy.activeCooldownUntil, `cd:${roomHandle}:heavy_user`);

      const roomBHistory = listUserViolationHistory(roomHandle, 50, undefined, 'room_B');
      const heavyRoomB = roomBHistory.find((u) => u.uniqueId === 'heavy_user');
      assert.ok(heavyRoomB);
      assert.equal(heavyRoomB.totalViolations, 70);
    } finally {
      clearModerationLogs(roomHandle);
    }
  });
});

describe('LODER AI Moderator — Faz 2 Multi-Violation, Escalation & Admin Auth', () => {
  it('detects all violations in a single message, picks highest priority, logs separately, and counts as 1 incident', async () => {
    const roomHandle = 'faz2_multi_room';
    clearModerationLogs(roomHandle);
    try {
      const engine = new ModerationEngine({
        settingsProvider: () =>
          makeSettings({
            escalationEnabled: true,
            bannedWords: ['yasakkelime'],
          }),
        actionManager: new ModerationActionManager(makeNoApiExecutor()),
        persistLogs: true,
        publishEvents: false,
      });
      engine.setRoomConnectionState(roomHandle, true);

      const res = await engine.evaluateMessage({
        roomHandle,
        roomId: 'room_multi',
        userId: 'uid_m1',
        uniqueId: 'multi_user',
        nickname: 'Multi',
        messageId: 'msg_multi_1',
        text: 'yasakkelime amk bedava takipçi https://bit.ly/fake',
        isHost: false,
        isModerator: false,
        timestampMs: 1_720_000_000_000,
      });

      assert.equal(res.flagged, true);
      assert.equal(res.category, 'scam_link'); // highest priority among scam_link, blacklisted_word, profanity, advertising
      assert.ok(res.allCategories.includes('scam_link'));
      assert.ok(res.allCategories.includes('blacklisted_word'));
      assert.ok(res.allCategories.includes('profanity'));
      assert.ok(res.allCategories.includes('advertising'));
      assert.equal(res.violationCount, 1); // 1 message = 1 incident
      assert.equal(res.escalationStage, 'warn');
      assert.equal(res.targetAction, 'warn');
      assert.equal(res.actionStatus, 'alert_only');
      assert.equal(1 + res.additionalLogEntries.length, res.allCategories.length);

      const agg = getModerationAggregateFromLogs(roomHandle);
      assert.equal(agg.totalViolations, res.allCategories.length);
    } finally {
      clearModerationLogs(roomHandle);
    }
  });

  it('applies graduated escalation ladder honestly without fake mute or auto-blacklist', async () => {
    const engine = new ModerationEngine({
      settingsProvider: () =>
        makeSettings({
          escalationEnabled: true,
          escalationWarnThreshold: 1,
          escalationShortMuteThreshold: 2,
          escalationShortMuteMinutes: 1,
          escalationLongMuteThreshold: 3,
          escalationLongMuteMinutes: 5,
          escalationBlacklistThreshold: 5,
          punishmentCooldownSec: 30,
        }),
      actionManager: new ModerationActionManager(makeNoApiExecutor()),
      persistLogs: false,
      publishEvents: false,
    });
    engine.setRoomConnectionState('esc_room', true);
    const base = 1_720_000_100_000;

    const sendBad = (idx: number, offsetSec: number) =>
      engine.evaluateMessage({
        roomHandle: 'esc_room',
        uniqueId: 'repeat_offender',
        nickname: 'Repeat',
        messageId: `esc_${idx}`,
        text: `https://bit.ly/spam${idx}`,
        isHost: false,
        isModerator: false,
        timestampMs: base + offsetSec * 1000,
      });

    const v1 = await sendBad(1, 0);
    assert.equal(v1.violationCount, 1);
    assert.equal(v1.escalationStage, 'warn');
    assert.equal(v1.targetAction, 'warn');
    assert.equal(v1.actionStatus, 'alert_only');

    const v2 = await sendBad(2, 40);
    assert.equal(v2.violationCount, 2);
    assert.equal(v2.escalationStage, 'mute_short');
    assert.equal(v2.logEntry?.muteDurationMinutes, 1);
    assert.equal(v2.actionStatus, 'unsupported_no_api_permission');

    const v3 = await sendBad(3, 90);
    assert.equal(v3.violationCount, 3);
    assert.equal(v3.escalationStage, 'mute_long');
    assert.equal(v3.logEntry?.muteDurationMinutes, 5);
    assert.equal(v3.actionStatus, 'unsupported_no_api_permission');

    const v4 = await sendBad(4, 150);
    assert.equal(v4.violationCount, 4);
    assert.equal(v4.escalationStage, 'mute_long');
    assert.equal(v4.logEntry?.muteDurationMinutes, 5);

    const v5 = await sendBad(5, 220);
    assert.equal(v5.violationCount, 5);
    assert.equal(v5.escalationStage, 'suggest_blacklist');
    assert.equal(v5.targetAction, 'suggest_blacklist');
    assert.equal(v5.actionStatus, 'alert_only');
  });

  it('protects mutating moderation routes with requireModerationAdmin', async () => {
    const expressMod = await import('express');
    const cookieParserMod = await import('cookie-parser');
    const { requireModerationAdmin } = await import('./moderationAuth.ts');
    const prevToken = process.env.MODERATION_ADMIN_TOKEN;
    process.env.MODERATION_ADMIN_TOKEN = 'test_admin_secret_123456';

    const app = expressMod.default();
    app.use(cookieParserMod.default());
    app.use(expressMod.default.json());
    app.put('/api/moderation/settings', requireModerationAdmin, (_req, res) => res.json({ ok: true }));
    app.post('/api/moderation/settings/reset', requireModerationAdmin, (_req, res) => res.json({ ok: true }));
    app.delete('/api/moderation/logs', requireModerationAdmin, (_req, res) => res.json({ ok: true }));

    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as import('node:net').AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const unauth = await fetch(`${baseUrl}/api/moderation/settings`, { method: 'PUT' });
      assert.equal(unauth.status, 401);

      const wrong = await fetch(`${baseUrl}/api/moderation/logs`, {
        method: 'DELETE',
        headers: { 'X-Moderation-Admin-Token': 'wrong_token_999999' },
      });
      assert.equal(wrong.status, 401);

      const okBearer = await fetch(`${baseUrl}/api/moderation/settings`, {
        method: 'PUT',
        headers: { Authorization: 'Bearer test_admin_secret_123456' },
      });
      assert.equal(okBearer.status, 200);

      const okHeader = await fetch(`${baseUrl}/api/moderation/settings/reset`, {
        method: 'POST',
        headers: { 'X-Moderation-Admin-Token': 'test_admin_secret_123456' },
      });
      assert.equal(okHeader.status, 200);
    } finally {
      server.close();
      if (prevToken === undefined) delete process.env.MODERATION_ADMIN_TOKEN;
      else process.env.MODERATION_ADMIN_TOKEN = prevToken;
    }
  });

  it('supports persistent HttpOnly cookie login, CSRF guard, token rotation, logout, and brute-force limit', async () => {
    const expressMod = await import('express');
    const cookieParserMod = await import('cookie-parser');
    const {
      adminTokenLoginHandler,
      adminTokenLogoutHandler,
      getModerationAdminAuthStatus,
      MODERATION_ADMIN_COOKIE_NAME,
      requireModerationAdmin,
      resetModerationAuthRateLimitsForTests,
    } = await import('./moderationAuth.ts');

    const prevToken = process.env.MODERATION_ADMIN_TOKEN;
    const prevSessionSecret = process.env.SESSION_SECRET;
    resetModerationAuthRateLimitsForTests();
    delete process.env.MODERATION_ADMIN_TOKEN;
    delete process.env.SESSION_SECRET;

    const app = expressMod.default();
    app.use(cookieParserMod.default());
    app.use(expressMod.default.json());
    app.get('/api/moderation/auth-status', (req, res) =>
      res.json({ adminAuth: getModerationAdminAuthStatus(req) })
    );
    app.post('/api/moderation/auth/login', adminTokenLoginHandler);
    app.post('/api/moderation/auth/logout', adminTokenLogoutHandler);
    app.put('/api/moderation/settings', requireModerationAdmin, (_req, res) => res.json({ ok: true }));

    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as import('node:net').AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      // 1) Unconfigured env returns 503
      const unconfigured = await fetch(`${baseUrl}/api/moderation/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: 'any_long_token_123456' }),
      });
      assert.equal(unconfigured.status, 503);

      // Configure strong token
      const validToken = 'prod_mod_admin_secret_987654';
      process.env.MODERATION_ADMIN_TOKEN = validToken;

      // 2) Query-string token must NEVER authenticate
      const queryAttempt = await fetch(`${baseUrl}/api/moderation/settings?token=${validToken}`, {
        method: 'PUT',
      });
      assert.equal(queryAttempt.status, 401);

      // 3) Empty and wrong token return explicit Turkish error
      const emptyAttempt = await fetch(`${baseUrl}/api/moderation/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: '   ' }),
      });
      assert.equal(emptyAttempt.status, 400);

      const wrongAttempt = await fetch(`${baseUrl}/api/moderation/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: 'wrong_admin_token_000000' }),
      });
      assert.equal(wrongAttempt.status, 401);
      const wrongBody = (await wrongAttempt.json()) as { ok?: boolean; error?: string; adminAuth?: { authorized?: boolean } };
      assert.equal(wrongBody.ok, false);
      assert.equal(wrongBody.adminAuth?.authorized, false);
      assert.ok(wrongBody.error && wrongBody.error.includes('hatalı'));

      // 4) Valid login issues signed HttpOnly; Secure; SameSite=None; Partitioned cookie without echoing token
      const loginRes = await fetch(`${baseUrl}/api/moderation/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LODER' },
        body: JSON.stringify({ token: validToken }),
      });
      assert.equal(loginRes.status, 200);
      const loginText = await loginRes.text();
      assert.equal(loginText.includes(validToken), false, 'Response body must never leak the raw token');
      const setCookie = loginRes.headers.get('set-cookie') || '';
      assert.ok(setCookie.startsWith(`${MODERATION_ADMIN_COOKIE_NAME}=`));
      assert.ok(setCookie.includes('HttpOnly'));
      assert.ok(setCookie.includes('Secure'));
      assert.ok(setCookie.includes('SameSite=None'));
      assert.ok(setCookie.includes('Partitioned'));
      assert.equal(setCookie.includes(validToken), false, 'Cookie must never store the raw token');

      const cookiePair = setCookie.split(';')[0];

      // 5) Page refresh (auth-status with cookie only) stays authorized
      const statusRes = await fetch(`${baseUrl}/api/moderation/auth-status`, {
        headers: { Cookie: cookiePair },
      });
      const statusJson = (await statusRes.json()) as {
        adminAuth: { authorized: boolean; method: string; cookieSession: boolean };
      };
      assert.equal(statusJson.adminAuth.authorized, true);
      assert.equal(statusJson.adminAuth.method, 'admin_token');
      assert.equal(statusJson.adminAuth.cookieSession, true);

      // 6) Cookie mutation WITHOUT CSRF guard is rejected (403)
      const noCsrf = await fetch(`${baseUrl}/api/moderation/settings`, {
        method: 'PUT',
        headers: { Cookie: cookiePair, 'Content-Type': 'application/json' },
        body: JSON.stringify({ appModerators: ['mod_a'] }),
      });
      assert.equal(noCsrf.status, 403);

      // 7) Cookie mutation WITH CSRF header succeeds (200)
      const withCsrf = await fetch(`${baseUrl}/api/moderation/settings`, {
        method: 'PUT',
        headers: {
          Cookie: cookiePair,
          'Content-Type': 'application/json',
          'X-Requested-With': 'LODER',
        },
        body: JSON.stringify({ appModerators: ['mod_a'] }),
      });
      assert.equal(withCsrf.status, 200);

      // 8) Tampered cookie is rejected (401)
      const tampered = await fetch(`${baseUrl}/api/moderation/settings`, {
        method: 'PUT',
        headers: {
          Cookie: `${cookiePair}tampered`,
          'X-Requested-With': 'LODER',
        },
      });
      assert.equal(tampered.status, 401);

      // 9) Token rotation immediately invalidates old cookie (401)
      process.env.MODERATION_ADMIN_TOKEN = 'rotated_new_admin_secret_111111';
      const afterRotate = await fetch(`${baseUrl}/api/moderation/settings`, {
        method: 'PUT',
        headers: {
          Cookie: cookiePair,
          'X-Requested-With': 'LODER',
        },
      });
      assert.equal(afterRotate.status, 401);

      // 10) Logout clears cookie cleanly
      const logoutRes = await fetch(`${baseUrl}/api/moderation/auth/logout`, {
        method: 'POST',
        headers: {
          Cookie: cookiePair,
          'X-Requested-With': 'LODER',
        },
      });
      assert.equal(logoutRes.status, 200);
      const clearCookie = logoutRes.headers.get('set-cookie') || '';
      assert.ok(clearCookie.includes('Max-Age=0'));

      // 11) Brute-force rate limit triggers 429 after repeated failures
      resetModerationAuthRateLimitsForTests();
      let got429 = false;
      for (let i = 0; i < 10; i++) {
        const res = await fetch(`${baseUrl}/api/moderation/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: `bad_guess_${i}_padding_1234` }),
        });
        if (res.status === 429) {
          got429 = true;
          break;
        }
      }
      assert.equal(got429, true, 'Expected 429 rate limit after repeated wrong token attempts');
    } finally {
      resetModerationAuthRateLimitsForTests();
      server.close();
      if (prevToken === undefined) delete process.env.MODERATION_ADMIN_TOKEN;
      else process.env.MODERATION_ADMIN_TOKEN = prevToken;
      if (prevSessionSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = prevSessionSecret;
    }
  });
});

