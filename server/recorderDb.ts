import crypto from 'crypto';
import fs from 'fs';
import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';
import type {
  FavoriteCreator,
  LiveRecordingRecord,
  RecordingLifecycleState,
  RecordingNotificationItem,
  RecordingSettings,
  RecordingStage,
} from '../src/types.ts';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_DATA_ROOT = path.resolve(__dirname, '..', 'data', 'recordings');
const envDataDir = (process.env.RECORDINGS_DATA_DIR || process.env.DATA_DIR || '').trim();
export const DATA_ROOT = envDataDir ? path.resolve(envDataDir) : DEFAULT_DATA_ROOT;
export const DB_PATH = path.join(DATA_ROOT, 'recorder.db');

export const ARCHIVE_RETENTION_MS = 24 * 60 * 60 * 1000; // 24 hours
export const TRASH_RETENTION_MS = 15 * 24 * 60 * 60 * 1000; // 15 days
export const ARCHIVE_WARN_BEFORE_MS = 2 * 60 * 60 * 1000; // 2 hours
export const TRASH_WARN_BEFORE_MS = 24 * 60 * 60 * 1000; // 24 hours

interface SqliteStatement {
  run: (...params: unknown[]) => { changes?: number | bigint; lastInsertRowid?: number | bigint };
  get: (...params: unknown[]) => Record<string, unknown> | undefined;
  all: (...params: unknown[]) => Array<Record<string, unknown>>;
}

interface SqliteDatabase {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatement;
  close: () => void;
}

export const DEFAULT_RECORDING_SETTINGS: RecordingSettings = {
  autoRecordEnabled: true, // Master switch ON; each creator's own toggle defaults to OFF (independent!)
  maxDurationMinutes: 0, // 0 = Unlimited (stops when broadcast ends or storage limit is reached)
  segmentChunkMinutes: 30, // Safe rolling MPEG-TS chunks every 30 minutes
  maxStorageMb: 8192,
  defaultQuality: 'auto', // Always highest available verified source quality
  exemptManualFromAutoDelete: false,
  recordChatLog: true,
  wifiOnlyNotice: false,
  notifyOnComplete: true,
  notifyOnFailure: true,
  notifyOnExpiring: true,
  storageWarningThresholdPct: 85,
};

let db: SqliteDatabase | null = null;

