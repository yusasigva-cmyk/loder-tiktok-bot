import 'dotenv/config';
import cookieParser from 'cookie-parser';
import express, { type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import { fileURLToPath } from 'url';
import { loadCuratedFeed, runSmartDiscovery } from './server/discovery.ts';
import { buildProjectBackupTxt, buildProjectBackupZip } from './server/projectBackup.ts';
import {
  getLiveChatConnectorStatus,
  handleLiveChatSend,
  handleLiveChatSse,
  startDefaultLiveChatMonitor,
} from './server/liveChat.ts';
import { listSpamViolations } from './server/spamDetector.ts';
import { sharedModerationEngine } from './server/moderationEngine.ts';
import {
  addUserModerationNote,
  clearModerationLogs,
  deleteUserModerationNote,
  listModerationLogs,
  listUserModerationNotes,
} from './server/moderationLogs.ts';
import {
  adminTokenLoginHandler,
  adminTokenLogoutHandler,
  getModerationAdminAuthStatus,
  requireModerationAdmin,
} from './server/moderationAuth.ts';
import {
  getModerationSettings,
  resetModerationSettings,
  updateModerationSettings,
} from './server/moderationSettings.ts';
import {
  publishModerationEvent,
  subscribeModerationStream,
} from './server/moderationStream.ts';
import { privacyPageHandler, termsPageHandler } from './server/legalPages.ts';
import {
  corsAllowlistMiddleware,
  getAppUrl,
  getAuthStatusHandler,
  getAuthUrlHandler,
  getExpectedOrigin,
  loginRedirectHandler,
  logoutAuthHandler,
  oauthCallbackHandler,
  refreshAuthHandler,
} from './server/tiktokOAuth.ts';
import {
  clearRecordingNotifications,
  continueRecording,
  deleteRecording,
  ensureRecordingThumbnail,
  getRecorderHealthInfo,
  getRecordingById,
  getRecordingFilePath,
  initializeRecordingsEngine,
  isValidRecordingId,
  listFavoriteCreatorsWithStats,
  listRecordings,
  mergeRecordings,
  moveRecordingToTrash,
  pauseRecording,
  reconcileDiskNow,
  removeFavoriteCreatorFromDb,
  repairAndVerifyRecording,
  restoreRecordingFromTrash,
  resumeRecording,
  runAutoRecordTick,
  setAutoCreators,
  setCreatorAutoRecord,
  startRecording,
  stopRecording,
  syncFavoriteCreators,
  updateRecordingMeta,
  updateRecordingSettings,
} from './server/recordings.ts';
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
} from './server/tiktok.ts';
import {
  discoverLiveStreams,
  fetchTikTokLiveStatus,
  fetchTikTokUserProfile,
  fetchUserPublicVideos,
  getCachedLiveStream,
  isAllowedLiveStreamUrl,
  sanitizeHandle,
  searchTikTokUsers,
} from './server/users.ts';
import type { DownloadInfoResponse, FeedTab, TikTokVideoItem } from './src/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const app = express();
app.disable('x-powered-by');
// CRITICAL: Reverse proxies (Railway / AI Studio Nginx) terminate TLS and forward X-Forwarded-Proto: https
app.set('trust proxy', 1);

// Strict allowlist CORS middleware for split Vercel / AI Studio frontend <-> Render backend (never wildcard "*")
app.use(corsAllowlistMiddleware);

app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

// Health check
app.get('/api/health', (_req: Request, res: Response) => {
  const recorder = getRecorderHealthInfo();
  res.json({
    ok: true,
    runtime: 'node-express',
    hasGeminiKey: Boolean(process.env.GEMINI_API_KEY),
    hasTikTokOAuth: Boolean(process.env.TIKTOK_CLIENT_KEY && process.env.TIKTOK_CLIENT_SECRET),
    ffmpegAvailable: recorder.ffmpegAvailable,
    ffprobeAvailable: recorder.ffprobeAvailable,
    dataRootWritable: recorder.dataRootWritable,
    features: {
      oauth: Boolean(process.env.TIKTOK_CLIENT_KEY && process.env.TIKTOK_CLIENT_SECRET),
      search: true,
      liveProxy: true,
      liveChatSse: true,
      ffmpegRecording: recorder.ffmpegAvailable,
      autoScheduler: recorder.dataRootWritable,
      sqlite: recorder.dataRootWritable,
    },
  });
});

// Dynamic up-to-date project ZIP backup download (no user input, strictly excludes secrets & build/runtime artifacts)
let activeBackupPromise: Promise<ReturnType<typeof buildProjectBackupZip>> | null = null;
app.get('/api/backup/zip', async (_req: Request, res: Response) => {
  try {
    if (!activeBackupPromise) {
      activeBackupPromise = Promise.resolve().then(() => buildProjectBackupZip(process.cwd())).finally(() => {
        activeBackupPromise = null;
      });
    }
    const archive = await activeBackupPromise;
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${archive.fileName}"`);
    res.setHeader('Content-Length', String(archive.buffer.length));
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Backup-File-Count', String(archive.fileCount));
    res.end(archive.buffer);
  } catch (err) {
    console.error('Dynamic backup ZIP generation failed:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Güncel proje ZIP dosyası oluşturulamadı.' });
    }
  }
});

let activeBackupTxtPromise: Promise<ReturnType<typeof buildProjectBackupTxt>> | null = null;
app.get('/api/backup/txt', async (_req: Request, res: Response) => {
  try {
    if (!activeBackupTxtPromise) {
      activeBackupTxtPromise = Promise.resolve()
        .then(() => buildProjectBackupTxt(process.cwd()))
        .finally(() => {
          activeBackupTxtPromise = null;
        });
    }
    const archive = await activeBackupTxtPromise;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${archive.fileName}"`);
    res.setHeader('Content-Length', String(archive.buffer.length));
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Backup-File-Count', String(archive.fileCount));
    res.end(archive.buffer);
  } catch (err) {
    console.error('Dynamic backup TXT generation failed:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Güncel proje TXT dosyası oluşturulamadı.' });
    }
  }
});

// ==================== OFFICIAL TIKTOK OAUTH 2.0 (PKCE + STATE) ====================
app.get('/api/auth/url', getAuthUrlHandler);
app.get('/api/auth/login', loginRedirectHandler);
app.get('/auth/callback', oauthCallbackHandler);
app.get('/auth/callback/', oauthCallbackHandler);
app.get('/api/auth/status', getAuthStatusHandler);
app.post('/api/auth/refresh', refreshAuthHandler);
app.post('/api/auth/logout', logoutAuthHandler);

// ==================== LEGAL PAGES (TikTok Developer Portal URLs) ====================
app.get('/terms', termsPageHandler);
app.get('/terms/', termsPageHandler);
app.get('/privacy', privacyPageHandler);
app.get('/privacy/', privacyPageHandler);

