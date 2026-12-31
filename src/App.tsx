import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Radio, RefreshCw, Search, User, WifiOff, X } from 'lucide-react';
import { BottomNav } from './components/BottomNav.tsx';
import { CommentsSheet } from './components/CommentsSheet.tsx';
import { CreatorProfileView } from './components/CreatorProfileView.tsx';
import { DownloadSheet } from './components/DownloadSheet.tsx';
import { FavoritesView } from './components/FavoritesView.tsx';
import { LiveRoomModal } from './components/LiveRoomModal.tsx';
import { LiveView } from './components/LiveView.tsx';
import { ProfileLibraryView, type LibraryTab } from './components/ProfileLibraryView.tsx';
import { RecordingDownloadModal } from './components/RecordingDownloadModal.tsx';
import { SearchView } from './components/SearchView.tsx';
import { UsersView } from './components/UsersView.tsx';
import { VerticalFeedPlayer } from './components/VerticalFeedPlayer.tsx';
import type {
  AppScreen,
  DownloadHistoryEntry,
  FavoriteCreator,
  FeedTab,
  LiveNotificationEntry,
  LiveRecordingRecord,
  RecordingNotificationItem,
  RecordingQualityPref,
  RecordingSettings,
  SearchHistoryEntry,
  SearchResponsePayload,
  SortOption,
  StorageStatusInfo,
  TikTokAuthStatus,
  TikTokLiveStatus,
  TikTokUserProfile,
  TikTokVideoItem,
  UserPreferences,
  UserSearchHistoryEntry,
  WatchHistoryEntry,
} from './types.ts';
import { apiUrl, oauthApiUrl } from './utils/api.ts';
import { audioManager } from './utils/audioManager.ts';
import { looksLikeTikTokUrl } from './utils/format.ts';
import { readJsonResponse } from './utils/json.ts';
import {
  clearAllLocalCache,
  DEFAULT_PREFERENCES,
  loadDownloadHistory,
  loadFavoriteCreators,
  loadFavorites,
  loadLikedIds,
  loadLiveNotifications,
  loadNotifiedLiveKeys,
  loadPreferences,
  loadSavedSearches,
  loadUserSearchHistory,
  loadWatchHistory,
  persistDownloadHistory,
  persistFavoriteCreators,
  persistFavorites,
  persistLikedIds,
  persistLiveNotifications,
  persistNotifiedLiveKeys,
  persistPreferences,
  persistSavedSearches,
  persistUserSearchHistory,
  persistWatchHistory,
} from './utils/storage.ts';

function sortVideos(items: TikTokVideoItem[], sortBy: SortOption): TikTokVideoItem[] {
  const list = [...items];
  const dateMs = (v: TikTokVideoItem) => (v.publishedAt ? new Date(v.publishedAt).getTime() : 0);

  switch (sortBy) {
    case 'likes':
      return list.sort((a, b) => {
        const diff = (b.metrics.likes ?? -1) - (a.metrics.likes ?? -1);
        return diff !== 0 ? diff : b.relevanceScore - a.relevanceScore;
      });
    case 'views':
      return list.sort((a, b) => {
        const diff = (b.metrics.views ?? -1) - (a.metrics.views ?? -1);
        return diff !== 0 ? diff : b.relevanceScore - a.relevanceScore;
      });
    case 'comments':
      return list.sort((a, b) => {
        const diff = (b.metrics.comments ?? -1) - (a.metrics.comments ?? -1);
        return diff !== 0 ? diff : b.relevanceScore - a.relevanceScore;
      });
    case 'popular':
      return list.sort((a, b) => {
        const ap = (a.metrics.views ?? 0) + (a.metrics.likes ?? 0) * 15 + (a.metrics.comments ?? 0) * 30;
        const bp = (b.metrics.views ?? 0) + (b.metrics.likes ?? 0) * 15 + (b.metrics.comments ?? 0) * 30;
        return bp !== ap ? bp - ap : b.relevanceScore - a.relevanceScore;
      });
    case 'trending':
      return list.sort((a, b) => {
        const ageHours = (v: TikTokVideoItem) =>
          Math.max(24, (Date.now() - dateMs(v)) / (1000 * 3600));
        const score = (v: TikTokVideoItem) =>
          ((v.metrics.views ?? 0) + (v.metrics.likes ?? 0) * 20) / Math.pow(ageHours(v), 0.7);
        return score(b) - score(a);
      });
    case 'newest':
      return list.sort((a, b) => {
        const diff = dateMs(b) - dateMs(a);
        return diff !== 0 ? diff : b.relevanceScore - a.relevanceScore;
      });
    case 'relevance':
    default:
      return list.sort((a, b) => {
        if (b.relevanceScore !== a.relevanceScore) return b.relevanceScore - a.relevanceScore;
        return dateMs(b) - dateMs(a);
      });
  }
}

function getTodayKey(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
}

