import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Clock,
  Download,
  Edit3,
  FileText,
  Film,
  HardDrive,
  Layers,
  Loader2,
  Pause,
  Play,
  PlayCircle,
  RefreshCw,
  RotateCcw,
  Search,
  Share2,
  ShieldCheck,
  Square,
  Trash2,
  Users,
  Wrench,
} from 'lucide-react';
import type { LiveRecordingRecord, RecordingStage, StorageStatusInfo } from '../types.ts';
import {
  isRecordingReady,
  loadDownloadedRecordingMap,
} from '../utils/downloadedTracker.ts';
import { apiUrl } from '../utils/api.ts';
import { formatTurkishDate } from '../utils/format.ts';
import { formatBytes, formatDuration } from '../utils/storage.ts';
import { RecordingPlayerModal } from './RecordingPlayerModal.tsx';

type ArchiveSort = 'newest' | 'oldest' | 'largest' | 'longest';
type SectionMode = 'archive' | 'trash' | 'both';

interface RecordingsArchiveViewProps {
  section?: SectionMode;
  recordings: LiveRecordingRecord[];
  trash?: LiveRecordingRecord[];
  activeRecordings: LiveRecordingRecord[];
  storage: StorageStatusInfo | null;
  isLoading: boolean;
  onRefresh: () => void;
  onPauseActive: (id: string) => void;
  onResumeActive: (id: string) => void;
  onStopActive: (id: string) => void;
  onOpenDownload: (rec: LiveRecordingRecord) => void;
  onRename: (id: string, title: string) => void;
  onToggleExempt?: (id: string, nextExempt: boolean) => void;
  onMoveToTrash?: (id: string) => void;
  onRestoreFromTrash?: (id: string) => void;
  onDelete: (id: string) => void; // Permanent delete
  onRepair?: (id: string) => Promise<void> | void;
  onContinuePart?: (id: string) => Promise<void> | void;
  onMergeParts?: (opts: {
    groupId?: string;
    recordingIds?: string[];
    customTitle?: string;
    deleteSources?: boolean;
  }) => Promise<void> | void;
  onSync?: () => void;
  onToast: (msg: string) => void;
}

const STAGE_META: Record<
  RecordingStage,
  { label: string; badgeClass: string; spin?: boolean }