function ensureDb(): SqliteDatabase {
  if (db) return db;
  if (!fs.existsSync(DATA_ROOT)) {
    fs.mkdirSync(DATA_ROOT, { recursive: true });
  }
  const sqlite = require('node:sqlite') as { DatabaseSync: new (p: string) => SqliteDatabase };
  const instance = new sqlite.DatabaseSync(DB_PATH);
  instance.exec('PRAGMA journal_mode = WAL;');
  instance.exec('PRAGMA synchronous = NORMAL;');
  instance.exec(`
    CREATE TABLE IF NOT EXISTS favorite_creators (
      handle TEXT PRIMARY KEY,
      nickname TEXT NOT NULL,
      avatar_proxy_url TEXT,
      profile_url TEXT NOT NULL,
      verified INTEGER NOT NULL DEFAULT 0,
      follower_count INTEGER,
      auto_record INTEGER NOT NULL DEFAULT 0,
      added_at TEXT NOT NULL,
      last_checked_at TEXT,
      last_is_live INTEGER NOT NULL DEFAULT 0,
      last_recorded_at TEXT
    );

    CREATE TABLE IF NOT EXISTS recordings (
      id TEXT PRIMARY KEY,
      handle TEXT NOT NULL,
      nickname TEXT NOT NULL,
      avatar_proxy_url TEXT,
      title TEXT NOT NULL,
      custom_title TEXT,
      room_id TEXT,
      live_url TEXT NOT NULL,
      mode TEXT NOT NULL,
      status TEXT NOT NULL,
      lifecycle_state TEXT NOT NULL DEFAULT 'archive',
      started_at TEXT NOT NULL,
      ended_at TEXT,
      archived_at TEXT,
      expires_to_trash_at TEXT,
      trashed_at TEXT,
      purge_at TEXT,
      exempt_from_auto_delete INTEGER NOT NULL DEFAULT 0,
      sha256 TEXT,
      integrity_verified INTEGER NOT NULL DEFAULT 0,
      network_interrupted INTEGER NOT NULL DEFAULT 0,
      duration_sec INTEGER NOT NULL DEFAULT 0,
      file_size_bytes INTEGER NOT NULL DEFAULT 0,
      resolution TEXT,
      width INTEGER,
      height INTEGER,
      fps REAL,
      vcodec TEXT,
      acodec TEXT,
      audio_sample_rate INTEGER,
      format TEXT NOT NULL DEFAULT 'mp4',
      source_format TEXT NOT NULL DEFAULT 'hls',
      quality_requested TEXT NOT NULL DEFAULT '1080p',
      quality_actual TEXT,
      target_quality_note TEXT,
      has_chat_archive INTEGER NOT NULL DEFAULT 0,
      chat_note TEXT,
      error_message TEXT,
      warning_message TEXT,
      has_thumb INTEGER NOT NULL DEFAULT 0,
      archive_warned_2h INTEGER NOT NULL DEFAULT 0,
      trash_warned_24h INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_recordings_handle ON recordings(LOWER(handle));
    CREATE INDEX IF NOT EXISTS idx_recordings_lifecycle ON recordings(lifecycle_state);

    CREATE TABLE IF NOT EXISTS recording_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS recorded_room_keys (
      room_key TEXT PRIMARY KEY,
      handle TEXT NOT NULL,
      room_id TEXT,
      recording_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      recording_id TEXT NOT NULL,
      handle TEXT NOT NULL,
      type TEXT NOT NULL,
      mode TEXT NOT NULL,
      message TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      read INTEGER NOT NULL DEFAULT 0
    );
  `);

  // Safe idempotent column migrations for existing databases
  const existingCols = new Set(
    instance
      .prepare('PRAGMA table_info(recordings)')
      .all()
      .map((c) => String(c.name))
  );
  const migrations: Array<[string, string]> = [
    ['recording_state', "ALTER TABLE recordings ADD COLUMN recording_state TEXT NOT NULL DEFAULT 'processing'"],
    ['playable', 'ALTER TABLE recordings ADD COLUMN playable INTEGER NOT NULL DEFAULT 0'],
    ['moov_fast_start', 'ALTER TABLE recordings ADD COLUMN moov_fast_start INTEGER NOT NULL DEFAULT 0'],
    ['audio_compatible', 'ALTER TABLE recordings ADD COLUMN audio_compatible INTEGER NOT NULL DEFAULT 0'],
    ['last_verified_at', 'ALTER TABLE recordings ADD COLUMN last_verified_at TEXT'],
    ['video_bitrate', 'ALTER TABLE recordings ADD COLUMN video_bitrate INTEGER'],
    ['audio_bitrate', 'ALTER TABLE recordings ADD COLUMN audio_bitrate INTEGER'],
    ['audio_channels', 'ALTER TABLE recordings ADD COLUMN audio_channels INTEGER'],
    ['session_group_id', 'ALTER TABLE recordings ADD COLUMN session_group_id TEXT'],
    ['part_number', 'ALTER TABLE recordings ADD COLUMN part_number INTEGER NOT NULL DEFAULT 1'],
    ['parent_recording_id', 'ALTER TABLE recordings ADD COLUMN parent_recording_id TEXT'],
    ['merged_from_ids', "ALTER TABLE recordings ADD COLUMN merged_from_ids TEXT NOT NULL DEFAULT '[]'"],
    ['is_merged', 'ALTER TABLE recordings ADD COLUMN is_merged INTEGER NOT NULL DEFAULT 0'],
    ['chunk_count', 'ALTER TABLE recordings ADD COLUMN chunk_count INTEGER NOT NULL DEFAULT 1'],
  ];
  for (const [col, sql] of migrations) {
    if (!existingCols.has(col)) {
      instance.exec(sql);
    }
  }
  instance.exec(
    'CREATE INDEX IF NOT EXISTS idx_recordings_session_group ON recordings(session_group_id);'
  );

  db = instance;
  migrateLegacyJsonIfNeeded(instance);
  return instance;
}

