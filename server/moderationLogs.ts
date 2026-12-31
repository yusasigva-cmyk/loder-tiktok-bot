import fs from 'node:fs';
import { createRequire } from 'node:module';
import type {
  ModerationActionRecord,
  ModerationActionStatus,
  ModerationUserHistorySummary,
  ModerationViolationCategory,
} from '../src/types.ts';
import { DATA_ROOT, DB_PATH } from './recorderDb.ts';

const require = createRequire(import.meta.url);

interface SqliteStatement {
  run: (...params: unknown[]) => { changes?: number | bigint };
  all: (...params: unknown[]) => Array<Record<string, unknown>>;
}

interface SqliteDatabase {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatement;
}

const MAX_DB_MODERATION_LOGS = 2000;
const MAX_MEMORY_LOGS = 400;

let logsDb: SqliteDatabase | null = null;
let dbAttempted = false;
const memoryLogs: ModerationActionRecord[] = [];
const seenLogIds = new Set<string>();

function ensureLogsDb(): SqliteDatabase | null {
  if (logsDb) return logsDb;
  if (dbAttempted) return null;
  dbAttempted = true;
  try {
    if (!fs.existsSync(DATA_ROOT)) {
      fs.mkdirSync(DATA_ROOT, { recursive: true });
    }
    const sqlite = require('node:sqlite') as { DatabaseSync: new (p: string) => SqliteDatabase };
    const instance = new sqlite.DatabaseSync(DB_PATH);
    instance.exec('PRAGMA journal_mode = WAL;');
    instance.exec(`
      CREATE TABLE IF NOT EXISTS moderation_logs (
        id TEXT PRIMARY KEY,
        handle TEXT NOT NULL,
        room_id TEXT,
        user_id TEXT,
        unique_id TEXT NOT NULL,
        nickname TEXT NOT NULL,
        message_id TEXT,
        message_text TEXT NOT NULL,
        normalized_text TEXT NOT NULL,
        category TEXT NOT NULL,
        severity TEXT NOT NULL,
        reason TEXT NOT NULL,
        confidence REAL NOT NULL,
        repeat_count INTEGER,
        target_action TEXT NOT NULL,
        mute_duration_minutes INTEGER NOT NULL,
        action_status TEXT NOT NULL,
        action_detail TEXT NOT NULL,
        official_api_supported INTEGER NOT NULL,
        notifier_sent INTEGER NOT NULL,
        detected_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_mod_logs_handle_detected
        ON moderation_logs (handle, detected_at DESC);
      CREATE INDEX IF NOT EXISTS idx_mod_logs_user
        ON moderation_logs (unique_id, detected_at DESC);
    `);
    logsDb = instance;
    return instance;
  } catch (err) {
    console.warn('Moderation logs SQLite init skipped:', err instanceof Error ? err.message : err);
    return null;
  }
}

function rowToRecord(r: Record<string, unknown>): ModerationActionRecord {
  const cat = String(r.category || 'spam') as ModerationViolationCategory;
  const sev = String(r.severity || 'medium');
  const status = String(r.action_status || 'alert_only') as ModerationActionStatus;
  return {
    id: String(r.id),
    handle: String(r.handle),
    roomId: r.room_id ? String(r.room_id) : null,
    userId: r.user_id ? String(r.user_id) : null,
    uniqueId: String(r.unique_id),
    nickname: String(r.nickname),
    messageId: r.message_id ? String(r.message_id) : null,
    messageText: String(r.message_text),
    normalizedText: String(r.normalized_text),
    category: cat,
    severity:
      sev === 'low' || sev === 'high' || sev === 'critical' ? sev : 'medium',
    reason: String(r.reason),
    confidence: Number.isFinite(Number(r.confidence)) ? Number(r.confidence) : 1,
    repeatCount: r.repeat_count !== null && r.repeat_count !== undefined ? Number(r.repeat_count) : null,
    targetAction: 'mute',
    muteDurationMinutes: Number(r.mute_duration_minutes) || 5,
    actionStatus: status,
    actionDetail: String(r.action_detail || ''),
    officialApiSupported: Boolean(Number(r.official_api_supported)),
    notifierSent: Boolean(Number(r.notifier_sent)),
    detectedAt: String(r.detected_at),
  };
}

