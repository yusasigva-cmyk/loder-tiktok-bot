import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import type { SpamViolationRecord } from '../src/types.ts';
import { DATA_ROOT, DB_PATH } from './recorderDb.ts';

const require = createRequire(import.meta.url);

export interface SpamDetectorOptions {
  /** Identical/normalized messages required to trigger violation (default: 3). */
  threshold?: number;
  /** Sliding time window in milliseconds (default: 5000). */
  windowMs?: number;
  /** Maximum number of different intervening messages allowed between two matching repeats (default: 1). */
  maxIntervening?: number;
  /** Minimum cooldown in milliseconds before re-alerting the same user for the same burst. */
  cooldownMs?: number;
  /** Bounded tracked user entries to avoid unbounded memory growth on 24/7 servers. */
  maxUsers?: number;
}

export interface SpamCheckInput {
  roomHandle: string;
  roomId?: string | null;
  userId?: string | null;
  uniqueId: string;
  nickname: string;
  text: string;
  isHost: boolean;
  isModerator: boolean;
  isWhitelisted?: boolean;
  timestampMs?: number;
}

export interface SpamCheckResult {
  isSpam: boolean;
  exempt: boolean;
  normalizedText: string;
  repeatCount: number;
  violation: SpamViolationRecord | null;
}

interface UserMessageSample {
  normalizedText: string;
  timestampMs: number;
}

interface UserHistoryEntry {
  samples: UserMessageSample[];
  lastSeenMs: number;
  lastAlertedMs: number;
}

const ZERO_WIDTH_RE = /[\u200B-\u200D\u2060\uFEFF]/g;
const VARIATION_SELECTOR_RE = /[\uFE0E\uFE0F]/g;

/**
 * Normalizes a TikTok LIVE chat message synchronously for fast spam matching:
 *  - Unicode NFKC normalization
 *  - Strips invisible zero-width characters & variation selectors
 *  - Turkish-aware lowercase conversion (İ→i, I→ı, etc.)
 *  - Strips punctuation and collapses whitespace
 *  - Preserves emoji sequences (pure emoji OR text+emoji) so emoji floods are detected cleanly
 */
export function normalizeChatText(raw: string): string {
  const input = (raw || '')
    .normalize('NFKC')
    .replace(ZERO_WIDTH_RE, '')
    .replace(VARIATION_SELECTOR_RE, '')
    .trim();
  if (!input) return '';

  const lowered = input.toLocaleLowerCase('tr-TR');
  // Replace punctuation and separators (keep Unicode letters/digits, incl. Turkish)
  const stripped = lowered
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (stripped.length > 0) {
    return stripped;
  }

  // Fallback for pure emoji/symbol messages (collapse whitespace only)
  return lowered.replace(/\s+/g, '').trim();
}

/**
 * Bounded Damerau-Levenshtein distance check that exits early once distance exceeds maxDist.
 * Handles insertions, deletions, substitutions, and adjacent transpositions.
 */