function migrateLegacyJsonIfNeeded(instance: SqliteDatabase): void {
  const legacyIndex = path.join(DATA_ROOT, 'index.json');
  const legacyConfig = path.join(DATA_ROOT, 'config.json');

  const countRow = instance.prepare('SELECT COUNT(*) as c FROM recordings').get();
  const hasRows = Number(countRow?.c || 0) > 0;

  if (!hasRows && fs.existsSync(legacyIndex)) {
    try {
      const arr = JSON.parse(fs.readFileSync(legacyIndex, 'utf-8')) as Array<Record<string, unknown>>;
      if (Array.isArray(arr)) {
        const now = Date.now();
        for (const r of arr) {
          if (typeof r.id !== 'string' || typeof r.handle !== 'string') continue;
          const archivedAt =
            typeof r.endedAt === 'string'
              ? r.endedAt
              : typeof r.startedAt === 'string'
              ? r.startedAt
              : new Date(now).toISOString();
          const exp = new Date(new Date(archivedAt).getTime() + ARCHIVE_RETENTION_MS).toISOString();
          upsertRecordingRow({
            id: r.id,
            handle: r.handle,
            nickname: typeof r.nickname === 'string' ? r.nickname : r.handle,
            avatarProxyUrl: typeof r.avatarProxyUrl === 'string' ? r.avatarProxyUrl : null,
            title: typeof r.title === 'string' ? r.title : `@${r.handle} Canlı Yayını`,
            customTitle: typeof r.customTitle === 'string' ? r.customTitle : null,
            roomId: typeof r.roomId === 'string' ? r.roomId : null,
            liveUrl: typeof r.liveUrl === 'string' ? r.liveUrl : `https://www.tiktok.com/@${r.handle}/live`,
            mode: r.mode === 'auto' ? 'auto' : 'manual',
            status: (r.status as LiveRecordingRecord['status']) || 'completed',
            recordingState: 'verifying',
            lifecycleState: 'archive',
            startedAt: typeof r.startedAt === 'string' ? r.startedAt : archivedAt,
            endedAt: typeof r.endedAt === 'string' ? r.endedAt : null,
            archivedAt,
            expiresToTrashAt: exp,
            trashedAt: null,
            purgeAt: null,
            exemptFromAutoDelete: false,
            sha256: null,
            integrityVerified: false,
            playable: false,
            moovFastStart: false,
            audioCompatible: false,
            lastVerifiedAt: null,
            networkInterrupted: false,
            durationSec: Number(r.durationSec) || 0,
            fileSizeBytes: Number(r.fileSizeBytes) || 0,
            resolution: typeof r.resolution === 'string' ? r.resolution : null,
            width: typeof r.width === 'number' ? r.width : null,
            height: typeof r.height === 'number' ? r.height : null,
            fps: typeof r.fps === 'number' ? r.fps : null,
            vcodec: typeof r.vcodec === 'string' ? r.vcodec : null,
            acodec: typeof r.acodec === 'string' ? r.acodec : null,
            audioSampleRate: typeof r.audioSampleRate === 'number' ? r.audioSampleRate : null,
            videoBitrate: null,
            audioBitrate: null,
            audioChannels: null,
            format: 'mp4',
            sourceFormat: r.sourceFormat === 'flv' ? 'flv' : 'hls',
            qualityRequested: (r.qualityRequested as LiveRecordingRecord['qualityRequested']) || '1080p',
            qualityActual: typeof r.qualityActual === 'string' ? r.qualityActual : null,
            targetQualityNote: null,
            sessionGroupId: r.id,
            partNumber: 1,
            parentRecordingId: null,
            mergedFromIds: [],
            isMerged: false,
            chunkCount: 1,
            hasChatArchive: Boolean(r.hasChatArchive),
            chatNote: typeof r.chatNote === 'string' ? r.chatNote : null,
            errorMessage: typeof r.errorMessage === 'string' ? r.errorMessage : null,
            warningMessage: typeof r.warningMessage === 'string' ? r.warningMessage : null,
            fileUrl: `/api/recordings/${r.id}/file`,
            downloadUrl: `/api/recordings/${r.id}/download`,
            thumbUrl: r.thumbUrl ? `/api/recordings/${r.id}/thumb` : null,
            chatUrl: r.hasChatArchive ? `/api/recordings/${r.id}/chat` : null,
          });
        }
      }
    } catch {
      // ignore invalid legacy file
    }
  }

  const settingRow = instance.prepare('SELECT value FROM recording_settings WHERE key = ?').get('main');
  if (!settingRow && fs.existsSync(legacyConfig)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(legacyConfig, 'utf-8')) as {
        settings?: Partial<RecordingSettings>;
        autoCreators?: string[];
        autoRecordedRoomKeys?: string[];
      };
      if (cfg.settings) {
        saveDbSettings({
          ...DEFAULT_RECORDING_SETTINGS,
          ...cfg.settings,
          // Ensure master toggle respects explicit setting while defaulting new installs to ON
        });
      }
      if (Array.isArray(cfg.autoCreators)) {
        for (const h of cfg.autoCreators) {
          if (typeof h === 'string' && h.trim()) {
            const clean = h.trim().replace(/^@/, '').toLowerCase();
            instance
              .prepare(
                `INSERT OR IGNORE INTO favorite_creators (handle, nickname, profile_url, auto_record, added_at)
                 VALUES (?, ?, ?, 1, ?)`
              )
              .run(clean, clean, `https://www.tiktok.com/@${clean}`, new Date().toISOString());
          }
        }
      }
    } catch {
      // ignore
    }
  }
}

export function initRecorderDb(): void {
  ensureDb();
}

