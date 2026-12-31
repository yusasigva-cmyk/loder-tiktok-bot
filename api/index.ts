import cookieParser from 'cookie-parser';
import express, { type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import { loadCuratedFeed, runSmartDiscovery } from '../server/discovery.ts';
import { privacyPageHandler, termsPageHandler } from '../server/legalPages.ts';
import {
  corsAllowlistMiddleware,
  getAuthStatusHandler,
  getAuthUrlHandler,
  loginRedirectHandler,
  logoutAuthHandler,
  oauthCallbackHandler,
  refreshAuthHandler,
} from '../server/tiktokOAuth.ts';
import {
  buildThumbnailProxyUrl,
  buildTikTokEmbedUrl,
  decodeTikTokTimestamp,
  extractHashtagsFromText,
  fetchTikTokOEmbed,
  fetchTikTokVideoDetail,
  getMediaCache,
  isAllowedThumbnailUrl,
  isAllowedVideoStreamUrl,
  parseTikTokVideoUrl,
  resolveShortTikTokUrl,
  sanitizeMetrics,
} from '../server/tiktok.ts';
import {
  discoverLiveStreams,
  fetchTikTokLiveStatus,
  fetchTikTokUserProfile,
  fetchUserPublicVideos,
  sanitizeHandle,
  searchTikTokUsers,
} from '../server/users.ts';
import type { DownloadInfoResponse, FeedTab, TikTokVideoItem } from '../src/types.ts';

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const PERSISTENT_BACKEND_ERROR =
  'Bu özellik sürekli çalışan Node.js + FFmpeg + SQLite sunucusu gerektirir. Vercel serverless ortamında devre dışıdır.';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(corsAllowlistMiddleware);
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

// Health check
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    runtime: 'vercel-serverless',
    hasGeminiKey: Boolean(process.env.GEMINI_API_KEY),
    hasTikTokOAuth: Boolean(process.env.TIKTOK_CLIENT_KEY && process.env.TIKTOK_CLIENT_SECRET),
    persistentBackendAvailable: false,
  });
});

// ==================== OFFICIAL TIKTOK OAUTH 2.0 (PKCE + STATE) ====================
app.get('/api/auth/url', getAuthUrlHandler);
app.get('/api/auth/login', loginRedirectHandler);
app.get('/auth/callback', oauthCallbackHandler);
app.get('/auth/callback/', oauthCallbackHandler);
app.get('/api/auth/status', getAuthStatusHandler);
app.post('/api/auth/refresh', refreshAuthHandler);
app.post('/api/auth/logout', logoutAuthHandler);

// ==================== LEGAL PAGES ====================
app.get('/terms', termsPageHandler);
app.get('/terms/', termsPageHandler);
app.get('/privacy', privacyPageHandler);
app.get('/privacy/', privacyPageHandler);

// ==================== TIKTOK SITE VERIFICATION TXT ====================
const TIKTOK_VERIFICATION_FILES: ReadonlyArray<{ filename: string; fallback: string }> = [
  {
    filename: 'tiktokia4hGgE9Uq0TlGWdsr8R4mTZvF45WU4T.txt',
    fallback: 'tiktok-developers-site-verification=ia4hGgE9Uq0TlGWdsr8R4mTZvF45WU4T',
  },
  {
    filename: 'tiktokCmv2LSnGsavRw52H85kpX2LKcvyEE78V.txt',
    fallback: 'tiktok-developers-site-verification=Cmv2LSnGsavRw52H85kpX2LKcvyEE78V',
  },
];

for (const { filename, fallback } of TIKTOK_VERIFICATION_FILES) {
  app.get(`/${filename}`, (_req: Request, res: Response) => {
    const candidates = [
      path.join(process.cwd(), 'public', filename),
      path.join(process.cwd(), 'dist', filename),
    ];
    const filePath = candidates.find((p) => fs.existsSync(p));
    const content = filePath ? fs.readFileSync(filePath) : Buffer.from(fallback, 'utf8');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).send(content);
  });
}

async function ensureMediaSession(videoId: string, authorHandleHint?: string) {
  const cached = getMediaCache(videoId);
  if (cached) return cached;
  if (!/^\d{15,22}$/.test(videoId)) return null;

  const handle = (authorHandleHint || 'tiktok').replace(/[^A-Za-z0-9_.-]/g, '') || 'tiktok';
  const canonicalUrl = `https://www.tiktok.com/@${handle}/video/${videoId}`;
  await fetchTikTokVideoDetail(canonicalUrl, videoId, handle);
  return getMediaCache(videoId);
}