function isWithinEditDistance(a: string, b: string, maxDist: number): boolean {
  const lenA = a.length;
  const lenB = b.length;
  if (Math.abs(lenA - lenB) > maxDist) return false;

  const dp: number[][] = Array.from({ length: lenA + 1 }, () => new Array<number>(lenB + 1).fill(0));
  for (let i = 0; i <= lenA; i++) dp[i][0] = i;
  for (let j = 0; j <= lenB; j++) dp[0][j] = j;

  for (let i = 1; i <= lenA; i++) {
    let rowMin = Infinity;
    for (let j = 1; j <= lenB; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return false;
  }

  return dp[lenA][lenB] <= maxDist;
}

/**
 * Computes whether two normalized chat strings are identical or near-identical
 * (handles elongation, minor typos, Turkish dotless ı/i swaps, and small edits).
 */
export function areMessagesEquivalent(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;

  // Collapse 3+ consecutive identical characters (e.g. "selaaaam" -> "selaam")
  // and fold Turkish dotless ı -> i during similarity comparison (mobile keyboard swaps)
  const foldForMatch = (s: string) => s.replace(/ı/g, 'i').replace(/(.)\1{2,}/gu, '$1$1');
  const sqA = foldForMatch(a);
  const sqB = foldForMatch(b);
  if (sqA === sqB) return true;

  // Avoid false positives on very short normal chat messages (e.g. "sa", "slm", "evet", "ok")
  const minLen = Math.min(sqA.length, sqB.length);
  const maxLen = Math.max(sqA.length, sqB.length);
  if (minLen < 6) return false;

  // Allow tiny spelling differences (1 edit for 6-10 chars, 2 edits for >=11 chars)
  const maxDist = maxLen >= 11 ? 2 : 1;
  if (minLen / maxLen >= 0.78 && isWithinEditDistance(sqA, sqB, maxDist)) {
    return true;
  }

  if (a.length < 8 || b.length < 8 || minLen / maxLen < 0.85) return false;

  // Fast token-overlap check for near-identical multi-word spam strings
  const tokensA = a.split(' ');
  const tokensB = b.split(' ');
  if (tokensA.length === tokensB.length && tokensA.length >= 2) {
    let matches = 0;
    for (let i = 0; i < tokensA.length; i++) {
      if (tokensA[i] === tokensB[i] || foldForMatch(tokensA[i]) === foldForMatch(tokensB[i])) {
        matches++;
      }
    }
    if (matches / tokensA.length >= 0.8) return true;
  }

  return false;
}

export class SpamDetector {
  private threshold: number;
  private windowMs: number;
  private maxIntervening: number;
  private cooldownMs: number;
  private readonly maxUsers: number;
  private readonly users = new Map<string, UserHistoryEntry>();
  private lastSweepMs = 0;

  constructor(options: SpamDetectorOptions = {}) {
    this.threshold = Math.max(2, Math.floor(options.threshold ?? 3));
    this.windowMs = Math.max(1000, Math.floor(options.windowMs ?? 5000));
    this.maxIntervening = Math.max(0, Math.floor(options.maxIntervening ?? 1));
    this.cooldownMs = Math.max(0, Math.floor(options.cooldownMs ?? 10_000));
    this.maxUsers = Math.max(100, Math.floor(options.maxUsers ?? 2000));
  }

  public updateOptions(partial: Pick<SpamDetectorOptions, 'threshold' | 'windowMs' | 'maxIntervening' | 'cooldownMs'>): void {
    if (typeof partial.threshold === 'number' && Number.isFinite(partial.threshold)) {
      this.threshold = Math.max(2, Math.min(10, Math.floor(partial.threshold)));
    }
    if (typeof partial.windowMs === 'number' && Number.isFinite(partial.windowMs)) {
      this.windowMs = Math.max(1000, Math.min(30_000, Math.floor(partial.windowMs)));
    }
    if (typeof partial.maxIntervening === 'number' && Number.isFinite(partial.maxIntervening)) {
      this.maxIntervening = Math.max(0, Math.min(3, Math.floor(partial.maxIntervening)));
    }
    if (typeof partial.cooldownMs === 'number' && Number.isFinite(partial.cooldownMs)) {
      this.cooldownMs = Math.max(0, Math.floor(partial.cooldownMs));
    }
  }

  /**
   * Synchronously evaluates a single chat message against repeat flood rules.
   * Allows up to `maxIntervening` (default: 1) different messages between repeated occurrences.
   * Hosts, moderators, and whitelisted users are strictly exempt.
   */
  public check(input: SpamCheckInput): SpamCheckResult {
    const normalizedText = normalizeChatText(input.text);
    const now = typeof input.timestampMs === 'number' && Number.isFinite(input.timestampMs)
      ? input.timestampMs
      : Date.now();

    if (input.isHost || input.isModerator || input.isWhitelisted) {
      return {
        isSpam: false,
        exempt: true,
        normalizedText,
        repeatCount: 0,
        violation: null,
      };
    }

    if (!normalizedText) {
      return {
        isSpam: false,
        exempt: false,
        normalizedText: '',
        repeatCount: 0,
        violation: null,
      };
    }

    const roomKey = input.roomHandle.toLowerCase().replace(/^@/, '');
    const userIdentity = (input.userId || input.uniqueId || '').toLowerCase().replace(/^@/, '');
    if (!userIdentity) {
      return {
        isSpam: false,
        exempt: false,
        normalizedText,
        repeatCount: 0,
        violation: null,
      };
    }

    const key = `${roomKey}::${userIdentity}`;
    const cutoff = now - this.windowMs;
    const maxSamples = Math.max(6, this.threshold * (this.maxIntervening + 1) + 2);
    let entry = this.users.get(key);

    if (!entry) {
      entry = {
        samples: [{ normalizedText, timestampMs: now }],
        lastSeenMs: now,
        lastAlertedMs: 0,
      };
      this.users.set(key, entry);
      this.pruneIfNeeded(now);
      return {
        isSpam: false,
        exempt: false,
        normalizedText,
        repeatCount: 1,
        violation: null,
      };
    }

    // Keep only samples within the sliding time window
    const active = entry.samples.filter((s) => s.timestampMs >= cutoff);
    active.push({ normalizedText, timestampMs: now });
    entry.samples = active.length > maxSamples ? active.slice(active.length - maxSamples) : active;
    entry.lastSeenMs = now;

    // Walk backward from the latest message counting equivalent messages
    // while allowing at most `maxIntervening` non-matching messages between consecutive matches.
    const anchor = normalizedText;
    let repeatCount = 1; // latest message itself
    let gapSinceLastMatch = 0;

    for (let i = entry.samples.length - 2; i >= 0; i--) {
      const sample = entry.samples[i];
      if (areMessagesEquivalent(anchor, sample.normalizedText)) {
        repeatCount += 1;
        gapSinceLastMatch = 0;
      } else {
        gapSinceLastMatch += 1;
        if (gapSinceLastMatch > this.maxIntervening) {
          break;
        }
      }
    }

    // Refresh insertion order for lightweight LRU eviction
    this.users.delete(key);
    this.users.set(key, entry);
    this.pruneIfNeeded(now);

    const inCooldown = entry.lastAlertedMs > 0 && now - entry.lastAlertedMs < this.cooldownMs;

    if (repeatCount >= this.threshold && !inCooldown) {
      entry.lastAlertedMs = now;
      const violation: SpamViolationRecord = {
        id: `spam_${now}_${crypto.randomBytes(3).toString('hex')}`,
        handle: roomKey,
        roomId: input.roomId ?? null,
        userId: input.userId ?? null,
        uniqueId: input.uniqueId.replace(/^@/, '').slice(0, 60),
        nickname: (input.nickname || input.uniqueId).slice(0, 80),
        sampleText: input.text.slice(0, 280),
        normalizedText: normalizedText.slice(0, 280),
        repeatCount,
        windowMs: this.windowMs,
        reason: 'repeated_message_flood',
        detectedAt: new Date(now).toISOString(),
        actionTaken: 'alert_only',
      };
      return {
        isSpam: true,
        exempt: false,
        normalizedText,
        repeatCount,
        violation,
      };
    }

    return {
      isSpam: false,
      exempt: false,
      normalizedText,
      repeatCount,
      violation: null,
    };
  }

  public resetRoom(roomHandle: string): void {
    const prefix = `${roomHandle.toLowerCase().replace(/^@/, '')}::`;
    for (const key of this.users.keys()) {
      if (key.startsWith(prefix)) {
        this.users.delete(key);
      }
    }
  }

  public clear(): void {
    this.users.clear();
  }

  public getTrackedUserCount(): number {
    return this.users.size;
  }

  public pruneStale(now = Date.now()): number {
    const staleBefore = now - Math.max(this.windowMs * 4, this.cooldownMs * 2, 30_000);
    let removed = 0;
    for (const [k, v] of this.users) {
      if (v.lastSeenMs < staleBefore) {
        this.users.delete(k);
        removed += 1;
      }
    }
    this.lastSweepMs = now;
    return removed;
  }

  private pruneIfNeeded(now: number): void {
    const shouldSweep =
      this.users.size > this.maxUsers || (this.users.size > 0 && now - this.lastSweepMs >= 30_000);
    if (!shouldSweep) return;

    this.pruneStale(now);
    while (this.users.size > this.maxUsers) {
      const oldest = this.users.keys().next().value;
      if (!oldest) break;
      this.users.delete(oldest);
    }
  }
}

interface SqliteStatement {
  run: (...params: unknown[]) => { changes?: number | bigint };
  all: (...params: unknown[]) => Array<Record<string, unknown>>;
}

interface SqliteDatabase {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatement;
}

const MAX_DB_SPAM_ROWS = 1000;
let spamDb: SqliteDatabase | null = null;

function ensureSpamDb(): SqliteDatabase | null {
  if (spamDb) return spamDb;
  try {
    if (!fs.existsSync(DATA_ROOT)) {
      fs.mkdirSync(DATA_ROOT, { recursive: true });
    }
    const sqlite = require('node:sqlite') as { DatabaseSync: new (p: string) => SqliteDatabase };
    const instance = new sqlite.DatabaseSync(DB_PATH);
    instance.exec('PRAGMA journal_mode = WAL;');
    instance.exec(`
      CREATE TABLE IF NOT EXISTS live_spam_violations (
        id TEXT PRIMARY KEY,
        handle TEXT NOT NULL,
        room_id TEXT,
        user_id TEXT,
        unique_id TEXT NOT NULL,
        nickname TEXT NOT NULL,
        sample_text TEXT NOT NULL,
        normalized_text TEXT NOT NULL,
        repeat_count INTEGER NOT NULL,
        window_ms INTEGER NOT NULL,
        reason TEXT NOT NULL,
        detected_at TEXT NOT NULL,
        action_taken TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_spam_handle_detected
        ON live_spam_violations (handle, detected_at DESC);
    `);
    spamDb = instance;
    return instance;
  } catch (err) {
    console.warn('Spam SQLite init skipped:', err instanceof Error ? err.message : err);
    return null;
  }
}

export function recordSpamViolation(v: SpamViolationRecord): void {
  const db = ensureSpamDb();
  if (!db) return;
  try {
    db.prepare(`
      INSERT OR REPLACE INTO live_spam_violations (
        id, handle, room_id, user_id, unique_id, nickname,
        sample_text, normalized_text, repeat_count, window_ms,
        reason, detected_at, action_taken
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      v.id,
      v.handle,
      v.roomId,
      v.userId,
      v.uniqueId,
      v.nickname,
      v.sampleText,
      v.normalizedText,
      v.repeatCount,
      v.windowMs,
      v.reason,
      v.detectedAt,
      v.actionTaken
    );

    // Keep table bounded to last MAX_DB_SPAM_ROWS entries
    db.prepare(`
      DELETE FROM live_spam_violations
      WHERE id NOT IN (
        SELECT id FROM live_spam_violations
        ORDER BY detected_at DESC
        LIMIT ?
      )
    `).run(MAX_DB_SPAM_ROWS);
  } catch (err) {
    console.warn('Failed to persist spam violation:', err instanceof Error ? err.message : err);
  }
}

export function listSpamViolations(handle?: string, limit = 50): SpamViolationRecord[] {
  const db = ensureSpamDb();
  if (!db) return [];
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const cleanHandle = handle ? handle.toLowerCase().replace(/^@/, '').trim() : '';

  try {
    const rows = cleanHandle
      ? db
          .prepare(
            `SELECT * FROM live_spam_violations WHERE handle = ? ORDER BY detected_at DESC LIMIT ?`
          )
          .all(cleanHandle, safeLimit)
      : db
          .prepare(`SELECT * FROM live_spam_violations ORDER BY detected_at DESC LIMIT ?`)
          .all(safeLimit);

    return rows.map((r) => ({
      id: String(r.id),
      handle: String(r.handle),
      roomId: r.room_id ? String(r.room_id) : null,
      userId: r.user_id ? String(r.user_id) : null,
      uniqueId: String(r.unique_id),
      nickname: String(r.nickname),
      sampleText: String(r.sample_text),
      normalizedText: String(r.normalized_text),
      repeatCount: Number(r.repeat_count) || 3,
      windowMs: Number(r.window_ms) || 5000,
      reason: 'repeated_message_flood',
      detectedAt: String(r.detected_at),
      actionTaken: 'alert_only',
    }));
  } catch {
    return [];
  }
}

export const sharedSpamDetector = new SpamDetector({
  threshold: 3,
  windowMs: 5000,
  cooldownMs: 10_000,
  maxUsers: 2500,
});
