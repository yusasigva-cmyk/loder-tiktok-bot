import { type FormEvent, type RefObject } from 'react';
import {
  ArrowRight,
  Bookmark,
  Download,
  ExternalLink,
  Eye,
  Heart,
  Link2,
  Play,
  Search,
  Star,
  X,
} from 'lucide-react';
import { apiUrl } from '../utils/api.ts';
import type {
  SearchHistoryEntry,
  SearchResponsePayload,
  SortOption,
  TikTokVideoItem,
} from '../types.ts';
import {
  formatCompactNumber,
  formatTurkishDate,
  isSafeExternalUrl,
  looksLikeTikTokUrl,
} from '../utils/format.ts';
import { formatDuration } from '../utils/storage.ts';
import { SearchLoadingState } from './SearchLoadingState.tsx';
import { SemanticInsights } from './SemanticInsights.tsx';

const EXAMPLE_QUERIES = [
  'Hayatın gerçekleri',
  'Ağır sözler',
  'Sadakat',
  'İhanet',
  'Motivasyon',
  'Aşk',
  'Dostluk',
];

const SORT_TABS: Array<{ value: SortOption; label: string }> = [
  { value: 'relevance', label: 'En Alakalı' },
  { value: 'likes', label: 'En Çok Beğenilen' },
  { value: 'views', label: 'En Çok İzlenen' },
  { value: 'newest', label: 'En Yeni' },
  { value: 'popular', label: 'En Popüler' },
  { value: 'trending', label: 'Yükselişte Olanlar' },
];

interface SearchViewProps {
  query: string;
  onQueryChange: (q: string) => void;
  language: 'tr' | 'all';
  onLanguageChange: (lang: 'tr' | 'all') => void;
  sortBy: SortOption;
  onSortChange: (sort: SortOption) => void;
  strictRelevance: boolean;
  onStrictRelevanceChange: (strict: boolean) => void;
  onSearch: (overrideQuery?: string, overrideLang?: 'tr' | 'all') => void;
  isLoading: boolean;
  isLoadingMore: boolean;
  hasMore: boolean;
  onLoadMore: () => void;
  errorMessage: string | null;
  activeQueryLabel: string;
  results: TikTokVideoItem[];
  expansion: SearchResponsePayload['expansion'] | null;
  stats: SearchResponsePayload['stats'] | null;
  dataNotice: string;
  savedSearches: SearchHistoryEntry[];
  onSaveCurrentSearch: () => void;
  favoriteIds: Set<string>;
  onToggleFavorite: (video: TikTokVideoItem) => void;
  onOpenDownload: (video: TikTokVideoItem) => void;
  onOpenInFeed: (index: number) => void;
  inputRef: RefObject<HTMLInputElement | null>;
}

