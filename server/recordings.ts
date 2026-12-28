import { execFile, spawn, type ChildProcess } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { promisify } from 'util';
import type {
  FavoriteCreator,
  LiveRecordingRecord,
  RecordingNotificationItem,
  RecordingQualityPref,
  RecordingSettings,
  StorageStatusInfo,
} from '../src/types.ts';
import {
  ARCHIVE_RETENTION_MS,
  ARCHIVE_WARN_BEFORE_MS,
  DATA_ROOT,
  TRASH_RETENTION_MS,
  TRASH_WARN_BEFORE_MS,
  clearDbNotifications,
  computeFileSha256,
  deleteRecordingRow,
  getAllRecordingRows,
  getAutoRecordEnabledCreators,
  getDbNotifications,
  getRecordingRowById,
  hasRecordedRoomKey,
  initRecorderDb,
  listDbFavoriteCreators,
  loadDbSettings,
  markDbCreatorRecordedNow,
  pushDbNotification,
  recordRoomKey,
  removeDbFavoriteCreator,
  saveDbSettings,
  setDbCreatorAutoRecord,
  syncLegacyAutoCreatorsList,
  updateDbCreatorLiveMeta,
  upsertDbFavoriteCreator,
  upsertRecordingRow,
} from './recorderDb.ts';
import {
  fetchTikTokLiveStatus,
  getCachedLiveStream,
  isAllowedLiveStreamUrl,
  sanitizeHandle,
} from './users.ts';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const FILES_DIR = path.join(DATA_ROOT, 'files');
const SEGMENTS_DIR = path.join(DATA_ROOT, 'segments');
const THUMBS_DIR = path.join(DATA_ROOT, 'thumbs');
const CHATS_DIR = path.join(DATA_ROOT, 'chats');

const FFMPEG_BIN = '/usr/bin/ffmpeg';
const FFPROBE_BIN = '/usr/bin/ffprobe';

const RECORDING_ID_RE = /^rec_\d+_[a-z0-9]{6}$/;

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

interface ActiveSession {
  id: string;
  handle: string;
  record: LiveRecordingRecord;
  process: ChildProcess | null;
  segments: string[];
  segmentCounter: number;
  paused: boolean;
  stopping: boolean;
  reconnectAttempts: number;
  accumulatedSec: number;
  currentRunStartedMs: number | null;
  statusTimer: NodeJS.Timeout | null;
  roomPollTimer: NodeJS.Timeout | null;
  chatAbort: AbortController | null;
  chatStream: fs.WriteStream | null;
  chatLineCount: number;
  lastStderr: string;
}

const activeSessions = new Map<string, ActiveSession>();
let schedulerTimer: NodeJS.Timeout | null = null;
let cleanupTimer: NodeJS.Timeout | null = null;
let lastSchedulerCheckAt: string | null = null;
let lastCleanupAt: string | null = null;
let lastCleanupMs = 0;
let lastStorageWarnMs = 0;
let schedulerBusy = false;
let initialized = false;

export type RecordingNotification = RecordingNotificationItem;

function ensureDirs(): void {
  for (const d of [DATA_ROOT, FILES_DIR, SEGMENTS_DIR, THUMBS_DIR, CHATS_DIR]) {
    if (!fs.existsSync(d)) {
      fs.mkdirSync(d, { recursive: true });
    }
  }
}

function safeResolve(dir: string, filename: string): string {
  const resolved = path.resolve(dir, filename);
  if (!resolved.startsWith(dir + path.sep)) {
    throw new Error('Unsafe file path');
  }
  return resolved;
}

export function isValidRecordingId(id: string): boolean {
  return RECORDING_ID_RE.test(id);
}

function buildRecordUrls(id: string, hasThumb: boolean, hasChat: boolean) {
  return {
    fileUrl: `/api/recordings/${id}/file`,
    downloadUrl: `/api/recordings/${id}/download`,
    thumbUrl: hasThumb ? `/api/recordings/${id}/thumb` : null,
    chatUrl: hasChat ? `/api/recordings/${id}/chat` : null,
  };
}

function getFileSizeSafe(p: string): number {
  try {
    return fs.statSync(p).size;
  } catch {
    return 0;
  }
}

function getSegmentsSize(segments: string[]): number {
  return segments.reduce((sum, s) => sum + getFileSizeSafe(s), 0);
}

function removeMediaFilesForId(id: string): void {
  for (const [dir, ext] of [
    [FILES_DIR, '.mp4'],
    [THUMBS_DIR, '.jpg'],
    [CHATS_DIR, '.txt'],
  ] as const) {
    try {
      const p = safeResolve(dir, `${id}${ext}`);
      if (fs.existsSync(p)) fs.unlinkSync(p);
    } catch {
      // ignore
    }
  }
}

function getFreeDiskBytes(): number | null {
  try {
    const stat = fs.statfsSync(DATA_ROOT);
    return stat.bavail * stat.bsize;
  } catch {
    return null;
  }
}

function getSettingsInternal(): RecordingSettings {
  initializeRecordingsEngine();
  return loadDbSettings();
}

export function getRecordingSettings(): RecordingSettings {
  return getSettingsInternal();
}

export function updateRecordingSettings(partial: Partial<RecordingSettings>): RecordingSettings {
  initializeRecordingsEngine();
  const current = loadDbSettings();
  const clampNum = (val: unknown, min: number, max: number, fallback: number) => {
    const n = Number(val);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
  };
  const validQualities: RecordingQualityPref[] = [
    'auto',
    'origin',
    '2160p',
    '1440p',
    '1080p',
    '720p',
  ];

  const next: RecordingSettings = {
    autoRecordEnabled:
      typeof partial.autoRecordEnabled === 'boolean'
        ? partial.autoRecordEnabled
        : current.autoRecordEnabled,
    maxDurationMinutes: clampNum(partial.maxDurationMinutes, 5, 720, current.maxDurationMinutes),
    maxStorageMb: clampNum(partial.maxStorageMb, 256, 51200, current.maxStorageMb),
    defaultQuality:
      typeof partial.defaultQuality === 'string' &&
      validQualities.includes(partial.defaultQuality as RecordingQualityPref)
        ? (partial.defaultQuality as RecordingQualityPref)
        : current.defaultQuality,
    exemptManualFromAutoDelete:
      typeof partial.exemptManualFromAutoDelete === 'boolean'
        ? partial.exemptManualFromAutoDelete
        : current.exemptManualFromAutoDelete,
    recordChatLog:
      typeof partial.recordChatLog === 'boolean' ? partial.recordChatLog : current.recordChatLog,
    wifiOnlyNotice:
      typeof partial.wifiOnlyNotice === 'boolean' ? partial.wifiOnlyNotice : current.wifiOnlyNotice,
    notifyOnComplete:
      typeof partial.notifyOnComplete === 'boolean'
        ? partial.notifyOnComplete
        : current.notifyOnComplete,
    notifyOnFailure:
      typeof partial.notifyOnFailure === 'boolean'
        ? partial.notifyOnFailure
        : current.notifyOnFailure,
    notifyOnExpiring:
      typeof partial.notifyOnExpiring === 'boolean'
        ? partial.notifyOnExpiring
        : current.notifyOnExpiring,
    storageWarningThresholdPct: clampNum(
      partial.storageWarningThresholdPct,
      50,
      98,
      current.storageWarningThresholdPct
    ),
  };

  saveDbSettings(next);
  return next;
}

export function getAutoCreators(): string[] {
  initializeRecordingsEngine();
  return getAutoRecordEnabledCreators();
}

export function setAutoCreators(handles: string[]): string[] {
  initializeRecordingsEngine();
  return syncLegacyAutoCreatorsList(handles);
}

export function listFavoriteCreatorsWithStats() {
  initializeRecordingsEngine();
  return listDbFavoriteCreators();
}

export function syncFavoriteCreators(creators: Array<Partial<FavoriteCreator> & { handle: string }>) {
  initializeRecordingsEngine();
  const seen = new Set<string>();
  for (const c of creators.slice(0, 50)) {
    const clean = sanitizeHandle(c.handle || '').toLowerCase();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    upsertDbFavoriteCreator({ ...c, handle: clean });
  }
  return listDbFavoriteCreators();
}

export function setCreatorAutoRecord(handle: string, enabled: boolean): boolean {
  initializeRecordingsEngine();
  const clean = sanitizeHandle(handle);
  if (!clean) return false;
  return setDbCreatorAutoRecord(clean, enabled);
}

export function removeFavoriteCreatorFromDb(handle: string): boolean {
  initializeRecordingsEngine();
  const clean = sanitizeHandle(handle);
  if (!clean) return false;
  return removeDbFavoriteCreator(clean);
}

export function getRecentRecordingNotifications(): RecordingNotificationItem[] {
  initializeRecordingsEngine();
  return getDbNotifications(60);
}

export function clearRecordingNotifications(): void {
  initializeRecordingsEngine();
  clearDbNotifications();
}

export function getStorageStatus(): StorageStatusInfo {
  initializeRecordingsEngine();
  const settings = loadDbSettings();
  const rows = getAllRecordingRows();

  let archiveBytes = 0;
  let trashBytes = 0;
  let archiveCount = 0;
  let trashCount = 0;

  for (const { record: r } of rows) {
    if (r.lifecycleState === 'trash') {
      trashCount += 1;
      trashBytes += r.fileSizeBytes;
    } else if (r.status === 'completed' || r.status === 'interrupted') {
      archiveCount += 1;
      archiveBytes += r.fileSizeBytes;
    }
  }

  let activeBytes = 0;
  for (const s of activeSessions.values()) {
    activeBytes += getSegmentsSize(s.segments);
  }

  const usedBytes = archiveBytes + trashBytes + activeBytes;
  const maxBytes = Math.max(256, settings.maxStorageMb) * 1024 * 1024;
  const freeDiskBytes = getFreeDiskBytes();
  const usagePct = Math.min(100, Math.round((usedBytes / maxBytes) * 100));

  let warning: string | null = null;
  if (freeDiskBytes !== null && freeDiskBytes < 200 * 1024 * 1024) {
    warning = 'Sunucu disk alanı kritik seviyede düşük (< 200 MB). Çöp kutusunu veya eski kayıtları temizleyin.';
  } else if (usagePct >= settings.storageWarningThresholdPct) {
    warning = `Kayıt depolama alanı %${usagePct} dolu. Limit aşıldığında otomatik kayıtlar durdurulur.`;
  }

  if (warning && Date.now() - lastStorageWarnMs > 30 * 60 * 1000) {
    lastStorageWarnMs = Date.now();
    pushDbNotification('storage', 'sistem', 'storage', 'auto', warning);
  }

  return {
    usedBytes,
    archiveBytes,
    trashBytes,
    maxBytes,
    freeDiskBytes,
    usagePct,
    warning,
    recordingCount: archiveCount + trashCount,
    archiveCount,
    trashCount,
    activeCount: activeSessions.size,
    schedulerRunning: Boolean(schedulerTimer),
    lastSchedulerCheckAt,
    lastCleanupAt,
    autoCreatorCount: getAutoRecordEnabledCreators().length,
    databaseEngine: 'sqlite',
  };
}