// ==================== TIKTOK DEVELOPER SITE VERIFICATION TXT ====================
const TIKTOK_VERIFICATION_FILES = [
  'tiktokia4hGgE9Uq0TlGWdsr8R4mTZvF45WU4T.txt',
  'tiktokCmv2LSnGsavRw52H85kpX2LKcvyEE78V.txt',
] as const;

for (const filename of TIKTOK_VERIFICATION_FILES) {
  app.get(`/${filename}`, (_req: Request, res: Response) => {
    const candidates = [
      path.join(process.cwd(), 'public', filename),
      path.join(process.cwd(), 'dist', filename),
    ];
    const filePath = candidates.find((p) => fs.existsSync(p));
    if (!filePath) {
      res.status(404).type('text/plain; charset=utf-8').send('Verification file not found');
      return;
    }
    const content = fs.readFileSync(filePath);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).send(content);
  });
}

// Helper: ensure media session is cached or freshly fetched
async function ensureMediaSession(videoId: string, authorHandleHint?: string) {
  const cached = getMediaCache(videoId);
  if (cached) return cached;
  if (!/^\d{15,22}$/.test(videoId)) return null;

  const handle = (authorHandleHint || 'tiktok').replace(/[^A-Za-z0-9_.-]/g, '') || 'tiktok';
  const canonicalUrl = `https://www.tiktok.com/@${handle}/video/${videoId}`;
  await fetchTikTokVideoDetail(canonicalUrl, videoId, handle);
  return getMediaCache(videoId);
}

// Curated Feed endpoint: Keşfet / Sana Özel / Popüler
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

    const payload = await loadCuratedFeed({
      tab,
      page,
      language,
      excludeIds,
      interestHint,
    });
    res.json(payload);
  } catch (err) {
    console.error('Feed error:', err);
    res.status(500).json({ error: 'Video akışı yüklenirken bir hata oluştu. Lütfen tekrar deneyin.' });
  }
});

// Smart AI TikTok Search endpoint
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

    const payload = await runSmartDiscovery({
      query,
      language,
      page,
      excludeIds,
      strictRelevance,
    });

    res.json(payload);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('Smart discovery error:', message);
    res.status(500).json({
      error: 'Video keşfi sırasında beklenmeyen bir hata oluştu. Lütfen tekrar deneyin.',
    });
  }
});

// Direct TikTok URL inspection
app.post('/api/video/inspect', async (req: Request, res: Response) => {
  try {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!rawUrl) {
      res.status(400).json({ error: 'Lütfen geçerli bir TikTok video bağlantısı girin.' });
      return;
    }

    const parsed = parseTikTokVideoUrl(rawUrl) || (await resolveShortTikTokUrl(rawUrl));
    if (!parsed) {
      res.status(400).json({
        error: 'Geçerli bir TikTok video bağlantısı algılanamadı (örn: https://www.tiktok.com/@kullanici/video/...).',
      });
      return;
    }

    const [detail, oembed] = await Promise.all([
      fetchTikTokVideoDetail(parsed.canonicalUrl, parsed.videoId, parsed.authorHandle),
      fetchTikTokOEmbed(parsed.canonicalUrl, parsed.authorHandle),
    ]);

    if (!detail && !oembed) {
      res.status(404).json({
        error: 'Bu TikTok videosu doğrulanamadı. Gizli veya silinmiş olabilir.',
      });
      return;
    }

    const publishedAt = detail?.publishedAt || decodeTikTokTimestamp(parsed.videoId);
    const title =
      detail?.title || oembed?.title || `@${parsed.authorHandle} TikTok videosu`;
    const thumbnailUrl = detail?.thumbnailUrl || oembed?.thumbnailUrl || null;
    const authorAvatarUrl = detail?.authorAvatarUrl || null;

    const video: TikTokVideoItem = {
      id: parsed.videoId,
      url: parsed.canonicalUrl,
      embedUrl: buildTikTokEmbedUrl(parsed.videoId),
      streamUrl: detail?.hasDirectStream ? `/api/video/stream/${parsed.videoId}` : null,
      hasDirectStream: Boolean(detail?.hasDirectStream),
      title,
      hashtags: detail?.hashtags ?? extractHashtagsFromText(title),
      authorName: detail?.authorName || oembed?.authorName || parsed.authorHandle,
      authorHandle: detail?.authorHandle || oembed?.authorHandle || parsed.authorHandle,
      authorUrl: detail?.authorUrl || oembed?.authorUrl || `https://www.tiktok.com/@${parsed.authorHandle}`,
      authorAvatarUrl,
      authorAvatarProxyUrl: buildThumbnailProxyUrl(authorAvatarUrl),
      thumbnailUrl,
      thumbnailProxyUrl: buildThumbnailProxyUrl(thumbnailUrl),
      thumbnailWidth: detail?.thumbnailWidth ?? oembed?.thumbnailWidth ?? null,
      thumbnailHeight: detail?.thumbnailHeight ?? oembed?.thumbnailHeight ?? null,
      durationSec: detail?.durationSec ?? null,
      publishedAt,
      publishedSource: detail?.publishedAt ? 'tiktok_public' : publishedAt ? 'video_id' : 'unavailable',
      metrics: detail?.metrics ?? sanitizeMetrics(),
      downloadAllowed: Boolean(detail?.downloadAllowed),
      downloadStatusNote:
        detail?.downloadStatusNote || 'Bu bağlantı için doğrudan indirme verisi sağlanamadı.',
      qualities: detail?.qualities ?? [],
      verifiedByOembed: true,
      embedSupported: detail ? true : Boolean(oembed?.embedSupported),
      relevanceScore: 100,
      matchReason: 'Doğrudan girilen TikTok bağlantısı gerçek kaynaktan doğrulandı.',
      detectedLanguage: 'und',
      category: 'Doğrudan Bağlantı',
      sourceAngle: 'Doğrudan URL',
      matchedQuery: parsed.canonicalUrl,
    };

    res.json({ video });
  } catch (err) {
    console.error('Video inspect error:', err);
    res.status(500).json({ error: 'Video bağlantısı doğrulanırken bir hata oluştu.' });
  }
});

// Download info inspector (real qualities & creator permission check)
app.get('/api/video/download-info/:videoId', async (req: Request, res: Response) => {
  const videoId = String(req.params.videoId || '');
  const handle = typeof req.query.handle === 'string' ? req.query.handle : undefined;
  if (!/^\d{15,22}$/.test(videoId)) {
    res.status(400).json({ error: 'Geçersiz video kimliği.' });
    return;
  }

  try {
    const session = await ensureMediaSession(videoId, handle);
    if (!session) {
      res.status(404).json({
        error: 'Bu videonun indirme bilgileri şu anda alınamadı. TikTok üzerinden açabilirsiniz.',
      });
      return;
    }

    const payload: DownloadInfoResponse = {
      videoId: session.videoId,
      title: session.title,
      authorHandle: session.authorHandle,
      durationSec: session.durationSec,
      downloadAllowed: session.downloadAllowed,
      statusNote: session.downloadStatusNote,
      thumbnailProxyUrl: buildThumbnailProxyUrl(session.thumbnailUrl),
      qualities: session.qualities,
      tiktokUrl: session.canonicalUrl,
    };
    res.json(payload);
  } catch {
    res.status(500).json({ error: 'İndirme bilgileri kontrol edilirken hata oluştu.' });
  }
});

