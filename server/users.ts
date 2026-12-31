import {
  IsLiveRouteConfig,
  RoomIdRouteConfig,
  TikTokLiveConnection,
} from 'tiktok-live-connector';
import type {
  LiveStreamErrorCode,
  LiveStreamOption,
  TikTokLiveStatus,
  TikTokUserProfile,
  TikTokVideoItem,
} from '../src/types.ts';
import {
  buildThumbnailProxyUrl,
  buildTikTokEmbedUrl,
  decodeTikTokTimestamp,
  extractHashtagsFromText,
  fetchTikTokOEmbed,
  fetchTikTokVideoDetail,
  isAllowedThumbnailUrl,
  sanitizeMetrics,
  searchBingTikTokVideos,
  type DiscoveredTikTokCandidate,
} from './tiktok.ts';

// Skip paid-only Euler Stream fallback routes during live status/roomId lookups
IsLiveRouteConfig.skipFetchRoomIdFromEulerRoute = true;
RoomIdRouteConfig.skipFetchRoomIdFromEulerRoute = true;

const VERIFIED_LIVE_CACHE_TTL_MS = 90_000;
const verifiedLiveStatusCache = new Map<string, { status: TikTokLiveStatus; cachedAt: number }>();

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const ALLOWED_LIVE_HOST_SUFFIXES = [
  '.tiktokcdn.com',
  '.tiktokcdn-eu.com',
  '.tiktokcdn-us.com',
  '.tiktokcdn-in.com',
  '.ttwstatic.com',
  '.byteoversea.com',
  '.ibytedtos.com',
  '.akamaized.net',
];

const QUALITY_ORDER = ['hd', 'origin', 'uhd', 'sd', 'ld', 'md'];

const LIVE_ERROR_MESSAGES: Record<LiveStreamErrorCode, string> = {
  stream_ended: 'Yayıncı şu anda canlı yayında değil veya yayın sona erdi.',
  missing_stream_url:
    'Canlı yayın aktif bulundu ancak TikTok bu yayın için oynatılabilir bir video akış URL’si sağlamıyor.',
  invalid_stream_url:
    'Bulunan canlı yayın video adresi geçersiz veya güvenlik doğrulamasından geçemedi.',
  stream_restricted:
    'Bu canlı yayın akışı erişime kapalı (abone özel veya yetkilendirme gerektiren yayın).',
  embed_unsupported:
    'TikTok bu canlı yayın için gömülü (embed) oynatmayı desteklemiyor.',
  network_error:
    'Canlı yayın akış sunucusuna bağlanırken ağ hatası veya zaman aşımı oluştu.',
  unsupported_format:
    'Sağlanan canlı yayın akışının formatı veya MIME türü tarayıcı oynatıcısı tarafından desteklenmiyor.',
  player_init_failed:
    'Canlı yayın video oynatıcısı başlatılamadı.',
};

interface CachedLiveStreamEntry {
  handle: string;
  roomId: string | null;
  cookieHeader: string;
  options: Array<{
    quality: string;
    format: 'hls' | 'flv';
    upstreamUrl: string;
    resolution: string | null;
    vcodec: string | null;
    bitrate: number | null;
    mimeType: string | null;
    verified: boolean;
  }>;
  cachedAt: number;
}

const LIVE_CACHE_TTL_MS = 3 * 60 * 1000;
const LIVE_CACHE_MAX = 100;
const liveStreamCache = new Map<string, CachedLiveStreamEntry>();

function isIpLiteralOrLocal(host: string): boolean {
  const h = host.toLowerCase();
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return true;
  if (h.startsWith('[') || h.includes(':')) return true;
  return false;
}

export function isAllowedLiveStreamUrl(rawUrl: string | null | undefined): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (!host || isIpLiteralOrLocal(host)) return false;
    return ALLOWED_LIVE_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
  } catch {
    return false;
  }
}

export function getCachedLiveStream(
  rawHandle: string,
  format: 'hls' | 'flv',
  preferredQuality?: string
): { upstreamUrl: string; cookieHeader: string; quality: string; roomId: string | null } | null {
  const key = sanitizeHandle(rawHandle).toLowerCase();
  const entry = liveStreamCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.cachedAt > LIVE_CACHE_TTL_MS) {
    liveStreamCache.delete(key);
    return null;
  }

  const sameFormat = entry.options.filter((o) => o.format === format);
  if (sameFormat.length === 0) return null;

  const picked =
    (preferredQuality && sameFormat.find((o) => o.quality === preferredQuality.toLowerCase())) ||
    sameFormat.find((o) => o.verified) ||
    sameFormat[0];

  if (!picked || !isAllowedLiveStreamUrl(picked.upstreamUrl)) return null;
  return {
    upstreamUrl: picked.upstreamUrl,
    cookieHeader: entry.cookieHeader,
    quality: picked.quality,
    roomId: entry.roomId,
  };
}

function setLiveCache(handle: string, entry: CachedLiveStreamEntry): void {
  const key = handle.toLowerCase();
  if (liveStreamCache.size >= LIVE_CACHE_MAX && !liveStreamCache.has(key)) {
    const oldestKey = liveStreamCache.keys().next().value;
    if (oldestKey) liveStreamCache.delete(oldestKey);
  }
  liveStreamCache.set(key, entry);
}

