import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Bookmark,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  FileText,
  HardDrive,
  Play,
  Radio,
  Settings,
  Star,
  Trash2,
  Wifi,
  XCircle,
} from 'lucide-react';
import { apiUrl } from '../utils/api.ts';
import type {
  DownloadHistoryEntry,
  LiveNotificationEntry,
  LiveRecordingRecord,
  RecordingQualityPref,
  RecordingSettings,
  SearchHistoryEntry,
  StorageStatusInfo,
  TikTokAuthStatus,
  TikTokVideoItem,
  UserPreferences,
  WatchHistoryEntry,
} from '../types.ts';
import { formatTurkishDate, isSafeExternalUrl } from '../utils/format.ts';
import { formatBytes } from '../utils/storage.ts';
import { RecordingsArchiveView } from './RecordingsArchiveView.tsx';
import { AccountLoginCard } from './AccountLoginCard.tsx';
import { ModerationPanel } from './ModerationPanel.tsx';
import { TikTokAccountCard } from './TikTokAccountCard.tsx';

export type LibraryTab =
  | 'favorites'
  | 'recordings'
  | 'moderation'
  | 'watch'
  | 'downloads'
  | 'searches'
  | 'settings';

interface ProfileLibraryViewProps {
  initialTab?: LibraryTab;
  favorites: TikTokVideoItem[];
  watchHistory: WatchHistoryEntry[];
  downloadHistory: DownloadHistoryEntry[];
  savedSearches: SearchHistoryEntry[];
  liveNotifications: LiveNotificationEntry[];
  preferences: UserPreferences;
  recordings: LiveRecordingRecord[];
  trash: LiveRecordingRecord[];
  activeRecordings: LiveRecordingRecord[];
  storageStatus: StorageStatusInfo | null;
  recordingSettings: RecordingSettings | null;
  recordingsLoading: boolean;
  onRefreshRecordings: () => void;
  onCheckAutoNow?: () => void;
  onUpdateRecordingSettings: (partial: Partial<RecordingSettings>) => void;
  onPauseRecording: (id: string) => void;
  onResumeRecording: (id: string) => void;
  onStopRecording: (id: string) => void;
  onOpenRecordingDownload: (rec: LiveRecordingRecord) => void;
  onRenameRecording: (id: string, title: string) => void;
  onToggleExemptRecording: (id: string, nextExempt: boolean) => void;
  onMoveRecordingToTrash: (id: string) => void;
  onRestoreRecordingFromTrash: (id: string) => void;
  onDeleteRecording: (id: string) => void;
  onRepairRecording?: (id: string) => Promise<void> | void;
  onContinueRecording?: (id: string) => Promise<void> | void;
  onMergeRecordings?: (opts: {
    groupId?: string;
    recordingIds?: string[];
    customTitle?: string;
    deleteSources?: boolean;
  }) => Promise<void> | void;
  onSyncRecordings?: () => void;
  authStatus: TikTokAuthStatus | null;
  authLoading: boolean;
  authError?: string | null;
  onRefreshAuthStatus: () => Promise<void>;
  onToast: (msg: string) => void;
  onUpdatePreferences: (next: UserPreferences) => void;
  onOpenVideosInFeed: (videos: TikTokVideoItem[], index: number) => void;
  onToggleFavorite: (video: TikTokVideoItem) => void;
  onRunSavedSearch: (query: string, language: 'tr' | 'all') => void;
  onRemoveSavedSearch: (id: string) => void;
  onClearWatchHistory: () => void;
  onClearDownloadHistory: () => void;
  onClearLiveNotifications: () => void;
  onOpenLiveFromNotification: (entry: LiveNotificationEntry) => void;
  onClearAllData: () => void;
}

