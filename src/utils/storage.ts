import type {
  DownloadHistoryEntry,
  FavoriteCreator,
  LiveNotificationEntry,
  SearchHistoryEntry,
  TikTokVideoItem,
  UserPreferences,
  UserSearchHistoryEntry,
  WatchHistoryEntry,
} from '../types.ts';

const KEYS = {
  favorites: 'tpad_favorites_v1',
  favoriteCreators: 'tpad_fav_creators_v1',
  liked: 'tpad_liked_ids_v1',
  watch: 'tpad_watch_history_v1',
  downloads: 'tpad_download_history_v1',
  searches: 'tpad_saved_searches_v1',
  userSearches: 'tpad_user_search_history_v1',
  notifiedLiveKeys: 'tpad_notified_live_keys_v1',
  liveNotifications: 'tpad_live_notifications_v1',
  prefs: 'tpad_preferences_v1',
};

export const DEFAULT_PREFERENCES: UserPreferences = {
  autoplay: true,
  startMuted: false, // Sound ON by default per user spec
  preferredQuality: 'highest',
  language: 'tr',
  strictRelevance: true,
  liveNotifications: true,
};

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson<T>(key: string, value: T): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Gracefully ignore storage quota issues
  }
}

export function loadFavorites(): TikTokVideoItem[] {
  const data = readJson<TikTokVideoItem[]>(KEYS.favorites, []);
  return Array.isArray(data) ? data : [];
}
export function persistFavorites(items: TikTokVideoItem[]): void {
  writeJson(KEYS.favorites, items.slice(0, 120));
}

export function loadFavoriteCreators(): FavoriteCreator[] {
  const data = readJson<FavoriteCreator[]>(KEYS.favoriteCreators, []);
  return Array.isArray(data) ? data : [];
}
export function persistFavoriteCreators(items: FavoriteCreator[]): void {
  writeJson(KEYS.favoriteCreators, items.slice(0, 100));
}

export function loadLikedIds(): string[] {
  const data = readJson<string[]>(KEYS.liked, []);
  return Array.isArray(data) ? data : [];
}
export function persistLikedIds(ids: string[]): void {
  writeJson(KEYS.liked, ids.slice(0, 400));
}

export function loadWatchHistory(): WatchHistoryEntry[] {
  const data = readJson<WatchHistoryEntry[]>(KEYS.watch, []);
  return Array.isArray(data) ? data : [];
}
export function persistWatchHistory(items: WatchHistoryEntry[]): void {
  writeJson(KEYS.watch, items.slice(0, 60));
}

export function loadDownloadHistory(): DownloadHistoryEntry[] {
  const data = readJson<DownloadHistoryEntry[]>(KEYS.downloads, []);
  return Array.isArray(data) ? data : [];
}
export function persistDownloadHistory(items: DownloadHistoryEntry[]): void {
  writeJson(KEYS.downloads, items.slice(0, 80));
}

export function loadSavedSearches(): SearchHistoryEntry[] {
  const data = readJson<SearchHistoryEntry[]>(KEYS.searches, []);
  return Array.isArray(data) ? data : [];
}
export function persistSavedSearches(items: SearchHistoryEntry[]): void {
  writeJson(KEYS.searches, items.slice(0, 40));
}

export function loadUserSearchHistory(): UserSearchHistoryEntry[] {
  const data = readJson<UserSearchHistoryEntry[]>(KEYS.userSearches, []);
  return Array.isArray(data) ? data : [];
}
export function persistUserSearchHistory(items: UserSearchHistoryEntry[]): void {
  writeJson(KEYS.userSearches, items.slice(0, 30));
}

export function loadNotifiedLiveKeys(): string[] {
  const data = readJson<string[]>(KEYS.notifiedLiveKeys, []);
  return Array.isArray(data) ? data : [];
}
export function persistNotifiedLiveKeys(keys: string[]): void {
  writeJson(KEYS.notifiedLiveKeys, keys.slice(-200));
}

export function loadLiveNotifications(): LiveNotificationEntry[] {
  const data = readJson<LiveNotificationEntry[]>(KEYS.liveNotifications, []);
  return Array.isArray(data) ? data : [];
}
export function persistLiveNotifications(items: LiveNotificationEntry[]): void {
  writeJson(KEYS.liveNotifications, items.slice(0, 40));
}

export function loadPreferences(): UserPreferences {
  const raw = readJson<Partial<UserPreferences>>(KEYS.prefs, {});
  return { ...DEFAULT_PREFERENCES, ...raw };
}
export function persistPreferences(prefs: UserPreferences): void {
  writeJson(KEYS.prefs, prefs);
}

export function clearAllLocalCache(): void {
  Object.values(KEYS).forEach((k) => {
    try {
      localStorage.removeItem(k);
    } catch {
      // ignore
    }
  });
}

export function formatBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
  }
  return `${Math.round(bytes / 1024)} KB`;
}

export function formatDuration(seconds: number | null | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return '';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}