export function recordModerationLog(entry: ModerationActionRecord): boolean {
  if (!entry.id || seenLogIds.has(entry.id)) {
    return false;
  }
  seenLogIds.add(entry.id);
  if (seenLogIds.size > MAX_MEMORY_LOGS * 3) {
    const oldest = seenLogIds.values().next().value;
    if (oldest) seenLogIds.delete(oldest);
  }

  memoryLogs.unshift(entry);
  if (memoryLogs.length > MAX_MEMORY_LOGS) {
    memoryLogs.length = MAX_MEMORY_LOGS;
  }

  const db = ensureLogsDb();
  if (!db) return true;
  try {
    db.prepare(`
      INSERT OR IGNORE INTO moderation_logs (
        id, handle, room_id, user_id, unique_id, nickname,
        message_id, message_text, normalized_text, category,
        severity, reason, confidence, repeat_count,
        target_action, mute_duration_minutes, action_status,
        action_detail, official_api_supported, notifier_sent, detected_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      entry.id,
      entry.handle.toLowerCase().replace(/^@/, ''),
      entry.roomId,
      entry.userId,
      entry.uniqueId.replace(/^@/, '').slice(0, 60),
      entry.nickname.slice(0, 80),
      entry.messageId,
      entry.messageText.slice(0, 400),
      entry.normalizedText.slice(0, 400),
      entry.category,
      entry.severity,
      entry.reason.slice(0, 200),
      entry.confidence,
      entry.repeatCount,
      entry.targetAction,
      entry.muteDurationMinutes,
      entry.actionStatus,
      entry.actionDetail.slice(0, 300),
      entry.officialApiSupported ? 1 : 0,
      entry.notifierSent ? 1 : 0,
      entry.detectedAt
    );

    db.prepare(`
      DELETE FROM moderation_logs
      WHERE id NOT IN (
        SELECT id FROM moderation_logs
        ORDER BY detected_at DESC
        LIMIT ?
      )
    `).run(MAX_DB_MODERATION_LOGS);
  } catch (err) {
    console.warn('Failed to persist moderation log:', err instanceof Error ? err.message : err);
  }
  return true;
}

export interface ListModerationLogsOptions {
  handle?: string;
  category?: string;
  uniqueId?: string;
  limit?: number;
}

export function listModerationLogs(opts: ListModerationLogsOptions = {}): ModerationActionRecord[] {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(opts.limit ?? 80)));
  const cleanHandle = opts.handle ? opts.handle.toLowerCase().replace(/^@/, '').trim() : '';
  const cleanCategory = opts.category ? opts.category.trim().toLowerCase() : '';
  const cleanUser = opts.uniqueId ? opts.uniqueId.toLowerCase().replace(/^@/, '').trim() : '';

  const db = ensureLogsDb();
  if (db) {
    try {
      const clauses: string[] = [];
      const params: unknown[] = [];
      if (cleanHandle) {
        clauses.push('handle = ?');
        params.push(cleanHandle);
      }
      if (cleanCategory && cleanCategory !== 'all') {
        clauses.push('category = ?');
        params.push(cleanCategory);
      }
      if (cleanUser) {
        clauses.push('LOWER(unique_id) = ?');
        params.push(cleanUser);
      }
      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      params.push(safeLimit);
      const rows = db
        .prepare(`SELECT * FROM moderation_logs ${whereSql} ORDER BY detected_at DESC LIMIT ?`)
        .all(...params);
      return rows.map(rowToRecord);
    } catch {
      // fall through to memory cache
    }
  }

  return memoryLogs
    .filter((entry) => {
      if (cleanHandle && entry.handle !== cleanHandle) return false;
      if (cleanCategory && cleanCategory !== 'all' && entry.category !== cleanCategory) return false;
      if (cleanUser && entry.uniqueId.toLowerCase() !== cleanUser) return false;
      return true;
    })
    .slice(0, safeLimit);
}

export function listUserViolationHistory(
  handle?: string,
  limit = 60,
  getCooldownUntil?: (handle: string, uniqueId: string) => string | null
): ModerationUserHistorySummary[] {
  const logs = listModerationLogs({ handle, limit: 200 });
  const map = new Map<string, ModerationUserHistorySummary>();

  for (const log of logs) {
    const key = `${log.handle}::${log.uniqueId.toLowerCase()}`;
    let existing = map.get(key);
    if (!existing) {
      existing = {
        handle: log.handle,
        uniqueId: log.uniqueId,
        nickname: log.nickname,
        totalViolations: 0,
        lastViolationAt: log.detectedAt,
        lastCategory: log.category,
        lastMessage: log.messageText,
        lastActionStatus: log.actionStatus,
        activeCooldownUntil: getCooldownUntil ? getCooldownUntil(log.handle, log.uniqueId) : null,
        categories: {},
      };
      map.set(key, existing);
    }
    existing.totalViolations += 1;
    existing.categories[log.category] = (existing.categories[log.category] ?? 0) + 1;
    if (log.detectedAt > existing.lastViolationAt) {
      existing.lastViolationAt = log.detectedAt;
      existing.lastCategory = log.category;
      existing.lastMessage = log.messageText;
      existing.lastActionStatus = log.actionStatus;
    }
  }

  return Array.from(map.values())
    .sort((a, b) => Date.parse(b.lastViolationAt) - Date.parse(a.lastViolationAt))
    .slice(0, Math.max(1, Math.min(100, Math.floor(limit))));
}

export function clearModerationLogs(handle?: string): void {
  const cleanHandle = handle ? handle.toLowerCase().replace(/^@/, '').trim() : '';
  if (cleanHandle) {
    for (let i = memoryLogs.length - 1; i >= 0; i--) {
      if (memoryLogs[i].handle === cleanHandle) {
        memoryLogs.splice(i, 1);
      }
    }
  } else {
    memoryLogs.length = 0;
    seenLogIds.clear();
  }

  const db = ensureLogsDb();
  if (!db) return;
  try {
    if (cleanHandle) {
      db.prepare('DELETE FROM moderation_logs WHERE handle = ?').run(cleanHandle);
    } else {
      db.prepare('DELETE FROM moderation_logs').run();
    }
  } catch (err) {
    console.warn('Failed to clear moderation logs:', err instanceof Error ? err.message : err);
  }
}

export function getModerationAggregateFromLogs(handle?: string): {
  totalViolations: number;
  byCategory: Partial<Record<ModerationViolationCategory, number>>;
  byActionStatus: Partial<Record<ModerationActionStatus, number>>;
  appliedCount: number;
  unsupportedCount: number;
  failedCount: number;
  alertOnlyCount: number;
  exemptSkippedCount: number;
  duplicateSkippedCount: number;
} {
  const logs = listModerationLogs({ handle, limit: 200 });
  const byCategory: Partial<Record<ModerationViolationCategory, number>> = {};
  const byActionStatus: Partial<Record<ModerationActionStatus, number>> = {};

  for (const l of logs) {
    byCategory[l.category] = (byCategory[l.category] ?? 0) + 1;
    byActionStatus[l.actionStatus] = (byActionStatus[l.actionStatus] ?? 0) + 1;
  }

  return {
    totalViolations: logs.length,
    byCategory,
    byActionStatus,
    appliedCount: byActionStatus.applied ?? 0,
    unsupportedCount: byActionStatus.unsupported_no_api_permission ?? 0,
    failedCount: byActionStatus.failed ?? 0,
    alertOnlyCount: byActionStatus.alert_only ?? 0,
    exemptSkippedCount: byActionStatus.skipped_exempt ?? 0,
    duplicateSkippedCount: byActionStatus.skipped_duplicate ?? 0,
  };
}
