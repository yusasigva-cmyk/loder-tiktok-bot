import type { LiveRecordingRecord } from '../types.ts';

const DOWNLOADED_KEY = 'tiktok_downloaded_recordings_v1';

export interface DownloadedRecordMeta {
  id: string;
  downloadedAt: string;
  sizeBytes: number;
  sha256: string | null;
}

export function loadDownloadedRecordingMap(): Record<string, DownloadedRecordMeta> {
  try {
    const raw = localStorage.getItem(DOWNLOADED_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, DownloadedRecordMeta>;
  } catch {
    return {};
  }
}

export function markRecordingDownloaded(meta: DownloadedRecordMeta): void {
  try {
    const map = loadDownloadedRecordingMap();
    map[meta.id] = meta;
    // Keep at most 300 entries
    const keys = Object.keys(map);
    if (keys.length > 300) {
      keys
        .sort((a, b) => new Date(map[a].downloadedAt).getTime() - new Date(map[b].downloadedAt).getTime())
        .slice(0, keys.length - 300)
        .forEach((k) => delete map[k]);
    }
    localStorage.setItem(DOWNLOADED_KEY, JSON.stringify(map));
  } catch {
    // ignore quota errors
  }
}

export function isRecordingDownloaded(id: string): DownloadedRecordMeta | null {
  const map = loadDownloadedRecordingMap();
  return map[id] ?? null;
}

/**
 * Single source of truth: strictly gates Play and Download buttons
 * until the MP4 file is finalized, integrity-verified, and actually playable.
 */
export function isRecordingReady(rec: LiveRecordingRecord): boolean {
  if (!rec) return false;
  if (rec.lifecycleState === 'active') return false;
  return (
    rec.recordingState === 'ready' &&
    rec.playable === true &&
    rec.fileSizeBytes > 4096
  );
}
