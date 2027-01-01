import type { LivePkParticipant, LivePkPhase, LivePkState } from '../src/types.ts';
import { buildThumbnailProxyUrl, isAllowedThumbnailUrl } from './tiktok.ts';

function toNonNegInt(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
    return Math.round(val);
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed) && parsed >= 0) return Math.round(parsed);
    }
  }
  return null;
}

function toTimestampMs(val: unknown): number | null {
  const num = toNonNegInt(val);
  if (num === null || num <= 0) return null;
  // Normalize seconds timestamps (~10 digits) to milliseconds (~13 digits)
  return num < 10_000_000_000 ? num * 1000 : num;
}

function extractImageUrl(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object') return null;
  const img = raw as { urlList?: unknown[]; url?: unknown[] };
  const candidate = img.urlList?.[0] ?? img.url?.[0];
  if (typeof candidate === 'string' && isAllowedThumbnailUrl(candidate)) {
    return buildThumbnailProxyUrl(candidate);
  }
  return null;
}

function mapBattleResultCode(val: unknown): 'win' | 'loss' | 'draw' | 'none' {
  const code = toNonNegInt(val);
  if (code === 0) return 'win';
  if (code === 1) return 'loss';
  if (code === 2) return 'draw';
  return 'none';
}

function isObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val && typeof val === 'object');
}

function upsertParticipant(
  map: Map<string, LivePkParticipant>,
  userIdRaw: unknown,
  patch: Partial<LivePkParticipant>
): void {
  const userId = String(userIdRaw ?? '').trim();
  if (!userId || userId === '0') return;
  const existing = map.get(userId);
  const nextScore =
    typeof patch.score === 'number' && Number.isFinite(patch.score) && patch.score >= 0
      ? Math.round(patch.score)
      : existing?.score ?? 0;

  map.set(userId, {
    userId,
    uniqueId: (patch.uniqueId || existing?.uniqueId || `user_${userId.slice(-4)}`).slice(0, 60),
    nickname: (patch.nickname || existing?.nickname || patch.uniqueId || existing?.uniqueId || 'Yayıncı').slice(0, 80),
    avatarProxyUrl: patch.avatarProxyUrl ?? existing?.avatarProxyUrl ?? null,
    score: nextScore,
    teamId: patch.teamId ?? existing?.teamId ?? null,
    result: patch.result && patch.result !== 'none' ? patch.result : existing?.result ?? 'none',
  });
}

function parseBattleTiming(
  battleSettings: unknown,
  prev: LivePkState | null
): { startTimeMs: number | null; endTimeMs: number | null; durationSec: number | null } {
  if (!isObject(battleSettings)) {
    return {
      startTimeMs: prev?.startTimeMs ?? null,
      endTimeMs: prev?.endTimeMs ?? null,
      durationSec: prev?.durationSec ?? null,
    };
  }
  const startTimeMs = toTimestampMs(battleSettings.startTimeMs) ?? prev?.startTimeMs ?? null;
  const durationSec = toNonNegInt(battleSettings.duration) ?? prev?.durationSec ?? null;
  let endTimeMs = toTimestampMs(battleSettings.endTimeMs) ?? prev?.endTimeMs ?? null;
  if (!endTimeMs && startTimeMs && durationSec && durationSec > 0) {
    endTimeMs = startTimeMs + durationSec * 1000;
  }
  return { startTimeMs, endTimeMs, durationSec };
}

function mapPhaseFromSettingsAndAction(
  actionRaw: unknown,
  battleSettings: unknown,
  fallback: LivePkPhase
): LivePkPhase {
  const action = toNonNegInt(actionRaw);
  // LinkMicBattleBattleAction: 2=REJECT, 3=CANCEL, 5=FINISH, 6=CUT_SHORT, 4=OPEN, 7=ACCEPT
  if (action === 2 || action === 3) return 'cancelled';
  if (action === 5 || action === 6) return 'finished';

  if (isObject(battleSettings)) {
    const status = toNonNegInt(battleSettings.status);
    // BattleSettingsBattleStatus: 1=STARTED, 2=FINISHED, 3=PUNISH_STARTED, 4=PUNISH_FINISHED
    if (status === 1) return 'started';
    if (status === 3) return 'punish';
    if (status === 2 || status === 4) return 'finished';
  }

  if (action === 4 || action === 7) return 'started';
  return fallback;
}