function inferRecordingStage(row: Record<string, unknown>): RecordingStage {
  const raw = String(row.recording_state || '').toLowerCase();
  if (
    raw === 'rec' ||
    raw === 'processing' ||
    raw === 'verifying' ||
    raw === 'ready' ||
    raw === 'error' ||
    raw === 'recovering'
  ) {
    return raw;
  }
  const st = String(row.status || '');
  if (st === 'recording' || st === 'paused') return 'rec';
  if (st === 'finalizing') return 'processing';
  if (st === 'failed') return 'error';
  return Boolean(row.playable) && Boolean(row.integrity_verified) ? 'ready' : 'verifying';
}

function rowToRecord(row: Record<string, unknown>): LiveRecordingRecord {
  const id = String(row.id);
  const hasThumb = Boolean(row.has_thumb);
  const hasChat = Boolean(row.has_chat_archive);
  return {
    id,
    handle: String(row.handle),
    nickname: String(row.nickname || row.handle),
    avatarProxyUrl: row.avatar_proxy_url ? String(row.avatar_proxy_url) : null,
    title: String(row.title || ''),
    customTitle: row.custom_title ? String(row.custom_title) : null,
    roomId: row.room_id ? String(row.room_id) : null,
    liveUrl: String(row.live_url || `https://www.tiktok.com/@${row.handle}/live`),
    mode: row.mode === 'auto' ? 'auto' : 'manual',
    status: String(row.status) as LiveRecordingRecord['status'],
    recordingState: inferRecordingStage(row),
    lifecycleState: (String(row.lifecycle_state || 'archive') as RecordingLifecycleState),
    startedAt: String(row.started_at),
    endedAt: row.ended_at ? String(row.ended_at) : null,
    archivedAt: row.archived_at ? String(row.archived_at) : null,
    expiresToTrashAt: row.expires_to_trash_at ? String(row.expires_to_trash_at) : null,
    trashedAt: row.trashed_at ? String(row.trashed_at) : null,
    purgeAt: row.purge_at ? String(row.purge_at) : null,
    exemptFromAutoDelete: Boolean(row.exempt_from_auto_delete),
    sha256: row.sha256 ? String(row.sha256) : null,
    integrityVerified: Boolean(row.integrity_verified),
    playable: Boolean(row.playable),
    moovFastStart: Boolean(row.moov_fast_start),
    audioCompatible: Boolean(row.audio_compatible),
    lastVerifiedAt: row.last_verified_at ? String(row.last_verified_at) : null,
    networkInterrupted: Boolean(row.network_interrupted),
    durationSec: Number(row.duration_sec) || 0,
    fileSizeBytes: Number(row.file_size_bytes) || 0,
    resolution: row.resolution ? String(row.resolution) : null,
    width: typeof row.width === 'number' ? row.width : null,
    height: typeof row.height === 'number' ? row.height : null,
    fps: typeof row.fps === 'number' ? row.fps : null,
    vcodec: row.vcodec ? String(row.vcodec) : null,
    acodec: row.acodec ? String(row.acodec) : null,
    audioSampleRate: typeof row.audio_sample_rate === 'number' ? row.audio_sample_rate : null,
    videoBitrate: typeof row.video_bitrate === 'number' ? row.video_bitrate : null,
    audioBitrate: typeof row.audio_bitrate === 'number' ? row.audio_bitrate : null,
    audioChannels: typeof row.audio_channels === 'number' ? row.audio_channels : null,
    format: 'mp4',
    sourceFormat: row.source_format === 'flv' ? 'flv' : 'hls',
    qualityRequested: String(row.quality_requested || '1080p') as LiveRecordingRecord['qualityRequested'],
    qualityActual: row.quality_actual ? String(row.quality_actual) : null,
    targetQualityNote: row.target_quality_note ? String(row.target_quality_note) : null,
    sessionGroupId: row.session_group_id ? String(row.session_group_id) : id,
    partNumber: Number.isFinite(Number(row.part_number)) && Number(row.part_number) > 0 ? Number(row.part_number) : 1,
    parentRecordingId: row.parent_recording_id ? String(row.parent_recording_id) : null,
    mergedFromIds: (() => {
      try {
        const parsed = JSON.parse(String(row.merged_from_ids || '[]'));
        return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
      } catch {
        return [];
      }
    })(),
    isMerged: Boolean(row.is_merged),
    chunkCount: Number.isFinite(Number(row.chunk_count)) && Number(row.chunk_count) > 0 ? Number(row.chunk_count) : 1,
    hasChatArchive: hasChat,
    chatNote: row.chat_note ? String(row.chat_note) : null,
    errorMessage: row.error_message ? String(row.error_message) : null,
    warningMessage: row.warning_message ? String(row.warning_message) : null,
    fileUrl: `/api/recordings/${id}/file`,
    downloadUrl: `/api/recordings/${id}/download`,
    thumbUrl: hasThumb ? `/api/recordings/${id}/thumb` : null,
    chatUrl: hasChat ? `/api/recordings/${id}/chat` : null,
  };
}

