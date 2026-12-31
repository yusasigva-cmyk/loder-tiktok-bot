import { useMemo, useState, type FormEvent } from 'react';
import {
  Archive,
  BadgeCheck,
  Bell,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  History,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Star,
  Trash2,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { apiUrl } from '../utils/api.ts';
import type {
  FavoriteCreator,
  LiveRecordingRecord,
  StorageStatusInfo,
  TikTokLiveStatus,
  TikTokVideoItem,
} from '../types.ts';
import { isRecordingReady } from '../utils/downloadedTracker.ts';
import { formatCompactNumber, formatTurkishDate } from '../utils/format.ts';
import { formatBytes, formatDuration } from '../utils/storage.ts';
import { RecordingsArchiveView } from './RecordingsArchiveView.tsx';

export type FavoritesHubTab = 'creators' | 'archive' | 'trash' | 'videos';

interface FavoritesViewProps {
  initialTab?: FavoritesHubTab;
  favoriteCreators: FavoriteCreator[];
  favoriteVideos: TikTokVideoItem[];
  recordings: LiveRecordingRecord[];
  trash: LiveRecordingRecord[];
  activeRecordings: LiveRecordingRecord[];
  storageStatus: StorageStatusInfo | null;
  recordingsLoading: boolean;
  isCheckingLives: boolean;
  isOnline: boolean;
  autoRecordEnabled?: boolean;
  onToggleAutoRecordCreator?: (handle: string) => void;
  onAddFavoriteByHandle?: (handle: string) => Promise<void>;
  onCheckAutoNow?: () => void;
  onRefreshFavoriteLives: () => void;
  onRefreshRecordings: () => void;
  onPauseRecording: (id: string) => void;
  onResumeRecording: (id: string) => void;
  onStopRecording: (id: string) => void;
  onOpenRecordingDownload: (rec: LiveRecordingRecord) => void;
  onRenameRecording: (id: string, title: string) => void;
  onToggleExemptRecording: (id: string, nextExempt: boolean) => void;
  onMoveRecordingToTrash: (id: string) => void;
  onRestoreRecordingFromTrash: (id: string) => void;
  onDeleteRecordingPermanently: (id: string) => void;
  onRepairRecording?: (id: string) => Promise<void> | void;
  onContinueRecording?: (id: string) => Promise<void> | void;
  onMergeRecordings?: (opts: {
    groupId?: string;
    recordingIds?: string[];
    customTitle?: string;
    deleteSources?: boolean;
  }) => Promise<void> | void;
  onSyncRecordings?: () => void;
  onToast: (msg: string) => void;
  onEnterLive: (live: TikTokLiveStatus, nickname?: string) => void;
  onOpenProfile: (handle: string) => void;
  onRemoveFavoriteCreator: (handle: string) => void;
  onOpenVideosInFeed: (videos: TikTokVideoItem[], index: number) => void;
  onRemoveFavoriteVideo: (video: TikTokVideoItem) => void;
  onCopyLink: (url: string) => void;
}

export function FavoritesView({
  initialTab,
  favoriteCreators,
  favoriteVideos,
  recordings,
  trash,
  activeRecordings,
  storageStatus,
  recordingsLoading,
  isCheckingLives,
  isOnline,
  autoRecordEnabled = true,
  onToggleAutoRecordCreator,
  onAddFavoriteByHandle,
  onCheckAutoNow,
  onRefreshFavoriteLives,
  onRefreshRecordings,
  onPauseRecording,
  onResumeRecording,
  onStopRecording,
  onOpenRecordingDownload,
  onRenameRecording,
  onToggleExemptRecording,
  onMoveRecordingToTrash,
  onRestoreRecordingFromTrash,
  onDeleteRecordingPermanently,
  onRepairRecording,
  onContinueRecording,
  onMergeRecordings,
  onSyncRecordings,
  onToast,
  onEnterLive,
  onOpenProfile,
  onRemoveFavoriteCreator,
  onOpenVideosInFeed,
  onRemoveFavoriteVideo,
  onCopyLink,
}: FavoritesViewProps) {
  const [tab, setTab] = useState<FavoritesHubTab>(initialTab || 'creators');
  const [videoSearch, setVideoSearch] = useState('');
  const [newHandle, setNewHandle] = useState('');
  const [addingHandle, setAddingHandle] = useState(false);
  const [expandedHistory, setExpandedHistory] = useState<Set<string>>(() => new Set());
  const [notifPerm, setNotifPerm] = useState<string>(() =>
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported'
  );

  // Group recordings per creator (archive + active + trash count)
  const recordingsByHandle = useMemo(() => {
    const map = new Map<string, LiveRecordingRecord[]>();
    for (const r of [...activeRecordings, ...recordings]) {
      const key = r.handle.toLowerCase();
      const arr = map.get(key) || [];
      arr.push(r);
      map.set(key, arr);
    }
    return map;
  }, [activeRecordings, recordings]);

  const activeByHandle = useMemo(() => {
    const map = new Map<string, LiveRecordingRecord>();
    for (const r of activeRecordings) {
      map.set(r.handle.toLowerCase(), r);
    }
    return map;
  }, [activeRecordings]);

  // Always pin LIVE favorite creators & actively recording creators to the top!
  const sortedCreators = useMemo(() => {
    return [...favoriteCreators].sort((a, b) => {
      const aRec = activeByHandle.has(a.handle.toLowerCase()) ? 1 : 0;
      const bRec = activeByHandle.has(b.handle.toLowerCase()) ? 1 : 0;
      if (bRec !== aRec) return bRec - aRec;
      if (Number(b.isLive) !== Number(a.isLive)) return Number(b.isLive) - Number(a.isLive);
      return (b.liveStatus?.viewerCount ?? 0) - (a.liveStatus?.viewerCount ?? 0);
    });
  }, [favoriteCreators, activeByHandle]);

  const liveCreatorsCount = useMemo(
    () => favoriteCreators.filter((c) => c.isLive).length,
    [favoriteCreators]
  );

  const autoEnabledCount = useMemo(
    () => favoriteCreators.filter((c) => c.autoRecord).length,
    [favoriteCreators]
  );

  const filteredVideos = useMemo(() => {
    const q = videoSearch.trim().toLowerCase();
    if (!q) return favoriteVideos;
    return favoriteVideos.filter(
      (v) =>
        v.title.toLowerCase().includes(q) ||
        v.authorHandle.toLowerCase().includes(q) ||
        v.hashtags.some((h) => h.toLowerCase().includes(q))
    );
  }, [favoriteVideos, videoSearch]);

  const handleAddSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = newHandle.trim().replace(/^@/, '');
    if (!cleaned || !onAddFavoriteByHandle) return;
    setAddingHandle(true);
    try {
      await onAddFavoriteByHandle(cleaned);
      setNewHandle('');
    } finally {
      setAddingHandle(false);
    }
  };

  const toggleHistory = (handle: string) => {
    const key = handle.toLowerCase();
    setExpandedHistory((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const requestNotifPermission = async () => {
    if (typeof Notification === 'undefined') {
      setNotifPerm('unsupported');
      return;
    }
    try {
      const result = await Notification.requestPermission();
      setNotifPerm(result);
    } catch {
      setNotifPerm('denied');
    }
  };

  return (
    <main className="min-h-screen bg-[#050507] pt-20 pb-28">
      <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
        {/* Header */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between border-b border-white/[0.08] pb-5">
          <div>
            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-white">
              Favori Yayınlarım
            </h1>
            <p className="mt-1 text-xs sm:text-sm text-zinc-400">
              Her yayıncı için bağımsız otomatik kayıt anahtarı · 24 saatlik arşiv · 15 günlük çöp kutusu.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {onCheckAutoNow && (
              <button
                type="button"
                disabled={!isOnline}
                onClick={onCheckAutoNow}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#38BDF8]/40 bg-[#38BDF8]/12 px-3.5 py-2 text-xs font-semibold text-[#7DD3FC] hover:bg-[#38BDF8]/20 disabled:opacity-45 whitespace-nowrap shrink-0"
              >
                <Radio className="h-3.5 w-3.5" />
                Şimdi Kontrol Et
              </button>
            )}
            <button
              type="button"
              disabled={isCheckingLives || favoriteCreators.length === 0}
              onClick={onRefreshFavoriteLives}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/[0.12] bg-[#0C0C11] px-3.5 py-2 text-xs font-semibold text-white hover:border-[#EF4444]/50 disabled:opacity-45 whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isCheckingLives ? 'animate-spin' : ''}`} />
              Durumları Yenile
            </button>
          </div>
        </div>

        {/* Dedicated 4-Tab Hub Navigation */}
        <div className="mt-5 flex items-center gap-2 overflow-x-auto pb-1">
          <button
            type="button"
            onClick={() => setTab('creators')}
            className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-2.5 text-xs sm:text-sm font-semibold border transition-colors whitespace-nowrap shrink-0 ${
              tab === 'creators'
                ? 'border-[#EF4444]/55 bg-[#EF4444]/15 text-white'
                : 'border-white/[0.08] bg-[#0C0C11] text-zinc-400 hover:text-white'
            }`}
          >
            <Users className="h-4 w-4 text-[#EF4444]" />
            Favori Yayınlarım ({favoriteCreators.length})
            {liveCreatorsCount > 0 && (
              <span className="inline-flex items-center gap-1 rounded bg-[#EF4444] px-1.5 py-[1px] text-[10px] font-bold text-white">
                {liveCreatorsCount} LIVE
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setTab('archive')}
            className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-2.5 text-xs sm:text-sm font-semibold border transition-colors whitespace-nowrap shrink-0 ${
              tab === 'archive'
                ? 'border-[#38BDF8]/55 bg-[#38BDF8]/15 text-white'
                : 'border-white/[0.08] bg-[#0C0C11] text-zinc-400 hover:text-white'
            }`}
          >
            <Archive className="h-4 w-4 text-[#38BDF8]" />
            Tamamlanan Kayıtlar ({recordings.length})
            {activeRecordings.length > 0 && (
              <span className="rounded bg-[#EF4444] px-1.5 py-[1px] text-[10px] font-bold text-white animate-pulse">
                {activeRecordings.length} REC
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setTab('trash')}
            className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-2.5 text-xs sm:text-sm font-semibold border transition-colors whitespace-nowrap shrink-0 ${
              tab === 'trash'
                ? 'border-[#EC4899]/55 bg-[#EC4899]/15 text-white'
                : 'border-white/[0.08] bg-[#0C0C11] text-zinc-400 hover:text-white'
            }`}
          >
            <Trash2 className="h-4 w-4 text-[#F472B6]" />
            Çöp Kutusu ({trash.length})
          </button>

          <button
            type="button"
            onClick={() => setTab('videos')}
            className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-2.5 text-xs sm:text-sm font-semibold border transition-colors whitespace-nowrap shrink-0 ${
              tab === 'videos'
                ? 'border-[#A855F7]/55 bg-[#A855F7]/20 text-white'
                : 'border-white/[0.08] bg-[#0C0C11] text-zinc-400 hover:text-white'
            }`}
          >
            <Star className="h-4 w-4 text-[#FDE047]" />
            Favori Videolar ({favoriteVideos.length})
          </button>
        </div>

        {/* TAB 1: FAVORİ YAYINLARIM (Independent Per-Creator Auto-Record Manager) */}
        {tab === 'creators' && (
          <section className="mt-6 space-y-5">
            {/* Compact Status Bar: SQLite Scheduler + Network + Notification + Honest Android Boundary */}
            <div className="rounded-2xl border border-white/[0.08] bg-[#0C0C11] p-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 font-semibold ${
                      storageStatus?.schedulerRunning
                        ? 'border-emerald-500/40 bg-emerald-500/12 text-emerald-300'
                        : 'border-white/10 bg-white/5 text-zinc-400'
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        storageStatus?.schedulerRunning ? 'bg-emerald-400 animate-pulse' : 'bg-zinc-500'
                      }`}
                    />
                    Oto-Takip (SQLite): {storageStatus?.schedulerRunning ? 'Aktif (30 sn)' : 'Beklemede'}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 text-zinc-300">
                    {isOnline ? (
                      <>
                        <Wifi className="h-3 w-3 text-[#38BDF8]" />
                        Çevrimiçi
                      </>
                    ) : (
                      <>
                        <WifiOff className="h-3 w-3 text-[#EC4899]" />
                        Çevrimdışı (bağlantı gelince yeniden dener)
                      </>
                    )}
                  </span>
                  <span className="font-mono-tabular text-zinc-400">
                    {autoEnabledCount}/{favoriteCreators.length} yayıncıda kayıt açık
                  </span>
                </div>
                <p className="text-[11px] text-zinc-400 leading-relaxed">
                  Arka plan sunucu zamanlayıcısı bu sekme kapalıyken de açık yayıncıları izler ve kaydeder.
                  Android sistem düzeyinde Foreground Service/pil optimizasyonu muafiyeti yalnızca yerel
                  Android uygulaması içinde desteklenir; canlı akış kontrolü için aktif internet gerekir.
                  {storageStatus?.lastSchedulerCheckAt
                    ? ` Son kontrol: ${formatTurkishDate(storageStatus.lastSchedulerCheckAt)}.`
                    : ''}
                </p>
              </div>

              {notifPerm === 'default' && (
                <button
                  type="button"
                  onClick={() => void requestNotifPermission()}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#EF4444]/50 bg-[#EF4444]/15 px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#EF4444]/25 whitespace-nowrap shrink-0"
                >
                  <Bell className="h-3.5 w-3.5 text-[#FCA5A5]" />
                  Bildirimlere İzin Ver
                </button>
              )}
            </div>

            {!autoRecordEnabled && autoEnabledCount > 0 && (
              <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
                Genel otomatik kayıt anahtarı <strong>Profil → Tercihler</strong> bölümünde kapalı
                olduğu için işaretli yayıncılar şu an otomatik kaydedilmiyor.
              </div>
            )}

            {/* Quick Add Favorite Creator Bar */}
            {onAddFavoriteByHandle && (
              <form onSubmit={(e) => void handleAddSubmit(e)} className="flex items-center gap-2">
                <div className="relative flex-1 max-w-md">
                  <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-sm text-zinc-500">
                    @
                  </span>
                  <input
                    type="text"
                    value={newHandle}
                    onChange={(e) => setNewHandle(e.target.value)}
                    placeholder="Yayıncı ekle (ör. blex)"
                    aria-label="Favori yayıncı kullanıcı adı ekle"
                    className="w-full rounded-xl border border-white/[0.12] bg-[#0C0C11] py-2.5 pl-8 pr-4 text-sm text-white placeholder-zinc-500 focus:border-[#38BDF8] focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={addingHandle || newHandle.trim().length < 2}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#EF4444] to-[#A855F7] px-4 py-2.5 text-xs sm:text-sm font-bold text-white hover:opacity-95 disabled:opacity-45 whitespace-nowrap shrink-0"
                >
                  <Plus className="h-4 w-4" />
                  {addingHandle ? 'Ekleniyor…' : 'Listeye Ekle'}
                </button>
              </form>
            )}

            {sortedCreators.length === 0 ? (
              <div className="mx-auto max-w-md rounded-2xl border border-white/[0.08] bg-[#0C0C11] p-10 text-center">
                <Users className="mx-auto h-8 w-8 text-zinc-500" />
                <h2 className="mt-3 font-display text-base font-semibold text-white">
                  Henüz favori yayıncı yok
                </h2>
                <p className="mt-1.5 text-sm text-zinc-400">
                  Yukarıdan kullanıcı adı ekleyerek veya Kullanıcılar / LIVE sekmesinde yıldız simgesine
                  dokunarak her yayıncı için bağımsız otomatik kayıt yönetebilirsiniz.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {sortedCreators.map((creator) => {
                  const handleKey = creator.handle.toLowerCase();
                  const creatorHistory = recordingsByHandle.get(handleKey) || [];
                  const activeRec = activeByHandle.get(handleKey) || null;
                  const lastRecDate =
                    creatorHistory[0]?.startedAt || creator.lastRecordedAt || null;
                  const isExpanded = expandedHistory.has(handleKey);
                  const isAutoOn = Boolean(creator.autoRecord);

                  return (
                    <article
                      key={creator.handle}
                      className={`rounded-2xl border bg-[#0C0C11] p-4 transition-colors space-y-3.5 ${
                        activeRec
                          ? 'border-[#EF4444]/75 bg-gradient-to-r from-[#EF4444]/14 to-[#0C0C11]'
                          : creator.isLive
                          ? 'border-[#EF4444]/45 bg-gradient-to-r from-[#EF4444]/8 to-[#0C0C11]'
                          : 'border-white/[0.08]'
                      }`}
                    >
                      {/* Top row: Avatar, Name, LIVE/ÇEVRİMDIŞI status */}
                      <div className="flex items-start justify-between gap-3">
                        <button
                          type="button"
                          onClick={() => onOpenProfile(creator.handle)}
                          className="flex items-center gap-3.5 min-w-0 flex-1 text-left"
                        >
                          <div className="relative shrink-0">
                            {creator.avatarProxyUrl ? (
                              <img
                                src={apiUrl(creator.avatarProxyUrl)}
                                alt={creator.nickname}
                                referrerPolicy="no-referrer"
                                className={`h-13 w-13 rounded-full object-cover ${
                                  creator.isLive
                                    ? 'ring-2 ring-[#EF4444] ring-offset-2 ring-offset-[#0C0C11]'
                                    : 'border border-white/15'
                                }`}
                              />
                            ) : (
                              <div className="flex h-13 w-13 items-center justify-center rounded-full bg-gradient-to-br from-[#A855F7] to-[#38BDF8] text-sm font-bold text-white uppercase">
                                {creator.handle.slice(0, 2)}
                              </div>
                            )}
                            {creator.isLive && (
                              <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 inline-flex items-center gap-0.5 rounded bg-[#EF4444] px-1.5 py-[1px] text-[9px] font-bold text-white uppercase">
                                <span className="h-1 w-1 rounded-full bg-white animate-pulse" />
                                LIVE
                              </span>
                            )}
                          </div>

                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <p className="font-display text-sm font-bold text-white truncate">
                                {creator.nickname}
                              </p>
                              {creator.verified && (
                                <BadgeCheck className="h-3.5 w-3.5 text-[#38BDF8] shrink-0" />
                              )}
                              <span
                                className={`rounded px-1.5 py-[1px] text-[9px] font-bold uppercase shrink-0 ${
                                  creator.isLive
                                    ? 'bg-[#EF4444] text-white'
                                    : 'bg-white/[0.08] text-zinc-400'
                                }`}
                              >
                                {creator.isLive ? 'LIVE' : 'ÇEVRİMDIŞI'}
                              </span>
                            </div>
                            <p className="text-xs font-mono-tabular text-zinc-400 truncate">
                              @{creator.handle}
                              {creator.followerCount !== null
                                ? ` · ${formatCompactNumber(creator.followerCount)} takipçi`
                                : ''}
                            </p>
                            <p className="text-[11px] font-mono-tabular text-zinc-400 mt-0.5 flex items-center gap-1">
                              <Clock className="h-3 w-3 text-zinc-500 shrink-0" />
                              {activeRec ? (
                                <span className="text-[#FCA5A5] font-semibold">
                                  Kaydediliyor · {formatDuration(activeRec.durationSec)} (
                                  {formatBytes(activeRec.fileSizeBytes)})
                                </span>
                              ) : lastRecDate ? (
                                `Son kayıt: ${formatTurkishDate(lastRecDate)}`
                              ) : (
                                'Son kayıt: Henüz kayıt yok'
                              )}
                            </p>
                          </div>
                        </button>

                        <button
                          type="button"
                          onClick={() => onRemoveFavoriteCreator(creator.handle)}
                          aria-label={`@${creator.handle} favorilerden çıkar`}
                          className="rounded-xl border border-white/[0.1] p-2 text-zinc-500 hover:text-[#F472B6] hover:border-[#EC4899]/40 shrink-0"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>

                      {/* Dedicated Independent Auto-Record Toggle Bar */}
                      {onToggleAutoRecordCreator && (
                        <div className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-black/35 px-3 py-2.5">
                          <div className="min-w-0">
                            <p
                              className={`text-xs font-bold flex items-center gap-1.5 ${
                                isAutoOn ? 'text-emerald-300' : 'text-zinc-400'
                              }`}
                            >
                              <span
                                className={`h-2.5 w-2.5 rounded-full shrink-0 ${
                                  isAutoOn
                                    ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.7)]'
                                    : 'bg-zinc-600'
                                }`}
                              />
                              {isAutoOn ? 'OTOMATİK KAYIT AÇIK' : 'OTOMATİK KAYIT KAPALI'}
                            </p>
                            <p className="text-[10px] text-zinc-500 truncate mt-0.5">
                              {isAutoOn
                                ? 'Yayına geçtiğinde otomatik kaydeder ve arşive taşır.'
                                : 'Canlı olsa bile otomatik kayıt başlatılmaz.'}
                            </p>
                          </div>

                          <button
                            type="button"
                            role="switch"
                            aria-checked={isAutoOn}
                            aria-label={`@${creator.handle} otomatik kayıt anahtarı`}
                            onClick={() => onToggleAutoRecordCreator(creator.handle)}
                            className={`relative h-7 w-12 rounded-full transition-colors shrink-0 ${
                              isAutoOn ? 'bg-emerald-500' : 'bg-white/15'
                            }`}
                          >
                            <span
                              className={`absolute top-0.5 left-0.5 h-6 w-6 rounded-full bg-white shadow transition-transform ${
                                isAutoOn ? 'translate-x-5' : 'translate-x-0'
                              }`}
                            />
                          </button>
                        </div>
                      )}

                      {/* Action Footer: Enter Live + Recording History Drawer */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => toggleHistory(creator.handle)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.03] px-2.5 py-1.5 text-[11px] font-medium text-zinc-300 hover:text-white"
                        >
                          <History className="h-3.5 w-3.5 text-[#A855F7]" />
                          Kayıt Geçmişi ({creatorHistory.length})
                          {isExpanded ? (
                            <ChevronUp className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5" />
                          )}
                        </button>

                        {creator.isLive && creator.liveStatus && (
                          <button
                            type="button"
                            onClick={() => onEnterLive(creator.liveStatus!, creator.nickname)}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-[#EF4444] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#DC2626] whitespace-nowrap"
                          >
                            <Radio className="h-3.5 w-3.5 animate-pulse" />
                            Yayına Gir
                          </button>
                        )}
                      </div>

                      {/* Expandable Per-Creator Recording History */}
                      {isExpanded && (
                        <div className="border-t border-white/[0.07] pt-2.5 space-y-1.5">
                          {creatorHistory.length === 0 ? (
                            <p className="text-[11px] text-zinc-500">
                              Bu yayıncı için arşivde henüz kayıt bulunmuyor.
                            </p>
                          ) : (
                            creatorHistory.slice(0, 6).map((rec) => (
                              <div
                                key={rec.id}
                                className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-white/[0.02] px-2.5 py-1.5 text-[11px]"
                              >
                                <div className="min-w-0">
                                  <p className="text-zinc-200 truncate font-medium">
                                    {rec.customTitle || formatTurkishDate(rec.startedAt)}
                                  </p>
                                  <p className="font-mono-tabular text-[10px] text-zinc-400">
                                    {rec.mode === 'auto' ? 'AUTO' : 'MANUEL'} ·{' '}
                                    {formatDuration(rec.durationSec)} ·{' '}
                                    {formatBytes(rec.fileSizeBytes)}
                                    {rec.resolution ? ` · ${rec.resolution}` : ''}
                                  </p>
                                </div>
                                {isRecordingReady(rec) ? (
                                  <button
                                    type="button"
                                    onClick={() => onOpenRecordingDownload(rec)}
                                    className="rounded bg-[#38BDF8]/20 px-2 py-1 text-[10px] font-bold text-[#7DD3FC] hover:bg-[#38BDF8]/30 shrink-0"
                                  >
                                    İNDİR
                                  </button>
                                ) : (
                                  <span className="rounded bg-white/10 px-2 py-0.5 text-[10px] font-bold text-zinc-300 shrink-0 uppercase">
                                    {rec.recordingState === 'rec'
                                      ? rec.status === 'paused'
                                        ? 'DURAKLATILDI'
                                        : 'REC'
                                      : rec.recordingState === 'processing'
                                      ? 'İŞLENİYOR'
                                      : rec.recordingState === 'verifying'
                                      ? 'DOĞRULANIYOR'
                                      : rec.recordingState === 'recovering'
                                      ? 'KURTARILIYOR'
                                      : 'HATA'}
                                  </span>
                                )}
                              </div>
                            ))
                          )}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* TAB 2: TAMAMLANAN KAYITLAR (24-Hour Archive) */}
        {tab === 'archive' && (
          <section className="mt-6">
            <RecordingsArchiveView
              section="archive"
              recordings={recordings}
              trash={trash}
              activeRecordings={activeRecordings}
              storage={storageStatus}
              isLoading={recordingsLoading}
              onRefresh={onRefreshRecordings}
              onPauseActive={onPauseRecording}
              onResumeActive={onResumeRecording}
              onStopActive={onStopRecording}
              onOpenDownload={onOpenRecordingDownload}
              onRename={onRenameRecording}
              onToggleExempt={onToggleExemptRecording}
              onMoveToTrash={onMoveRecordingToTrash}
              onRestoreFromTrash={onRestoreRecordingFromTrash}
              onDelete={onDeleteRecordingPermanently}
              onRepair={onRepairRecording}
              onContinuePart={onContinueRecording}
              onMergeParts={onMergeRecordings}
              onSync={onSyncRecordings}
              onToast={onToast}
            />
          </section>
        )}

        {/* TAB 3: ÇÖP KUTUSU (15-Day Trash) */}
        {tab === 'trash' && (
          <section className="mt-6">
            <RecordingsArchiveView
              section="trash"
              recordings={recordings}
              trash={trash}
              activeRecordings={activeRecordings}
              storage={storageStatus}
              isLoading={recordingsLoading}
              onRefresh={onRefreshRecordings}
              onPauseActive={onPauseRecording}
              onResumeActive={onResumeRecording}
              onStopActive={onStopRecording}
              onOpenDownload={onOpenRecordingDownload}
              onRename={onRenameRecording}
              onToggleExempt={onToggleExemptRecording}
              onMoveToTrash={onMoveRecordingToTrash}
              onRestoreFromTrash={onRestoreRecordingFromTrash}
              onDelete={onDeleteRecordingPermanently}
              onRepair={onRepairRecording}
              onContinuePart={onContinueRecording}
              onMergeParts={onMergeRecordings}
              onSync={onSyncRecordings}
              onToast={onToast}
            />
          </section>
        )}

        {/* TAB 4: FAVORİ VİDEOLAR (Preserved 100%) */}
        {tab === 'videos' && (
          <section className="mt-6">
            {favoriteVideos.length > 0 && (
              <div className="relative mb-5 max-w-md">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-zinc-400" />
                <input
                  type="text"
                  value={videoSearch}
                  onChange={(e) => setVideoSearch(e.target.value)}
                  placeholder="Favori videolarda ara (söz, @kullanıcı, hashtag)…"
                  aria-label="Favori videolarda ara"
                  className="w-full rounded-xl border border-white/[0.1] bg-[#0C0C11] py-2.5 pl-10 pr-4 text-sm text-white placeholder-zinc-500 focus:border-[#A855F7] focus:outline-none"
                />
              </div>
            )}

            {favoriteVideos.length === 0 ? (
              <div className="mx-auto max-w-md rounded-2xl border border-white/[0.08] bg-[#0C0C11] p-10 text-center">
                <Star className="mx-auto h-8 w-8 text-zinc-500" />
                <h2 className="mt-3 font-display text-base font-semibold text-white">
                  Henüz favori video yok
                </h2>
                <p className="mt-1.5 text-sm text-zinc-400">
                  Dikey akışta veya arama sonuçlarında yıldız simgesine dokunarak videoları favorilerinize ekleyebilirsiniz.
                </p>
              </div>
            ) : filteredVideos.length === 0 ? (
              <div className="rounded-2xl border border-white/[0.08] bg-[#0C0C11] p-8 text-center">
                <p className="text-sm text-zinc-300">
                  “{videoSearch}” ile eşleşen favori video bulunamadı.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 lg:grid-cols-4">
                {filteredVideos.map((video, idx) => (
                  <div
                    key={video.id}
                    className="group relative overflow-hidden rounded-2xl border border-white/[0.08] bg-[#0C0C11]"
                  >
                    <button
                      type="button"
                      onClick={() => onOpenVideosInFeed(filteredVideos, idx)}
                      className="relative aspect-[9/16] w-full overflow-hidden bg-black block text-left"
                    >
                      {video.thumbnailProxyUrl || video.thumbnailUrl ? (
                        <img
                          src={apiUrl(video.thumbnailProxyUrl || video.thumbnailUrl || '') || undefined}
                          alt={video.title}
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover group-hover:scale-105 transition-transform duration-300"
                        />
                      ) : (
                        <div className="flex h-full items-center justify-center p-4 text-xs text-zinc-400">
                          {video.title}
                        </div>
                      )}
                      <div className="absolute inset-0 bg-gradient-to-t from-black/88 via-transparent to-transparent" />
                      <span className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                        <span className="flex h-11 w-11 items-center justify-center rounded-full bg-black/65 text-white border border-white/25">
                          <Play className="h-5 w-5 fill-current" />
                        </span>
                      </span>
                      <div className="absolute inset-x-0 bottom-0 p-2.5">
                        <p className="text-xs font-semibold text-white truncate">
                          @{video.authorHandle}
                        </p>
                        <p className="text-[11px] text-zinc-300 line-clamp-1 mt-0.5">
                          {video.title}
                        </p>
                      </div>
                    </button>

                    <div className="absolute top-2 right-2 flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onCopyLink(video.url)}
                        aria-label="Bağlantıyı kopyala"
                        className="rounded-lg bg-black/65 p-1.5 text-zinc-200 hover:bg-black/90 hover:text-white"
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onRemoveFavoriteVideo(video)}
                        aria-label="Favorilerden çıkar"
                        className="rounded-lg bg-black/65 p-1.5 text-[#FDE047] hover:bg-black/90"
                      >
                        <Star className="h-3.5 w-3.5 fill-current" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
      </div>
    </main>
  );
}