export function SearchView({
  query,
  onQueryChange,
  language,
  onLanguageChange,
  sortBy,
  onSortChange,
  strictRelevance,
  onStrictRelevanceChange,
  onSearch,
  isLoading,
  isLoadingMore,
  hasMore,
  onLoadMore,
  errorMessage,
  activeQueryLabel,
  results,
  expansion,
  stats,
  dataNotice,
  savedSearches,
  onSaveCurrentSearch,
  favoriteIds,
  onToggleFavorite,
  onOpenDownload,
  onOpenInFeed,
  inputRef,
}: SearchViewProps) {
  const isDirectUrl = looksLikeTikTokUrl(query);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!query.trim() || isLoading) return;
    onSearch();
  };

  return (
    <div className="min-h-screen bg-[#050507] pt-20 pb-24">
      <section className="mx-auto max-w-4xl px-4 sm:px-6 text-center mb-8">
        <h1
          className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-white"
          style={{ textWrap: 'balance' }}
        >
          Akıllı{' '}
          <span className="bg-gradient-to-r from-[#A855F7] via-[#38BDF8] to-[#EC4899] bg-clip-text text-transparent">
            TikTok Arama
          </span>
        </h1>
        <p className="mt-2.5 text-sm sm:text-base text-zinc-400 max-w-2xl mx-auto">
          Kelime, atasözü, özdeyiş veya doğrudan bir TikTok bağlantısı yazın. Bulunan videolardan herhangi birine dokunup dikey tam ekran akışta izleyebilirsiniz.
        </p>

        <form onSubmit={handleSubmit} className="mt-6">
          <div className="rounded-2xl p-[1px] bg-gradient-to-r from-[#A855F7]/60 via-[#38BDF8]/45 to-[#EC4899]/60 focus-within:from-[#A855F7] focus-within:via-[#38BDF8] focus-within:to-[#EC4899] shadow-[0_18px_60px_-24px_rgba(168,85,247,0.35)]">
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-[15px] bg-[#0C0C11] p-2">
              <div className="flex flex-1 items-center gap-3 px-3 py-1.5 min-w-0">
                {isDirectUrl ? (
                  <Link2 className="h-5 w-5 shrink-0 text-[#38BDF8]" />
                ) : (
                  <Search className="h-5 w-5 shrink-0 text-zinc-400" />
                )}
                <input
                  ref={inputRef}
                  type="text"
                  value={query}
                  onChange={(e) => onQueryChange(e.target.value)}
                  placeholder='Örnek: "Hayatın gerçekleri", "Sadakat" veya TikTok bağlantısı…'
                  className="w-full bg-transparent text-base text-white placeholder:text-zinc-500 focus:outline-none min-w-0"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => {
                      onQueryChange('');
                      inputRef.current?.focus();
                    }}
                    aria-label="Temizle"
                    className="rounded-md p-1 text-zinc-500 hover:text-white"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>

              <div className="flex items-center justify-between sm:justify-end gap-2 px-1 sm:px-0 shrink-0">
                <div className="flex items-center rounded-lg bg-white/[0.04] p-0.5 border border-white/[0.07]">
                  <button
                    type="button"
                    onClick={() => onLanguageChange('tr')}
                    className={`rounded-md px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                      language === 'tr' ? 'bg-white/[0.15] text-white' : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    Türkçe
                  </button>
                  <button
                    type="button"
                    onClick={() => onLanguageChange('all')}
                    className={`rounded-md px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                      language === 'all' ? 'bg-white/[0.15] text-white' : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    Tüm Diller
                  </button>
                </div>

                <button
                  type="submit"
                  disabled={!query.trim() || isLoading}
                  className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#A855F7] via-[#7C3AED] to-[#EC4899] px-5 text-sm font-semibold text-white hover:brightness-110 disabled:opacity-45 whitespace-nowrap shrink-0"
                >
                  {isLoading ? 'Aranıyor' : isDirectUrl ? 'Doğrula' : 'Ara'}
                  {!isLoading && <ArrowRight className="h-4 w-4" />}
                </button>
              </div>
            </div>
          </div>
        </form>

        {/* Example topic chips */}
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          {EXAMPLE_QUERIES.map((topic) => (
            <button
              key={topic}
              type="button"
              onClick={() => {
                onQueryChange(topic);
                onSearch(topic);
              }}
              className="rounded-lg border border-white/[0.08] bg-[#0C0C11] px-3 py-1.5 text-xs font-medium text-zinc-300 hover:border-[#A855F7]/50 hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              {topic}
            </button>
          ))}
        </div>

        {/* Saved quick searches */}
        {savedSearches.length > 0 && results.length === 0 && !isLoading && (
          <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
            <span className="text-xs text-zinc-500">Kayıtlı aramalar:</span>
            {savedSearches.slice(0, 6).map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => {
                  onQueryChange(s.query);
                  onLanguageChange(s.language);
                  onSearch(s.query, s.language);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#38BDF8]/25 bg-[#38BDF8]/10 px-2.5 py-1 text-xs text-[#7DD3FC] hover:text-white"
              >
                <Bookmark className="h-3 w-3" />
                {s.query}
              </button>
            ))}
          </div>
        )}
      </section>

      {isLoading && <SearchLoadingState query={activeQueryLabel || query} />}

      {!isLoading && errorMessage && (
        <div className="mx-auto max-w-xl px-4">
          <div className="rounded-2xl border border-[#EC4899]/35 bg-[#120911] p-6 text-center">
            <p className="text-sm text-zinc-200">{errorMessage}</p>
            <button
              type="button"
              onClick={() => onSearch(activeQueryLabel || query)}
              className="mt-4 rounded-xl bg-white/10 px-4 py-2 text-xs font-semibold text-white hover:bg-white/15"
            >
              Tekrar Dene
            </button>
          </div>
        </div>
      )}

      {!isLoading && !errorMessage && expansion && stats && (
        <SemanticInsights
          expansion={expansion}
          stats={stats}
          dataNotice={dataNotice}
          onSelectQuery={(q) => {
            onQueryChange(q);
            onSearch(q);
          }}
        />
      )}

      {!isLoading && !errorMessage && results.length > 0 && (
        <section className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          {/* Sorting & Save toolbar */}
          <div className="mb-6 flex flex-col gap-3 rounded-xl border border-white/[0.08] bg-[#0C0C11] p-3.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0">
              {SORT_TABS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => onSortChange(opt.value)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                    sortBy === opt.value
                      ? 'bg-gradient-to-r from-[#A855F7]/30 to-[#38BDF8]/25 text-white border border-[#A855F7]/50'
                      : 'text-zinc-400 border border-transparent hover:bg-white/[0.06] hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => onStrictRelevanceChange(!strictRelevance)}
                className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${
                  strictRelevance
                    ? 'border-[#EC4899]/50 bg-[#EC4899]/15 text-white'
                    : 'border-white/10 text-zinc-400'
                }`}
              >
                Alaka Filtresi: {strictRelevance ? 'Açık' : 'Kapalı'}
              </button>

              <button
                type="button"
                onClick={onSaveCurrentSearch}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.12] bg-white/[0.05] px-3 py-1.5 text-xs font-medium text-white hover:border-[#38BDF8]/50 whitespace-nowrap shrink-0"
              >
                <Bookmark className="h-3.5 w-3.5 text-[#38BDF8]" />
                Aramayı Kaydet
              </button>

              <button
                type="button"
                onClick={() => onOpenInFeed(0)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#A855F7] to-[#EC4899] px-3 py-1.5 text-xs font-semibold text-white hover:brightness-110 whitespace-nowrap shrink-0"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                Dikey Akışta İzle
              </button>
            </div>
          </div>

          {/* 9:16 video discovery grid */}
          <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {results.map((video, index) => {
              const isFav = favoriteIds.has(video.id);
              const dateLabel = formatTurkishDate(video.publishedAt);
              const durLabel = formatDuration(video.durationSec);
              const safeUrl = isSafeExternalUrl(video.url) ? video.url : '#';

              return (
                <article
                  key={video.id}
                  className="group flex flex-col overflow-hidden rounded-2xl border border-white/[0.08] bg-[#0C0C11] transition-colors hover:border-[#A855F7]/50"
                >
                  <button
                    type="button"
                    onClick={() => onOpenInFeed(index)}
                    className="relative aspect-[9/16] w-full overflow-hidden bg-[#08080D] text-left focus-visible:outline-none"
                  >
                    {video.thumbnailProxyUrl || video.thumbnailUrl ? (
                      <img
                        src={apiUrl(video.thumbnailProxyUrl || video.thumbnailUrl || '') || undefined}
                        alt={video.title}
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center p-4 bg-[#0D0D15]">
                        <p className="text-xs text-zinc-300 line-clamp-5">{video.title}</p>
                      </div>
                    )}

                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/88 via-black/15 to-transparent"
                    />

                    <span className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                      <span className="flex h-12 w-12 items-center justify-center rounded-full bg-black/60 text-white border border-white/25 backdrop-blur-md">
                        <Play className="h-5 w-5 translate-x-[1px] fill-current" />
                      </span>
                    </span>

                    {durLabel && (
                      <span className="absolute top-2 right-2 rounded bg-black/65 px-1.5 py-0.5 font-mono-tabular text-[10px] font-medium text-white">
                        {durLabel}
                      </span>
                    )}

                    <div className="absolute inset-x-0 bottom-0 p-2.5">
                      <p className="text-[11px] font-semibold text-white truncate">
                        @{video.authorHandle}
                      </p>
                      <div className="mt-1 flex items-center gap-2 font-mono-tabular text-[10px] text-zinc-200">
                        {video.metrics.views !== null && (
                          <span className="inline-flex items-center gap-0.5">
                            <Eye className="h-3 w-3 text-[#38BDF8]" />
                            {formatCompactNumber(video.metrics.views)}
                          </span>
                        )}
                        {video.metrics.likes !== null && (
                          <span className="inline-flex items-center gap-0.5">
                            <Heart className="h-3 w-3 text-[#EC4899]" />
                            {formatCompactNumber(video.metrics.likes)}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>

                  <div className="flex flex-1 flex-col p-2.5">
                    <p className="text-xs text-zinc-200 line-clamp-2 leading-snug">
                      {video.title}
                    </p>
                    <div className="mt-1.5 flex items-center justify-between text-[10px] text-zinc-400">
                      <span className="font-mono-tabular text-[#A855F7]">
                        %{video.relevanceScore} uyum
                      </span>
                      {dateLabel && <span className="font-mono-tabular">{dateLabel}</span>}
                    </div>

                    <div className="mt-auto pt-2 flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onOpenDownload(video)}
                        aria-label="İndir"
                        title="İndir"
                        className="flex flex-1 h-8 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.04] text-zinc-200 hover:border-[#A855F7]/60 hover:text-white"
                      >
                        <Download className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onToggleFavorite(video)}
                        aria-label="Favori"
                        title="Favori"
                        className={`flex h-8 w-8 items-center justify-center rounded-lg border ${
                          isFav
                            ? 'border-[#A855F7]/60 bg-[#A855F7]/20 text-[#FDE047]'
                            : 'border-white/[0.08] bg-white/[0.04] text-zinc-300 hover:text-white'
                        }`}
                      >
                        <Star className={`h-3.5 w-3.5 ${isFav ? 'fill-current' : ''}`} />
                      </button>
                      <a
                        href={safeUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label="TikTok’ta aç"
                        className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.04] text-zinc-300 hover:text-[#38BDF8]"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>

          {hasMore && (
            <div className="mt-10 flex justify-center">
              <button
                type="button"
                disabled={isLoadingMore}
                onClick={onLoadMore}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/[0.14] bg-[#0C0C11] px-7 text-sm font-semibold text-white hover:border-[#A855F7]/60 disabled:opacity-50"
              >
                {isLoadingMore ? (
                  <>
                    <span className="h-4 w-4 rounded-full border-2 border-white/20 border-t-[#38BDF8] animate-spin-smooth" />
                    Yeni videolar taranıyor…
                  </>
                ) : (
                  'Daha Fazla Video Yükle'
                )}
              </button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