/**
 * Automatic 24-hour Archive -> 15-day Trash -> Permanent Delete Lifecycle Engine.
 * Synced strictly with SQLite DB and physical files on disk.
 * Never deletes user-downloaded independent copies stored on the user's device.
 */
export function runLifecycleCleanupTick(force = false): {
  movedToTrash: number;
  purged: number;
  warnings: number;
} {
  initializeRecordingsEngine();
  const nowMs = Date.now();
  if (!force && nowMs - lastCleanupMs < 10_000) {
    return { movedToTrash: 0, purged: 0, warnings: 0 };
  }
  lastCleanupMs = nowMs;
  lastCleanupAt = new Date(nowMs).toISOString();

  const settings = loadDbSettings();
  const rows = getAllRecordingRows();
  let movedToTrash = 0;
  let purged = 0;
  let warnings = 0;

  for (const { record: r, archiveWarned2h, trashWarned24h } of rows) {
    if (activeSessions.has(r.id)) continue;

    // 1) ARCHIVE (24h retention) -> TRASH (15d retention)
    if (
      r.lifecycleState === 'archive' &&
      !r.exemptFromAutoDelete &&
      (r.status === 'completed' || r.status === 'interrupted')
    ) {
      const expMs = r.expiresToTrashAt ? new Date(r.expiresToTrashAt).getTime() : NaN;
      if (Number.isFinite(expMs)) {
        const remaining = expMs - nowMs;
        if (remaining <= 0) {
          const trashedAt = new Date(nowMs).toISOString();
          const purgeAt = new Date(nowMs + TRASH_RETENTION_MS).toISOString();
          const updated: LiveRecordingRecord = {
            ...r,
            lifecycleState: 'trash',
            trashedAt,
            purgeAt,
          };
          upsertRecordingRow(updated, { archiveWarned2h: true, trashWarned24h: false });
          movedToTrash += 1;
          pushDbNotification(
            r.id,
            r.handle,
            'moved_to_trash',
            r.mode,
            `@${r.handle} kaydı 24 saatlik süreyi doldurduğu için Çöp Kutusu’na taşındı (15 gün sonra kalıcı silinir).`
          );
          continue;
        }

        if (
          settings.notifyOnExpiring &&
          !archiveWarned2h &&
          remaining <= ARCHIVE_WARN_BEFORE_MS
        ) {
          upsertRecordingRow(r, { archiveWarned2h: true });
          warnings += 1;
          const mins = Math.max(1, Math.ceil(remaining / 60000));
          pushDbNotification(
            r.id,
            r.handle,
            'archive_expiring',
            r.mode,
            `@${r.handle} kaydının Çöp Kutusu’na taşınmasına ~${mins >= 60 ? `${Math.round(mins / 60)} saat` : `${mins} dk`} kaldı. İsterseniz indirin.`
          );
        }
      }
    }

    // 2) TRASH (15d retention) -> PERMANENT DELETE
    if (r.lifecycleState === 'trash') {
      const purgeMs = r.purgeAt ? new Date(r.purgeAt).getTime() : NaN;
      if (Number.isFinite(purgeMs)) {
        const remaining = purgeMs - nowMs;
        if (remaining <= 0) {
          deleteRecordingRow(r.id);
          removeMediaFilesForId(r.id);
          purged += 1;
          pushDbNotification(
            r.id,
            r.handle,
            'purged',
            r.mode,
            `@${r.handle} kaydı Çöp Kutusu’nda 15 günü doldurduğu için kalıcı olarak silindi.`
          );
          continue;
        }

        if (
          settings.notifyOnExpiring &&
          !trashWarned24h &&
          remaining <= TRASH_WARN_BEFORE_MS
        ) {
          upsertRecordingRow(r, { trashWarned24h: true });
          warnings += 1;
          const hrs = Math.max(1, Math.ceil(remaining / 3600000));
          pushDbNotification(
            r.id,
            r.handle,
            'trash_expiring',
            r.mode,
            `@${r.handle} kaydı Çöp Kutusu’ndan ~${hrs} saat sonra kalıcı olarak silinecek.`
          );
        }
      }
    }
  }

  return { movedToTrash, purged, warnings };
}

/**
 * Parses real ffprobe metadata from the finished MP4 file — zero fabricated resolution/FPS!
 */
async function probeMediaFile(filePath: string): Promise<{
  width: number | null;
  height: number | null;
  resolution: string | null;
  fps: number | null;
  durationSec: number;
  vcodec: string | null;
  acodec: string | null;
  audioSampleRate: number | null;
}> {
  try {
    const { stdout } = await execFileAsync(
      FFPROBE_BIN,
      [
        '-v',
        'quiet',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        filePath,
      ],
      { timeout: 15000 }
    );

    const parsed = JSON.parse(stdout) as {
      format?: { duration?: string };
      streams?: Array<{
        codec_type?: string;
        codec_name?: string;
        width?: number;
        height?: number;
        r_frame_rate?: string;
        avg_frame_rate?: string;
        sample_rate?: string;
      }>;
    };

    const vStream = parsed.streams?.find((s) => s.codec_type === 'video');
    const aStream = parsed.streams?.find((s) => s.codec_type === 'audio');

    const width = typeof vStream?.width === 'number' && vStream.width > 0 ? vStream.width : null;
    const height = typeof vStream?.height === 'number' && vStream.height > 0 ? vStream.height : null;
    const resolution = width && height ? `${width}x${height}` : null;

    let fps: number | null = null;
    const rateRaw = vStream?.avg_frame_rate || vStream?.r_frame_rate;
    if (typeof rateRaw === 'string' && rateRaw.includes('/')) {
      const [numStr, denStr] = rateRaw.split('/');
      const num = Number(numStr);
      const den = Number(denStr);
      if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
        const calc = num / den;
        if (calc > 0 && calc <= 240) {
          fps = Math.round(calc * 10) / 10;
        }
      }
    }

    const durRaw = Number(parsed.format?.duration);
    const durationSec = Number.isFinite(durRaw) && durRaw > 0 ? Math.round(durRaw) : 0;
    const sampleRate = aStream?.sample_rate ? Number(aStream.sample_rate) : null;

    return {
      width,
      height,
      resolution,
      fps,
      durationSec,
      vcodec: vStream?.codec_name || null,
      acodec: aStream?.codec_name || null,
      audioSampleRate: Number.isFinite(sampleRate) ? sampleRate : null,
    };
  } catch {
    return {
      width: null,
      height: null,
      resolution: null,
      fps: null,
      durationSec: 0,
      vcodec: null,
      acodec: null,
      audioSampleRate: null,
    };
  }
}

function formatQualityLabel(
  width: number | null,
  height: number | null,
  fallback: string | null
): string {
  if (width && height) {
    const shortEdge = Math.min(width, height);
    if (shortEdge >= 2160) return '2160p 4K';
    if (shortEdge >= 1440) return '1440p QHD';
    if (shortEdge >= 1080) return '1080p Full HD';
    if (shortEdge >= 720) return '720p HD';
    if (shortEdge >= 540) return '540p';
    return `${shortEdge}p`;
  }
  return fallback || 'Orijinal';
}

function buildTargetQualityNote(
  requested: RecordingQualityPref,
  meta: { width: number | null; height: number | null; fps: number | null; audioSampleRate: number | null }
): string {
  const shortEdge = meta.width && meta.height ? Math.min(meta.width, meta.height) : 0;
  const realRes = meta.width && meta.height ? `${meta.width}x${meta.height}` : 'Bilinmiyor';
  const realFps = meta.fps ? `${meta.fps} fps` : 'FPS okunamadı';
  const realAudio = meta.audioSampleRate ? `${Math.round(meta.audioSampleRate / 1000)} kHz` : '';

  if (requested === '1080p' && shortEdge > 0 && shortEdge < 1080) {
    return `Hedef 1080p 60fps · Kaynak en fazla ${realRes} · ${realFps}${realAudio ? ` · ${realAudio}` : ''} sağladı (kayıpsız korundu).`;
  }
  if (shortEdge >= 1080 && meta.fps && meta.fps < 55) {
    return `Kaynak ${realRes} · ${realFps}${realAudio ? ` · ${realAudio}` : ''} (yüksek kalite kayıpsız korundu).`;
  }
  return `Kayıpsız orijinal akış: ${realRes} · ${realFps}${realAudio ? ` · ${realAudio}` : ''}.`;
}

function pickBestQualityOption(
  options: Array<{
    quality: string;
    format: 'hls' | 'flv';
    resolution: string | null;
    vcodec: string | null;
    bitrate: number | null;
    verified: boolean;
  }>,
  requested: RecordingQualityPref
) {
  const shortEdge = (res: string | null) => {
    if (!res) return 0;
    const m = res.match(/^(\d+)x(\d+)$/i);
    if (!m) return 0;
    return Math.min(Number(m[1]), Number(m[2]));
  };

  // Recording engine is decoupled from preview quality: ALWAYS pick the highest real verified source stream
  // (e.g. 2160p -> 1440p -> 1080p60 -> 1080p30 -> 720p). Respects 'origin'/'auto' and never downgrades!
  const forceHighest = true || requested === 'origin' || requested === 'auto';
  const targetCap = forceHighest
    ? 99999
    : requested === '720p'
    ? 720
    : requested === '1080p'
    ? 1080
    : requested === '1440p'
    ? 1440
    : requested === '2160p'
    ? 2160
    : 99999;

  const qualityRank = (q: string) => {
    const low = q.toLowerCase();
    if (low.includes('origin')) return 5;
    if (low.includes('fullhd') || low.includes('1080') || low.includes('uhd') || low.includes('2160')) return 4;
    if (low.includes('hd') || low.includes('720')) return 3;
    if (low.includes('sd') || low.includes('540')) return 2;
    return 1;
  };

  const sorted = [...options].sort((a, b) => {
    const aVer = a.verified ? 1 : 0;
    const bVer = b.verified ? 1 : 0;
    if (bVer !== aVer) return bVer - aVer;

    const aRes = shortEdge(a.resolution);
    const bRes = shortEdge(b.resolution);
    const aWithin = aRes === 0 || aRes <= targetCap ? 1 : 0;
    const bWithin = bRes === 0 || bRes <= targetCap ? 1 : 0;
    if (bWithin !== aWithin) return bWithin - aWithin;

    if (bRes !== aRes) return bRes - aRes;

    const aBr = a.bitrate ?? 0;
    const bBr = b.bitrate ?? 0;
    if (bBr !== aBr) return bBr - aBr;

    const aRank = qualityRank(a.quality);
    const bRank = qualityRank(b.quality);
    if (bRank !== aRank) return bRank - aRank;

    return (b.format === 'hls' ? 1 : 0) - (a.format === 'hls' ? 1 : 0);
  });

  return sorted[0] || null;
}