export function sanitizeHandle(raw: string): string {
  return raw
    .trim()
    .replace(/^https?:\/\/(?:www\.|m\.)?tiktok\.com\/@/i, '')
    .split(/[/?#]/)[0]
    .replace(/^@/, '')
    .replace(/[^A-Za-z0-9_.-]/g, '')
    .slice(0, 48);
}

function toSafeNum(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val) && val >= 0) return Math.round(val);
  if (typeof val === 'string' && /^\d+$/.test(val.trim())) return Number(val.trim());
  return null;
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  async function next() {
    while (cursor < items.length) {
      const i = cursor++;
      results[i] = await worker(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => next()));
  return results;
}

interface ParsedCandidateStream {
  quality: string;
  format: 'hls' | 'flv';
  upstreamUrl: string;
  resolution: string | null;
  vcodec: string | null;
  bitrate: number | null;
}

function parseLivePullStreams(
  streamDataJson: string | undefined | null
): { candidates: ParsedCandidateStream[]; hadAnyRawUrl: boolean; hadInvalidUrl: boolean } {
  const candidates: ParsedCandidateStream[] = [];
  let hadAnyRawUrl = false;
  let hadInvalidUrl = false;

  if (!streamDataJson || typeof streamDataJson !== 'string') {
    return { candidates, hadAnyRawUrl, hadInvalidUrl };
  }

  try {
    const parsed = JSON.parse(streamDataJson) as {
      data?: Record<
        string,
        {
          main?: {
            hls?: string;
            flv?: string;
            sdk_params?: string;
          };
        }
      >;
    };

    const tiers = parsed.data;
    if (!tiers || typeof tiers !== 'object') {
      return { candidates, hadAnyRawUrl, hadInvalidUrl };
    }

    const keys = Object.keys(tiers)
      // Strictly skip audio-only ('ao') tier for video preview
      .filter((k) => k.toLowerCase() !== 'ao')
      .sort((a, b) => {
        const ia = QUALITY_ORDER.indexOf(a.toLowerCase());
        const ib = QUALITY_ORDER.indexOf(b.toLowerCase());
        const sa = ia === -1 ? 99 : ia;
        const sb = ib === -1 ? 99 : ib;
        return sa - sb;
      });

    for (const q of keys) {
      const main = tiers[q]?.main;
      if (!main) continue;

      let resolution: string | null = null;
      let vcodec: string | null = null;
      let bitrate: number | null = null;

      if (typeof main.sdk_params === 'string') {
        try {
          const sp = JSON.parse(main.sdk_params) as {
            resolution?: string;
            VCodec?: string;
            vbitrate?: number;
          };
          if (typeof sp.resolution === 'string' && /^\d+x\d+$/i.test(sp.resolution)) {
            resolution = sp.resolution;
          }
          if (typeof sp.VCodec === 'string' && sp.VCodec.trim()) {
            vcodec = sp.VCodec.trim().toLowerCase();
          }
          if (typeof sp.vbitrate === 'number' && Number.isFinite(sp.vbitrate)) {
            bitrate = sp.vbitrate;
          }
        } catch {
          // ignore malformed sdk_params
        }
      }

      const rawHls = typeof main.hls === 'string' ? main.hls.trim() : '';
      if (rawHls) {
        hadAnyRawUrl = true;
        if (isAllowedLiveStreamUrl(rawHls)) {
          candidates.push({
            quality: q.toLowerCase(),
            format: 'hls',
            upstreamUrl: rawHls,
            resolution,
            vcodec,
            bitrate,
          });
        } else {
          hadInvalidUrl = true;
        }
      }

      const rawFlv = typeof main.flv === 'string' ? main.flv.trim() : '';
      if (rawFlv) {
        hadAnyRawUrl = true;
        if (isAllowedLiveStreamUrl(rawFlv)) {
          candidates.push({
            quality: q.toLowerCase(),
            format: 'flv',
            upstreamUrl: rawFlv,
            resolution,
            vcodec,
            bitrate,
          });
        } else {
          hadInvalidUrl = true;
        }
      }
    }

    // Prefer H.264 HLS first (widest native/hls.js support), then H.264 FLV, then other codecs
    candidates.sort((a, b) => {
      const score = (c: ParsedCandidateStream) => {
        const formatScore = c.format === 'hls' ? 20 : 10;
        const codecScore = c.vcodec === 'h264' ? 8 : c.vcodec ? 0 : 4;
        const qIdx = QUALITY_ORDER.indexOf(c.quality);
        const qScore = qIdx === -1 ? 0 : Math.max(0, 6 - qIdx);
        return formatScore + codecScore + qScore;
      };
      return score(b) - score(a);
    });
  } catch {
    return { candidates, hadAnyRawUrl, hadInvalidUrl };
  }

  return { candidates, hadAnyRawUrl, hadInvalidUrl };
}

async function probeLiveStream(
  candidate: ParsedCandidateStream,
  cookieHeader: string
): Promise<{
  ok: boolean;
  mimeType: string | null;
  errorCode: LiveStreamErrorCode | null;
}> {
  if (!isAllowedLiveStreamUrl(candidate.upstreamUrl)) {
    return { ok: false, mimeType: null, errorCode: 'invalid_stream_url' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(candidate.upstreamUrl, {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
      headers: {
        'User-Agent': BROWSER_UA,
        Referer: 'https://www.tiktok.com/',
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      },
    });

    if (res.status === 401 || res.status === 403) {
      await res.body?.cancel().catch(() => {});
      return { ok: false, mimeType: null, errorCode: 'stream_restricted' };
    }
    if (res.status === 404 || res.status === 410) {
      await res.body?.cancel().catch(() => {});
      return { ok: false, mimeType: null, errorCode: 'stream_ended' };
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return { ok: false, mimeType: null, errorCode: 'network_error' };
    }

    const contentType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();

    if (candidate.format === 'hls') {
      const playlistText = await res.text();
      const validM3u8 = playlistText.trimStart().startsWith('#EXTM3U');
      const mimeOk =
        contentType.includes('mpegurl') ||
        contentType.includes('m3u') ||
        contentType.includes('octet-stream') ||
        validM3u8;

      if (!validM3u8 || !mimeOk) {
        return {
          ok: false,
          mimeType: contentType || null,
          errorCode: 'unsupported_format',
        };
      }
      return {
        ok: true,
        mimeType: contentType || 'application/vnd.apple.mpegurl',
        errorCode: null,
      };
    }

    // FLV probe: verify MIME/bytes cleanly then immediately abort body transfer
    await res.body?.cancel().catch(() => {});
    const flvMimeOk =
      contentType.includes('flv') ||
      contentType.includes('octet-stream') ||
      contentType === '';
    if (!flvMimeOk) {
      return {
        ok: false,
        mimeType: contentType || null,
        errorCode: 'unsupported_format',
      };
    }
    return {
      ok: true,
      mimeType: contentType || 'video/x-flv',
      errorCode: null,
    };
  } catch {
    return { ok: false, mimeType: null, errorCode: 'network_error' };
  } finally {
    clearTimeout(timer);
  }
}

async function finalizeLiveStatusFromCandidates(params: {
  handle: string;
  nickname: string;
  avatarUrl: string | null;
  coverUrl: string | null;
  roomId: string | null;
  title: string;
  viewerCount: number | null;
  startedAt: string | null;
  statusCode: number | null;
  languageHint: string;
  isSubOnly: boolean;
  cookieHeader: string;
  candidates: ParsedCandidateStream[];
  hadAnyRawUrl: boolean;
  hadInvalidUrl: boolean;
  verifyStream: boolean;
  checkedAt: string;
}): Promise<TikTokLiveStatus> {
  const {
    handle: cleanHandle,
    nickname,
    avatarUrl,
    coverUrl,
    roomId,
    title,
    viewerCount,
    startedAt,
    statusCode,
    languageHint,
    isSubOnly,
    cookieHeader,
    candidates,
    hadAnyRawUrl,
    hadInvalidUrl,
    verifyStream,
    checkedAt,
  } = params;

  const canonicalLiveUrl = `https://www.tiktok.com/@${cleanHandle}/live`;
  let errorCode: LiveStreamErrorCode | null = null;
  let verifiedOptions: Array<ParsedCandidateStream & { mimeType: string | null; verified: boolean }> = [];
  const streamCheckedAt = new Date().toISOString();

  if (candidates.length === 0) {
    if (isSubOnly) {
      errorCode = 'stream_restricted';
    } else if (hadInvalidUrl && hadAnyRawUrl) {
      errorCode = 'invalid_stream_url';
    } else {
      errorCode = 'missing_stream_url';
    }
  } else if (verifyStream) {
    let firstProbeError: LiveStreamErrorCode | null = null;
    const toProbe = candidates.slice(0, 3);
    for (const cand of toProbe) {
      const probe = await probeLiveStream(cand, cookieHeader);
      if (probe.ok) {
        verifiedOptions.push({ ...cand, mimeType: probe.mimeType, verified: true });
      } else if (!firstProbeError && probe.errorCode) {
        firstProbeError = probe.errorCode;
      }
    }

    if (verifiedOptions.length > 0) {
      const seen = new Set(verifiedOptions.map((o) => `${o.format}:${o.quality}`));
      for (const c of candidates) {
        if (!seen.has(`${c.format}:${c.quality}`)) {
          verifiedOptions.push({ ...c, mimeType: null, verified: false });
        }
      }
    } else {
      errorCode = firstProbeError || 'network_error';
    }
  } else {
    verifiedOptions = candidates.map((c) => ({ ...c, mimeType: null, verified: false }));
  }

  if (candidates.length > 0) {
    setLiveCache(cleanHandle, {
      handle: cleanHandle,
      roomId,
      cookieHeader,
      options:
        verifiedOptions.length > 0
          ? verifiedOptions
          : candidates.map((c) => ({ ...c, mimeType: null, verified: false })),
      cachedAt: Date.now(),
    });
  }

  const clientOptions: LiveStreamOption[] = verifiedOptions.map((o) => ({
    quality: o.quality,
    format: o.format,
    proxyUrl: `/api/live/${o.format}/${encodeURIComponent(cleanHandle)}?q=${encodeURIComponent(o.quality)}`,
    resolution: o.resolution,
    vcodec: o.vcodec,
    bitrate: o.bitrate,
    mimeType: o.mimeType,
    verified: o.verified,
  }));

  const primary = verifyStream
    ? clientOptions.find((o) => o.verified) || null
    : clientOptions[0] || null;

  const streamAvailable = Boolean(primary && (verifyStream ? primary.verified : true));
  const playbackSupported = verifyStream ? Boolean(primary?.verified) : false;
  const resolvedErrorCode = verifyStream && !streamAvailable ? errorCode || 'missing_stream_url' : errorCode;
  const errorMessage = resolvedErrorCode ? LIVE_ERROR_MESSAGES[resolvedErrorCode] : null;

  const statusObj: TikTokLiveStatus = {
    handle: cleanHandle,
    nickname,
    avatarUrl,
    avatarProxyUrl: buildThumbnailProxyUrl(avatarUrl),
    isLive: true,
    statusCode,
    roomId,
    title,
    viewerCount,
    coverUrl,
    coverProxyUrl: buildThumbnailProxyUrl(coverUrl),
    liveUrl: canonicalLiveUrl,
    startedAt,
    languageHint,
    playbackSupported,
    streamAvailable: verifyStream ? Boolean(primary?.verified) : clientOptions.length > 0,
    streamFormat: primary ? primary.format : 'none',
    streamProxyUrl: primary ? primary.proxyUrl : null,
    streamQuality: primary ? primary.quality : null,
    streamResolution: primary ? primary.resolution : null,
    streamCodec: primary ? primary.vcodec : null,
    streamMimeType: primary ? primary.mimeType : null,
    streamOptions: clientOptions,
    embedSupported: false,
    errorCode: resolvedErrorCode,
    errorMessage,
    statusNote:
      streamAvailable && primary
        ? `Doğrulanmış canlı ${primary.format.toUpperCase()} akışı hazır${primary.resolution ? ` (${primary.resolution})` : ''}.`
        : errorMessage || LIVE_ERROR_MESSAGES.missing_stream_url,
    checkedAt,
    streamCheckedAt,
  };

  verifiedLiveStatusCache.set(cleanHandle.toLowerCase(), {
    status: statusObj,
    cachedAt: Date.now(),
  });
  return statusObj;
}

/**
 * Queries real live room info via tiktok-live-connector (rotates browser presets automatically)
 * when TikTok returns stripped HTML SIGI_STATE shells.
 */
async function fetchLiveStatusViaConnector(
  handle: string,
  verifyStream: boolean,
  checkedAt: string
): Promise<{ status: TikTokLiveStatus; authoritative: boolean } | null> {
  const signApiKey = process.env.EULERSTREAM_API_KEY?.trim() || undefined;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const conn = new TikTokLiveConnection(handle, {
        enableExtendedGiftInfo: false,
        ...(signApiKey ? { signApiKey } : {}),
      });
      const resp = (await conn.fetchRoomInfo()) as {
        status_code?: number;
        data?: {
          id_str?: string;
          id?: number | string;
          status?: number;
          title?: string;
          user_count?: number;
          create_time?: number | string;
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
        };
      } | null;

      const d = resp?.data;
      if (!d || typeof d.status !== 'number') {
        continue;
      }

      const cleanHandle = (d.owner?.display_id || handle).replace(/^@/, '');
      const nickname = (d.owner?.nickname || cleanHandle).trim();
      const rawAvatar =
        d.owner?.avatar_medium?.url_list?.[0] || d.owner?.avatar_thumb?.url_list?.[0] || null;
      const avatarUrl = rawAvatar && isAllowedThumbnailUrl(rawAvatar) ? rawAvatar : null;
      const rawCover = d.cover?.url_list?.[0] || null;
      const coverUrl = rawCover && isAllowedThumbnailUrl(rawCover) ? rawCover : avatarUrl;
      const rawRoomId = d.id_str || (d.id !== undefined ? String(d.id) : null);
      const roomId = rawRoomId && rawRoomId !== '0' ? String(rawRoomId) : null;
      const title = (d.title || '').trim();
      const languageHint = detectLiveLanguageHint(cleanHandle, title, nickname);
      const canonicalLiveUrl = `https://www.tiktok.com/@${cleanHandle}/live`;

      if (d.status !== 2) {
        verifiedLiveStatusCache.delete(cleanHandle.toLowerCase());
        return {
          authoritative: true,
          status: {
            handle: cleanHandle,
            nickname,
            avatarUrl,
            avatarProxyUrl: buildThumbnailProxyUrl(avatarUrl),
            isLive: false,
            statusCode: d.status,
            roomId,
            title,
            viewerCount: null,
            coverUrl,
            coverProxyUrl: buildThumbnailProxyUrl(coverUrl),
            liveUrl: canonicalLiveUrl,
            startedAt: null,
            languageHint,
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
            errorCode: 'stream_ended',
            errorMessage: LIVE_ERROR_MESSAGES.stream_ended,
            statusNote: LIVE_ERROR_MESSAGES.stream_ended,
            checkedAt,
            streamCheckedAt: null,
          },
        };
      }

      const startSec = toSafeNum(d.create_time);
      const startedAt =
        startSec && startSec > 1_450_000_000 ? new Date(startSec * 1000).toISOString() : null;
      const viewerCount = toSafeNum(d.user_count);

      const parsed = parseLivePullStreams(d.stream_url?.live_core_sdk_data?.pull_data?.stream_data);
      const candidates = [...parsed.candidates];
      let hadAnyRawUrl = parsed.hadAnyRawUrl;
      let hadInvalidUrl = parsed.hadInvalidUrl;

      // Direct fallback URLs from stream_url if live_core_sdk_data is absent
      if (candidates.length === 0) {
        const directHls = d.stream_url?.hls_pull_url?.trim() || '';
        if (directHls) {
          hadAnyRawUrl = true;
          if (isAllowedLiveStreamUrl(directHls)) {
            candidates.push({
              quality: 'origin',
              format: 'hls',
              upstreamUrl: directHls,
              resolution: null,
              vcodec: null,
              bitrate: null,
            });
          } else {
            hadInvalidUrl = true;
          }
        }
        const directFlv = d.stream_url?.flv_pull_url?.trim() || '';
        if (directFlv) {
          hadAnyRawUrl = true;
          if (isAllowedLiveStreamUrl(directFlv)) {
            candidates.push({
              quality: 'origin',
              format: 'flv',
              upstreamUrl: directFlv,
              resolution: null,
              vcodec: null,
              bitrate: null,
            });
          } else {
            hadInvalidUrl = true;
          }
        }
      }

      const status = await finalizeLiveStatusFromCandidates({
        handle: cleanHandle,
        nickname,
        avatarUrl,
        coverUrl,
        roomId,
        title,
        viewerCount,
        startedAt,
        statusCode: 2,
        languageHint,
        isSubOnly: false,
        cookieHeader: '',
        candidates,
        hadAnyRawUrl,
        hadInvalidUrl,
        verifyStream,
        checkedAt,
      });

      return { authoritative: true, status };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '');
      // Explicit offline response from TikTok does not need retrying
      if (/offline|isn't online|UserOfflineError/i.test(msg)) {
        verifiedLiveStatusCache.delete(handle.toLowerCase());
        return null;
      }
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 250));
      }
    }
  }

  return null;
}