export function ProfileLibraryView({
  initialTab,
  favorites,
  watchHistory,
  downloadHistory,
  savedSearches,
  liveNotifications,
  preferences,
  recordings,
  trash,
  activeRecordings,
  storageStatus,
  recordingSettings,
  recordingsLoading,
  onRefreshRecordings,
  onCheckAutoNow,
  onUpdateRecordingSettings,
  onPauseRecording,
  onResumeRecording,
  onStopRecording,
  onOpenRecordingDownload,
  onRenameRecording,
  onToggleExemptRecording,
  onMoveRecordingToTrash,
  onRestoreRecordingFromTrash,
  onDeleteRecording,
  onRepairRecording,
  onContinueRecording,
  onMergeRecordings,
  onSyncRecordings,
  authStatus,
  authLoading,
  authError = null,
  onRefreshAuthStatus,
  onToast,
  onUpdatePreferences,
  onOpenVideosInFeed,
  onToggleFavorite,
  onRunSavedSearch,
  onRemoveSavedSearch,
  onClearWatchHistory,
  onClearDownloadHistory,
  onClearLiveNotifications,
  onOpenLiveFromNotification,
  onClearAllData,
}: ProfileLibraryViewProps) {
  const [tab, setTab] = useState<LibraryTab>(initialTab || 'favorites');
  const [downloadingBackup, setDownloadingBackup] = useState<'zip' | 'txt' | null>(null);
  const [notifPerm, setNotifPerm] = useState<string>(() =>
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported'
  );

  useEffect(() => {
    if (initialTab) setTab(initialTab);
  }, [initialTab]);

  const connectionType =
    typeof navigator !== 'undefined' &&
    'connection' in navigator &&
    (navigator as Navigator & { connection?: { type?: string } }).connection?.type
      ? (navigator as Navigator & { connection?: { type?: string } }).connection!.type!
      : null;

  const requestBrowserNotifications = async () => {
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

  const tabs: Array<{ id: LibraryTab; label: string; count?: number }> = [
    { id: 'favorites', label: 'Favoriler', count: favorites.length },
    {
      id: 'recordings',
      label: 'Kayıtlarım',
      count: recordings.length + activeRecordings.length,
    },
    { id: 'moderation', label: 'AI Moderatör' },
    { id: 'watch', label: 'İzleme Geçmişi', count: watchHistory.length },
    { id: 'downloads', label: 'İndirmeler', count: downloadHistory.length },
    { id: 'searches', label: 'Kayıtlı Aramalar', count: savedSearches.length },
    { id: 'settings', label: 'Tercihler' },
  ];

  const handleDownloadBackup = async (format: 'zip' | 'txt') => {
    if (downloadingBackup) return;
    setDownloadingBackup(format);
    const label = format === 'txt' ? 'TXT' : 'ZIP';
    try {
      const res = await fetch(apiUrl(`/api/backup/${format}`), { cache: 'no-store' });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        onToast(err.error || `Güncel ${label} indirilemedi.`);
        return;
      }
      const disposition = res.headers.get('Content-Disposition') || '';
      const nameMatch = disposition.match(/filename="([^"]+)"/i);
      const safeFileName = nameMatch?.[1]
        ? nameMatch[1].replace(/[^a-zA-Z0-9._-]/g, '_')
        : `loder-tiktok-bot-guncel.${format}`;
      const fileCountHeader = res.headers.get('X-Backup-File-Count');
      const fileCount = fileCountHeader && /^\d+$/.test(fileCountHeader) ? Number(fileCountHeader) : null;

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = safeFileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      onToast(
        fileCount
          ? `Güncel proje ${label} indiriliyor (${fileCount} dosya).`
          : `Güncel proje ${label} indiriliyor.`
      );
    } catch {
      onToast(`Güncel ${label} indirilirken bağlantı hatası oluştu.`);
    } finally {
      setDownloadingBackup(null);
    }
  };

  return (
    <div className="min-h-screen bg-[#050507] pt-20 pb-28">
      <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between border-b border-white/[0.08] pb-5">
          <div>
            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-white">
              Profil ve Kütüphane
            </h1>
            <p className="mt-1 text-sm text-zinc-400">
              Favori videolarınız, izleme ve indirme geçmişiniz ile oynatma tercihleriniz bu cihazda saklanır.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs font-mono-tabular text-zinc-400">
            <span>{favorites.length} favori</span>
            <span aria-hidden="true">·</span>
            <span>{watchHistory.length} izlendi</span>
            <span aria-hidden="true">·</span>
            <span>{downloadHistory.length} indirme</span>
            <button
              type="button"
              onClick={() => void handleDownloadBackup('zip')}
              disabled={downloadingBackup !== null}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#38BDF8]/40 bg-[#38BDF8]/12 px-3 py-1.5 text-xs font-semibold text-[#7DD3FC] hover:bg-[#38BDF8]/20 hover:text-white disabled:opacity-50 transition-colors"
            >
              <Download className="h-3.5 w-3.5" />
              {downloadingBackup === 'zip' ? 'ZIP Hazırlanıyor…' : 'Güncel ZIP İndir'}
            </button>
            <button
              type="button"
              onClick={() => void handleDownloadBackup('txt')}
              disabled={downloadingBackup !== null}
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/40 bg-emerald-500/12 px-3 py-1.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/20 hover:text-white disabled:opacity-50 transition-colors"
            >
              <FileText className="h-3.5 w-3.5" />
              {downloadingBackup === 'txt' ? 'TXT Hazırlanıyor…' : 'Güncel TXT İndir'}
            </button>
          </div>
        </div>

        {/* Quick LODER Account Sign-In (Google via Firebase Auth) */}
        <AccountLoginCard onToast={onToast} />

        {/* Official TikTok OAuth 2.0 Account Card */}
        <TikTokAccountCard
          authStatus={authStatus}
          isLoading={authLoading}
          connectionError={authError}
          onRefreshStatus={onRefreshAuthStatus}
          onToast={onToast}
        />

        {/* Tab bar */}
        <div className="mt-5 flex items-center gap-1.5 overflow-x-auto pb-2">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`rounded-lg px-3.5 py-2 text-xs sm:text-sm font-medium whitespace-nowrap shrink-0 transition-colors ${
                tab === t.id
                  ? 'bg-gradient-to-r from-[#A855F7]/30 to-[#38BDF8]/25 text-white border border-[#A855F7]/50'
                  : 'text-zinc-400 border border-transparent hover:bg-white/[0.05] hover:text-white'
              }`}
            >
              {t.label}
              {typeof t.count === 'number' && t.count > 0 ? ` (${t.count})` : ''}
            </button>
          ))}
        </div>

        <div className="mt-6">
          {/* Favorites */}
          {tab === 'favorites' && (
            favorites.length === 0 ? (
              <EmptyBox
                icon={<Star className="h-6 w-6" />}
                title="Henüz favori video yok"
                text="Dikey akışta veya arama sonuçlarında yıldız simgesine dokunarak videoları kütüphanenize ekleyebilirsiniz."
              />
            ) : (
              <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 lg:grid-cols-4">
                {favorites.map((video, idx) => (
                  <div
                    key={video.id}
                    className="group relative overflow-hidden rounded-2xl border border-white/[0.08] bg-[#0C0C11]"
                  >
                    <button
                      type="button"
                      onClick={() => onOpenVideosInFeed(favorites, idx)}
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
                      <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-transparent to-transparent" />
                      <span className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                        <span className="flex h-11 w-11 items-center justify-center rounded-full bg-black/60 text-white border border-white/25">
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
                    <button
                      type="button"
                      onClick={() => onToggleFavorite(video)}
                      aria-label="Favorilerden çıkar"
                      className="absolute top-2 right-2 rounded-lg bg-black/65 p-1.5 text-[#FDE047] hover:bg-black/90"
                    >
                      <Star className="h-4 w-4 fill-current" />
                    </button>
                  </div>
                ))}
              </div>
            )
          )}

          {/* Recorded LIVE Broadcasts Archive & Trash */}
          {tab === 'recordings' && (
            <RecordingsArchiveView
              section="both"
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
              onDelete={onDeleteRecording}
              onRepair={onRepairRecording}
              onContinuePart={onContinueRecording}
              onMergeParts={onMergeRecordings}
              onSync={onSyncRecordings}
              onToast={onToast}
            />
          )}

          {/* AI Moderator System */}
          {tab === 'moderation' && (
            <ModerationPanel onToast={onToast} />
          )}

          {/* Watch History */}
          {tab === 'watch' && (
            <>
              {watchHistory.length > 0 && (
                <div className="mb-4 flex justify-end">
                  <button
                    type="button"
                    onClick={onClearWatchHistory}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 px-3 py-1.5 text-xs text-zinc-300 hover:border-[#EC4899]/50 hover:text-white"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Geçmişi Temizle
                  </button>
                </div>
              )}
              {watchHistory.length === 0 ? (
                <EmptyBox
                  icon={<Clock className="h-6 w-6" />}
                  title="İzleme geçmişi boş"
                  text="Dikey akışta izlediğiniz videolar son izlenenler olarak burada sıralanır."
                />
              ) : (
                <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 lg:grid-cols-5">
                  {watchHistory.map((entry, idx) => (
                    <button
                      key={`${entry.video.id}-${entry.watchedAt}`}
                      type="button"
                      onClick={() =>
                        onOpenVideosInFeed(
                          watchHistory.map((w) => w.video),
                          idx
                        )
                      }
                      className="group relative aspect-[9/16] overflow-hidden rounded-2xl border border-white/[0.08] bg-[#0C0C11] text-left"
                    >
                      {entry.video.thumbnailProxyUrl || entry.video.thumbnailUrl ? (
                        <img
                          src={apiUrl(entry.video.thumbnailProxyUrl || entry.video.thumbnailUrl || '') || undefined}
                          alt={entry.video.title}
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover group-hover:scale-105 transition-transform duration-300"
                        />
                      ) : null}
                      <div className="absolute inset-0 bg-gradient-to-t from-black/88 via-transparent to-transparent" />
                      <div className="absolute inset-x-0 bottom-0 p-2.5">
                        <p className="text-[11px] font-semibold text-white truncate">
                          @{entry.video.authorHandle}
                        </p>
                        <p className="text-[10px] text-zinc-400 font-mono-tabular mt-0.5">
                          {formatTurkishDate(entry.watchedAt)}
                        </p>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </>
          )}

          {/* Download History */}
          {tab === 'downloads' && (
            <>
              {downloadHistory.length > 0 && (
                <div className="mb-4 flex justify-end">
                  <button
                    type="button"
                    onClick={onClearDownloadHistory}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 px-3 py-1.5 text-xs text-zinc-300 hover:border-[#EC4899]/50 hover:text-white"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    İndirme Geçmişini Temizle
                  </button>
                </div>
              )}
              {downloadHistory.length === 0 ? (
                <EmptyBox
                  icon={<Download className="h-6 w-6" />}
                  title="Henüz indirme kaydı yok"
                  text="İndirdiğiniz MP4 videolar kalite ve dosya boyutuyla birlikte burada listelenir."
                />
              ) : (
                <ul className="divide-y divide-white/[0.07] rounded-2xl border border-white/[0.08] bg-[#0C0C11] overflow-hidden">
                  {downloadHistory.map((d) => (
                    <li
                      key={d.id}
                      className="flex items-center justify-between gap-4 px-4 py-3.5"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        {d.thumbnailProxyUrl ? (
                          <img
                            src={apiUrl(d.thumbnailProxyUrl)}
                            alt=""
                            referrerPolicy="no-referrer"
                            className="h-14 w-9 rounded-md object-cover shrink-0 bg-black"
                          />
                        ) : (
                          <div className="h-14 w-9 rounded-md bg-white/[0.06] shrink-0" />
                        )}
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-white truncate">
                            {d.title}
                          </p>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-zinc-400">
                            <span>@{d.authorHandle}</span>
                            <span aria-hidden="true">·</span>
                            <span>{d.qualityLabel}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono-tabular">{formatBytes(d.sizeBytes)}</span>
                            <span aria-hidden="true">·</span>
                            <span
                              className={`inline-flex items-center gap-1 ${
                                d.status === 'completed' ? 'text-[#38BDF8]' : 'text-[#F472B6]'
                              }`}
                            >
                              {d.status === 'completed' ? (
                                <>
                                  <CheckCircle2 className="h-3 w-3" />
                                  Tamamlandı
                                </>
                              ) : (
                                <>
                                  <XCircle className="h-3 w-3" />
                                  Başarısız
                                </>
                              )}
                            </span>
                          </div>
                        </div>
                      </div>

                      <a
                        href={isSafeExternalUrl(d.tiktokUrl) ? d.tiktokUrl : '#'}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="rounded-lg border border-white/[0.1] p-2 text-zinc-300 hover:text-white shrink-0"
                        aria-label="TikTok’ta aç"
                      >
                        <ExternalLink className="h-4 w-4" />
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}

          {/* Saved Searches */}
          {tab === 'searches' && (
            savedSearches.length === 0 ? (
              <EmptyBox
                icon={<Bookmark className="h-6 w-6" />}
                title="Kaydedilen arama yok"
                text="Arama sonuçları ekranındaki 'Aramayı Kaydet' butonuyla sık kullandığınız konuları saklayabilirsiniz."
              />
            ) : (
              <ul className="divide-y divide-white/[0.07] rounded-2xl border border-white/[0.08] bg-[#0C0C11] overflow-hidden">
                {savedSearches.map((s) => (
                  <li
                    key={s.id}
                    className="flex items-center justify-between gap-4 px-5 py-4 hover:bg-white/[0.03]"
                  >
                    <button
                      type="button"
                      onClick={() => onRunSavedSearch(s.query, s.language)}
                      className="flex-1 text-left min-w-0"
                    >
                      <p className="font-display text-base font-semibold text-white truncate">
                        {s.query}
                      </p>
                      <p className="text-xs text-zinc-400 mt-0.5 font-mono-tabular">
                        {s.language === 'tr' ? 'Türkçe' : 'Tüm Diller'} · {s.resultCount} video ·{' '}
                        {formatTurkishDate(s.timestamp)}
                      </p>
                    </button>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => onRunSavedSearch(s.query, s.language)}
                        className="rounded-lg border border-white/[0.12] bg-white/[0.05] px-3 py-1.5 text-xs font-medium text-white hover:border-[#A855F7]/60"
                      >
                        Ara
                      </button>
                      <button
                        type="button"
                        onClick={() => onRemoveSavedSearch(s.id)}
                        aria-label="Kaydedilen aramayı sil"
                        className="rounded-lg p-2 text-zinc-500 hover:text-[#F472B6]"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )
          )}

          {/* Preferences */}
          {tab === 'settings' && (
            <>
            <div className="max-w-2xl space-y-4 rounded-2xl border border-white/[0.08] bg-[#0C0C11] p-6">
              <div className="flex items-center gap-2 border-b border-white/[0.07] pb-3">
                <Settings className="h-5 w-5 text-[#A855F7]" />
                <h2 className="font-display text-base font-bold text-white">
                  Kullanıcı Tercihleri
                </h2>
              </div>

              <ToggleRow
                title="Otomatik Video Oynatma"
                description="Dikey akışta yeni videoya kaydırdığınızda otomatik başlasın."
                checked={preferences.autoplay}
                onChange={(v) => onUpdatePreferences({ ...preferences, autoplay: v })}
              />

              <ToggleRow
                title="Sessiz Başlat"
                description="Videoları başlangıçta sesi kapalı aç."
                checked={preferences.startMuted}
                onChange={(v) => onUpdatePreferences({ ...preferences, startMuted: v })}
              />

              <ToggleRow
                title="Güçlü Anlamsal Alaka Filtresi"
                description="Aranan konunun özünden uzak videoları otomatik ele."
                checked={preferences.strictRelevance}
                onChange={(v) => onUpdatePreferences({ ...preferences, strictRelevance: v })}
              />

              <ToggleRow
                title="Canlı Yayın Bildirimleri"
                description="Favori yayıncılarınız canlı yayına başladığında uygulama içi uyarı gönder."
                checked={preferences.liveNotifications}
                onChange={(v) => onUpdatePreferences({ ...preferences, liveNotifications: v })}
              />

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-t border-white/[0.06] pt-4">
                <div>
                  <p className="text-sm font-medium text-white flex items-center gap-1.5">
                    <Bell className="h-4 w-4 text-[#EF4444]" />
                    Tarayıcı Bildirim İzni
                  </p>
                  <p className="text-xs text-zinc-400">
                    {notifPerm === 'granted'
                      ? 'Aktif — Favori yayıncılar canlı yayına geçtiğinde masaüstü/mobil bildirim alırsınız.'
                      : notifPerm === 'denied'
                      ? 'Engellendi — Bildirim almak için tarayıcı site ayarlarından izin verebilirsiniz.'
                      : notifPerm === 'unsupported'
                      ? 'Bu tarayıcı masaüstü bildirimi desteklemiyor; uygulama içi uyarılar çalışır.'
                      : 'Tarayıcı kapalı sekmedeyken de canlı yayın uyarısı almak için izin verin.'}
                  </p>
                </div>
                {notifPerm === 'default' && (
                  <button
                    type="button"
                    onClick={() => void requestBrowserNotifications()}
                    className="rounded-xl border border-[#EF4444]/50 bg-[#EF4444]/15 px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#EF4444]/25 whitespace-nowrap shrink-0"
                  >
                    İzin Ver
                  </button>
                )}
              </div>

              {liveNotifications.length > 0 && (
                <div className="border-t border-white/[0.06] pt-4">
                  <div className="flex items-center justify-between mb-2.5">
                    <p className="text-sm font-medium text-white">
                      Son Canlı Yayın Bildirimleri ({liveNotifications.length})
                    </p>
                    <button
                      type="button"
                      onClick={onClearLiveNotifications}
                      className="text-xs text-zinc-500 hover:text-[#F472B6]"
                    >
                      Temizle
                    </button>
                  </div>
                  <ul className="space-y-2 max-h-52 overflow-y-auto pr-1">
                    {liveNotifications.map((n) => (
                      <li
                        key={n.id}
                        className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.07] bg-white/[0.02] px-3 py-2.5"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-white truncate">
                            @{n.handle} · Canlı yayında
                          </p>
                          <p className="text-[11px] text-zinc-400 truncate">
                            {n.title || formatTurkishDate(n.createdAt)}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => onOpenLiveFromNotification(n)}
                          className="inline-flex items-center gap-1 rounded-lg bg-[#EF4444]/20 border border-[#EF4444]/40 px-2.5 py-1 text-[11px] font-semibold text-red-200 hover:bg-[#EF4444]/35 shrink-0"
                        >
                          <Radio className="h-3 w-3" />
                          Kontrol Et
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="flex items-center justify-between gap-4 border-t border-white/[0.06] pt-4">
                <div>
                  <p className="text-sm font-medium text-white">Varsayılan İndirme Kalitesi</p>
                  <p className="text-xs text-zinc-400">
                    Kaynağın sunduğu en yakın gerçek çözünürlük seçilir.
                  </p>
                </div>
                <select
                  value={preferences.preferredQuality}
                  onChange={(e) =>
                    onUpdatePreferences({
                      ...preferences,
                      preferredQuality: e.target.value as UserPreferences['preferredQuality'],
                    })
                  }
                  className="rounded-lg border border-white/[0.12] bg-[#14141E] px-3 py-2 text-xs text-white focus:border-[#A855F7] focus:outline-none"
                >
                  <option value="highest">En Yüksek</option>
                  <option value="720p">720p HD</option>
                  <option value="540p">540p Standart</option>
                </select>
              </div>

              <div className="flex items-center justify-between gap-4 border-t border-white/[0.06] pt-4">
                <div>
                  <p className="text-sm font-medium text-white">Varsayılan İçerik Dili</p>
                  <p className="text-xs text-zinc-400">Akış ve aramalarda öncelikli dil odağı.</p>
                </div>
                <select
                  value={preferences.language}
                  onChange={(e) =>
                    onUpdatePreferences({
                      ...preferences,
                      language: e.target.value as 'tr' | 'all',
                    })
                  }
                  className="rounded-lg border border-white/[0.12] bg-[#14141E] px-3 py-2 text-xs text-white focus:border-[#A855F7] focus:outline-none"
                >
                  <option value="tr">Türkçe</option>
                  <option value="all">Tüm Diller</option>
                </select>
              </div>

              <div className="border-t border-white/[0.08] pt-5 flex items-center justify-between gap-4">
                <div>
                  <p className="text-sm font-medium text-white">Yerel Kütüphane ve Önbellek</p>
                  <p className="text-xs text-zinc-400">
                    Tüm favoriler, geçmişler ve tercihleri sıfırlar.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onClearAllData}
                  className="rounded-xl border border-[#EC4899]/45 px-4 py-2 text-xs font-semibold text-[#F9A8D4] hover:bg-[#EC4899]/15 whitespace-nowrap shrink-0"
                >
                  Tüm Verileri Temizle
                </button>
              </div>
            </div>

            {recordingSettings && (
              <div className="mt-5 max-w-2xl space-y-4 rounded-2xl border border-[#EF4444]/30 bg-[#0C0C11] p-6">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-3">
                  <div className="flex items-center gap-2">
                    <Radio className="h-5 w-5 text-[#EF4444]" />
                    <h2 className="font-display text-base font-bold text-white">
                      Canlı Yayın Kayıt Yönetimi
                    </h2>
                  </div>
                  {storageStatus && (
                    <div className="flex items-center gap-2">
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[10px] font-semibold ${
                          storageStatus.schedulerRunning
                            ? 'border-[#38BDF8]/40 bg-[#38BDF8]/10 text-[#7DD3FC]'
                            : 'border-white/10 bg-white/5 text-zinc-400'
                        }`}
                      >
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            storageStatus.schedulerRunning ? 'bg-[#38BDF8] animate-pulse' : 'bg-zinc-500'
                          }`}
                        />
                        SQLite Oto-Takip: {storageStatus.schedulerRunning ? 'Aktif' : 'Beklemede'}
                      </span>
                      {onCheckAutoNow && (
                        <button
                          type="button"
                          onClick={onCheckAutoNow}
                          className="rounded-md border border-white/15 px-2 py-1 text-[10px] font-semibold text-zinc-200 hover:border-[#38BDF8]/50"
                        >
                          Kontrol Et
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {storageStatus && (
                  <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-3.5 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="inline-flex items-center gap-1.5 font-medium text-zinc-200">
                        <HardDrive className="h-3.5 w-3.5 text-[#A855F7]" />
                        Sunucu Depolama: {formatBytes(storageStatus.usedBytes)} /{' '}
                        {formatBytes(storageStatus.maxBytes)}
                      </span>
                      <span className="font-mono-tabular text-zinc-400">
                        %{storageStatus.usagePct} · Arşiv: {storageStatus.archiveCount} · Çöp:{' '}
                        {storageStatus.trashCount} · {storageStatus.autoCreatorCount} oto-yayıncı
                      </span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-white/[0.08]">
                      <div
                        className={`h-full rounded-full transition-all ${
                          storageStatus.usagePct >= 85
                            ? 'bg-[#EF4444]'
                            : 'bg-gradient-to-r from-[#A855F7] to-[#38BDF8]'
                        }`}
                        style={{ width: `${Math.max(2, storageStatus.usagePct)}%` }}
                      />
                    </div>
                    {storageStatus.lastSchedulerCheckAt && (
                      <p className="text-[11px] font-mono-tabular text-zinc-500">
                        Son arka plan kontrolü: {formatTurkishDate(storageStatus.lastSchedulerCheckAt)}
                        {storageStatus.lastCleanupAt
                          ? ` · Son yaşam döngüsü temizliği: ${formatTurkishDate(storageStatus.lastCleanupAt)}`
                          : ''}
                      </p>
                    )}
                    {storageStatus.warning && (
                      <p className="flex items-center gap-1.5 text-[11px] text-amber-300">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        {storageStatus.warning}
                      </p>
                    )}
                  </div>
                )}

                <ToggleRow
                  title="Favori Yayıncılar Otomatik Kaydı (Genel Anahtar)"
                  description="Favori Yayınlarım ekranında otomatik kayıt anahtarı açık olan yayıncılar yayına geçtiğinde sunucu otomatik kayıt başlatır (her yayıncı birbirinden bağımsızdır)."
                  checked={recordingSettings.autoRecordEnabled}
                  onChange={(v) => onUpdateRecordingSettings({ autoRecordEnabled: v })}
                />

                <ToggleRow
                  title="Manuel Kayıtları Otomatik Silmeden Muaf Tut"
                  description="Açık olduğunda manuel REC kayıtları 24 saat sonra Çöp Kutusu’na taşınmaz; yalnızca sizin seçiminizle silinir."
                  checked={recordingSettings.exemptManualFromAutoDelete}
                  onChange={(v) => onUpdateRecordingSettings({ exemptManualFromAutoDelete: v })}
                />

                <div className="flex items-center justify-between gap-4 border-t border-white/[0.06] pt-4">
                  <div>
                    <p className="text-sm font-medium text-white">Varsayılan Kayıt Kalitesi</p>
                    <p className="text-xs text-zinc-400">
                      FFmpeg kayıpsız kopyalama kullanır; kaynakta olmayan çözünürlük uydurulmaz.
                    </p>
                  </div>
                  <select
                    value={recordingSettings.defaultQuality}
                    onChange={(e) =>
                      onUpdateRecordingSettings({
                        defaultQuality: e.target.value as RecordingQualityPref,
                      })
                    }
                    className="rounded-lg border border-white/[0.12] bg-[#14141E] px-3 py-2 text-xs text-white focus:border-[#EF4444] focus:outline-none"
                  >
                    <option value="auto">Otomatik (En Yüksek)</option>
                    <option value="origin">Orijinal</option>
                    <option value="2160p">4K (2160p)</option>
                    <option value="1440p">1440p</option>
                    <option value="1080p">1080p Full HD</option>
                    <option value="720p">720p HD</option>
                  </select>
                </div>

                <div className="flex items-center justify-between gap-4 border-t border-white/[0.06] pt-4">
                  <div>
                    <p className="text-sm font-medium text-white">Maksimum Tek Kayıt Süresi</p>
                    <p className="text-xs text-zinc-400">
                      Sınırsız seçildiğinde yayın bitene veya depolama dolana kadar güvenli parçalar halinde devam eder.
                    </p>
                  </div>
                  <select
                    value={recordingSettings.maxDurationMinutes}
                    onChange={(e) =>
                      onUpdateRecordingSettings({ maxDurationMinutes: Number(e.target.value) })
                    }
                    className="rounded-lg border border-white/[0.12] bg-[#14141E] px-3 py-2 text-xs text-white focus:border-[#EF4444] focus:outline-none"
                  >
                    <option value={0}>Sınırsız (Önerilen)</option>
                    <option value={30}>30 Dakika</option>
                    <option value={60}>1 Saat</option>
                    <option value={120}>2 Saat</option>
                    <option value={180}>3 Saat</option>
                    <option value={360}>6 Saat</option>
                    <option value={720}>12 Saat</option>
                    <option value={1440}>24 Saat</option>
                  </select>
                </div>

                <div className="flex items-center justify-between gap-4 border-t border-white/[0.06] pt-4">
                  <div>
                    <p className="text-sm font-medium text-white">Güvenli Parça Döndürme Aralığı</p>
                    <p className="text-xs text-zinc-400">
                      Uzun yayınlarda çökme veya kesintiye karşı kaydı bağımsız parçalara böler.
                    </p>
                  </div>
                  <select
                    value={recordingSettings.segmentChunkMinutes || 30}
                    onChange={(e) =>
                      onUpdateRecordingSettings({ segmentChunkMinutes: Number(e.target.value) })
                    }
                    className="rounded-lg border border-white/[0.12] bg-[#14141E] px-3 py-2 text-xs text-white focus:border-[#EF4444] focus:outline-none"
                  >
                    <option value={10}>10 Dakika</option>
                    <option value={15}>15 Dakika</option>
                    <option value={30}>30 Dakika (Önerilen)</option>
                    <option value={60}>60 Dakika</option>
                  </select>
                </div>

                <div className="flex items-center justify-between gap-4 border-t border-white/[0.06] pt-4">
                  <div>
                    <p className="text-sm font-medium text-white">Maksimum Kayıt Depolama Limiti</p>
                    <p className="text-xs text-zinc-400">
                      %85 dolulukta uyarı verilir; limit aşılınca yeni otomatik kayıt durdurulur.
                    </p>
                  </div>
                  <select
                    value={recordingSettings.maxStorageMb}
                    onChange={(e) =>
                      onUpdateRecordingSettings({ maxStorageMb: Number(e.target.value) })
                    }
                    className="rounded-lg border border-white/[0.12] bg-[#14141E] px-3 py-2 text-xs text-white focus:border-[#EF4444] focus:outline-none"
                  >
                    <option value={512}>512 MB</option>
                    <option value={1024}>1 GB</option>
                    <option value={2048}>2 GB</option>
                    <option value={5120}>5 GB</option>
                    <option value={10240}>10 GB</option>
                  </select>
                </div>

                <ToggleRow
                  title="Sohbet Arşivini Kaydet (.txt)"
                  description="Yalnızca yetkili canlı sohbet sağlayıcısı tanımlıysa gerçek mesajları kaydeder; sahte sohbet üretilmez."
                  checked={recordingSettings.recordChatLog}
                  onChange={(v) => onUpdateRecordingSettings({ recordChatLog: v })}
                />

                <div className="border-t border-white/[0.06] pt-2">
                  <ToggleRow
                    title="Yalnızca Wi-Fi Uyarısı"
                    description={
                      connectionType === 'cellular'
                        ? 'Şu anda mobil veri bağlantısındasınız — manuel kayıt öncesi uyarı gösterilir.'
                        : 'Mobil veri algılandığında kayıt öncesi kullanıcıyı uyarır.'
                    }
                    checked={recordingSettings.wifiOnlyNotice}
                    onChange={(v) => onUpdateRecordingSettings({ wifiOnlyNotice: v })}
                  />
                  {connectionType && (
                    <p className="mt-1 inline-flex items-center gap-1 text-[11px] text-zinc-400">
                      <Wifi className="h-3 w-3 text-[#38BDF8]" />
                      Algılanan ağ türü: {connectionType}
                    </p>
                  )}
                </div>

                <ToggleRow
                  title="Kayıt Tamamlanma Bildirimi"
                  description="Otomatik veya manuel MP4 kayıt tamamlandığında bildirim göster."
                  checked={recordingSettings.notifyOnComplete}
                  onChange={(v) => onUpdateRecordingSettings({ notifyOnComplete: v })}
                />

                <ToggleRow
                  title="Kayıt Hata Bildirimi"
                  description="Yayın kesilmesi veya depolama doluluğu durumunda uyarı göster."
                  checked={recordingSettings.notifyOnFailure}
                  onChange={(v) => onUpdateRecordingSettings({ notifyOnFailure: v })}
                />

                <ToggleRow
                  title="24 Saat / 15 Gün Süre Dolum Uyarıları"
                  description="Kayıt Çöp Kutusu’na taşınmadan (< 2 sa) veya kalıcı silinmeden (< 24 sa) önce bildirim gönder."
                  checked={recordingSettings.notifyOnExpiring}
                  onChange={(v) => onUpdateRecordingSettings({ notifyOnExpiring: v })}
                />
              </div>
            )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function EmptyBox({
  icon,
  title,
  text,
}: {
  icon: React.ReactNode;
  title: string;
  text: string;
}) {
  return (
    <div className="mx-auto max-w-md rounded-2xl border border-white/[0.08] bg-[#0C0C11] p-10 text-center">
      <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-white/[0.05] text-zinc-400">
        {icon}
      </div>
      <h2 className="mt-4 font-display text-base font-semibold text-white">{title}</h2>
      <p className="mt-2 text-sm text-zinc-400 leading-relaxed">{text}</p>
    </div>
  );
}

function ToggleRow({
  title,
  description,
  checked,
  onChange,
}: {
  title: string;
  description: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 pt-2">
      <div>
        <p className="text-sm font-medium text-white">{title}</p>
        <p className="text-xs text-zinc-400">{description}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`relative h-6 w-11 rounded-full transition-colors shrink-0 ${
          checked ? 'bg-gradient-to-r from-[#A855F7] to-[#38BDF8]' : 'bg-white/15'
        }`}
      >
        <span
          className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white transition-transform ${
            checked ? 'translate-x-5' : 'translate-x-0'
          }`}
        />
      </button>
    </div>
  );
}