function inspectMp4Atoms(filePath: string): {
  validFtyp: boolean;
  hasMoov: boolean;
  hasMdat: boolean;
  moovFastStart: boolean;
  atoms: string[];
} {
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const size = fs.fstatSync(fd).size;
    if (size < 64) {
      return { validFtyp: false, hasMoov: false, hasMdat: false, moovFastStart: false, atoms: [] };
    }
    let pos = 0;
    let validFtyp = false;
    let moovPos = -1;
    let mdatPos = -1;
    const atoms: string[] = [];
    const buf = Buffer.alloc(16);

    while (pos + 8 <= size && atoms.length < 40) {
      const read = fs.readSync(fd, buf, 0, Math.min(16, size - pos), pos);
      if (read < 8) break;
      let len = buf.readUInt32BE(0);
      const type = buf.subarray(4, 8).toString('ascii');
      if (len === 1 && read >= 16) {
        len = Number(buf.readBigUInt64BE(8));
      } else if (len === 0) {
        len = size - pos;
      }
      if (!Number.isFinite(len) || len < 8 || pos + len > size + 16) break;
      atoms.push(type);
      if (type === 'ftyp' && pos === 0) validFtyp = true;
      if (type === 'moov' && moovPos === -1) moovPos = pos;
      if (type === 'mdat' && mdatPos === -1) mdatPos = pos;
      pos += len;
    }

    return {
      validFtyp,
      hasMoov: moovPos >= 0,
      hasMdat: mdatPos >= 0,
      moovFastStart: moovPos >= 0 && mdatPos >= 0 && moovPos < mdatPos,
      atoms,
    };
  } catch {
    return { validFtyp: false, hasMoov: false, hasMdat: false, moovFastStart: false, atoms: [] };
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

async function checkMp4Decode(filePath: string): Promise<{ ok: boolean; stderr: string }> {
  try {
    const { stderr } = await execFileAsync(
      FFMPEG_BIN,
      ['-hide_banner', '-v', 'error', '-i', filePath, '-t', '3', '-f', 'null', '-'],
      { timeout: 25000 }
    );
    const cleaned = (stderr || '').trim();
    return { ok: cleaned.length === 0, stderr: cleaned.slice(0, 400) };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, stderr: msg.slice(0, 400) };
  }
}

interface Mp4VerificationResult {
  playable: boolean;
  validContainer: boolean;
  hasFastStart: boolean;
  videoCompatible: boolean;
  audioCompatible: boolean;
  decodeOk: boolean;
  fileSizeBytes: number;
  sha256: string | null;
  meta: Awaited<ReturnType<typeof probeMediaFile>>;
  issues: string[];
}

async function verifyMp4Integrity(filePath: string): Promise<Mp4VerificationResult> {
  const fileSizeBytes = getFileSizeSafe(filePath);
  const issues: string[] = [];

  if (fileSizeBytes < 4096) {
    return {
      playable: false,
      validContainer: false,
      hasFastStart: false,
      videoCompatible: false,
      audioCompatible: false,
      decodeOk: false,
      fileSizeBytes,
      sha256: null,
      meta: {
        width: null,
        height: null,
        resolution: null,
        fps: null,
        durationSec: 0,
        vcodec: null,
        acodec: null,
        audioSampleRate: null,
      },
      issues: ['Dosya eksik veya boş (< 4 KB).'],
    };
  }

  const atoms = inspectMp4Atoms(filePath);
  if (!atoms.validFtyp) issues.push('Geçersiz MP4 başlığı (ftyp eksik).');
  if (!atoms.hasMoov) issues.push('MP4 indeks atomu (moov) eksik.');
  if (!atoms.hasMdat) issues.push('Medya veri bloğu (mdat) eksik.');
  if (atoms.hasMoov && atoms.hasMdat && !atoms.moovFastStart) {
    issues.push('Akış başlangıcı optimize değil (moov atomu sonda).');
  }

  const meta = await probeMediaFile(filePath);
  const hasVideo = Boolean(meta.vcodec && meta.width && meta.height);
  const videoCompatible = hasVideo && ['h264', 'avc1'].includes((meta.vcodec || '').toLowerCase());
  const audioCompatible =
    !meta.acodec || ['aac', 'mp3', 'opus'].includes((meta.acodec || '').toLowerCase());

  if (!hasVideo) issues.push('Geçerli video akışı bulunamadı.');
  else if (!videoCompatible) issues.push(`Uyumsuz video codec (${meta.vcodec}).`);
  if (!audioCompatible) issues.push(`Uyumsuz ses codec (${meta.acodec}).`);
  if (meta.durationSec <= 0) issues.push('Video süresi okunamadı (0 sn).');

  const validContainer = atoms.validFtyp && atoms.hasMoov && atoms.hasMdat && hasVideo && meta.durationSec > 0;
  let decodeOk = false;
  if (validContainer) {
    const dec = await checkMp4Decode(filePath);
    decodeOk = dec.ok;
    if (!dec.ok) {
      issues.push(dec.stderr ? `Decode uyarısı: ${dec.stderr.split('\n')[0]}` : 'Video kareleri çözülemedi.');
    }
  }

  const sha256 = await computeFileSha256(filePath);
  const playable = validContainer && videoCompatible && decodeOk;

  return {
    playable,
    validContainer,
    hasFastStart: atoms.moovFastStart,
    videoCompatible,
    audioCompatible,
    decodeOk,
    fileSizeBytes,
    sha256,
    meta,
    issues,
  };
}

export async function repairMp4File(
  mp4Path: string,
  opts?: { forceAudioCompat?: boolean; forceVideoReencode?: boolean }
): Promise<{ repaired: boolean; method: 'copy' | 'audio_aac' | 'reencode' | 'none'; error?: string }> {
  const dir = path.dirname(mp4Path);
  const base = path.basename(mp4Path, '.mp4');
  const tmpPath = safeResolve(dir, `${base}.repair_${Date.now()}.mp4`);

  const cleanupTmp = () => {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
  };

  // Attempt 1: Lossless remux (+genpts, avoid_negative_ts, faststart)
  if (!opts?.forceAudioCompat && !opts?.forceVideoReencode) {
    try {
      await execFileAsync(
        FFMPEG_BIN,
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-fflags',
          '+genpts',
          '-i',
          mp4Path,
          '-map',
          '0:v:0?',
          '-map',
          '0:a:0?',
          '-c',
          'copy',
          '-avoid_negative_ts',
          'make_zero',
          '-movflags',
          '+faststart',
          tmpPath,
        ],
        { timeout: 180000 }
      );
      if (getFileSizeSafe(tmpPath) > 4096) {
        const check = await verifyMp4Integrity(tmpPath);
        if (check.playable && check.hasFastStart) {
          fs.renameSync(tmpPath, mp4Path);
          return { repaired: true, method: 'copy' };
        }
      }
      cleanupTmp();
    } catch {
      cleanupTmp();
    }
  }

  // Attempt 2: Lossless video + universal AAC-LC audio sync fix (fixes HE-AAC / timestamp drift)
  if (!opts?.forceVideoReencode) {
    try {
      await execFileAsync(
        FFMPEG_BIN,
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-fflags',
          '+genpts',
          '-i',
          mp4Path,
          '-map',
          '0:v:0?',
          '-map',
          '0:a:0?',
          '-c:v',
          'copy',
          '-c:a',
          'aac',
          '-b:a',
          '192k',
          '-ar',
          '48000',
          '-af',
          'aresample=async=1:first_pts=0',
          '-avoid_negative_ts',
          'make_zero',
          '-movflags',
          '+faststart',
          tmpPath,
        ],
        { timeout: 240000 }
      );
      if (getFileSizeSafe(tmpPath) > 4096) {
        const check = await verifyMp4Integrity(tmpPath);
        if (check.playable && check.hasFastStart) {
          fs.renameSync(tmpPath, mp4Path);
          return { repaired: true, method: 'audio_aac' };
        }
      }
      cleanupTmp();
    } catch {
      cleanupTmp();
    }
  }

  // Attempt 3: High-quality H.264/AAC-LC re-encode (only if stream was corrupt/incompatible)
  try {
    await execFileAsync(
      FFMPEG_BIN,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-fflags',
        '+genpts+discardcorrupt',
        '-i',
        mp4Path,
        '-map',
        '0:v:0?',
        '-map',
        '0:a:0?',
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '18',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-ar',
        '48000',
        '-af',
        'aresample=async=1:first_pts=0',
        '-avoid_negative_ts',
        'make_zero',
        '-movflags',
        '+faststart',
        tmpPath,
      ],
      { timeout: 360000 }
    );
    if (getFileSizeSafe(tmpPath) > 4096) {
      const check = await verifyMp4Integrity(tmpPath);
      if (check.playable) {
        fs.renameSync(tmpPath, mp4Path);
        return { repaired: true, method: 'reencode' };
      }
    }
    cleanupTmp();
    return { repaired: false, method: 'none', error: 'Onarım sonrasında da geçerli MP4 doğrulanamadı.' };
  } catch (err) {
    cleanupTmp();
    return {
      repaired: false,
      method: 'none',
      error: err instanceof Error ? err.message.slice(0, 200) : 'FFmpeg onarımı başarısız oldu.',
    };
  }
}

async function extractThumbnail(mp4Path: string, thumbPath: string): Promise<boolean> {
  const offsets = ['00:00:01', '00:00:00.2', '00:00:00'];
  for (const ss of offsets) {
    try {
      await execFileAsync(
        FFMPEG_BIN,
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-ss',
          ss,
          '-i',
          mp4Path,
          '-frames:v',
          '1',
          '-q:v',
          '3',
          thumbPath,
        ],
        { timeout: 15000 }
      );
      if (getFileSizeSafe(thumbPath) > 500) return true;
    } catch {
      // try next offset
    }
  }
  return false;
}

