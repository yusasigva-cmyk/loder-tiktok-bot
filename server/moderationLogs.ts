import fs from 'node:fs';
import { createRequire } from 'node:module';
import type {
  ModerationActionRecord,
  ModerationActionStatus,
  ModerationDetectionSource,
  ModerationEscalationStage,
  ModerationSeverity,
  ModerationTargetAction,
  ModerationUserHistorySummary,
  ModerationUserNote,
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
const memoryNotes: ModerationUserNote[] = [];
const seenLogIds = new Set<string>();

const SEVERITY_ORDER: Record<ModerationSeverity, number> = {
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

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
        detected_at TEXT NOT NULL,
        violation_count INTEGER,
        escalation_stage TEXT,
        all_categories_json TEXT,
        source TEXT,
        ai_used INTEGER,
        ai_model TEXT,
        ai_latency_ms INTEGER
      );
      CREATE TABLE IF NOT EXISTS moderation_user_notes (
        id TEXT PRIMARY KEY,
        handle TEXT NOT NULL,
        unique_id TEXT NOT NULL,
        note TEXT NOT NULL,
        author TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_mod_logs_handle_detected
        ON moderation_logs (handle, detected_at DESC);
      CREATE INDEX IF NOT EXISTS idx_mod_logs_user
        ON moderation_logs (unique_id, detected_at DESC);
      CREATE INDEX IF NOT EXISTS idx_mod_notes_user
        ON moderation_user_notes (handle, unique_id, created_at DESC);
    `);
    for (const ddl of [
      'ALTER TABLE moderation_logs ADD COLUMN violation_count INTEGER',
      'ALTER TABLE moderation_logs ADD COLUMN escalation_stage TEXT',
      'ALTER TABLE moderation_logs ADD COLUMN all_categories_json TEXT',
      'ALTER TABLE moderation_logs ADD COLUMN source TEXT',
      'ALTER TABLE moderation_logs ADD COLUMN ai_used INTEGER',
      'ALTER TABLE moderation_logs ADD COLUMN ai_model TEXT',
      'ALTER TABLE moderation_logs ADD COLUMN ai_latency_ms INTEGER',
    ]) {
      try {
        instance.exec(ddl);
      } catch {
        // Column already exists on migrated databases
      }
    }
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
  const rawTarget = String(r.target_action || 'mute');
  const targetAction: ModerationTargetAction =
    rawTarget === 'warn' || rawTarget === 'suggest_blacklist' ? rawTarget : 'mute';
  const rawStage = r.escalation_stage ? String(r.escalation_stage) : '';
  const escalationStage: ModerationEscalationStage | null =
    rawStage === 'warn' ||
    rawStage === 'mute_short' ||
    rawStage === 'mute_long' ||
    rawStage === 'suggest_blacklist'
      ? rawStage
      : null;
  let allCategories: ModerationViolationCategory[] | undefined;
  if (typeof r.all_categories_json === 'string' && r.all_categories_json) {
    try {
      const parsed = JSON.parse(r.all_categories_json);
      if (Array.isArray(parsed)) {
        allCategories = parsed.filter((x): x is ModerationViolationCategory => typeof x === 'string');
      }
    } catch {
      allCategories = undefined;
    }
  }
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
    targetAction,
    muteDurationMinutes:
      r.mute_duration_minutes !== null && r.mute_duration_minutes !== undefined
        ? Number(r.mute_duration_minutes)
        : 0,
    violationCount:
      r.violation_count !== null && r.violation_count !== undefined
        ? Number(r.violation_count)
        : null,
    escalationStage,
    allCategories,
    source:
      r.source === 'gemini' || r.source === 'hybrid'
        ? (r.source as ModerationDetectionSource)
        : 'rules',
    aiUsed: Boolean(Number(r.ai_used || 0)),
    aiModel: r.ai_model ? String(r.ai_model) : null,
    aiLatencyMs:
      r.ai_latency_ms !== null && r.ai_latency_ms !== undefined
        ? Number(r.ai_latency_ms)
        : null,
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
        action_detail, official_api_supported, notifier_sent, detected_at,
        violation_count, escalation_stage, all_categories_json,
        source, ai_used, ai_model, ai_latency_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
      entry.detectedAt,
      entry.violationCount ?? null,
      entry.escalationStage ?? null,
      entry.allCategories && entry.allCategories.length > 0
        ? JSON.stringify(entry.allCategories)
        : null,
      entry.source ?? 'rules',
      entry.aiUsed ? 1 : 0,
      entry.aiModel ?? null,
      entry.aiLatencyMs ?? null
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
  roomId?: string;
  category?: string;
  uniqueId?: string;
  limit?: number;
}

export function listModerationLogs(opts: ListModerationLogsOptions = {}): ModerationActionRecord[] {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(opts.limit ?? 80)));
  const cleanHandle = opts.handle ? opts.handle.toLowerCase().replace(/^@/, '').trim() : '';
  const cleanRoomId = opts.roomId ? opts.roomId.trim() : '';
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
      if (cleanRoomId) {
        clauses.push('room_id = ?');
        params.push(cleanRoomId);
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
      if (cleanRoomId && entry.roomId !== cleanRoomId) return false;
      if (cleanCategory && cleanCategory !== 'all' && entry.category !== cleanCategory) return false;
      if (cleanUser && entry.uniqueId.toLowerCase() !== cleanUser) return false;
      return true;
    })
    .slice(0, safeLimit);
}

function buildHandleRoomFilter(handle?: string, roomId?: string): {
  whereSql: string;
  params: unknown[];
  cleanHandle: string;
  cleanRoomId: string;
} {
  const cleanHandle = handle ? handle.toLowerCase().replace(/^@/, '').trim() : '';
  const cleanRoomId = roomId ? roomId.trim() : '';
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (cleanHandle) {
    clauses.push('handle = ?');
    params.push(cleanHandle);
  }
  if (cleanRoomId) {
    clauses.push('room_id = ?');
    params.push(cleanRoomId);
  }
  return {
    whereSql: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
    cleanHandle,
    cleanRoomId,
  };
}

export function listUserViolationHistory(
  handle?: string,
  limit = 60,
  getCooldownUntil?: (handle: string, uniqueId: string, userId?: string | null) => string | null,
  roomId?: string
): ModerationUserHistorySummary[] {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  const { whereSql, params, cleanHandle, cleanRoomId } = buildHandleRoomFilter(handle, roomId);

  const db = ensureLogsDb();
  if (db) {
    try {
      const groupedRows = db
        .prepare(
          `SELECT
            handle,
            LOWER(unique_id) AS user_key,
            COUNT(*) AS total_violations,
            MAX(detected_at) AS last_violation_at
          FROM moderation_logs
          ${whereSql}
          GROUP BY handle, LOWER(unique_id)
          ORDER BY last_violation_at DESC
          LIMIT ?`
        )
        .all(...params, safeLimit);

      if (groupedRows.length === 0) return [];

      const categoryRows = db
        .prepare(
          `SELECT
            handle,
            LOWER(unique_id) AS user_key,
            category,
            COUNT(*) AS cnt
          FROM moderation_logs
          ${whereSql}
          GROUP BY handle, LOWER(unique_id), category`
        )
        .all(...params);

      const categoriesMap = new Map<string, Partial<Record<ModerationViolationCategory, number>>>();
      for (const r of categoryRows) {
        const key = `${String(r.handle)}::${String(r.user_key)}`;
        let bag = categoriesMap.get(key);
        if (!bag) {
          bag = {};
          categoriesMap.set(key, bag);
        }
        const cat = String(r.category || 'spam') as ModerationViolationCategory;
        bag[cat] = Number(r.cnt) || 0;
      }

      const latestStmt = db.prepare(
        `SELECT unique_id, nickname, user_id, category, message_text, action_status, detected_at
         FROM moderation_logs
         WHERE handle = ? AND LOWER(unique_id) = ?${cleanRoomId ? ' AND room_id = ?' : ''}
         ORDER BY detected_at DESC
         LIMIT 1`
      );

      const severityRows = db
        .prepare(
          `SELECT handle, LOWER(unique_id) AS user_key, severity
           FROM moderation_logs
           ${whereSql}
           GROUP BY handle, LOWER(unique_id), severity`
        )
        .all(...params);
      const maxRiskMap = new Map<string, ModerationSeverity>();
      for (const r of severityRows) {
        const key = `${String(r.handle)}::${String(r.user_key)}`;
        const sevRaw = String(r.severity || 'low');
        const sev: ModerationSeverity =
          sevRaw === 'critical' || sevRaw === 'high' || sevRaw === 'medium' ? sevRaw : 'low';
        const prev = maxRiskMap.get(key) ?? 'low';
        if (SEVERITY_ORDER[sev] > SEVERITY_ORDER[prev]) {
          maxRiskMap.set(key, sev);
        }
      }

      const notesRows = db
        .prepare(
          cleanHandle
            ? `SELECT handle, LOWER(unique_id) AS user_key, note, created_at
               FROM moderation_user_notes
               WHERE handle = ?
               ORDER BY created_at DESC`
            : `SELECT handle, LOWER(unique_id) AS user_key, note, created_at
               FROM moderation_user_notes
               ORDER BY created_at DESC`
        )
        .all(...(cleanHandle ? [cleanHandle] : []));
      const notesMetaMap = new Map<string, { count: number; latestNote: string | null }>();
      for (const r of notesRows) {
        const key = `${String(r.handle)}::${String(r.user_key)}`;
        const existing = notesMetaMap.get(key);
        if (!existing) {
          notesMetaMap.set(key, { count: 1, latestNote: String(r.note || '') });
        } else {
          existing.count += 1;
        }
      }

      const results: ModerationUserHistorySummary[] = [];
      for (const row of groupedRows) {
        const rowHandle = String(row.handle);
        const userKey = String(row.user_key);
        const latestArgs: unknown[] = cleanRoomId
          ? [rowHandle, userKey, cleanRoomId]
          : [rowHandle, userKey];
        const latest = latestStmt.all(...latestArgs)[0];
        if (!latest) continue;
        const uniqueId = String(latest.unique_id);
        const userId = latest.user_id ? String(latest.user_id) : null;
        const mapKey = `${rowHandle}::${userKey}`;
        const noteMeta = notesMetaMap.get(mapKey);
        results.push({
          handle: rowHandle,
          uniqueId,
          nickname: String(latest.nickname || uniqueId),
          totalViolations: Number(row.total_violations) || 0,
          lastViolationAt: String(latest.detected_at),
          lastCategory: String(latest.category || 'spam') as ModerationViolationCategory,
          lastMessage: String(latest.message_text || ''),
          lastActionStatus: String(latest.action_status || 'alert_only') as ModerationActionStatus,
          activeCooldownUntil: getCooldownUntil
            ? getCooldownUntil(rowHandle, uniqueId, userId)
            : null,
          highestRiskLevel: maxRiskMap.get(mapKey) ?? 'low',
          notesCount: noteMeta?.count ?? 0,
          latestNote: noteMeta?.latestNote ?? null,
          categories: categoriesMap.get(mapKey) || {},
        });
      }
      return results;
    } catch {
      // fall through to in-memory fallback
    }
  }

  const map = new Map<string, ModerationUserHistorySummary & { userId?: string | null }>();
  for (const log of memoryLogs) {
    if (cleanHandle && log.handle !== cleanHandle) continue;
    if (cleanRoomId && log.roomId !== cleanRoomId) continue;
    const key = `${log.handle}::${log.uniqueId.toLowerCase()}`;
    let existing = map.get(key);
    if (!existing) {
      existing = {
        handle: log.handle,
        uniqueId: log.uniqueId,
        nickname: log.nickname,
        userId: log.userId ?? null,
        totalViolations: 0,
        lastViolationAt: log.detectedAt,
        lastCategory: log.category,
        lastMessage: log.messageText,
        lastActionStatus: log.actionStatus,
        activeCooldownUntil: getCooldownUntil
          ? getCooldownUntil(log.handle, log.uniqueId, log.userId)
          : null,
        highestRiskLevel: log.severity,
        notesCount: 0,
        latestNote: null,
        categories: {},
      };
      map.set(key, existing);
    }
    existing.totalViolations += 1;
    existing.categories[log.category] = (existing.categories[log.category] ?? 0) + 1;
    if (SEVERITY_ORDER[log.severity] > SEVERITY_ORDER[existing.highestRiskLevel ?? 'low']) {
      existing.highestRiskLevel = log.severity;
    }
    if (log.detectedAt > existing.lastViolationAt) {
      existing.lastViolationAt = log.detectedAt;
      existing.lastCategory = log.category;
      existing.lastMessage = log.messageText;
      existing.lastActionStatus = log.actionStatus;
      existing.userId = log.userId ?? existing.userId;
      existing.activeCooldownUntil = getCooldownUntil
        ? getCooldownUntil(log.handle, log.uniqueId, existing.userId)
        : null;
    }
  }

  return Array.from(map.values())
    .sort((a, b) => Date.parse(b.lastViolationAt) - Date.parse(a.lastViolationAt))
    .slice(0, safeLimit)
    .map(({ userId: _uid, ...rest }) => rest);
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

export function getModerationAggregateFromLogs(handle?: string, roomId?: string): {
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
  const { whereSql, params, cleanHandle, cleanRoomId } = buildHandleRoomFilter(handle, roomId);
  const byCategory: Partial<Record<ModerationViolationCategory, number>> = {};
  const byActionStatus: Partial<Record<ModerationActionStatus, number>> = {};

  const db = ensureLogsDb();
  if (db) {
    try {
      let total = 0;
      const catRows = db
        .prepare(`SELECT category, COUNT(*) AS cnt FROM moderation_logs ${whereSql} GROUP BY category`)
        .all(...params);
      for (const r of catRows) {
        const cnt = Number(r.cnt) || 0;
        byCategory[String(r.category || 'spam') as ModerationViolationCategory] = cnt;
        total += cnt;
      }

      const statusRows = db
        .prepare(
          `SELECT action_status, COUNT(*) AS cnt FROM moderation_logs ${whereSql} GROUP BY action_status`
        )
        .all(...params);
      for (const r of statusRows) {
        byActionStatus[String(r.action_status || 'alert_only') as ModerationActionStatus] =
          Number(r.cnt) || 0;
      }

      return {
        totalViolations: total,
        byCategory,
        byActionStatus,
        appliedCount: byActionStatus.applied ?? 0,
        unsupportedCount: byActionStatus.unsupported_no_api_permission ?? 0,
        failedCount: byActionStatus.failed ?? 0,
        alertOnlyCount: byActionStatus.alert_only ?? 0,
        exemptSkippedCount: byActionStatus.skipped_exempt ?? 0,
        duplicateSkippedCount: byActionStatus.skipped_duplicate ?? 0,
      };
    } catch {
      // fall through to memory cache
    }
  }

  let total = 0;
  for (const l of memoryLogs) {
    if (cleanHandle && l.handle !== cleanHandle) continue;
    if (cleanRoomId && l.roomId !== cleanRoomId) continue;
    total += 1;
    byCategory[l.category] = (byCategory[l.category] ?? 0) + 1;
    byActionStatus[l.actionStatus] = (byActionStatus[l.actionStatus] ?? 0) + 1;
  }

  return {
    totalViolations: total,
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

/**
 * Counts distinct violating messages (incidents) for a user in a room so a single
 * message triggering multiple rules counts as 1 incident toward escalation.
 */
export function countUserViolationIncidents(
  handle: string,
  uniqueId: string,
  userId?: string | null
): number {
  const cleanHandle = handle.toLowerCase().replace(/^@/, '').trim();
  const cleanUser = uniqueId.toLowerCase().replace(/^@/, '').trim();
  const cleanUid = (userId || '').trim();
  if (!cleanHandle || (!cleanUser && !cleanUid)) return 0;

  const db = ensureLogsDb();
  if (db) {
    try {
      const row = cleanUid
        ? db
            .prepare(
              `SELECT COUNT(DISTINCT COALESCE(message_id, id)) AS cnt
               FROM moderation_logs
               WHERE handle = ? AND (user_id = ? OR LOWER(unique_id) = ?)`
            )
            .all(cleanHandle, cleanUid, cleanUser)[0]
        : db
            .prepare(
              `SELECT COUNT(DISTINCT COALESCE(message_id, id)) AS cnt
               FROM moderation_logs
               WHERE handle = ? AND LOWER(unique_id) = ?`
            )
            .all(cleanHandle, cleanUser)[0];
      return Number(row?.cnt) || 0;
    } catch {
      // fall through to memory cache
    }
  }

  const seen = new Set<string>();
  for (const log of memoryLogs) {
    if (log.handle !== cleanHandle) continue;
    const matchesUser =
      (cleanUid && log.userId === cleanUid) || log.uniqueId.toLowerCase() === cleanUser;
    if (!matchesUser) continue;
    seen.add(log.messageId || log.id);
  }
  return seen.size;
}

export function addUserModerationNote(input: {
  handle: string;
  uniqueId: string;
  note: string;
  author?: string;
}): ModerationUserNote | null {
  const cleanHandle = input.handle.toLowerCase().replace(/^@+/, '').trim().slice(0, 60);
  const cleanUser = input.uniqueId.replace(/^@+/, '').trim().toLowerCase().slice(0, 60);
  const cleanNote = input.note.trim().slice(0, 400);
  if (!cleanHandle || !cleanUser || !cleanNote) return null;

  const record: ModerationUserNote = {
    id: `note_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    handle: cleanHandle,
    uniqueId: cleanUser,
    note: cleanNote,
    author: (input.author || 'Moderatör').trim().slice(0, 60),
    createdAt: new Date().toISOString(),
  };

  memoryNotes.unshift(record);
  if (memoryNotes.length > 500) memoryNotes.length = 500;

  const db = ensureLogsDb();
  if (db) {
    try {
      db.prepare(
        `INSERT INTO moderation_user_notes (id, handle, unique_id, note, author, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(
        record.id,
        record.handle,
        record.uniqueId,
        record.note,
        record.author,
        record.createdAt
      );
    } catch (err) {
      console.warn('Failed to persist moderation note:', err instanceof Error ? err.message : err);
    }
  }
  return record;
}

export function listUserModerationNotes(opts: {
  handle?: string;
  uniqueId?: string;
  limit?: number;
} = {}): ModerationUserNote[] {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(opts.limit ?? 80)));
  const cleanHandle = opts.handle ? opts.handle.toLowerCase().replace(/^@+/, '').trim() : '';
  const cleanUser = opts.uniqueId ? opts.uniqueId.toLowerCase().replace(/^@+/, '').trim() : '';

  const db = ensureLogsDb();
  if (db) {
    try {
      const clauses: string[] = [];
      const params: unknown[] = [];
      if (cleanHandle) {
        clauses.push('handle = ?');
        params.push(cleanHandle);
      }
      if (cleanUser) {
        clauses.push('LOWER(unique_id) = ?');
        params.push(cleanUser);
      }
      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      params.push(safeLimit);
      const rows = db
        .prepare(`SELECT * FROM moderation_user_notes ${whereSql} ORDER BY created_at DESC LIMIT ?`)
        .all(...params);
      return rows.map((r) => ({
        id: String(r.id),
        handle: String(r.handle),
        uniqueId: String(r.unique_id),
        note: String(r.note),
        author: String(r.author || 'Moderatör'),
        createdAt: String(r.created_at),
      }));
    } catch {
      // fall through
    }
  }

  return memoryNotes
    .filter((n) => {
      if (cleanHandle && n.handle !== cleanHandle) return false;
      if (cleanUser && n.uniqueId.toLowerCase() !== cleanUser) return false;
      return true;
    })
    .slice(0, safeLimit);
}

export function deleteUserModerationNote(id: string): boolean {
  const cleanId = id.trim();
  if (!cleanId) return false;
  let removed = false;
  for (let i = memoryNotes.length - 1; i >= 0; i--) {
    if (memoryNotes[i].id === cleanId) {
      memoryNotes.splice(i, 1);
      removed = true;
    }
  }
  const db = ensureLogsDb();
  if (db) {
    try {
      const info = db.prepare('DELETE FROM moderation_user_notes WHERE id = ?').run(cleanId);
      if (Number(info.changes ?? 0) > 0) removed = true;
    } catch {
      // ignore
    }
  }
  return removed;
}