export function upsertRecordingRow(
  r: LiveRecordingRecord,
  flags?: { archiveWarned2h?: boolean; trashWarned24h?: boolean }
): void {
  const database = ensureDb();
  const hasThumb = Boolean(r.thumbUrl);
  const groupId = r.sessionGroupId || r.id;
  const mergedJson = JSON.stringify(Array.isArray(r.mergedFromIds) ? r.mergedFromIds : []);
  database
    .prepare(
      `INSERT INTO recordings (
        id, handle, nickname, avatar_proxy_url, title, custom_title, room_id, live_url,
        mode, status, recording_state, lifecycle_state, started_at, ended_at, archived_at, expires_to_trash_at,
        trashed_at, purge_at, exempt_from_auto_delete, sha256, integrity_verified,
        playable, moov_fast_start, audio_compatible, last_verified_at,
        network_interrupted, duration_sec, file_size_bytes, resolution, width, height, fps,
        vcodec, acodec, audio_sample_rate, video_bitrate, audio_bitrate, audio_channels,
        format, source_format, quality_requested,
        quality_actual, target_quality_note,
        session_group_id, part_number, parent_recording_id, merged_from_ids, is_merged, chunk_count,
        has_chat_archive, chat_note, error_message,
        warning_message, has_thumb, archive_warned_2h, trash_warned_24h
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, COALESCE(?, 0), COALESCE(?, 0)
      )
      ON CONFLICT(id) DO UPDATE SET
        handle = excluded.handle,
        nickname = excluded.nickname,
        avatar_proxy_url = excluded.avatar_proxy_url,
        title = excluded.title,
        custom_title = excluded.custom_title,
        room_id = excluded.room_id,
        live_url = excluded.live_url,
        mode = excluded.mode,
        status = excluded.status,
        recording_state = excluded.recording_state,
        lifecycle_state = excluded.lifecycle_state,
        started_at = excluded.started_at,
        ended_at = excluded.ended_at,
        archived_at = excluded.archived_at,
        expires_to_trash_at = excluded.expires_to_trash_at,
        trashed_at = excluded.trashed_at,
        purge_at = excluded.purge_at,
        exempt_from_auto_delete = excluded.exempt_from_auto_delete,
        sha256 = excluded.sha256,
        integrity_verified = excluded.integrity_verified,
        playable = excluded.playable,
        moov_fast_start = excluded.moov_fast_start,
        audio_compatible = excluded.audio_compatible,
        last_verified_at = excluded.last_verified_at,
        network_interrupted = excluded.network_interrupted,
        duration_sec = excluded.duration_sec,
        file_size_bytes = excluded.file_size_bytes,
        resolution = excluded.resolution,
        width = excluded.width,
        height = excluded.height,
        fps = excluded.fps,
        vcodec = excluded.vcodec,
        acodec = excluded.acodec,
        audio_sample_rate = excluded.audio_sample_rate,
        video_bitrate = excluded.video_bitrate,
        audio_bitrate = excluded.audio_bitrate,
        audio_channels = excluded.audio_channels,
        format = excluded.format,
        source_format = excluded.source_format,
        quality_requested = excluded.quality_requested,
        quality_actual = excluded.quality_actual,
        target_quality_note = excluded.target_quality_note,
        session_group_id = excluded.session_group_id,
        part_number = excluded.part_number,
        parent_recording_id = excluded.parent_recording_id,
        merged_from_ids = excluded.merged_from_ids,
        is_merged = excluded.is_merged,
        chunk_count = excluded.chunk_count,
        has_chat_archive = excluded.has_chat_archive,
        chat_note = excluded.chat_note,
        error_message = excluded.error_message,
        warning_message = excluded.warning_message,
        has_thumb = excluded.has_thumb,
        archive_warned_2h = COALESCE(?, recordings.archive_warned_2h),
        trash_warned_24h = COALESCE(?, recordings.trash_warned_24h)`
    )
    .run(
      r.id,
      r.handle,
      r.nickname,
      r.avatarProxyUrl,
      r.title,
      r.customTitle,
      r.roomId,
      r.liveUrl,
      r.mode,
      r.status,
      r.recordingState,
      r.lifecycleState,
      r.startedAt,
      r.endedAt,
      r.archivedAt,
      r.expiresToTrashAt,
      r.trashedAt,
      r.purgeAt,
      r.exemptFromAutoDelete ? 1 : 0,
      r.sha256,
      r.integrityVerified ? 1 : 0,
      r.playable ? 1 : 0,
      r.moovFastStart ? 1 : 0,
      r.audioCompatible ? 1 : 0,
      r.lastVerifiedAt,
      r.networkInterrupted ? 1 : 0,
      r.durationSec,
      r.fileSizeBytes,
      r.resolution,
      r.width,
      r.height,
      r.fps,
      r.vcodec,
      r.acodec,
      r.audioSampleRate,
      r.videoBitrate,
      r.audioBitrate,
      r.audioChannels,
      r.format,
      r.sourceFormat,
      r.qualityRequested,
      r.qualityActual,
      r.targetQualityNote,
      groupId,
      r.partNumber || 1,
      r.parentRecordingId || null,
      mergedJson,
      r.isMerged ? 1 : 0,
      r.chunkCount || 1,
      r.hasChatArchive ? 1 : 0,
      r.chatNote,
      r.errorMessage,
      r.warningMessage,
      hasThumb ? 1 : 0,
      flags?.archiveWarned2h !== undefined ? (flags.archiveWarned2h ? 1 : 0) : null,
      flags?.trashWarned24h !== undefined ? (flags.trashWarned24h ? 1 : 0) : null,
      flags?.archiveWarned2h !== undefined ? (flags.archiveWarned2h ? 1 : 0) : null,
      flags?.trashWarned24h !== undefined ? (flags.trashWarned24h ? 1 : 0) : null
    );
}

