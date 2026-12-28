import { GoogleGenAI } from '@google/genai';
import type {
  FeedTab,
  SearchRequestPayload,
  SearchResponsePayload,
  SemanticExpansion,
  TikTokVideoItem,
} from '../src/types.ts';
import {
  buildThumbnailProxyUrl,
  buildTikTokEmbedUrl,
  decodeTikTokTimestamp,
  extractHashtagsFromText,
  fetchTikTokOEmbed,
  fetchTikTokVideoDetail,
  sanitizeMetrics,
  searchBingTikTokVideos,
  type DiscoveredTikTokCandidate,
} from './tiktok.ts';

const AI_MODEL = 'gemini-3.5-flash-lite';

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`TIMEOUT_${ms}MS`)), ms)
    ),
  ]);
}

function safeParseJson<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  const withoutFences = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(withoutFences) as T;
  } catch {
    return fallback;
  }
}

async function expandQuerySemantically(
  ai: GoogleGenAI | null,
  query: string,
  language: 'tr' | 'all',
  page: number
): Promise<SemanticExpansion> {
  const fallback: SemanticExpansion = {
    originalQuery: query,
    coreMeaning: `"${query}" teması ve aynı anlamı taşıyan TikTok içerikleri canlı kaynaklardan taranıyor.`,
    essenceKeywords: query.split(/\s+/).filter(Boolean).slice(0, 6),
    relatedConcepts: [],
    synonyms: [],
    hashtags: [`#${query.replace(/\s+/g, '').toLowerCase()}`],
    searchQueries: [
      language === 'tr' ? `${query} sözleri` : query,
      language === 'tr' ? `${query} anlamlı` : `${query} quotes`,
    ],
    languageFocus: language,
  };

  if (!ai) return fallback;

  const languageDirective =
    language === 'tr'
      ? 'Türkçe TikTok içeriklerine, Türkçe özdeyiş, atasözü ve anlatım kültürüne odaklan.'
      : 'Hem Türkçe hem uluslararası TikTok içeriklerini kapsa.';

  const pageDirective =
    page > 1
      ? `Bu ${page}. keşif sayfası. Öncekinden farklı eş anlamlılar, farklı özdeyişler ve alternatif arama ifadeleri üret.`
      : 'En güçlü ve doğrudan anlam ekseninden başlayarak yüksek isabetli ifadeler üret.';

  try {
    const interaction = await withTimeout(
      ai.interactions.create({
        model: AI_MODEL,
        system_instruction:
          'Sen profesyonel bir Türkçe içerik ve anlam analizi uzmanısın. Kullanıcının aradığı kelime, cümle, atasözü veya konunun özünü, ruhunu ve duygusunu analiz ederek TikTok video keşfi için anlamsal genişletme üretirsin. Yalnızca JSON döndür.',
        input: [
          `Kullanıcı araması: "${query}"`,
          `Dil odağı: ${languageDirective}`,
          pageDirective,
          '1. coreMeaning: Konunun öz anlamını 1-2 net Türkçe cümleyle yaz.',
          '2. essenceKeywords: 4-6 ana kavram.',
          '3. relatedConcepts: Benzer özdeyiş, atasözü veya tematik ifade (5 adet).',
          '4. synonyms: Eş anlamlı / yakın ifadeler (5 adet).',
          '5. hashtags: Yüksek isabetli # etiketler (6 adet).',
          '6. searchQueries: TikTok video araması için 3 kısa doğal ifade (2-4 kelime; site:, @, tiktok.com veya tırnak kullanma).',
        ].join('\n'),
        generation_config: { thinking_level: 'minimal' },
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              coreMeaning: { type: 'string' },
              essenceKeywords: { type: 'array', items: { type: 'string' } },
              relatedConcepts: { type: 'array', items: { type: 'string' } },
              synonyms: { type: 'array', items: { type: 'string' } },
              hashtags: { type: 'array', items: { type: 'string' } },
              searchQueries: { type: 'array', items: { type: 'string' } },
            },
            required: [
              'coreMeaning',
              'essenceKeywords',
              'relatedConcepts',
              'synonyms',
              'hashtags',
              'searchQueries',
            ],
          },
        },
      }),
      7500
    );

    const parsed = safeParseJson<Partial<SemanticExpansion>>(interaction.output_text, {});
    const hashtags = (parsed.hashtags ?? [])
      .map((h) => h.trim())
      .filter(Boolean)
      .map((h) => (h.startsWith('#') ? h : `#${h.replace(/\s+/g, '')}`))
      .slice(0, 8);

    const searchQueries = (parsed.searchQueries ?? [])
      .map((q) => q.replace(/site:\S+/gi, '').replace(/["'@]/g, '').trim())
      .filter(Boolean)
      .slice(0, 3);

    return {
      originalQuery: query,
      coreMeaning: parsed.coreMeaning?.trim() || fallback.coreMeaning,
      essenceKeywords: (parsed.essenceKeywords ?? fallback.essenceKeywords).slice(0, 6),
      relatedConcepts: (parsed.relatedConcepts ?? []).slice(0, 5),
      synonyms: (parsed.synonyms ?? []).slice(0, 5),
      hashtags: hashtags.length > 0 ? hashtags : fallback.hashtags,
      searchQueries: searchQueries.length > 0 ? searchQueries : fallback.searchQueries,
      languageFocus: language,
    };
  } catch (err) {
    console.warn('Semantic expansion skipped:', err instanceof Error ? err.message : err);
    return fallback;
  }
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;

  async function next(): Promise<void> {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx]);
    }
  }

  const runners = Array.from({ length: Math.min(limit, items.length) }, () => next());
  await Promise.all(runners);
  return results;
}