// ==================== STATELESS DISCOVERY, VIDEO & USER ENDPOINTS ====================

app.post('/api/feed', async (req: Request, res: Response) => {
  try {
    const rawTab = req.body?.tab;
    const tab: FeedTab =
      rawTab === 'foryou' || rawTab === 'popular' ? rawTab : 'discover';
    const page = Number.isFinite(Number(req.body?.page)) ? Number(req.body.page) : 1;
    const language = req.body?.language === 'all' ? 'all' : 'tr';
    const excludeIds = Array.isArray(req.body?.excludeIds)
      ? req.body.excludeIds.filter((x: unknown): x is string => typeof x === 'string')
      : [];
    const interestHint =
      typeof req.body?.interestHint === 'string' ? req.body.interestHint.slice(0, 100) : undefined;

    const payload = await loadCuratedFeed({ tab, page, language, excludeIds, interestHint });
    res.json(payload);
  } catch (err) {
    console.error('Feed error:', err);
    res.status(500).json({ error: 'Video akışı yüklenirken bir hata oluştu.' });
  }
});

app.post('/api/search', async (req: Request, res: Response) => {
  try {
    const query = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
    if (!query || query.length < 2) {
      res.status(400).json({ error: 'Lütfen arama yapmak için en az 2 karakter girin.' });
      return;
    }
    if (query.length > 240) {
      res.status(400).json({ error: 'Arama sorgusu çok uzun (en fazla 240 karakter).' });
      return;
    }
    const language = req.body?.language === 'all' ? 'all' : 'tr';
    const page = Number.isFinite(Number(req.body?.page)) ? Number(req.body.page) : 1;
    const excludeIds = Array.isArray(req.body?.excludeIds)
      ? req.body.excludeIds.filter((x: unknown): x is string => typeof x === 'string')
      : [];
    const strictRelevance =
      typeof req.body?.strictRelevance === 'boolean' ? req.body.strictRelevance : true;

    const payload = await runSmartDiscovery({ query, language, page, excludeIds, strictRelevance });
    res.json(payload);
  } catch (err) {
    console.error('Smart discovery error:', err);
    res.status(500).json({ error: 'Video keşfi sırasında beklenmeyen bir hata oluştu.' });
  }
});

app.post('/api/video/inspect', async (req: Request, res: Response) => {
  try {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!rawUrl) {
      res.status(400).json({ error: 'Lütfen geçerli bir TikTok video bağlantısı girin.' });
      return;
    }
    const parsed = parseTikTokVideoUrl(rawUrl) || (await resolveShortTikTokUrl(rawUrl));
    if (!parsed) {
      res.status(400).json({ error: 'Geçerli bir TikTok video bağlantısı algılanamadı.' });
      return;
    }
    const [detail, oembed] = await Promise.all([
      fetchTikTokVideoDetail(parsed.canonicalUrl, parsed.videoId, parsed.authorHandle),
      fetchTikTokOEmbed(parsed.canonicalUrl, parsed.authorHandle),
    ]);
    if (!detail && !oembed) {
      res.status(404).json({ error: 'Bu video bulunamadı veya gizli/kısıtlı durumda.' });
      return;
    }

    const title = (detail?.title || oembed?.title || 'TikTok Videosu').trim();
    const authorHandle = detail?.authorHandle || oembed?.authorHandle || parsed.authorHandle;
    const authorName = detail?.authorName || oembed?.authorName || authorHandle;
    const thumbnailUrl = detail?.thumbnailUrl || oembed?.thumbnailUrl || null;
    const authorAvatarUrl = detail?.authorAvatarUrl || null;
    const hasDirectStream = Boolean(detail?.hasDirectStream);
    const publishedAt = detail?.publishedAt || decodeTikTokTimestamp(parsed.videoId);

    const video: TikTokVideoItem = {
      id: parsed.videoId,
      url: parsed.canonicalUrl,
      embedUrl: buildTikTokEmbedUrl(parsed.videoId),
      streamUrl: hasDirectStream
        ? `/api/video/stream/${parsed.videoId}?h=${encodeURIComponent(authorHandle)}`
        : null,
      hasDirectStream,
      title,
      hashtags: extractHashtagsFromText(title),
      authorName,
      authorHandle,
      authorUrl: `https://www.tiktok.com/@${authorHandle}`,
      authorAvatarUrl,
      authorAvatarProxyUrl: buildThumbnailProxyUrl(authorAvatarUrl),
      thumbnailUrl,
      thumbnailProxyUrl: buildThumbnailProxyUrl(thumbnailUrl),
      thumbnailWidth: oembed?.thumbnailWidth ?? null,
      thumbnailHeight: oembed?.thumbnailHeight ?? null,
      durationSec: detail?.durationSec ?? null,
      publishedAt,
      publishedSource: detail?.publishedAt ? 'tiktok_public' : publishedAt ? 'video_id' : 'unavailable',
      metrics: sanitizeMetrics(detail?.metrics),
      downloadAllowed: Boolean(detail?.downloadAllowed),
      downloadStatusNote:
        detail?.downloadStatusNote ||
        'Bu bağlantı için doğrulanmış MP4 indirme akışı bulunamadı.',
      qualities: detail?.qualities || [],
      verifiedByOembed: Boolean(oembed),
      embedSupported: true,
      relevanceScore: 100,
      matchReason: 'Doğrudan TikTok video bağlantısı doğrulandı.',
      detectedLanguage: 'tr',
      category: 'Doğrudan Bağlantı',
      sourceAngle: 'Bağlantı inceleme',
      matchedQuery: rawUrl,
    };

    res.json({ video });
  } catch (err) {
    console.error('Inspect error:', err);
    res.status(500).json({ error: 'Video bilgileri alınırken bir hata oluştu.' });
  }
});