// Allowlisted HTTP 206 Range MP4 stream proxy for smooth native 9:16 playback
app.get('/api/video/stream/:videoId', async (req: Request, res: Response) => {
  const videoId = String(req.params.videoId || '');
  const handle = typeof req.query.handle === 'string' ? req.query.handle : undefined;
  if (!/^\d{15,22}$/.test(videoId)) {
    res.status(400).send('Invalid video ID');
    return;
  }

  try {
    const session = await ensureMediaSession(videoId, handle);
    const targetUrl = session?.playUrl || null;
    if (!session || !targetUrl || !isAllowedVideoStreamUrl(targetUrl)) {
      res.status(404).send('Stream unavailable');
      return;
    }

    const headers: Record<string, string> = {
      'User-Agent': BROWSER_UA,
      Referer: 'https://www.tiktok.com/',
    };
    if (session.cookieHeader) headers.Cookie = session.cookieHeader;
    if (req.headers.range) headers.Range = String(req.headers.range);

    const upstream = await fetch(targetUrl, {
      method: 'GET',
      redirect: 'manual',
      headers,
    });

    if (!upstream.ok && upstream.status !== 206) {
      res.status(upstream.status === 403 ? 403 : 502).send('Video stream blocked');
      return;
    }

    const contentType = upstream.headers.get('content-type') || 'video/mp4';
    res.status(upstream.status);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, max-age=300');

    const contentLength = upstream.headers.get('content-length');
    if (contentLength) res.setHeader('Content-Length', contentLength);
    const contentRange = upstream.headers.get('content-range');
    if (contentRange) res.setHeader('Content-Range', contentRange);

    if (!upstream.body) {
      res.end();
      return;
    }

    const nodeStream = Readable.fromWeb(upstream.body as unknown as import('stream/web').ReadableStream);
    req.on('close', () => {
      nodeStream.destroy();
    });
    nodeStream.pipe(res);
  } catch {
    if (!res.headersSent) {
      res.status(502).send('Stream error');
    }
  }
});

// Allowlisted HTTP 206 Range MP4 download proxy (respects creator downloadSetting strictly!)
app.get('/api/video/download/:videoId', async (req: Request, res: Response) => {
  const videoId = String(req.params.videoId || '');
  const qualityId = typeof req.query.quality === 'string' ? req.query.quality : '';
  const handle = typeof req.query.handle === 'string' ? req.query.handle : undefined;
  if (!/^\d{15,22}$/.test(videoId)) {
    res.status(400).json({ error: 'Geçersiz video kimliği.' });
    return;
  }

  try {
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

    const headers: Record<string, string> = {
      'User-Agent': BROWSER_UA,
      Referer: 'https://www.tiktok.com/',
    };
    if (session.cookieHeader) headers.Cookie = session.cookieHeader;
    if (req.headers.range) headers.Range = String(req.headers.range);

    const upstream = await fetch(targetUrl, {
      method: 'GET',
      redirect: 'manual',
      headers,
    });

    if (!upstream.ok && upstream.status !== 206) {
      res.status(502).json({
        error: 'Kaynak sunucu MP4 aktarımını reddetti. Lütfen TikTok üzerinden indirin.',
      });
      return;
    }

    const safeHandle = session.authorHandle.replace(/[^A-Za-z0-9_.-]/g, '') || 'tiktok';
    const safeQuality = (qualityId || 'hd').replace(/[^A-Za-z0-9_-]/g, '');
    const filename = `tiktok-${safeHandle}-${videoId}-${safeQuality}.mp4`;

    res.status(upstream.status);
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

    const contentLength = upstream.headers.get('content-length');
    if (contentLength) res.setHeader('Content-Length', contentLength);
    const contentRange = upstream.headers.get('content-range');
    if (contentRange) res.setHeader('Content-Range', contentRange);

    if (!upstream.body) {
      res.end();
      return;
    }

    const nodeStream = Readable.fromWeb(upstream.body as unknown as import('stream/web').ReadableStream);
    req.on('close', () => {
      nodeStream.destroy();
    });
    nodeStream.pipe(res);
  } catch {
    if (!res.headersSent) {
      res.status(502).json({ error: 'İndirme sırasında bağlantı kesildi.' });
    }
  }
});

// Safe allowlisted thumbnail / avatar proxy
app.get('/api/tiktok/thumb', async (req: Request, res: Response) => {
  const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
  const asDownload = req.query.download === '1';
  if (!rawUrl || !isAllowedThumbnailUrl(rawUrl)) {
    res.status(400).send('Invalid thumbnail URL');
    return;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const upstream = await fetch(rawUrl, {
      method: 'GET',
      redirect: 'error',
      signal: controller.signal,
      headers: {
        'User-Agent': BROWSER_UA,
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      },
    });

    if (!upstream.ok) {
      res.status(404).send('Thumbnail unavailable');
      return;
    }

    const contentType = upstream.headers.get('content-type') || '';
    if (!contentType.startsWith('image/')) {
      res.status(415).send('Unsupported content type');
      return;
    }

    const buffer = Buffer.from(await upstream.arrayBuffer());
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=1800');
    if (asDownload) {
      res.setHeader('Content-Disposition', 'attachment; filename="tiktok-kapak-hd.jpg"');
    }
    res.send(buffer);
  } catch {
    res.status(502).send('Thumbnail fetch failed');
  } finally {
    clearTimeout(timer);
  }
});

// ==================== USER SEARCH & CREATOR PROFILE ====================

app.post('/api/users/search', async (req: Request, res: Response) => {
  try {
    const query = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
    if (!query || query.length < 2) {
      res.status(400).json({ error: 'Lütfen kullanıcı adı veya anahtar kelime için en az 2 karakter girin.' });
      return;
    }
    if (query.length > 100) {
      res.status(400).json({ error: 'Arama sorgusu çok uzun.' });
      return;
    }

    const users = await searchTikTokUsers(query);
    res.json({ users });
  } catch (err) {
    console.error('User search error:', err);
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
  } catch (err) {
    console.error('User profile error:', err);
    res.status(500).json({ error: 'Profil bilgileri alınırken bir hata oluştu.' });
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
  } catch (err) {
    console.error('User videos error:', err);
    res.status(500).json({ error: 'Kullanıcı videoları yüklenirken bir hata oluştu.' });
  }
});

// ==================== REAL-TIME TIKTOK LIVE ====================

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
  } catch (err) {
    console.error('Live status error:', err);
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
  } catch (err) {
    console.error('Live stream-info error:', err);
    res.status(500).json({ error: 'Canlı yayın video akışı doğrulanamadı.' });
  }
});

