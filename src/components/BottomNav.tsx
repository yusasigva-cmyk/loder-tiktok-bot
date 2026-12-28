import { Compass, Radio, Star, User, Users } from 'lucide-react';
import type { AppScreen } from '../types.ts';

interface BottomNavProps {
  activeScreen: AppScreen;
  liveFavoriteCount: number;
  favoriteCount: number;
  onSelect: (screen: AppScreen) => void;
}

export function BottomNav({
  activeScreen,
  liveFavoriteCount,
  favoriteCount,
  onSelect,
}: BottomNavProps) {
  const isNavActive = (id: 'feed' | 'users' | 'live' | 'favorites' | 'profile') => {
    if (id === 'feed') return activeScreen === 'feed' || activeScreen === 'search';
    if (id === 'users') return activeScreen === 'users' || activeScreen === 'creator';
    return activeScreen === id;
  };

  const items: Array<{
    id: 'feed' | 'users' | 'live' | 'favorites' | 'profile';
    label: string;
    ariaLabel?: string;
    icon: typeof Compass;
    accent: string;
  }> = [
    { id: 'feed', label: 'Keşfet', icon: Compass, accent: 'text-[#A855F7]' },
    { id: 'users', label: 'Kullanıcılar', icon: Users, accent: 'text-[#38BDF8]' },
    { id: 'live', label: 'LIVE', icon: Radio, accent: 'text-[#EF4444]' },
    {
      id: 'favorites',
      label: 'Favori Yayın',
      ariaLabel: 'Favori Yayınlarım',
      icon: Star,
      accent: 'text-[#FDE047]',
    },
    { id: 'profile', label: 'Profil', icon: User, accent: 'text-[#EC4899]' },
  ];

  return (
    <nav
      aria-label="Ana navigasyon"
      className="fixed bottom-0 inset-x-0 z-40 h-[60px] md:h-[64px] border-t border-white/[0.09] bg-[#050507]/95 backdrop-blur-xl"
    >
      <div className="mx-auto grid h-full max-w-2xl grid-cols-5 items-center px-1 sm:px-3">
        {items.map((item) => {
          const Icon = item.icon;
          const active = isNavActive(item.id);
          const showLiveDot = item.id === 'live' && liveFavoriteCount > 0;
          const showFavCount = item.id === 'favorites' && favoriteCount > 0 && !active;

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelect(item.id)}
              aria-label={item.ariaLabel || item.label}
              aria-current={active ? 'page' : undefined}
              className={`relative flex h-full flex-col items-center justify-center gap-0.5 px-1 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none ${
                active ? 'text-white' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {active && (
                <span
                  aria-hidden="true"
                  className={`absolute top-0 inset-x-4 h-[2px] rounded-b-full ${
                    item.id === 'live'
                      ? 'bg-[#EF4444]'
                      : 'bg-gradient-to-r from-[#A855F7] via-[#38BDF8] to-[#EC4899]'
                  }`}
                />
              )}

              <span className="relative flex items-center justify-center">
                <Icon
                  className={`h-5 w-5 transition-transform duration-150 ${
                    active ? `${item.accent} scale-105` : ''
                  }`}
                />
                {showLiveDot && (
                  <span
                    aria-label={`${liveFavoriteCount} favori yayıncı canlı`}
                    className="absolute -top-0.5 -right-1 flex h-2.5 w-2.5"
                  >
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#EF4444] opacity-80" />
                    <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-[#EF4444] border border-[#050507]" />
                  </span>
                )}
                {showFavCount && (
                  <span className="sr-only">{favoriteCount} favori</span>
                )}
              </span>

              <span
                className={`text-[10px] sm:text-[11px] font-semibold tracking-tight ${
                  active && item.id === 'live' ? 'text-[#FCA5A5]' : ''
                }`}
              >
                {item.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
