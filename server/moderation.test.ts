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