export async function ensureRecordingThumbnail(id: string): Promise<string | null> {
  if (!isValidRecordingId(id)) return null;
  const thumbPath = safeResolve(THUMBS_DIR, `${id}.jpg`);
  if (getFileSizeSafe(thumbPath) > 500) return thumbPath;
  const mp4Path = getRecordingFilePath(id, 'video');
  if (!mp4Path) return null;
  const ok = await extractThumbnail(mp4Path, thumbPath);
  if (ok) {
    const existing = getRecordingRowById(id);
    if (existing && !existing.thumbUrl) {
      upsertRecordingRow({
        ...existing,
        thumbUrl: `/api/recordings/${id}/thumb`,
      });
    }
    return thumbPath;
  }
  return null;
}

async function remuxSegmentsToMp4(id: string, segments: string[]): Promise<string | null> {
  const validSegments = segments.filter((s) => getFileSizeSafe(s) > 1024);
  if (validSegments.length === 0) return null;

  const outPath = safeResolve(FILES_DIR, `${id}.mp4`);
  const listPath = safeResolve(SEGMENTS_DIR, `${id}_concat.txt`);

  const runRemux = async (useAdtsBsf: boolean, reencode: boolean) => {
    const args: string[] = ['-y', '-hide_banner', '-loglevel', 'error', '-fflags', '+genpts'];
    if (validSegments.length === 1) {
      args.push('-i', validSegments[0]);
    } else {
      const content = validSegments
        .map((s) => `file '${s.replace(/'/g, "'\\''")}'`)
        .join('\n');
      fs.writeFileSync(listPath, content, 'utf-8');
      args.push('-f', 'concat', '-safe', '0', '-i', listPath);
    }

    args.push('-map', '0:v:0?', '-map', '0:a:0?');
    if (reencode) {
      args.push(
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '18',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-ar',
        '48000',
        '-af',
        'aresample=async=1:first_pts=0'
      );
    } else {
      args.push('-c', 'copy');
      if (useAdtsBsf) args.push('-bsf:a', 'aac_adtstoasc');
    }
    args.push('-avoid_negative_ts', 'make_zero', '-movflags', '+faststart', outPath);

    await execFileAsync(FFMPEG_BIN, args, { timeout: reencode ? 360000 : 180000 });
  };

  try {
    const strategies: Array<[boolean, boolean]> = [
      [true, false], // lossless copy + ADTS->ASC filter
      [false, false], // lossless copy without ADTS filter
      [false, true], // quality-preserving browser-compatible re-encode fallback
    ];

    let succeeded = false;
    for (const [useAdts, reencode] of strategies) {
      try {
        await runRemux(useAdts, reencode);
        if (getFileSizeSafe(outPath) > 4096) {
          const check = inspectMp4Atoms(outPath);
          if (check.validFtyp && check.hasMoov && check.hasMdat) {
            succeeded = true;
            break;
          }
        }
      } catch {
        try {
          if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
        } catch {
          // ignore
        }
      }
    }

    if (!succeeded || getFileSizeSafe(outPath) < 4096) {
      try {
        if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
      } catch {
        // ignore
      }
      return null;
    }

    for (const s of segments) {
      try {
        if (fs.existsSync(s)) fs.unlinkSync(s);
      } catch {
        // ignore
      }
    }

    return outPath;
  } finally {
    try {
      if (fs.existsSync(listPath)) fs.unlinkSync(listPath);
    } catch {
      // ignore
    }
  }
}

function stopProcessGracefully(proc: ChildProcess | null): Promise<void> {
  return new Promise((resolve) => {
    if (!proc || proc.exitCode !== null) {
      resolve();
      return;
    }
    let settled = false;
    const done = () => {
      if (!settled) {
        settled = true;
        clearTimeout(killTimer);
        resolve();
      }
    };
    proc.once('exit', done);
    proc.once('close', done);

    try {
      if (proc.stdin && !proc.stdin.destroyed) {
        proc.stdin.write('q\n');
      }
      proc.kill('SIGTERM');
    } catch {
      done();
    }

    const killTimer = setTimeout(() => {
      try {
        if (proc.exitCode === null) proc.kill('SIGKILL');
      } catch {
        // ignore
      }
      done();
    }, 5000);
  });
}

function startAuthorizedChatArchive(session: ActiveSession): void {
  const settings = loadDbSettings();
  if (!settings.recordChatLog) {
    session.record.chatNote = 'Sohbet kaydı kullanıcı tarafından kapalı.';
    return;
  }

  const providerBase = process.env.TIKTOK_LIVE_CHAT_PROVIDER_URL?.trim();
  if (!providerBase) {
    session.record.chatNote =
      'TikTok resmi ve herkese açık canlı sohbet API’si sunmadığı için sohbet metin dosyası oluşturulmadı (sahte mesaj üretilmez).';
    return;
  }

  try {
    const u = new URL(providerBase);
    if (u.protocol !== 'https:') return;
    u.searchParams.set('uniqueId', session.handle);
    if (session.record.roomId) u.searchParams.set('roomId', session.record.roomId);

    const chatPath = safeResolve(CHATS_DIR, `${session.id}.txt`);
    const ws = fs.createWriteStream(chatPath, { flags: 'a', encoding: 'utf-8' });
    ws.write(`# TikTok LIVE Sohbet Arşivi — @${session.handle}\n`);
    ws.write(`# Başlangıç: ${session.record.startedAt}\n\n`);
    session.chatStream = ws;

    const ac = new AbortController();
    session.chatAbort = ac;
    const apiKey = process.env.TIKTOK_LIVE_CHAT_API_KEY?.trim();

    void (async () => {
      try {
        const resp = await fetch(u.toString(), {
          method: 'GET',
          signal: ac.signal,
          headers: {
            Accept: 'text/event-stream',
            ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
          },
        });
        if (!resp.ok || !resp.body) return;
        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (!session.stopping) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop() || '';
          for (const frame of frames) {
            const line = frame.split(/\r?\n/).find((l) => l.startsWith('data:'));
            if (!line) continue;
            try {
              const obj = JSON.parse(line.slice(5).trim()) as {
                uniqueId?: string;
                text?: string;
                comment?: string;
                timestamp?: string;
              };
              const text = (obj.text || obj.comment || '').trim();
              if (!text) continue;
              const ts = obj.timestamp || new Date().toISOString();
              ws.write(`[${ts}] @${obj.uniqueId || 'izleyici'}: ${text}\n`);
              session.chatLineCount += 1;
            } catch {
              // ignore malformed frame
            }
          }
        }
      } catch {
        // Chat archive failure NEVER stops video recording
      }
    })();
  } catch {
    // ignore
  }
}

function closeChatArchive(session: ActiveSession): boolean {
  if (session.chatAbort) {
    try {
      session.chatAbort.abort();
    } catch {
      // ignore
    }
    session.chatAbort = null;
  }
  if (session.chatStream) {
    try {
      session.chatStream.end();
    } catch {
      // ignore
    }
    session.chatStream = null;
  }
  const chatPath = safeResolve(CHATS_DIR, `${session.id}.txt`);
  if (session.chatLineCount > 0 && getFileSizeSafe(chatPath) > 20) {
    return true;
  }
  try {
    if (fs.existsSync(chatPath)) fs.unlinkSync(chatPath);
  } catch {
    // ignore
  }
  return false;
}

function spawnSegmentCapture(
  session: ActiveSession,
  upstreamUrl: string,
  cookieHeader: string,
  _format: 'hls' | 'flv'
): void {
  if (!isAllowedLiveStreamUrl(upstreamUrl)) {
    throw new Error('Geçersiz canlı yayın akış adresi.');
  }

  const segIndex = session.segmentCounter++;
  const segPath = safeResolve(SEGMENTS_DIR, `${session.id}_${segIndex}.ts`);
  session.segments.push(segPath);

  const headerLines = [
    `User-Agent: ${BROWSER_UA}`,
    'Referer: https://www.tiktok.com/',
  ];
  if (cookieHeader) headerLines.push(`Cookie: ${cookieHeader}`);
  const headersArg = `${headerLines.join('\r\n')}\r\n`;

  const args = [
    '-hide_banner',
    '-loglevel',
    'warning',
    '-headers',
    headersArg,
    '-reconnect',
    '1',
    '-reconnect_streamed',
    '1',
    '-reconnect_delay_max',
    '4',
    '-rw_timeout',
    '15000000',
    '-i',
    upstreamUrl,
    '-map',
    '0:v:0?',
    '-map',
    '0:a:0?',
    '-c',
    'copy',
    '-f',
    'mpegts',
    '-y',
    segPath,
  ];

  session.lastStderr = '';
  const proc = spawn(FFMPEG_BIN, args, {
    shell: false,
    stdio: ['pipe', 'ignore', 'pipe'],
  });

  proc.stderr?.on('data', (chunk: Buffer) => {
    session.lastStderr = (session.lastStderr + chunk.toString()).slice(-1200);
  });

  session.process = proc;
  session.currentRunStartedMs = Date.now();
  session.record.status = 'recording';

  proc.once('exit', (code) => {
    if (session.process === proc) session.process = null;
    if (session.currentRunStartedMs) {
      session.accumulatedSec += Math.max(0, Math.round((Date.now() - session.currentRunStartedMs) / 1000));
      session.currentRunStartedMs = null;
    }

    if (session.stopping || session.paused) {
      return;
    }

    // Unexpected exit while still recording -> check live & attempt auto-reconnect (never delete temp segments!)
    void (async () => {
      try {
        const latest = await fetchTikTokLiveStatus(session.handle, { verifyStream: true });
        if (session.stopping || session.paused) return;

        if (!latest.isLive) {
          session.record.warningMessage = 'Yayın sona erdi — kayıt otomatik olarak tamamlandı ve arşive taşındı.';
          await finalizeRecording(session.id, 'completed');
          return;
        }

        if (session.reconnectAttempts < 3 && latest.streamAvailable && latest.streamOptions.length > 0) {
          session.reconnectAttempts += 1;
          session.record.networkInterrupted = true;
          const picked = pickBestQualityOption(latest.streamOptions, session.record.qualityRequested);
          const fresh = picked ? getCachedLiveStream(session.handle, picked.format, picked.quality) : null;
          if (fresh && picked) {
            session.record.warningMessage = `Bağlantı yenilendi (deneme ${session.reconnectAttempts}/3).`;
            spawnSegmentCapture(session, fresh.upstreamUrl, fresh.cookieHeader, picked.format);
            return;
          }
        }

        const reason =
          code !== 0
            ? 'Yayın akışı internet/kaynak nedeniyle kesildi ve yeniden bağlanılamadı.'
            : 'Canlı yayın akışı sonlandı.';
        session.record.networkInterrupted = true;
        if (getSegmentsSize(session.segments) > 32 * 1024) {
          session.record.warningMessage = `${reason} Mevcut kısım kurtarılarak arşive kaydedildi.`;
          await finalizeRecording(session.id, 'interrupted');
        } else {
          session.record.errorMessage = reason;
          await finalizeRecording(session.id, 'failed');
        }
      } catch {
        if (!session.stopping) {
          session.record.networkInterrupted = true;
          session.record.errorMessage = 'İnternet bağlantısı koptu ve yayın durumu doğrulanamadı.';
          await finalizeRecording(
            session.id,
            getSegmentsSize(session.segments) > 32 * 1024 ? 'interrupted' : 'failed'
          );
        }
      }
    })();
  });
}

