import {
  IsLiveRouteConfig,
  RoomIdRouteConfig,
  TikTokLiveConnection,
} from 'tiktok-live-connector';

// Only skip Euler Stream fallback routes when no Euler API key is configured.
// When EULERSTREAM_API_KEY is present, allow the official signer fallback.
export function syncEulerRouteConfig(): void {
  const hasKey = Boolean(process.env.EULERSTREAM_API_KEY?.trim());
  IsLiveRouteConfig.skipFetchRoomIdFromEulerRoute = !hasKey;
  RoomIdRouteConfig.skipFetchRoomIdFromEulerRoute = !hasKey;
}

syncEulerRouteConfig();

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
// Standard link-preview bot UA used strictly to read public AppLinks meta tags (room_id only).
// NEVER trust og:title/og:description because TikTok emits "is LIVE" even for offline accounts.
const APPLINKS_META_UA = 'facebookexternalhit/1.1';

const ROOM_ID_RE = /^\d{10,24}$/;
const ROOM_ID_CACHE_TTL_MS = 10 * 60 * 1000;
const ROOM_ID_CACHE_MAX = 250;

const roomIdByHandleCache = new Map<string, { roomId: string; cachedAt: number }>();

export function normalizeResolverHandle(raw: string): string {
  return raw
    .trim()
    .replace(/^https?:\/\/(?:www\.|m\.)?tiktok\.com\/@/i, '')
    .split(/[/?#]/)[0]
    .replace(/^@/, '')
    .replace(/[^A-Za-z0-9_.-]/g, '')
    .slice(0, 48)
    .toLowerCase();
}

export function isValidRoomId(raw: unknown): raw is string {
  if (raw === null || raw === undefined) return false;
  const s = String(raw).trim();
  return ROOM_ID_RE.test(s) && s !== '0';
}

export function getCachedRoomId(rawHandle: string): string | null {
  const key = normalizeResolverHandle(rawHandle);
  if (!key) return null;
  const entry = roomIdByHandleCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.cachedAt > ROOM_ID_CACHE_TTL_MS) {
    roomIdByHandleCache.delete(key);
    return null;
  }
  return entry.roomId;
}

export function setCachedRoomId(rawHandle: string, roomId: string): void {
  const key = normalizeResolverHandle(rawHandle);
  if (!key || !isValidRoomId(roomId)) return;
  if (roomIdByHandleCache.size >= ROOM_ID_CACHE_MAX && !roomIdByHandleCache.has(key)) {
    const oldest = roomIdByHandleCache.keys().next().value;
    if (oldest) roomIdByHandleCache.delete(oldest);
  }
  roomIdByHandleCache.set(key, { roomId, cachedAt: Date.now() });
}

export function clearCachedRoomId(rawHandle: string): void {
  const key = normalizeResolverHandle(rawHandle);
  if (key) roomIdByHandleCache.delete(key);
}

export function clearAllRoomIdCache(): void {
  roomIdByHandleCache.clear();
}

/**
 * Extracts numeric room_id strictly from public AppLinks meta tags
 * (`al:android:url` / `al:ios:url` => `snssdk1233://live?room_id=...`).
 * Intentionally ignores `og:title` because TikTok prints "is LIVE" on offline channels.
 */
export function extractRoomIdFromAppLinksHtml(html: string): string | null {
  if (!html) return null;
  const metaTagRe = /<meta\s+[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = metaTagRe.exec(html)) !== null) {
    const tag = match[0];
    if (!/\b(?:property|name)\s*=\s*["']al:(?:android|ios):url["']/i.test(tag)) {
      continue;
    }
    const contentMatch = /\bcontent\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (!contentMatch) continue;
    const rawContent = contentMatch[1].replace(/&amp;/gi, '&');
    const roomMatch = /[?&]room_id=(\d{10,24})(?:&|$)/i.exec(rawContent);
    if (roomMatch && isValidRoomId(roomMatch[1])) {
      return roomMatch[1];
    }
  }
  return null;
}

/**
 * Extracts numeric roomId from TikTok profile webpage JSON (`__UNIVERSAL_DATA_FOR_REHYDRATION__`).
 */
export function extractRoomIdFromProfileHtml(html: string): string | null {
  if (!html) return null;
  const scriptMatch = html.match(
    /<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/
  );
  if (!scriptMatch) return null;
  try {
    const data = JSON.parse(scriptMatch[1]) as {
      __DEFAULT_SCOPE__?: {
        'webapp.user-detail'?: {
          userInfo?: {
            user?: {
              roomId?: string | number;
            };
          };
        };
      };
    };
    const rawRoomId = data.__DEFAULT_SCOPE__?.['webapp.user-detail']?.userInfo?.user?.roomId;
    return isValidRoomId(rawRoomId) ? String(rawRoomId).trim() : null;
  } catch {
    return null;
  }
}

export interface ParsedSigiRoomState {
  handle: string | null;
  nickname: string | null;
  avatarUrl: string | null;
  coverUrl: string | null;
  roomId: string | null;
  statusCode: number | null;
  title: string;
  viewerCount: number | null;
  startedAtSec: number | null;
  isSubOnly: boolean;
  streamDataJson: string | null;
  enableChat: boolean | null;
  showLiveChat: boolean | null;
}

export function extractRoomStateFromSigiHtml(html: string): ParsedSigiRoomState | null {
  if (!html) return null;
  const sigiMatch = html.match(/<script id="SIGI_STATE"[^>]*>([\s\S]*?)<\/script>/);
  if (!sigiMatch) return null;
  try {
    const sigi = JSON.parse(sigiMatch[1]) as {
      LiveRoom?: {
        liveRoomUserInfo?: {
          user?: {
            uniqueId?: string;
            nickname?: string;
            avatarLarger?: string;
            avatarMedium?: string;
            roomId?: string | number;
          };
          liveRoom?: {
            status?: number;
            title?: string;
            startTime?: number | string;
            coverUrl?: string;
            liveSubOnly?: number;
            liveRoomStats?: { userCount?: number };
            streamData?: { pull_data?: { stream_data?: string } };
          };
        };
      };
      CurrentRoom?: {
        roomId?: string | number;
        showLiveChat?: boolean;
        enableChat?: boolean;
      };
    };

    const info = sigi.LiveRoom?.liveRoomUserInfo;
    if (!info) return null;
    const rawRoomId = info.user?.roomId ?? sigi.CurrentRoom?.roomId;
    const startNum = Number(info.liveRoom?.startTime);
    const viewerNum = Number(info.liveRoom?.liveRoomStats?.userCount);
    return {
      handle: info.user?.uniqueId ? String(info.user.uniqueId).replace(/^@/, '') : null,
      nickname: info.user?.nickname ? String(info.user.nickname).trim() : null,
      avatarUrl: info.user?.avatarMedium || info.user?.avatarLarger || null,
      coverUrl: info.liveRoom?.coverUrl || null,
      roomId: isValidRoomId(rawRoomId) ? String(rawRoomId).trim() : null,
      statusCode: typeof info.liveRoom?.status === 'number' ? info.liveRoom.status : null,
      title: (info.liveRoom?.title || '').trim(),
      viewerCount: Number.isFinite(viewerNum) && viewerNum >= 0 ? Math.round(viewerNum) : null,
      startedAtSec: Number.isFinite(startNum) && startNum > 0 ? Math.round(startNum) : null,
      isSubOnly: info.liveRoom?.liveSubOnly === 1,
      streamDataJson: info.liveRoom?.streamData?.pull_data?.stream_data ?? null,
      enableChat:
        typeof sigi.CurrentRoom?.enableChat === 'boolean' ? sigi.CurrentRoom.enableChat : null,
      showLiveChat:
        typeof sigi.CurrentRoom?.showLiveChat === 'boolean' ? sigi.CurrentRoom.showLiveChat : null,
    };
  } catch {
    return null;
  }
}

export function classifyRoomInfoStatus(
  statusCode: number | null | undefined
): 'live' | 'ended' | 'unknown' {
  if (statusCode === 2) return 'live';
  if (statusCode === 4) return 'ended';
  return 'unknown';
}

export interface WebcastRoomInfoData {
  id_str?: string;
  id?: number | string;
  status?: number;
  title?: string;
  user_count?: number;
  create_time?: number | string;
  live_sub_only?: number;
  owner?: {
    display_id?: string;
    nickname?: string;
    avatar_thumb?: { url_list?: string[] };
    avatar_medium?: { url_list?: string[] };
  };
  cover?: { url_list?: string[] };
  stream_url?: {
    hls_pull_url?: string;
    flv_pull_url?: string;
    live_core_sdk_data?: { pull_data?: { stream_data?: string } };
  };
  room_auth?: {
    Chat?: boolean;
  };
}

export type AuthoritativeRoomResult =
  | {
      kind: 'live';
      roomId: string | null;
      statusCode: 2;
      data: WebcastRoomInfoData;
      source: 'webcast_room_info';
    }
  | {
      kind: 'offline';
      roomId: string | null;
      statusCode: 4;
      data: WebcastRoomInfoData | null;
      source: 'webcast_room_info';
    }
  | {
      kind: 'error';
      errorCode: 'stream_restricted' | 'network_error';
      message: string;
      httpStatus: number | null;
      source: 'resolver';
    };

async function fetchTextWithTimeout(
  url: string,
  userAgent: string,
  timeoutMs: number
): Promise<{ ok: boolean; status: number; text: string; restricted: boolean; networkError: boolean }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        'User-Agent': userAgent,
        'Accept-Language': 'tr-TR,tr;q=0.9,en;q=0.8',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return {
        ok: false,
        status: res.status,
        text: '',
        restricted: res.status === 401 || res.status === 403,
        networkError: res.status >= 500 || res.status === 429,
      };
    }
    const text = await res.text();
    return { ok: true, status: res.status, text, restricted: false, networkError: false };
  } catch {
    return { ok: false, status: 0, text: '', restricted: false, networkError: true };
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveTikTokRoomId(
  rawHandle: string,
  opts?: { skipCache?: boolean; timeoutMs?: number }
): Promise<{
  roomId: string | null;
  fromCache: boolean;
  restricted: boolean;
  networkError: boolean;
  httpStatus: number | null;
}> {
  const handle = normalizeResolverHandle(rawHandle);
  if (!handle) {
    return { roomId: null, fromCache: false, restricted: false, networkError: false, httpStatus: null };
  }

  if (!opts?.skipCache) {
    const cached = getCachedRoomId(handle);
    if (cached) {
      return { roomId: cached, fromCache: true, restricted: false, networkError: false, httpStatus: null };
    }
  }

  const timeoutMs = opts?.timeoutMs ?? 4500;
  let restricted = false;
  let networkError = false;
  let httpStatus: number | null = null;

  // 1. Public /@handle/live AppLinks meta (works reliably even when desktop SIGI_STATE is stripped)
  const liveMeta = await fetchTextWithTimeout(
    `https://www.tiktok.com/@${encodeURIComponent(handle)}/live`,
    APPLINKS_META_UA,
    timeoutMs
  );
  if (liveMeta.ok) {
    const fromAppLinks = extractRoomIdFromAppLinksHtml(liveMeta.text);
    if (fromAppLinks) {
      setCachedRoomId(handle, fromAppLinks);
      return { roomId: fromAppLinks, fromCache: false, restricted: false, networkError: false, httpStatus: liveMeta.status };
    }
    const fromSigi = extractRoomStateFromSigiHtml(liveMeta.text);
    if (fromSigi?.roomId) {
      setCachedRoomId(handle, fromSigi.roomId);
      return { roomId: fromSigi.roomId, fromCache: false, restricted: false, networkError: false, httpStatus: liveMeta.status };
    }
  } else {
    httpStatus = liveMeta.status || null;
    if (liveMeta.restricted) restricted = true;
    if (liveMeta.networkError) networkError = true;
  }

  // 2. Public /@handle profile webpage JSON (__UNIVERSAL_DATA_FOR_REHYDRATION__)
  const profileRes = await fetchTextWithTimeout(
    `https://www.tiktok.com/@${encodeURIComponent(handle)}`,
    BROWSER_UA,
    timeoutMs
  );
  if (profileRes.ok) {
    const fromProfile = extractRoomIdFromProfileHtml(profileRes.text);
    if (fromProfile) {
      setCachedRoomId(handle, fromProfile);
      return { roomId: fromProfile, fromCache: false, restricted: false, networkError: false, httpStatus: profileRes.status };
    }
  } else {
    httpStatus = profileRes.status || httpStatus;
    if (profileRes.restricted) restricted = true;
    if (profileRes.networkError) networkError = true;
  }

  // 3. Fallback to tiktok-live-connector fetchRoomId() (respects EULERSTREAM_API_KEY if configured)
  try {
    syncEulerRouteConfig();
    const apiKey = process.env.EULERSTREAM_API_KEY?.trim() || undefined;
    const conn = new TikTokLiveConnection(handle, {
      enableExtendedGiftInfo: false,
      ...(apiKey ? { apiKey } : {}),
    });
    const fetched = await conn.fetchRoomId();
    if (isValidRoomId(fetched)) {
      const id = String(fetched).trim();
      setCachedRoomId(handle, id);
      return { roomId: id, fromCache: false, restricted: false, networkError: false, httpStatus };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err || '');
    if (/403|forbidden|restricted/i.test(msg)) restricted = true;
    else networkError = true;
  }

  return { roomId: null, fromCache: false, restricted, networkError, httpStatus };
}

async function queryWebcastRoomInfo(
  handle: string,
  roomId: string
): Promise<{
  ok: true;
  data: WebcastRoomInfoData;
  resolvedRoomId: string;
} | {
  ok: false;
  restricted: boolean;
  networkError: boolean;
  explicitOffline: boolean;
}> {
  try {
    syncEulerRouteConfig();
    const apiKey = process.env.EULERSTREAM_API_KEY?.trim() || undefined;
    const conn = new TikTokLiveConnection(handle, {
      enableExtendedGiftInfo: false,
      ...(apiKey ? { apiKey } : {}),
    });
    const resp = (await conn.fetchRoomInfo(roomId)) as {
      status_code?: number;
      data?: WebcastRoomInfoData;
    } | null;

    const d = resp?.data;
    if (!d || typeof d.status !== 'number') {
      return { ok: false, restricted: false, networkError: true, explicitOffline: false };
    }
    const rawId = d.id_str || (d.id !== undefined ? String(d.id) : roomId);
    const resolvedRoomId = isValidRoomId(rawId) ? String(rawId).trim() : roomId;
    return { ok: true, data: d, resolvedRoomId };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err || '');
    const explicitOffline = /offline|isn't online|UserOfflineError/i.test(msg);
    const restricted = /403|401|forbidden|restricted/i.test(msg);
    return { ok: false, restricted, networkError: !explicitOffline && !restricted, explicitOffline };
  }
}

