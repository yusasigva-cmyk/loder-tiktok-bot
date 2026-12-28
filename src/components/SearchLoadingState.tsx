import { useEffect, useState } from 'react';

const STAGES = [
  'Konunun anlamı, özdeyişler ve eş anlamlı eksenler analiz ediliyor…',
  'Canlı web dizininde gerçek TikTok videoları taranıyor…',
  'Bulunan bağlantılar TikTok resmi oEmbed API ile doğrulanıyor…',
  'Video açıklamaları konu özüyle karşılaştırılıp alaka puanlanıyor…',
];

interface SearchLoadingStateProps {
  query: string;
}

export function SearchLoadingState({ query }: SearchLoadingStateProps) {
  const [stageIndex, setStageIndex] = useState(0);

  useEffect(() => {
    setStageIndex(0);
    const id = window.setInterval(() => {
      setStageIndex((prev) => Math.min(prev + 1, STAGES.length - 1));
    }, 2400);
    return () => window.clearInterval(id);
  }, [query]);

  return (
    <section className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 pb-16">
      <div className="mb-8 flex flex-col items-center justify-center rounded-2xl border border-white/[0.08] bg-[#0C0C11] px-6 py-7 text-center">
        <div className="h-9 w-9 rounded-full border-2 border-white/15 border-t-[#A855F7] border-r-[#38BDF8] border-b-[#EC4899] animate-spin-smooth" />
        <h2 className="mt-4 font-display text-base sm:text-lg font-semibold text-white">
          “{query}” için akıllı keşif çalışıyor
        </h2>
        <p className="mt-1.5 text-sm text-zinc-400 max-w-xl">
          {STAGES[stageIndex]}
        </p>

        {/* Minimal horizontal progress steps */}
        <div className="mt-5 flex items-center gap-2">
          {STAGES.map((_, idx) => (
            <span
              key={idx}
              className={`h-1 rounded-full transition-all duration-300 ${
                idx <= stageIndex
                  ? 'w-10 bg-gradient-to-r from-[#A855F7] via-[#38BDF8] to-[#EC4899]'
                  : 'w-6 bg-white/10'
              }`}
            />
          ))}
        </div>
      </div>

      {/* Matching 9:16 skeleton grid */}
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div
            key={i}
            className="overflow-hidden rounded-2xl border border-white/[0.07] bg-[#0C0C11]"
          >
            <div className="aspect-[9/16] w-full bg-[#111118] animate-shimmer" />
            <div className="p-4 space-y-2.5">
              <div className="h-4 w-2/3 rounded bg-white/[0.07]" />
              <div className="h-3 w-1/2 rounded bg-white/[0.05]" />
              <div className="h-3 w-full rounded bg-white/[0.05]" />
              <div className="h-9 w-full rounded-lg bg-white/[0.06] mt-3" />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
