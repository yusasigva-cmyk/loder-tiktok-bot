import type { VerifiedMetrics, VideoQualityOption } from '../src/types.ts';

const ALLOWED_TIKTOK_HOSTS = new Set([
  'tiktok.com',
  'www.tiktok.com',
  'm.tiktok.com',
  'vm.tiktok.com',
  'vt.tiktok.com',
]);

const ALLOWED_THUMB_SUFFIXES = [
  '.tiktokcdn.com',
  '.tiktokcdn-eu.com',
  '.tiktokcdn-us.com',
  '.tiktokcdn-in.com',
  '.tiktokv.com',
  '.tiktok.com',
  '.ibyteimg.com',
  '.byteoversea.com',
  '.muscdn.com',
  '.mm.bing.net',
];

const ALLOWED_VIDEO_SUFFIXES = [
  '.tiktok.com',
  '.tiktokcdn.com',
  '.tiktokcdn-eu.com',
  '.tiktokcdn-us.com',
  '.tiktokcdn-in.com',
  '.tiktokv.com',
  '.byteoversea.com',
  '.muscdn.com',
];

const VIDEO_URL_REGEX =
  /https?:\/\/(?:www\.|m\.)?tiktok\.com\/@([A-Za-z0-9_.-]+)\/video\/(\d{15,22})/i;

const SHORT_URL_REGEX =
  /https?:\/\/(?:vm|vt)\.tiktok\.com\/([A-Za-z0-9_-]{6,20})\/?/i;

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

export interface ParsedTikTokUrl {
  videoId: string;
  authorHandle: string;
  canonicalUrl: string;
}

export interface DiscoveredTikTokCandidate {
  parsed: ParsedTikTokUrl;
  title: string;
  thumbnailUrl: string | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  sourceAngle: string;
  matchedQuery: string;
}

export interface CachedMediaSession {
  videoId: string;
  canonicalUrl: string;
  authorHandle: string;
  title: string;
  cookieHeader: string;
  playUrl: string | null;
  downloadUrl: string | null;
  streamMap: Map<string, string>;
  qualities: VideoQualityOption[];
  durationSec: number | null;
  downloadAllowed: boolean;
  downloadStatusNote: string;
  thumbnailUrl: string | null;
  expiresAt: number;
}

const mediaCache = new Map<string, CachedMediaSession>();
const MEDIA_CACHE_TTL_MS = 5 * 60 * 1000;
const MEDIA_CACHE_MAX = 150;

export function setMediaCache(session: CachedMediaSession): void {
  if (mediaCache.size >= MEDIA_CACHE_MAX) {
    const oldestKey = mediaCache.keys().next().value;
    if (oldestKey) mediaCache.delete(oldestKey);
  }
  mediaCache.set(session.videoId, session);
}

export function getMediaCache(videoId: string): CachedMediaSession | null {
  const entry = mediaCache.get(videoId);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    mediaCache.delete(videoId);
    return null;
  }
  return entry;
}

export function isAllowedTikTokUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    return ALLOWED_TIKTOK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function isAllowedThumbnailUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host === 'localhost' || host.includes(':')) {
      return false;
    }
    return ALLOWED_THUMB_SUFFIXES.some(
      (suffix) => host === suffix.slice(1) || host.endsWith(suffix)
    );
  } catch {
    return false;
  }
}

export function isAllowedVideoStreamUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host === 'localhost' || host.includes(':')) {
      return false;
    }
    return ALLOWED_VIDEO_SUFFIXES.some(
      (suffix) => host === suffix.slice(1) || host.endsWith(suffix)
    );
  } catch {
    return false;
  }
}

export function parseTikTokVideoUrl(rawUrl: string): ParsedTikTokUrl | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const cleaned = rawUrl.trim().replace(/[),.;\]'"]+$/g, '');
  const match = cleaned.match(VIDEO_URL_REGEX);
  if (!match) return null;

  const authorHandle = match[1].replace(/^@/, '');
  const videoId = match[2];
  const canonicalUrl = `https://www.tiktok.com/@${authorHandle}/video/${videoId}`;
  return { videoId, authorHandle, canonicalUrl };
}

export function isShortTikTokUrl(rawUrl: string): boolean {
  return SHORT_URL_REGEX.test(rawUrl.trim());
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&quot;/g, '"')
    .replace(/&#34;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) =>
      String.fromCharCode(parseInt(hex, 16))
    )
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(parseInt(dec, 10)));
}