async function finalizeRecording(
  id: string,
  targetOutcome: 'completed' | 'interrupted' | 'failed' = 'completed'
): Promise<LiveRecordingRecord | null> {
  const session = activeSessions.get(id);
  if (!session) {
    return getRecordingRowById(id);
  }

  if (session.stopping && session.record.status === 'finalizing') {
    return session.record;
  }

  // Stage 2: PROCESSING
  session.stopping = true;
  session.record.status = 'finalizing';
  session.record.recordingState = 'processing';
  if (session.statusTimer) clearInterval(session.statusTimer);
  if (session.roomPollTimer) clearInterval(session.roomPollTimer);
  upsertRecordingRow(session.record);

  await stopProcessGracefully(session.process);
  if (session.currentRunStartedMs) {
    session.accumulatedSec += Math.max(0, Math.round((Date.now() - session.currentRunStartedMs) / 1000));
    session.currentRunStartedMs = null;
  }

  const settings = loadDbSettings();
  const hasChat = closeChatArchive(session);
  const nowIso = new Date().toISOString();
  const nowMs = Date.now();
  session.record.endedAt = nowIso;

  let mp4Path: string | null = null;
  try {
    mp4Path = await remuxSegmentsToMp4(session.id, session.segments);
  } catch (err) {
    console.error('Remux failed for', session.id, err);
    mp4Path = null;
  }

  if (mp4Path) {
    // Stage 3: VERIFYING
    session.record.recordingState = 'verifying';
    upsertRecordingRow(session.record);

    let verification = await verifyMp4Integrity(mp4Path);

    // Auto-repair if moov faststart missing, incompatible codecs, or decode issue
    if (!verification.playable || !verification.hasFastStart) {
      session.record.recordingState = 'recovering';
      upsertRecordingRow(session.record);
      const repair = await repairMp4File(mp4Path, {
        forceVideoReencode: !verification.videoCompatible,
      });
      if (repair.repaired) {
        verification = await verifyMp4Integrity(mp4Path);
        const methodNote =
          repair.method === 'copy'
            ? 'MP4 konteyneri kayıpsız onarıldı.'
            : repair.method === 'audio_aac'
            ? 'Video kayıpsız korundu, ses AAC-LC olarak senkronize edildi.'
            : 'Bozuk paketler kalite korunarak yeniden kodlanıp onarıldı.';
        session.record.warningMessage = session.record.warningMessage
          ? `${session.record.warningMessage} ${methodNote}`
          : methodNote;
      }
    }

    const thumbPath = safeResolve(THUMBS_DIR, `${session.id}.jpg`);
    const hasThumb = await extractThumbnail(mp4Path, thumbPath);
    const verifiedAt = new Date().toISOString();

    session.record.fileSizeBytes = verification.fileSizeBytes;
    session.record.sha256 = verification.sha256;
    session.record.integrityVerified = Boolean(verification.sha256 && verification.playable);
    session.record.playable = verification.playable;
    session.record.moovFastStart = verification.hasFastStart;
    session.record.audioCompatible = verification.audioCompatible;
    session.record.lastVerifiedAt = verifiedAt;
    session.record.width = verification.meta.width;
    session.record.height = verification.meta.height;
    session.record.resolution = verification.meta.resolution;
    session.record.fps = verification.meta.fps;
    session.record.vcodec = verification.meta.vcodec;
    session.record.acodec = verification.meta.acodec;
    session.record.audioSampleRate = verification.meta.audioSampleRate;
    session.record.durationSec =
      verification.meta.durationSec > 0 ? verification.meta.durationSec : session.accumulatedSec;
    session.record.qualityActual = formatQualityLabel(
      verification.meta.width,
      verification.meta.height,
      session.record.qualityActual
    );
    session.record.targetQualityNote = buildTargetQualityNote(
      session.record.qualityRequested,
      verification.meta
    );
    session.record.hasChatArchive = hasChat;
    Object.assign(session.record, buildRecordUrls(session.id, hasThumb, hasChat));

    if (verification.playable && verification.fileSizeBytes > 4096) {
      // Stage 4: READY
      session.record.recordingState = 'ready';
      session.record.status = targetOutcome === 'interrupted' ? 'interrupted' : 'completed';
      session.record.lifecycleState = 'archive';
      session.record.archivedAt = nowIso;
      session.record.expiresToTrashAt = session.record.exemptFromAutoDelete
        ? null
        : new Date(nowMs + ARCHIVE_RETENTION_MS).toISOString();
      session.record.trashedAt = null;
      session.record.purgeAt = null;
      session.record.errorMessage = null;

      markDbCreatorRecordedNow(session.handle);
      upsertRecordingRow(session.record, { archiveWarned2h: false, trashWarned24h: false });

      if (settings.notifyOnComplete) {
        pushDbNotification(
          session.id,
          session.handle,
          'completed',
          session.record.mode,
          `@${session.handle} kaydı doğrulandı ve oynatmaya hazır (${session.record.qualityActual}${verification.meta.fps ? ` · ${verification.meta.fps} FPS` : ''}).`
        );
      }
    } else {
      // Stage 5: ERROR (honestly block Play/Download until repaired!)
      session.record.recordingState = 'error';
      session.record.status = 'failed';
      session.record.lifecycleState = 'archive';
      session.record.errorMessage =
        verification.issues[0] ||
        'MP4 dosyası oynatılabilir olarak doğrulanamadı. Onarım deneyebilirsiniz.';
      upsertRecordingRow(session.record);

      if (settings.notifyOnFailure) {
        pushDbNotification(
          session.id,
          session.handle,
          'failed',
          session.record.mode,
          `@${session.handle} kaydı doğrulanamadı: ${session.record.errorMessage}`
        );
      }
    }
  } else {
    // Keep zero empty/corrupt MP4 files on disk
    session.record.status = 'failed';
    session.record.recordingState = 'error';
    session.record.lifecycleState = 'archive';
    session.record.fileSizeBytes = 0;
    session.record.integrityVerified = false;
    session.record.playable = false;
    session.record.moovFastStart = false;
    session.record.audioCompatible = false;
    session.record.durationSec = session.accumulatedSec;
    session.record.errorMessage =
      session.record.errorMessage ||
      'Yayın akışından yeterli geçerli video verisi alınamadı. Boş dosya oluşturulmadı.';

    // Remove segments only if no data at all (otherwise keep for manual retry/diagnostics)
    if (getSegmentsSize(session.segments) < 16 * 1024) {
      for (const s of session.segments) {
        try {
          if (fs.existsSync(s)) fs.unlinkSync(s);
        } catch {
          // ignore
        }
      }
    }

    upsertRecordingRow(session.record);

    if (settings.notifyOnFailure) {
      pushDbNotification(
        session.id,
        session.handle,
        'failed',
        session.record.mode,
        `@${session.handle} kaydı başarısız: ${session.record.errorMessage}`
      );
    }
  }

  activeSessions.delete(id);
  return session.record;
}

