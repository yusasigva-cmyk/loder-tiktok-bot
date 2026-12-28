import { ArrowRight, Link2, Search, X } from 'lucide-react';
import { type FormEvent, type RefObject } from 'react';
import { looksLikeTikTokUrl } from '../utils/format.ts';

const QUICK_TOPICS = [
  'Sadakat',
  'Hayatın gerçekleri',
  'Ağır sözler',
  'Dostluk',
  'Motivasyon',
  'Sabır ve başarı',
];

interface SearchHeroProps {
  query: string;
  onQueryChange: (value: string) => void;
  language: 'tr' | 'all';
  onLanguageChange: (lang: 'tr' | 'all') => void;
  onSubmit: (queryOverride?: string) => void;
  isLoading: boolean;
  hasResults: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
}

export function SearchHero({
  query,
  onQueryChange,
  language,
  onLanguageChange,
  onSubmit,
  isLoading,
  hasResults,
  inputRef,
}: SearchHeroProps) {
  const isDirectUrl = looksLikeTikTokUrl(query);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!query.trim() || isLoading) return;
    onSubmit();
  };

  return (
    <section
      className={`relative overflow-hidden transition-all duration-300 ${
        hasResults ? 'pt-8 pb-6 sm:pt-10 sm:pb-8' : 'pt-14 pb-16 sm:pt-24 sm:pb-24'
      }`}
    >
      {/* Subtle OLED atmospheric neon accent field */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 -z-10 mx-auto h-[420px] max-w-5xl opacity-45"
        style={{
          background:
            'radial-gradient(ellipse 46% 42% at 28% 24%, rgba(168,85,247,0.22), transparent 70%), radial-gradient(ellipse 40% 38% at 72% 28%, rgba(56,189,248,0.18), transparent 70%), radial-gradient(ellipse 35% 32% at 52% 62%, rgba(236,72,153,0.13), transparent 72%)',
        }}
      />

      <div className="mx-auto max-w-4xl px-4 sm:px-6 text-center">
        {!hasResults && (
          <div className="mb-8 sm:mb-10 animate-fade-up">
            <h1
              className="font-display text-3xl sm:text-5xl lg:text-[3.5rem] font-bold tracking-tight text-white leading-[1.1]"
              style={{ textWrap: 'balance' }}
            >
              Kelimenin ötesini anlayan{' '}
              <span className="bg-gradient-to-r from-[#A855F7] via-[#38BDF8] to-[#EC4899] bg-clip-text text-transparent">
                TikTok video keşfi
              </span>
            </h1>
            <p className="mx-auto mt-4 max-w-2xl text-base sm:text-lg text-zinc-400 leading-relaxed">
              Bir kavram, özdeyiş, atasözü veya doğrudan bir TikTok bağlantısı yazın. Yapay zekâ konunun özünü analiz etsin, doğrulanmış gerçek videoları uygulama içinde 9:16 ön izlemeyle getirsin.
            </p>
          </div>
        )}

        {/* Main centered search console */}
        <form onSubmit={handleSubmit} className="relative mx-auto max-w-3xl">
          <div className="group relative rounded-2xl p-[1px] bg-gradient-to-r from-[#A855F7]/50 via-[#38BDF8]/40 to-[#EC4899]/50 transition-all duration-200 focus-within:from-[#A855F7] focus-within:via-[#38BDF8] focus-within:to-[#EC4899] shadow-[0_18px_60px_-24px_rgba(168,85,247,0.35)]">
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-[15px] bg-[#0C0C11] p-2">
              <div className="flex flex-1 items-center gap-3 px-3 py-1.5 min-w-0">
                {isDirectUrl ? (
                  <Link2 className="h-5 w-5 shrink-0 text-[#38BDF8]" />
                ) : (
                  <Search className="h-5 w-5 shrink-0 text-zinc-400 group-focus-within:text-[#A855F7] transition-colors" />
                )}
                <input
                  ref={inputRef}
                  type="text"
                  value={query}
                  onChange={(e) => onQueryChange(e.target.value)}
                  placeholder='Örnek: "Sadakat", "Hayatın gerçekleri" veya TikTok bağlantısı...'
                  aria-label="TikTok konu veya bağlantı araması"
                  className="w-full bg-transparent text-base sm:text-[17px] text-white placeholder:text-zinc-500 focus:outline-none min-w-0"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => {
                      onQueryChange('');
                      inputRef.current?.focus();
                    }}
                    aria-label="Arama metnini temizle"
                    className="rounded-md p-1.5 text-zinc-500 hover:bg-white/[0.06] hover:text-zinc-200 transition-colors shrink-0"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>

              <div className="flex items-center justify-between sm:justify-end gap-2 px-1 sm:px-0 shrink-0">
                {/* Language focus selector */}
                <div
                  role="group"
                  aria-label="İçerik dili odağı"
                  className="flex items-center rounded-lg bg-white/[0.04] p-0.5 border border-white/[0.07]"
                >
                  <button
                    type="button"
                    onClick={() => onLanguageChange('tr')}
                    className={`rounded-md px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors duration-150 ${
                      language === 'tr'
                        ? 'bg-white/[0.14] text-white'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    Türkçe
                  </button>
                  <button
                    type="button"
                    onClick={() => onLanguageChange('all')}
                    className={`rounded-md px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors duration-150 ${
                      language === 'all'
                        ? 'bg-white/[0.14] text-white'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    Tüm Diller
                  </button>
                </div>

                <button
                  type="submit"
                  disabled={!query.trim() || isLoading}
                  className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#A855F7] via-[#7C3AED] to-[#EC4899] px-5 py-2.5 text-sm font-semibold text-white transition-all duration-150 hover:brightness-110 active:scale-[0.98] disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8]"
                >
                  {isLoading ? 'Aranıyor' : isDirectUrl ? 'Doğrula' : 'Ara'}
                  {!isLoading && <ArrowRight className="h-4 w-4" />}
                </button>
              </div>
            </div>
          </div>

          {isDirectUrl && (
            <p className="mt-2.5 text-xs text-[#38BDF8]">
              TikTok video bağlantısı algılandı — resmi oEmbed servisi üzerinden doğrulanıp uygulama içinde ön izleme açılacak.
            </p>
          )}
        </form>

        {/* Quick semantic topic triggers */}
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
          <span className="text-xs text-zinc-500 mr-1">Hızlı keşif:</span>
          {QUICK_TOPICS.map((topic) => (
            <button
              key={topic}
              type="button"
              disabled={isLoading}
              onClick={() => {
                onQueryChange(topic);
                onSubmit(topic);
              }}
              className="rounded-lg border border-white/[0.08] bg-[#0C0C11] px-3 py-1.5 text-xs sm:text-[13px] font-medium text-zinc-300 transition-all duration-150 hover:border-[#A855F7]/50 hover:bg-[#12121A] hover:text-white whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              {topic}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