/**
 * Authoritatively checks whether a TikTok handle is genuinely LIVE right now.
 * Uses resolved roomId + Webcast `fetchRoomInfo(roomId)` so live status never depends on
 * broken desktop SIGI_STATE shells or 403 /api-live/user/room/ responses.
 * Always re-resolves fresh roomId when a cached roomId reports ended/offline so a newly
 * started broadcast is immediately detected.
 */
export async function fetchAuthoritativeTikTokRoom(
  rawHandle: string,
  opts?: { timeoutMs?: number; skipCache?: boolean }
): Promise<AuthoritativeRoomResult> {
  const handle = normalizeResolverHandle(rawHandle);
  if (!handle) {
    return {
      kind: 'error',
      errorCode: 'network_error',
      message: 'Geçersiz TikTok kullanıcı adı.',
      httpStatus: null,
      source: 'resolver',
    };
  }

  let candidate = await resolveTikTokRoomId(handle, {
    skipCache: opts?.skipCache,
    timeoutMs: opts?.timeoutMs,
  });

  if (!candidate.roomId) {
    const errorCode = candidate.restricted ? 'stream_restricted' : 'network_error';
    return {
      kind: 'error',
      errorCode,
      message: candidate.restricted
        ? 'TikTok yayın odası bilgisi erişime kısıtlandı (geçici engel veya özel yayın).'
        : 'TikTok canlı yayın odası şu anda doğrulanamadı (ağ hatası veya zaman aşımı).',
      httpStatus: candidate.httpStatus,
      source: 'resolver',
    };
  }

  let info = await queryWebcastRoomInfo(handle, candidate.roomId);

  // If the cached roomId failed or reported ended (status !== 2), immediately re-resolve a fresh
  // roomId once in case the streamer started a NEW broadcast with a different roomId.
  const cachedStatusClass = info.ok ? classifyRoomInfoStatus(info.data.status) : 'unknown';
  if (candidate.fromCache && (!info.ok || cachedStatusClass !== 'live')) {
    const fresh = await resolveTikTokRoomId(handle, {
      skipCache: true,
      timeoutMs: opts?.timeoutMs,
    });
    if (fresh.roomId && fresh.roomId !== candidate.roomId) {
      candidate = fresh;
      info = await queryWebcastRoomInfo(handle, fresh.roomId);
    } else if (!fresh.roomId && !info.ok) {
      candidate = fresh;
    }
  }

  if (info.ok) {
    const cls = classifyRoomInfoStatus(info.data.status);
    if (cls === 'live') {
      setCachedRoomId(handle, info.resolvedRoomId);
      return {
        kind: 'live',
        roomId: info.resolvedRoomId,
        statusCode: 2,
        data: info.data,
        source: 'webcast_room_info',
      };
    }
    if (cls === 'ended') {
      clearCachedRoomId(handle);
      return {
        kind: 'offline',
        roomId: info.resolvedRoomId,
        statusCode: 4,
        data: info.data,
        source: 'webcast_room_info',
      };
    }
    return {
      kind: 'error',
      errorCode: 'network_error',
      message: `TikTok yayın durumu belirsiz döndü (status: ${String(info.data.status)}).`,
      httpStatus: candidate.httpStatus,
      source: 'resolver',
    };
  }

  if (info.explicitOffline) {
    clearCachedRoomId(handle);
    return {
      kind: 'offline',
      roomId: candidate.roomId,
      statusCode: 4,
      data: null,
      source: 'webcast_room_info',
    };
  }

  const errorCode = info.restricted || candidate.restricted ? 'stream_restricted' : 'network_error';
  return {
    kind: 'error',
    errorCode,
    message:
      errorCode === 'stream_restricted'
        ? 'TikTok yayın odası doğrulaması geçici olarak erişime kısıtlandı.'
        : 'TikTok yayın odası şu anda doğrulanamadı (ağ hatası veya zaman aşımı).',
    httpStatus: candidate.httpStatus,
    source: 'resolver',
  };
}
