import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ExternalLink,
  Eye,
  Radio,
  RefreshCw,
  Search,
  ShieldAlert,
  Star,
  Swords,
  UserCheck,
} from 'lucide-react';
import type { FavoriteCreator, TikTokLiveStatus } from '../types.ts';
import { apiUrl } from '../utils/api.ts';
import { formatCompactNumber, formatTurkishDate, isSafeExternalUrl } from '../utils/format.ts';
import { ModerationPanel } from './ModerationPanel.tsx';

type LiveFilter = 'all' | 'tr' | 'pk' | 'popular' | 'newest';

const PK_TITLE_RE = /\b(pk|battle|düello|duello|vs|karşılaşma|karsilasma|maç|mac)\b/i;

interface LiveViewProps {
  favoriteCreators: FavoriteCreator[];
  favoriteCreatorHandles: Set<string>;
  onEnterLive: (live: TikTokLiveStatus, nickname?: string) => void;
  onOpenProfile: (handle: string) => void;
  onToggleFavoriteFromLive: (live: TikTokLiveStatus) => void;
}

export function LiveView({
  favoriteCreators,
  favoriteCreatorHandles,
  onEnterLive,
  onOpenProfile,
  onToggleFavoriteFromLive,
}: LiveViewProps) {
  const [filter, setFilter] = useState<LiveFilter>('all');
  const [liveNow, setLiveNow] = useState<TikTokLiveStatus[]>([]);
  const [recentlyChecked, setRecentlyChecked] = useState<TikTokLiveStatus[]>([]);
  const [checkedCount, setCheckedCount] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Instant @handle live checker
  const [checkHandle, setCheckHandle] = useState('');
  const [checkingOne, setCheckingOne] = useState(false);
  const [checkedResult, setCheckedResult] = useState<TikTokLiveStatus | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [showModerator, setShowModerator] = useState(false);
  const [modToast, setModToast] = useState<string | null>(null);

  const favHandles = useMemo(
    () => favoriteCreators.map((c) => c.handle),
    [favoriteCreators]
  );

  const discover = useCallback(async (lang: 'tr' | 'all') => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch(apiUrl('/api/live/discover'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          language: lang,
          favoriteHandles: favHandles,
        }),
      });
      const data = (await res.json()) as {
        liveNow?: TikTokLiveStatus[];
        recentlyChecked?: TikTokLiveStatus[];
        checkedCount?: number;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || 'Canlı yayınlar taranamadı.');
      setLiveNow(data.liveNow ?? []);
      setRecentlyChecked(data.recentlyChecked ?? []);
      setCheckedCount(data.checkedCount ?? 0);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Canlı yayın taraması başarısız.');
    } finally {
      setIsLoading(false);
    }
  }, [favHandles]);

  useEffect(() => {
    void discover(filter === 'tr' ? 'tr' : 'all');
  }, [discover, filter]);

  const handleCheckSingle = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = checkHandle.trim().replace(/^@/, '');
    if (!clean) return;

    setCheckingOne(true);
    setCheckError(null);
    setCheckedResult(null);
    try {
      const res = await fetch(apiUrl(`/api/live/status/${encodeURIComponent(clean)}`));
      const data = (await res.json()) as { status?: TikTokLiveStatus; error?: string };
      if (!res.ok || !data.status) {
        throw new Error(data.error || 'Canlı yayın durumu kontrol edilemedi.');
      }
      setCheckedResult(data.status);
    } catch (err) {
      setCheckError(err instanceof Error ? err.message : 'Kontrol sırasında hata oluştu.');
    } finally {
      setCheckingOne(false);
    }
  };

  const filterCounts = useMemo(() => {
    const tr = liveNow.filter((s) => s.languageHint === 'tr').length;
    const pk = liveNow.filter((s) => PK_TITLE_RE.test(s.title || '')).length;
    const withViewers = liveNow.filter((s) => s.viewerCount !== null).length;
    return { all: liveNow.length, tr, pk, popular: withViewers, newest: liveNow.length };
  }, [liveNow]);

  const filteredLive = useMemo(() => {
    let list = [...liveNow];
    if (filter === 'tr') {
      list = list.filter((s) => s.languageHint === 'tr');
    } else if (filter === 'pk') {
      list = list.filter((s) => PK_TITLE_RE.test(s.title || ''));
    } else if (filter === 'popular') {
      list.sort((a, b) => (b.viewerCount ?? -1) - (a.viewerCount ?? -1));
    } else if (filter === 'newest') {
      const ms = (s: TikTokLiveStatus) => (s.startedAt ? new Date(s.startedAt).getTime() : 0);
      list.sort((a, b) => ms(b) - ms(a));
    }
    return list;
  }, [liveNow, filter]);

  return (
    <main className="min-h-screen bg-[#050507] pt-20 pb-28">
      <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
        {/* Header */}
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between border-b border-white/[0.08] pb-5">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#EF4444]/18 border border-[#EF4444]/40 shrink-0">
              <Radio className="h-5 w-5 text-[#EF4444]" />
            </div>
            <div>
              <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-white">
                TikTok LIVE Keşfet
              </h1>
              <p className="mt-0.5 text-xs sm:text-sm text-zinc-400">
                Gerçek zamanlı TikTok canlı yayın durumu kontrolü. Sahte yayın veya tahmini izleyici sayısı gösterilmez.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowModerator((v) => !v)}
              className={`inline-flex items-center justify-center gap-2 rounded-xl border px-4 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                showModerator
                  ? 'border-[#A855F7]/60 bg-[#A855F7]/20 text-white'
                  : 'border-white/[0.12] bg-[#0C0C11] text-zinc-200 hover:border-[#A855F7]/50'
              }`}
            >
              <ShieldAlert className="h-3.5 w-3.5 text-[#A855F7]" />
              AI Moderatör
            </button>
            <button
              type="button"
              disabled={isLoading}
              onClick={() => void discover(filter === 'tr' ? 'tr' : 'all')}
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-white/[0.12] bg-[#0C0C11] px-4 py-2 text-xs font-semibold text-white hover:border-[#EF4444]/50 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              Durumları Yenile
            </button>
          </div>
        </div>

        {showModerator && (
          <div className="mt-5">
            <ModerationPanel
              compact
              onClose={() => setShowModerator(false)}
              onToast={(msg) => {
                setModToast(msg);
                window.setTimeout(() => setModToast(null), 2600);
              }}
            />
            {modToast && (
              <p className="mt-2 text-xs text-emerald-300 text-right">{modToast}</p>
            )}
          </div>
        )}

        {/* Instant @handle LIVE check */}
        <section className="mt-5 rounded-2xl border border-white/[0.08] bg-[#0C0C11] p-4 sm:p-5">
          <p className="text-xs font-semibold text-zinc-300 mb-2.5">
            Anlık @kullaniciadi Canlı Yayın Kontrolü
          </p>
          <form onSubmit={handleCheckSingle} className="flex flex-col sm:flex-row gap-2.5">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-zinc-400" />
              <input
                type="text"
                value={checkHandle}
                onChange={(e) => setCheckHandle(e.target.value)}
                placeholder="@kullaniciadi yazıp canlı olup olmadığını anında kontrol edin…"
                aria-label="Canlı yayın kontrolü için kullanıcı adı"
                className="w-full rounded-xl border border-white/[0.12] bg-[#13131B] py-2.5 pl-10 pr-4 text-sm text-white placeholder-zinc-500 focus:border-[#EF4444] focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={checkingOne || checkHandle.trim().length < 2}
              className="rounded-xl bg-[#EF4444] px-5 py-2.5 text-xs sm:text-sm font-semibold text-white hover:bg-[#DC2626] disabled:opacity-45 transition-colors whitespace-nowrap shrink-0"
            >
              {checkingOne ? 'Kontrol ediliyor…' : 'Canlı mı? Kontrol Et'}
            </button>
          </form>

          {checkError && (
            <p className="mt-3 text-xs text-[#F472B6]">{checkError}</p>
          )}

          {checkedResult && (
            <div
              className={`mt-3.5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between rounded-xl border p-3.5 ${
                checkedResult.isLive
                  ? 'border-[#EF4444]/50 bg-[#EF4444]/10'
                  : 'border-white/[0.08] bg-white/[0.03]'
              }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                {checkedResult.avatarProxyUrl ? (
                  <img
                    src={apiUrl(checkedResult.avatarProxyUrl)}
                    alt={checkedResult.nickname}
                    referrerPolicy="no-referrer"
                    className={`h-11 w-11 rounded-full object-cover ${
                      checkedResult.isLive ? 'ring-2 ring-[#EF4444]' : 'border border-white/15'
                    }`}
                  />
                ) : (
                  <div className="flex h-11 w-11 items-center justify-center rounded-full bg-white/[0.08] text-xs font-bold text-white uppercase">
                    {checkedResult.handle.slice(0, 2)}
                  </div>
                )}
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-display text-sm font-bold text-white truncate">
                      @{checkedResult.handle}
                    </span>
                    {checkedResult.isLive ? (
                      <>
                        <span className="inline-flex items-center gap-1 rounded bg-[#EF4444] px-1.5 py-[1px] text-[10px] font-bold text-white uppercase">
                          <span className="h-1.5 w-1.5 rounded-full bg-white animate-pulse" />
                          LIVE
                        </span>
                        {checkedResult.viewerCount !== null && (
                          <span className="inline-flex items-center gap-1 rounded bg-black/60 border border-white/10 px-1.5 py-[1px] text-[10px] font-mono-tabular font-semibold text-white">
                            <Eye className="h-3 w-3 text-[#FCA5A5]" />
                            {formatCompactNumber(checkedResult.viewerCount)}
                          </span>
                        )}
                      </>
                    ) : checkedResult.errorCode === 'stream_restricted' ? (
                      <span className="rounded bg-amber-500/15 border border-amber-500/35 px-1.5 py-[1px] text-[10px] font-medium text-amber-200">
                        Erişim Kısıtı
                      </span>
                    ) : checkedResult.errorCode === 'network_error' ? (
                      <span className="rounded bg-amber-500/15 border border-amber-500/35 px-1.5 py-[1px] text-[10px] font-medium text-amber-200">
                        Doğrulanamadı
                      </span>
                    ) : (
                      <span className="rounded bg-white/[0.08] px-1.5 py-[1px] text-[10px] font-medium text-zinc-400">
                        Çevrimdışı
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-zinc-400 truncate mt-0.5">
                    {checkedResult.isLive
                      ? checkedResult.title || 'Aktif canlı yayın'
                      : checkedResult.statusNote}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => onOpenProfile(checkedResult.handle)}
                  className="rounded-lg border border-white/[0.12] px-3 py-1.5 text-xs font-medium text-zinc-200 hover:text-white"
                >
                  Profil
                </button>
                {checkedResult.isLive ? (
                  <button
                    type="button"
                    onClick={() => onEnterLive(checkedResult, checkedResult.nickname)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#EF4444] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#DC2626]"
                  >
                    <Radio className="h-3.5 w-3.5 animate-pulse" />
                    Yayını İzle
                  </button>
                ) : (
                  <a
                    href={isSafeExternalUrl(checkedResult.liveUrl) ? checkedResult.liveUrl : '#'}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg border border-white/[0.12] px-3 py-1.5 text-xs text-zinc-300 hover:text-white"
                  >
                    TikTok
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            </div>
          )}
        </section>

        {/* Filters */}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            {(
              [
                { id: 'all', label: 'Tümü', count: filterCounts.all },
                { id: 'tr', label: 'Türkçe', count: filterCounts.tr },
                { id: 'pk', label: 'PK', count: filterCounts.pk },
                { id: 'popular', label: 'Popüler', count: filterCounts.popular },
                { id: 'newest', label: 'Yeni Başlayanlar', count: filterCounts.newest },
              ] as Array<{ id: LiveFilter; label: string; count: number }>
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setFilter(f.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                  filter === f.id
                    ? f.id === 'pk'
                      ? 'bg-[#EC4899]/25 text-white border border-[#EC4899]/60'
                      : 'bg-[#EF4444]/25 text-white border border-[#EF4444]/60'
                    : 'text-zinc-400 border border-white/[0.08] hover:text-white hover:bg-white/[0.05]'
                }`}
              >
                {f.id === 'pk' && <Swords className="h-3.5 w-3.5 text-[#F472B6]" />}
                <span>{f.label}</span>
                <span className="rounded bg-white/[0.09] px-1.5 py-[1px] text-[10px] font-mono-tabular text-zinc-200">
                  {f.count}
                </span>
              </button>
            ))}
          </div>

          {checkedCount > 0 && (
            <span className="text-[11px] font-mono-tabular text-zinc-500">
              {checkedCount} hesap canlı kontrol edildi · {filteredLive.length} aktif yayın
              {filterCounts.pk > 0 ? ` · ${filterCounts.pk} PK başlıklı` : ''}
            </span>
          )}
        </div>

        {/* Active Live Streams */}
        <section className="mt-5">
          {isLoading ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: 3 }).map((_, i) => (
                <div
                  key={i}
                  className="aspect-[4/5] rounded-2xl border border-white/[0.07] bg-[#0C0C11] animate-pulse"
                />
              ))}
            </div>
          ) : errorMsg ? (
            <div className="rounded-2xl border border-[#EC4899]/35 bg-[#0C0C11] p-8 text-center">
              <p className="font-display text-base font-semibold text-white">{errorMsg}</p>
            </div>
          ) : filteredLive.length === 0 ? (
            <div className="rounded-2xl border border-white/[0.08] bg-[#0C0C11] p-10 text-center">
              <Radio className="mx-auto h-9 w-9 text-zinc-500" />
              <h2 className="mt-3 font-display text-lg font-semibold text-white">
                Şu anda aktif doğrulanan canlı yayın bulunamadı
              </h2>
              <p className="mt-1.5 mx-auto max-w-lg text-sm text-zinc-400 leading-relaxed">
                TikTok canlı yayın durumu yalnızca herkese açık hesaplar için anlık sorgulanır. İzlemek istediğiniz yayıncının kullanıcı adını yukarıdaki kontrol kutusuna yazabilir veya Favori Yayıncılar listenize ekleyebilirsiniz.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {filteredLive.map((live) => {
                const isFav = favoriteCreatorHandles.has(live.handle.toLowerCase());
                return (
                  <article
                    key={live.handle}
                    className="group relative overflow-hidden rounded-2xl border border-[#EF4444]/40 bg-[#0C0C11]"
                  >
                    <button
                      type="button"
                      onClick={() => onEnterLive(live, live.nickname)}
                      className="relative aspect-[4/5] w-full overflow-hidden bg-black block text-left"
                    >
                      {live.coverProxyUrl || live.avatarProxyUrl ? (
                        <img
                          src={apiUrl(live.coverProxyUrl || live.avatarProxyUrl || '') || undefined}
                          alt={live.title || live.handle}
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover group-hover:scale-105 transition-transform duration-300"
                        />
                      ) : (
                        <div className="flex h-full items-center justify-center bg-gradient-to-br from-[#1F0B10] to-[#0B0B14]" />
                      )}

                      <div className="absolute inset-0 bg-gradient-to-t from-black/95 via-black/35 to-black/30" />

                      {/* LIVE badge + Viewer count + Honest stream availability */}
                      <div className="absolute top-3 left-3 flex flex-wrap items-center gap-1.5 max-w-[80%]">
                        <span className="inline-flex items-center gap-1.5 rounded bg-[#EF4444] px-2 py-1 text-[10px] font-bold tracking-wider text-white uppercase shadow-lg">
                          <span className="h-1.5 w-1.5 rounded-full bg-white animate-pulse" />
                          LIVE
                        </span>
                        {live.viewerCount !== null && (
                          <span className="inline-flex items-center gap-1 rounded bg-black/65 px-2 py-1 text-[10px] font-mono-tabular font-semibold text-white backdrop-blur-sm">
                            <Eye className="h-3 w-3 text-[#FCA5A5]" />
                            {formatCompactNumber(live.viewerCount)}
                          </span>
                        )}
                        {live.streamAvailable ? (
                          <span className="rounded bg-black/65 border border-[#38BDF8]/40 px-1.5 py-1 text-[10px] font-mono-tabular font-semibold text-[#7DD3FC] backdrop-blur-sm uppercase">
                            {live.streamFormat}
                          </span>
                        ) : (
                          <span className="rounded bg-black/65 border border-white/15 px-1.5 py-1 text-[10px] font-medium text-zinc-300 backdrop-blur-sm">
                            TikTok
                          </span>
                        )}
                      </div>

                      <div className="absolute inset-x-0 bottom-0 p-4">
                        <div className="flex items-center gap-2.5">
                          {live.avatarProxyUrl && (
                            <img
                              src={apiUrl(live.avatarProxyUrl)}
                              alt={live.nickname}
                              referrerPolicy="no-referrer"
                              className="h-9 w-9 rounded-full object-cover ring-2 ring-[#EF4444]"
                            />
                          )}
                          <div className="min-w-0">
                            <p className="font-display text-sm font-bold text-white truncate">
                              @{live.handle}
                            </p>
                            {live.startedAt && (
                              <p className="text-[10px] font-mono-tabular text-zinc-300">
                                Başlangıç: {formatTurkishDate(live.startedAt)}
                              </p>
                            )}
                          </div>
                        </div>
                        {live.title && (
                          <p className="mt-2 text-xs text-zinc-200 line-clamp-2">{live.title}</p>
                        )}
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => onToggleFavoriteFromLive(live)}
                      aria-label={isFav ? 'Favori yayıncılardan çıkar' : 'Favori yayıncılara ekle'}
                      className={`absolute top-3 right-3 rounded-lg bg-black/65 p-2 backdrop-blur-sm hover:bg-black/90 ${
                        isFav ? 'text-[#FDE047]' : 'text-white'
                      }`}
                    >
                      <Star className={`h-4 w-4 ${isFav ? 'fill-current' : ''}`} />
                    </button>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* Recently Checked Offline Streamers */}
        {!isLoading && recentlyChecked.length > 0 && (
          <section className="mt-10">
            <div className="flex items-center gap-2 mb-3">
              <UserCheck className="h-4 w-4 text-zinc-400" />
              <h2 className="font-display text-sm font-semibold text-zinc-300">
                Az Önce Kontrol Edilen (Şu Anda Çevrimdışı)
              </h2>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              {recentlyChecked.map((acct) => (
                <button
                  key={acct.handle}
                  type="button"
                  onClick={() => onOpenProfile(acct.handle)}
                  className="flex items-center gap-3 rounded-xl border border-white/[0.07] bg-[#0C0C11] p-3 text-left hover:border-white/[0.18] transition-colors"
                >
                  {acct.avatarProxyUrl ? (
                    <img
                      src={apiUrl(acct.avatarProxyUrl)}
                      alt={acct.nickname}
                      referrerPolicy="no-referrer"
                      className="h-9 w-9 rounded-full object-cover border border-white/10 shrink-0"
                    />
                  ) : (
                    <div className="flex h-9 w-9 items-center justify-center rounded-full bg-white/[0.08] text-xs font-bold text-white uppercase shrink-0">
                      {acct.handle.slice(0, 2)}
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold text-white truncate">@{acct.handle}</p>
                    <p className="text-[10px] text-zinc-500">Çevrimdışı</p>
                  </div>
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    </main>
  );
}