async function scoreVideosByRelevance(
  ai: GoogleGenAI | null,
  query: string,
  expansion: SemanticExpansion,
  items: TikTokVideoItem[]
): Promise<Map<string, { score: number; reason: string; language: string; category: string }>> {
  const scoreMap = new Map<
    string,
    { score: number; reason: string; language: string; category: string }
  >();
  if (!ai || items.length === 0) return scoreMap;

  const compactList = items.map((item) => ({
    id: item.id,
    creator: `@${item.authorHandle}`,
    caption: (item.title || '').slice(0, 220),
  }));

  try {
    const interaction = await withTimeout(
      ai.interactions.create({
        model: AI_MODEL,
        system_instruction:
          'Sen bir anlamsal alaka ve içerik kalitesi hakemisin. Gerçek TikTok video açıklamalarını kullanıcının aradığı konunun ÖZÜ ve RUHU ile karşılaştır. Aynı duyguyu, dersi veya özdeyişi taşıyanlara yüksek puan (70-98) ver; alakasızları düşük puanla (0-35). Yalnızca JSON döndür.',
        input: JSON.stringify({
          userQuery: query,
          coreMeaning: expansion.coreMeaning,
          relatedConcepts: expansion.relatedConcepts,
          videos: compactList,
          instructions:
            'Her video için 0-100 arası relevanceScore, 1 kısa Türkçe matchReason, detectedLanguage ("tr", "en", veya diğer ISO kod) ve category ("Özdeyiş & Sözler", "Hayat Dersi", "Dostluk & İlişkiler", "Motivasyon", "Kişisel Gelişim", "Edebiyat & Şiir", "Aşk & Duygu", "Felsefe", "Diğer") döndür.',
        }),
        generation_config: { thinking_level: 'minimal' },
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              evaluations: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    relevanceScore: { type: 'integer' },
                    matchReason: { type: 'string' },
                    detectedLanguage: { type: 'string' },
                    category: { type: 'string' },
                  },
                  required: [
                    'id',
                    'relevanceScore',
                    'matchReason',
                    'detectedLanguage',
                    'category',
                  ],
                },
              },
            },
            required: ['evaluations'],
          },
        },
      }),
      8500
    );

    const parsed = safeParseJson<{
      evaluations?: Array<{
        id: string;
        relevanceScore: number;
        matchReason: string;
        detectedLanguage: string;
        category: string;
      }>;
    }>(interaction.output_text, {});

    for (const ev of parsed.evaluations ?? []) {
      const clamped = Math.max(0, Math.min(100, Math.round(ev.relevanceScore)));
      scoreMap.set(ev.id, {
        score: clamped,
        reason: ev.matchReason?.trim() || 'Konuyla anlamsal olarak eşleşti.',
        language: (ev.detectedLanguage || 'tr').toLowerCase().slice(0, 5),
        category: ev.category?.trim() || 'Diğer',
      });
    }
  } catch (err) {
    console.warn('Relevance scoring skipped:', err instanceof Error ? err.message : err);
  }

  return scoreMap;
}

