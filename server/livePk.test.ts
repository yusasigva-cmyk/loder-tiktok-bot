import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyLinkMicArmies,
  applyLinkMicBattle,
  applyLinkMicBattlePunishFinish,
} from './livePk.ts';

describe('livePk parser (tiktok-live-proto v3)', () => {
  it('parses a 1v1 LINK_MIC_BATTLE start and preserves metadata across LINK_MIC_ARMIES updates', () => {
    const baseMs = 1_700_000_000_000;

    const started = applyLinkMicBattle(
      null,
      {
        battleId: '99887766',
        action: 4, // OPEN
        battleSettings: {
          battleId: '99887766',
          startTimeMs: String(baseMs),
          duration: 300,
          status: 1, // BATTLE_STARTED
        },
        anchorsInfo: [
          {
            key: '101',
            value: {
              user: {
                userId: '101',
                displayId: 'real.blex',
                nickName: 'BLEX',
              },
            },
          },
          {
            key: '202',
            value: {
              user: {
                userId: '202',
                displayId: 'rakip.yayinci',
                nickName: 'Rakip',
              },
            },
          },
        ],
        armies: [
          { key: '101', value: { anchorIdStr: '101', hostscore: '120', userArmies: [] } },
          { key: '202', value: { anchorIdStr: '202', hostscore: '85', userArmies: [] } },
        ],
      },
      baseMs,
      'real.blex'
    );

    assert.ok(started);
    assert.equal(started.active, true);
    assert.equal(started.phase, 'started');
    assert.equal(started.battleId, '99887766');
    assert.equal(started.participants[0].uniqueId, 'real.blex');
    assert.equal(started.participants[0].score, 120);
    assert.equal(started.participants[1].uniqueId, 'rakip.yayinci');
    assert.equal(started.participants[1].score, 85);
    assert.equal(started.totalScore, 205);
    assert.equal(started.endTimeMs, baseMs + 300_000);

    // Real-time score update via LINK_MIC_ARMIES (no anchorsInfo included)
    const updated = applyLinkMicArmies(
      started,
      {
        battleId: '99887766',
        armies: {
          '101': { anchorIdStr: '101', hostscore: '1450', userArmies: [] },
          '202': { anchorIdStr: '202', hostscore: '980', userArmies: [] },
        },
      },
      baseMs + 45_000,
      'real.blex'
    );

    assert.ok(updated);
    assert.equal(updated.active, true);
    assert.equal(updated.participants[0].uniqueId, 'real.blex');
    assert.equal(updated.participants[0].score, 1450);
    assert.equal(updated.participants[1].uniqueId, 'rakip.yayinci');
    assert.equal(updated.participants[1].score, 980);
    assert.equal(updated.totalScore, 2430);

    // Finish via LINK_MIC_BATTLE FINISH + results
    const finished = applyLinkMicBattle(
      updated,
      {
        battleId: '99887766',
        action: 5, // FINISH
        battleSettings: {
          battleId: '99887766',
          status: 2, // BATTLE_FINISHED
        },
        battleResult: {
          '101': { userId: '101', result: 0, score: '2100', diamondScore: '2100' },
          '202': { userId: '202', result: 1, score: '1500', diamondScore: '1500' },
        },
      },
      baseMs + 300_000,
      'real.blex'
    );

    assert.ok(finished);
    assert.equal(finished.active, false);
    assert.equal(finished.phase, 'finished');
    assert.equal(finished.participants[0].result, 'win');
    assert.equal(finished.participants[0].score, 2100);
    assert.equal(finished.participants[1].result, 'loss');
    assert.equal(finished.participants[1].score, 1500);
  });

  it('ignores invite-only events and handles punish finish and mismatched battleId', () => {
    const inviteOnly = applyLinkMicBattle(null, { battleId: '555', action: 1 });
    assert.equal(inviteOnly, null);

    const active = applyLinkMicBattle(null, {
      battleId: '777',
      action: 4,
      battleSettings: { battleId: '777', status: 3 },
      armies: [
        { key: '1', value: { anchorIdStr: '1', hostscore: '50' } },
        { key: '2', value: { anchorIdStr: '2', hostscore: '40' } },
      ],
    });
    assert.ok(active);
    assert.equal(active.phase, 'punish');
    assert.equal(active.active, true);

    const wrongId = applyLinkMicBattlePunishFinish(active, { battleId: 'other_id' });
    assert.equal(wrongId?.phase, 'punish');

    const ended = applyLinkMicBattlePunishFinish(active, { battleId: '777' });
    assert.equal(ended?.active, false);
    assert.equal(ended?.phase, 'finished');
  });

  it('parses 2v2 teamArmies scores when individual armies are absent', () => {
    const teamPk = applyLinkMicBattle(null, {
      battleId: '888',
      action: 4,
      battleSettings: { battleId: '888', status: 1, duration: 180 },
      teamArmies: [
        { teamId: '11', teamTotalScore: '3200', teamUser: [] },
        { teamId: '22', teamTotalScore: '2950', teamUser: [] },
      ],
    });
    assert.ok(teamPk);
    assert.equal(teamPk.participants.length, 2);
    assert.equal(teamPk.totalScore, 6150);
  });
});