function finalizeState(
  battleId: string,
  phase: LivePkPhase,
  participantsMap: Map<string, LivePkParticipant>,
  timing: { startTimeMs: number | null; endTimeMs: number | null; durationSec: number | null },
  nowMs: number,
  hostHandleHint?: string
): LivePkState | null {
  if (participantsMap.size === 0) return null;

  const list = Array.from(participantsMap.values());
  const cleanHost = (hostHandleHint || '').toLowerCase().replace(/^@/, '');
  // Keep host side first when known so the VS bar orientation stays stable
  list.sort((a, b) => {
    const aHost = cleanHost && a.uniqueId.toLowerCase() === cleanHost ? 1 : 0;
    const bHost = cleanHost && b.uniqueId.toLowerCase() === cleanHost ? 1 : 0;
    if (aHost !== bHost) return bHost - aHost;
    return a.userId.localeCompare(b.userId);
  });

  const totalScore = list.reduce((sum, p) => sum + p.score, 0);
  const active = phase === 'started' || phase === 'punish';

  return {
    active,
    battleId,
    phase,
    participants: list.slice(0, 4),
    totalScore,
    startTimeMs: timing.startTimeMs,
    endTimeMs: timing.endTimeMs,
    durationSec: timing.durationSec,
    updatedAt: new Date(nowMs).toISOString(),
  };
}

function seedMapFromPrev(prev: LivePkState | null, nextBattleId: string): Map<string, LivePkParticipant> {
  const map = new Map<string, LivePkParticipant>();
  if (prev && prev.battleId === nextBattleId) {
    for (const p of prev.participants) {
      map.set(p.userId, { ...p });
    }
  }
  return map;
}

/**
 * Parses a real `WebcastLinkMicBattle` payload from tiktok-live-connector (proto v3).
 * Never fabricates participant names or scores.
 */
export function applyLinkMicBattle(
  prev: LivePkState | null,
  raw: unknown,
  nowMs = Date.now(),
  hostHandleHint?: string
): LivePkState | null {
  if (!isObject(raw)) return prev;

  const settings = raw.battleSettings;
  const battleId = String(
    raw.battleId || (isObject(settings) ? settings.battleId : '') || ''
  ).trim();
  if (!battleId || battleId === '0') return prev;

  const action = toNonNegInt(raw.action);
  // Ignore pure invite notifications before battle actually opens
  if (action === 1 && (!prev || prev.battleId !== battleId)) {
    return prev;
  }

  const sameBattlePrev = prev && prev.battleId === battleId ? prev : null;
  const map = seedMapFromPrev(prev, battleId);

  // 1. Anchor metadata (displayId, nickName, avatarThumb)
  if (Array.isArray(raw.anchorsInfo)) {
    for (const entry of raw.anchorsInfo) {
      if (!isObject(entry)) continue;
      const keyUid = entry.key;
      const info = isObject(entry.value) && isObject(entry.value.user) ? entry.value.user : null;
      const uid = info?.userId ?? keyUid;
      if (!uid) continue;
      upsertParticipant(map, uid, {
        uniqueId: typeof info?.displayId === 'string' && info.displayId.trim() ? info.displayId.trim() : undefined,
        nickname: typeof info?.nickName === 'string' && info.nickName.trim() ? info.nickName.trim() : undefined,
        avatarProxyUrl: extractImageUrl(info?.avatarThumb),
      });
    }
  }

  // 2. 1v1 scores from `armies` (supports both wrapper array and plain object map)
  if (Array.isArray(raw.armies)) {
    for (const entry of raw.armies) {
      if (!isObject(entry)) continue;
      const armies = isObject(entry.value) ? entry.value : null;
      const uid = armies?.anchorIdStr || entry.key;
      const score = toNonNegInt(armies?.hostscore);
      if (uid) {
        upsertParticipant(map, uid, {
          score: score ?? undefined,
        });
      }
    }
  } else if (isObject(raw.armies)) {
    for (const [keyUid, armiesVal] of Object.entries(raw.armies)) {
      if (!isObject(armiesVal)) continue;
      const uid = armiesVal.anchorIdStr || keyUid;
      const score = toNonNegInt(armiesVal.hostscore);
      if (uid && score !== null) {
        upsertParticipant(map, uid, { score });
      }
    }
  }

  // 3. 1v1 official result map
  if (isObject(raw.battleResult)) {
    for (const [keyUid, resVal] of Object.entries(raw.battleResult)) {
      if (!isObject(resVal)) continue;
      const uid = resVal.userId || keyUid;
      const score = toNonNegInt(resVal.score) ?? toNonNegInt(resVal.diamondScore);
      upsertParticipant(map, uid, {
        score: score ?? undefined,
        result: mapBattleResultCode(resVal.result),
      });
    }
  }

  // 4. Team PK (2v2) scores if present and 1v1 entries are missing
  if (Array.isArray(raw.teamArmies) && raw.teamArmies.length > 0) {
    for (const team of raw.teamArmies) {
      if (!isObject(team)) continue;
      const teamId = String(team.teamId ?? '').trim();
      const total = toNonNegInt(team.teamTotalScore);
      if (teamId && total !== null && map.size < 2) {
        upsertParticipant(map, `team_${teamId}`, {
          uniqueId: `takim_${teamId.slice(-2)}`,
          nickname: `Takım ${teamId.slice(-2)}`,
          score: total,
          teamId,
        });
      } else if (Array.isArray(team.teamUser) && total !== null) {
        for (const tu of team.teamUser) {
          if (!isObject(tu)) continue;
          const uid = tu.userIdStr || tu.userId;
          if (!uid) continue;
          upsertParticipant(map, uid, {
            score: toNonNegInt(tu.score) ?? undefined,
            teamId: teamId || null,
          });
        }
      }
    }
  }

  if (Array.isArray(raw.teamBattleResult) && raw.teamBattleResult.length > 0) {
    for (const team of raw.teamBattleResult) {
      if (!isObject(team)) continue;
      const teamId = String(team.teamId ?? '').trim();
      const total = toNonNegInt(team.totalScore);
      const result = mapBattleResultCode(team.result);
      if (teamId && map.has(`team_${teamId}`)) {
        upsertParticipant(map, `team_${teamId}`, {
          score: total ?? undefined,
          result,
          teamId,
        });
      } else if (Array.isArray(team.teamUser)) {
        for (const tu of team.teamUser) {
          if (!isObject(tu)) continue;
          const uid = tu.userIdStr || tu.userId;
          if (!uid) continue;
          upsertParticipant(map, uid, {
            score: toNonNegInt(tu.score) ?? undefined,
            result,
            teamId: teamId || null,
          });
        }
      }
    }
  }

  const phase = mapPhaseFromSettingsAndAction(raw.action, settings, sameBattlePrev?.phase ?? 'started');
  const timing = parseBattleTiming(settings, sameBattlePrev);
  return finalizeState(battleId, phase, map, timing, nowMs, hostHandleHint) ?? prev;
}