/**
 * Checks real-time TikTok LIVE status AND strictly separates profile/room status
 * from authorized, reachable playable video stream URLs (HLS/FLV).
 */
export async function fetchTikTokLiveStatus(
  rawHandle: string,
  opts?: { verifyStream?: boolean }
): Promise<TikTokLiveStatus> {
  const handle = sanitizeHandle(rawHandle);
  const liveUrl = `https://www.tiktok.com/@${handle}/live`;
  const checkedAt = new Date().toISOString();
  const verifyStream = Boolean(opts?.verifyStream);

  const offlineFallback: TikTokLiveStatus = {
    handle,
    nickname: handle,
    avatarUrl: null,
    avatarProxyUrl: null,
    isLive: false,
    statusCode: null,
    roomId: null,
    title: '',
    viewerCount: null,
    coverUrl: null,
    coverProxyUrl: null,
    liveUrl,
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
    errorCode: 'stream_ended',
    errorMessage: LIVE_ERROR_MESSAGES.stream_ended,
    statusNote: LIVE_ERROR_MESSAGES.stream_ended,
    checkedAt,
    streamCheckedAt: null,
  };

  if (!handle) return offlineFallback;

  let htmlFailedOrStripped = false;
  let httpRestricted = false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);

  try {
    const res = await fetch(liveUrl, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        'User-Agent': BROWSER_UA,
        'Accept-Language': 'tr-TR,tr;q=0.9,en;q=0.8',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });

    if (!res.ok) {
      htmlFailedOrStripped = true;
      httpRestricted = res.status === 403;
    } else {
      const cookieHeader = (
        typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : []
      )
        .map((c) => c.split(';')[0])
        .filter(Boolean)
        .join('; ');

      const html = await res.text();
      const sigiMatch = html.match(/<script id="SIGI_STATE"[^>]*>([\s\S]*?)<\/script>/);
      if (!sigiMatch) {
        htmlFailedOrStripped = true;
      } else {
        const sigi = JSON.parse(sigiMatch[1]) as {
          LiveRoom?: {
            liveRoomUserInfo?: {
              user?: {
                uniqueId?: string;
                nickname?: string;
                avatarLarger?: string;
                avatarMedium?: string;
                roomId?: string;
              };
              liveRoom?: {
                status?: number;
                title?: string;
                startTime?: number | string;
                coverUrl?: string;
                liveSubOnly?: number;
                liveRoomStats?: {
                  userCount?: number;
                };
                streamData?: {
                  pull_data?: {
                    stream_data?: string;
                  };
                };
              };
            };
          };
        };

        const info = sigi.LiveRoom?.liveRoomUserInfo;
        if (!info) {
          htmlFailedOrStripped = true;
        } else {
          const statusCode = typeof info.liveRoom?.status === 'number' ? info.liveRoom.status : null;
          const isLive = statusCode === 2;
          const userObj = info.user;
          const roomObj = info.liveRoom;
          const cleanHandle = (userObj?.uniqueId || handle).replace(/^@/, '');
          const nickname = (userObj?.nickname || cleanHandle).trim();
          const rawAvatar = userObj?.avatarMedium || userObj?.avatarLarger || null;
          const avatarUrl = rawAvatar && isAllowedThumbnailUrl(rawAvatar) ? rawAvatar : null;
          const rawCover = roomObj?.coverUrl || null;
          const coverUrl = rawCover && isAllowedThumbnailUrl(rawCover) ? rawCover : avatarUrl;
          const startSec = toSafeNum(roomObj?.startTime);
          const startedAt =
            startSec && startSec > 1_450_000_000 ? new Date(startSec * 1000).toISOString() : null;
          const viewerCount = isLive ? toSafeNum(roomObj?.liveRoomStats?.userCount) : null;
          const title = (roomObj?.title || '').trim();
          const rawRoomId = userObj?.roomId ? String(userObj.roomId) : null;
          const roomId = rawRoomId && rawRoomId !== '0' ? rawRoomId : null;
          const languageHint = detectLiveLanguageHint(cleanHandle, title, nickname);
          const canonicalLiveUrl = `https://www.tiktok.com/@${cleanHandle}/live`;

          if (isLive) {
            const { candidates, hadAnyRawUrl, hadInvalidUrl } = parseLivePullStreams(
              roomObj?.streamData?.pull_data?.stream_data
            );
            return await finalizeLiveStatusFromCandidates({
              handle: cleanHandle,
              nickname,
              avatarUrl,
              coverUrl,
              roomId,
              title,
              viewerCount,
              startedAt,
              statusCode,
              languageHint,
              isSubOnly: roomObj?.liveSubOnly === 1,
              cookieHeader,
              candidates,
              hadAnyRawUrl,
              hadInvalidUrl,
              verifyStream,
              checkedAt,
            });
          }

          // Authoritative ended status from TikTok (status === 4)
          if (statusCode === 4) {
            verifiedLiveStatusCache.delete(cleanHandle.toLowerCase());
            return {
              handle: cleanHandle,
              nickname,
              avatarUrl,
              avatarProxyUrl: buildThumbnailProxyUrl(avatarUrl),
              isLive: false,
              statusCode,
              roomId,
              title,
              viewerCount: null,
              coverUrl,
              coverProxyUrl: buildThumbnailProxyUrl(coverUrl),
              liveUrl: canonicalLiveUrl,
              startedAt,
              languageHint,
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
              errorCode: 'stream_ended',
              errorMessage: LIVE_ERROR_MESSAGES.stream_ended,
              statusNote: LIVE_ERROR_MESSAGES.stream_ended,
              checkedAt,
              streamCheckedAt: null,
            };
          }

          // Ambiguous or stripped HTML status -> fall back to connector lookup!
          htmlFailedOrStripped = true;
        }
      }
    }
  } catch {
    htmlFailedOrStripped = true;
  } finally {
    clearTimeout(timer);
  }

  // Real fallback via tiktok-live-connector fetchRoomInfo()
  if (htmlFailedOrStripped) {
    const connectorRes = await fetchLiveStatusViaConnector(handle, verifyStream, checkedAt);
    if (connectorRes?.authoritative) {
      return connectorRes.status;
    }

    // If TikTok transiently blocked both probes, avoid falsely marking a recently verified live streamer offline
    const recentLive = verifiedLiveStatusCache.get(handle.toLowerCase());
    if (
      !verifyStream &&
      recentLive &&
      Date.now() - recentLive.cachedAt < VERIFIED_LIVE_CACHE_TTL_MS
    ) {
      return { ...recentLive.status, checkedAt };
    }

    return {
      ...offlineFallback,
      errorCode: httpRestricted ? 'stream_restricted' : 'network_error',
      errorMessage: httpRestricted
        ? LIVE_ERROR_MESSAGES.stream_restricted
        : 'TikTok canlı yayın durumu şu anda doğrulanamadı (geçici erişim kısıtı).',
      statusNote: httpRestricted
        ? LIVE_ERROR_MESSAGES.stream_restricted
        : 'TikTok canlı yayın durumu şu anda doğrulanamadı (geçici erişim kısıtı).',
    };
  }

  return offlineFallback;
}