// Independent real-time SSE live chat endpoint (never coupled to video playback)
app.get('/api/live/chat/status/:handle', (req: Request, res: Response) => {
  const handle = sanitizeHandle(String(req.params.handle || ''));
  if (!handle) {
    res.status(400).json({ error: 'Geçersiz TikTok kullanıcı adı.' });
    return;
  }
  res.json(getLiveChatConnectorStatus(handle));
});

app.post('/api/live/chat/:handle/send', handleLiveChatSend);

app.get('/api/live/spam-events', (req: Request, res: Response) => {
  const rawHandle = typeof req.query.handle === 'string' ? req.query.handle : undefined;
  const cleanHandle = rawHandle ? sanitizeHandle(rawHandle) : undefined;
  const limitNum = typeof req.query.limit === 'string' ? Number(req.query.limit) : 50;
  const violations = listSpamViolations(
    cleanHandle || undefined,
    Number.isFinite(limitNum) ? limitNum : 50
  );
  res.json({ violations });
});

// ==================== LODER AI MODERATOR API ====================

app.get('/api/moderation/capabilities', (_req: Request, res: Response) => {
  res.json({ capabilities: sharedModerationEngine.getCapabilities() });
});

app.get('/api/moderation/auth-status', (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ adminAuth: getModerationAdminAuthStatus(req) });
});

app.post('/api/moderation/auth/login', adminTokenLoginHandler);
app.post('/api/moderation/auth/logout', adminTokenLogoutHandler);

app.get('/api/moderation/settings', (req: Request, res: Response) => {
  res.json({
    settings: getModerationSettings(),
    capabilities: sharedModerationEngine.getCapabilities(),
    adminAuth: getModerationAdminAuthStatus(req),
  });
});

app.get('/api/moderation/stream', (req: Request, res: Response) => {
  const rawHandle = typeof req.query.handle === 'string' ? req.query.handle : '';
  const cleanHandle = rawHandle ? sanitizeHandle(rawHandle) : '';
  const roomId = typeof req.query.roomId === 'string' ? req.query.roomId.trim() : undefined;

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const initPayload = {
    settings: getModerationSettings(),
    capabilities: sharedModerationEngine.getCapabilities(),
    adminAuth: getModerationAdminAuthStatus(req),
    stats: sharedModerationEngine.getStats(cleanHandle || undefined, roomId || undefined),
    logs: listModerationLogs({
      handle: cleanHandle || undefined,
      roomId: roomId || undefined,
      limit: 80,
    }),
    history: sharedModerationEngine.getUserHistory(
      cleanHandle || undefined,
      60,
      roomId || undefined
    ),
    notes: listUserModerationNotes({
      handle: cleanHandle || undefined,
      limit: 120,
    }),
    aiStats: sharedModerationEngine.getAiStats(),
    connectedAt: new Date().toISOString(),
  };

  const unsubscribe = subscribeModerationStream(res, cleanHandle, initPayload);
  req.on('close', () => {
    unsubscribe();
    if (!res.writableEnded) res.end();
  });
});

app.get('/api/moderation/ai-status', (_req: Request, res: Response) => {
  res.json({ aiStats: sharedModerationEngine.getAiStats() });
});

app.get('/api/moderation/notes', (req: Request, res: Response) => {
  const rawHandle = typeof req.query.handle === 'string' ? req.query.handle : undefined;
  const cleanHandle = rawHandle ? sanitizeHandle(rawHandle) : undefined;
  const uniqueId = typeof req.query.uniqueId === 'string' ? req.query.uniqueId : undefined;
  const limitNum = typeof req.query.limit === 'string' ? Number(req.query.limit) : 80;
  res.json({
    notes: listUserModerationNotes({
      handle: cleanHandle || undefined,
      uniqueId: uniqueId || undefined,
      limit: Number.isFinite(limitNum) ? limitNum : 80,
    }),
  });
});

app.post('/api/moderation/notes', requireModerationAdmin, (req: Request, res: Response) => {
  const rawHandle = typeof req.body?.handle === 'string' ? req.body.handle : '';
  const cleanHandle = sanitizeHandle(rawHandle);
  const uniqueId = typeof req.body?.uniqueId === 'string' ? req.body.uniqueId : '';
  const noteText = typeof req.body?.note === 'string' ? req.body.note : '';
  const author = typeof req.body?.author === 'string' ? req.body.author : 'Moderatör';

  if (!cleanHandle || !uniqueId.trim() || !noteText.trim()) {
    res.status(400).json({ error: 'Oda, kullanıcı adı ve not metni gereklidir.' });
    return;
  }

  const created = addUserModerationNote({
    handle: cleanHandle,
    uniqueId,
    note: noteText,
    author,
  });
  if (!created) {
    res.status(400).json({ error: 'Not kaydedilemedi.' });
    return;
  }

  publishModerationEvent('note_added', created, created.handle);
  res.status(201).json({ note: created });
});

app.delete('/api/moderation/notes/:id', requireModerationAdmin, (req: Request, res: Response) => {
  const id = String(req.params.id || '').trim();
  const handle = typeof req.query.handle === 'string' ? sanitizeHandle(req.query.handle) : '';
  const uniqueId = typeof req.query.uniqueId === 'string' ? req.query.uniqueId.trim() : '';
  const ok = deleteUserModerationNote(id);
  if (!ok) {
    res.status(404).json({ error: 'Silinecek not bulunamadı.' });
    return;
  }
  publishModerationEvent('note_deleted', { id, handle, uniqueId }, handle || undefined);
  res.json({ ok: true });
});

app.put('/api/moderation/settings', requireModerationAdmin, (req: Request, res: Response) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const next = updateModerationSettings(body);
  sharedModerationEngine.syncSpamDetectorOptions();
  publishModerationEvent('settings_updated', next);
  publishModerationEvent('ai_status', sharedModerationEngine.getAiStats());
  res.json({
    settings: next,
    capabilities: sharedModerationEngine.getCapabilities(),
    adminAuth: getModerationAdminAuthStatus(req),
  });
});

app.post('/api/moderation/settings/reset', requireModerationAdmin, (req: Request, res: Response) => {
  const next = resetModerationSettings();
  sharedModerationEngine.syncSpamDetectorOptions();
  publishModerationEvent('settings_updated', next);
  publishModerationEvent('ai_status', sharedModerationEngine.getAiStats());
  res.json({
    settings: next,
    capabilities: sharedModerationEngine.getCapabilities(),
    adminAuth: getModerationAdminAuthStatus(req),
  });
});

app.get('/api/moderation/logs', (req: Request, res: Response) => {
  const rawHandle = typeof req.query.handle === 'string' ? req.query.handle : undefined;
  const cleanHandle = rawHandle ? sanitizeHandle(rawHandle) : undefined;
  const roomId = typeof req.query.roomId === 'string' ? req.query.roomId.trim() : undefined;
  const category = typeof req.query.category === 'string' ? req.query.category : undefined;
  const uniqueId = typeof req.query.uniqueId === 'string' ? req.query.uniqueId : undefined;
  const limitNum = typeof req.query.limit === 'string' ? Number(req.query.limit) : 80;
  const logs = listModerationLogs({
    handle: cleanHandle || undefined,
    roomId: roomId || undefined,
    category: category || undefined,
    uniqueId: uniqueId || undefined,
    limit: Number.isFinite(limitNum) ? limitNum : 80,
  });
  res.json({ logs });
});