export function getRecordingsBySessionGroup(groupId: string): LiveRecordingRecord[] {
  const rows = ensureDb()
    .prepare(
      `SELECT * FROM recordings
       WHERE session_group_id = ? OR id = ?
       ORDER BY part_number ASC, started_at ASC`
    )
    .all(groupId, groupId);
  return rows.map(rowToRecord);
}

export function setRecordingSessionGroup(id: string, groupId: string, partNumber: number): void {
  ensureDb()
    .prepare('UPDATE recordings SET session_group_id = ?, part_number = ? WHERE id = ?')
    .run(groupId, partNumber, id);
}

export function getAllRecordingRows(): Array<{
  record: LiveRecordingRecord;
  archiveWarned2h: boolean;
  trashWarned24h: boolean;
}> {
  const rows = ensureDb()
    .prepare('SELECT * FROM recordings ORDER BY started_at DESC')
    .all();
  return rows.map((row) => ({
    record: rowToRecord(row),
    archiveWarned2h: Boolean(row.archive_warned_2h),
    trashWarned24h: Boolean(row.trash_warned_24h),
  }));
}

export function getRecordingRowById(id: string): LiveRecordingRecord | null {
  const row = ensureDb().prepare('SELECT * FROM recordings WHERE id = ?').get(id);
  return row ? rowToRecord(row) : null;
}

export function deleteRecordingRow(id: string): boolean {
  const res = ensureDb().prepare('DELETE FROM recordings WHERE id = ?').run(id);
  return Number(res.changes || 0) > 0;
}

export function loadDbSettings(): RecordingSettings {
  const row = ensureDb()
    .prepare('SELECT value FROM recording_settings WHERE key = ?')
    .get('main');
  if (!row?.value) return { ...DEFAULT_RECORDING_SETTINGS };
  try {
    const parsed = JSON.parse(String(row.value)) as Partial<RecordingSettings>;
    return { ...DEFAULT_RECORDING_SETTINGS, ...parsed };
  } catch {
    return { ...DEFAULT_RECORDING_SETTINGS };
  }
}