export function parseLocalizedCount(raw: string): number | null {
  const cleaned = raw.trim().replace(/\s+/g, '');
  const match = cleaned.match(
    /^(\d+(?:[.,]\d+)?)\s*(bin|mn|milyon|mr|milyar|k|m|b)?$/i
  );
  if (!match) return null;

  let numStr = match[1];
  const unit = (match[2] || '').toLowerCase();

  if (unit) {
    numStr = numStr.replace(/,/g, '.');
  } else if (/^\d{1,3}(?:\.\d{3})+$/.test(numStr)) {
    numStr = numStr.replace(/\./g, '');
  } else if (/^\d{1,3}(?:,\d{3})+$/.test(numStr)) {
    numStr = numStr.replace(/,/g, '');
  } else {
    numStr = numStr.replace(/,/g, '.');
  }

  const num = Number(numStr);
  if (!Number.isFinite(num) || num < 0) return null;

  if (unit === 'bin' || unit === 'k') return Math.round(num * 1000);
  if (unit === 'mn' || unit === 'milyon' || unit === 'm') return Math.round(num * 1_000_000);
  if (unit === 'mr' || unit === 'milyar' || unit === 'b') return Math.round(num * 1_000_000_000);
  return Math.round(num);
}

function extractViewsFromMetaText(metaText: string): number | null {
  const trMatch = metaText.match(
    /(\d+(?:[.,]\d+)?\s*(?:Bin|Mn|Milyon|Mr|Milyar|K|M|B)?)\s*(?:kez\s+görüntülendi|görüntüleme|izlenme)/i
  );
  if (trMatch) return parseLocalizedCount(trMatch[1]);

  const enMatch = metaText.match(/(\d+(?:[.,]\d+)?\s*(?:K|M|B)?)\s*views?/i);
  if (enMatch) return parseLocalizedCount(enMatch[1]);
  return null;
}

function buildHighResBingThumb(thid: string | undefined, fallbackTurl?: string): string | null {
  if (thid && /^(?:OVP|OVF)\.[A-Za-z0-9_+/=-]{8,100}$/i.test(thid)) {
    const candidate = `https://ts2.mm.bing.net/th?id=${encodeURIComponent(thid)}&pid=15.1&w=360&h=640&c=7&rs=1`;
    if (isAllowedThumbnailUrl(candidate)) return candidate;
  }
  if (fallbackTurl && isAllowedThumbnailUrl(fallbackTurl)) {
    try {
      const parsed = new URL(fallbackTurl);
      if (parsed.hostname.toLowerCase().endsWith('.mm.bing.net') && parsed.pathname === '/th') {
        parsed.searchParams.delete('W');
        parsed.searchParams.delete('H');
        parsed.searchParams.set('w', '360');
        parsed.searchParams.set('h', '640');
        parsed.searchParams.set('c', '7');
        parsed.searchParams.set('rs', '1');
        return parsed.toString();
      }
    } catch {
      // Keep original URL
    }
    return fallbackTurl;
  }
  return null;
}