app.delete('/api/moderation/logs', requireModerationAdmin, (req: Request, res: Response) => {
  const rawHandle = typeof req.query.handle === 'string' ? req.query.handle : undefined;
  const cleanHandle = rawHandle ? sanitizeHandle(rawHandle) : undefined;
  clearModerationLogs(cleanHandle || undefined);
  publishModerationEvent('logs_cleared', { handle: cleanHandle || undefined }, cleanHandle || undefined);
  publishModerationEvent('stats_updated', sharedModerationEngine.getStats(cleanHandle || undefined), cleanHandle || undefined);
  res.json({ ok: true });
});

app.get('/api/moderation/history', (req: Request, res: Response) => {
  const rawHandle = typeof req.query.handle === 'string' ? req.query.handle : undefined;
  const cleanHandle = rawHandle ? sanitizeHandle(rawHandle) : undefined;
  const roomId = typeof req.query.roomId === 'string' ? req.query.roomId.trim() : undefined;
  const limitNum = typeof req.query.limit === 'string' ? Number(req.query.limit) : 60;
  const history = sharedModerationEngine.getUserHistory(
    cleanHandle || undefined,
    Number.isFinite(limitNum) ? limitNum : 60,
    roomId || undefined
  );
  res.json({ history });
});

app.get('/api/moderation/stats', (req: Request, res: Response) => {
  const rawHandle = typeof req.query.handle === 'string' ? req.query.handle : undefined;
  const cleanHandle = rawHandle ? sanitizeHandle(rawHandle) : undefined;
  const roomId = typeof req.query.roomId === 'string' ? req.query.roomId.trim() : undefined;
  res.json({
    stats: sharedModerationEngine.getStats(cleanHandle || undefined, roomId || undefined),
    capabilities: sharedModerationEngine.getCapabilities(),
  });
});

app.get('/api/live/chat/:handle', (req: Request, res: Response) => {
  void handleLiveChatSse(req, res);
});

function getPublicProxyBase(req: Request): string {
  const origin = req.headers.origin;
  const hasFrontendOverride = Boolean((process.env.FRONTEND_URL || '').trim());
  const isCrossOrigin =
    Boolean(origin && origin !== getExpectedOrigin()) || hasFrontendOverride;
  return isCrossOrigin ? getAppUrl() : '';
}

async function fetchAllowedLiveUpstream(
  initialUrl: string,
  headers: Record<string, string>,
  signal?: AbortSignal
): Promise<{ response: globalThis.Response; finalUrl: string } | { errorStatus: number; errorMessage: string }> {
  let currentUrl = initialUrl;
  const maxRedirects = 3;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (!isAllowedLiveStreamUrl(currentUrl)) {
      return { errorStatus: 400, errorMessage: 'Geçersiz veya izin verilmeyen yayın akış adresi.' };
    }

    const resp = await fetch(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      headers,
      ...(signal ? { signal } : {}),
    });

    if (resp.status >= 300 && resp.status < 400) {
      const location = resp.headers.get('location');
      if (!location || hop === maxRedirects) {
        return { errorStatus: 502, errorMessage: 'Yayın akış yönlendirmesi tamamlanamadı.' };
      }
      try {
        currentUrl = new URL(location, currentUrl).toString();
      } catch {
        return { errorStatus: 400, errorMessage: 'Geçersiz yönlendirme adresi.' };
      }
      continue;
    }

    return { response: resp, finalUrl: currentUrl };
  }

  return { errorStatus: 502, errorMessage: 'Yayın akış yönlendirmesi sınırı aşıldı.' };
}

// Helper: rewrite HLS playlist URIs through our strictly allowlisted segment proxy
function rewriteHlsPlaylist(
  playlist: string,
  basePlaylistUrl: string,
  proxyBase = ''
): string {
  const rewriteUri = (raw: string): string => {
    const trimmed = raw.trim();
    if (!trimmed) return raw;
    try {
      const abs = new URL(trimmed, basePlaylistUrl).toString();
      if (!isAllowedLiveStreamUrl(abs)) return '';
      if (/\.m3u8(\?|$)/i.test(abs)) {
        return `${proxyBase}/api/live/segment?u=${encodeURIComponent(abs)}&playlist=1`;
      }
      return `${proxyBase}/api/live/segment?u=${encodeURIComponent(abs)}`;
    } catch {
      return '';
    }
  };

  return playlist
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        // Rewrite embedded URI="..." tags safely (e.g. #EXT-X-MAP, #EXT-X-MEDIA)
        return line.replace(/URI="([^"]+)"/g, (_m, uri: string) => {
          const proxied = rewriteUri(uri);
          return proxied ? `URI="${proxied}"` : 'URI=""';
        });
      }
      return rewriteUri(trimmed) || '';
    })
    .filter((line) => line !== '')
    .join('\n');
}

// Allowlisted HLS (.m3u8) live proxy
app.get('/api/live/hls/:handle', async (req: Request, res: Response) => {
  const handle = sanitizeHandle(String(req.params.handle || ''));
  const quality = typeof req.query.q === 'string' ? req.query.q : undefined;
  if (!handle) {
    res.status(400).send('Invalid handle');
    return;
  }

  try {
    let stream = getCachedLiveStream(handle, 'hls', quality);
    if (!stream) {
      await fetchTikTokLiveStatus(handle, { verifyStream: false });
      stream = getCachedLiveStream(handle, 'hls', quality);
    }

    if (!stream || !isAllowedLiveStreamUrl(stream.upstreamUrl)) {
      res.status(404).json({ error: 'Bu yayıncı için aktif HLS canlı akışı bulunamadı.' });
      return;
    }

    const fetched = await fetchAllowedLiveUpstream(stream.upstreamUrl, {
      'User-Agent': BROWSER_UA,
      Referer: 'https://www.tiktok.com/',
      ...(stream.cookieHeader ? { Cookie: stream.cookieHeader } : {}),
    });

    if ('errorStatus' in fetched) {
      res.status(fetched.errorStatus).json({ error: fetched.errorMessage });
      return;
    }

    const { response: upstream, finalUrl } = fetched;
    if (!upstream.ok) {
      res.status(upstream.status === 403 ? 403 : 502).json({
        error: upstream.status === 403 ? 'Yayın akışı erişime kapalı.' : 'HLS akış sunucusuna erişilemedi.',
      });
      return;
    }

    const text = await upstream.text();
    if (!text.trimStart().startsWith('#EXTM3U')) {
      res.status(415).json({ error: 'Geçersiz HLS oynatma listesi.' });
      return;
    }

    const rewritten = rewriteHlsPlaylist(text, finalUrl, getPublicProxyBase(req));
    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.send(rewritten);
  } catch {
    if (!res.headersSent) res.status(502).json({ error: 'HLS akış bağlantısı kesildi.' });
  }
});