export function saveDbSettings(settings: RecordingSettings): void {
  ensureDb()
    .prepare(
      `INSERT INTO recording_settings (key, value) VALUES ('main', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    )
    .run(JSON.stringify(settings));
}

export function hasRecordedRoomKey(roomKey: string): boolean {
  const row = ensureDb()
    .prepare('SELECT 1 FROM recorded_room_keys WHERE room_key = ?')
    .get(roomKey);
  return Boolean(row);
}

export function recordRoomKey(roomKey: string, handle: string, roomId: string | null, recordingId: string): void {
  ensureDb()
    .prepare(
      `INSERT OR REPLACE INTO recorded_room_keys (room_key, handle, room_id, recording_id, created_at)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(roomKey, handle.toLowerCase(), roomId, recordingId, new Date().toISOString());
}

export function pushDbNotification(
  recordingId: string,
  handle: string,
  type: RecordingNotificationItem['type'],
  mode: 'manual' | 'auto',
  message: string
): RecordingNotificationItem {
  const item: RecordingNotificationItem = {
    id: `notif_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    recordingId,
    handle,
    type,
    mode,
    message,
    timestamp: new Date().toISOString(),
    read: false,
  };
  const database = ensureDb();
  database
    .prepare(
      `INSERT INTO notifications (id, recording_id, handle, type, mode, message, timestamp, read)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0)`
    )
    .run(item.id, item.recordingId, item.handle, item.type, item.mode, item.message, item.timestamp);
  // Keep latest 120 notifications
  database.exec(
    `DELETE FROM notifications WHERE id NOT IN (
      SELECT id FROM notifications ORDER BY timestamp DESC LIMIT 120
    )`
  );
  return item;
}

export function getDbNotifications(limit = 50): RecordingNotificationItem[] {
  const rows = ensureDb()
    .prepare('SELECT * FROM notifications ORDER BY timestamp DESC LIMIT ?')
    .all(Math.max(1, Math.min(200, limit)));
  return rows.map((r) => ({
    id: String(r.id),
    recordingId: String(r.recording_id),
    handle: String(r.handle),
    type: String(r.type) as RecordingNotificationItem['type'],
    mode: r.mode === 'auto' ? 'auto' : 'manual',
    message: String(r.message),
    timestamp: String(r.timestamp),
    read: Boolean(r.read),
  }));
}

export function clearDbNotifications(): void {
  ensureDb().exec('DELETE FROM notifications');
}

// ==================== FAVORITE CREATORS (INDEPENDENT PER-CREATOR AUTO-RECORD) ====================

export function listDbFavoriteCreators(): Array<{
  handle: string;
  nickname: string;
  avatarProxyUrl: string | null;
  profileUrl: string;
  verified: boolean;
  followerCount: number | null;
  autoRecord: boolean;
  addedAt: string;
  lastCheckedAt: string | null;
  isLive: boolean;
  lastRecordedAt: string | null;
  recordingCount: number;
}> {
  const rows = ensureDb()
    .prepare(
      `SELECT fc.*,
        (SELECT COUNT(*) FROM recordings r WHERE LOWER(r.handle) = LOWER(fc.handle) AND r.lifecycle_state != 'trash') AS rec_count,
        (SELECT MAX(r.started_at) FROM recordings r WHERE LOWER(r.handle) = LOWER(fc.handle)) AS latest_rec_at
       FROM favorite_creators fc
       ORDER BY fc.last_is_live DESC, fc.added_at DESC`
    )
    .all();

  return rows.map((row) => ({
    handle: String(row.handle),
    nickname: String(row.nickname || row.handle),
    avatarProxyUrl: row.avatar_proxy_url ? String(row.avatar_proxy_url) : null,
    profileUrl: String(row.profile_url || `https://www.tiktok.com/@${row.handle}`),
    verified: Boolean(row.verified),
    followerCount: typeof row.follower_count === 'number' ? row.follower_count : null,
    autoRecord: Boolean(row.auto_record),
    addedAt: String(row.added_at),
    lastCheckedAt: row.last_checked_at ? String(row.last_checked_at) : null,
    isLive: Boolean(row.last_is_live),
    lastRecordedAt: row.latest_rec_at
      ? String(row.latest_rec_at)
      : row.last_recorded_at
      ? String(row.last_recorded_at)
      : null,
    recordingCount: Number(row.rec_count) || 0,
  }));
}

export function upsertDbFavoriteCreator(
  creator: Partial<FavoriteCreator> & { handle: string }
): void {
  const clean = creator.handle.trim().replace(/^@/, '').toLowerCase();
  if (!clean) return;
  const now = new Date().toISOString();
  const existing = ensureDb()
    .prepare('SELECT auto_record, added_at FROM favorite_creators WHERE handle = ?')
    .get(clean);

  const autoVal =
    creator.autoRecord !== undefined
      ? creator.autoRecord
        ? 1
        : 0
      : existing
      ? Number(existing.auto_record) || 0
      : 0; // Independent per-creator default OFF!

  ensureDb()
    .prepare(
      `INSERT INTO favorite_creators (
        handle, nickname, avatar_proxy_url, profile_url, verified, follower_count,
        auto_record, added_at, last_checked_at, last_is_live, last_recorded_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(handle) DO UPDATE SET
        nickname = COALESCE(excluded.nickname, favorite_creators.nickname),
        avatar_proxy_url = COALESCE(excluded.avatar_proxy_url, favorite_creators.avatar_proxy_url),
        profile_url = COALESCE(excluded.profile_url, favorite_creators.profile_url),
        verified = excluded.verified,
        follower_count = COALESCE(excluded.follower_count, favorite_creators.follower_count),
        auto_record = ?,
        last_is_live = excluded.last_is_live,
        last_checked_at = COALESCE(excluded.last_checked_at, favorite_creators.last_checked_at),
        last_recorded_at = COALESCE(excluded.last_recorded_at, favorite_creators.last_recorded_at)`
    )
    .run(
      clean,
      creator.nickname || clean,
      creator.avatarProxyUrl || null,
      creator.profileUrl || `https://www.tiktok.com/@${clean}`,
      creator.verified ? 1 : 0,
      typeof creator.followerCount === 'number' ? creator.followerCount : null,
      autoVal,
      creator.addedAt || (existing?.added_at ? String(existing.added_at) : now),
      creator.liveStatus?.checkedAt || null,
      creator.isLive ? 1 : 0,
      creator.lastRecordedAt || null,
      autoVal
    );
}