> = {
  rec: { label: 'REC', badgeClass: 'bg-[#EF4444] text-white' },
  processing: { label: 'İŞLENİYOR', badgeClass: 'bg-amber-500/25 text-amber-200 border border-amber-500/40', spin: true },
  verifying: { label: 'DOĞRULANIYOR', badgeClass: 'bg-[#38BDF8]/20 text-[#7DD3FC] border border-[#38BDF8]/40', spin: true },
  ready: { label: 'HAZIR', badgeClass: 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40' },
  error: { label: 'HATA', badgeClass: 'bg-[#EF4444]/25 text-[#FCA5A5] border border-[#EF4444]/45' },
  recovering: { label: 'KURTARILIYOR', badgeClass: 'bg-[#A855F7]/25 text-[#E9D5FF] border border-[#A855F7]/45', spin: true },
};

function formatTimeRange(startIso: string, endIso: string | null): string {
  try {
    const fmt = new Intl.DateTimeFormat('tr-TR', { hour: '2-digit', minute: '2-digit' });
    const start = fmt.format(new Date(startIso));
    const end = endIso ? fmt.format(new Date(endIso)) : '…';
    return `${start} – ${end}`;
  } catch {
    return '';
  }
}

function formatClockOffset(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
}

function formatBitrateMbps(bps: number | null): string | null {
  if (!bps || bps <= 0) return null;
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(1)} Mbps`;
  return `${Math.round(bps / 1000)} kbps`;
}

function formatRemaining(targetIso: string | null, nowMs: number): {
  label: string;
  urgent: boolean;
  expired: boolean;
} {
  if (!targetIso) return { label: '', urgent: false, expired: false };
  const targetMs = new Date(targetIso).getTime();
  if (!Number.isFinite(targetMs)) return { label: '', urgent: false, expired: false };
  const diff = targetMs - nowMs;
  if (diff <= 0) return { label: 'Süre doldu (işleniyor)', urgent: true, expired: true };

  const totalMin = Math.floor(diff / 60000);
  const days = Math.floor(totalMin / (60 * 24));
  const hours = Math.floor((totalMin % (60 * 24)) / 60);
  const mins = totalMin % 60;

  if (days >= 1) {
    return {
      label: `${days} gün ${hours} sa kaldı`,
      urgent: days < 2,
      expired: false,
    };
  }
  if (hours >= 1) {
    return {
      label: `${hours} sa ${mins} dk kaldı`,
      urgent: hours < 2,
      expired: false,
    };
  }
  return {
    label: `${Math.max(1, mins)} dk kaldı`,
    urgent: true,
    expired: false,
  };
}

export function RecordingsArchiveView({
  section = 'both',
  recordings,
  trash = [],
  activeRecordings,
  storage,
  isLoading,
  onRefresh,
  onPauseActive,
  onResumeActive,
  onStopActive,
  onOpenDownload,
  onRename,
  onToggleExempt,
  onMoveToTrash,
  onRestoreFromTrash,
  onDelete,
  onRepair,
  onContinuePart,
  onMergeParts,
  onSync,
  onToast,
}: RecordingsArchiveViewProps) {
  const [innerTab, setInnerTab] = useState<'archive' | 'trash'>(
    section === 'trash' ? 'trash' : 'archive'
  );
  const [archiveMode, setArchiveMode] = useState<'list' | 'creators'>('list');
  const [search, setSearch] = useState('');
  const [creatorFilter, setCreatorFilter] = useState('all');
  const [sortBy, setSortBy] = useState<ArchiveSort>('newest');
  const [playingRecId, setPlayingRecId] = useState<string | null>(null);
  const [repairingId, setRepairingId] = useState<string | null>(null);
  const [continuingId, setContinuingId] = useState<string | null>(null);
  const [mergingGroupId, setMergingGroupId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [confirmPurgeId, setConfirmPurgeId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [downloadedMap, setDownloadedMap] = useState(() => loadDownloadedRecordingMap());

  const activeView: 'archive' | 'trash' = section === 'both' ? innerTab : section;

  // Keep countdown labels and downloaded badges fresh
  useEffect(() => {
    const id = window.setInterval(() => {
      setNowMs(Date.now());
      setDownloadedMap(loadDownloadedRecordingMap());
    }, 15000);
    return () => window.clearInterval(id);
  }, []);

  const playingRec = useMemo(
    () =>
      playingRecId
        ? [...recordings, ...trash].find((r) => r.id === playingRecId) || null
        : null,
    [playingRecId, recordings, trash]
  );

  const handleRepairClick = async (id: string) => {
    if (!onRepair) return;
    setRepairingId(id);
    try {
      await onRepair(id);
    } finally {
      setRepairingId(null);
    }
  };

  const handleContinueClick = async (id: string) => {
    if (!onContinuePart) return;
    setContinuingId(id);
    try {
      await onContinuePart(id);
    } finally {
      setContinuingId(null);
    }
  };

  const handleMergeGroupClick = async (groupId: string, ids: string[]) => {
    if (!onMergeParts) return;
    setMergingGroupId(groupId);
    try {
      await onMergeParts({ groupId, recordingIds: ids });
    } finally {
      setMergingGroupId(null);
    }
  };

  const currentList = activeView === 'trash' ? trash : recordings;

  // Group multi-part broadcast sessions (2+ non-merged parts sharing sessionGroupId)
  const multiPartSessions = useMemo(() => {
    if (activeView !== 'archive') return [];
    const map = new Map<string, LiveRecordingRecord[]>();
    for (const r of recordings) {
      if (r.isMerged) continue;
      const gId = r.sessionGroupId || r.id;
      const arr = map.get(gId) || [];
      arr.push(r);
      map.set(gId, arr);
    }
    return Array.from(map.entries())
      .filter(([, parts]) => parts.length >= 2)
      .map(([groupId, parts]) => {
        const ordered = [...parts].sort((a, b) => {
          if ((a.partNumber || 1) !== (b.partNumber || 1)) return (a.partNumber || 1) - (b.partNumber || 1);
          return new Date(a.startedAt).getTime() - new Date(b.startedAt).getTime();
        });
        let cursor = 0;
        const timeline = ordered.map((p, idx) => {
          const startOff = cursor;
          cursor += Math.max(0, p.durationSec || 0);
          return {
            rec: p,
            label: `Part ${p.partNumber || idx + 1}`,
            range: `${formatClockOffset(startOff)} – ${formatClockOffset(cursor)}`,
          };
        });
        const totalSec = cursor;
        const totalBytes = ordered.reduce((s, p) => s + (p.fileSizeBytes || 0), 0);
        return {
          groupId,
          handle: ordered[0].handle,
          nickname: ordered[0].nickname,
          avatarProxyUrl: ordered[0].avatarProxyUrl,
          parts: ordered,
          timeline,
          totalSec,
          totalBytes,
          allReady: ordered.every((p) => isRecordingReady(p)),
        };
      });
  }, [activeView, recordings]);

  // Creator-based archive folders
  const creatorArchives = useMemo(() => {
    const map = new Map<
      string,
      {
        handle: string;
        nickname: string;
        avatarProxyUrl: string | null;
        count: number;
        totalDurationSec: number;
        totalBytes: number;
        bestResolution: string | null;
        bestAudio: string | null;
        latestAt: string;
      }
    >();
    for (const r of currentList) {
      const key = r.handle.toLowerCase();
      const prev = map.get(key);
      const resArea = (r.width || 0) * (r.height || 0);
      const prevArea = (() => {
        if (!prev?.bestResolution) return 0;
        const m = prev.bestResolution.match(/^(\d+)x(\d+)$/i);
        return m ? Number(m[1]) * Number(m[2]) : 0;
      })();
      const audioLabel = r.audioSampleRate
        ? `${(r.acodec || 'AAC').toUpperCase()} ${Math.round(r.audioSampleRate / 1000)}kHz${r.audioBitrate ? ` · ${Math.round(r.audioBitrate / 1000)} kbps` : ''}`
        : null;
      if (!prev) {
        map.set(key, {
          handle: r.handle,
          nickname: r.nickname,
          avatarProxyUrl: r.avatarProxyUrl,
          count: 1,
          totalDurationSec: r.durationSec || 0,
          totalBytes: r.fileSizeBytes || 0,
          bestResolution: r.resolution || null,
          bestAudio: audioLabel,
          latestAt: r.startedAt,
        });
      } else {
        prev.count += 1;
        prev.totalDurationSec += r.durationSec || 0;
        prev.totalBytes += r.fileSizeBytes || 0;
        if (resArea > prevArea && r.resolution) prev.bestResolution = r.resolution;
        if (!prev.bestAudio && audioLabel) prev.bestAudio = audioLabel;
        if (new Date(r.startedAt).getTime() > new Date(prev.latestAt).getTime()) {
          prev.latestAt = r.startedAt;
          if (r.avatarProxyUrl) prev.avatarProxyUrl = r.avatarProxyUrl;
        }
      }
    }
    return Array.from(map.values()).sort(
      (a, b) => new Date(b.latestAt).getTime() - new Date(a.latestAt).getTime()
    );
  }, [currentList]);

  const creators = useMemo(() => {
    const s = new Set<string>();
    currentList.forEach((r) => s.add(r.handle));
    return Array.from(s).sort((a, b) => a.localeCompare(b));
  }, [currentList]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list = currentList.filter((r) => {
      if (creatorFilter !== 'all' && r.handle !== creatorFilter) return false;
      if (!q) return true;
      return (
        r.handle.toLowerCase().includes(q) ||
        r.nickname.toLowerCase().includes(q) ||
        (r.customTitle || '').toLowerCase().includes(q) ||
        r.title.toLowerCase().includes(q)
      );
    });

    list = [...list];
    switch (sortBy) {
      case 'oldest':
        list.sort((a, b) => new Date(a.startedAt).getTime() - new Date(b.startedAt).getTime());
        break;
      case 'largest':
        list.sort((a, b) => b.fileSizeBytes - a.fileSizeBytes);
        break;
      case 'longest':
        list.sort((a, b) => b.durationSec - a.durationSec);
        break;
      case 'newest':
      default:
        list.sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());
        break;
    }
    return list;
  }, [currentList, search, creatorFilter, sortBy]);

  const handleShare = async (rec: LiveRecordingRecord) => {
    const resolved = apiUrl(rec.downloadUrl);
    const shareUrl = /^https?:\/\//i.test(resolved) ? resolved : `${window.location.origin}${resolved}`;
    try {
      if (typeof navigator.share === 'function') {
        await navigator.share({
          title: rec.customTitle || rec.title,
          text: `@${rec.handle} canlı yayın kaydı (${rec.qualityActual || 'MP4'})`,
          url: shareUrl,
        });
        return;
      }
    } catch {
      // fall back to clipboard copy
    }
    try {
      await navigator.clipboard.writeText(shareUrl);
      onToast('Kayıt indirme bağlantısı kopyalandı.');
    } catch {
      onToast('Bağlantı kopyalanamadı.');
    }
  };

  return (
    <div className="space-y-5">
      {/* Sub-tabs when rendered in combined mode (e.g. ProfileLibraryView) */}
      {section === 'both' && (
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setInnerTab('archive');
              setCreatorFilter('all');
            }}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold transition-colors ${
              activeView === 'archive'
                ? 'border-[#38BDF8]/55 bg-[#38BDF8]/15 text-white'
                : 'border-white/[0.08] bg-[#0C0C11] text-zinc-400 hover:text-white'
            }`}
          >
            <Archive className="h-3.5 w-3.5 text-[#38BDF8]" />
            Tamamlanan Kayıtlar ({recordings.length})
          </button>
          <button
            type="button"
            onClick={() => {
              setInnerTab('trash');
              setCreatorFilter('all');
            }}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold transition-colors ${
              activeView === 'trash'
                ? 'border-[#EC4899]/55 bg-[#EC4899]/15 text-white'
                : 'border-white/[0.08] bg-[#0C0C11] text-zinc-400 hover:text-white'
            }`}
          >
            <Trash2 className="h-3.5 w-3.5 text-[#F472B6]" />
            Çöp Kutusu ({trash.length})
          </button>
        </div>
      )}

      {/* Storage Overview Banner */}
      {storage && (
        <div className="rounded-2xl border border-white/[0.08] bg-[#0C0C11] p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-white">
              <HardDrive className="h-4 w-4 text-[#A855F7]" />
              <span>
                Depolama: {formatBytes(storage.usedBytes)} / {formatBytes(storage.maxBytes)}
              </span>
              <span className="font-mono-tabular text-zinc-400">(%{storage.usagePct})</span>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono-tabular text-zinc-400">
              <span>Arşiv: {formatBytes(storage.archiveBytes)}</span>
              <span>Çöp: {formatBytes(storage.trashBytes)}</span>
              {storage.freeDiskBytes !== null && (
                <span>Disk Boş: {formatBytes(storage.freeDiskBytes)}</span>
              )}
              {onSync && (
                <button
                  type="button"
                  onClick={onSync}
                  disabled={isLoading}
                  title="Diskteki kayıtları veritabanıyla eşitle ve kurtar"
                  className="inline-flex items-center gap-1 rounded-lg border border-[#A855F7]/40 bg-[#A855F7]/15 px-2.5 py-1 text-[#E9D5FF] hover:bg-[#A855F7]/25 disabled:opacity-50"
                >
                  <Wrench className="h-3 w-3" />
                  Eşitle / Kurtar
                </button>
              )}
              <button
                type="button"
                onClick={onRefresh}
                disabled={isLoading}
                className="inline-flex items-center gap-1 rounded-lg border border-white/10 px-2 py-1 text-zinc-200 hover:border-[#38BDF8]/50 disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${isLoading ? 'animate-spin' : ''}`} />
                Yenile
              </button>
            </div>
          </div>

          <div className="h-2 w-full overflow-hidden rounded-full bg-white/[0.07]">
            <div
              className={`h-full rounded-full transition-all duration-300 ${
                storage.usagePct >= 85
                  ? 'bg-[#EF4444]'
                  : 'bg-gradient-to-r from-[#A855F7] via-[#38BDF8] to-[#EC4899]'
              }`}
              style={{ width: `${Math.max(2, storage.usagePct)}%` }}
            />
          </div>

          <p className="text-[11px] text-zinc-400">
            {activeView === 'trash'
              ? 'Çöp kutusundaki kayıtlar 15 gün saklanır; süre dolunca diskten ve SQLite veritabanından otomatik ve kalıcı olarak silinir. İndirdiğiniz yerel kopyalar etkilenmez.'
              : 'Tamamlanan kayıtlar 24 saat ana arşivde tutulur, ardından otomatik olarak Çöp Kutusu’na (15 gün) taşınır. İsterseniz “Kalıcı Tut” ile otomatik silmeden muaf tutabilirsiniz.'}
          </p>

          {storage.warning && (
            <p className="flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-200">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              {storage.warning}
            </p>
          )}
        </div>
      )}

      {/* Active Ongoing Recordings Strip (shown inside Archive) */}
      {activeView === 'archive' && activeRecordings.length > 0 && (
        <section className="space-y-2.5">
          <h3 className="text-xs font-bold uppercase tracking-wider text-[#FCA5A5] flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-[#EF4444] animate-pulse" />
            Devam Eden Kayıtlar ({activeRecordings.length})
          </h3>
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {activeRecordings.map((rec) => (
              <div
                key={rec.id}
                className="flex items-center justify-between gap-3 rounded-2xl border border-[#EF4444]/55 bg-[#19080C] p-3.5"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="rounded bg-[#EF4444] px-1.5 py-[1px] text-[10px] font-bold text-white uppercase">
                      {rec.status === 'paused' ? 'DURAKLATILDI' : 'REC'}
                    </span>
                    <span className="rounded bg-white/10 px-1.5 py-[1px] text-[10px] font-semibold text-zinc-200 uppercase">
                      {rec.mode === 'auto' ? 'OTOMATİK' : 'MANUEL'}
                    </span>
                    <span className="font-mono-tabular text-xs font-bold text-white truncate">
                      @{rec.handle}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] font-mono-tabular text-zinc-300">
                    Süre: {formatDuration(rec.durationSec)} · Boyut: {formatBytes(rec.fileSizeBytes)}
                    {rec.chunkCount > 1 ? ` · ${rec.chunkCount} parça` : ''}
                    {rec.partNumber > 1 ? ` · Part ${rec.partNumber}` : ''}
                  </p>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      rec.status === 'paused' ? onResumeActive(rec.id) : onPauseActive(rec.id)
                    }
                    aria-label={rec.status === 'paused' ? 'Devam et' : 'Duraklat'}
                    className="rounded-lg border border-white/15 bg-white/10 p-2 text-white hover:bg-white/20"
                  >
                    {rec.status === 'paused' ? (
                      <Play className="h-3.5 w-3.5 fill-current" />
                    ) : (
                      <Pause className="h-3.5 w-3.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => onStopActive(rec.id)}
                    aria-label="Kaydı durdur"
                    className="inline-flex items-center gap-1 rounded-lg bg-[#EF4444] px-2.5 py-2 text-xs font-bold text-white hover:bg-[#DC2626]"
                  >
                    <Square className="h-3 w-3 fill-current" />
                    Durdur
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Multi-part Broadcast Sessions (Resume & Merge Timeline) */}
      {activeView === 'archive' && multiPartSessions.length > 0 && (
        <section className="space-y-2.5">
          <h3 className="text-xs font-bold uppercase tracking-wider text-[#7DD3FC] flex items-center gap-1.5">
            <Layers className="h-3.5 w-3.5 text-[#38BDF8]" />
            Çok Parçalı Yayın Oturumları ({multiPartSessions.length})
          </h3>
          <div className="space-y-2.5">
            {multiPartSessions.map((sess) => {
              const isMerging = mergingGroupId === sess.groupId;
              return (
                <div
                  key={sess.groupId}
                  className="rounded-2xl border border-[#38BDF8]/35 bg-[#0A131C] p-3.5 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      {sess.avatarProxyUrl && (
                        <img
                          src={apiUrl(sess.avatarProxyUrl)}
                          alt=""
                          referrerPolicy="no-referrer"
                          className="h-6 w-6 rounded-full object-cover border border-white/15 shrink-0"
                        />
                      )}
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-white truncate">
                          @{sess.handle} · {sess.parts.length} Parça
                        </p>
                        <p className="text-[11px] font-mono-tabular text-[#7DD3FC]">
                          Toplam: {formatDuration(sess.totalSec)} · {formatBytes(sess.totalBytes)}
                        </p>
                      </div>
                    </div>
                    {onMergeParts && (
                      <button
                        type="button"
                        disabled={!sess.allReady || isMerging}
                        onClick={() =>
                          void handleMergeGroupClick(
                            sess.groupId,
                            sess.parts.map((p) => p.id)
                          )
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#38BDF8]/25 border border-[#38BDF8]/55 px-3 py-1.5 text-[11px] font-bold text-[#E0F2FE] hover:bg-[#38BDF8]/35 disabled:opacity-50"
                      >
                        {isMerging ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Layers className="h-3.5 w-3.5" />
                        )}
                        {isMerging ? 'Birleştiriliyor…' : 'Parçaları Birleştir (MP4)'}
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5 text-[10px] font-mono-tabular">
                    {sess.timeline.map((t) => (
                      <button
                        key={t.rec.id}
                        type="button"
                        onClick={() => isRecordingReady(t.rec) && setPlayingRecId(t.rec.id)}
                        className="rounded-lg border border-white/10 bg-black/40 px-2 py-1 text-zinc-200 hover:border-[#38BDF8]/60"
                      >
                        <span className="font-bold text-[#7DD3FC]">{t.label}</span>: {t.range} ({formatDuration(t.rec.durationSec)})
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Archive View Switch (List vs Per-Creator Folders) + Filters & Search */}
      {currentList.length > 0 && (
        <div className="space-y-2.5">
          {activeView === 'archive' && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setArchiveMode('list')}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition-colors ${
                  archiveMode === 'list'
                    ? 'border-[#38BDF8]/55 bg-[#38BDF8]/15 text-white'
                    : 'border-white/10 bg-[#0C0C11] text-zinc-400 hover:text-white'
                }`}
              >
                <Film className="h-3.5 w-3.5" />
                Tüm Kayıtlar ({recordings.length})
              </button>
              <button
                type="button"
                onClick={() => setArchiveMode('creators')}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition-colors ${
                  archiveMode === 'creators'
                    ? 'border-[#A855F7]/55 bg-[#A855F7]/15 text-white'
                    : 'border-white/10 bg-[#0C0C11] text-zinc-400 hover:text-white'
                }`}
              >
                <Users className="h-3.5 w-3.5" />
                Yayıncıya Göre ({creatorArchives.length})
              </button>
            </div>
          )}
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-zinc-500" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                activeView === 'trash'
                  ? 'Çöp kutusunda ara…'
                  : 'Kayıtlarda ara (@kullanıcı veya başlık)…'
              }
              aria-label="Kayıtlarda ara"
              className="w-full rounded-xl border border-white/[0.1] bg-[#0C0C11] py-2 pl-9 pr-3 text-xs sm:text-sm text-white placeholder-zinc-500 focus:border-[#38BDF8] focus:outline-none"
            />
          </div>

          <select
            value={creatorFilter}
            onChange={(e) => setCreatorFilter(e.target.value)}
            aria-label="Yayıncıya göre filtrele"
            className="rounded-xl border border-white/[0.1] bg-[#0C0C11] px-3 py-2 text-xs text-white focus:border-[#38BDF8] focus:outline-none"
          >
            <option value="all">Tüm Yayıncılar</option>
            {creators.map((c) => (
              <option key={c} value={c}>
                @{c}
              </option>
            ))}
          </select>

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as ArchiveSort)}
            aria-label="Sıralama"
            className="rounded-xl border border-white/[0.1] bg-[#0C0C11] px-3 py-2 text-xs text-white focus:border-[#38BDF8] focus:outline-none"
          >
            <option value="newest">En Yeni</option>
            <option value="oldest">En Eski</option>
            <option value="largest">En Büyük Dosya</option>
            <option value="longest">En Uzun Süre</option>
          </select>
        </div>
        </div>
      )}

      {/* Per-Creator Archive Folders */}
      {activeView === 'archive' && archiveMode === 'creators' && creatorArchives.length > 0 ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {creatorArchives.map((c) => (
            <button
              key={c.handle}
              type="button"
              onClick={() => {
                setCreatorFilter(c.handle);
                setArchiveMode('list');
              }}
              className="flex items-start gap-3 rounded-2xl border border-white/[0.08] bg-[#0C0C11] p-4 text-left transition-colors hover:border-[#A855F7]/50"
            >
              {c.avatarProxyUrl ? (
                <img
                  src={apiUrl(c.avatarProxyUrl)}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="h-11 w-11 rounded-full object-cover border border-white/15 shrink-0"
                />
              ) : (
                <div className="flex h-11 w-11 items-center justify-center rounded-full bg-white/10 text-zinc-400 shrink-0">
                  <Users className="h-5 w-5" />
                </div>
              )}
              <div className="min-w-0 flex-1 space-y-1">
                <p className="font-display text-sm font-bold text-white truncate">{c.nickname}</p>
                <p className="text-xs font-mono-tabular text-[#38BDF8] truncate">@{c.handle}</p>
                <p className="text-[11px] font-mono-tabular text-zinc-300">
                  {c.count} kayıt · {formatDuration(c.totalDurationSec)} · {formatBytes(c.totalBytes)}
                </p>
                <div className="flex flex-wrap gap-1 pt-0.5 text-[10px] font-mono-tabular text-zinc-400">
                  {c.bestResolution && (
                    <span className="rounded bg-white/[0.07] px-1.5 py-0.5">{c.bestResolution}</span>
                  )}
                  {c.bestAudio && (
                    <span className="rounded bg-white/[0.07] px-1.5 py-0.5">{c.bestAudio}</span>
                  )}
                </div>
              </div>
            </button>
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="mx-auto max-w-md rounded-2xl border border-white/[0.08] bg-[#0C0C11] p-10 text-center">
          {activeView === 'trash' ? (
            <Trash2 className="mx-auto h-8 w-8 text-zinc-500" />
          ) : (
            <Film className="mx-auto h-8 w-8 text-zinc-500" />
          )}
          <h3 className="mt-3 font-display text-base font-semibold text-white">
            {activeView === 'trash'
              ? 'Çöp kutusu boş'
              : currentList.length === 0
              ? 'Henüz tamamlanan kayıt yok'
              : 'Filtreye uyan kayıt bulunamadı'}
          </h3>
          <p className="mt-1.5 text-xs sm:text-sm text-zinc-400">
            {activeView === 'trash'
              ? '24 saati dolduran veya silinen kayıtlar 15 gün boyunca burada saklanır ve geri yüklenebilir.'
              : 'Otomatik kayıt açık favori yayıncılar canlı yayına geçtiğinde veya manuel REC kullandığınızda kayıtlar otomatik olarak buraya gelir.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
          {filtered.map((rec) => {
            const canPlay = isRecordingReady(rec);
            const stageKey: RecordingStage = rec.recordingState || (canPlay ? 'ready' : 'error');
            const stageMeta = STAGE_META[stageKey] || STAGE_META.error;
            const isBusyStage = stageKey === 'processing' || stageKey === 'verifying' || stageKey === 'recovering';
            const alreadyDownloaded = Boolean(downloadedMap[rec.id]);
            const displayTitle = rec.customTitle || rec.title || `@${rec.handle} Canlı Yayını`;
            const remaining =
              activeView === 'trash'
                ? formatRemaining(rec.purgeAt, nowMs)
                : rec.exemptFromAutoDelete
                ? { label: 'Kalıcı (Muaf)', urgent: false, expired: false }
                : formatRemaining(rec.expiresToTrashAt, nowMs);

            return (
              <article
                key={rec.id}
                className={`flex flex-col gap-3 rounded-2xl border bg-[#0C0C11] p-3.5 transition-colors ${
                  activeView === 'trash'
                    ? 'border-[#EC4899]/25 hover:border-[#EC4899]/50'
                    : stageKey === 'error'
                    ? 'border-[#EF4444]/40 hover:border-[#EF4444]/65'
                    : 'border-white/[0.08] hover:border-white/[0.16]'
                }`}
              >
                <div className="flex gap-3">
                  {/* Thumbnail preview */}
                  <button
                    type="button"
                    disabled={!canPlay}
                    onClick={() => canPlay && setPlayingRecId(rec.id)}
                    className="relative h-32 w-20 shrink-0 overflow-hidden rounded-xl bg-black border border-white/10 group disabled:cursor-not-allowed disabled:opacity-75"
                  >
                    {rec.thumbUrl ? (
                      <img
                        src={apiUrl(rec.thumbUrl)}
                        alt={displayTitle}
                        className="h-full w-full object-cover group-hover:scale-105 transition-transform"
                      />
                    ) : (
                      <div className="flex h-full items-center justify-center text-zinc-600">
                        <Film className="h-6 w-6" />
                      </div>
                    )}
                    {canPlay ? (
                      <span className="absolute inset-0 flex items-center justify-center bg-black/35 group-hover:bg-black/50 transition-colors">
                        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-black/75 border border-white/25 text-white">
                          <Play className="h-4 w-4 fill-current" />
                        </span>
                      </span>
                    ) : isBusyStage ? (
                      <span className="absolute inset-0 flex items-center justify-center bg-black/55">
                        <Loader2 className="h-5 w-5 text-[#38BDF8] animate-spin" />
                      </span>
                    ) : null}
                    <span
                      className={`absolute top-1 left-1 rounded px-1 py-[1px] text-[9px] font-bold text-white uppercase ${
                        rec.mode === 'auto' ? 'bg-[#A855F7]/90' : 'bg-[#EF4444]/90'
                      }`}
                    >
                      {rec.mode === 'auto' ? 'AUTO' : 'MANUEL'}
                    </span>
                  </button>

                  {/* Metadata */}
                  <div className="min-w-0 flex-1 space-y-1.5">
                    {editingId === rec.id ? (
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={editingTitle}
                          onChange={(e) => setEditingTitle(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              onRename(rec.id, editingTitle);
                              setEditingId(null);
                            } else if (e.key === 'Escape') {
                              setEditingId(null);
                            }
                          }}
                          autoFocus
                          className="min-w-0 flex-1 rounded-lg border border-[#38BDF8] bg-[#14141E] px-2 py-1 text-xs text-white focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            onRename(rec.id, editingTitle);
                            setEditingId(null);
                          }}
                          className="rounded-lg bg-[#38BDF8] px-2 py-1 text-[11px] font-bold text-black"
                        >
                          Kaydet
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          {rec.avatarProxyUrl && (
                            <img
                              src={apiUrl(rec.avatarProxyUrl)}
                              alt=""
                              referrerPolicy="no-referrer"
                              className="h-5 w-5 rounded-full object-cover shrink-0 border border-white/15"
                            />
                          )}
                          <h4 className="font-display text-sm font-bold text-white line-clamp-1">
                            {displayTitle}
                          </h4>
                        </div>
                        {activeView === 'archive' && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(rec.id);
                              setEditingTitle(displayTitle);
                            }}
                            aria-label="Yeniden adlandır"
                            className="shrink-0 text-zinc-500 hover:text-white"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    )}

                    <p className="text-xs font-mono-tabular text-[#38BDF8] truncate">
                      @{rec.handle} · {formatTurkishDate(rec.startedAt)}
                    </p>
                    <p className="text-[11px] font-mono-tabular text-zinc-400">
                      {formatTimeRange(rec.startedAt, rec.endedAt)} · {formatDuration(rec.durationSec)} ·{' '}
                      {formatBytes(rec.fileSizeBytes)}
                    </p>

                    {/* Explicit 6-state badge + real ffprobe verified quality + duplicate badge + countdown */}
                    <div className="flex flex-wrap items-center gap-1 pt-0.5 text-[10px] font-mono-tabular">
                      <span
                        className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-bold uppercase ${stageMeta.badgeClass}`}
                      >
                        {stageMeta.spin && <Loader2 className="h-2.5 w-2.5 animate-spin" />}
                        {stageMeta.label}
                      </span>
                      {rec.isMerged && (
                        <span className="rounded bg-[#38BDF8]/20 border border-[#38BDF8]/40 px-1.5 py-0.5 font-bold text-[#7DD3FC]">
                          BİRLEŞİK ({rec.mergedFromIds.length || rec.chunkCount})
                        </span>
                      )}
                      {!rec.isMerged && rec.partNumber > 1 && (
                        <span className="rounded bg-[#A855F7]/20 border border-[#A855F7]/40 px-1.5 py-0.5 font-bold text-[#E9D5FF]">
                          Part {rec.partNumber}
                        </span>
                      )}
                      {rec.resolution && (
                        <span className="rounded bg-white/[0.08] px-1.5 py-0.5 text-zinc-200">
                          {rec.resolution}
                        </span>
                      )}
                      {rec.fps && (
                        <span className="rounded bg-white/[0.08] px-1.5 py-0.5 text-zinc-200">
                          {rec.fps} FPS
                        </span>
                      )}
                      {formatBitrateMbps(rec.videoBitrate) && (
                        <span className="rounded bg-white/[0.08] px-1.5 py-0.5 text-zinc-300">
                          {formatBitrateMbps(rec.videoBitrate)}
                        </span>
                      )}
                      {rec.audioSampleRate && (
                        <span className="rounded bg-white/[0.08] px-1.5 py-0.5 text-zinc-300">
                          {(rec.acodec || 'AAC').toUpperCase()} {Math.round(rec.audioSampleRate / 1000)}kHz
                          {rec.audioBitrate ? ` · ${Math.round(rec.audioBitrate / 1000)} kbps` : ''}
                        </span>
                      )}
                      {alreadyDownloaded && (
                        <span className="inline-flex items-center gap-0.5 rounded bg-[#38BDF8]/15 px-1.5 py-0.5 text-[#7DD3FC]">
                          <CheckCircle2 className="h-3 w-3" />
                          Daha önce indirildi
                        </span>
                      )}
                      {remaining.label && (
                        <span
                          className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-semibold ${
                            rec.exemptFromAutoDelete && activeView === 'archive'
                              ? 'bg-[#38BDF8]/15 text-[#7DD3FC]'
                              : remaining.urgent
                              ? 'bg-[#EF4444]/20 text-[#FCA5A5]'
                              : 'bg-amber-500/15 text-amber-200'
                          }`}
                        >
                          <Clock className="h-3 w-3" />
                          {remaining.label}
                        </span>
                      )}
                    </div>

                    {rec.targetQualityNote && (
                      <p className="text-[10px] text-zinc-400 leading-snug">
                        {rec.targetQualityNote}
                      </p>
                    )}

                    {rec.warningMessage && (
                      <p className="text-[10px] text-amber-300 line-clamp-2">{rec.warningMessage}</p>
                    )}
                    {rec.errorMessage && (
                      <p className="text-[10px] text-[#FCA5A5] line-clamp-2">{rec.errorMessage}</p>
                    )}
                  </div>
                </div>

                {/* Action buttons */}
                <div className="flex flex-wrap items-center gap-1.5 border-t border-white/[0.07] pt-2.5">
                  {activeView === 'trash' ? (
                    <>
                      {onRestoreFromTrash && (
                        <button
                          type="button"
                          onClick={() => onRestoreFromTrash(rec.id)}
                          className="inline-flex items-center gap-1 rounded-lg bg-[#38BDF8]/20 border border-[#38BDF8]/45 px-3 py-1.5 text-[11px] font-bold text-[#7DD3FC] hover:bg-[#38BDF8]/30"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          Geri Yükle
                        </button>
                      )}
                      {confirmPurgeId === rec.id ? (
                        <div className="ml-auto flex items-center gap-1.5">
                          <span className="text-[10px] text-red-300">Kalıcı silinsin mi?</span>
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmPurgeId(null);
                              onDelete(rec.id);
                            }}
                            className="rounded-lg bg-[#EF4444] px-2.5 py-1.5 text-[11px] font-bold text-white"
                          >
                            Evet, Sil
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmPurgeId(null)}
                            className="rounded-lg border border-white/15 px-2 py-1.5 text-[11px] text-zinc-300"
                          >
                            İptal
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmPurgeId(rec.id)}
                          className="ml-auto inline-flex items-center gap-1 rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 px-2.5 py-1.5 text-[11px] font-semibold text-[#FCA5A5] hover:bg-[#EF4444]/25"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Kalıcı Sil
                        </button>
                      )}
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={!canPlay}
                        onClick={() => canPlay && setPlayingRecId(rec.id)}
                        title={canPlay ? 'Kaydı oynat' : 'Kayıt doğrulanana kadar oynatılamaz'}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#A855F7]/20 border border-[#A855F7]/40 px-2.5 py-1.5 text-[11px] font-semibold text-[#E9D5FF] hover:bg-[#A855F7]/35 disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <Play className="h-3 w-3 fill-current" />
                        Oynat
                      </button>
                      <button
                        type="button"
                        disabled={!canPlay}
                        onClick={() => canPlay && onOpenDownload(rec)}
                        title={canPlay ? 'Doğrulanmış MP4 indir' : 'Kayıt hazır olana kadar indirilemez'}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#38BDF8]/25 border border-[#38BDF8]/50 px-3 py-1.5 text-[11px] font-bold text-[#7DD3FC] hover:bg-[#38BDF8]/35 disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <Download className="h-3 w-3" />
                        İNDİR
                      </button>
                      {canPlay && onContinuePart && (
                        <button
                          type="button"
                          disabled={continuingId === rec.id}
                          onClick={() => void handleContinueClick(rec.id)}
                          title="Yayıncı hâlâ canlıysa bu kaydın devamı olarak yeni parça başlat"
                          className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/45 bg-emerald-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
                        >
                          {continuingId === rec.id ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <PlayCircle className="h-3 w-3" />
                          )}
                          Devam Kaydet
                        </button>
                      )}
                      {canPlay && (
                        <button
                          type="button"
                          onClick={() => void handleShare(rec)}
                          className="inline-flex items-center gap-1 rounded-lg border border-white/12 px-2.5 py-1.5 text-[11px] text-zinc-300 hover:text-white"
                        >
                          <Share2 className="h-3 w-3" />
                          Paylaş
                        </button>
                      )}
                      {onRepair && (!canPlay || stageKey === 'error' || stageKey === 'recovering') && (
                        <button
                          type="button"
                          disabled={repairingId === rec.id}
                          onClick={() => void handleRepairClick(rec.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-amber-500/45 bg-amber-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
                        >
                          <Wrench className={`h-3 w-3 ${repairingId === rec.id ? 'animate-spin' : ''}`} />
                          {repairingId === rec.id ? 'Onarılıyor…' : 'Onar / Doğrula'}
                        </button>
                      )}

                      {onToggleExempt && canPlay && (
                        <button
                          type="button"
                          onClick={() => onToggleExempt(rec.id, !rec.exemptFromAutoDelete)}
                          title={
                            rec.exemptFromAutoDelete
                              ? '24 saatlik otomatik silme kuralına geri al'
                              : 'Otomatik silmeden muaf tut (kalıcı sakla)'
                          }
                          className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition-colors ${
                            rec.exemptFromAutoDelete
                              ? 'border-[#38BDF8]/60 bg-[#38BDF8]/15 text-[#7DD3FC]'
                              : 'border-white/12 text-zinc-400 hover:text-white'
                          }`}
                        >
                          <ShieldCheck className="h-3 w-3" />
                          {rec.exemptFromAutoDelete ? 'Kalıcı' : 'Kalıcı Tut'}
                        </button>
                      )}

                      {rec.hasChatArchive && rec.chatUrl && (
                        <a
                          href={apiUrl(rec.chatUrl)}
                          download
                          className="inline-flex items-center gap-1 rounded-lg border border-white/12 px-2.5 py-1.5 text-[11px] text-zinc-300 hover:text-white"
                        >
                          <FileText className="h-3 w-3" />
                          Sohbet
                        </a>
                      )}

                      <button
                        type="button"
                        onClick={() => (onMoveToTrash ? onMoveToTrash(rec.id) : onDelete(rec.id))}
                        aria-label="Çöp kutusuna taşı"
                        title="Çöp kutusuna taşı (15 gün saklanır)"
                        className="ml-auto inline-flex items-center gap-1 rounded-lg border border-white/10 px-2 py-1.5 text-[11px] text-zinc-400 hover:border-[#EC4899]/50 hover:text-[#F472B6]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Sil
                      </button>
                    </>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Custom Real MP4 Playback Modal */}
      <RecordingPlayerModal
        recording={playingRec}
        isRepairing={Boolean(playingRec && repairingId === playingRec.id)}
        onClose={() => setPlayingRecId(null)}
        onOpenDownload={(target) => {
          setPlayingRecId(null);
          onOpenDownload(target);
        }}
        onRepair={(id) => void handleRepairClick(id)}
      />
    </div>
  );
}