// Strictly allowlisted HLS segment / sub-playlist proxy
app.get('/api/live/segment', async (req: Request, res: Response) => {
  const rawUrl = typeof req.query.u === 'string' ? req.query.u : '';
  const isPlaylist = req.query.playlist === '1';
  if (!rawUrl || !isAllowedLiveStreamUrl(rawUrl)) {
    res.status(400).send('Invalid live segment URL');
    return;
  }

  try {
    const reqHeaders: Record<string, string> = {
      'User-Agent': BROWSER_UA,
      Referer: 'https://www.tiktok.com/',
    };
    if (typeof req.headers.range === 'string') {
      reqHeaders.Range = req.headers.range;
    }

    const fetched = await fetchAllowedLiveUpstream(rawUrl, reqHeaders);
    if ('errorStatus' in fetched) {
      res.status(fetched.errorStatus).send(fetched.errorMessage);
      return;
    }

    const { response: upstream, finalUrl } = fetched;
    if (!upstream.ok && upstream.status !== 206) {
      res.status(upstream.status === 403 ? 403 : 502).send('Segment unavailable');
      return;
    }

    if (isPlaylist) {
      const text = await upstream.text();
      if (!text.trimStart().startsWith('#EXTM3U')) {
        res.status(415).send('Invalid playlist');
        return;
      }
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(rewriteHlsPlaylist(text, finalUrl, getPublicProxyBase(req)));
      return;
    }

    res.status(upstream.status === 206 ? 206 : 200);
    const contentType = upstream.headers.get('content-type') || 'video/MP2T';
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'private, max-age=10');
    const contentLength = upstream.headers.get('content-length');
    if (contentLength) res.setHeader('Content-Length', contentLength);
    const contentRange = upstream.headers.get('content-range');
    if (contentRange) res.setHeader('Content-Range', contentRange);

    if (!upstream.body) {
      res.end();
      return;
    }

    const nodeStream = Readable.fromWeb(upstream.body as unknown as import('stream/web').ReadableStream);
    req.on('close', () => {
      nodeStream.destroy();
    });
    nodeStream.pipe(res);
  } catch {
    if (!res.headersSent) res.status(502).send('Segment proxy error');
  }
});

// Allowlisted HTTP-FLV live video proxy (consumed by mpegts.js)
app.get('/api/live/flv/:handle', async (req: Request, res: Response) => {
  const handle = sanitizeHandle(String(req.params.handle || ''));
  const quality = typeof req.query.q === 'string' ? req.query.q : undefined;
  if (!handle) {
    res.status(400).send('Invalid handle');
    return;
  }

  try {
    let stream = getCachedLiveStream(handle, 'flv', quality);
    if (!stream) {
      await fetchTikTokLiveStatus(handle, { verifyStream: false });
      stream = getCachedLiveStream(handle, 'flv', quality);
    }

    if (!stream || !isAllowedLiveStreamUrl(stream.upstreamUrl)) {
      res.status(404).json({ error: 'Bu yayıncı için aktif FLV canlı akışı bulunamadı.' });
      return;
    }

    const controller = new AbortController();
    req.on('close', () => {
      controller.abort();
    });

    const fetched = await fetchAllowedLiveUpstream(
      stream.upstreamUrl,
      {
        'User-Agent': BROWSER_UA,
        Referer: 'https://www.tiktok.com/',
        ...(stream.cookieHeader ? { Cookie: stream.cookieHeader } : {}),
      },
      controller.signal
    );

    if ('errorStatus' in fetched) {
      res.status(fetched.errorStatus).json({ error: fetched.errorMessage });
      return;
    }

    const { response: upstream } = fetched;
    if (!upstream.ok) {
      res.status(upstream.status === 403 ? 403 : 502).json({
        error: upstream.status === 403 ? 'Yayın akışı erişime kapalı.' : 'FLV akış sunucusuna erişilemedi.',
      });
      return;
    }

    const contentType = upstream.headers.get('content-type') || 'video/x-flv';
    res.status(200);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (!upstream.body) {
      res.end();
      return;
    }

    const nodeStream = Readable.fromWeb(upstream.body as unknown as import('stream/web').ReadableStream);
    req.on('close', () => {
      nodeStream.destroy();
    });
    nodeStream.on('error', () => {
      if (!res.headersSent) res.end();
    });
    nodeStream.pipe(res);
  } catch {
    if (!res.headersSent) {
      res.status(502).json({ error: 'FLV canlı akış bağlantısı kesildi.' });
    }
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

    const statuses = await Promise.all(handles.map((h: string) => fetchTikTokLiveStatus(h)));
    res.json({ statuses });
  } catch (err) {
    console.error('Live batch check error:', err);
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

    const force = Boolean(req.body?.force);
    const payload = await discoverLiveStreams(language, favoriteHandles, force);
    res.json(payload);
  } catch (err) {
    console.error('Live discover error:', err);
    res.status(500).json({ error: 'Canlı yayınlar taranırken bir hata oluştu.' });
  }
});

// ==================== FAVORITE CREATORS (SQLITE INDEPENDENT AUTO-RECORD) ====================

app.get('/api/favorites/creators', (_req: Request, res: Response) => {
  res.json({ creators: listFavoriteCreatorsWithStats() });
});

app.put('/api/favorites/creators', (req: Request, res: Response) => {
  const raw: unknown[] = Array.isArray(req.body?.creators) ? req.body.creators : [];
  const valid = raw
    .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object' && typeof (x as Record<string, unknown>).handle === 'string'))
    .map((x) => ({
      handle: String(x.handle),
      nickname: typeof x.nickname === 'string' ? x.nickname : String(x.handle),
      avatarProxyUrl: typeof x.avatarProxyUrl === 'string' ? x.avatarProxyUrl : null,
      profileUrl: typeof x.profileUrl === 'string' ? x.profileUrl : undefined,
      verified: Boolean(x.verified),
      followerCount: typeof x.followerCount === 'number' ? x.followerCount : null,
      addedAt: typeof x.addedAt === 'string' ? x.addedAt : undefined,
      isLive: Boolean(x.isLive),
      autoRecord: typeof x.autoRecord === 'boolean' ? x.autoRecord : undefined,
    }));
  const creators = syncFavoriteCreators(valid);
  res.json({ creators });
});

app.post('/api/favorites/creators/:handle/auto-record', (req: Request, res: Response) => {
  const handle = sanitizeHandle(String(req.params.handle || ''));
  if (!handle) {
    res.status(400).json({ error: 'Geçersiz TikTok kullanıcı adı.' });
    return;
  }
  const enabled = Boolean(req.body?.enabled);
  const ok = setCreatorAutoRecord(handle, enabled);
  if (!ok) {
    res.status(400).json({ error: 'Otomatik kayıt ayarı güncellenemedi.' });
    return;
  }
  res.json({ handle: handle.toLowerCase(), autoRecord: enabled, creators: listFavoriteCreatorsWithStats() });
});