app.get('/api/video/download-info/:videoId', async (req: Request, res: Response) => {
  try {
    const videoId = String(req.params.videoId || '');
    const handle = typeof req.query.h === 'string' ? req.query.h : 'tiktok';
    if (!/^\d{15,22}$/.test(videoId)) {
      res.status(400).json({ error: 'Geçersiz video kimliği.' });
      return;
    }
    const safeHandle = handle.replace(/[^A-Za-z0-9_.-]/g, '') || 'tiktok';
    const canonicalUrl = `https://www.tiktok.com/@${safeHandle}/video/${videoId}`;
    const [detail, oembed] = await Promise.all([
      fetchTikTokVideoDetail(canonicalUrl, videoId, safeHandle),
      fetchTikTokOEmbed(canonicalUrl, safeHandle),
    ]);
    const payload: DownloadInfoResponse = {
      videoId,
      title: detail?.title || oembed?.title || 'TikTok Videosu',
      authorHandle: detail?.authorHandle || oembed?.authorHandle || safeHandle,
      durationSec: detail?.durationSec ?? null,
      downloadAllowed: Boolean(detail?.downloadAllowed),
      statusNote:
        detail?.downloadStatusNote ||
        'Bu video için herkese açık MP4 indirme bağlantısı bulunamadı.',
      thumbnailProxyUrl: buildThumbnailProxyUrl(detail?.thumbnailUrl || oembed?.thumbnailUrl || null),
      qualities: detail?.qualities || [],
      tiktokUrl: canonicalUrl,
    };
    res.json(payload);
  } catch {
    res.status(500).json({ error: 'İndirme bilgileri alınamadı.' });
  }
});

app.get('/api/video/stream/:videoId', async (req: Request, res: Response) => {
  try {
    const videoId = String(req.params.videoId || '');
    const handle = typeof req.query.h === 'string' ? req.query.h : undefined;
    if (!/^\d{15,22}$/.test(videoId)) {
      res.status(400).json({ error: 'Geçersiz video kimliği.' });
      return;
    }
    const session = await ensureMediaSession(videoId, handle);
    const streamUrl = session?.playUrl || null;
    if (!streamUrl || !isAllowedVideoStreamUrl(streamUrl)) {
      res.status(404).json({ error: 'Doğrudan video akışı bulunamadı.' });
      return;
    }
    const headers: Record<string, string> = {
      'User-Agent': BROWSER_UA,
      Referer: 'https://www.tiktok.com/',
    };
    if (typeof req.headers.range === 'string') headers.Range = req.headers.range;
    const upstream = await fetch(streamUrl, { headers });
    if (!upstream.ok && upstream.status !== 206) {
      res.status(502).json({ error: 'Video kaynağı yanıt vermedi.' });
      return;
    }
    res.status(upstream.status);
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
      const v = upstream.headers.get(h);
      if (v) res.setHeader(h, v);
    }
    if (!upstream.body) {
      res.end();
      return;
    }
    Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]).pipe(res);
  } catch {
    if (!res.headersSent) res.status(502).json({ error: 'Video akışı başlatılamadı.' });
  }
});

