import { useState } from 'react';
import {
  BadgeCheck,
  Clock,
  ExternalLink,
  Radio,
  Search,
  Star,
  Trash2,
  UserCheck,
  Users,
} from 'lucide-react';
import type { TikTokLiveStatus, TikTokUserProfile, UserSearchHistoryEntry } from '../types.ts';
import { apiUrl } from '../utils/api.ts';
import { formatCompactNumber, isSafeExternalUrl } from '../utils/format.ts';

interface UsersViewProps {
  query: string;
  onQueryChange: (val: string) => void;
  results: TikTokUserProfile[];
  isLoading: boolean;
  errorMessage: string | null;
  hasSearched: boolean;
  searchHistory: UserSearchHistoryEntry[];
  favoriteCreatorHandles: Set<string>;
  onSearch: (queryOverride?: string) => void;
  onOpenProfile: (handle: string, initialProfile?: TikTokUserProfile) => void;
  onToggleFavoriteCreator: (profile: TikTokUserProfile) => void;
  onEnterLive: (live: TikTokLiveStatus, nickname?: string) => void;
  onRemoveHistory: (id: string) => void;
  onClearHistory: () => void;
}

const SUGGESTED_HANDLES = ['@tiktok', '@tuztanesi_', '@efsane.sozlerrr', '@trt'];