app.delete('/api/favorites/creators/:handle', (req: Request, res: Response) => {
  const handle = sanitizeHandle(String(req.params.handle || ''));
  if (!handle) {
    res.status(400).json({ error: 'Geçersiz TikTok kullanıcı adı.' });
    return;
  }
  removeFavoriteCreatorFromDb(handle);
  res.json({ ok: true });
});

// ==================== LIVE RECORDING, ARCHIVE, TRASH & AUTO-RECORD ====================

app.get('/api/recordings', (_req: Request, res: Response) => {
  res.json(listRecordings());
});

app.post('/api/recordings/check-now', async (_req: Request, res: Response) => {
  try {
    const result = await runAutoRecordTick();
    res.json({ ...result, state: listRecordings() });
  } catch (err) {
    console.error('Manual auto-check error:', err);
    res.status(500).json({ error: 'Otomatik yayın kontrolü sırasında hata oluştu.' });
  }
});

app.post('/api/recordings/sync', async (_req: Request, res: Response) => {
  try {
    const sync = await reconcileDiskNow();
    res.json({ sync, state: listRecordings() });
  } catch (err) {
    console.error('Disk sync error:', err);
    res.status(500).json({ error: 'Disk-veritabanı senkronizasyonu sırasında hata oluştu.' });
  }
});

app.post('/api/recordings/:id/repair', async (req: Request, res: Response) => {
  const id = String(req.params.id || '');
  if (!isValidRecordingId(id)) {
    res.status(400).json({ error: 'Geçersiz kayıt kimliği.' });
    return;
  }
  try {
    const result = await repairAndVerifyRecording(id, {
      forceAudioCompat: Boolean(req.body?.forceAudioCompat),
      forceVideoReencode: Boolean(req.body?.forceVideoReencode),
    });
    if (!result.ok) {
      res.status(result.code).json({ error: result.error });
      return;
    }
    res.json(result);
  } catch (err) {
    console.error('Recording repair error:', err);
    res.status(500).json({ error: 'MP4 onarımı sırasında beklenmeyen bir hata oluştu.' });
  }
});

app.delete('/api/recordings/notifications', (_req: Request, res: Response) => {
  clearRecordingNotifications();
  res.json({ ok: true });
});

app.post('/api/recordings/start', async (req: Request, res: Response) => {
  try {
    const handle = typeof req.body?.handle === 'string' ? req.body.handle : '';
    const quality = typeof req.body?.quality === 'string' ? req.body.quality : undefined;
    const mode = req.body?.mode === 'auto' ? 'auto' : 'manual';
    const recordChat = typeof req.body?.recordChat === 'boolean' ? req.body.recordChat : undefined;
    const exemptFromAutoDelete =
      typeof req.body?.exemptFromAutoDelete === 'boolean'
        ? req.body.exemptFromAutoDelete
        : undefined;

    const result = await startRecording({
      handle,
      quality: quality as import('./src/types.ts').RecordingQualityPref | undefined,
      mode,
      recordChat,
      exemptFromAutoDelete,
    });
    if (!result.ok) {
      res.status(result.code).json({ error: result.error });
      return;
    }
    res.json({ recording: result.recording });
  } catch (err) {
    console.error('Start recording error:', err);
    res.status(500).json({ error: 'Kayıt başlatılırken beklenmeyen bir hata oluştu.' });
  }
});

app.post('/api/recordings/:id/pause', async (req: Request, res: Response) => {
  const id = String(req.params.id || '');
  if (!isValidRecordingId(id)) {
    res.status(400).json({ error: 'Geçersiz kayıt kimliği.' });
    return;
  }
  const rec = await pauseRecording(id);
  if (!rec) {
    res.status(404).json({ error: 'Aktif kayıt bulunamadı.' });
    return;
  }
  res.json({ recording: rec });
});

app.post('/api/recordings/:id/resume', async (req: Request, res: Response) => {
  const id = String(req.params.id || '');
  if (!isValidRecordingId(id)) {
    res.status(400).json({ error: 'Geçersiz kayıt kimliği.' });
    return;
  }
  const result = await resumeRecording(id);
  if (!result.ok) {
    res.status(409).json({ error: result.error });
    return;
  }
  res.json({ recording: result.recording });
});

app.post('/api/recordings/:id/stop', async (req: Request, res: Response) => {
  const id = String(req.params.id || '');
  if (!isValidRecordingId(id)) {
    res.status(400).json({ error: 'Geçersiz kayıt kimliği.' });
    return;
  }
  const rec = await stopRecording(id);
  if (!rec) {
    res.status(404).json({ error: 'Kayıt bulunamadı.' });
    return;
  }
  res.json({ recording: rec });
});

app.post('/api/recordings/:id/continue', async (req: Request, res: Response) => {
  const id = String(req.params.id || '');
  if (!isValidRecordingId(id)) {
    res.status(400).json({ error: 'Geçersiz kayıt kimliği.' });
    return;
  }
  try {
    const quality = typeof req.body?.quality === 'string' ? req.body.quality : undefined;
    const recordChat = typeof req.body?.recordChat === 'boolean' ? req.body.recordChat : undefined;
    const exemptFromAutoDelete =
      typeof req.body?.exemptFromAutoDelete === 'boolean'
        ? req.body.exemptFromAutoDelete
        : undefined;
    const result = await continueRecording(id, {
      quality: quality as import('./src/types.ts').RecordingQualityPref | undefined,
      recordChat,
      exemptFromAutoDelete,
    });
    if (!result.ok) {
      res.status(result.code).json({ error: result.error });
      return;
    }
    res.json({ recording: result.recording });
  } catch (err) {
    console.error('Continue recording error:', err);
    res.status(500).json({ error: 'Yeni kayıt parçası başlatılırken hata oluştu.' });
  }
});

app.post('/api/recordings/merge', async (req: Request, res: Response) => {
  try {
    const groupId = typeof req.body?.groupId === 'string' ? req.body.groupId : undefined;
    const recordingIds = Array.isArray(req.body?.recordingIds)
      ? req.body.recordingIds.filter((x: unknown): x is string => typeof x === 'string')
      : undefined;
    const customTitle =
      typeof req.body?.customTitle === 'string' ? req.body.customTitle : undefined;
    const deleteSources = Boolean(req.body?.deleteSources);

    const result = await mergeRecordings({
      groupId,
      recordingIds,
      customTitle,
      deleteSources,
    });
    if (!result.ok) {
      res.status(result.code).json({ error: result.error });
      return;
    }
    res.json({ recording: result.recording, method: result.method });
  } catch (err) {
    console.error('Merge recordings error:', err);
    res.status(500).json({ error: 'Kayıt parçaları birleştirilirken hata oluştu.' });
  }
});

