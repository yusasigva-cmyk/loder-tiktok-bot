import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  BadgeCheck,
  Copy,
  ExternalLink,
  Eye,
  Heart,
  MessageCircle,
  Play,
  Radio,
  RefreshCw,
  Star,
} from 'lucide-react';
import type { TikTokLiveStatus, TikTokUserProfile, TikTokVideoItem } from '../types.ts';
import { apiUrl } from '../utils/api.ts';
import { formatCompactNumber, formatTurkishDate, isSafeExternalUrl } from '../utils/format.ts';

type CreatorSort = 'newest' | 'likes' | 'views' | 'comments';

interface CreatorProfileViewProps {
  handle: string;
  initialProfile?: TikTokUserProfile | null;
  favoriteIds: Set<string>;
  favoriteCreatorHandles: Set<string>;
  onBack: () => void;
  onToggleFavoriteCreator: (profile: TikTokUserProfile) => void;
  onToggleFavoriteVideo: (video: TikTokVideoItem) => void;
  onOpenVideosInFeed: (videos: TikTokVideoItem[], index: number) => void;
  onEnterLive: (live: TikTokLiveStatus, nickname?: string) => void;
  onCopyLink: (url: string) => void;
}

export function CreatorProfileView({
  handle,
  initialProfile,
  favoriteIds,
  favoriteCreatorHandles,
  onBack,
  onToggleFavoriteCreator,
  onToggleFavoriteVideo,
  onOpenVideosInFeed,
  onEnterLive,
  onCopyLink,
}: CreatorProfileViewProps) {
  const [profile, setProfile] = useState<TikTokUserProfile | null>(initialProfile ?? null);
  const [profileLoading, setProfileLoading] = useState(!initialProfile);
  const [profileError, setProfileError] = useState<string | null>(null);

  const [videos, setVideos] = useState<TikTokVideoItem[]>([]);
  const [videosLoading, setVideosLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [duplicatesFiltered, setDuplicatesFiltered] = useState(0);
  const [sortBy, setSortBy] = useState<CreatorSort>('newest');
  const [avatarFailed, setAvatarFailed] = useState(false);

  const loadProfile = useCallback(async () => {
    setProfileLoading(true);
    setProfileError(null);
    try {
      const res = await fetch(apiUrl(`/api/users/${encodeURIComponent(handle)}`));
      const data = (await res.json()) as { profile?: TikTokUserProfile; error?: string };
      if (!res.ok || !data.profile) {
        throw new Error(data.error || `@${handle} profili yüklenemedi.`);
      }
      setProfile(data.profile);
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : 'Profil bilgileri alınamadı.');
    } finally {
      setProfileLoading(false);
    }
  }, [handle]);

  const loadVideos = useCallback(
    async (targetPage: number, append: boolean, currentIds: string[]) => {
      if (append) {
        setLoadingMore(true);
      } else {
        setVideosLoading(true);
      }

      try {
        const res = await fetch(apiUrl(`/api/users/${encodeURIComponent(handle)}/videos`), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            page: targetPage,
            excludeIds: append ? currentIds : [],
          }),
        });
        const data = (await res.json()) as {
          videos?: TikTokVideoItem[];
          hasMore?: boolean;
          duplicatesRemoved?: number;
        };
        const incoming = Array.isArray(data.videos) ? data.videos : [];
        if (append) {
          setVideos((prev) => {
            const seen = new Set(prev.map((v) => v.id));
            return [...prev, ...incoming.filter((v) => !seen.has(v.id))];
          });
        } else {
          const seen = new Set<string>();
          const unique = incoming.filter((v) => {
            if (seen.has(v.id)) return false;
            seen.add(v.id);
            return true;
          });
          setVideos(unique);
        }
        setDuplicatesFiltered((prev) => (append ? prev + (data.duplicatesRemoved ?? 0) : data.duplicatesRemoved ?? 0));
        setHasMore(Boolean(data.hasMore));
        setPage(targetPage);
      } catch {
        if (!append) setVideos([]);
        setHasMore(false);
      } finally {
        setVideosLoading(false);
        setLoadingMore(false);
      }
    },
    [handle]
  );

  useEffect(() => {
    setAvatarFailed(false);
    setVideos([]);
    setPage(1);
    setDuplicatesFiltered(0);
    void loadProfile();
    void loadVideos(1, false, []);
  }, [handle, loadProfile, loadVideos]);

  const sortedVideos = useMemo(() => {
    const list = [...videos];
    const dateMs = (v: TikTokVideoItem) => (v.publishedAt ? new Date(v.publishedAt).getTime() : 0);
    switch (sortBy) {
      case 'likes':
        return list.sort((a, b) => (b.metrics.likes ?? -1) - (a.metrics.likes ?? -1));
      case 'views':
        return list.sort((a, b) => (b.metrics.views ?? -1) - (a.metrics.views ?? -1));
      case 'comments':
        return list.sort((a, b) => (b.metrics.comments ?? -1) - (a.metrics.comments ?? -1));
      case 'newest':
      default:
        return list.sort((a, b) => dateMs(b) - dateMs(a));
    }
  }, [videos, sortBy]);

  const isCreatorFav = profile
    ? favoriteCreatorHandles.has(profile.handle.toLowerCase())
    : favoriteCreatorHandles.has(handle.toLowerCase());

  const safeProfileUrl = profile && isSafeExternalUrl(profile.profileUrl)
    ? profile.profileUrl
    : `https://www.tiktok.com/@${encodeURIComponent(handle)}`;

  return (
    <main className="min-h-screen bg-[#050507] pt-20 pb-28">
      <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
        {/* Back button */}
        <div className="flex items-center justify-between gap-3 mb-5">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.1] bg-[#0C0C11] px-3.5 py-2 text-xs font-semibold text-zinc-200 hover:border-white/[0.25] hover:text-white transition-colors"
          >
            <ArrowLeft className="h-4 w-4" />
            Geri Dön
          </button>

          <button
            type="button"
            onClick={() => {
              void loadProfile();
              void loadVideos(1, false, []);
            }}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.1] bg-[#0C0C11] px-3 py-2 text-xs font-medium text-zinc-300 hover:text-white transition-colors"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${profileLoading ? 'animate-spin' : ''}`} />
            Yenile
          </button>
        </div>

        {/* Profile Header Card */}
        {profileLoading && !profile ? (
          <div className="rounded-2xl border border-white/[0.08] bg-[#0C0C11] p-6 animate-pulse">
            <div className="flex items-center gap-4">
              <div className="h-20 w-20 rounded-full bg-white/[0.08]" />
              <div className="space-y-2.5 flex-1">
                <div className="h-6 w-48 rounded bg-white/[0.08]" />
                <div className="h-4 w-32 rounded bg-white/[0.06]" />
                <div className="h-3 w-2/3 rounded bg-white/[0.05]" />
              </div>
            </div>
          </div>
        ) : profileError && !profile ? (
          <div className="rounded-2xl border border-[#EC4899]/35 bg-[#0C0C11] p-8 text-center">
            <p className="font-display text-base font-semibold text-white">{profileError}</p>
            <a
              href={safeProfileUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-4 inline-flex items-center gap-1.5 rounded-xl border border-white/[0.15] px-4 py-2 text-xs font-semibold text-white hover:bg-white/[0.08]"
            >
              TikTok’ta Aç
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
        ) : profile ? (
          <section className="rounded-2xl border border-white/[0.09] bg-[#0C0C11] p-5 sm:p-6">
            <div className="flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">
              <div className="flex items-start gap-4 min-w-0">
                <div className="relative shrink-0">
                  {profile.avatarProxyUrl && !avatarFailed ? (
                    <img
                      src={apiUrl(profile.avatarProxyUrl)}
                      alt={profile.nickname}
                      referrerPolicy="no-referrer"
                      onError={() => setAvatarFailed(true)}
                      className={`h-20 w-20 rounded-full object-cover ${
                        profile.isLive
                          ? 'ring-[3px] ring-[#EF4444] ring-offset-2 ring-offset-[#0C0C11]'
                          : 'border border-white/20'
                      }`}
                    />
                  ) : (
                    <div
                      className={`flex h-20 w-20 items-center justify-center rounded-full bg-gradient-to-br from-[#A855F7] to-[#38BDF8] text-xl font-bold text-white uppercase ${
                        profile.isLive ? 'ring-[3px] ring-[#EF4444] ring-offset-2 ring-offset-[#0C0C11]' : ''
                      }`}
                    >
                      {profile.handle.slice(0, 2)}
                    </div>
                  )}
                  {profile.isLive && (
                    <span className="absolute -bottom-1.5 left-1/2 -translate-x-1/2 inline-flex items-center gap-1 rounded bg-[#EF4444] px-2 py-[2px] text-[10px] font-bold tracking-wider text-white uppercase shadow-lg">
                      <span className="h-1.5 w-1.5 rounded-full bg-white animate-pulse" />
                      LIVE
                    </span>
                  )}
                </div>

                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h1 className="font-display text-xl sm:text-2xl font-bold text-white truncate">
                      {profile.nickname}
                    </h1>
                    {profile.verified && (
                      <BadgeCheck className="h-5 w-5 text-[#38BDF8] shrink-0" />
                    )}
                  </div>
                  <p className="font-mono-tabular text-sm text-zinc-400">@{profile.handle}</p>
                  {profile.bio && (
                    <p className="mt-2.5 max-w-2xl text-sm text-zinc-300 leading-relaxed whitespace-pre-line">
                      {profile.bio}
                    </p>
                  )}

                  <div className="mt-3.5 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-sm font-mono-tabular">
                    {profile.followerCount !== null && (
                      <span className="text-zinc-400">
                        <strong className="text-white">
                          {formatCompactNumber(profile.followerCount)}
                        </strong>{' '}
                        Takipçi
                      </span>
                    )}
                    {profile.followingCount !== null && (
                      <span className="text-zinc-400">
                        <strong className="text-white">
                          {formatCompactNumber(profile.followingCount)}
                        </strong>{' '}
                        Takip
                      </span>
                    )}
                    {profile.heartCount !== null && (
                      <span className="text-zinc-400">
                        <strong className="text-white">
                          {formatCompactNumber(profile.heartCount)}
                        </strong>{' '}
                        Beğeni
                      </span>
                    )}
                    {profile.videoCount !== null && (
                      <span className="text-zinc-400">
                        <strong className="text-white">
                          {formatCompactNumber(profile.videoCount)}
                        </strong>{' '}
                        Video
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap sm:flex-col gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => onToggleFavoriteCreator(profile)}
                  className={`inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-semibold border transition-colors whitespace-nowrap ${
                    isCreatorFav
                      ? 'border-[#FDE047]/60 bg-[#FDE047]/15 text-[#FDE047]'
                      : 'border-white/[0.15] bg-white/[0.06] text-white hover:border-[#FDE047]/50'
                  }`}
                >
                  <Star className={`h-4 w-4 ${isCreatorFav ? 'fill-current' : ''}`} />
                  {isCreatorFav ? 'Favori Yayıncı' : 'Yayıncıyı Favorile'}
                </button>

                <a
                  href={safeProfileUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-2 rounded-xl border border-white/[0.12] bg-white/[0.04] px-4 py-2.5 text-xs font-semibold text-zinc-200 hover:text-white hover:border-white/[0.25] whitespace-nowrap"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  TikTok Profili
                </a>
              </div>
            </div>

            {/* Active LIVE Banner */}
            {profile.isLive && profile.liveStatus && (
              <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between rounded-xl border border-[#EF4444]/45 bg-[#EF4444]/12 px-4 py-3.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="inline-flex items-center gap-1 rounded bg-[#EF4444] px-2 py-0.5 text-[10px] font-bold tracking-wider text-white uppercase">
                      <span className="h-1.5 w-1.5 rounded-full bg-white animate-pulse" />
                      CANLI YAYINDA
                    </span>
                    {profile.liveStatus.viewerCount !== null && (
                      <span className="text-xs font-mono-tabular text-red-200">
                        {formatCompactNumber(profile.liveStatus.viewerCount)} izleyici
                      </span>
                    )}
                  </div>
                  {profile.liveStatus.title && (
                    <p className="mt-1.5 text-sm font-medium text-white truncate">
                      {profile.liveStatus.title}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => onEnterLive(profile.liveStatus!, profile.nickname)}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#EF4444] px-5 py-2.5 text-xs font-bold text-white hover:bg-[#DC2626] transition-colors whitespace-nowrap shrink-0"
                >
                  <Radio className="h-4 w-4 animate-pulse" />
                  Canlı Yayına Gir
                </button>
              </div>
            )}
          </section>
        ) : null}

        {/* Videos Section Header & Sort Controls */}
        <section className="mt-7">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-white/[0.08] pb-3.5">
            <div>
              <h2 className="font-display text-lg font-bold text-white">
                Herkese Açık Videolar
                {videos.length > 0 && (
                  <span className="ml-2 font-mono-tabular text-sm font-medium text-zinc-400">
                    ({videos.length})
                  </span>
                )}
              </h2>
              {duplicatesFiltered > 0 && (
                <p className="text-[11px] text-zinc-500">
                  {duplicatesFiltered} tekrarlanan video otomatik filtrelendi.
                </p>
              )}
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
              {(
                [
                  { id: 'newest', label: 'En Yeni' },
                  { id: 'likes', label: 'En Çok Beğenilen' },
                  { id: 'views', label: 'En Çok İzlenen' },
                  { id: 'comments', label: 'En Çok Yorum' },
                ] as Array<{ id: CreatorSort; label: string }>
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setSortBy(opt.id)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                    sortBy === opt.id
                      ? 'bg-gradient-to-r from-[#A855F7]/30 to-[#38BDF8]/25 text-white border border-[#A855F7]/55'
                      : 'text-zinc-400 border border-white/[0.07] hover:text-white hover:bg-white/[0.05]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {videosLoading ? (
            <div className="mt-5 grid grid-cols-2 gap-3.5 sm:grid-cols-3 lg:grid-cols-4">
              {Array.from({ length: 8 }).map((_, i) => (
                <div
                  key={i}
                  className="aspect-[9/16] rounded-2xl border border-white/[0.06] bg-[#0C0C11] animate-pulse"
                />
              ))}
            </div>
          ) : sortedVideos.length === 0 ? (
            <div className="mt-6 rounded-2xl border border-white/[0.08] bg-[#0C0C11] p-10 text-center">
              <p className="font-display text-base font-semibold text-white">
                Listelenebilir herkese açık video bulunamadı
              </p>
              <p className="mt-1.5 text-sm text-zinc-400">
                Bu hesap yeni olabilir, videoları gizli olabilir veya arama dizininde henüz yer almıyor olabilir.
              </p>
              <a
                href={safeProfileUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-4 inline-flex items-center gap-1.5 rounded-xl border border-white/[0.15] px-4 py-2 text-xs font-semibold text-white hover:bg-white/[0.08]"
              >
                Tüm videoları TikTok’ta gör
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            </div>
          ) : (
            <>
              <div className="mt-5 grid grid-cols-2 gap-3.5 sm:grid-cols-3 lg:grid-cols-4">
                {sortedVideos.map((video, idx) => {
                  const isFav = favoriteIds.has(video.id);
                  const dateLabel = formatTurkishDate(video.publishedAt);

                  return (
                    <article
                      key={video.id}
                      className="group relative flex flex-col overflow-hidden rounded-2xl border border-white/[0.08] bg-[#0C0C11]"
                    >
                      <button
                        type="button"
                        onClick={() => onOpenVideosInFeed(sortedVideos, idx)}
                        className="relative aspect-[9/16] w-full overflow-hidden bg-black text-left"
                      >
                        {video.thumbnailProxyUrl || video.thumbnailUrl ? (
                          <img
                            src={apiUrl(video.thumbnailProxyUrl || video.thumbnailUrl || '') || undefined}
                            alt={video.title}
                            referrerPolicy="no-referrer"
                            className="h-full w-full object-cover group-hover:scale-105 transition-transform duration-300"
                          />
                        ) : (
                          <div className="flex h-full items-center justify-center p-4 text-xs text-zinc-400">
                            {video.title}
                          </div>
                        )}
                        <div className="absolute inset-0 bg-gradient-to-t from-black/92 via-black/20 to-transparent" />

                        <span className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                          <span className="flex h-11 w-11 items-center justify-center rounded-full bg-black/65 text-white border border-white/25 backdrop-blur-sm">
                            <Play className="h-5 w-5 fill-current translate-x-[1px]" />
                          </span>
                        </span>

                        <div className="absolute inset-x-0 bottom-0 p-2.5 space-y-1">
                          <p className="text-xs font-medium text-white line-clamp-2 leading-snug">
                            {video.title}
                          </p>
                          {video.hashtags.length > 0 && (
                            <p className="text-[10px] text-[#7DD3FC] truncate">
                              {video.hashtags.slice(0, 3).join(' ')}
                            </p>
                          )}
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] font-mono-tabular text-zinc-300">
                            {video.metrics.likes !== null && (
                              <span className="inline-flex items-center gap-0.5">
                                <Heart className="h-2.5 w-2.5 text-[#EC4899]" />
                                {formatCompactNumber(video.metrics.likes)}
                              </span>
                            )}
                            {video.metrics.views !== null && (
                              <span className="inline-flex items-center gap-0.5">
                                <Eye className="h-2.5 w-2.5 text-[#38BDF8]" />
                                {formatCompactNumber(video.metrics.views)}
                              </span>
                            )}
                            {video.metrics.comments !== null && (
                              <span className="inline-flex items-center gap-0.5">
                                <MessageCircle className="h-2.5 w-2.5 text-zinc-300" />
                                {formatCompactNumber(video.metrics.comments)}
                              </span>
                            )}
                          </div>
                          {dateLabel && (
                            <p className="text-[10px] font-mono-tabular text-zinc-400">
                              {dateLabel}
                            </p>
                          )}
                        </div>
                      </button>

                      {/* Card quick actions */}
                      <div className="absolute top-2 right-2 flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => onCopyLink(video.url)}
                          aria-label="Video bağlantısını kopyala"
                          className="rounded-lg bg-black/65 p-1.5 text-zinc-200 hover:bg-black/90 hover:text-white backdrop-blur-sm"
                        >
                          <Copy className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onToggleFavoriteVideo(video)}
                          aria-label={isFav ? 'Favorilerden çıkar' : 'Favorilere ekle'}
                          className={`rounded-lg bg-black/65 p-1.5 backdrop-blur-sm hover:bg-black/90 ${
                            isFav ? 'text-[#FDE047]' : 'text-zinc-200'
                          }`}
                        >
                          <Star className={`h-3.5 w-3.5 ${isFav ? 'fill-current' : ''}`} />
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>

              {hasMore && (
                <div className="mt-8 flex justify-center">
                  <button
                    type="button"
                    disabled={loadingMore}
                    onClick={() =>
                      void loadVideos(
                        page + 1,
                        true,
                        videos.map((v) => v.id)
                      )
                    }
                    className="inline-flex items-center gap-2 rounded-xl border border-white/[0.15] bg-[#0C0C11] px-6 py-2.5 text-sm font-semibold text-white hover:border-[#A855F7]/60 disabled:opacity-50 transition-colors"
                  >
                    {loadingMore && (
                      <span className="h-4 w-4 rounded-full border-2 border-white/20 border-t-[#A855F7] animate-spin-smooth" />
                    )}
                    {loadingMore ? 'Yükleniyor…' : 'Daha Fazla Video Yükle'}
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </main>
  );
}