export async function searchBingTikTokVideos(
  query: string,
  language: 'tr' | 'all',
  first: number,
  sourceAngle: string
): Promise<DiscoveredTikTokCandidate[]> {
  const cleanQuery = query.replace(/site:\S+/gi, '').replace(/["']/g, '').trim();
  if (!cleanQuery) return [];

  const q = /\btiktok\b/i.test(cleanQuery) ? cleanQuery : `tiktok ${cleanQuery}`;
  const url = `https://www.bing.com/videos/search?q=${encodeURIComponent(q)}&first=${Math.max(1, first)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8500);

  try {
    const res = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        'User-Agent': BROWSER_UA,
        'Accept-Language':
          language === 'tr' ? 'tr-TR,tr;q=0.9,en;q=0.6' : 'en-US,en;q=0.9,tr;q=0.8',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });

    if (!res.ok) return [];

    const html = await res.text();
    const byId = new Map<string, DiscoveredTikTokCandidate>();

    const cardChunks = html.split(/class="mc_vtvc[\s"]/);
    for (let i = 1; i < cardChunks.length; i++) {
      const chunk = cardChunks[i];
      const vrhmMatch = chunk.match(/vrhm="([^"]+)"/);
      const mmetaMatch = chunk.match(/mmeta="([^"]+)"/);

      let murl = '';
      let title = '';
      let thid = '';
      let turl = '';

      if (vrhmMatch) {
        try {
          const decoded = JSON.parse(decodeHtmlEntities(vrhmMatch[1])) as {
            murl?: string;
            pgurl?: string;
            vt?: string;
            thid?: string;
          };
          murl = decoded.murl || decoded.pgurl || '';
          title = (decoded.vt || '').trim();
          thid = decoded.thid || '';
        } catch {
          // ignore
        }
      }

      if (mmetaMatch) {
        try {
          const decodedMeta = JSON.parse(decodeHtmlEntities(mmetaMatch[1])) as {
            murl?: string;
            pgurl?: string;
            turl?: string;
          };
          if (!murl) murl = decodedMeta.murl || decodedMeta.pgurl || '';
          if (decodedMeta.turl) turl = decodedMeta.turl;
        } catch {
          // ignore
        }
      }

      const parsed = parseTikTokVideoUrl(murl);
      if (!parsed) continue;

      const plainMeta = decodeHtmlEntities(chunk.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '));
      const views = extractViewsFromMetaText(plainMeta);
      const thumbnailUrl = buildHighResBingThumb(thid, turl);

      if (!byId.has(parsed.videoId)) {
        byId.set(parsed.videoId, {
          parsed,
          title: title || `@${parsed.authorHandle} TikTok videosu`,
          thumbnailUrl,
          views,
          likes: null,
          comments: null,
          sourceAngle,
          matchedQuery: cleanQuery,
        });
      }
    }

    return Array.from(byId.values());
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export function decodeTikTokTimestamp(videoId: string): string | null {
  try {
    if (!/^\d{15,22}$/.test(videoId)) return null;
    const idBigInt = BigInt(videoId);
    const unixSeconds = Number(idBigInt >> 32n);
    const minValid = Math.floor(new Date('2016-01-01T00:00:00Z').getTime() / 1000);
    const maxValid = Math.floor(Date.now() / 1000) + 86400;
    if (!Number.isFinite(unixSeconds) || unixSeconds < minValid || unixSeconds > maxValid) {
      return null;
    }
    return new Date(unixSeconds * 1000).toISOString();
  } catch {
    return null;
  }
}

export function extractHashtagsFromText(text: string): string[] {
  const matches = text.match(/#[\p{L}\p{N}_]+/gu) || [];
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const tag of matches) {
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(tag);
  }
  return unique.slice(0, 10);
}

export function buildTikTokEmbedUrl(videoId: string): string {
  return `https://www.tiktok.com/player/v1/${encodeURIComponent(videoId)}?controls=1&progress_bar=1&play_button=1&volume_control=1&fullscreen_button=1&timestamp=1&loop=0&music_info=1&description=0&rel=0&native_context_menu=0`;
}

export function buildThumbnailProxyUrl(thumbnailUrl: string | null): string | null {
  if (!thumbnailUrl || !isAllowedThumbnailUrl(thumbnailUrl)) return null;
  return `/api/tiktok/thumb?url=${encodeURIComponent(thumbnailUrl)}`;
}

function buildCookieHeader(headers: Headers): string {
  const rawSetCookies =
    typeof (headers as unknown as { getSetCookie?: () => string[] }).getSetCookie === 'function'
      ? (headers as unknown as { getSetCookie: () => string[] }).getSetCookie()
      : [];

  if (rawSetCookies.length === 0) {
    const single = headers.get('set-cookie');
    if (!single) return '';
    return single
      .split(/,(?=[^;]+?=)/)
      .map((part) => part.split(';')[0].trim())
      .filter(Boolean)
      .join('; ');
  }

  return rawSetCookies
    .map((c) => c.split(';')[0].trim())
    .filter(Boolean)
    .join('; ');
}

function toSafeNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val) && val >= 0) return Math.round(val);
  if (typeof val === 'string' && /^\d+$/.test(val.trim())) return Number(val.trim());
  return null;
}

export interface TikTokDetailResult {
  title: string;
  hashtags: string[];
  authorName: string;
  authorHandle: string;
  authorUrl: string;
  authorAvatarUrl: string | null;
  thumbnailUrl: string | null;
  thumbnailWidth: number | null;
  thumbnailHeight: number | null;
  durationSec: number | null;
  publishedAt: string | null;
  metrics: VerifiedMetrics;
  hasDirectStream: boolean;
  downloadAllowed: boolean;
  downloadStatusNote: string;
  qualities: VideoQualityOption[];
  embedSupported: boolean;
}