app.get('/api/video/download/:videoId', async (req: Request, res: Response) => {
  try {
    const videoId = String(req.params.videoId || '');
    const qualityId = typeof req.query.q === 'string' ? req.query.q : 'hd';
    const handle = typeof req.query.h === 'string' ? req.query.h : undefined;
    if (!/^\d{15,22}$/.test(videoId)) {
      res.status(400).json({ error: 'Geçersiz video kimliği.' });
      return;
    }
    const session = await ensureMediaSession(videoId, handle);
    if (!session) {
      res.status(404).json({ error: 'Video kaynağına ulaşılamadı.' });
      return;
    }
    if (!session.downloadAllowed) {
      res.status(403).json({
        error: 'İçerik üreticisi bu videonun indirilmesine izin vermiyor.',
      });
      return;
    }
    const targetUrl =
      (qualityId && session.streamMap.get(qualityId)) ||
      session.streamMap.get(session.qualities[0]?.id || '') ||
      session.downloadUrl ||
      session.playUrl;
    if (!targetUrl || !isAllowedVideoStreamUrl(targetUrl)) {
      res.status(404).json({ error: 'İndirilebilir MP4 akışı bulunamadı.' });
      return;
    }
    const upstream = await fetch(targetUrl, {
      headers: { 'User-Agent': BROWSER_UA, Referer: 'https://www.tiktok.com/' },
    });
    if (!upstream.ok) {
      res.status(502).json({ error: 'MP4 kaynağı yanıt vermedi.' });
      return;
    }
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Content-Disposition', `attachment; filename="tiktok-${videoId}.mp4"`);
    const len = upstream.headers.get('content-length');
    if (len) res.setHeader('Content-Length', len);
    if (!upstream.body) {
      res.end();
      return;
    }
    Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]).pipe(res);
  } catch {
    if (!res.headersSent) res.status(502).json({ error: 'Video indirilemedi.' });
  }
});

app.get('/api/tiktok/thumb', async (req: Request, res: Response) => {
  try {
    const rawUrl = typeof req.query.u === 'string' ? req.query.u : '';
    if (!rawUrl || !isAllowedThumbnailUrl(rawUrl)) {
      res.status(400).json({ error: 'Geçersiz küçük resim bağlantısı.' });
      return;
    }
    const upstream = await fetch(rawUrl, {
      headers: { 'User-Agent': BROWSER_UA, Referer: 'https://www.tiktok.com/' },
    });
    if (!upstream.ok) {
      res.status(404).end();
      return;
    }
    const ct = upstream.headers.get('content-type') || 'image/jpeg';
    if (!ct.startsWith('image/')) {
      res.status(415).end();
      return;
    }
    res.setHeader('Content-Type', ct);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.send(buf);
  } catch {
    if (!res.headersSent) res.status(502).end();
  }
});

app.post('/api/users/search', async (req: Request, res: Response) => {
  try {
    const query = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
    if (!query || query.length < 2) {
      res.status(400).json({ error: 'Lütfen en az 2 karakter girin.' });
      return;
    }
    const users = await searchTikTokUsers(query);
    res.json({ users });
  } catch {
    res.status(500).json({ error: 'Kullanıcı araması sırasında bir hata oluştu.' });
  }
});

app.get('/api/users/:handle', async (req: Request, res: Response) => {
  try {
    const handle = sanitizeHandle(String(req.params.handle || ''));
    if (!handle) {
      res.status(400).json({ error: 'Geçersiz TikTok kullanıcı adı.' });
      return;
    }
    const profile = await fetchTikTokUserProfile(handle, true);
    if (!profile) {
      res.status(404).json({ error: `@${handle} hesabı bulunamadı veya gizli.` });
      return;
    }
    res.json({ profile });
  } catch {
    res.status(500).json({ error: 'Profil bilgileri alınamadı.' });
  }
});

app.post('/api/users/:handle/videos', async (req: Request, res: Response) => {
  try {
    const handle = sanitizeHandle(String(req.params.handle || ''));
    if (!handle) {
      res.status(400).json({ error: 'Geçersiz TikTok kullanıcı adı.' });
      return;
    }
    const page = Number.isFinite(Number(req.body?.page)) ? Math.max(1, Number(req.body.page)) : 1;
    const excludeIds = Array.isArray(req.body?.excludeIds)
      ? req.body.excludeIds.filter((x: unknown): x is string => typeof x === 'string')
      : [];
    const payload = await fetchUserPublicVideos(handle, page, excludeIds);
    res.json(payload);
  } catch {
    res.status(500).json({ error: 'Kullanıcı videoları yüklenemedi.' });
  }
});

