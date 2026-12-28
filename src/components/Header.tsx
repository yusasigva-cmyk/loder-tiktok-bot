import { Search } from 'lucide-react';

export type AppView = 'discover' | 'saved' | 'history';

interface HeaderProps {
  activeView: AppView;
  onSelectView: (view: AppView) => void;
  onFocusSearch: () => void;
  savedCount: number;
  historyCount: number;
}

export function Header({
  activeView,
  onSelectView,
  onFocusSearch,
  savedCount,
  historyCount,
}: HeaderProps) {
  return (
    <header className="sticky top-0 z-40 border-b border-white/[0.07] bg-[#050507]/85 backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
        {/* Zone 1: Brand wordmark */}
        <button
          type="button"
          onClick={() => {
            onSelectView('discover');
            onFocusSearch();
          }}
          className="font-display text-base sm:text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A855F7] rounded-md px-1"
        >
          TikTok Smart Search
        </button>

        {/* Zone 2: Clean single-line text nav links */}
        <nav
          aria-label="Ana navigasyon"
          className="flex items-center gap-5 sm:gap-7 text-sm font-medium"
        >
          <button
            type="button"
            onClick={() => onSelectView('discover')}
            className={`relative py-1 whitespace-nowrap shrink-0 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A855F7] rounded-sm ${
              activeView === 'discover'
                ? 'text-white'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Keşfet
            {activeView === 'discover' && (
              <span className="absolute inset-x-0 -bottom-[19px] h-[2px] bg-gradient-to-r from-[#A855F7] via-[#38BDF8] to-[#EC4899]" />
            )}
          </button>

          <button
            type="button"
            onClick={() => onSelectView('saved')}
            className={`relative py-1 whitespace-nowrap shrink-0 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A855F7] rounded-sm ${
              activeView === 'saved'
                ? 'text-white'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Kaydedilenler{savedCount > 0 ? ` (${savedCount})` : ''}
            {activeView === 'saved' && (
              <span className="absolute inset-x-0 -bottom-[19px] h-[2px] bg-gradient-to-r from-[#A855F7] via-[#38BDF8] to-[#EC4899]" />
            )}
          </button>

          <button
            type="button"
            onClick={() => onSelectView('history')}
            className={`relative py-1 whitespace-nowrap shrink-0 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A855F7] rounded-sm ${
              activeView === 'history'
                ? 'text-white'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Geçmiş{historyCount > 0 ? ` (${historyCount})` : ''}
            {activeView === 'history' && (
              <span className="absolute inset-x-0 -bottom-[19px] h-[2px] bg-gradient-to-r from-[#A855F7] via-[#38BDF8] to-[#EC4899]" />
            )}
          </button>
        </nav>

        {/* Zone 3: Single primary action */}
        <button
          type="button"
          onClick={() => {
            onSelectView('discover');
            onFocusSearch();
          }}
          className="hidden sm:inline-flex items-center gap-2 rounded-lg bg-white/[0.08] px-4 py-2 text-sm font-medium text-white border border-white/[0.12] hover:bg-white/[0.13] hover:border-[#A855F7]/50 transition-all duration-150 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A855F7]"
        >
          <Search className="h-4 w-4 text-[#38BDF8]" />
          Yeni Arama
        </button>
      </div>
    </header>
  );
}