function parseQualityLabel(gearName: string, width: number, height: number): string {
  const shortSide = width > 0 && height > 0 ? Math.min(width, height) : height || width;
  if (shortSide >= 2160) return '4K Ultra HD';
  if (shortSide >= 1440) return '1440p QHD';
  if (shortSide >= 1080) return '1080p Full HD';
  if (shortSide >= 720 || /720/.test(gearName)) return '720p HD';
  if (shortSide >= 540 || /540/.test(gearName)) return '540p Standart';
  if (shortSide >= 480 || /480/.test(gearName)) return '480p SD';
  return shortSide > 0 ? `${shortSide}p` : 'Orijinal';
}

export async function fetchTikTokVideoDetail(
  canonicalUrl: string,
  videoId: string,
  fallbackHandle: string
): Promise<TikTokDetailResult | null> {
  if (!isAllowedTikTokUrl(canonicalUrl)) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);

  try {
    const res = await fetch(canonicalUrl, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        'User-Agent': BROWSER_UA,
        'Accept-Language': 'tr-TR,tr;q=0.9,en;q=0.8',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });

    if (!res.ok) return null;

    const cookieHeader = buildCookieHeader(res.headers);
    const html = await res.text();
    const match = html.match(
      /<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/
    );
    if (!match) return null;

    const parsedJson = JSON.parse(match[1]) as {
      __DEFAULT_SCOPE__?: {
        'webapp.video-detail'?: {
          itemInfo?: {
            itemStruct?: {
              id?: string;
              desc?: string;
              createTime?: string | number;
              author?: {
                uniqueId?: string;
                nickname?: string;
                avatarLarger?: string;
                avatarMedium?: string;
                downloadSetting?: number;
              };
              stats?: {
                diggCount?: number | string;
                playCount?: number | string;
                commentCount?: number | string;
                shareCount?: number | string;
                collectCount?: number | string;
              };
              video?: {
                width?: number;
                height?: number;
                duration?: number;
                cover?: string;
                originCover?: string;
                playAddr?: string;
                downloadAddr?: string;
                bitrateInfo?: Array<{
                  GearName?: string;
                  Bitrate?: number;
                  PlayAddr?: {
                    Width?: number;
                    Height?: number;
                    DataSize?: string | number;
                    UrlList?: string[];
                  };
                }>;
              };
            };
          };
        };
      };
    };

    const item = parsedJson.__DEFAULT_SCOPE__?.['webapp.video-detail']?.itemInfo?.itemStruct;
    if (!item || !item.id) return null;

    const desc = (item.desc || '').trim();
    const authorHandle = (item.author?.uniqueId || fallbackHandle).replace(/^@/, '');
    const authorName = (item.author?.nickname || authorHandle).trim();
    const authorUrl = `https://www.tiktok.com/@${authorHandle}`;

    const rawAvatar = item.author?.avatarMedium || item.author?.avatarLarger || null;
    const authorAvatarUrl = rawAvatar && isAllowedThumbnailUrl(rawAvatar) ? rawAvatar : null;

    const rawCover = item.video?.originCover || item.video?.cover || null;
    const thumbnailUrl = rawCover && isAllowedThumbnailUrl(rawCover) ? rawCover : null;

    const createSec = toSafeNumber(item.createTime);
    const publishedAt =
      createSec && createSec > 1_450_000_000
        ? new Date(createSec * 1000).toISOString()
        : decodeTikTokTimestamp(videoId);

    const likes = toSafeNumber(item.stats?.diggCount);
    const views = toSafeNumber(item.stats?.playCount);
    const comments = toSafeNumber(item.stats?.commentCount);
    const shares = toSafeNumber(item.stats?.shareCount);
    const saves = toSafeNumber(item.stats?.collectCount);

    const rawPlayAddr = item.video?.playAddr || null;
    const rawDownloadAddr = item.video?.downloadAddr || null;
    const playUrl = rawPlayAddr && isAllowedVideoStreamUrl(rawPlayAddr) ? rawPlayAddr : null;
    const downloadUrl =
      rawDownloadAddr && isAllowedVideoStreamUrl(rawDownloadAddr) ? rawDownloadAddr : null;

    // Respect creator downloadSetting strictly (0 or undefined = allowed by TikTok)
    const creatorSetting = item.author?.downloadSetting;
    const downloadAllowed =
      (creatorSetting === undefined || creatorSetting === 0) && Boolean(downloadUrl || playUrl);

    const downloadStatusNote = downloadAllowed
      ? 'İçerik üreticisi indirmeye izin veriyor. Kaynağın sağladığı orijinal MP4 sürümü ve ses kalitesi sunulur.'
      : 'İçerik üreticisi bu videonun indirilmesini kısıtlamış. Resmi TikTok bağlantısından izleyebilirsiniz.';

    const streamMap = new Map<string, string>();
    const qualities: VideoQualityOption[] = [];
    const seenResLabels = new Set<string>();

    // Populate real adaptive quality tiers from TikTok's bitrateInfo
    const bitrateList = item.video?.bitrateInfo ?? [];
    const sortedBitrates = [...bitrateList].sort((a, b) => {
      const ah = a.PlayAddr?.Height || 0;
      const bh = b.PlayAddr?.Height || 0;
      if (bh !== ah) return bh - ah;
      return (b.Bitrate || 0) - (a.Bitrate || 0);
    });

    for (const br of sortedBitrates) {
      const candidateUrl = (br.PlayAddr?.UrlList ?? []).find((u) => isAllowedVideoStreamUrl(u));
      if (!candidateUrl) continue;
      const h = br.PlayAddr?.Height || item.video?.height || 0;
      const w = br.PlayAddr?.Width || item.video?.width || 0;
      const label = parseQualityLabel(br.GearName || '', w, h);
      if (seenResLabels.has(label)) continue;
      seenResLabels.add(label);

      const qId = `q_${label.toLowerCase().replace(/[^a-z0-9]/g, '_')}`;
      streamMap.set(qId, candidateUrl);
      qualities.push({
        id: qId,
        label,
        resolution: w > 0 && h > 0 ? `${w}x${h}` : label,
        height: h,
        width: w,
        sizeBytes: toSafeNumber(br.PlayAddr?.DataSize),
        bitrate: toSafeNumber(br.Bitrate),
        format: 'mp4',
        hasWatermark: false,
        watermarkNote: 'Kaynağın sağladığı filigransız akış sürümü',
        downloadable: downloadAllowed,
      });
    }

    // Ensure official downloadAddr option is included when available
    if (downloadUrl && downloadAllowed) {
      streamMap.set('official_dl', downloadUrl);
      const dw = item.video?.width || 0;
      const dh = item.video?.height || 0;
      const dShort = dw > 0 && dh > 0 ? Math.min(dw, dh) : dh;
      qualities.push({
        id: 'official_dl',
        label: dShort >= 1080 ? 'Resmi 1080p İndirme' : dShort >= 720 ? 'Resmi 720p İndirme' : 'Resmi TikTok MP4',
        resolution: dw > 0 && dh > 0 ? `${dw}x${dh}` : 'Orijinal',
        height: dh,
        width: dw,
        sizeBytes: null,
        bitrate: null,
        format: 'mp4',
        hasWatermark: true,
        watermarkNote: 'TikTok resmi indirme bağlantısı (kaynak filigranı içerebilir)',
        downloadable: true,
      });
    } else if (playUrl && qualities.length === 0) {
      streamMap.set('original', playUrl);
      const dw = item.video?.width || 0;
      const dh = item.video?.height || 0;
      qualities.push({
        id: 'original',
        label: parseQualityLabel('', dw, dh),
        resolution: dw > 0 && dh > 0 ? `${dw}x${dh}` : 'Orijinal',
        height: dh,
        width: dw,
        sizeBytes: null,
        bitrate: null,
        format: 'mp4',
        hasWatermark: false,
        watermarkNote: 'Kaynağın sağladığı orijinal MP4 akışı',
        downloadable: downloadAllowed,
      });
    }

    const bestPlayUrl =
      (playUrl && isAllowedVideoStreamUrl(playUrl) ? playUrl : null) ||
      (qualities[0] ? streamMap.get(qualities[0].id) || null : null);

    setMediaCache({
      videoId,
      canonicalUrl,
      authorHandle,
      title: desc || `@${authorHandle} TikTok videosu`,
      cookieHeader,
      playUrl: bestPlayUrl,
      downloadUrl,
      streamMap,
      qualities,
      durationSec: toSafeNumber(item.video?.duration),
      downloadAllowed,
      downloadStatusNote,
      thumbnailUrl,
      expiresAt: Date.now() + MEDIA_CACHE_TTL_MS,
    });

    const hasAnyMetric =
      likes !== null || views !== null || comments !== null || shares !== null;

    return {
      title: desc,
      hashtags: extractHashtagsFromText(desc),
      authorName,
      authorHandle,
      authorUrl,
      authorAvatarUrl,
      thumbnailUrl,
      thumbnailWidth: toSafeNumber(item.video?.width),
      thumbnailHeight: toSafeNumber(item.video?.height),
      durationSec: toSafeNumber(item.video?.duration),
      publishedAt,
      metrics: {
        likes,
        views,
        comments,
        shares,
        saves,
        source: hasAnyMetric ? 'tiktok_public' : 'unavailable',
      },
      hasDirectStream: Boolean(bestPlayUrl),
      downloadAllowed,
      downloadStatusNote,
      qualities,
      embedSupported: true,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveShortTikTokUrl(rawUrl: string): Promise<ParsedTikTokUrl | null> {
  if (!isAllowedTikTokUrl(rawUrl)) return null;
  const direct = parseTikTokVideoUrl(rawUrl);
  if (direct) return direct;

  if (!isShortTikTokUrl(rawUrl)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(rawUrl, {
      method: 'HEAD',
      redirect: 'manual',
      signal: controller.signal,
      headers: { 'User-Agent': BROWSER_UA },
    });
    const location = res.headers.get('location');
    if (location && isAllowedTikTokUrl(location)) {
      return parseTikTokVideoUrl(location);
    }
    if (res.url && isAllowedTikTokUrl(res.url)) {
      return parseTikTokVideoUrl(res.url);
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface TikTokOEmbedResult {
  title: string;
  authorName: string;
  authorHandle: string;
  authorUrl: string;
  thumbnailUrl: string | null;
  thumbnailWidth: number | null;
  thumbnailHeight: number | null;
  embedSupported: boolean;
  verified: boolean;
}

export async function fetchTikTokOEmbed(
  canonicalUrl: string,
  fallbackHandle: string
): Promise<TikTokOEmbedResult | null> {
  if (!isAllowedTikTokUrl(canonicalUrl)) return null;

  const endpoint = `https://www.tiktok.com/oembed?url=${encodeURIComponent(canonicalUrl)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);

  try {
    const res = await fetch(endpoint, {
      method: 'GET',
      signal: controller.signal,
      headers: { Accept: 'application/json', 'User-Agent': BROWSER_UA },
    });
    if (!res.ok) return null;

    const data = (await res.json()) as {
      title?: string;
      author_name?: string;
      author_url?: string;
      author_unique_id?: string;
      thumbnail_url?: string;
      thumbnail_width?: number;
      thumbnail_height?: number;
      html?: string;
    };

    const rawHandle =
      typeof data.author_unique_id === 'string' && data.author_unique_id.trim()
        ? data.author_unique_id.trim().replace(/^@/, '')
        : fallbackHandle;

    const safeAuthorUrl =
      typeof data.author_url === 'string' && isAllowedTikTokUrl(data.author_url)
        ? data.author_url
        : `https://www.tiktok.com/@${rawHandle}`;

    const safeThumbUrl =
      typeof data.thumbnail_url === 'string' && isAllowedThumbnailUrl(data.thumbnail_url)
        ? data.thumbnail_url
        : null;

    const htmlStr = typeof data.html === 'string' ? data.html : '';
    const embedSupported =
      htmlStr.includes('player/v1/') ||
      htmlStr.includes('tiktok-embed') ||
      htmlStr.includes('<iframe');

    return {
      title: typeof data.title === 'string' ? data.title.trim() : '',
      authorName:
        typeof data.author_name === 'string' && data.author_name.trim()
          ? data.author_name.trim()
          : rawHandle,
      authorHandle: rawHandle,
      authorUrl: safeAuthorUrl,
      thumbnailUrl: safeThumbUrl,
      thumbnailWidth: typeof data.thumbnail_width === 'number' ? data.thumbnail_width : null,
      thumbnailHeight: typeof data.thumbnail_height === 'number' ? data.thumbnail_height : null,
      embedSupported,
      verified: true,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function normalizeCountNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.round(value);
  }
  return null;
}

export function sanitizeMetrics(input?: {
  likes?: unknown;
  views?: unknown;
  comments?: unknown;
  shares?: unknown;
  saves?: unknown;
}): VerifiedMetrics {
  const likes = normalizeCountNumber(input?.likes);
  const views = normalizeCountNumber(input?.views);
  const comments = normalizeCountNumber(input?.comments);
  const shares = normalizeCountNumber(input?.shares);
  const saves = normalizeCountNumber(input?.saves);
  const hasAny = likes !== null || views !== null || comments !== null || shares !== null;
  return {
    likes,
    views,
    comments,
    shares,
    saves,
    source: hasAny ? 'search_snippet' : 'unavailable',
  };
}