function heuristicRelevance(query: string, title: string): number {
  const qTokens = query
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 3);
  const tLower = title.toLowerCase();
  let hits = 0;
  for (const tok of qTokens) {
    if (tLower.includes(tok)) hits++;
  }
  if (qTokens.length === 0) return 75;
  return Math.min(92, 56 + Math.round((hits / qTokens.length) * 34));
}

function detectHeuristicLanguage(text: string, defaultLang: 'tr' | 'all'): string {
  if (/[ğüşiöçĞÜŞİÖÇ]/.test(text)) return 'tr';
  if (/\b(ve|ile|bir|için|gibi|ama|çok|sözler|hayat|sadakat|dostluk|ihanet|aşk)\b/i.test(text)) {
    return 'tr';
  }
  return defaultLang === 'tr' ? 'tr' : 'und';
}

export async function runSmartDiscovery(
  payload: SearchRequestPayload
): Promise<SearchResponsePayload> {
  const ai = getGeminiClient();
  const query = payload.query.trim();
  const language = payload.language === 'all' ? 'all' : 'tr';
  const page = Math.max(1, Math.min(10, Math.floor(payload.page || 1)));
  const excludeSet = new Set((payload.excludeIds || []).filter((id) => /^\d+$/.test(id)));
  const strictRelevance = Boolean(payload.strictRelevance);
  const bingOffset = (page - 1) * 35 + 1;

  // Step 1: Parallel AI semantic expansion + direct live video index search
  const [expansion, directBatch] = await Promise.all([
    expandQuerySemantically(ai, query, language, page),
    searchBingTikTokVideos(query, language, bingOffset, 'Doğrudan Tema'),
  ]);

  // Step 2: Parallel live video searches for top AI-expanded semantic expressions
  const semanticQueries = expansion.searchQueries
    .filter((sq) => sq.toLowerCase() !== query.toLowerCase())
    .slice(0, 2);

  const semanticBatches = await Promise.all(
    semanticQueries.map((sq, idx) =>
      searchBingTikTokVideos(
        sq,
        language,
        bingOffset,
        idx === 0 ? 'Anlamsal Eksen' : 'Özdeyiş & İlgili Tema'
      )
    )
  );

  // Deduplicate strictly by canonical videoId
  const uniqueMap = new Map<string, DiscoveredTikTokCandidate>();
  let duplicatesRemoved = 0;

  for (const batch of [directBatch, ...semanticBatches]) {
    for (const candidate of batch) {
      const id = candidate.parsed.videoId;
      if (excludeSet.has(id)) {
        duplicatesRemoved++;
        continue;
      }
      const existing = uniqueMap.get(id);
      if (existing) {
        duplicatesRemoved++;
        if (existing.views === null && candidate.views !== null) existing.views = candidate.views;
        if (!existing.thumbnailUrl && candidate.thumbnailUrl) {
          existing.thumbnailUrl = candidate.thumbnailUrl;
        }
        if (
          existing.title.endsWith('TikTok videosu') &&
          !candidate.title.endsWith('TikTok videosu')
        ) {
          existing.title = candidate.title;
        }
      } else {
        uniqueMap.set(id, candidate);
      }
    }
  }

  const candidates = Array.from(uniqueMap.values())
    .sort((a, b) => {
      const aScore =
        (a.sourceAngle === 'Doğrudan Tema' ? 20 : 0) + (a.views ? 10 : 0) + (a.thumbnailUrl ? 5 : 0);
      const bScore =
        (b.sourceAngle === 'Doğrudan Tema' ? 20 : 0) + (b.views ? 10 : 0) + (b.thumbnailUrl ? 5 : 0);
      return bScore - aScore;
    })
    .slice(0, 12);

  // Step 3: Enrich with real live TikTok video details (real likes, views, comments, shares, stream, qualities, downloadSetting) + oEmbed fallback
  const verifiedRaw = await runWithConcurrency(candidates, 6, async (candidate) => {
    const [detail, oembed] = await Promise.all([
      fetchTikTokVideoDetail(
        candidate.parsed.canonicalUrl,
        candidate.parsed.videoId,
        candidate.parsed.authorHandle
      ),
      fetchTikTokOEmbed(candidate.parsed.canonicalUrl, candidate.parsed.authorHandle),
    ]);

    if (!detail && !oembed) return null;

    const publishedIso =
      detail?.publishedAt || decodeTikTokTimestamp(candidate.parsed.videoId);

    const metrics =
      detail?.metrics && detail.metrics.source === 'tiktok_public'
        ? detail.metrics
        : sanitizeMetrics({
            likes: candidate.likes,
            views: candidate.views,
            comments: candidate.comments,
          });

    const title =
      detail?.title ||
      oembed?.title ||
      candidate.title ||
      `@${candidate.parsed.authorHandle} TikTok videosu`;

    const authorHandle =
      detail?.authorHandle || oembed?.authorHandle || candidate.parsed.authorHandle;
    const authorName = detail?.authorName || oembed?.authorName || authorHandle;
    const authorUrl =
      detail?.authorUrl || oembed?.authorUrl || `https://www.tiktok.com/@${authorHandle}`;

    const thumbnailUrl = detail?.thumbnailUrl || oembed?.thumbnailUrl || candidate.thumbnailUrl || null;
    const authorAvatarUrl = detail?.authorAvatarUrl || null;

    const hashtags =
      detail?.hashtags && detail.hashtags.length > 0
        ? detail.hashtags
        : extractHashtagsFromText(title);

    const item: TikTokVideoItem = {
      id: candidate.parsed.videoId,
      url: candidate.parsed.canonicalUrl,
      embedUrl: buildTikTokEmbedUrl(candidate.parsed.videoId),
      streamUrl: detail?.hasDirectStream ? `/api/video/stream/${candidate.parsed.videoId}` : null,
      hasDirectStream: Boolean(detail?.hasDirectStream),
      title,
      hashtags,
      authorName,
      authorHandle,
      authorUrl,
      authorAvatarUrl,
      authorAvatarProxyUrl: buildThumbnailProxyUrl(authorAvatarUrl),
      thumbnailUrl,
      thumbnailProxyUrl: buildThumbnailProxyUrl(thumbnailUrl),
      thumbnailWidth: detail?.thumbnailWidth ?? oembed?.thumbnailWidth ?? (thumbnailUrl ? 360 : null),
      thumbnailHeight: detail?.thumbnailHeight ?? oembed?.thumbnailHeight ?? (thumbnailUrl ? 640 : null),
      durationSec: detail?.durationSec ?? null,
      publishedAt: publishedIso,
      publishedSource: detail?.publishedAt ? 'tiktok_public' : publishedIso ? 'video_id' : 'unavailable',
      metrics,
      downloadAllowed: Boolean(detail?.downloadAllowed),
      downloadStatusNote:
        detail?.downloadStatusNote ||
        'Bu video için doğrudan indirme bilgisi alınamadı; TikTok bağlantısı üzerinden açabilirsiniz.',
      qualities: detail?.qualities ?? [],
      verifiedByOembed: Boolean(oembed?.verified || detail),
      embedSupported: detail ? true : Boolean(oembed?.embedSupported),
      relevanceScore: heuristicRelevance(query, title),
      matchReason: `${candidate.sourceAngle} ekseninde doğrulanan gerçek TikTok içeriği.`,
      detectedLanguage: detectHeuristicLanguage(title, language),
      category: 'Genel',
      sourceAngle: candidate.sourceAngle,
      matchedQuery: candidate.matchedQuery,
    };
    return item;
  });

  const verifiedItems = verifiedRaw.filter((item): item is TikTokVideoItem => item !== null);

  // Step 4: AI semantic relevance scoring & categorization
  const relevanceMap = await scoreVideosByRelevance(ai, query, expansion, verifiedItems);
  for (const item of verifiedItems) {
    const score = relevanceMap.get(item.id);
    if (score) {
      item.relevanceScore = score.score;
      item.matchReason = score.reason;
      item.detectedLanguage = score.language;
      item.category = score.category;
    }
  }

  // Step 5: Strong relevance filter
  const threshold = strictRelevance ? 40 : 18;
  const filteredResults = verifiedItems
    .filter((item) => item.relevanceScore >= threshold)
    .sort((a, b) => {
      if (b.relevanceScore !== a.relevanceScore) return b.relevanceScore - a.relevanceScore;
      return (b.metrics.views ?? 0) - (a.metrics.views ?? 0);
    });

  const finalResults =
    filteredResults.length > 0
      ? filteredResults
      : verifiedItems.sort((a, b) => b.relevanceScore - a.relevanceScore);

  const metricsAvailableCount = finalResults.filter(
    (item) =>
      item.metrics.likes !== null ||
      item.metrics.views !== null ||
      item.metrics.comments !== null
  ).length;

  return {
    query,
    page,
    hasMore: page < 8 && verifiedItems.length >= 3,
    expansion,
    results: finalResults,
    stats: {
      candidatesFound: uniqueMap.size,
      verifiedCount: verifiedItems.length,
      filteredOutCount: Math.max(0, verifiedItems.length - finalResults.length),
      duplicatesRemoved,
      metricsAvailableCount,
    },
    dataNotice:
      'Tüm videolar canlı TikTok kaynaklarından doğrulanır. Beğeni, görüntülenme ve yorum sayıları yalnızca kaynaktan gerçek olarak erişildiğinde gösterilir.',
  };
}