export function UsersView({
  query,
  onQueryChange,
  results,
  isLoading,
  errorMessage,
  hasSearched,
  searchHistory,
  favoriteCreatorHandles,
  onSearch,
  onOpenProfile,
  onToggleFavoriteCreator,
  onEnterLive,
  onRemoveHistory,
  onClearHistory,
}: UsersViewProps) {
  const [avatarErrors, setAvatarErrors] = useState<Set<string>>(new Set());

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSearch();
  };

  const markAvatarError = (handle: string) => {
    setAvatarErrors((prev) => {
      if (prev.has(handle)) return prev;
      const next = new Set(prev);
      next.add(handle);
      return next;
    });
  };

  return (
    <main className="min-h-screen bg-[#050507] pt-20 pb-28">
      <div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8">
        {/* Heading & Search bar */}
        <div className="border-b border-white/[0.08] pb-6">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-[#38BDF8]/25 to-[#A855F7]/25 border border-[#38BDF8]/30">
              <Users className="h-4.5 w-4.5 text-[#38BDF8]" />
            </div>
            <div>
              <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-white">
                TikTok Kullanıcı Arama
              </h1>
              <p className="text-xs sm:text-sm text-zinc-400">
                Gerçek TikTok hesaplarını @kullaniciadi ile bulun, profil videolarını ve canlı yayın durumunu inceleyin.
              </p>
            </div>
          </div>

          <form onSubmit={handleSubmit} className="mt-5 flex flex-col sm:flex-row gap-2.5">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-zinc-400" />
              <input
                type="text"
                value={query}
                onChange={(e) => onQueryChange(e.target.value)}
                placeholder="@kullaniciadi veya hesap adı yazın…"
                aria-label="TikTok kullanıcı adı ara"
                className="w-full rounded-xl border border-white/[0.12] bg-[#0C0C11] py-3 pl-10 pr-4 text-sm text-white placeholder-zinc-500 focus:border-[#38BDF8] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]/20 transition-colors"
              />
            </div>
            <button
              type="submit"
              disabled={isLoading || query.trim().length < 2}
              className="rounded-xl bg-gradient-to-r from-[#38BDF8] via-[#818CF8] to-[#A855F7] px-6 py-3 text-sm font-semibold text-white hover:opacity-95 disabled:opacity-45 transition-opacity whitespace-nowrap shrink-0"
            >
              {isLoading ? 'Aranıyor…' : 'Kullanıcı Ara'}
            </button>
          </form>

          {/* Suggested quick checks */}
          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
            <span className="text-zinc-500">Örnek:</span>
            {SUGGESTED_HANDLES.map((h) => (
              <button
                key={h}
                type="button"
                onClick={() => {
                  onQueryChange(h);
                  onSearch(h);
                }}
                className="rounded-lg border border-white/[0.09] bg-white/[0.03] px-2.5 py-1 text-zinc-300 hover:border-[#38BDF8]/50 hover:text-white transition-colors"
              >
                {h}
              </button>
            ))}
          </div>
        </div>

        {/* Search History */}
        {searchHistory.length > 0 && (
          <section className="mt-5" aria-label="Kullanıcı arama geçmişi">
            <div className="flex items-center justify-between mb-2.5">
              <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-400">
                <Clock className="h-3.5 w-3.5" />
                <span>Son Aranan Kullanıcılar</span>
              </div>
              <button
                type="button"
                onClick={onClearHistory}
                className="text-[11px] text-zinc-500 hover:text-[#F472B6] transition-colors"
              >
                Tümünü Temizle
              </button>
            </div>
            <div className="flex flex-wrap gap-2">
              {searchHistory.map((item) => (
                <div
                  key={item.id}
                  className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#0C0C11] pl-2 pr-1 py-1 text-xs text-zinc-300"
                >
                  <button
                    type="button"
                    onClick={() => onOpenProfile(item.handle)}
                    className="inline-flex items-center gap-1.5 hover:text-white transition-colors"
                  >
                    {item.avatarProxyUrl ? (
                      <img
                        src={apiUrl(item.avatarProxyUrl)}
                        alt=""
                        referrerPolicy="no-referrer"
                        className="h-4 w-4 rounded-full object-cover"
                      />
                    ) : null}
                    <span>@{item.handle}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onRemoveHistory(item.id)}
                    aria-label={`@${item.handle} geçmişten kaldır`}
                    className="p-1 text-zinc-500 hover:text-[#F472B6]"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Results */}
        <section className="mt-7">
          {isLoading ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {Array.from({ length: 4 }).map((_, i) => (
                <div
                  key={i}
                  className="rounded-2xl border border-white/[0.07] bg-[#0C0C11] p-5 animate-pulse"
                >
                  <div className="flex items-center gap-3.5">
                    <div className="h-14 w-14 rounded-full bg-white/[0.08]" />
                    <div className="flex-1 space-y-2">
                      <div className="h-4 w-36 rounded bg-white/[0.08]" />
                      <div className="h-3 w-24 rounded bg-white/[0.06]" />
                    </div>
                  </div>
                  <div className="mt-4 h-3 w-3/4 rounded bg-white/[0.05]" />
                  <div className="mt-4 flex gap-2">
                    <div className="h-9 flex-1 rounded-xl bg-white/[0.07]" />
                    <div className="h-9 w-28 rounded-xl bg-white/[0.06]" />
                  </div>
                </div>
              ))}
            </div>
          ) : errorMessage ? (
            <div className="rounded-2xl border border-[#EC4899]/35 bg-[#0C0C11] p-8 text-center">
              <p className="font-display text-base font-semibold text-white">{errorMessage}</p>
              <button
                type="button"
                onClick={() => onSearch()}
                className="mt-4 rounded-xl bg-white/[0.08] px-4 py-2 text-xs font-semibold text-white hover:bg-white/[0.15]"
              >
                Tekrar Dene
              </button>
            </div>
          ) : hasSearched && results.length === 0 ? (
            <div className="rounded-2xl border border-white/[0.08] bg-[#0C0C11] p-10 text-center">
              <UserCheck className="mx-auto h-8 w-8 text-zinc-500" />
              <p className="mt-3 font-display text-base font-semibold text-white">
                Eşleşen gerçek TikTok hesabı bulunamadı
              </p>
              <p className="mt-1.5 text-sm text-zinc-400">
                Kullanıcı adını tam ve doğru yazdığınızdan emin olun (örn: @kullaniciadi) veya gizli hesap olmadığını kontrol edin.
              </p>
            </div>
          ) : !hasSearched ? (
            <div className="rounded-2xl border border-white/[0.07] bg-[#0C0C11] p-10 text-center">
              <Search className="mx-auto h-8 w-8 text-[#38BDF8]/80" />
              <h2 className="mt-3 font-display text-lg font-semibold text-white">
                İstediğiniz TikTok hesabını hemen keşfedin
              </h2>
              <p className="mt-1.5 mx-auto max-w-md text-sm text-zinc-400 leading-relaxed">
                Yukarıya bir kullanıcı adı (@kullaniciadi) veya konu yazarak gerçek profilleri, takipçi sayılarını, herkese açık videoları ve aktif canlı yayın durumunu görüntüleyin.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {results.map((profile) => {
                const isFav = favoriteCreatorHandles.has(profile.handle.toLowerCase());
                const safeProfileUrl = isSafeExternalUrl(profile.profileUrl)
                  ? profile.profileUrl
                  : '#';
                const showImg = profile.avatarProxyUrl && !avatarErrors.has(profile.handle);

                return (
                  <article
                    key={profile.handle}
                    className={`rounded-2xl border bg-[#0C0C11] p-5 transition-colors ${
                      profile.isLive
                        ? 'border-[#EF4444]/45 shadow-[0_0_24px_rgba(239,68,68,0.12)]'
                        : 'border-white/[0.08] hover:border-white/[0.16]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <button
                        type="button"
                        onClick={() => onOpenProfile(profile.handle, profile)}
                        className="flex items-center gap-3.5 min-w-0 text-left group"
                      >
                        <div className="relative shrink-0">
                          {showImg ? (
                            <img
                              src={apiUrl(profile.avatarProxyUrl || '') || undefined}
                              alt={profile.nickname}
                              referrerPolicy="no-referrer"
                              onError={() => markAvatarError(profile.handle)}
                              className={`h-14 w-14 rounded-full object-cover ${
                                profile.isLive
                                  ? 'ring-2 ring-[#EF4444] ring-offset-2 ring-offset-[#0C0C11]'
                                  : 'border border-white/15'
                              }`}
                            />
                          ) : (
                            <div
                              className={`flex h-14 w-14 items-center justify-center rounded-full bg-gradient-to-br from-[#38BDF8] to-[#A855F7] text-base font-bold text-white uppercase ${
                                profile.isLive ? 'ring-2 ring-[#EF4444] ring-offset-2 ring-offset-[#0C0C11]' : ''
                              }`}
                            >
                              {profile.handle.slice(0, 2)}
                            </div>
                          )}
                          {profile.isLive && (
                            <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 inline-flex items-center gap-1 rounded bg-[#EF4444] px-1.5 py-[1px] text-[9px] font-bold tracking-wider text-white uppercase shadow">
                              <span className="h-1.5 w-1.5 rounded-full bg-white animate-pulse" />
                              LIVE
                            </span>
                          )}
                        </div>

                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <h2 className="font-display text-base font-bold text-white truncate group-hover:text-[#38BDF8] transition-colors">
                              {profile.nickname}
                            </h2>
                            {profile.verified && (
                              <BadgeCheck className="h-4 w-4 text-[#38BDF8] shrink-0" />
                            )}
                          </div>
                          <p className="text-xs font-mono-tabular text-zinc-400 truncate">
                            @{profile.handle}
                          </p>
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => onToggleFavoriteCreator(profile)}
                        aria-label={isFav ? 'Favori yayıncılardan çıkar' : 'Favori yayıncılara ekle'}
                        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border transition-colors ${
                          isFav
                            ? 'border-[#FDE047]/60 bg-[#FDE047]/15 text-[#FDE047]'
                            : 'border-white/[0.1] bg-white/[0.03] text-zinc-400 hover:text-white hover:border-white/[0.25]'
                        }`}
                      >
                        <Star className={`h-4 w-4 ${isFav ? 'fill-current' : ''}`} />
                      </button>
                    </div>

                    {profile.bio && (
                      <p className="mt-3 text-xs text-zinc-300 line-clamp-2 leading-relaxed">
                        {profile.bio}
                      </p>
                    )}

                    {/* Real metrics */}
                    <div className="mt-3.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono-tabular text-zinc-400">
                      {profile.followerCount !== null && (
                        <span>
                          <strong className="text-white">
                            {formatCompactNumber(profile.followerCount)}
                          </strong>{' '}
                          takipçi
                        </span>
                      )}
                      {profile.followingCount !== null && (
                        <span>
                          <strong className="text-white">
                            {formatCompactNumber(profile.followingCount)}
                          </strong>{' '}
                          takip
                        </span>
                      )}
                      {profile.heartCount !== null && (
                        <span>
                          <strong className="text-white">
                            {formatCompactNumber(profile.heartCount)}
                          </strong>{' '}
                          beğeni
                        </span>
                      )}
                      {profile.videoCount !== null && (
                        <span>
                          <strong className="text-white">
                            {formatCompactNumber(profile.videoCount)}
                          </strong>{' '}
                          video
                        </span>
                      )}
                    </div>

                    {/* Actions */}
                    <div className="mt-4 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onOpenProfile(profile.handle, profile)}
                        className="flex-1 min-w-[120px] rounded-xl border border-white/[0.12] bg-white/[0.06] px-3.5 py-2 text-xs font-semibold text-white hover:border-[#38BDF8]/60 hover:bg-[#38BDF8]/15 transition-colors"
                      >
                        Profili ve Videoları Aç
                      </button>

                      {profile.isLive && profile.liveStatus && (
                        <button
                          type="button"
                          onClick={() => onEnterLive(profile.liveStatus!, profile.nickname)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-[#EF4444] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#DC2626] transition-colors whitespace-nowrap shrink-0"
                        >
                          <Radio className="h-3.5 w-3.5 animate-pulse" />
                          Yayını İzle
                        </button>
                      )}

                      <a
                        href={safeProfileUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label="TikTok profilini aç"
                        className="inline-flex h-8.5 w-8.5 items-center justify-center rounded-xl border border-white/[0.1] text-zinc-300 hover:text-white hover:border-white/[0.25] transition-colors shrink-0"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