export function setDbCreatorAutoRecord(handle: string, enabled: boolean): boolean {
  const clean = handle.trim().replace(/^@/, '').toLowerCase();
  if (!clean) return false;
  const existing = ensureDb()
    .prepare('SELECT handle FROM favorite_creators WHERE handle = ?')
    .get(clean);
  if (!existing) {
    ensureDb()
      .prepare(
        `INSERT INTO favorite_creators (handle, nickname, profile_url, auto_record, added_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(clean, clean, `https://www.tiktok.com/@${clean}`, enabled ? 1 : 0, new Date().toISOString());
    return true;
  }
  const res = ensureDb()
    .prepare('UPDATE favorite_creators SET auto_record = ? WHERE handle = ?')
    .run(enabled ? 1 : 0, clean);
  return Number(res.changes || 0) > 0;
}

export function updateDbCreatorLiveMeta(
  handle: string,
  meta: { isLive: boolean; nickname?: string; avatarProxyUrl?: string | null; checkedAt?: string }
): void {
  const clean = handle.trim().replace(/^@/, '').toLowerCase();
  ensureDb()
    .prepare(
      `UPDATE favorite_creators
       SET last_is_live = ?,
           last_checked_at = ?,
           nickname = COALESCE(?, nickname),
           avatar_proxy_url = COALESCE(?, avatar_proxy_url)
       WHERE handle = ?`
    )
    .run(
      meta.isLive ? 1 : 0,
      meta.checkedAt || new Date().toISOString(),
      meta.nickname || null,
      meta.avatarProxyUrl || null,
      clean
    );
}

export function markDbCreatorRecordedNow(handle: string): void {
  const clean = handle.trim().replace(/^@/, '').toLowerCase();
  ensureDb()
    .prepare('UPDATE favorite_creators SET last_recorded_at = ? WHERE handle = ?')
    .run(new Date().toISOString(), clean);
}

export function removeDbFavoriteCreator(handle: string): boolean {
  const clean = handle.trim().replace(/^@/, '').toLowerCase();
  const res = ensureDb().prepare('DELETE FROM favorite_creators WHERE handle = ?').run(clean);
  return Number(res.changes || 0) > 0;
}

export function getAutoRecordEnabledCreators(): string[] {
  const rows = ensureDb()
    .prepare('SELECT handle FROM favorite_creators WHERE auto_record = 1')
    .all();
  return rows.map((r) => String(r.handle).toLowerCase());
}

export function syncLegacyAutoCreatorsList(handles: string[]): string[] {
  const cleanSet = new Set(
    handles.map((h) => h.trim().replace(/^@/, '').toLowerCase()).filter(Boolean)
  );
  const database = ensureDb();
  const existing = database.prepare('SELECT handle FROM favorite_creators').all();
  for (const row of existing) {
    const h = String(row.handle).toLowerCase();
    database
      .prepare('UPDATE favorite_creators SET auto_record = ? WHERE handle = ?')
      .run(cleanSet.has(h) ? 1 : 0, h);
  }
  for (const h of cleanSet) {
    const found = database.prepare('SELECT 1 FROM favorite_creators WHERE handle = ?').get(h);
    if (!found) {
      database
        .prepare(
          `INSERT INTO favorite_creators (handle, nickname, profile_url, auto_record, added_at)
           VALUES (?, ?, ?, 1, ?)`
        )
        .run(h, h, `https://www.tiktok.com/@${h}`, new Date().toISOString());
    }
  }
  return getAutoRecordEnabledCreators();
}

export function computeFileSha256(filePath: string): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const hash = crypto.createHash('sha256');
      const stream = fs.createReadStream(filePath);
      stream.on('data', (chunk) => hash.update(chunk));
      stream.on('end', () => resolve(hash.digest('hex')));
      stream.on('error', () => resolve(null));
    } catch {
      resolve(null);
    }
  });
}