const DISCOVER_TOPICS = [
  'Hayatın gerçekleri sözler',
  'Ağır sözler anlamlı',
  'Sadakat vefa',
  'Motivasyon başarı',
  'Dostluk güven',
  'Aşk duygusal sözler',
];

const POPULAR_TOPICS = [
  'en çok izlenen türkçe sözler',
  'viral hayat dersi türkçe',
  'en populer motivasyon',
  'duygusal ağır sözler viral',
];

export async function loadCuratedFeed(opts: {
  tab: FeedTab;
  page: number;
  language: 'tr' | 'all';
  excludeIds: string[];
  interestHint?: string;
}): Promise<SearchResponsePayload> {
  const pageIdx = Math.max(0, (opts.page || 1) - 1);
  let seedQuery = 'Hayatın gerçekleri';

  if (opts.tab === 'popular') {
    seedQuery = POPULAR_TOPICS[pageIdx % POPULAR_TOPICS.length];
  } else if (opts.tab === 'foryou') {
    if (opts.interestHint && opts.interestHint.trim().length >= 2) {
      seedQuery = opts.interestHint.trim();
    } else {
      seedQuery = DISCOVER_TOPICS[(pageIdx + 2) % DISCOVER_TOPICS.length];
    }
  } else {
    seedQuery = DISCOVER_TOPICS[pageIdx % DISCOVER_TOPICS.length];
  }

  const response = await runSmartDiscovery({
    query: seedQuery,
    language: opts.language,
    page: Math.floor(pageIdx / 2) + 1,
    excludeIds: opts.excludeIds,
    strictRelevance: false,
  });

  // Sort Popular feed strictly by live engagement
  if (opts.tab === 'popular') {
    response.results.sort((a, b) => {
      const ae = (a.metrics.views ?? 0) + (a.metrics.likes ?? 0) * 15 + (a.metrics.comments ?? 0) * 30;
      const be = (b.metrics.views ?? 0) + (b.metrics.likes ?? 0) * 15 + (b.metrics.comments ?? 0) * 30;
      return be - ae;
    });
  }

  return response;
}