/**
 * Fetches real TikTok user profile from public /@handle webpage JSON (__UNIVERSAL_DATA_FOR_REHYDRATION__).
 */
export async function fetchTikTokUserProfile(
  rawHandle: string,
  includeLiveCheck = true
): Promise<TikTokUserProfile | null> {
  const handle = sanitizeHandle(rawHandle);
  if (!handle) return null;

  const profileUrl = `https://www.tiktok.com/@${handle}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);

  try {
    const res = await fetch(profileUrl, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        'User-Agent': BROWSER_UA,
        'Accept-Language': 'tr-TR,tr;q=0.9,en;q=0.8',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });

    if (!res.ok) return null;

    const html = await res.text();
    const match = html.match(
      /<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/
    );
    if (!match) return null;

    const data = JSON.parse(match[1]) as {
      __DEFAULT_SCOPE__?: {
        'webapp.user-detail'?: {
          userInfo?: {
            user?: {
              uniqueId?: string;
              nickname?: string;
              signature?: string;
              verified?: boolean;
              avatarLarger?: string;
              avatarMedium?: string;
              roomId?: string;
            };
            stats?: {
              followerCount?: number | string;
              followingCount?: number | string;
              heartCount?: number | string;
              heart?: number | string;
              videoCount?: number | string;
            };
          };
        };
      };
    };

    const userInfo = data.__DEFAULT_SCOPE__?.['webapp.user-detail']?.userInfo;
    const u = userInfo?.user;
    if (!u || !u.uniqueId) return null;

    const s = userInfo?.stats;
    const cleanHandle = u.uniqueId.replace(/^@/, '');
    const rawAvatar = u.avatarLarger || u.avatarMedium || null;
    const avatarUrl = rawAvatar && isAllowedThumbnailUrl(rawAvatar) ? rawAvatar : null;
    const rawRoomId = u.roomId && String(u.roomId) !== '0' ? String(u.roomId) : null;

    let liveStatus: TikTokLiveStatus | null = null;
    let isLive = Boolean(rawRoomId);

    if (includeLiveCheck) {
      liveStatus = await fetchTikTokLiveStatus(cleanHandle);
      isLive = liveStatus.isLive;
    }

    return {
      handle: cleanHandle,
      nickname: (u.nickname || cleanHandle).trim(),
      bio: (u.signature || '').trim(),
      verified: Boolean(u.verified),
      avatarUrl,
      avatarProxyUrl: buildThumbnailProxyUrl(avatarUrl),
      profileUrl: `https://www.tiktok.com/@${cleanHandle}`,
      followerCount: toSafeNum(s?.followerCount),
      followingCount: toSafeNum(s?.followingCount),
      heartCount: toSafeNum(s?.heartCount ?? s?.heart),
      videoCount: toSafeNum(s?.videoCount),
      roomId: rawRoomId || liveStatus?.roomId || null,
      isLive,
      liveStatus,
      statsSource: s ? 'tiktok_public' : 'unavailable',
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Discovers real TikTok accounts matching a @handle or keyword query.
 */
export async function searchTikTokUsers(rawQuery: string): Promise<TikTokUserProfile[]> {
  const trimmed = rawQuery.trim();
  if (!trimmed) return [];

  const handleCandidate = sanitizeHandle(trimmed);
  const candidateHandles = new Set<string>();

  if (handleCandidate && /^[A-Za-z0-9_.-]{2,40}$/.test(handleCandidate)) {
    candidateHandles.add(handleCandidate.toLowerCase());
  }

  // Also search live index for real creators matching the query
  const videoHits = await searchBingTikTokVideos(trimmed, 'tr', 1, 'Kullanıcı Arama');
  for (const hit of videoHits) {
    const h = hit.parsed.authorHandle.toLowerCase();
    if (h) candidateHandles.add(h);
    if (candidateHandles.size >= 10) break;
  }

  const orderedHandles = Array.from(candidateHandles).slice(0, 8);
  const profilesRaw = await runWithConcurrency(orderedHandles, 4, (h) =>
    fetchTikTokUserProfile(h, true)
  );

  const valid = profilesRaw.filter((p): p is TikTokUserProfile => p !== null);

  // Put exact handle match first, then LIVE creators, then highest follower count
  return valid.sort((a, b) => {
    const aExact = a.handle.toLowerCase() === handleCandidate.toLowerCase() ? 1 : 0;
    const bExact = b.handle.toLowerCase() === handleCandidate.toLowerCase() ? 1 : 0;
    if (bExact !== aExact) return bExact - aExact;
    if (Number(b.isLive) !== Number(a.isLive)) return Number(b.isLive) - Number(a.isLive);
    return (b.followerCount ?? 0) - (a.followerCount ?? 0);
  });
}

/**
 * Finds real public videos published by a specific TikTok creator.
 */
export async function fetchUserPublicVideos(
  rawHandle: string,
  page: number,
  excludeIds: string[]
): Promise<{ videos: TikTokVideoItem[]; hasMore: boolean; duplicatesRemoved: number }> {
  const handle = sanitizeHandle(rawHandle);
  if (!handle) return { videos: [], hasMore: false, duplicatesRemoved: 0 };

  const excludeSet = new Set(excludeIds.filter((id) => /^\d+$/.test(id)));
  const first = (Math.max(1, page) - 1) * 30 + 1;

  // Query both @handle and bare handle in parallel to maximize real recall
  const [batchA, batchB] = await Promise.all([
    searchBingTikTokVideos(`@${handle}`, 'tr', first, 'Kullanıcı Videoları'),
    searchBingTikTokVideos(handle, 'tr', first, 'Kullanıcı Videoları'),
  ]);

  const byId = new Map<string, DiscoveredTikTokCandidate>();
  let duplicatesRemoved = 0;

  for (const cand of [...batchA, ...batchB]) {
    // Keep strictly videos belonging to this creator (fuzzy match allows missing trailing _)
    const candHandle = cand.parsed.authorHandle.toLowerCase();
    const targetLower = handle.toLowerCase();
    if (candHandle !== targetLower && !candHandle.includes(targetLower) && !targetLower.includes(candHandle)) {
      continue;
    }

    if (excludeSet.has(cand.parsed.videoId)) {
      duplicatesRemoved++;
      continue;
    }
    if (byId.has(cand.parsed.videoId)) {
      duplicatesRemoved++;
      continue;
    }
    byId.set(cand.parsed.videoId, cand);
  }

  const candidates = Array.from(byId.values()).slice(0, 12);

  const enrichedRaw = await runWithConcurrency(candidates, 6, async (candidate) => {
    const [detail, oembed] = await Promise.all([
      fetchTikTokVideoDetail(
        candidate.parsed.canonicalUrl,
        candidate.parsed.videoId,
        candidate.parsed.authorHandle
      ),
      fetchTikTokOEmbed(candidate.parsed.canonicalUrl, candidate.parsed.authorHandle),
    ]);

    if (!detail && !oembed) return null;

    const publishedAt = detail?.publishedAt || decodeTikTokTimestamp(candidate.parsed.videoId);
    const title =
      detail?.title || oembed?.title || candidate.title || `@${candidate.parsed.authorHandle} TikTok videosu`;
    const thumbnailUrl = detail?.thumbnailUrl || oembed?.thumbnailUrl || candidate.thumbnailUrl || null;
    const authorAvatarUrl = detail?.authorAvatarUrl || null;

    const item: TikTokVideoItem = {
      id: candidate.parsed.videoId,
      url: candidate.parsed.canonicalUrl,
      embedUrl: buildTikTokEmbedUrl(candidate.parsed.videoId),
      streamUrl: detail?.hasDirectStream ? `/api/video/stream/${candidate.parsed.videoId}` : null,
      hasDirectStream: Boolean(detail?.hasDirectStream),
      title,
      hashtags: detail?.hashtags ?? extractHashtagsFromText(title),
      authorName: detail?.authorName || oembed?.authorName || candidate.parsed.authorHandle,
      authorHandle: detail?.authorHandle || oembed?.authorHandle || candidate.parsed.authorHandle,
      authorUrl: detail?.authorUrl || oembed?.authorUrl || `https://www.tiktok.com/@${candidate.parsed.authorHandle}`,
      authorAvatarUrl,
      authorAvatarProxyUrl: buildThumbnailProxyUrl(authorAvatarUrl),
      thumbnailUrl,
      thumbnailProxyUrl: buildThumbnailProxyUrl(thumbnailUrl),
      thumbnailWidth: detail?.thumbnailWidth ?? oembed?.thumbnailWidth ?? null,
      thumbnailHeight: detail?.thumbnailHeight ?? oembed?.thumbnailHeight ?? null,
      durationSec: detail?.durationSec ?? null,
      publishedAt,
      publishedSource: detail?.publishedAt ? 'tiktok_public' : publishedAt ? 'video_id' : 'unavailable',
      metrics:
        detail?.metrics && detail.metrics.source === 'tiktok_public'
          ? detail.metrics
          : sanitizeMetrics({ views: candidate.views }),
      downloadAllowed: Boolean(detail?.downloadAllowed),
      downloadStatusNote:
        detail?.downloadStatusNote || 'İndirme bilgisi doğrulanamadı.',
      qualities: detail?.qualities ?? [],
      verifiedByOembed: Boolean(oembed?.verified || detail),
      embedSupported: detail ? true : Boolean(oembed?.embedSupported),
      relevanceScore: 95,
      matchReason: `@${handle} hesabının herkese açık videosu.`,
      detectedLanguage: /[ğüşiöçĞÜŞİÖÇ]/.test(title) ? 'tr' : 'und',
      category: 'Kullanıcı İçeriği',
      sourceAngle: 'Profil',
      matchedQuery: `@${handle}`,
    };
    return item;
  });

  const videos = enrichedRaw.filter((v): v is TikTokVideoItem => v !== null);
  return {
    videos,
    hasMore: page < 4 && byId.size >= 6,
    duplicatesRemoved,
  };
}

const TR_PUBLIC_LIVE_CHANNELS = [
  'trthaber',
  'haberturk',
  'cnnturk',
  'ntv',
  'tv100',
  'sozcutv',
  'halktvcomtr',
  'ahaber',
  'trtspor',
  'beinsportstr',
  'tgrthaber',
  'haber7',
  'ekoltv',
  'trtworld',
];

const GLOBAL_PUBLIC_LIVE_CHANNELS = [
  'reuters',
  'abc7la',
  'aljazeeraenglish',
  'aljazeera',
  'alarabiya',
  'skynewsarabia',
  'gbnews',
  'livenowfox',
  'fox5dc',
  'skynews',
  'bbcnews',
  'cbsnews',
  'abcnews',
  'nbcnews',
  'euronews',
  'france24_en',
  'dwnews',
  'cna',
  'wionews',
  'globalnews',
  'ctvnews',
  'cbcnews',
  'fox5ny',
  'foxla',
  'ktla5news',
  'abc7ny',
  'nbc4la',
  'cbsla',
  'livenowfromfox',
  'fox10phoenix',
  'fox11la',
];

const TR_CHANNEL_SET = new Set(TR_PUBLIC_LIVE_CHANNELS.map((h) => h.toLowerCase()));
const AR_CHANNEL_SET = new Set(['aljazeera', 'alarabiya', 'skynewsarabia']);
const EN_CHANNEL_SET = new Set([
  'reuters',
  'abc7la',
  'aljazeeraenglish',
  'gbnews',
  'livenowfox',
  'fox5dc',
  'skynews',
  'bbcnews',
  'cbsnews',
  'abcnews',
  'nbcnews',
  'euronews',
  'france24_en',
  'dwnews',
  'cna',
  'wionews',
  'globalnews',
  'ctvnews',
  'cbcnews',
  'fox5ny',
  'foxla',
  'ktla5news',
  'abc7ny',
  'nbc4la',
  'cbsla',
  'livenowfromfox',
  'fox10phoenix',
  'fox11la',
  'trtworld',
]);

function detectLiveLanguageHint(handle: string, title: string, nickname: string): string {
  const lower = handle.toLowerCase();
  const combined = `${title} ${nickname}`;
  if (/[ğüşöçıİĞÜŞÖÇ]/.test(combined)) return 'tr';
  if (/[\u0600-\u06FF]/.test(combined) || AR_CHANNEL_SET.has(lower)) return 'ar';
  if (
    TR_CHANNEL_SET.has(lower) &&
    lower !== 'trtworld'
  ) {
    return 'tr';
  }
  if (
    /\b(canlı|yayın|haber|son dakika|türk|sohbet|oyun|müzik|istanbul|ankara)\b/i.test(combined)
  ) {
    return 'tr';
  }
  if (EN_CHANNEL_SET.has(lower)) return 'en';
  return 'und';
}

interface LiveDiscoverCacheEntry {
  liveNow: TikTokLiveStatus[];
  recentlyChecked: TikTokLiveStatus[];
  checkedCount: number;
  cachedAt: number;
}

const LIVE_DISCOVER_CACHE_TTL_MS = 45_000;
const liveDiscoverCache = new Map<string, LiveDiscoverCacheEntry>();

function buildDiscoverCacheKey(language: 'tr' | 'all', favoriteHandles: string[]): string {
  const favKey = [...new Set(favoriteHandles.map((h) => h.toLowerCase()))].sort().join(',');
  return `${language}:${favKey}`;
}

/**
 * Discovers real-time TikTok LIVE streams by checking favorite creators,
 * freshly indexed public live channels, and verified 24/7 broadcast accounts.
 * Strictly returns ONLY accounts confirmed as isLive === true right now.
 */
export async function discoverLiveStreams(
  language: 'tr' | 'all',
  favoriteHandles: string[],
  forceRefresh = false
): Promise<{
  liveNow: TikTokLiveStatus[];
  recentlyChecked: TikTokLiveStatus[];
  checkedCount: number;
}> {
  const cacheKey = buildDiscoverCacheKey(language, favoriteHandles);
  const cached = liveDiscoverCache.get(cacheKey);
  if (!forceRefresh && cached && Date.now() - cached.cachedAt < LIVE_DISCOVER_CACHE_TTL_MS) {
    return {
      liveNow: cached.liveNow,
      recentlyChecked: cached.recentlyChecked,
      checkedCount: cached.checkedCount,
    };
  }

  const handlesToCheck = new Set<string>();
  favoriteHandles.forEach((h) => {
    const clean = sanitizeHandle(h);
    if (clean) handlesToCheck.add(clean.toLowerCase());
  });

  // Always prioritize real public broadcast channels that frequently run 24/7 LIVE feeds
  const seedPool =
    language === 'tr'
      ? [...TR_PUBLIC_LIVE_CHANNELS, ...GLOBAL_PUBLIC_LIVE_CHANNELS.slice(0, 14)]
      : [...GLOBAL_PUBLIC_LIVE_CHANNELS, ...TR_PUBLIC_LIVE_CHANNELS];

  for (const h of seedPool) {
    handlesToCheck.add(h.toLowerCase());
  }

  // Supplement with fresh Bing TikTok discovery (capped timeout so slow search never blocks LIVE)
  try {
    const liveQueries =
      language === 'tr'
        ? ['tiktok canlı yayın', 'tiktok live türkçe']
        : ['tiktok live stream'];

    const searchPromise = Promise.all(
      liveQueries.map((q) => searchBingTikTokVideos(q, language, 1, 'LIVE Keşif'))
    );
    const timeoutPromise = new Promise<never[][]>((resolve) =>
      setTimeout(() => resolve([]), 2200)
    );
    const searchBatches = await Promise.race([searchPromise, timeoutPromise]);

    for (const batch of searchBatches) {
      for (const item of batch) {
        const parsed = 'parsed' in item ? (item as { parsed?: { authorHandle?: string } }).parsed : undefined;
        const h = parsed?.authorHandle ? sanitizeHandle(parsed.authorHandle).toLowerCase() : '';
        if (h) handlesToCheck.add(h);
        if (handlesToCheck.size >= 48) break;
      }
      if (handlesToCheck.size >= 48) break;
    }
  } catch {
    // Ignore optional discovery errors — primary public channel checks still run
  }

  const ordered = Array.from(handlesToCheck).slice(0, 32);
  const statuses = await runWithConcurrency(ordered, 4, (h) => fetchTikTokLiveStatus(h));

  const valid = statuses.filter((s) => Boolean(s.handle));
  const liveNow = valid
    .filter((s) => s.isLive)
    .sort((a, b) => {
      // Playable streams first, then Turkish preference when language === 'tr', then viewerCount desc
      if (a.streamAvailable !== b.streamAvailable) return a.streamAvailable ? -1 : 1;
      if (language === 'tr') {
        const aTr = a.languageHint === 'tr' ? 1 : 0;
        const bTr = b.languageHint === 'tr' ? 1 : 0;
        if (aTr !== bTr) return bTr - aTr;
      }
      return (b.viewerCount ?? 0) - (a.viewerCount ?? 0);
    });

  // Only list accounts authoritatively confirmed offline (never transient network/rate-limit errors)
  const offline = valid
    .filter((s) => !s.isLive && s.errorCode === 'stream_ended' && s.statusCode === 4)
    .slice(0, 6);

  const result: LiveDiscoverCacheEntry = {
    liveNow,
    recentlyChecked: offline,
    checkedCount: valid.length,
    cachedAt: Date.now(),
  };

  liveDiscoverCache.set(cacheKey, result);
  if (liveDiscoverCache.size > 16) {
    const oldestKey = liveDiscoverCache.keys().next().value;
    if (oldestKey) liveDiscoverCache.delete(oldestKey);
  }

  return {
    liveNow: result.liveNow,
    recentlyChecked: result.recentlyChecked,
    checkedCount: result.checkedCount,
  };
}