app.get('/api/live/status/:handle', async (req: Request, res: Response) => {
  try {
    const handle = sanitizeHandle(String(req.params.handle || ''));
    if (!handle) {
      res.status(400).json({ error: 'Geçersiz TikTok kullanıcı adı.' });
      return;
    }
    const verifyStream = req.query.verify !== '0';
    const status = await fetchTikTokLiveStatus(handle, { verifyStream });
    res.json({ status });
  } catch {
    res.status(500).json({ error: 'Canlı yayın durumu kontrol edilemedi.' });
  }
});

app.get('/api/live/stream-info/:handle', async (req: Request, res: Response) => {
  try {
    const handle = sanitizeHandle(String(req.params.handle || ''));
    if (!handle) {
      res.status(400).json({ error: 'Geçersiz TikTok kullanıcı adı.' });
      return;
    }
    const status = await fetchTikTokLiveStatus(handle, { verifyStream: true });
    res.json({ status });
  } catch {
    res.status(500).json({ error: 'Canlı yayın akışı doğrulanamadı.' });
  }
});

app.post('/api/live/check-batch', async (req: Request, res: Response) => {
  try {
    const rawHandles: unknown[] = Array.isArray(req.body?.handles) ? req.body.handles : [];
    const handles: string[] = Array.from(
      new Set<string>(
        rawHandles
          .filter((h): h is string => typeof h === 'string')
          .map((h: string) => sanitizeHandle(h))
          .filter(Boolean)
      )
    ).slice(0, 20);
    if (handles.length === 0) {
      res.json({ statuses: [] });
      return;
    }
    const statuses = await Promise.all(handles.map((h) => fetchTikTokLiveStatus(h)));
    res.json({ statuses });
  } catch {
    res.status(500).json({ error: 'Toplu canlı yayın kontrolü başarısız oldu.' });
  }
});

app.post('/api/live/discover', async (req: Request, res: Response) => {
  try {
    const language = req.body?.language === 'all' ? 'all' : 'tr';
    const rawFavorites: unknown[] = Array.isArray(req.body?.favoriteHandles)
      ? req.body.favoriteHandles
      : [];
    const favoriteHandles: string[] = rawFavorites
      .filter((h): h is string => typeof h === 'string')
      .map((h: string) => sanitizeHandle(h))
      .filter(Boolean)
      .slice(0, 12);
    const payload = await discoverLiveStreams(language, favoriteHandles);
    res.json(payload);
  } catch {
    res.status(500).json({ error: 'Canlı yayınlar taranamadı.' });
  }
});

// ==================== STATEFUL / FFMPEG / SQLITE ENDPOINTS (JSON 503 ON VERCEL) ====================

app.get('/api/recordings', (_req: Request, res: Response) => {
  res.status(200).json({
    recordings: [],
    trash: [],
    active: [],
    storage: null,
    settings: null,
    autoCreators: [],
    favoriteCreators: [],
    notifications: [],
    persistentBackendAvailable: false,
    warning: PERSISTENT_BACKEND_ERROR,
  });
});

app.all('/api/recordings/*', (_req: Request, res: Response) => {
  res.status(503).json({
    error: PERSISTENT_BACKEND_ERROR,
    code: 'REQUIRES_PERSISTENT_BACKEND',
  });
});

app.all('/api/favorites/creators*', (_req: Request, res: Response) => {
  res.status(503).json({
    error: PERSISTENT_BACKEND_ERROR,
    code: 'REQUIRES_PERSISTENT_BACKEND',
  });
});

app.all('/api/live/chat/*', (_req: Request, res: Response) => {
  res.status(503).json({
    error: 'Canlı SSE sohbet akışı sürekli çalışan Node.js backend servisi gerektirir.',
    code: 'REQUIRES_PERSISTENT_BACKEND',
  });
});

app.all('/api/live/hls/*', (_req: Request, res: Response) => {
  res.status(503).json({
    error: 'Canlı HLS video proxy servisi sürekli çalışan Node.js backend gerektirir.',
    code: 'REQUIRES_PERSISTENT_BACKEND',
  });
});

app.all('/api/live/segment', (_req: Request, res: Response) => {
  res.status(503).json({
    error: 'Canlı segment proxy servisi sürekli çalışan Node.js backend gerektirir.',
    code: 'REQUIRES_PERSISTENT_BACKEND',
  });
});

app.all('/api/live/flv/*', (_req: Request, res: Response) => {
  res.status(503).json({
    error: 'Canlı FLV video proxy servisi sürekli çalışan Node.js backend gerektirir.',
    code: 'REQUIRES_PERSISTENT_BACKEND',
  });
});

// Never return HTML for unknown /api/* paths
app.use('/api', (_req: Request, res: Response) => {
  res.status(404).json({ error: 'API uç noktası bulunamadı.' });
});

export default app;