/**
 * Parses a real `WebcastLinkMicArmies` score update payload (proto v3).
 */
export function applyLinkMicArmies(
  prev: LivePkState | null,
  raw: unknown,
  nowMs = Date.now(),
  hostHandleHint?: string
): LivePkState | null {
  if (!isObject(raw)) return prev;

  const settings = raw.battleSettings;
  const battleId = String(
    raw.battleId || (isObject(settings) ? settings.battleId : '') || prev?.battleId || ''
  ).trim();
  if (!battleId || battleId === '0') return prev;

  const sameBattlePrev = prev && prev.battleId === battleId ? prev : null;
  const map = seedMapFromPrev(prev, battleId);

  if (Array.isArray(raw.armies)) {
    for (const entry of raw.armies) {
      if (!isObject(entry)) continue;
      const armies = isObject(entry.value) ? entry.value : null;
      const uid = armies?.anchorIdStr || entry.key;
      const score = toNonNegInt(armies?.hostscore);
      if (!uid || score === null) continue;
      upsertParticipant(map, uid, { score });
    }
  } else if (isObject(raw.armies)) {
    for (const [keyUid, armiesVal] of Object.entries(raw.armies)) {
      if (!isObject(armiesVal)) continue;
      const uid = armiesVal.anchorIdStr || keyUid;
      const score = toNonNegInt(armiesVal.hostscore);
      if (!uid || score === null) continue;
      upsertParticipant(map, uid, { score });
    }
  }

  if (Array.isArray(raw.teamArmies) && raw.teamArmies.length > 0 && map.size < 2) {
    for (const team of raw.teamArmies) {
      if (!isObject(team)) continue;
      const teamId = String(team.teamId ?? '').trim();
      const total = toNonNegInt(team.teamTotalScore);
      if (!teamId || total === null) continue;
      upsertParticipant(map, `team_${teamId}`, {
        uniqueId: `takim_${teamId.slice(-2)}`,
        nickname: `Takım ${teamId.slice(-2)}`,
        score: total,
        teamId,
      });
    }
  }

  const phase = mapPhaseFromSettingsAndAction(null, settings, sameBattlePrev?.phase ?? 'started');
  const timing = parseBattleTiming(settings, sameBattlePrev);
  return finalizeState(battleId, phase, map, timing, nowMs, hostHandleHint) ?? prev;
}

/**
 * Marks an active PK battle as finished when `WebcastLinkMicBattlePunishFinish` fires.
 */
export function applyLinkMicBattlePunishFinish(
  prev: LivePkState | null,
  raw: unknown,
  nowMs = Date.now()
): LivePkState | null {
  if (!prev) return null;
  if (isObject(raw)) {
    const battleId = String(raw.battleId || '').trim();
    if (battleId && battleId !== '0' && battleId !== prev.battleId) {
      return prev;
    }
  }
  return {
    ...prev,
    active: false,
    phase: 'finished',
    updatedAt: new Date(nowMs).toISOString(),
  };
}
