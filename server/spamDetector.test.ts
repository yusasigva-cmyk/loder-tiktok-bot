import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizeChatText, SpamDetector } from './spamDetector.ts';

describe('normalizeChatText', () => {
  it('normalizes Turkish case, whitespace, and punctuation', () => {
    assert.equal(normalizeChatText('  SELAM!!!   '), 'selam');
    assert.equal(normalizeChatText('selam...'), 'selam');
    assert.equal(normalizeChatText('İSTANBUL,   HARİKA!'), 'istanbul harika');
    assert.equal(normalizeChatText('ÇOK   GÜZEL???'), 'çok güzel');
  });

  it('preserves pure emoji spam messages for detection', () => {
    assert.equal(normalizeChatText('🔥🔥'), '🔥🔥');
    assert.equal(normalizeChatText('🔥 🔥'), '🔥🔥');
  });
});

describe('SpamDetector', () => {
  it('flags 3 consecutive identical messages within 5 seconds', () => {
    const detector = new SpamDetector({ threshold: 3, windowMs: 5000, cooldownMs: 10_000 });
    const base = 1_700_000_000_000;

    const r1 = detector.check({
      roomHandle: 'real.blex',
      uniqueId: 'viewer1',
      nickname: 'Viewer 1',
      text: 'selam',
      isHost: false,
      isModerator: false,
      timestampMs: base,
    });
    assert.equal(r1.isSpam, false);
    assert.equal(r1.repeatCount, 1);

    const r2 = detector.check({
      roomHandle: 'real.blex',
      uniqueId: 'viewer1',
      nickname: 'Viewer 1',
      text: '  SELAM!! ',
      isHost: false,
      isModerator: false,
      timestampMs: base + 1500,
    });
    assert.equal(r2.isSpam, false);
    assert.equal(r2.repeatCount, 2);

    const r3 = detector.check({
      roomHandle: 'real.blex',
      uniqueId: 'viewer1',
      nickname: 'Viewer 1',
      text: 'selam...',
      isHost: false,
      isModerator: false,
      timestampMs: base + 4000,
    });
    assert.equal(r3.isSpam, true);
    assert.equal(r3.repeatCount, 3);
    assert.ok(r3.violation);
    assert.equal(r3.violation?.actionTaken, 'alert_only');
    assert.equal(r3.violation?.handle, 'real.blex');
    assert.equal(r3.violation?.uniqueId, 'viewer1');
  });

  it('does NOT flag 3 identical messages spread beyond 5 seconds', () => {
    const detector = new SpamDetector({ threshold: 3, windowMs: 5000 });
    const base = 1_700_000_000_000;

    assert.equal(
      detector.check({
        roomHandle: 'real.blex',
        uniqueId: 'viewer2',
        nickname: 'V2',
        text: 'merhaba',
        isHost: false,
        isModerator: false,
        timestampMs: base,
      }).isSpam,
      false
    );
    assert.equal(
      detector.check({
        roomHandle: 'real.blex',
        uniqueId: 'viewer2',
        nickname: 'V2',
        text: 'merhaba',
        isHost: false,
        isModerator: false,
        timestampMs: base + 3000,
      }).isSpam,
      false
    );
    const r3 = detector.check({
      roomHandle: 'real.blex',
      uniqueId: 'viewer2',
      nickname: 'V2',
      text: 'merhaba',
      isHost: false,
      isModerator: false,
      timestampMs: base + 5500,
    });
    assert.equal(r3.isSpam, false);
    assert.equal(r3.repeatCount, 2);
  });

  it('requires messages to be consecutive when maxIntervening is 0', () => {
    const detector = new SpamDetector({ threshold: 3, windowMs: 5000, maxIntervening: 0 });
    const base = 1_700_000_000_000;

    detector.check({
      roomHandle: 'real.blex',
      uniqueId: 'viewer3',
      nickname: 'V3',
      text: 'takip et',
      isHost: false,
      isModerator: false,
      timestampMs: base,
    });
    detector.check({
      roomHandle: 'real.blex',
      uniqueId: 'viewer3',
      nickname: 'V3',
      text: 'takip et',
      isHost: false,
      isModerator: false,
      timestampMs: base + 500,
    });
    // Interrupting message resets streak in strict mode
    detector.check({
      roomHandle: 'real.blex',
      uniqueId: 'viewer3',
      nickname: 'V3',
      text: 'başka bir mesaj',
      isHost: false,
      isModerator: false,
      timestampMs: base + 1000,
    });
    const afterInterrupt = detector.check({
      roomHandle: 'real.blex',
      uniqueId: 'viewer3',
      nickname: 'V3',
      text: 'takip et',
      isHost: false,
      isModerator: false,
      timestampMs: base + 1500,
    });
    assert.equal(afterInterrupt.isSpam, false);
    assert.equal(afterInterrupt.repeatCount, 1);
  });

  it('allows at most 1 different intervening message by default (maxIntervening: 1)', () => {
    const detector = new SpamDetector({ threshold: 3, windowMs: 5000 });
    const base = 1_700_000_000_000;

    // A, B, A, A -> 1 intervening message allowed => triggers spam
    detector.check({
      roomHandle: 'real.blex',
      uniqueId: 'intervene_ok',
      nickname: 'Ok',
      text: 'takip et',
      isHost: false,
      isModerator: false,
      timestampMs: base,
    });
    detector.check({
      roomHandle: 'real.blex',
      uniqueId: 'intervene_ok',
      nickname: 'Ok',
      text: 'ara mesaj',
      isHost: false,
      isModerator: false,
      timestampMs: base + 600,
    });
    detector.check({
      roomHandle: 'real.blex',
      uniqueId: 'intervene_ok',
      nickname: 'Ok',
      text: 'TAKİP ET!!',
      isHost: false,
      isModerator: false,
      timestampMs: base + 1200,
    });
    const hit = detector.check({
      roomHandle: 'real.blex',
      uniqueId: 'intervene_ok',
      nickname: 'Ok',
      text: 'takip et',
      isHost: false,
      isModerator: false,
      timestampMs: base + 2000,
    });
    assert.equal(hit.isSpam, true);
    assert.equal(hit.repeatCount, 3);

    // A, B, C, A, A -> 2 consecutive different messages break streak => does NOT trigger spam
    detector.check({
      roomHandle: 'real.blex',
      uniqueId: 'intervene_break',
      nickname: 'Break',
      text: 'takip et',
      isHost: false,
      isModerator: false,
      timestampMs: base,
    });
    detector.check({
      roomHandle: 'real.blex',
      uniqueId: 'intervene_break',
      nickname: 'Break',
      text: 'farklı mesaj 1',
      isHost: false,
      isModerator: false,
      timestampMs: base + 400,
    });
    detector.check({
      roomHandle: 'real.blex',
      uniqueId: 'intervene_break',
      nickname: 'Break',
      text: 'farklı mesaj 2',
      isHost: false,
      isModerator: false,
      timestampMs: base + 800,
    });
    detector.check({
      roomHandle: 'real.blex',
      uniqueId: 'intervene_break',
      nickname: 'Break',
      text: 'takip et',
      isHost: false,
      isModerator: false,
      timestampMs: base + 1200,
    });
    const noHit = detector.check({
      roomHandle: 'real.blex',
      uniqueId: 'intervene_break',
      nickname: 'Break',
      text: 'takip et',
      isHost: false,
      isModerator: false,
      timestampMs: base + 1600,
    });
    assert.equal(noHit.isSpam, false);
    assert.equal(noHit.repeatCount, 2);
  });

  it('strips zero-width chars and variation selectors and exempts whitelisted users', () => {
    assert.equal(normalizeChatText('se\u200Blam\uFEFF!'), 'selam');
    assert.equal(normalizeChatText('❤️\uFE0F ❤️'), '❤❤');

    const detector = new SpamDetector({ threshold: 3, windowMs: 5000 });
    const base = 1_700_000_000_000;
    for (let i = 0; i < 4; i++) {
      const res = detector.check({
        roomHandle: 'real.blex',
        uniqueId: 'trusted_vip',
        nickname: 'VIP',
        text: 'selamlar',
        isHost: false,
        isModerator: false,
        isWhitelisted: true,
        timestampMs: base + i * 200,
      });
      assert.equal(res.isSpam, false);
      assert.equal(res.exempt, true);
    }
  });

  it('tracks each user independently', () => {
    const detector = new SpamDetector({ threshold: 3, windowMs: 5000 });
    const base = 1_700_000_000_000;

    detector.check({
      roomHandle: 'real.blex',
      uniqueId: 'userA',
      nickname: 'A',
      text: 'aynı mesaj',
      isHost: false,
      isModerator: false,
      timestampMs: base,
    });
    detector.check({
      roomHandle: 'real.blex',
      uniqueId: 'userB',
      nickname: 'B',
      text: 'aynı mesaj',
      isHost: false,
      isModerator: false,
      timestampMs: base + 200,
    });
    const r3 = detector.check({
      roomHandle: 'real.blex',
      uniqueId: 'userA',
      nickname: 'A',
      text: 'aynı mesaj',
      isHost: false,
      isModerator: false,
      timestampMs: base + 400,
    });
    assert.equal(r3.isSpam, false);
    assert.equal(r3.repeatCount, 2);
  });

  it('exempts hosts and moderators strictly', () => {
    const detector = new SpamDetector({ threshold: 3, windowMs: 5000 });
    const base = 1_700_000_000_000;

    for (let i = 0; i < 4; i++) {
      const hostRes = detector.check({
        roomHandle: 'real.blex',
        uniqueId: 'real.blex',
        nickname: 'BLEX',
        text: 'hoş geldiniz',
        isHost: true,
        isModerator: false,
        timestampMs: base + i * 300,
      });
      assert.equal(hostRes.isSpam, false);
      assert.equal(hostRes.exempt, true);

      const modRes = detector.check({
        roomHandle: 'real.blex',
        uniqueId: 'mod_user',
        nickname: 'Mod',
        text: 'lütfen spam yapmayın',
        isHost: false,
        isModerator: true,
        timestampMs: base + i * 300,
      });
      assert.equal(modRes.isSpam, false);
      assert.equal(modRes.exempt, true);
    }
  });

  it('detects repeated emoji-only and elongated spam bursts', () => {
    const detector = new SpamDetector({ threshold: 3, windowMs: 5000 });
    const base = 1_700_000_000_000;

    assert.equal(
      detector.check({
        roomHandle: 'real.blex',
        uniqueId: 'emojiuser',
        nickname: 'E',
        text: '🔥🔥',
        isHost: false,
        isModerator: false,
        timestampMs: base,
      }).isSpam,
      false
    );
    detector.check({
      roomHandle: 'real.blex',
      uniqueId: 'emojiuser',
      nickname: 'E',
      text: '🔥 🔥',
      isHost: false,
      isModerator: false,
      timestampMs: base + 500,
    });
    assert.equal(
      detector.check({
        roomHandle: 'real.blex',
        uniqueId: 'emojiuser',
        nickname: 'E',
        text: '🔥🔥',
        isHost: false,
        isModerator: false,
        timestampMs: base + 1000,
      }).isSpam,
      true
    );

    const elongated = new SpamDetector({ threshold: 3, windowMs: 5000 });
    elongated.check({
      roomHandle: 'real.blex',
      uniqueId: 'longuser',
      nickname: 'L',
      text: 'selaaaam',
      isHost: false,
      isModerator: false,
      timestampMs: base,
    });
    elongated.check({
      roomHandle: 'real.blex',
      uniqueId: 'longuser',
      nickname: 'L',
      text: 'selaaaaaam',
      isHost: false,
      isModerator: false,
      timestampMs: base + 400,
    });
    assert.equal(
      elongated.check({
        roomHandle: 'real.blex',
        uniqueId: 'longuser',
        nickname: 'L',
        text: 'SELAAM!',
        isHost: false,
        isModerator: false,
        timestampMs: base + 800,
      }).isSpam,
      true
    );
  });

  it('respects cooldown and clears room state cleanly', () => {
    const detector = new SpamDetector({ threshold: 3, windowMs: 5000, cooldownMs: 10_000 });
    const base = 1_700_000_000_000;

    for (let i = 0; i < 3; i++) {
      detector.check({
        roomHandle: 'real.blex',
        uniqueId: 'cooldownuser',
        nickname: 'C',
        text: 'spam',
        isHost: false,
        isModerator: false,
        timestampMs: base + i * 300,
      });
    }
    const r4 = detector.check({
      roomHandle: 'real.blex',
      uniqueId: 'cooldownuser',
      nickname: 'C',
      text: 'spam',
      isHost: false,
      isModerator: false,
      timestampMs: base + 1200,
    });
    assert.equal(r4.isSpam, false);

    detector.resetRoom('real.blex');
    assert.equal(detector.getTrackedUserCount(), 0);
  });

  it('flags Turkish case/punctuation variants for Mehmet example', () => {
    const detector = new SpamDetector({ threshold: 3, windowMs: 5000 });
    const base = 1_700_000_000_000;

    assert.equal(
      detector.check({
        roomHandle: 'real.blex',
        uniqueId: 'mehmet',
        nickname: 'Mehmet',
        text: 'Takip edin',
        isHost: false,
        isModerator: false,
        timestampMs: base,
      }).isSpam,
      false
    );
    assert.equal(
      detector.check({
        roomHandle: 'real.blex',
        uniqueId: 'mehmet',
        nickname: 'Mehmet',
        text: 'TAKİP EDİN!!!',
        isHost: false,
        isModerator: false,
        timestampMs: base + 1200,
      }).isSpam,
      false
    );
    const r3 = detector.check({
      roomHandle: 'real.blex',
      uniqueId: 'mehmet',
      nickname: 'Mehmet',
      text: 'takip edin',
      isHost: false,
      isModerator: false,
      timestampMs: base + 2400,
    });
    assert.equal(r3.isSpam, true);
    assert.equal(r3.repeatCount, 3);
    assert.equal(r3.violation?.uniqueId, 'mehmet');
  });

  it('detects minor spelling differences without flagging normal short chat messages', () => {
    const detector = new SpamDetector({ threshold: 3, windowMs: 5000 });
    const base = 1_700_000_000_000;

    assert.equal(
      detector.check({
        roomHandle: 'real.blex',
        uniqueId: 'typouser',
        nickname: 'Typo',
        text: 'Takip edin',
        isHost: false,
        isModerator: false,
        timestampMs: base,
      }).isSpam,
      false
    );
    assert.equal(
      detector.check({
        roomHandle: 'real.blex',
        uniqueId: 'typouser',
        nickname: 'Typo',
        text: 'takıp edni!',
        isHost: false,
        isModerator: false,
        timestampMs: base + 900,
      }).isSpam,
      false
    );
    const r3 = detector.check({
      roomHandle: 'real.blex',
      uniqueId: 'typouser',
      nickname: 'Typo',
      text: 'takip edn',
      isHost: false,
      isModerator: false,
      timestampMs: base + 1800,
    });
    assert.equal(r3.isSpam, true);

    // Distinct short normal messages must NOT trigger false positives
    const normal = new SpamDetector({ threshold: 3, windowMs: 5000 });
    for (const [i, text] of ['slm', 'sa', 'evet'].entries()) {
      assert.equal(
        normal.check({
          roomHandle: 'real.blex',
          uniqueId: 'normaluser',
          nickname: 'Normal',
          text,
          isHost: false,
          isModerator: false,
          timestampMs: base + i * 500,
        }).isSpam,
        false
      );
    }
    const shortSimilar = ['tam', 'ram', 'sam'];
    for (const [i, text] of shortSimilar.entries()) {
      assert.equal(
        normal.check({
          roomHandle: 'real.blex',
          uniqueId: 'shortuser',
          nickname: 'Short',
          text,
          isHost: false,
          isModerator: false,
          timestampMs: base + i * 500,
        }).isSpam,
        false
      );
    }
  });

  it('prunes stale user tracking history cleanly', () => {
    const detector = new SpamDetector({ threshold: 3, windowMs: 5000, cooldownMs: 10_000 });
    const base = 1_700_000_000_000;

    detector.check({
      roomHandle: 'real.blex',
      uniqueId: 'old_user',
      nickname: 'Old',
      text: 'eski mesaj',
      isHost: false,
      isModerator: false,
      timestampMs: base,
    });
    detector.check({
      roomHandle: 'real.blex',
      uniqueId: 'fresh_user',
      nickname: 'Fresh',
      text: 'yeni mesaj',
      isHost: false,
      isModerator: false,
      timestampMs: base + 40_000,
    });
    assert.equal(detector.getTrackedUserCount(), 1);

    const removed = detector.pruneStale(base + 80_000);
    assert.equal(removed, 1);
    assert.equal(detector.getTrackedUserCount(), 0);
  });
});