export default function App() {
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [preferences, setPreferences] = useState<UserPreferences>(() => loadPreferences());
  const [screen, setScreen] = useState<AppScreen>('feed');
  const [activeFeedTab, setActiveFeedTab] = useState<FeedTab>('discover');
  // Default sound ON unless user saved startMuted=true
  const [isMuted, setIsMuted] = useState<boolean>(() => {
    const startMuted = loadPreferences().startMuted;
    audioManager.setMuted(startMuted);
    return startMuted;
  });
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  // Feed state
  const [feedVideos, setFeedVideos] = useState<TikTokVideoItem[]>([]);
  const [feedPage, setFeedPage] = useState(1);
  const [feedHasMore, setFeedHasMore] = useState(true);
  const [feedLoading, setFeedLoading] = useState(true);
  const [feedLoadingMore, setFeedLoadingMore] = useState(false);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [feedStartIndex, setFeedStartIndex] = useState(0);
  const [customFeedSource, setCustomFeedSource] = useState<
    'tab' | 'search' | 'profile' | 'favorites' | 'creator'
  >('tab');

  // Smart video search state
  const [searchQuery, setSearchQuery] = useState('');
  const [activeQueryLabel, setActiveQueryLabel] = useState('');
  const [searchLanguage, setSearchLanguage] = useState<'tr' | 'all'>(() => loadPreferences().language);
  const [strictRelevance, setStrictRelevance] = useState<boolean>(
    () => loadPreferences().strictRelevance
  );
  const [sortBy, setSortBy] = useState<SortOption>('relevance');
  const [searchResults, setSearchResults] = useState<TikTokVideoItem[]>([]);
  const [searchExpansion, setSearchExpansion] = useState<SearchResponsePayload['expansion'] | null>(
    null
  );
  const [searchStats, setSearchStats] = useState<SearchResponsePayload['stats'] | null>(null);
  const [searchDataNotice, setSearchDataNotice] = useState('');
  const [searchPage, setSearchPage] = useState(1);
  const [searchHasMore, setSearchHasMore] = useState(false);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchLoadingMore, setSearchLoadingMore] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  // User search & creator profile state
  const [userSearchQuery, setUserSearchQuery] = useState('');
  const [userSearchResults, setUserSearchResults] = useState<TikTokUserProfile[]>([]);
  const [userSearchLoading, setUserSearchLoading] = useState(false);
  const [userSearchError, setUserSearchError] = useState<string | null>(null);
  const [userHasSearched, setUserHasSearched] = useState(false);
  const [userSearchHistory, setUserSearchHistory] = useState<UserSearchHistoryEntry[]>(() =>
    loadUserSearchHistory()
  );

  const [selectedCreatorHandle, setSelectedCreatorHandle] = useState<string>('');
  const [selectedCreatorInitial, setSelectedCreatorInitial] = useState<TikTokUserProfile | null>(
    null
  );
  const [creatorReturnScreen, setCreatorReturnScreen] = useState<AppScreen>('users');

  // Sheets & modals
  const [downloadVideo, setDownloadVideo] = useState<TikTokVideoItem | null>(null);
  const [commentsVideo, setCommentsVideo] = useState<TikTokVideoItem | null>(null);
  const [activeLiveRoom, setActiveLiveRoom] = useState<{
    live: TikTokLiveStatus;
    nickname?: string;
  } | null>(null);

  // Library, Favorites & Notifications persistence
  const [favorites, setFavorites] = useState<TikTokVideoItem[]>(() => loadFavorites());
  const [favoriteCreators, setFavoriteCreators] = useState<FavoriteCreator[]>(() =>
    loadFavoriteCreators()
  );
  const [notifiedLiveKeys, setNotifiedLiveKeys] = useState<string[]>(() => loadNotifiedLiveKeys());
  const [liveNotifications, setLiveNotifications] = useState<LiveNotificationEntry[]>(() =>
    loadLiveNotifications()
  );
  const [liveBannerAlert, setLiveBannerAlert] = useState<LiveNotificationEntry | null>(null);
  const [checkingFavoriteLives, setCheckingFavoriteLives] = useState(false);

  const [likedIds, setLikedIds] = useState<string[]>(() => loadLikedIds());
  const [watchHistory, setWatchHistory] = useState<WatchHistoryEntry[]>(() => loadWatchHistory());
  const [downloadHistory, setDownloadHistory] = useState<DownloadHistoryEntry[]>(() =>
    loadDownloadHistory()
  );
  const [savedSearches, setSavedSearches] = useState<SearchHistoryEntry[]>(() =>
    loadSavedSearches()
  );

  // Live recordings archive, 15d trash & auto-record scheduler state (SQLite server-authoritative)
  const [recordings, setRecordings] = useState<LiveRecordingRecord[]>([]);
  const [trashRecordings, setTrashRecordings] = useState<LiveRecordingRecord[]>([]);
  const [activeRecordings, setActiveRecordings] = useState<LiveRecordingRecord[]>([]);
  const [storageStatus, setStorageStatus] = useState<StorageStatusInfo | null>(null);
  const [recordingSettings, setRecordingSettings] = useState<RecordingSettings | null>(null);
  const [recordingsLoading, setRecordingsLoading] = useState(false);
  const [downloadRecording, setDownloadRecording] = useState<LiveRecordingRecord | null>(null);
  const [profileInitialTab, setProfileInitialTab] = useState<LibraryTab | undefined>(undefined);
  const [authStatus, setAuthStatus] = useState<TikTokAuthStatus | null>(null);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const seenRecNotifIdsRef = useRef<Set<string> | null>(null);
  const recSettingsRef = useRef<RecordingSettings | null>(null);
  const dbHydratedRef = useRef(false);

  // Toast
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2400);
  }, []);

  // Strictly pause all audio whenever leaving feed or opening any modal overlay
  useEffect(() => {
    if (screen !== 'feed' || downloadVideo || commentsVideo || activeLiveRoom) {
      audioManager.pauseAll();
    }
  }, [screen, downloadVideo, commentsVideo, activeLiveRoom]);

  // Online / offline detection
  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Persist user data automatically
  useEffect(() => persistFavorites(favorites), [favorites]);
  useEffect(() => persistFavoriteCreators(favoriteCreators), [favoriteCreators]);
  useEffect(() => persistUserSearchHistory(userSearchHistory), [userSearchHistory]);
  useEffect(() => persistNotifiedLiveKeys(notifiedLiveKeys), [notifiedLiveKeys]);
  useEffect(() => persistLiveNotifications(liveNotifications), [liveNotifications]);
  useEffect(() => persistLikedIds(likedIds), [likedIds]);
  useEffect(() => persistWatchHistory(watchHistory), [watchHistory]);
  useEffect(() => persistDownloadHistory(downloadHistory), [downloadHistory]);
  useEffect(() => persistSavedSearches(savedSearches), [savedSearches]);
  useEffect(() => persistPreferences(preferences), [preferences]);

  const likedIdSet = useMemo(() => new Set(likedIds), [likedIds]);
  const favoriteIdSet = useMemo(() => new Set(favorites.map((v) => v.id)), [favorites]);
  const favoriteCreatorHandles = useMemo(
    () => new Set(favoriteCreators.map((c) => c.handle.toLowerCase())),
    [favoriteCreators]
  );
  const liveFavoriteCount = useMemo(
    () => favoriteCreators.filter((c) => c.isLive).length,
    [favoriteCreators]
  );

  const sortedSearchResults = useMemo(
    () => sortVideos(searchResults, sortBy),
    [searchResults, sortBy]
  );

  // Refs to prevent stale closures & infinite loops in polling effects
  const favoriteCreatorsRef = useRef(favoriteCreators);
  const notifiedKeysRef = useRef(notifiedLiveKeys);
  const liveNotifEnabledRef = useRef(preferences.liveNotifications);

  useEffect(() => {
    favoriteCreatorsRef.current = favoriteCreators;
  }, [favoriteCreators]);

  useEffect(() => {
    notifiedKeysRef.current = notifiedLiveKeys;
  }, [notifiedLiveKeys]);

  useEffect(() => {
    liveNotifEnabledRef.current = preferences.liveNotifications;
  }, [preferences.liveNotifications]);

  // Batch check favorite creators' live status & emit deduplicated notifications
  const checkFavoriteCreatorsLive = useCallback(
    async (silent = true) => {
      const creators = favoriteCreatorsRef.current;
      if (creators.length === 0) return;

      if (!silent) setCheckingFavoriteLives(true);
      try {
        const res = await fetch(apiUrl('/api/live/check-batch'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            handles: creators.map((c) => c.handle),
          }),
        });
        if (!res.ok) return;
        const data = (await res.json()) as { statuses?: TikTokLiveStatus[] };
        const statuses = Array.isArray(data.statuses) ? data.statuses : [];
        if (statuses.length === 0) return;

        const statusMap = new Map<string, TikTokLiveStatus>();
        statuses.forEach((s) => statusMap.set(s.handle.toLowerCase(), s));

        // Update live status on favorite creators
        setFavoriteCreators((prev) =>
          prev.map((c) => {
            const st = statusMap.get(c.handle.toLowerCase());
            if (!st) return c;
            return {
              ...c,
              isLive: st.isLive,
              liveStatus: st,
              avatarProxyUrl: st.avatarProxyUrl || c.avatarProxyUrl,
              nickname: st.nickname || c.nickname,
            };
          })
        );

        // Emit deduplicated alerts for newly detected LIVE streams
        if (liveNotifEnabledRef.current) {
          const seenKeys = new Set(notifiedKeysRef.current);
          const newKeys: string[] = [];
          const newEntries: LiveNotificationEntry[] = [];
          const today = getTodayKey();

          for (const st of statuses) {
            if (!st.isLive) continue;
            const dedupeKey = `${st.handle.toLowerCase()}:${st.roomId || today}`;
            if (seenKeys.has(dedupeKey)) continue;

            seenKeys.add(dedupeKey);
            newKeys.push(dedupeKey);
            newEntries.push({
              id: `${Date.now()}-${st.handle}`,
              key: dedupeKey,
              handle: st.handle,
              nickname: st.nickname,
              title: st.title,
              roomId: st.roomId,
              liveUrl: st.liveUrl,
              avatarProxyUrl: st.avatarProxyUrl,
              viewerCount: st.viewerCount,
              createdAt: new Date().toISOString(),
              read: false,
            });
          }

          if (newEntries.length > 0) {
            setNotifiedLiveKeys((prev) => [...prev, ...newKeys].slice(-200));
            setLiveNotifications((prev) => [...newEntries, ...prev].slice(0, 40));
            setLiveBannerAlert(newEntries[0]);

            // Native Browser Notification if user granted permission
            if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
              const first = newEntries[0];
              try {
                new Notification(`@${first.handle} canlı yayında!`, {
                  body: first.title || 'TikTok canlı yayını başladı.',
                  tag: first.key,
                });
              } catch {
                // Ignore Notification errors on restricted contexts
              }
            }
          }
        }

        if (!silent) {
          const liveCount = statuses.filter((s) => s.isLive).length;
          showToast(
            liveCount > 0
              ? `${liveCount} favori yayıncı şu anda canlı!`
              : 'Durumlar güncellendi — canlı yayıncı yok.'
          );
        }
      } catch {
        if (!silent) showToast('Canlı durumlar kontrol edilemedi.');
      } finally {
        if (!silent) setCheckingFavoriteLives(false);
      }
    },
    [showToast]
  );

  // Periodic polling every 60s when tab is visible
  useEffect(() => {
    const initialTimer = window.setTimeout(() => {
      if (!document.hidden && favoriteCreatorsRef.current.length > 0) {
        void checkFavoriteCreatorsLive(true);
      }
    }, 8000);

    const interval = window.setInterval(() => {
      if (!document.hidden && favoriteCreatorsRef.current.length > 0) {
        void checkFavoriteCreatorsLive(true);
      }
    }, 60000);

    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(interval);
    };
  }, [checkFavoriteCreatorsLive]);

  // Keep latest recording settings accessible inside polling callbacks
  useEffect(() => {
    recSettingsRef.current = recordingSettings;
  }, [recordingSettings]);

  // Fetch server-authoritative SQLite recordings, trash, active sessions, creators & notifications
  const fetchRecordingsState = useCallback(
    async (showLoader = false) => {
      if (showLoader) setRecordingsLoading(true);
      try {
        const res = await fetch(apiUrl('/api/recordings'));
        if (!res.ok) return;
        const data = await readJsonResponse<{
          recordings?: LiveRecordingRecord[];
          trash?: LiveRecordingRecord[];
          active?: LiveRecordingRecord[];
          storage?: StorageStatusInfo;
          settings?: RecordingSettings;
          favoriteCreators?: Array<{
            handle: string;
            nickname: string;
            avatarProxyUrl: string | null;
            profileUrl: string;
            verified: boolean;
            followerCount: number | null;
            autoRecord: boolean;
            addedAt: string;
            isLive: boolean;
            lastRecordedAt: string | null;
            recordingCount: number;
          }>;
          notifications?: RecordingNotificationItem[];
        }>(res);

        if (Array.isArray(data.recordings)) setRecordings(data.recordings);
        if (Array.isArray(data.trash)) setTrashRecordings(data.trash);
        if (Array.isArray(data.active)) setActiveRecordings(data.active);
        if (data.storage) setStorageStatus(data.storage);
        if (data.settings) setRecordingSettings(data.settings);

        // Hydrate server-side independent per-creator autoRecord & recording stats
        if (Array.isArray(data.favoriteCreators) && data.favoriteCreators.length > 0) {
          const dbMap = new Map(data.favoriteCreators.map((c) => [c.handle.toLowerCase(), c]));
          setFavoriteCreators((prev) => {
            let changed = false;
            const updated = prev.map((c) => {
              const row = dbMap.get(c.handle.toLowerCase());
              if (!row) return c;
              if (
                Boolean(c.autoRecord) !== Boolean(row.autoRecord) ||
                c.lastRecordedAt !== row.lastRecordedAt ||
                c.recordingCount !== row.recordingCount
              ) {
                changed = true;
                return {
                  ...c,
                  autoRecord: row.autoRecord,
                  lastRecordedAt: row.lastRecordedAt,
                  recordingCount: row.recordingCount,
                };
              }
              return c;
            });
            // On very first hydrate, also include creators saved in SQLite that aren't in localStorage yet
            if (!dbHydratedRef.current) {
              dbHydratedRef.current = true;
              const localKeys = new Set(prev.map((c) => c.handle.toLowerCase()));
              const missing = data.favoriteCreators!
                .filter((row) => !localKeys.has(row.handle.toLowerCase()))
                .map((row) => ({
                  handle: row.handle,
                  nickname: row.nickname,
                  avatarProxyUrl: row.avatarProxyUrl,
                  profileUrl: row.profileUrl,
                  verified: row.verified,
                  followerCount: row.followerCount,
                  addedAt: row.addedAt,
                  isLive: row.isLive,
                  liveStatus: null,
                  autoRecord: row.autoRecord,
                  lastRecordedAt: row.lastRecordedAt,
                  recordingCount: row.recordingCount,
                }));
              if (missing.length > 0) return [...missing, ...updated];
            }
            return changed ? updated : prev;
          });
        } else if (!dbHydratedRef.current) {
          dbHydratedRef.current = true;
        }

        // Emit deduplicated completion/failure/expiry/trash alerts (skip seeding old history on first load)
        const incomingNotifs = Array.isArray(data.notifications) ? data.notifications : [];
        if (seenRecNotifIdsRef.current === null) {
          seenRecNotifIdsRef.current = new Set(incomingNotifs.map((n) => n.id));
        } else {
          const seen = seenRecNotifIdsRef.current;
          const prefs = recSettingsRef.current || data.settings;
          for (const n of incomingNotifs) {
            if (seen.has(n.id)) continue;
            seen.add(n.id);
            const shouldNotify =
              (n.type === 'completed' && prefs?.notifyOnComplete !== false) ||
              ((n.type === 'failed' || n.type === 'warning' || n.type === 'storage') &&
                prefs?.notifyOnFailure !== false) ||
              ((n.type === 'archive_expiring' ||
                n.type === 'moved_to_trash' ||
                n.type === 'trash_expiring' ||
                n.type === 'purged') &&
                prefs?.notifyOnExpiring !== false) ||
              (n.type === 'started' && n.mode === 'auto') ||
              n.type === 'live';
            if (shouldNotify) {
              showToast(n.message);
              if (
                typeof Notification !== 'undefined' &&
                Notification.permission === 'granted' &&
                n.type !== 'warning'
              ) {
                try {
                  new Notification(`Canlı Yayın Kaydı · @${n.handle}`, {
                    body: n.message,
                    tag: n.id,
                  });
                } catch {
                  // ignore restricted context
                }
              }
            }
          }
        }
      } catch {
        // silent transient failure
      } finally {
        if (showLoader) setRecordingsLoading(false);
      }
    },
    [showToast]
  );

  const fetchAuthStatus = useCallback(async () => {
    setAuthLoading(true);
    try {
      const res = await fetch(oauthApiUrl('/api/auth/status'), { credentials: 'include' });
      if (!res.ok) {
        setAuthError(`Render OAuth servisi HTTP ${res.status} döndü.`);
        return;
      }
      const data = await readJsonResponse<TikTokAuthStatus>(res);
      setAuthStatus(data);
      setAuthError(null);
    } catch {
      setAuthError(
        'Render OAuth sunucusuna tarayıcıdan bağlanılamadı (CORS başlığı eksik veya sunucu yeniden dağıtılmadı). Güncel server.ts dosyasını Render’a deploy edin.'
      );
    } finally {
      setAuthLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchRecordingsState(true);
    void fetchAuthStatus();
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const authOutcome = params.get('tiktok_auth');
      if (authOutcome === 'success' || authOutcome === 'error') {
        if (authOutcome === 'success') {
          showToast('TikTok hesabınız başarıyla bağlandı.');
        } else {
          setAuthError('TikTok girişi tamamlanamadı. Lütfen tekrar deneyin.');
        }
        params.delete('tiktok_auth');
        const nextQuery = params.toString();
        const nextUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}${window.location.hash}`;
        window.history.replaceState({}, '', nextUrl);
      }
    }
  }, [fetchRecordingsState, fetchAuthStatus, showToast]);

  // Immediately refresh recordings & auth when user returns to the app/tab
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void fetchRecordingsState(false);
      }
    };
    const onFocus = () => {
      void fetchRecordingsState(false);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onFocus);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onFocus);
    };
  }, [fetchRecordingsState]);

  // Poll faster (5s) while recording is active so timer & file size stay fresh
  const hasActiveRecordings = activeRecordings.length > 0;
  useEffect(() => {
    const delayMs = hasActiveRecordings ? 5000 : 25000;
    const id = window.setInterval(() => {
      if (!document.hidden || hasActiveRecordings) {
        void fetchRecordingsState(false);
      }
    }, delayMs);
    return () => window.clearInterval(id);
  }, [hasActiveRecordings, fetchRecordingsState]);

  // Sync favorite creators metadata to SQLite whenever the list changes
  const favoriteCreatorsSyncKey = useMemo(
    () =>
      favoriteCreators
        .map((c) => `${c.handle.toLowerCase()}:${c.autoRecord ? 1 : 0}`)
        .sort()
        .join(','),
    [favoriteCreators]
  );

  useEffect(() => {
    if (!dbHydratedRef.current) return;
    if (favoriteCreators.length === 0) return;
    void fetch(apiUrl('/api/favorites/creators'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        creators: favoriteCreators.map((c) => ({
          handle: c.handle,
          nickname: c.nickname,
          avatarProxyUrl: c.avatarProxyUrl,
          profileUrl: c.profileUrl,
          verified: c.verified,
          followerCount: c.followerCount,
          addedAt: c.addedAt,
          isLive: c.isLive,
          autoRecord: Boolean(c.autoRecord),
        })),
      }),
    }).catch(() => {
      // offline — retried automatically when online
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [favoriteCreatorsSyncKey]);

  // Trigger immediate background auto-check
  const handleCheckAutoNow = useCallback(async () => {
    try {
      showToast('Favori yayıncılar kontrol ediliyor…');
      const res = await fetch(apiUrl('/api/recordings/check-now'), { method: 'POST' });
      if (!res.ok) {
        showToast('Kontrol sırasında hata oluştu.');
        return;
      }
      const data = (await res.json()) as { checked?: number; started?: string[] };
      await fetchRecordingsState(false);
      if (data.started && data.started.length > 0) {
        showToast(`Otomatik kayıt başlatıldı: ${data.started.map((h) => `@${h}`).join(', ')}`);
      } else {
        showToast(`${data.checked ?? 0} açık yayıncı kontrol edildi — yeni başlatılan kayıt yok.`);
      }
    } catch {
      showToast('Bağlantı yok — internet gelince otomatik kontrol edilecek.');
    }
  }, [fetchRecordingsState, showToast]);

  // Automatically reconnect & check auto-recording queue when internet returns!
  useEffect(() => {
    const onBackOnline = () => {
      void fetchRecordingsState(false);
      void handleCheckAutoNow();
    };
    window.addEventListener('online', onBackOnline);
    return () => window.removeEventListener('online', onBackOnline);
  }, [fetchRecordingsState, handleCheckAutoNow]);

  const handleToggleAutoRecordCreator = useCallback(
    (handle: string) => {
      const key = handle.toLowerCase();
      let nextVal = false;
      setFavoriteCreators((prev) =>
        prev.map((c) => {
          if (c.handle.toLowerCase() !== key) return c;
          nextVal = !c.autoRecord;
          return { ...c, autoRecord: nextVal };
        })
      );
      void fetch(apiUrl(`/api/favorites/creators/${encodeURIComponent(key)}/auto-record`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: nextVal }),
      })
        .then(() => {
          showToast(
            nextVal
              ? `@${handle} · OTOMATİK KAYIT AÇIK`
              : `@${handle} · OTOMATİK KAYIT KAPALI`
          );
          if (nextVal) void fetchRecordingsState(false);
        })
        .catch(() => showToast('Ayar sunucuya kaydedilemedi; çevrimdışı moddasınız.'));
    },
    [fetchRecordingsState, showToast]
  );

  const handleAddFavoriteByHandle = useCallback(
    async (rawHandle: string) => {
      const clean = rawHandle.trim().replace(/^@/, '').toLowerCase();
      if (!clean) return;
      if (favoriteCreators.some((c) => c.handle.toLowerCase() === clean)) {
        showToast(`@${clean} zaten listenizde.`);
        return;
      }

      let nickname = clean;
      let avatarProxyUrl: string | null = null;
      let verified = false;
      let followerCount: number | null = null;
      let isLive = false;
      let liveStatus: TikTokLiveStatus | null = null;

      try {
        const res = await fetch(apiUrl(`/api/live/status/${encodeURIComponent(clean)}?verify=0`));
        if (res.ok) {
          const data = (await res.json()) as { status?: TikTokLiveStatus };
          if (data.status) {
            nickname = data.status.nickname || clean;
            avatarProxyUrl = data.status.avatarProxyUrl;
            isLive = data.status.isLive;
            liveStatus = data.status;
          }
        }
      } catch {
        // still allow adding handle cleanly so SQLite tracks it when reachable
      }

      const entry: FavoriteCreator = {
        handle: clean,
        nickname,
        avatarProxyUrl,
        profileUrl: `https://www.tiktok.com/@${clean}`,
        verified,
        followerCount,
        addedAt: new Date().toISOString(),
        isLive,
        liveStatus,
        autoRecord: false, // Each creator starts independently OFF until user enables!
      };

      setFavoriteCreators((prev) => [entry, ...prev]);
      showToast(`@${clean} Favori Yayınlarım listesine eklendi.`);
    },
    [favoriteCreators, showToast]
  );

  const handleStartRecording = useCallback(
    async (
      handle: string,
      quality: RecordingQualityPref,
      exemptFromAutoDelete?: boolean
    ): Promise<LiveRecordingRecord | null> => {
      const connType =
        typeof navigator !== 'undefined' &&
        'connection' in navigator &&
        (navigator as Navigator & { connection?: { type?: string } }).connection?.type;
      if (recSettingsRef.current?.wifiOnlyNotice && connType === 'cellular') {
        showToast('Uyarı: Mobil veri bağlantısı algılandı (Wi-Fi önerilir).');
      }

      const res = await fetch(apiUrl('/api/recordings/start'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ handle, quality, mode: 'manual', exemptFromAutoDelete }),
      });
      const data = (await res.json()) as { recording?: LiveRecordingRecord; error?: string };
      if (!res.ok || !data.recording) {
        throw new Error(data.error || 'Kayıt başlatılamadı.');
      }
      showToast(`@${handle} canlı yayın kaydı başlatıldı.`);
      await fetchRecordingsState(false);
      return data.recording;
    },
    [fetchRecordingsState, showToast]
  );

  const handlePauseRecording = useCallback(
    async (id: string) => {
      const res = await fetch(apiUrl(`/api/recordings/${encodeURIComponent(id)}/pause`), {
        method: 'POST',
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || 'Kayıt duraklatılamadı.');
      }
      showToast('Kayıt duraklatıldı.');
      await fetchRecordingsState(false);
    },
    [fetchRecordingsState, showToast]
  );

  const handleResumeRecording = useCallback(
    async (id: string) => {
      const res = await fetch(apiUrl(`/api/recordings/${encodeURIComponent(id)}/resume`), {
        method: 'POST',
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || 'Kayıt devam ettirilemedi.');
      }
      showToast('Kayıt devam ediyor.');
      await fetchRecordingsState(false);
    },
    [fetchRecordingsState, showToast]
  );

  const handleStopRecording = useCallback(
    async (id: string): Promise<LiveRecordingRecord | null> => {
      const res = await fetch(apiUrl(`/api/recordings/${encodeURIComponent(id)}/stop`), {
        method: 'POST',
      });
      const data = (await res.json().catch(() => ({}))) as {
        recording?: LiveRecordingRecord;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || 'Kayıt durdurulamadı.');
      }
      if (data.recording?.status === 'completed') {
        showToast('MP4 kayıt Tamamlanan Kayıtlar arşivine eklendi.');
      }
      await fetchRecordingsState(false);
      return data.recording ?? null;
    },
    [fetchRecordingsState, showToast]
  );

  const handleContinueRecording = useCallback(
    async (id: string) => {
      const res = await fetch(apiUrl(`/api/recordings/${encodeURIComponent(id)}/continue`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = (await res.json().catch(() => ({}))) as {
        recording?: LiveRecordingRecord;
        error?: string;
      };
      if (!res.ok || !data.recording) {
        showToast(data.error || 'Yeni kayıt parçası başlatılamadı.');
        return;
      }
      showToast(
        `@${data.recording.handle} Part ${data.recording.partNumber} kaydı kaldığı yerden başlatıldı.`
      );
      await fetchRecordingsState(false);
    },
    [fetchRecordingsState, showToast]
  );

  const handleMergeRecordings = useCallback(
    async (opts: {
      groupId?: string;
      recordingIds?: string[];
      customTitle?: string;
      deleteSources?: boolean;
    }) => {
      showToast('Kayıt parçaları birleştiriliyor ve doğrulanıyor…');
      const res = await fetch(apiUrl('/api/recordings/merge'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(opts),
      });
      const data = (await res.json().catch(() => ({}))) as {
        recording?: LiveRecordingRecord;
        method?: string;
        error?: string;
      };
      if (!res.ok || !data.recording) {
        showToast(data.error || 'Parçalar birleştirilemedi.');
        return;
      }
      showToast(
        data.method === 'lossless_copy'
          ? 'Parçalar kayıpsız olarak tek MP4 dosyasında birleştirildi.'
          : 'Parçalar kalite uyarlamalı (H.264/AAC senkron) olarak tek MP4 dosyasında birleştirildi.'
      );
      await fetchRecordingsState(false);
    },
    [fetchRecordingsState, showToast]
  );

  const handleRenameRecording = useCallback(
    async (id: string, title: string) => {
      const res = await fetch(apiUrl(`/api/recordings/${encodeURIComponent(id)}`), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customTitle: title }),
      });
      if (!res.ok) {
        showToast('Kayıt adı güncellenemedi.');
        return;
      }
      showToast('Kayıt başlığı güncellendi.');
      await fetchRecordingsState(false);
    },
    [fetchRecordingsState, showToast]
  );

  const handleToggleExemptRecording = useCallback(
    async (id: string, nextExempt: boolean) => {
      const res = await fetch(apiUrl(`/api/recordings/${encodeURIComponent(id)}`), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ exemptFromAutoDelete: nextExempt }),
      });
      if (!res.ok) {
        showToast('Muafiyet güncellenemedi.');
        return;
      }
      showToast(
        nextExempt
          ? 'Kayıt otomatik silmeden muaf tutuldu (kalıcı).'
          : 'Kayıt 24 saatlik arşiv kuralına geri alındı.'
      );
      await fetchRecordingsState(false);
    },
    [fetchRecordingsState, showToast]
  );

  const handleMoveRecordingToTrash = useCallback(
    async (id: string) => {
      const res = await fetch(apiUrl(`/api/recordings/${encodeURIComponent(id)}/trash`), {
        method: 'POST',
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        showToast(data.error || 'Çöp kutusuna taşınamadı.');
        return;
      }
      showToast('Kayıt Çöp Kutusu’na taşındı (15 gün saklanır).');
      await fetchRecordingsState(false);
    },
    [fetchRecordingsState, showToast]
  );

  const handleRestoreRecordingFromTrash = useCallback(
    async (id: string) => {
      const res = await fetch(apiUrl(`/api/recordings/${encodeURIComponent(id)}/restore`), {
        method: 'POST',
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        showToast(data.error || 'Kayıt geri yüklenemedi.');
        return;
      }
      showToast('Kayıt doğrulandı ve Tamamlanan Kayıtlar’a geri yüklendi.');
      await fetchRecordingsState(false);
    },
    [fetchRecordingsState, showToast]
  );

  const handleDeleteRecording = useCallback(
    async (id: string) => {
      const res = await fetch(apiUrl(`/api/recordings/${encodeURIComponent(id)}`), {
        method: 'DELETE',
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        showToast(data.error || 'Kayıt silinemedi.');
        return;
      }
      showToast('Kayıt kalıcı olarak silindi.');
      await fetchRecordingsState(false);
    },
    [fetchRecordingsState, showToast]
  );

  const handleRepairRecording = useCallback(
    async (id: string) => {
      showToast('Kayıt FFmpeg ile doğrulanıyor ve onarılıyor…');
      try {
        const res = await fetch(apiUrl(`/api/recordings/${encodeURIComponent(id)}/repair`), {
          method: 'POST',
        });
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          repaired?: boolean;
          recording?: LiveRecordingRecord;
        };
        if (!res.ok) {
          showToast(data.error || 'Kayıt onarılamadı.');
        } else if (data.recording?.recordingState === 'ready') {
          showToast(
            data.repaired
              ? 'Kayıt başarıyla onarıldı ve oynatmaya hazır.'
              : 'Kayıt doğrulandı ve oynatılabilir durumda.'
          );
        } else {
          showToast(data.recording?.errorMessage || 'Kayıt hâlâ oynatılamıyor.');
        }
        await fetchRecordingsState(false);
      } catch {
        showToast('Onarım sırasında bağlantı hatası oluştu.');
      }
    },
    [fetchRecordingsState, showToast]
  );

  const handleSyncRecordings = useCallback(async () => {
    setRecordingsLoading(true);
    try {
      const res = await fetch(apiUrl('/api/recordings/sync'), { method: 'POST' });
      const data = (await res.json().catch(() => ({}))) as {
        recovered?: number;
        adopted?: number;
        reverified?: number;
      };
      if (!res.ok) {
        showToast('Disk eşitlemesi tamamlanamadı.');
      } else {
        const total = (data.recovered || 0) + (data.adopted || 0) + (data.reverified || 0);
        showToast(
          total > 0
            ? `Disk eşitlendi: ${data.adopted || 0} bulundu, ${data.recovered || 0} kurtarıldı, ${data.reverified || 0} doğrulandı.`
            : 'Tüm kayıtlar disk ile güncel ve doğrulanmış.'
        );
      }
      await fetchRecordingsState(false);
    } catch {
      showToast('Disk eşitlemesi sırasında ağ hatası oluştu.');
    } finally {
      setRecordingsLoading(false);
    }
  }, [fetchRecordingsState, showToast]);

  const handleUpdateRecordingSettings = useCallback(
    async (partial: Partial<RecordingSettings>) => {
      try {
        const res = await fetch(apiUrl('/api/recordings/settings'), {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(partial),
        });
        if (!res.ok) {
          showToast('Kayıt ayarları kaydedilemedi.');
          return;
        }
        const data = (await res.json()) as { settings?: RecordingSettings };
        if (data.settings) setRecordingSettings(data.settings);
        showToast('Kayıt ayarları güncellendi.');
        await fetchRecordingsState(false);
      } catch {
        showToast('Kayıt ayarları kaydedilemedi.');
      }
    },
    [fetchRecordingsState, showToast]
  );

  // Load curated feed tab (Keşfet / Sana Özel / Popüler)
  const loadFeedTab = useCallback(
    async (tab: FeedTab, page = 1, append = false) => {
      setCustomFeedSource('tab');
      setActiveFeedTab(tab);
      setFeedError(null);
      if (append) {
        setFeedLoadingMore(true);
      } else {
        setFeedLoading(true);
        setFeedStartIndex(0);
      }

      try {
        const interestHint =
          tab === 'foryou'
            ? savedSearches[0]?.query || watchHistory[0]?.video.category || undefined
            : undefined;
        const excludeIds = append ? feedVideos.map((v) => v.id) : [];

        const res = await fetch(apiUrl('/api/feed'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tab,
            page,
            language: preferences.language,
            excludeIds,
            interestHint,
          }),
        });
        const data = await readJsonResponse<Partial<SearchResponsePayload> & { error?: string }>(res);
        if (!res.ok) throw new Error(data.error || 'Akış yüklenemedi.');

        const incoming = data.results ?? [];
        if (append) {
          setFeedVideos((prev) => {
            const seen = new Set(prev.map((x) => x.id));
            return [...prev, ...incoming.filter((x) => !seen.has(x.id))];
          });
        } else {
          setFeedVideos(incoming);
        }
        setFeedPage(page);
        setFeedHasMore(Boolean(data.hasMore));
      } catch (err) {
        if (!append) setFeedVideos([]);
        setFeedError(err instanceof Error ? err.message : 'Video akışı yüklenirken hata oluştu.');
      } finally {
        setFeedLoading(false);
        setFeedLoadingMore(false);
      }
    },
    [feedVideos, preferences.language, savedSearches, watchHistory]
  );

  // Initial feed load on mount
  useEffect(() => {
    void loadFeedTab('discover', 1, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Smart Search execution
  const executeSearch = useCallback(
    async (opts?: {
      queryOverride?: string;
      langOverride?: 'tr' | 'all';
      strictOverride?: boolean;
      pageOverride?: number;
      append?: boolean;
    }) => {
      const targetQuery = (opts?.queryOverride ?? searchQuery).trim();
      if (!targetQuery) return;
      const targetLang = opts?.langOverride ?? searchLanguage;
      const targetStrict = opts?.strictOverride ?? strictRelevance;
      const targetPage = opts?.pageOverride ?? 1;
      const append = Boolean(opts?.append);

      setScreen('search');
      setSearchError(null);

      // Direct TikTok URL inspect
      if (!append && looksLikeTikTokUrl(targetQuery)) {
        setSearchLoading(true);
        setActiveQueryLabel(targetQuery);
        try {
          const res = await fetch(apiUrl('/api/video/inspect'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: targetQuery }),
          });
          const data = await readJsonResponse<{ video?: TikTokVideoItem; error?: string }>(res);
          if (!res.ok || !data.video) {
            throw new Error(data.error || 'Video bağlantısı doğrulanamadı.');
          }
          setSearchResults([data.video]);
          setSearchExpansion(null);
          setSearchStats({
            candidatesFound: 1,
            verifiedCount: 1,
            filteredOutCount: 0,
            duplicatesRemoved: 0,
            metricsAvailableCount: 1,
          });
          setSearchHasMore(false);
          setFeedVideos([data.video]);
          setFeedStartIndex(0);
          setCustomFeedSource('search');
          setScreen('feed');
        } catch (err) {
          setSearchResults([]);
          setSearchError(err instanceof Error ? err.message : 'Bağlantı doğrulanamadı.');
        } finally {
          setSearchLoading(false);
        }
        return;
      }

      if (append) {
        setSearchLoadingMore(true);
      } else {
        setSearchLoading(true);
        setActiveQueryLabel(targetQuery);
      }

      try {
        const excludeIds = append ? searchResults.map((v) => v.id) : [];
        const res = await fetch(apiUrl('/api/search'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            query: targetQuery,
            language: targetLang,
            page: targetPage,
            excludeIds,
            strictRelevance: targetStrict,
          }),
        });
        const data = await readJsonResponse<Partial<SearchResponsePayload> & { error?: string }>(res);
        if (!res.ok) throw new Error(data.error || 'Arama sırasında bir hata oluştu.');

        const incoming = data.results ?? [];
        if (append) {
          setSearchResults((prev) => {
            const seen = new Set(prev.map((x) => x.id));
            return [...prev, ...incoming.filter((x) => !seen.has(x.id))];
          });
        } else {
          setSearchResults(incoming);
          setSearchExpansion(data.expansion ?? null);
          setSearchStats(data.stats ?? null);
          setSearchDataNotice(data.dataNotice ?? '');
        }
        setSearchPage(targetPage);
        setSearchHasMore(Boolean(data.hasMore));
      } catch (err) {
        if (!append) {
          setSearchResults([]);
          setSearchExpansion(null);
        }
        setSearchError(err instanceof Error ? err.message : 'Arama tamamlanamadı.');
      } finally {
        setSearchLoading(false);
        setSearchLoadingMore(false);
      }
    },
    [searchLanguage, searchQuery, searchResults, strictRelevance]
  );

  // TikTok User Search execution
  const executeUserSearch = useCallback(
    async (override?: string) => {
      const target = (override ?? userSearchQuery).trim();
      if (target.length < 2) return;

      setUserSearchLoading(true);
      setUserSearchError(null);
      setUserHasSearched(true);

      try {
        const res = await fetch(apiUrl('/api/users/search'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: target }),
        });
        const data = await readJsonResponse<{ users?: TikTokUserProfile[]; error?: string }>(res);
        if (!res.ok) throw new Error(data.error || 'Kullanıcı araması başarısız oldu.');
        const users = data.users ?? [];
        setUserSearchResults(users);

        if (users.length > 0) {
          const top = users[0];
          setUserSearchHistory((prev) => {
            const without = prev.filter((x) => x.handle.toLowerCase() !== top.handle.toLowerCase());
            return [
              {
                id: `${Date.now()}`,
                handle: top.handle,
                nickname: top.nickname,
                avatarProxyUrl: top.avatarProxyUrl,
                timestamp: new Date().toISOString(),
              },
              ...without,
            ].slice(0, 20);
          });
        }
      } catch (err) {
        setUserSearchResults([]);
        setUserSearchError(err instanceof Error ? err.message : 'Kullanıcılar getirilemedi.');
      } finally {
        setUserSearchLoading(false);
      }
    },
    [userSearchQuery]
  );

  // Navigation helpers
  const openCreatorProfile = useCallback(
    (handle: string, initialProfile?: TikTokUserProfile) => {
      const clean = handle.trim().replace(/^@/, '');
      if (!clean) return;
      if (screen !== 'creator') {
        setCreatorReturnScreen(screen);
      }
      setSelectedCreatorHandle(clean);
      setSelectedCreatorInitial(initialProfile ?? null);
      setScreen('creator');
    },
    [screen]
  );

  const handleToggleMute = useCallback(() => {
    setIsMuted((prev) => {
      const next = !prev;
      audioManager.setMuted(next);
      return next;
    });
  }, []);

  const handleToggleLike = useCallback((video: TikTokVideoItem) => {
    setLikedIds((prev) => {
      if (prev.includes(video.id)) return prev.filter((id) => id !== video.id);
      return [video.id, ...prev];
    });
  }, []);

  const handleToggleFavoriteVideo = useCallback(
    (video: TikTokVideoItem) => {
      setFavorites((prev) => {
        if (prev.some((x) => x.id === video.id)) {
          showToast('Video favorilerden çıkarıldı.');
          return prev.filter((x) => x.id !== video.id);
        }
        showToast('Video favorilere eklendi.');
        return [video, ...prev];
      });
    },
    [showToast]
  );

  const handleToggleFavoriteCreator = useCallback(
    (profile: TikTokUserProfile) => {
      const key = profile.handle.toLowerCase();
      setFavoriteCreators((prev) => {
        if (prev.some((c) => c.handle.toLowerCase() === key)) {
          showToast(`@${profile.handle} favori yayıncılardan çıkarıldı.`);
          return prev.filter((c) => c.handle.toLowerCase() !== key);
        }
        showToast(`@${profile.handle} favori yayıncılara eklendi.`);
        return [
          {
            handle: profile.handle,
            nickname: profile.nickname,
            avatarProxyUrl: profile.avatarProxyUrl,
            profileUrl: profile.profileUrl,
            verified: profile.verified,
            followerCount: profile.followerCount,
            addedAt: new Date().toISOString(),
            isLive: profile.isLive,
            liveStatus: profile.liveStatus,
          },
          ...prev,
        ];
      });
    },
    [showToast]
  );

  const handleToggleFavoriteFromLive = useCallback(
    (live: TikTokLiveStatus) => {
      const key = live.handle.toLowerCase();
      setFavoriteCreators((prev) => {
        if (prev.some((c) => c.handle.toLowerCase() === key)) {
          showToast(`@${live.handle} favori yayıncılardan çıkarıldı.`);
          return prev.filter((c) => c.handle.toLowerCase() !== key);
        }
        showToast(`@${live.handle} favori yayıncılara eklendi.`);
        return [
          {
            handle: live.handle,
            nickname: live.nickname || live.handle,
            avatarProxyUrl: live.avatarProxyUrl,
            profileUrl: `https://www.tiktok.com/@${live.handle}`,
            verified: false,
            followerCount: null,
            addedAt: new Date().toISOString(),
            isLive: live.isLive,
            liveStatus: live,
          },
          ...prev,
        ];
      });
    },
    [showToast]
  );

  const handleCopyLink = useCallback(
    async (url: string) => {
      try {
        await navigator.clipboard.writeText(url);
        showToast('Bağlantı kopyalandı.');
      } catch {
        showToast('Bağlantı kopyalanamadı.');
      }
    },
    [showToast]
  );

  const handleShareVideo = useCallback(
    async (video: TikTokVideoItem) => {
      try {
        if (typeof navigator.share === 'function') {
          await navigator.share({
            title: `@${video.authorHandle} — TikTok`,
            text: video.title,
            url: video.url,
          });
          return;
        }
      } catch {
        // Fallback to clipboard copy
      }
      await handleCopyLink(video.url);
    },
    [handleCopyLink]
  );

  const handleVideoViewed = useCallback((video: TikTokVideoItem) => {
    setWatchHistory((prev) => {
      if (prev[0]?.video.id === video.id) return prev;
      const without = prev.filter((w) => w.video.id !== video.id);
      return [{ video, watchedAt: new Date().toISOString() }, ...without].slice(0, 60);
    });
  }, []);

  const handleSaveCurrentSearch = useCallback(() => {
    const q = (activeQueryLabel || searchQuery).trim();
    if (!q) return;
    setSavedSearches((prev) => {
      const without = prev.filter((s) => s.query.toLowerCase() !== q.toLowerCase());
      return [
        {
          id: `${Date.now()}`,
          query: q,
          language: searchLanguage,
          resultCount: searchResults.length,
          timestamp: new Date().toISOString(),
        },
        ...without,
      ].slice(0, 40);
    });
    showToast('Arama kaydedildi.');
  }, [activeQueryLabel, searchLanguage, searchQuery, searchResults.length, showToast]);

  const handleOpenVideosInFeed = useCallback(
    (
      videos: TikTokVideoItem[],
      index: number,
      source: 'search' | 'profile' | 'favorites' | 'creator'
    ) => {
      setFeedVideos(videos);
      setFeedStartIndex(index);
      setCustomFeedSource(source);
      setScreen('feed');
    },
    []
  );

  const handleEnterLive = useCallback((live: TikTokLiveStatus, nickname?: string) => {
    audioManager.pauseAll();
    setActiveLiveRoom({ live, nickname });
  }, []);

  const handleOpenLiveFromNotification = useCallback(
    async (entry: LiveNotificationEntry) => {
      setLiveBannerAlert(null);
      try {
        const res = await fetch(apiUrl(`/api/live/status/${encodeURIComponent(entry.handle)}`));
        if (res.ok) {
          const data = (await res.json()) as { status?: TikTokLiveStatus };
          if (data.status) {
            handleEnterLive(data.status, entry.nickname);
            return;
          }
        }
      } catch {
        // Fallback open with last snapshot
      }
      handleEnterLive(
        {
          handle: entry.handle,
          nickname: entry.nickname,
          avatarUrl: null,
          avatarProxyUrl: entry.avatarProxyUrl,
          isLive: true,
          statusCode: 2,
          roomId: entry.roomId,
          title: entry.title,
          viewerCount: entry.viewerCount,
          coverUrl: null,
          coverProxyUrl: entry.avatarProxyUrl,
          liveUrl: entry.liveUrl,
          startedAt: null,
          languageHint: 'und',
          playbackSupported: false,
          streamAvailable: false,
          streamFormat: 'none',
          streamProxyUrl: null,
          streamQuality: null,
          streamResolution: null,
          streamCodec: null,
          streamMimeType: null,
          streamOptions: [],
          embedSupported: false,
          errorCode: null,
          errorMessage: null,
          statusNote: 'Canlı yayın durumu güncelleniyor…',
          checkedAt: new Date().toISOString(),
          streamCheckedAt: null,
        },
        entry.nickname
      );
    },
    [handleEnterLive]
  );

  return (
    <div className="relative min-h-screen bg-[#000000] text-[#F5F5F7]">
      {/* Offline alert banner */}
      {!isOnline && (
        <div className="fixed top-14 inset-x-0 z-50 flex items-center justify-center gap-2 bg-[#EC4899]/90 py-1.5 text-xs font-semibold text-white">
          <WifiOff className="h-3.5 w-3.5" />
          İnternet bağlantısı yok — çevrimdışı moddasınız.
        </div>
      )}

      {/* Live notification banner (when a favorite creator goes LIVE) */}
      {liveBannerAlert && (
        <div
          role="alert"
          className="fixed top-16 left-1/2 z-50 flex w-[calc(100%-24px)] max-w-md -translate-x-1/2 items-center justify-between gap-3 rounded-2xl border border-[#EF4444]/60 bg-[#140A0D]/95 px-4 py-3 shadow-2xl backdrop-blur-xl animate-fade-up"
        >
          <div className="flex items-center gap-3 min-w-0">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#EF4444]/25 text-[#EF4444]">
              <Radio className="h-4 w-4 animate-pulse" />
            </span>
            <div className="min-w-0">
              <p className="text-xs font-bold text-white truncate">
                @{liveBannerAlert.handle} canlı yayında!
              </p>
              <p className="text-[11px] text-zinc-300 truncate">
                {liveBannerAlert.title || 'Hemen katılmak için dokunun'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void handleOpenLiveFromNotification(liveBannerAlert)}
              className="rounded-lg bg-[#EF4444] px-3 py-1.5 text-[11px] font-bold text-white hover:bg-[#DC2626]"
            >
              Yayına Gir
            </button>
            <button
              type="button"
              onClick={() => setLiveBannerAlert(null)}
              aria-label="Bildirimi kapat"
              className="rounded-lg p-1 text-zinc-400 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* TOP NAVIGATION BAR (Arama · Keşfet · Sana Özel · Popüler + Profil) */}
      <header className="fixed top-0 inset-x-0 z-40 h-14 bg-gradient-to-b from-black/92 via-black/68 to-transparent backdrop-blur-md">
        <div className="mx-auto flex h-full max-w-7xl items-center justify-between px-3 sm:px-6">
          <button
            type="button"
            onClick={() => {
              setScreen('search');
              window.setTimeout(() => searchInputRef.current?.focus(), 80);
            }}
            aria-label="Arama aç"
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs sm:text-sm font-medium whitespace-nowrap shrink-0 transition-colors ${
              screen === 'search'
                ? 'text-white bg-white/15'
                : 'text-zinc-300 hover:text-white hover:bg-white/10'
            }`}
          >
            <Search className="h-4 w-4 text-[#38BDF8]" />
            <span>Arama</span>
          </button>

          <nav aria-label="Akış sekmeleri" className="flex items-center gap-4 sm:gap-6 text-sm font-semibold">
            {(
              [
                { id: 'discover', label: 'Keşfet' },
                { id: 'foryou', label: 'Sana Özel' },
                { id: 'popular', label: 'Popüler' },
              ] as Array<{ id: FeedTab; label: string }>
            ).map((tab) => {
              const active = screen === 'feed' && customFeedSource === 'tab' && activeFeedTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setScreen('feed');
                    if (activeFeedTab !== tab.id || customFeedSource !== 'tab' || feedVideos.length === 0) {
                      void loadFeedTab(tab.id, 1, false);
                    }
                  }}
                  className={`relative py-1 whitespace-nowrap shrink-0 transition-colors ${
                    active ? 'text-white' : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {tab.label}
                  {active && (
                    <span className="absolute inset-x-0 -bottom-0.5 h-[2px] rounded-full bg-gradient-to-r from-[#A855F7] via-[#38BDF8] to-[#EC4899]" />
                  )}
                </button>
              );
            })}
          </nav>

          <button
            type="button"
            onClick={() => setScreen('profile')}
            aria-label="Profil ve kütüphane"
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs sm:text-sm font-medium whitespace-nowrap shrink-0 transition-colors ${
              screen === 'profile'
                ? 'text-white bg-white/15'
                : 'text-zinc-300 hover:text-white hover:bg-white/10'
            }`}
          >
            <User className="h-4 w-4 text-[#A855F7]" />
            <span className="hidden sm:inline">Kütüphane</span>
          </button>
        </div>
      </header>

      {/* SCREEN 1: FULL-SCREEN 9:16 VERTICAL SWIPE FEED */}
      {screen === 'feed' && (
        <main className="h-[100dvh] w-full bg-black pb-[60px] md:pb-[64px]">
          {feedLoading ? (
            <div className="flex h-full w-full flex-col items-center justify-center bg-black px-6 text-center">
              <div className="h-12 w-12 rounded-full border-2 border-white/15 border-t-[#A855F7] border-r-[#38BDF8] border-b-[#EC4899] animate-spin-smooth" />
              <p className="mt-4 font-display text-base font-semibold text-white">
                {activeFeedTab === 'popular'
                  ? 'Popüler TikTok videoları hazırlanıyor'
                  : activeFeedTab === 'foryou'
                  ? 'Sana özel akış oluşturuluyor'
                  : 'Keşfet akışı yükleniyor'}
              </p>
              <p className="mt-1 text-xs text-zinc-400">
                Gerçek videolar ve oynatma akışları doğrulanıyor…
              </p>
            </div>
          ) : feedError || feedVideos.length === 0 ? (
            <div className="flex h-full w-full flex-col items-center justify-center bg-black px-6 text-center">
              <p className="font-display text-lg font-semibold text-white">
                {feedError || 'Bu akışta gösterilecek video bulunamadı'}
              </p>
              <div className="mt-5 flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => void loadFeedTab(activeFeedTab, 1, false)}
                  className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-[#A855F7] to-[#EC4899] px-5 py-2.5 text-sm font-semibold text-white"
                >
                  <RefreshCw className="h-4 w-4" />
                  Yeniden Dene
                </button>
                <button
                  type="button"
                  onClick={() => setScreen('search')}
                  className="rounded-xl border border-white/15 px-5 py-2.5 text-sm font-medium text-white hover:bg-white/10"
                >
                  Arama Yap
                </button>
              </div>
            </div>
          ) : (
            <VerticalFeedPlayer
              videos={feedVideos}
              initialIndex={feedStartIndex}
              autoplay={preferences.autoplay}
              isMuted={isMuted}
              likedIds={likedIdSet}
              favoriteIds={favoriteIdSet}
              hasMore={
                customFeedSource === 'tab'
                  ? feedHasMore
                  : customFeedSource === 'search'
                  ? searchHasMore
                  : false
              }
              isLoadingMore={customFeedSource === 'tab' ? feedLoadingMore : searchLoadingMore}
              onToggleMute={handleToggleMute}
              onToggleLike={handleToggleLike}
              onToggleFavorite={handleToggleFavoriteVideo}
              onOpenComments={(v) => setCommentsVideo(v)}
              onShareVideo={handleShareVideo}
              onOpenDownload={(v) => setDownloadVideo(v)}
              onSelectHashtag={(tag) => {
                setSearchQuery(tag);
                void executeSearch({ queryOverride: tag, pageOverride: 1, append: false });
              }}
              onOpenCreator={(handle) => openCreatorProfile(handle)}
              onVideoViewed={handleVideoViewed}
              onLoadMore={() => {
                if (customFeedSource === 'tab') {
                  void loadFeedTab(activeFeedTab, feedPage + 1, true);
                } else if (customFeedSource === 'search') {
                  void executeSearch({
                    queryOverride: activeQueryLabel,
                    pageOverride: searchPage + 1,
                    append: true,
                  });
                }
              }}
              onCloseBack={
                customFeedSource === 'search'
                  ? () => setScreen('search')
                  : customFeedSource === 'profile'
                  ? () => setScreen('profile')
                  : customFeedSource === 'favorites'
                  ? () => setScreen('favorites')
                  : customFeedSource === 'creator'
                  ? () => setScreen('creator')
                  : undefined
              }
            />
          )}
        </main>
      )}

      {/* SCREEN 2: SMART AI SEARCH & RESULTS GRID */}
      {screen === 'search' && (
        <div className="pb-16">
          <SearchView
            query={searchQuery}
            onQueryChange={setSearchQuery}
            language={searchLanguage}
            onLanguageChange={setSearchLanguage}
            sortBy={sortBy}
            onSortChange={setSortBy}
            strictRelevance={strictRelevance}
            onStrictRelevanceChange={(next) => {
              setStrictRelevance(next);
              if (activeQueryLabel) {
                void executeSearch({
                  queryOverride: activeQueryLabel,
                  strictOverride: next,
                  pageOverride: 1,
                  append: false,
                });
              }
            }}
            onSearch={(overrideQuery, overrideLang) =>
              void executeSearch({
                queryOverride: overrideQuery,
                langOverride: overrideLang,
                pageOverride: 1,
                append: false,
              })
            }
            isLoading={searchLoading}
            isLoadingMore={searchLoadingMore}
            hasMore={searchHasMore}
            onLoadMore={() =>
              void executeSearch({
                queryOverride: activeQueryLabel,
                pageOverride: searchPage + 1,
                append: true,
              })
            }
            errorMessage={searchError}
            activeQueryLabel={activeQueryLabel}
            results={sortedSearchResults}
            expansion={searchExpansion}
            stats={searchStats}
            dataNotice={searchDataNotice}
            savedSearches={savedSearches}
            onSaveCurrentSearch={handleSaveCurrentSearch}
            favoriteIds={favoriteIdSet}
            onToggleFavorite={handleToggleFavoriteVideo}
            onOpenDownload={(v) => setDownloadVideo(v)}
            onOpenInFeed={(idx) => handleOpenVideosInFeed(sortedSearchResults, idx, 'search')}
            inputRef={searchInputRef}
          />
        </div>
      )}

      {/* SCREEN 3: TIKTOK USER SEARCH */}
      {screen === 'users' && (
        <UsersView
          query={userSearchQuery}
          onQueryChange={setUserSearchQuery}
          results={userSearchResults}
          isLoading={userSearchLoading}
          errorMessage={userSearchError}
          hasSearched={userHasSearched}
          searchHistory={userSearchHistory}
          favoriteCreatorHandles={favoriteCreatorHandles}
          onSearch={(override) => void executeUserSearch(override)}
          onOpenProfile={openCreatorProfile}
          onToggleFavoriteCreator={handleToggleFavoriteCreator}
          onEnterLive={handleEnterLive}
          onRemoveHistory={(id) =>
            setUserSearchHistory((prev) => prev.filter((item) => item.id !== id))
          }
          onClearHistory={() => {
            setUserSearchHistory([]);
            showToast('Kullanıcı arama geçmişi temizlendi.');
          }}
        />
      )}

      {/* SCREEN 4: DEDICATED CREATOR PROFILE & ALL PUBLIC VIDEOS */}
      {screen === 'creator' && selectedCreatorHandle && (
        <CreatorProfileView
          handle={selectedCreatorHandle}
          initialProfile={selectedCreatorInitial}
          favoriteIds={favoriteIdSet}
          favoriteCreatorHandles={favoriteCreatorHandles}
          onBack={() => setScreen(creatorReturnScreen)}
          onToggleFavoriteCreator={handleToggleFavoriteCreator}
          onToggleFavoriteVideo={handleToggleFavoriteVideo}
          onOpenVideosInFeed={(videos, idx) => handleOpenVideosInFeed(videos, idx, 'creator')}
          onEnterLive={handleEnterLive}
          onCopyLink={handleCopyLink}
        />
      )}

      {/* SCREEN 5: TIKTOK LIVE DISCOVERY */}
      {screen === 'live' && (
        <LiveView
          favoriteCreators={favoriteCreators}
          favoriteCreatorHandles={favoriteCreatorHandles}
          onEnterLive={handleEnterLive}
          onOpenProfile={(h) => openCreatorProfile(h)}
          onToggleFavoriteFromLive={handleToggleFavoriteFromLive}
        />
      )}

      {/* SCREEN 6: FAVORİ YAYINLARIM HUB (Auto-Record Manager + 24h Archive + 15d Trash + Videos) */}
      {screen === 'favorites' && (
        <FavoritesView
          favoriteCreators={favoriteCreators}
          favoriteVideos={favorites}
          recordings={recordings}
          trash={trashRecordings}
          activeRecordings={activeRecordings}
          storageStatus={storageStatus}
          recordingsLoading={recordingsLoading}
          isCheckingLives={checkingFavoriteLives}
          isOnline={isOnline}
          autoRecordEnabled={recordingSettings?.autoRecordEnabled ?? true}
          onToggleAutoRecordCreator={handleToggleAutoRecordCreator}
          onAddFavoriteByHandle={handleAddFavoriteByHandle}
          onCheckAutoNow={() => void handleCheckAutoNow()}
          onRefreshFavoriteLives={() => void checkFavoriteCreatorsLive(false)}
          onRefreshRecordings={() => void fetchRecordingsState(true)}
          onPauseRecording={(id) => void handlePauseRecording(id)}
          onResumeRecording={(id) => void handleResumeRecording(id)}
          onStopRecording={(id) => void handleStopRecording(id)}
          onOpenRecordingDownload={(rec) => setDownloadRecording(rec)}
          onRenameRecording={(id, title) => void handleRenameRecording(id, title)}
          onToggleExemptRecording={(id, next) => void handleToggleExemptRecording(id, next)}
          onMoveRecordingToTrash={(id) => void handleMoveRecordingToTrash(id)}
          onRestoreRecordingFromTrash={(id) => void handleRestoreRecordingFromTrash(id)}
          onDeleteRecordingPermanently={(id) => void handleDeleteRecording(id)}
          onRepairRecording={(id) => handleRepairRecording(id)}
          onContinueRecording={(id) => handleContinueRecording(id)}
          onMergeRecordings={(opts) => handleMergeRecordings(opts)}
          onSyncRecordings={() => void handleSyncRecordings()}
          onToast={showToast}
          onEnterLive={handleEnterLive}
          onOpenProfile={(h) => openCreatorProfile(h)}
          onRemoveFavoriteCreator={(handle) => {
            setFavoriteCreators((prev) =>
              prev.filter((c) => c.handle.toLowerCase() !== handle.toLowerCase())
            );
            void fetch(apiUrl(`/api/favorites/creators/${encodeURIComponent(handle.toLowerCase())}`), {
              method: 'DELETE',
            }).catch(() => {});
            showToast(`@${handle} favori yayıncılardan çıkarıldı.`);
          }}
          onOpenVideosInFeed={(videos, idx) => handleOpenVideosInFeed(videos, idx, 'favorites')}
          onRemoveFavoriteVideo={handleToggleFavoriteVideo}
          onCopyLink={handleCopyLink}
        />
      )}

      {/* SCREEN 7: PROFILE & LIBRARY */}
      {screen === 'profile' && (
        <ProfileLibraryView
          initialTab={profileInitialTab}
          favorites={favorites}
          watchHistory={watchHistory}
          downloadHistory={downloadHistory}
          savedSearches={savedSearches}
          liveNotifications={liveNotifications}
          preferences={preferences}
          recordings={recordings}
          trash={trashRecordings}
          activeRecordings={activeRecordings}
          storageStatus={storageStatus}
          recordingSettings={recordingSettings}
          recordingsLoading={recordingsLoading}
          onRefreshRecordings={() => void fetchRecordingsState(true)}
          onCheckAutoNow={() => void handleCheckAutoNow()}
          onUpdateRecordingSettings={(partial) => void handleUpdateRecordingSettings(partial)}
          onPauseRecording={(id) => void handlePauseRecording(id)}
          onResumeRecording={(id) => void handleResumeRecording(id)}
          onStopRecording={(id) => void handleStopRecording(id)}
          onOpenRecordingDownload={(rec) => setDownloadRecording(rec)}
          onRenameRecording={(id, title) => void handleRenameRecording(id, title)}
          onToggleExemptRecording={(id, next) => void handleToggleExemptRecording(id, next)}
          onMoveRecordingToTrash={(id) => void handleMoveRecordingToTrash(id)}
          onRestoreRecordingFromTrash={(id) => void handleRestoreRecordingFromTrash(id)}
          onDeleteRecording={(id) => void handleDeleteRecording(id)}
          onRepairRecording={(id) => handleRepairRecording(id)}
          onContinueRecording={(id) => handleContinueRecording(id)}
          onMergeRecordings={(opts) => handleMergeRecordings(opts)}
          onSyncRecordings={() => void handleSyncRecordings()}
          authStatus={authStatus}
          authLoading={authLoading}
          authError={authError}
          onRefreshAuthStatus={fetchAuthStatus}
          onToast={showToast}
          onUpdatePreferences={(next) => {
            setPreferences(next);
            setIsMuted(next.startMuted);
            audioManager.setMuted(next.startMuted);
            setSearchLanguage(next.language);
            setStrictRelevance(next.strictRelevance);
            showToast('Tercihler kaydedildi.');
          }}
          onOpenVideosInFeed={(videos, idx) => handleOpenVideosInFeed(videos, idx, 'profile')}
          onToggleFavorite={handleToggleFavoriteVideo}
          onRunSavedSearch={(q, lang) => {
            setSearchQuery(q);
            setSearchLanguage(lang);
            void executeSearch({
              queryOverride: q,
              langOverride: lang,
              pageOverride: 1,
              append: false,
            });
          }}
          onRemoveSavedSearch={(id) =>
            setSavedSearches((prev) => prev.filter((s) => s.id !== id))
          }
          onClearWatchHistory={() => {
            setWatchHistory([]);
            showToast('İzleme geçmişi temizlendi.');
          }}
          onClearDownloadHistory={() => {
            setDownloadHistory([]);
            showToast('İndirme geçmişi temizlendi.');
          }}
          onClearLiveNotifications={() => {
            setLiveNotifications([]);
            showToast('Canlı yayın bildirimleri temizlendi.');
          }}
          onOpenLiveFromNotification={(entry) => void handleOpenLiveFromNotification(entry)}
          onClearAllData={() => {
            clearAllLocalCache();
            setFavorites([]);
            setFavoriteCreators([]);
            setUserSearchHistory([]);
            setNotifiedLiveKeys([]);
            setLiveNotifications([]);
            setLikedIds([]);
            setWatchHistory([]);
            setDownloadHistory([]);
            setSavedSearches([]);
            setPreferences(DEFAULT_PREFERENCES);
            audioManager.setMuted(DEFAULT_PREFERENCES.startMuted);
            setIsMuted(DEFAULT_PREFERENCES.startMuted);
            showToast('Tüm yerel veriler temizlendi.');
          }}
        />
      )}

      {/* FIXED 5-ITEM OLED BOTTOM NAVIGATION BAR */}
      <BottomNav
        activeScreen={screen}
        liveFavoriteCount={liveFavoriteCount}
        favoriteCount={favorites.length + favoriteCreators.length}
        onSelect={(target) => {
          if (target === 'feed') {
            setScreen('feed');
          } else {
            audioManager.pauseAll();
            setScreen(target);
          }
        }}
      />

      {/* Modals & Drawers */}
      <DownloadSheet
        video={downloadVideo}
        preferredQuality={preferences.preferredQuality}
        onClose={() => setDownloadVideo(null)}
        onRecordDownload={(entry) =>
          setDownloadHistory((prev) => [entry, ...prev].slice(0, 80))
        }
        onToast={showToast}
      />

      <CommentsSheet
        video={commentsVideo}
        onClose={() => setCommentsVideo(null)}
        onShare={handleShareVideo}
      />

      <LiveRoomModal
        live={activeLiveRoom?.live ?? null}
        nicknameHint={activeLiveRoom?.nickname}
        isFavoriteCreator={
          activeLiveRoom
            ? favoriteCreatorHandles.has(activeLiveRoom.live.handle.toLowerCase())
            : false
        }
        activeRecordingForHandle={
          activeLiveRoom
            ? activeRecordings.find(
                (r) => r.handle.toLowerCase() === activeLiveRoom.live.handle.toLowerCase()
              ) ?? null
            : null
        }
        recordingDefaultQuality={recordingSettings?.defaultQuality ?? 'auto'}
        onStartRecording={handleStartRecording}
        onPauseRecording={handlePauseRecording}
        onResumeRecording={handleResumeRecording}
        onStopRecording={handleStopRecording}
        onOpenRecordingDownload={(rec) => setDownloadRecording(rec)}
        onOpenRecordingsArchive={() => {
          setProfileInitialTab('recordings');
          setScreen('profile');
        }}
        onClose={() => setActiveLiveRoom(null)}
        onOpenProfile={(h) => openCreatorProfile(h)}
        onToggleFavoriteFromLive={handleToggleFavoriteFromLive}
        onShareLink={handleCopyLink}
      />

      <RecordingDownloadModal
        recording={downloadRecording}
        onClose={() => setDownloadRecording(null)}
        onToast={showToast}
      />

      {/* Transient toast notification */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-20 left-1/2 z-50 -translate-x-1/2 rounded-xl border border-white/[0.15] bg-[#12121C]/95 px-4 py-2.5 text-xs sm:text-sm font-medium text-white shadow-2xl backdrop-blur-md animate-fade-up whitespace-nowrap"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
