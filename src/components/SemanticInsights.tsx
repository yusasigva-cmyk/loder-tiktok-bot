import { useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import type { SearchResponsePayload } from '../types.ts';

interface SemanticInsightsProps {
  expansion: SearchResponsePayload['expansion'];
  stats: SearchResponsePayload['stats'];
  dataNotice: string;
  onSelectQuery: (q: string) => void;
}

export function SemanticInsights({
  expansion,
  stats,
  dataNotice,
  onSelectQuery,
}: SemanticInsightsProps) {
  const [expanded, setExpanded] = useState(false);

  return (
    <section className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 mb-6">
      <div className="border-b border-white/[0.08] pb-5">
        <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
          <div className="max-w-3xl">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-zinc-400">
              <span className="font-medium text-[#A855F7]">Anlamsal Analiz</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono-tabular text-zinc-300">
                {stats.verifiedCount} doğrulandı
              </span>
              {stats.duplicatesRemoved > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-tabular">
                    {stats.duplicatesRemoved} tekrar elendi
                  </span>
                </>
              )}
              {stats.filteredOutCount > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-tabular">
                    {stats.filteredOutCount} alakasız elendi
                  </span>
                </>
              )}
            </div>

            <p className="mt-2 text-sm sm:text-[15px] leading-relaxed text-zinc-200">
              {expansion.coreMeaning}
            </p>
          </div>

          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="inline-flex items-center gap-1.5 self-start rounded-lg px-3 py-1.5 text-xs font-medium text-zinc-300 border border-white/[0.09] hover:border-white/[0.2] hover:text-white transition-colors whitespace-nowrap shrink-0"
          >
            {expanded ? 'Detayları Gizle' : 'Anlam Haritasını Göster'}
            {expanded ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </button>
        </div>

        {/* Interactive hashtag triggers */}
        {expansion.hashtags.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <span className="text-xs text-zinc-500 mr-1">Etiketler:</span>
            {expansion.hashtags.map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() => onSelectQuery(tag.replace(/^#/, ''))}
                className="rounded-md bg-white/[0.04] px-2.5 py-1 text-xs font-medium text-[#38BDF8] hover:bg-[#38BDF8]/12 hover:text-white transition-colors whitespace-nowrap shrink-0"
              >
                {tag}
              </button>
            ))}
          </div>
        )}

        {expanded && (
          <div className="mt-5 grid grid-cols-1 gap-5 border-t border-white/[0.06] pt-4 md:grid-cols-2 animate-fade-up">
            {expansion.relatedConcepts.length > 0 && (
              <div>
                <h3 className="text-xs font-semibold text-zinc-300 mb-2">
                  Benzer Özdeyiş ve Alt Temalar
                </h3>
                <div className="flex flex-wrap gap-2">
                  {expansion.relatedConcepts.map((concept) => (
                    <button
                      key={concept}
                      type="button"
                      onClick={() => onSelectQuery(concept)}
                      className="rounded-md border border-white/[0.08] px-2.5 py-1 text-xs text-zinc-300 hover:border-[#EC4899]/50 hover:text-white transition-colors text-left"
                    >
                      {concept}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {expansion.synonyms.length > 0 && (
              <div>
                <h3 className="text-xs font-semibold text-zinc-300 mb-2">
                  Eş Anlamlı ve Yakın İfadeler
                </h3>
                <div className="flex flex-wrap gap-2">
                  {expansion.synonyms.map((syn) => (
                    <button
                      key={syn}
                      type="button"
                      onClick={() => onSelectQuery(syn)}
                      className="rounded-md border border-white/[0.08] px-2.5 py-1 text-xs text-zinc-300 hover:border-[#A855F7]/50 hover:text-white transition-colors text-left"
                    >
                      {syn}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        <p className="mt-3 text-xs text-zinc-500">{dataNotice}</p>
      </div>
    </section>
  );
}