app.post('/api/recordings/:id/trash', (req: Request, res: Response) => {
  const id = String(req.params.id || '');
  if (!isValidRecordingId(id)) {
    res.status(400).json({ error: 'Geçersiz kayıt kimliği.' });
    return;
  }
  const updated = moveRecordingToTrash(id);
  if (!updated) {
    res.status(409).json({ error: 'Kayıt Çöp Kutusu’na taşınamadı (aktif kaydı önce durdurun).' });
    return;
  }
  res.json({ recording: updated });
});

app.post('/api/recordings/:id/restore', async (req: Request, res: Response) => {
  const id = String(req.params.id || '');
  if (!isValidRecordingId(id)) {
    res.status(400).json({ error: 'Geçersiz kayıt kimliği.' });
    return;
  }
  const result = await restoreRecordingFromTrash(id);
  if (!result.ok) {
    res.status(404).json({ error: result.error });
    return;
  }
  res.json({ recording: result.recording });
});

app.patch('/api/recordings/:id', (req: Request, res: Response) => {
  const id = String(req.params.id || '');
  if (!isValidRecordingId(id)) {
    res.status(400).json({ error: 'Geçersiz kayıt kimliği.' });
    return;
  }
  const patch: { customTitle?: string; exemptFromAutoDelete?: boolean } = {};
  if (typeof req.body?.customTitle === 'string') patch.customTitle = req.body.customTitle;
  if (typeof req.body?.exemptFromAutoDelete === 'boolean') {
    patch.exemptFromAutoDelete = req.body.exemptFromAutoDelete;
  }
  const updated = updateRecordingMeta(id, patch);
  if (!updated) {
    res.status(404).json({ error: 'Kayıt bulunamadı.' });
    return;
  }
  res.json({ recording: updated });
});

app.delete('/api/recordings/:id', (req: Request, res: Response) => {
  const id = String(req.params.id || '');
  if (!isValidRecordingId(id)) {
    res.status(400).json({ error: 'Geçersiz kayıt kimliği.' });
    return;
  }
  const ok = deleteRecording(id);
  if (!ok) {
    res.status(409).json({ error: 'Kayıt silinemedi (devam eden kaydı önce durdurun).' });
    return;
  }
  res.json({ ok: true });
});

app.put('/api/recordings/settings', (req: Request, res: Response) => {
  const next = updateRecordingSettings(req.body || {});
  res.json({ settings: next });
});

app.put('/api/recordings/auto-creators', (req: Request, res: Response) => {
  const rawHandles: unknown[] = Array.isArray(req.body?.handles) ? req.body.handles : [];
  const handles = rawHandles.filter((h): h is string => typeof h === 'string');
  res.json({ autoCreators: setAutoCreators(handles) });
});

// Helper: serve recorded MP4 with real HTTP 206 Range + HEAD support + integrity headers
function serveRecordedMp4(req: Request, res: Response, asDownload: boolean) {
  const id = String(req.params.id || '');
  if (!isValidRecordingId(id)) {
    res.status(400).send('Invalid recording ID');
    return;
  }
  const filePath = getRecordingFilePath(id, 'video');
  if (!filePath) {
    res.status(404).send('Recording file not found');
    return;
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    res.status(404).send('Recording file unavailable');
    return;
  }
  const totalSize = stat.size;
  if (totalSize < 4096) {
    res.status(422).send('Recording file incomplete or corrupt');
    return;
  }

  const rec = getRecordingById(id);
  const safeHandle = (rec?.handle || 'tiktok').replace(/[^A-Za-z0-9_.-]/g, '') || 'tiktok';
  const safeName = `tiktok-live-${safeHandle}-${id}.mp4`;

  res.setHeader('Content-Type', 'video/mp4');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('X-Recording-State', rec?.recordingState || 'unknown');
  res.setHeader('X-MP4-FastStart', rec?.moovFastStart ? '1' : '0');
  if (rec?.sha256) {
    res.setHeader('X-File-SHA256', rec.sha256);
  }
  if (asDownload) {
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
  }

  const sendStream = (opts?: { start: number; end: number }) => {
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = fs.createReadStream(filePath, opts);
    stream.on('error', () => {
      if (!res.headersSent) res.status(500).end();
      else res.end();
    });
    res.on('close', () => {
      if (!stream.destroyed) stream.destroy();
    });
    stream.pipe(res);
  };

  const rangeHeader = req.headers.range;
  if (rangeHeader) {
    const m = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
    if (m) {
      const start = m[1] ? Number(m[1]) : 0;
      const end = m[2] ? Math.min(totalSize - 1, Number(m[2])) : totalSize - 1;
      if (start >= 0 && start <= end && start < totalSize) {
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
        res.setHeader('Content-Length', String(end - start + 1));
        sendStream({ start, end });
        return;
      }
      res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
      return;
    }
  }

  res.setHeader('Content-Length', String(totalSize));
  sendStream();
}

app.head('/api/recordings/:id/file', (req: Request, res: Response) => {
  serveRecordedMp4(req, res, false);
});
app.get('/api/recordings/:id/file', (req: Request, res: Response) => {
  serveRecordedMp4(req, res, false);
});

app.head('/api/recordings/:id/download', (req: Request, res: Response) => {
  serveRecordedMp4(req, res, true);
});
app.get('/api/recordings/:id/download', (req: Request, res: Response) => {
  serveRecordedMp4(req, res, true);
});

app.get('/api/recordings/:id/thumb', async (req: Request, res: Response) => {
  const id = String(req.params.id || '');
  if (!isValidRecordingId(id)) {
    res.status(400).send('Invalid recording ID');
    return;
  }
  let p = getRecordingFilePath(id, 'thumb');
  if (!p) {
    p = await ensureRecordingThumbnail(id);
  }
  if (!p) {
    res.status(404).send('Thumbnail unavailable');
    return;
  }
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  const stream = fs.createReadStream(p);
  stream.on('error', () => {
    if (!res.headersSent) res.status(500).end();
    else res.end();
  });
  stream.pipe(res);
});

app.get('/api/recordings/:id/chat', (req: Request, res: Response) => {
  const id = String(req.params.id || '');
  if (!isValidRecordingId(id)) {
    res.status(400).json({ error: 'Geçersiz kayıt kimliği.' });
    return;
  }
  const p = getRecordingFilePath(id, 'chat');
  if (!p) {
    res.status(404).json({ error: 'Bu kayıt için sohbet arşivi bulunmuyor.' });
    return;
  }
  const rec = getRecordingById(id);
  const safeHandle = (rec?.handle || 'tiktok').replace(/[^A-Za-z0-9_.-]/g, '') || 'tiktok';
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="tiktok-live-chat-${safeHandle}-${id}.txt"`);
  fs.createReadStream(p).pipe(res);
});

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

async function startServer() {
  initializeRecordingsEngine();
  startDefaultLiveChatMonitor();
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.use('/api', (_req: Request, res: Response) => {
        res.status(404).json({ error: 'API uç noktası bulunamadı.' });
      });
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`TikTok AI Discovery Pro running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