export async function startRecording(opts: {
  handle: string;
  quality?: RecordingQualityPref;
  mode?: 'manual' | 'auto';
  recordChat?: boolean;
  exemptFromAutoDelete?: boolean;
}): Promise<{ ok: true; recording: LiveRecordingRecord } | { ok: false; error: string; code: number }> {
  initializeRecordingsEngine();
  const settings = loadDbSettings();

  const handle = sanitizeHandle(opts.handle);
  if (!handle) {
    return { ok: false, error: 'Geçersiz TikTok kullanıcı adı.', code: 400 };
  }

  const mode = opts.mode === 'auto' ? 'auto' : 'manual';
  const qualityRequested = opts.quality || settings.defaultQuality;
  const exemptFromAutoDelete =
    opts.exemptFromAutoDelete !== undefined
      ? opts.exemptFromAutoDelete
      : mode === 'manual' && settings.exemptManualFromAutoDelete;

  // Deduplicate active recording for same creator
  for (const s of activeSessions.values()) {
    if (s.handle.toLowerCase() === handle.toLowerCase()) {
      return {
        ok: false,
        error: `@${handle} için zaten devam eden bir kayıt bulunuyor.`,
        code: 409,
      };
    }
  }

  // Enforce storage limits
  const storage = getStorageStatus();
  if (storage.usedBytes >= storage.maxBytes) {
    return {
      ok: false,
      error: `Depolama limiti doldu (${settings.maxStorageMb} MB). Yeni kayıt başlatmadan önce eski kayıtları silin veya limiti artırın.`,
      code: 507,
    };
  }
  if (storage.freeDiskBytes !== null && storage.freeDiskBytes < 100 * 1024 * 1024) {
    return {
      ok: false,
      error: 'Yetersiz disk alanı (< 100 MB). Kayıt başlatılamadı.',
      code: 507,
    };
  }

  // Verify live stream is genuinely active and authorized
  const status = await fetchTikTokLiveStatus(handle, { verifyStream: true });
  updateDbCreatorLiveMeta(handle, {
    isLive: status.isLive,
    nickname: status.nickname,
    avatarProxyUrl: status.avatarProxyUrl,
    checkedAt: status.checkedAt,
  });

  if (!status.isLive) {
    return {
      ok: false,
      error: 'Yayıncı şu anda canlı yayında değil. Kayıt başlatılamaz.',
      code: 404,
    };
  }
  if (!status.streamAvailable || status.streamOptions.length === 0) {
    return {
      ok: false,
      error:
        status.errorMessage ||
        'Bu canlı yayın için yetkilendirilmiş ve kaydedilebilir video akışı bulunmuyor.',
      code: 422,
    };
  }

  // Prevent duplicate auto-record for the exact same broadcast room
  const roomDedupeKey = `${status.handle.toLowerCase()}:${status.roomId || new Date().toISOString().slice(0, 10)}`;
  if (mode === 'auto' && hasRecordedRoomKey(roomDedupeKey)) {
    return { ok: false, error: 'Bu yayın daha önce otomatik kaydedildi.', code: 409 };
  }

  const picked = pickBestQualityOption(status.streamOptions, qualityRequested);
  if (!picked) {
    return { ok: false, error: 'Uygun video kalitesi seçilemedi.', code: 422 };
  }

  const cached = getCachedLiveStream(status.handle, picked.format, picked.quality);
  if (!cached || !isAllowedLiveStreamUrl(cached.upstreamUrl)) {
    return { ok: false, error: 'Doğrulanmış canlı yayın akış adresi alınamadı.', code: 502 };
  }

  const id = `rec_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const resMatch = picked.resolution?.match(/^(\d+)x(\d+)$/i);
  const w = resMatch ? Number(resMatch[1]) : null;
  const h = resMatch ? Number(resMatch[2]) : null;

  const record: LiveRecordingRecord = {
    id,
    handle: status.handle,
    nickname: status.nickname,
    avatarProxyUrl: status.avatarProxyUrl,
    title: status.title || `@${status.handle} Canlı Yayını`,
    customTitle: null,
    roomId: status.roomId,
    liveUrl: status.liveUrl,
    mode,
    status: 'recording',
    recordingState: 'rec',
    lifecycleState: 'active',
    startedAt: new Date().toISOString(),
    endedAt: null,
    archivedAt: null,
    expiresToTrashAt: null,
    trashedAt: null,
    purgeAt: null,
    exemptFromAutoDelete,
    sha256: null,
    integrityVerified: false,
    playable: false,
    moovFastStart: false,
    audioCompatible: false,
    lastVerifiedAt: null,
    networkInterrupted: false,
    durationSec: 0,
    fileSizeBytes: 0,
    resolution: picked.resolution,
    width: w,
    height: h,
    fps: null,
    vcodec: picked.vcodec,
    acodec: null,
    audioSampleRate: null,
    format: 'mp4',
    sourceFormat: picked.format,
    qualityRequested,
    qualityActual: formatQualityLabel(w, h, picked.quality.toUpperCase()),
    targetQualityNote: null,
    hasChatArchive: false,
    chatNote: null,
    errorMessage: null,
    warningMessage: null,
    ...buildRecordUrls(id, false, false),
  };

  if (mode === 'auto') {
    recordRoomKey(roomDedupeKey, status.handle, status.roomId, id);
  }

  const session: ActiveSession = {
    id,
    handle: status.handle,
    record,
    process: null,
    segments: [],
    segmentCounter: 0,
    paused: false,
    stopping: false,
    reconnectAttempts: 0,
    accumulatedSec: 0,
    currentRunStartedMs: null,
    statusTimer: null,
    roomPollTimer: null,
    chatAbort: null,
    chatStream: null,
    chatLineCount: 0,
    lastStderr: '',
  };

  activeSessions.set(id, session);

  try {
    spawnSegmentCapture(session, cached.upstreamUrl, cached.cookieHeader, picked.format);
  } catch (err) {
    activeSessions.delete(id);
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Kayıt motoru başlatılamadı.',
      code: 500,
    };
  }

  // Persist immediately so creator metadata survives crashes/restarts while app is closed!
  upsertRecordingRow(session.record);

  if (opts.recordChat ?? settings.recordChatLog) {
    startAuthorizedChatArchive(session);
  } else {
    session.record.chatNote = 'Sohbet kaydı bu kayıt için kapatıldı.';
  }

  pushDbNotification(
    id,
    status.handle,
    'started',
    mode,
    mode === 'auto'
      ? `@${status.handle} canlı yayına başladı — otomatik kayıt devrede.`
      : `@${status.handle} manuel canlı kaydı başlatıldı.`
  );

  // Live metrics, duration cap, and storage watchdog every 3s
  session.statusTimer = setInterval(() => {
    const runningSec =
      session.currentRunStartedMs ? Math.round((Date.now() - session.currentRunStartedMs) / 1000) : 0;
    session.record.durationSec = session.accumulatedSec + runningSec;
    session.record.fileSizeBytes = getSegmentsSize(session.segments);

    const curSettings = loadDbSettings();
    const maxSec = curSettings.maxDurationMinutes * 60;
    if (session.record.durationSec >= maxSec) {
      session.record.warningMessage = `Maksimum kayıt süresine (${curSettings.maxDurationMinutes} dk) ulaşıldı — kayıt tamamlandı.`;
      void finalizeRecording(session.id, 'completed');
      return;
    }

    const st = getStorageStatus();
    if (st.usedBytes >= st.maxBytes || (st.freeDiskBytes !== null && st.freeDiskBytes < 100 * 1024 * 1024)) {
      session.record.warningMessage = 'Depolama limitine ulaşıldı — mevcut kayıt güvenle kaydedildi.';
      void finalizeRecording(session.id, 'completed');
    }
  }, 3000);

  // Room status monitor every 25s — auto-completes and archives immediately when broadcast ends
  session.roomPollTimer = setInterval(() => {
    if (session.stopping || session.paused) return;
    void (async () => {
      try {
        const latest = await fetchTikTokLiveStatus(session.handle, { verifyStream: false });
        if (!latest.isLive && !session.stopping) {
          session.record.warningMessage = 'Yayın sona erdi — kayıt otomatik olarak tamamlandı.';
          await finalizeRecording(session.id, 'completed');
        }
      } catch {
        // transient network error; FFmpeg reconnect logic handles stream drops
      }
    })();
  }, 25000);

  return { ok: true, recording: { ...record } };
}

export async function pauseRecording(id: string): Promise<LiveRecordingRecord | null> {
  const session = activeSessions.get(id);
  if (!session || session.stopping) return null;
  if (session.paused) return { ...session.record };

  session.paused = true;
  if (session.currentRunStartedMs) {
    session.accumulatedSec += Math.max(0, Math.round((Date.now() - session.currentRunStartedMs) / 1000));
    session.currentRunStartedMs = null;
  }
  await stopProcessGracefully(session.process);
  session.process = null;
  session.record.status = 'paused';
  session.record.durationSec = session.accumulatedSec;
  session.record.fileSizeBytes = getSegmentsSize(session.segments);
  return { ...session.record };
}

export async function resumeRecording(
  id: string
): Promise<{ ok: true; recording: LiveRecordingRecord } | { ok: false; error: string }> {
  const session = activeSessions.get(id);
  if (!session || session.stopping) {
    return { ok: false, error: 'Aktif kayıt oturumu bulunamadı.' };
  }
  if (!session.paused) {
    return { ok: true, recording: { ...session.record } };
  }

  const latest = await fetchTikTokLiveStatus(session.handle, { verifyStream: true });
  if (!latest.isLive) {
    await finalizeRecording(id, 'completed');
    return { ok: false, error: 'Yayın sona erdiği için kayıt devam ettirilemedi; mevcut kayıt arşivlendi.' };
  }
  if (!latest.streamAvailable || latest.streamOptions.length === 0) {
    return { ok: false, error: 'Canlı yayın akışına yeniden erişilemedi.' };
  }

  const picked = pickBestQualityOption(latest.streamOptions, session.record.qualityRequested);
  const fresh = picked ? getCachedLiveStream(session.handle, picked.format, picked.quality) : null;
  if (!fresh || !picked) {
    return { ok: false, error: 'Yenilenen akış bağlantısı alınamadı.' };
  }

  session.paused = false;
  session.reconnectAttempts = 0;
  spawnSegmentCapture(session, fresh.upstreamUrl, fresh.cookieHeader, picked.format);
  return { ok: true, recording: { ...session.record } };
}

export async function stopRecording(id: string): Promise<LiveRecordingRecord | null> {
  return finalizeRecording(id, 'completed');
}

export function listRecordings(): {
  recordings: LiveRecordingRecord[];
  trash: LiveRecordingRecord[];
  active: LiveRecordingRecord[];
  storage: StorageStatusInfo;
  settings: RecordingSettings;
  autoCreators: string[];
  favoriteCreators: ReturnType<typeof listDbFavoriteCreators>;
  notifications: RecordingNotificationItem[];
} {
  initializeRecordingsEngine();
  runLifecycleCleanupTick(false);

  const active = Array.from(activeSessions.values()).map((s) => ({
    ...s.record,
    durationSec:
      s.accumulatedSec +
      (s.currentRunStartedMs ? Math.round((Date.now() - s.currentRunStartedMs) / 1000) : 0),
    fileSizeBytes: getSegmentsSize(s.segments),
  }));

  const all = getAllRecordingRows().map((x) => {
    const r = x.record;
    // Always reflect real thumbnail existence on disk so cards never render broken images
    const realThumbExists = getFileSizeSafe(safeResolve(THUMBS_DIR, `${r.id}.jpg`)) > 500;
    const realVideoPath = getRecordingFilePath(r.id, 'video');
    const isActuallyReady =
      Boolean(realVideoPath) &&
      r.recordingState === 'ready' &&
      r.playable &&
      r.fileSizeBytes > 4096;
    const effectiveState =
      activeSessions.has(r.id)
        ? activeSessions.get(r.id)!.record.recordingState
        : isActuallyReady
        ? 'ready'
        : r.recordingState === 'rec' || r.recordingState === 'processing'
        ? 'recovering'
        : r.recordingState;
    return {
      ...r,
      recordingState: effectiveState,
      thumbUrl: realThumbExists ? `/api/recordings/${r.id}/thumb` : null,
    };
  });
  const activeIds = new Set(active.map((a) => a.id));
  const archive = all.filter((r) => r.lifecycleState !== 'trash' && !activeIds.has(r.id));
  const trash = all.filter((r) => r.lifecycleState === 'trash');

  return {
    recordings: archive,
    trash,
    active,
    storage: getStorageStatus(),
    settings: loadDbSettings(),
    autoCreators: getAutoRecordEnabledCreators(),
    favoriteCreators: listDbFavoriteCreators(),
    notifications: getDbNotifications(60),
  };
}

export function renameRecording(id: string, customTitle: string): LiveRecordingRecord | null {
  if (!isValidRecordingId(id)) return null;
  const existing = getRecordingRowById(id);
  if (!existing) return null;
  const cleaned = customTitle.trim().slice(0, 120);
  const updated: LiveRecordingRecord = { ...existing, customTitle: cleaned || null };
  upsertRecordingRow(updated);
  return updated;
}

export function updateRecordingMeta(
  id: string,
  patch: { customTitle?: string; exemptFromAutoDelete?: boolean }
): LiveRecordingRecord | null {
  if (!isValidRecordingId(id)) return null;
  const existing = getRecordingRowById(id);
  if (!existing) return null;

  const updated: LiveRecordingRecord = { ...existing };
  if (typeof patch.customTitle === 'string') {
    const cleaned = patch.customTitle.trim().slice(0, 120);
    updated.customTitle = cleaned || null;
  }
  if (typeof patch.exemptFromAutoDelete === 'boolean') {
    updated.exemptFromAutoDelete = patch.exemptFromAutoDelete;
    if (updated.lifecycleState === 'archive') {
      if (patch.exemptFromAutoDelete) {
        updated.expiresToTrashAt = null;
      } else {
        const baseMs = updated.archivedAt ? new Date(updated.archivedAt).getTime() : Date.now();
        updated.expiresToTrashAt = new Date(baseMs + ARCHIVE_RETENTION_MS).toISOString();
      }
    }
  }
  upsertRecordingRow(updated);
  return updated;
}

export function moveRecordingToTrash(id: string): LiveRecordingRecord | null {
  if (!isValidRecordingId(id)) return null;
  if (activeSessions.has(id)) return null;
  const existing = getRecordingRowById(id);
  if (!existing) return null;
  if (existing.lifecycleState === 'trash') return existing;

  const nowMs = Date.now();
  const updated: LiveRecordingRecord = {
    ...existing,
    lifecycleState: 'trash',
    trashedAt: new Date(nowMs).toISOString(),
    purgeAt: new Date(nowMs + TRASH_RETENTION_MS).toISOString(),
  };
  upsertRecordingRow(updated, { trashWarned24h: false });
  return updated;
}

export async function restoreRecordingFromTrash(
  id: string
): Promise<{ ok: true; recording: LiveRecordingRecord } | { ok: false; error: string }> {
  if (!isValidRecordingId(id)) {
    return { ok: false, error: 'Geçersiz kayıt kimliği.' };
  }
  const existing = getRecordingRowById(id);
  if (!existing) {
    return { ok: false, error: 'Kayıt bulunamadı.' };
  }
  const mp4Path = getRecordingFilePath(id, 'video');
  if (!mp4Path) {
    return { ok: false, error: 'MP4 dosyası diskte bulunamadığı için geri yüklenemedi.' };
  }

  // Verify integrity before restoring!
  const fileSizeBytes = getFileSizeSafe(mp4Path);
  if (fileSizeBytes < 4096) {
    return { ok: false, error: 'Dosya bütünlüğü doğrulanamadı (dosya bozuk veya boş).' };
  }
  const currentHash = await computeFileSha256(mp4Path);
  const integrityVerified = existing.sha256 ? currentHash === existing.sha256 : Boolean(currentHash);

  const nowMs = Date.now();
  const updated: LiveRecordingRecord = {
    ...existing,
    lifecycleState: 'archive',
    archivedAt: new Date(nowMs).toISOString(),
    expiresToTrashAt: existing.exemptFromAutoDelete
      ? null
      : new Date(nowMs + ARCHIVE_RETENTION_MS).toISOString(),
    trashedAt: null,
    purgeAt: null,
    fileSizeBytes,
    sha256: existing.sha256 || currentHash,
    integrityVerified,
  };
  upsertRecordingRow(updated, { archiveWarned2h: false, trashWarned24h: false });
  return { ok: true, recording: updated };
}

export function deleteRecording(id: string): boolean {
  if (!isValidRecordingId(id)) return false;
  if (activeSessions.has(id)) return false;
  const deleted = deleteRecordingRow(id);
  if (!deleted) return false;
  removeMediaFilesForId(id);
  return true;
}

export function getRecordingFilePath(
  id: string,
  kind: 'video' | 'thumb' | 'chat'
): string | null {
  if (!isValidRecordingId(id)) return null;
  const [dir, ext] =
    kind === 'video'
      ? [FILES_DIR, '.mp4']
      : kind === 'thumb'
      ? [THUMBS_DIR, '.jpg']
      : [CHATS_DIR, '.txt'];
  try {
    const p = safeResolve(dir, `${id}${ext}`);
    return fs.existsSync(p) ? p : null;
  } catch {
    return null;
  }
}

export function getRecordingById(id: string): LiveRecordingRecord | null {
  const active = activeSessions.get(id);
  if (active) return { ...active.record };
  return getRecordingRowById(id);
}

/**
 * Checks favorite creators & enforces independent per-creator autoRecord toggles.
 * Only creators with autoRecord === true in SQLite are ever recorded automatically!
 */
export async function runAutoRecordTick(): Promise<{
  checked: number;
  started: string[];
  skipped: string[];
}> {
  const started: string[] = [];
  const skipped: string[] = [];
  if (schedulerBusy) {
    return { checked: 0, started, skipped };
  }
  const settings = loadDbSettings();
  const autoCreators = getAutoRecordEnabledCreators();
  if (!settings.autoRecordEnabled || autoCreators.length === 0) {
    return { checked: 0, started, skipped };
  }

  schedulerBusy = true;
  lastSchedulerCheckAt = new Date().toISOString();

  try {
    for (const handle of autoCreators) {
      let alreadyActive = false;
      for (const s of activeSessions.values()) {
        if (s.handle.toLowerCase() === handle.toLowerCase()) {
          alreadyActive = true;
          break;
        }
      }
      if (alreadyActive) {
        skipped.push(handle);
        continue;
      }

      try {
        const status = await fetchTikTokLiveStatus(handle, { verifyStream: true });
        updateDbCreatorLiveMeta(handle, {
          isLive: status.isLive,
          nickname: status.nickname,
          avatarProxyUrl: status.avatarProxyUrl,
          checkedAt: status.checkedAt,
        });

        if (!status.isLive || !status.streamAvailable) {
          skipped.push(handle);
          continue;
        }

        const key = `${status.handle.toLowerCase()}:${status.roomId || new Date().toISOString().slice(0, 10)}`;
        if (hasRecordedRoomKey(key)) {
          skipped.push(handle);
          continue;
        }

        // Re-verify per-creator toggle right before spawning FFmpeg
        const latestEnabled = getAutoRecordEnabledCreators();
        if (!latestEnabled.includes(handle.toLowerCase())) {
          skipped.push(handle);
          continue;
        }

        const result = await startRecording({
          handle: status.handle,
          quality: settings.defaultQuality,
          mode: 'auto',
          recordChat: settings.recordChatLog,
        });
        if (result.ok) {
          started.push(status.handle);
        } else {
          skipped.push(handle);
        }
      } catch {
        skipped.push(handle);
      }
    }
    return { checked: autoCreators.length, started, skipped };
  } finally {
    schedulerBusy = false;
  }
}

export async function repairAndVerifyRecording(
  id: string,
  opts?: { forceAudioCompat?: boolean; forceVideoReencode?: boolean }
): Promise<
  | { ok: true; recording: LiveRecordingRecord; repaired: boolean; method: string }
  | { ok: false; error: string; code: number }
> {
  if (!isValidRecordingId(id)) {
    return { ok: false, error: 'Geçersiz kayıt kimliği.', code: 400 };
  }
  if (activeSessions.has(id)) {
    return { ok: false, error: 'Devam eden kayıt onarılamaz; önce durdurun.', code: 409 };
  }

  let existing = getRecordingRowById(id);
  const mp4Path = getRecordingFilePath(id, 'video');
  if (!mp4Path) {
    // Check if raw .ts segments exist to recover from
    const segFiles = fs
      .readdirSync(SEGMENTS_DIR)
      .filter((f) => f.startsWith(`${id}_`) && f.endsWith('.ts'))
      .sort()
      .map((f) => safeResolve(SEGMENTS_DIR, f));
    if (segFiles.length === 0) {
      return { ok: false, error: 'Kayıt dosyası diskte bulunamadı.', code: 404 };
    }
    const remuxed = await remuxSegmentsToMp4(id, segFiles);
    if (!remuxed) {
      return { ok: false, error: 'Parça dosyalarından geçerli MP4 oluşturulamadı.', code: 422 };
    }
  }

  const targetMp4 = getRecordingFilePath(id, 'video');
  if (!targetMp4) {
    return { ok: false, error: 'MP4 dosyası bulunamadı.', code: 404 };
  }

  if (existing) {
    existing = { ...existing, recordingState: 'recovering' };
    upsertRecordingRow(existing);
  }

  let verification = await verifyMp4Integrity(targetMp4);
  let repaired = false;
  let method: 'copy' | 'audio_aac' | 'reencode' | 'none' = 'none';

  if (
    !verification.playable ||
    !verification.hasFastStart ||
    opts?.forceAudioCompat ||
    opts?.forceVideoReencode
  ) {
    const res = await repairMp4File(targetMp4, {
      forceAudioCompat: opts?.forceAudioCompat,
      forceVideoReencode: opts?.forceVideoReencode || !verification.videoCompatible,
    });
    repaired = res.repaired;
    method = res.method;
    if (repaired) {
      verification = await verifyMp4Integrity(targetMp4);
    }
  }

  const thumbPath = safeResolve(THUMBS_DIR, `${id}.jpg`);
  const hasThumb = await extractThumbnail(targetMp4, thumbPath);
  const nowIso = new Date().toISOString();

  const updated: LiveRecordingRecord = {
    id,
    handle: existing?.handle || 'tiktok',
    nickname: existing?.nickname || 'Kurtarılan Kayıt',
    avatarProxyUrl: existing?.avatarProxyUrl || null,
    title: existing?.title || 'Canlı Yayın Kaydı',
    customTitle: existing?.customTitle || null,
    roomId: existing?.roomId || null,
    liveUrl: existing?.liveUrl || 'https://www.tiktok.com',
    mode: existing?.mode || 'auto',
    status: verification.playable
      ? existing?.status === 'interrupted'
        ? 'interrupted'
        : 'completed'
      : 'failed',
    recordingState: verification.playable ? 'ready' : 'error',
    lifecycleState: existing?.lifecycleState === 'trash' ? 'trash' : 'archive',
    startedAt: existing?.startedAt || nowIso,
    endedAt: existing?.endedAt || nowIso,
    archivedAt: existing?.archivedAt || nowIso,
    expiresToTrashAt:
      existing?.lifecycleState === 'trash'
        ? existing.expiresToTrashAt
        : existing?.exemptFromAutoDelete
        ? null
        : existing?.expiresToTrashAt || new Date(Date.now() + ARCHIVE_RETENTION_MS).toISOString(),
    trashedAt: existing?.trashedAt || null,
    purgeAt: existing?.purgeAt || null,
    exemptFromAutoDelete: Boolean(existing?.exemptFromAutoDelete),
    sha256: verification.sha256,
    integrityVerified: Boolean(verification.sha256 && verification.playable),
    playable: verification.playable,
    moovFastStart: verification.hasFastStart,
    audioCompatible: verification.audioCompatible,
    lastVerifiedAt: nowIso,
    networkInterrupted: Boolean(existing?.networkInterrupted),
    durationSec: verification.meta.durationSec || existing?.durationSec || 0,
    fileSizeBytes: verification.fileSizeBytes,
    resolution: verification.meta.resolution,
    width: verification.meta.width,
    height: verification.meta.height,
    fps: verification.meta.fps,
    vcodec: verification.meta.vcodec,
    acodec: verification.meta.acodec,
    audioSampleRate: verification.meta.audioSampleRate,
    format: 'mp4',
    sourceFormat: existing?.sourceFormat || 'hls',
    qualityRequested: existing?.qualityRequested || '1080p',
    qualityActual: formatQualityLabel(
      verification.meta.width,
      verification.meta.height,
      existing?.qualityActual || 'Orijinal'
    ),
    targetQualityNote: buildTargetQualityNote(
      existing?.qualityRequested || '1080p',
      verification.meta
    ),
    hasChatArchive: Boolean(existing?.hasChatArchive),
    chatNote: existing?.chatNote || null,
    errorMessage: verification.playable
      ? null
      : verification.issues[0] || 'Dosya onarılamadı.',
    warningMessage: repaired
      ? method === 'copy'
        ? 'MP4 kayıpsız olarak onarıldı ve doğrulandı.'
        : method === 'audio_aac'
        ? 'Video kayıpsız korundu, ses AAC-LC olarak senkronize edildi.'
        : 'Dosya kalite korunarak yeniden kodlanıp onarıldı.'
      : existing?.warningMessage || null,
    ...buildRecordUrls(id, hasThumb, Boolean(existing?.hasChatArchive)),
  };

  upsertRecordingRow(updated);
  return { ok: true, recording: updated, repaired, method };
}

let reconcileRunning = false;

/**
 * Full bi-directional Disk <-> SQLite sync & recovery pipeline.
 * Runs automatically on startup and on demand via POST /api/recordings/sync
 * so background recordings completed while the app was closed are never lost!
 */
export async function reconcileDiskNow(): Promise<{
  recoveredSegments: number;
  adoptedMp4s: number;
  verifiedRows: number;
}> {
  initializeRecordingsEngine();
  if (reconcileRunning) {
    return { recoveredSegments: 0, adoptedMp4s: 0, verifiedRows: 0 };
  }
  reconcileRunning = true;
  let recoveredSegments = 0;
  let adoptedMp4s = 0;
  let verifiedRows = 0;

  try {
    // 1) Recover orphaned .ts segments left behind if server crashed/restarted
    const segFiles = fs.readdirSync(SEGMENTS_DIR);
    const groups = new Map<string, string[]>();
    for (const f of segFiles) {
      const m = f.match(/^(rec_\d+_[a-z0-9]{6})_(\d+)\.ts$/);
      if (!m) continue;
      if (activeSessions.has(m[1])) continue;
      const list = groups.get(m[1]) || [];
      list.push(safeResolve(SEGMENTS_DIR, f));
      groups.set(m[1], list);
    }

    for (const [recId, segList] of groups.entries()) {
      segList.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      const existing = getRecordingRowById(recId);
      const mp4 = await remuxSegmentsToMp4(recId, segList);
      if (!mp4) continue;

      const res = await repairAndVerifyRecording(recId);
      if (res.ok && res.recording.playable) {
        upsertRecordingRow({
          ...res.recording,
          status: 'interrupted',
          networkInterrupted: true,
          warningMessage:
            existing?.warningMessage ||
            'Arka plan kesintisinden sonra yarım kalan kayıt kurtarıldı ve doğrulandı.',
        });
        recoveredSegments += 1;
        pushDbNotification(
          recId,
          res.recording.handle,
          'completed',
          res.recording.mode,
          `@${res.recording.handle} kurtarılan kaydı oynatmaya hazır.`
        );
      }
    }

    // 2) Adopt orphaned .mp4 files in FILES_DIR missing from SQLite
    const knownRows = new Map(getAllRecordingRows().map((x) => [x.record.id, x.record]));
    const mp4Files = fs.readdirSync(FILES_DIR);
    for (const f of mp4Files) {
      const m = f.match(/^(rec_\d+_[a-z0-9]{6})\.mp4$/);
      if (!m) continue;
      const recId = m[1];
      if (activeSessions.has(recId) || knownRows.has(recId)) continue;

      const mp4Path = safeResolve(FILES_DIR, f);
      if (getFileSizeSafe(mp4Path) < 4096) continue;

      const stat = fs.statSync(mp4Path);
      let verification = await verifyMp4Integrity(mp4Path);
      if (!verification.playable || !verification.hasFastStart) {
        const rep = await repairMp4File(mp4Path, {
          forceVideoReencode: !verification.videoCompatible,
        });
        if (rep.repaired) {
          verification = await verifyMp4Integrity(mp4Path);
        }
      }

      const thumbPath = safeResolve(THUMBS_DIR, `${recId}.jpg`);
      const hasThumb =
        getFileSizeSafe(thumbPath) > 500 || (await extractThumbnail(mp4Path, thumbPath));
      const tsMatch = recId.match(/^rec_(\d+)_/);
      const startedIso = tsMatch
        ? new Date(Number(tsMatch[1])).toISOString()
        : stat.birthtime.toISOString();
      const endedIso = stat.mtime.toISOString();
      const nowMs = Date.now();
      const archivedIso = new Date(nowMs).toISOString();

      const adopted: LiveRecordingRecord = {
        id: recId,
        handle: 'arsiv',
        nickname: 'Senkronize Kayıt',
        avatarProxyUrl: null,
        title: `Canlı Yayın Kaydı (${recId.slice(-6)})`,
        customTitle: null,
        roomId: null,
        liveUrl: 'https://www.tiktok.com',
        mode: 'auto',
        status: verification.playable ? 'completed' : 'failed',
        recordingState: verification.playable ? 'ready' : 'error',
        lifecycleState: 'archive',
        startedAt: startedIso,
        endedAt: endedIso,
        archivedAt: archivedIso,
        expiresToTrashAt: new Date(nowMs + ARCHIVE_RETENTION_MS).toISOString(),
        trashedAt: null,
        purgeAt: null,
        exemptFromAutoDelete: false,
        sha256: verification.sha256,
        integrityVerified: Boolean(verification.sha256 && verification.playable),
        playable: verification.playable,
        moovFastStart: verification.hasFastStart,
        audioCompatible: verification.audioCompatible,
        lastVerifiedAt: archivedIso,
        networkInterrupted: false,
        durationSec: verification.meta.durationSec,
        fileSizeBytes: verification.fileSizeBytes,
        resolution: verification.meta.resolution,
        width: verification.meta.width,
        height: verification.meta.height,
        fps: verification.meta.fps,
        vcodec: verification.meta.vcodec,
        acodec: verification.meta.acodec,
        audioSampleRate: verification.meta.audioSampleRate,
        format: 'mp4',
        sourceFormat: 'hls',
        qualityRequested: '1080p',
        qualityActual: formatQualityLabel(
          verification.meta.width,
          verification.meta.height,
          'Orijinal'
        ),
        targetQualityNote: buildTargetQualityNote('1080p', verification.meta),
        hasChatArchive: false,
        chatNote: null,
        errorMessage: verification.playable ? null : verification.issues[0] || 'Dosya doğrulanamadı.',
        warningMessage: 'Diskte bulunan tamamlanmış kayıt veritabanına otomatik senkronize edildi.',
        ...buildRecordUrls(recId, hasThumb, false),
      };

      upsertRecordingRow(adopted, { archiveWarned2h: false, trashWarned24h: false });
      adoptedMp4s += 1;
    }

    // 3) Re-verify any existing DB rows that are unverified, stuck in rec/processing/recovering, or missing thumbnails
    for (const { record: r } of getAllRecordingRows()) {
      if (activeSessions.has(r.id)) continue;
      const thumbMissing = getFileSizeSafe(safeResolve(THUMBS_DIR, `${r.id}.jpg`)) < 500;
      const needsCheck =
        !r.integrityVerified ||
        !r.playable ||
        !r.sha256 ||
        !r.moovFastStart ||
        r.recordingState !== 'ready' ||
        thumbMissing;
      if (!needsCheck) continue;

      const mp4Path = getRecordingFilePath(r.id, 'video');
      if (!mp4Path) continue;

      const check = await repairAndVerifyRecording(r.id);
      if (check.ok) verifiedRows += 1;
    }

    runLifecycleCleanupTick(true);
    return { recoveredSegments, adoptedMp4s, verifiedRows };
  } catch (err) {
    console.error('Disk reconciliation error:', err);
    return { recoveredSegments, adoptedMp4s, verifiedRows };
  } finally {
    reconcileRunning = false;
  }
}

export function initializeRecordingsEngine(): void {
  if (initialized) return;
  initialized = true;
  ensureDirs();
  initRecorderDb();

  // Remove DB rows ONLY if neither MP4 nor .ts recovery segments exist on disk
  for (const { record: r } of getAllRecordingRows()) {
    const hasMp4 = Boolean(getRecordingFilePath(r.id, 'video'));
    const hasSeg =
      !hasMp4 &&
      fs.readdirSync(SEGMENTS_DIR).some((f) => f.startsWith(`${r.id}_`) && f.endsWith('.ts'));
    if (
      (r.status === 'completed' || r.status === 'interrupted') &&
      !hasMp4 &&
      !hasSeg
    ) {
      deleteRecordingRow(r.id);
    }
  }

  runLifecycleCleanupTick(true);

  // Trigger non-blocking full Disk <-> SQLite sync & MP4 verification on startup
  setTimeout(() => {
    void reconcileDiskNow();
  }, 800);

  // Background auto-record scheduler (every 30s, continues even when browser tab is closed!)
  if (!schedulerTimer) {
    schedulerTimer = setInterval(() => {
      void runAutoRecordTick();
    }, 30000);
  }

  // Background lifecycle cleanup (24h archive -> 15d trash -> permanent delete every 60s)
  if (!cleanupTimer) {
    cleanupTimer = setInterval(() => {
      runLifecycleCleanupTick(true);
    }, 60000);
  }
}
