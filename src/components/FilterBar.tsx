import { SlidersHorizontal } from 'lucide-react';
import type { LanguageScope, MinLikesFilter, SortOption } from '../types.ts';

interface FilterBarProps {
  sortBy: SortOption;
  onSortChange: (sort: SortOption) => void;
  languageFilter: LanguageScope;
  onLanguageFilterChange: (lang: LanguageScope) => void;
  categoryFilter: string;
  onCategoryChange: (cat: string) => void;
  availableCategories: string[];
  minLikes: MinLikesFilter;
  onMinLikesChange: (min: MinLikesFilter) => void;
  strictRelevance: boolean;
  onStrictRelevanceChange: (strict: boolean) => void;
  totalCount: number;
  metricsAvailableCount: number;
  onResetFilters: () => void;
}

const SORT_OPTIONS: Array<{ value: SortOption; label: string }> = [
  { value: 'relevance', label: 'En Alakalı' },
  { value: 'likes', label: 'En Çok Beğenilen' },
  { value: 'views', label: 'En Çok İzlenen' },
  { value: 'comments', label: 'En Çok Yorum Alan' },
  { value: 'popular', label: 'En Popüler' },
  { value: 'newest', label: 'Yeni & Yükselişte' },
];

const MIN_LIKES_OPTIONS: Array<{ value: MinLikesFilter; label: string }> = [
  { value: 0, label: 'Tümü' },
  { value: 10000, label: '10B+' },
  { value: 50000, label: '50B+' },
  { value: 100000, label: '100B+' },
  { value: 1000000, label: '1Mn+' },
];

export function FilterBar({
  sortBy,
  onSortChange,
  languageFilter,
  onLanguageFilterChange,
  categoryFilter,
  onCategoryChange,
  availableCategories,
  minLikes,
  onMinLikesChange,
  strictRelevance,
  onStrictRelevanceChange,
  totalCount,
  metricsAvailableCount,
  onResetFilters,
}: FilterBarProps) {
  const hasActiveFilter =
    languageFilter !== 'all' || categoryFilter !== 'all' || minLikes > 0;

  return (
    <section className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 mb-7">
      <div className="flex flex-col gap-4 rounded-xl border border-white/[0.08] bg-[#0C0C11] p-4">
        {/* Top row: Sorting segmented controls */}
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center gap-2 overflow-x-auto pb-1 lg:pb-0">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 mr-1 whitespace-nowrap shrink-0">
              <SlidersHorizontal className="h-3.5 w-3.5" />
              Sırala:
            </span>
            {SORT_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() => onSortChange(option.value)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-all duration-150 ${
                  sortBy === option.value
                    ? 'bg-gradient-to-r from-[#A855F7]/25 to-[#38BDF8]/20 text-white border border-[#A855F7]/50'
                    : 'text-zinc-400 border border-transparent hover:bg-white/[0.05] hover:text-zinc-200'
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>

          <div className="text-xs text-zinc-400 font-mono-tabular whitespace-nowrap shrink-0">
            {totalCount} video gösteriliyor
          </div>
        </div>

        {/* Bottom row: Refined filters */}
        <div className="flex flex-wrap items-center gap-3 border-t border-white/[0.06] pt-3">
          {/* Language Filter */}
          <label className="flex items-center gap-2 text-xs text-zinc-400">
            <span>Dil</span>
            <select
              value={languageFilter}
              onChange={(e) => onLanguageFilterChange(e.target.value as LanguageScope)}
              className="rounded-lg border border-white/[0.1] bg-[#12121A] px-2.5 py-1.5 text-xs text-zinc-100 focus:border-[#A855F7] focus:outline-none"
            >
              <option value="all">Tümü</option>
              <option value="tr">Türkçe</option>
              <option value="other">Diğer Diller</option>
            </select>
          </label>

          {/* Category Filter */}
          <label className="flex items-center gap-2 text-xs text-zinc-400">
            <span>Kategori</span>
            <select
              value={categoryFilter}
              onChange={(e) => onCategoryChange(e.target.value)}
              className="rounded-lg border border-white/[0.1] bg-[#12121A] px-2.5 py-1.5 text-xs text-zinc-100 focus:border-[#A855F7] focus:outline-none"
            >
              <option value="all">Tümü</option>
              {availableCategories.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </label>

          {/* Minimum Likes Filter */}
          <label className="flex items-center gap-2 text-xs text-zinc-400">
            <span>Min. Beğeni</span>
            <select
              value={minLikes}
              onChange={(e) => onMinLikesChange(Number(e.target.value) as MinLikesFilter)}
              className="rounded-lg border border-white/[0.1] bg-[#12121A] px-2.5 py-1.5 text-xs text-zinc-100 focus:border-[#A855F7] focus:outline-none"
            >
              {MIN_LIKES_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          {/* Strong relevance toggle */}
          <button
            type="button"
            onClick={() => onStrictRelevanceChange(!strictRelevance)}
            aria-pressed={strictRelevance}
            className={`inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium border transition-colors whitespace-nowrap shrink-0 ${
              strictRelevance
                ? 'border-[#EC4899]/50 bg-[#EC4899]/12 text-white'
                : 'border-white/[0.1] bg-transparent text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <span>Güçlü Alaka Filtresi: {strictRelevance ? 'Açık' : 'Kapalı'}</span>
          </button>

          {hasActiveFilter && (
            <button
              type="button"
              onClick={onResetFilters}
              className="ml-auto text-xs font-medium text-[#38BDF8] hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Filtreleri Sıfırla
            </button>
          )}
        </div>

        {(sortBy === 'likes' || sortBy === 'comments' || minLikes > 0) && (
          <p className="text-xs text-zinc-500">
            Not: Görüntülenme sayıları canlı dizinden doğrulanarak gösterilir; TikTok resmi oEmbed API beğeni ve yorum sayılarını paylaşmadığı için uydurma veri üretilmez ve bu sıralamalarda alaka puanı esas alınır.
          </p>
        )}
        {sortBy === 'views' && metricsAvailableCount === 0 && (
          <p className="text-xs text-zinc-500">
            Bu sonuçlar için herkese açık görüntülenme sayısı dizinde yer almadığından alaka sırası korunur.
          </p>
        )}
      </div>
    </section>
  );
}
