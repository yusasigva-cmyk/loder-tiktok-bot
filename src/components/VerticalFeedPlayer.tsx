import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  Heart,
  MessageCircle,
  Pause,
  Play,
  Share2,
  Star,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { TikTokVideoItem } from '../types.ts';
import { apiUrl } from '../utils/api.ts';
import { audioManager } from '../utils/audioManager.ts';
import { formatCompactNumber, formatTurkishDate, isSafeExternalUrl } from '../utils/format.ts';
import { formatDuration } from '../utils/storage.ts';

interface VerticalFeedPlayerProps {
  videos: TikTokVideoItem[];
  initialIndex?: number;
  autoplay: boolean;
  isMuted: boolean;
  likedIds: Set<string>;
  favoriteIds: Set<string>;
  hasMore: boolean;
  isLoadingMore: boolean;
  onToggleMute: () => void;
  onToggleLike: (video: TikTokVideoItem) => void;
  onToggleFavorite: (video: TikTokVideoItem) => void;
  onOpenComments: (video: TikTokVideoItem) => void;
  onShareVideo: (video: TikTokVideoItem) => void;
  onOpenDownload: (video: TikTokVideoItem) => void;
  onSelectHashtag: (tag: string) => void;
  onOpenCreator?: (handle: string) => void;
  onVideoViewed: (video: TikTokVideoItem) => void;
  onLoadMore: () => void;
  onCloseBack?: () => void;
}

interface SlideProps {
  video: TikTokVideoItem;
  isActive: boolean;
  shouldPreload: boolean;
  autoplay: boolean;
  isMuted: boolean;
  isLiked: boolean;
  isFavorite: boolean;
  onToggleMute: () => void;
  onToggleLike: (video: TikTokVideoItem) => void;
  onToggleFavorite: (video: TikTokVideoItem) => void;
  onOpenComments: (video: TikTokVideoItem) => void;
  onShareVideo: (video: TikTokVideoItem) => void;
  onOpenDownload: (video: TikTokVideoItem) => void;
  onSelectHashtag: (tag: string) => void;
  onOpenCreator?: (handle: string) => void;
  onAutoplayAudioBlocked?: () => void;
}

function VideoSlide({
  video,
  isActive,
  shouldPreload,
  autoplay,
  isMuted,
  isLiked,
  isFavorite,
  onToggleMute,
  onToggleLike,
  onToggleFavorite,
  onOpenComments,
  onShareVideo,
  onOpenDownload,
  onSelectHashtag,
  onOpenCreator,
  onAutoplayAudioBlocked,
}: SlideProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const lastTapRef = useRef<number>(0);
  const tapTimerRef = useRef<number | null>(null);

  const [pausedByUser, setPausedByUser] = useState(false);
  const [isBuffering, setIsBuffering] = useState(true);
  const [streamFailed, setStreamFailed] = useState(false);
  const [progress, setProgress] = useState(0);
  const [heartBurst, setHeartBurst] = useState(false);
  const [playIndicator, setPlayIndicator] = useState<'play' | 'pause' | null>(null);
  const [captionExpanded, setCaptionExpanded] = useState(false);
  const [thumbFallback, setThumbFallback] = useState(false);

  const streamEndpoint = video.streamUrl
    ? apiUrl(`${video.streamUrl}?handle=${encodeURIComponent(video.authorHandle)}`)
    : null;
  const useNativeVideo = Boolean(streamEndpoint && !streamFailed);

  useEffect(() => {
    setPausedByUser(false);
    setProgress(0);
    setStreamFailed(false);
    setCaptionExpanded(false);
  }, [video.id]);

  const onBlockedRef = useRef(onAutoplayAudioBlocked);
  useEffect(() => {
    onBlockedRef.current = onAutoplayAudioBlocked;
  }, [onAutoplayAudioBlocked]);

  // Register <video> element with CentralAudioManager and unregister on unmount
  useEffect(() => {
    const el = videoRef.current;
    if (!el || !useNativeVideo) return;
    audioManager.register(video.id, el);
    return () => {
      audioManager.unregister(video.id);
    };
  }, [video.id, useNativeVideo, isActive, shouldPreload]);

  // Strict single-active-audio & playback coordination
  useEffect(() => {
    const el = videoRef.current;
    if (!el || !useNativeVideo) return;

    if (isActive) {
      if (autoplay && !pausedByUser) {
        audioManager.activate(video.id, {
          autoplay: true,
          muted: isMuted,
          onBlocked: () => onBlockedRef.current?.(),
        });
      } else {
        audioManager.stopAllExcept(video.id);
        el.muted = isMuted;
        el.volume = isMuted ? 0 : 1;
        el.pause();
      }
    } else {
      el.muted = true;
      el.volume = 0;
      el.pause();
    }
  }, [autoplay, isActive, isMuted, pausedByUser, useNativeVideo, video.id]);

  const showTransientPlayIcon = (state: 'play' | 'pause') => {
    setPlayIndicator(state);
    window.setTimeout(() => setPlayIndicator(null), 550);
  };

  const togglePlayPause = () => {
    const el = videoRef.current;
    if (!el || !useNativeVideo) return;
    const playing = audioManager.togglePlayPause(video.id);
    setPausedByUser(!playing);
    showTransientPlayIcon(playing ? 'play' : 'pause');
  };

  const handleSurfaceTap = () => {
    const now = Date.now();
    if (now - lastTapRef.current < 260) {
      if (tapTimerRef.current) window.clearTimeout(tapTimerRef.current);
      // Double tap -> Like with heart burst
      if (!isLiked) onToggleLike(video);
      setHeartBurst(true);
      window.setTimeout(() => setHeartBurst(false), 750);
      lastTapRef.current = 0;
      return;
    }
    lastTapRef.current = now;
    if (tapTimerRef.current) window.clearTimeout(tapTimerRef.current);
    tapTimerRef.current = window.setTimeout(() => {
      togglePlayPause();
    }, 240);
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const el = videoRef.current;
    if (!el || !el.duration) return;
    const pct = Number(e.target.value);
    el.currentTime = (pct / 100) * el.duration;
    setProgress(pct);
  };

  const safeVideoUrl = isSafeExternalUrl(video.url) ? video.url : '#';
  const safeAuthorUrl = isSafeExternalUrl(video.authorUrl) ? video.authorUrl : safeVideoUrl;
  const displayLikes =
    video.metrics.likes !== null ? video.metrics.likes + (isLiked ? 1 : 0) : null;
  const formattedDate = formatTurkishDate(video.publishedAt);
  const durationLabel = formatDuration(video.durationSec);
  const activePoster =
    !thumbFallback && (video.thumbnailProxyUrl || video.thumbnailUrl)
      ? apiUrl(video.thumbnailProxyUrl || video.thumbnailUrl || '') || undefined
      : undefined;

  return (
    <div className="relative h-full w-full snap-start snap-always flex items-center justify-center bg-black overflow-hidden">
      {/* Main 9:16 video stage */}
      <div className="relative h-full w-full max-w-[460px] md:h-[calc(100%-24px)] md:rounded-2xl overflow-hidden bg-[#07070B] md:border md:border-white/[0.08] md:shadow-[0_24px_80px_rgba(0,0,0,0.85)]">
        {/* Background cover art / poster */}
        {activePoster && (
          <img
            src={activePoster}
            alt=""
            aria-hidden="true"
            referrerPolicy="no-referrer"
            onError={() => setThumbFallback(true)}
            className="absolute inset-0 h-full w-full object-cover opacity-55 blur-xl scale-110 pointer-events-none"
          />
        )}

        {useNativeVideo && (isActive || shouldPreload) ? (
          <>
            <video
              ref={videoRef}
              src={streamEndpoint || undefined}
              poster={activePoster}
              playsInline
              loop
              muted={!isActive || isMuted}
              preload={isActive ? 'auto' : 'metadata'}
              onWaiting={() => setIsBuffering(true)}
              onCanPlay={() => setIsBuffering(false)}
              onPlaying={() => setIsBuffering(false)}
              onTimeUpdate={(e) => {
                const el = e.currentTarget;
                if (el.duration > 0) {
                  setProgress((el.currentTime / el.duration) * 100);
                }
              }}
              onError={() => {
                setStreamFailed(true);
                setIsBuffering(false);
              }}
              className="relative z-10 h-full w-full object-contain bg-black"
            />

            {/* Tap / Double-tap interactive layer */}
            <button
              type="button"
              onClick={handleSurfaceTap}
              aria-label="Videoyu duraklat, devam ettir veya çift dokunarak beğen"
              className="absolute inset-0 z-10 cursor-pointer bg-transparent focus:outline-none"
            />

            {/* Buffering spinner */}
            {isActive && isBuffering && (
              <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
                <div className="h-11 w-11 rounded-full border-2 border-white/20 border-t-[#A855F7] border-r-[#38BDF8] animate-spin-smooth" />
              </div>
            )}

            {/* Transient play/pause feedback */}
            {playIndicator && (
              <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
                <div className="flex h-16 w-16 items-center justify-center rounded-full bg-black/55 backdrop-blur-md text-white border border-white/20 animate-fade-up">
                  {playIndicator === 'pause' ? (
                    <Pause className="h-7 w-7 fill-current" />
                  ) : (
                    <Play className="h-7 w-7 translate-x-[2px] fill-current" />
                  )}
                </div>
              </div>
            )}

            {/* Paused persistent subtle center icon */}
            {pausedByUser && !playIndicator && (
              <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
                <div className="flex h-16 w-16 items-center justify-center rounded-full bg-black/50 backdrop-blur-md text-white/95 border border-white/20">
                  <Play className="h-7 w-7 translate-x-[2px] fill-current" />
                </div>
              </div>
            )}
          </>
        ) : isActive && video.embedSupported ? (
          <iframe
            src={`${video.embedUrl}&autoplay=1`}
            title={`@${video.authorHandle} TikTok video`}
            allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
            allowFullScreen
            sandbox="allow-scripts allow-same-origin allow-popups allow-presentation allow-forms"
            className="relative z-10 h-full w-full border-0 bg-black"
          />
        ) : (
          <div className="relative z-10 flex h-full w-full items-center justify-center bg-[#09090E]">
            {activePoster ? (
              <img
                src={activePoster}
                alt={video.title}
                referrerPolicy="no-referrer"
                onError={() => setThumbFallback(true)}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="p-8 text-center">
                <p className="font-display text-lg font-semibold text-white">
                  @{video.authorHandle}
                </p>
                <p className="mt-2 text-sm text-zinc-300">{video.title}</p>
              </div>
            )}
            {isActive && !video.embedSupported && (
              <a
                href={safeVideoUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="absolute z-20 inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-[#A855F7] to-[#EC4899] px-5 py-2.5 text-sm font-semibold text-white shadow-xl"
              >
                TikTok’ta Aç
                <ExternalLink className="h-4 w-4" />
              </a>
            )}
          </div>
        )}

        {/* Double-tap heart burst */}
        {heartBurst && (
          <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center">
            <Heart className="h-24 w-24 text-[#EC4899] fill-[#EC4899] drop-shadow-[0_0_28px_rgba(236,72,153,0.75)] animate-ping" />
          </div>
        )}

        {/* Measured bottom & top contrast scrims */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 z-20 h-64 bg-gradient-to-t from-black/92 via-black/48 to-transparent"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 z-20 h-24 bg-gradient-to-b from-black/65 to-transparent"
        />

        {/* Sound toggle button (top right inside video frame, below top nav) */}
        {useNativeVideo && (
          <button
            type="button"
            onClick={onToggleMute}
            aria-label={isMuted ? 'Sesi aç' : 'Sesi kapat'}
            title={isMuted ? 'Sesi aç (M)' : 'Sesi kapat (M)'}
            className="absolute top-16 right-3 z-30 flex h-10 w-10 items-center justify-center rounded-full bg-black/55 text-white border border-white/15 backdrop-blur-md hover:bg-black/80 transition-colors"
          >
            {isMuted ? (
              <VolumeX className="h-4 w-4 text-[#EC4899]" />
            ) : (
              <Volume2 className="h-4 w-4 text-[#38BDF8]" />
            )}
          </button>
        )}

        {/* RIGHT VERTICAL INTERACTION RAIL */}
        <div className="absolute right-3 bottom-20 z-30 flex flex-col items-center gap-4">
          {/* Like */}
          <button
            type="button"
            onClick={() => onToggleLike(video)}
            aria-label={isLiked ? 'Beğeniyi kaldır' : 'Beğen'}
            className="flex flex-col items-center gap-1 group focus-visible:outline-none"
          >
            <span
              className={`flex h-12 w-12 items-center justify-center rounded-full backdrop-blur-md border transition-transform duration-150 active:scale-90 ${
                isLiked
                  ? 'bg-[#EC4899]/25 border-[#EC4899]/60 text-[#EC4899]'
                  : 'bg-black/45 border-white/15 text-white group-hover:bg-black/65'
              }`}
            >
              <Heart className={`h-6 w-6 ${isLiked ? 'fill-current' : ''}`} />
            </span>
            <span className="font-mono-tabular text-[11px] font-semibold text-white drop-shadow">
              {displayLikes !== null ? formatCompactNumber(displayLikes) : 'Beğen'}
            </span>
          </button>

          {/* Comments */}
          <button
            type="button"
            onClick={() => onOpenComments(video)}
            aria-label="Yorumları aç"
            className="flex flex-col items-center gap-1 group focus-visible:outline-none"
          >
            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-black/45 border border-white/15 text-white backdrop-blur-md transition-transform duration-150 active:scale-90 group-hover:border-[#38BDF8]/50">
              <MessageCircle className="h-6 w-6" />
            </span>
            <span className="font-mono-tabular text-[11px] font-semibold text-white drop-shadow">
              {video.metrics.comments !== null
                ? formatCompactNumber(video.metrics.comments)
                : 'Yorum'}
            </span>
          </button>

          {/* Share / Copy Link */}
          <button
            type="button"
            onClick={() => onShareVideo(video)}
            aria-label="Bağlantıyı paylaş"
            className="flex flex-col items-center gap-1 group focus-visible:outline-none"
          >
            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-black/45 border border-white/15 text-white backdrop-blur-md transition-transform duration-150 active:scale-90 group-hover:border-[#38BDF8]/50">
              <Share2 className="h-5 w-5" />
            </span>
            <span className="text-[11px] font-semibold text-white drop-shadow">
              {video.metrics.shares !== null
                ? formatCompactNumber(video.metrics.shares)
                : 'Paylaş'}
            </span>
          </button>

          {/* Download */}
          <button
            type="button"
            onClick={() => onOpenDownload(video)}
            aria-label="Videoyu indir"
            className="flex flex-col items-center gap-1 group focus-visible:outline-none"
          >
            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-black/45 border border-white/15 text-white backdrop-blur-md transition-transform duration-150 active:scale-90 group-hover:border-[#A855F7]/70 group-hover:bg-[#A855F7]/25">
              <Download className="h-5 w-5 text-[#C084FC]" />
            </span>
            <span className="text-[11px] font-semibold text-white drop-shadow">
              İndir
            </span>
          </button>

          {/* Favorite */}
          <button
            type="button"
            onClick={() => onToggleFavorite(video)}
            aria-label={isFavorite ? 'Favorilerden çıkar' : 'Favorilere ekle'}
            className="flex flex-col items-center gap-1 group focus-visible:outline-none"
          >
            <span
              className={`flex h-12 w-12 items-center justify-center rounded-full backdrop-blur-md border transition-transform duration-150 active:scale-90 ${
                isFavorite
                  ? 'bg-[#A855F7]/30 border-[#A855F7]/70 text-[#FDE047]'
                  : 'bg-black/45 border-white/15 text-white group-hover:bg-black/65'
              }`}
            >
              <Star className={`h-5 w-5 ${isFavorite ? 'fill-current' : ''}`} />
            </span>
            <span className="text-[11px] font-semibold text-white drop-shadow">
              {isFavorite ? 'Kayıtlı' : 'Favori'}
            </span>
          </button>
        </div>

        {/* LEFT BOTTOM INFO OVERLAY */}
        <div className="absolute left-3.5 right-20 bottom-6 z-30 flex flex-col gap-2">
          {/* Creator row */}
          {onOpenCreator ? (
            <button
              type="button"
              onClick={() => onOpenCreator(video.authorHandle)}
              className="inline-flex items-center gap-2.5 self-start group text-left"
            >
              {video.authorAvatarProxyUrl ? (
                <img
                  src={apiUrl(video.authorAvatarProxyUrl)}
                  alt={video.authorName}
                  referrerPolicy="no-referrer"
                  className="h-9 w-9 rounded-full object-cover border border-white/25"
                />
              ) : (
                <span className="flex h-9 w-9 items-center justify-center rounded-full bg-gradient-to-br from-[#A855F7] to-[#38BDF8] text-xs font-bold text-white uppercase">
                  {video.authorHandle.slice(0, 2)}
                </span>
              )}
              <div className="min-w-0">
                <p className="font-display text-sm font-bold text-white group-hover:text-[#38BDF8] transition-colors truncate drop-shadow">
                  @{video.authorHandle}
                </p>
                <div className="flex items-center gap-1.5 text-[11px] text-zinc-200/90">
                  {video.metrics.views !== null && (
                    <span className="font-mono-tabular">
                      {formatCompactNumber(video.metrics.views)} izlenme
                    </span>
                  )}
                  {formattedDate && (
                    <>
                      {video.metrics.views !== null && <span aria-hidden="true">·</span>}
                      <span className="font-mono-tabular">{formattedDate}</span>
                    </>
                  )}
                  {durationLabel && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-tabular">{durationLabel}</span>
                    </>
                  )}
                </div>
              </div>
            </button>
          ) : (
            <a
              href={safeAuthorUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2.5 self-start group"
            >
              {video.authorAvatarProxyUrl ? (
                <img
                  src={apiUrl(video.authorAvatarProxyUrl)}
                  alt={video.authorName}
                  referrerPolicy="no-referrer"
                  className="h-9 w-9 rounded-full object-cover border border-white/25"
                />
              ) : (
                <span className="flex h-9 w-9 items-center justify-center rounded-full bg-gradient-to-br from-[#A855F7] to-[#38BDF8] text-xs font-bold text-white uppercase">
                  {video.authorHandle.slice(0, 2)}
                </span>
              )}
              <div className="min-w-0">
                <p className="font-display text-sm font-bold text-white group-hover:text-[#38BDF8] transition-colors truncate drop-shadow">
                  @{video.authorHandle}
                </p>
                <div className="flex items-center gap-1.5 text-[11px] text-zinc-200/90">
                  {video.metrics.views !== null && (
                    <span className="font-mono-tabular">
                      {formatCompactNumber(video.metrics.views)} izlenme
                    </span>
                  )}
                  {formattedDate && (
                    <>
                      {video.metrics.views !== null && <span aria-hidden="true">·</span>}
                      <span className="font-mono-tabular">{formattedDate}</span>
                    </>
                  )}
                  {durationLabel && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-tabular">{durationLabel}</span>
                    </>
                  )}
                </div>
              </div>
            </a>
          )}

          {/* Description */}
          <div className="text-[13px] leading-snug text-white/95 drop-shadow">
            <p className={captionExpanded ? 'max-h-32 overflow-y-auto pr-1' : 'line-clamp-2'}>
              {video.title}
            </p>
            {video.title.length > 90 && (
              <button
                type="button"
                onClick={() => setCaptionExpanded((p) => !p)}
                className="mt-0.5 text-xs font-semibold text-zinc-300 hover:text-white"
              >
                {captionExpanded ? 'daha az' : 'devamı'}
              </button>
            )}
          </div>

          {/* Clickable hashtags */}
          {video.hashtags.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {video.hashtags.slice(0, 5).map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => onSelectHashtag(tag.replace(/^#/, ''))}
                  className="text-xs font-semibold text-[#7DD3FC] hover:text-white transition-colors"
                >
                  {tag}
                </button>
              ))}
            </div>
          )}

          {/* Direct verified link */}
          <div className="flex items-center gap-3 text-[11px] text-zinc-300">
            <a
              href={safeVideoUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 hover:text-white transition-colors"
            >
              <ExternalLink className="h-3 w-3" />
              TikTok’ta aç
            </a>
            <span aria-hidden="true">·</span>
            <span>{video.category}</span>
          </div>
        </div>

        {/* Bottom scrubber progress bar for native video */}
        {useNativeVideo && (
          <div className="absolute inset-x-0 bottom-0 z-30 h-3 flex items-end px-0.5">
            <input
              type="range"
              min={0}
              max={100}
              step={0.1}
              value={progress}
              onChange={handleSeek}
              aria-label="Video ilerleme çubuğu"
              className="w-full h-1 cursor-pointer appearance-none bg-white/25 accent-[#A855F7]"
            />
          </div>
        )}
      </div>
    </div>
  );
}

export function VerticalFeedPlayer({
  videos,
  initialIndex = 0,
  autoplay,
  isMuted,
  likedIds,
  favoriteIds,
  hasMore,
  isLoadingMore,
  onToggleMute,
  onToggleLike,
  onToggleFavorite,
  onOpenComments,
  onShareVideo,
  onOpenDownload,
  onSelectHashtag,
  onOpenCreator,
  onVideoViewed,
  onLoadMore,
  onCloseBack,
}: VerticalFeedPlayerProps) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [activeIndex, setActiveIndex] = useState(initialIndex);
  const [audioBlockedHint, setAudioBlockedHint] = useState(false);

  // Stop all audio immediately when feed unmounts
  useEffect(() => {
    return () => {
      audioManager.pauseAll();
    };
  }, []);

  // Keep audioManager mute state synchronized
  useEffect(() => {
    audioManager.setMuted(isMuted);
    if (!isMuted) {
      setAudioBlockedHint(false);
    }
  }, [isMuted]);

  const scrollToIndex = useCallback((idx: number) => {
    const container = scrollerRef.current;
    if (!container) return;
    const clamped = Math.max(0, Math.min(videos.length - 1, idx));
    container.scrollTo({
      top: clamped * container.clientHeight,
      behavior: 'smooth',
    });
  }, [videos.length]);

  // Jump to initial index on mount or when explicitly requested
  useEffect(() => {
    const container = scrollerRef.current;
    if (!container) return;
    if (initialIndex > 0 && initialIndex < videos.length) {
      container.scrollTop = initialIndex * container.clientHeight;
      setActiveIndex(initialIndex);
    } else {
      container.scrollTop = 0;
      setActiveIndex(0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialIndex]);

  const onVideoViewedRef = useRef(onVideoViewed);
  const onLoadMoreRef = useRef(onLoadMore);
  const lastViewedIdRef = useRef<string | null>(null);
  const lastPrefetchLenRef = useRef<number>(-1);

  useEffect(() => {
    onVideoViewedRef.current = onVideoViewed;
  }, [onVideoViewed]);

  useEffect(() => {
    onLoadMoreRef.current = onLoadMore;
  }, [onLoadMore]);

  // Record viewed video into watch history strictly once per active video change
  useEffect(() => {
    const current = videos[activeIndex];
    if (current && lastViewedIdRef.current !== current.id) {
      lastViewedIdRef.current = current.id;
      onVideoViewedRef.current(current);
    }
  }, [activeIndex, videos]);

  // Infinite scroll prefetch strictly once per feed length when within 2 videos of the end
  useEffect(() => {
    if (
      hasMore &&
      !isLoadingMore &&
      videos.length > 0 &&
      activeIndex >= videos.length - 2 &&
      lastPrefetchLenRef.current !== videos.length
    ) {
      lastPrefetchLenRef.current = videos.length;
      onLoadMoreRef.current();
    }
  }, [activeIndex, hasMore, isLoadingMore, videos.length]);

  // Track active slide via scroll position & silence outgoing audio immediately
  const handleScroll = useCallback(() => {
    const container = scrollerRef.current;
    if (!container || container.clientHeight === 0) return;
    const nextIdx = Math.round(container.scrollTop / container.clientHeight);
    if (nextIdx !== activeIndex && nextIdx >= 0 && nextIdx < videos.length) {
      audioManager.stopAllExcept(videos[nextIdx]?.id ?? null);
      setActiveIndex(nextIdx);
    }
  }, [activeIndex, videos]);

  // Desktop keyboard navigation
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowDown' || e.key === 'j') {
        e.preventDefault();
        scrollToIndex(activeIndex + 1);
      } else if (e.key === 'ArrowUp' || e.key === 'k') {
        e.preventDefault();
        scrollToIndex(activeIndex - 1);
      } else if (e.key === 'm' || e.key === 'M') {
        onToggleMute();
      } else if (e.key === 'l' || e.key === 'L') {
        const current = videos[activeIndex];
        if (current) onToggleLike(current);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeIndex, onToggleLike, onToggleMute, scrollToIndex, videos]);

  return (
    <div className="relative h-[calc(100dvh-60px)] md:h-[calc(100dvh-64px)] w-full bg-black overflow-hidden">
      {onCloseBack && (
        <button
          type="button"
          onClick={onCloseBack}
          className="fixed top-16 left-4 z-40 rounded-lg bg-black/65 px-3 py-1.5 text-xs font-medium text-white border border-white/15 backdrop-blur-md hover:bg-black/90 transition-colors"
        >
          Geri Dön
        </button>
      )}

      {audioBlockedHint && !isMuted && (
        <button
          type="button"
          onClick={() => {
            setAudioBlockedHint(false);
            const current = videos[activeIndex];
            if (current) {
              audioManager.activate(current.id, { autoplay: true, muted: false });
            }
          }}
          className="fixed top-16 left-1/2 -translate-x-1/2 z-40 inline-flex items-center gap-1.5 rounded-full bg-black/75 border border-[#38BDF8]/50 px-3.5 py-1.5 text-xs font-medium text-white backdrop-blur-md shadow-lg hover:bg-black/95 transition-colors whitespace-nowrap"
        >
          <Volume2 className="h-3.5 w-3.5 text-[#38BDF8]" />
          Sesi açmak için dokun
        </button>
      )}

      {/* Desktop quick Up / Down controls */}
      <div className="hidden md:flex fixed right-6 top-1/2 -translate-y-1/2 z-30 flex-col gap-2.5">
        <button
          type="button"
          disabled={activeIndex <= 0}
          onClick={() => scrollToIndex(activeIndex - 1)}
          aria-label="Önceki video"
          className="flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-[#0C0C11]/85 text-white backdrop-blur-md hover:border-[#A855F7]/70 disabled:opacity-30 transition-all"
        >
          <ChevronUp className="h-5 w-5" />
        </button>
        <span className="text-center font-mono-tabular text-[11px] text-zinc-400">
          {activeIndex + 1}/{videos.length}
        </span>
        <button
          type="button"
          disabled={activeIndex >= videos.length - 1 && !hasMore}
          onClick={() => scrollToIndex(activeIndex + 1)}
          aria-label="Sonraki video"
          className="flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-[#0C0C11]/85 text-white backdrop-blur-md hover:border-[#38BDF8]/70 disabled:opacity-30 transition-all"
        >
          <ChevronDown className="h-5 w-5" />
        </button>
      </div>

      {/* Vertical scroll-snap container */}
      <div
        ref={scrollerRef}
        onScroll={handleScroll}
        className="h-full w-full overflow-y-scroll snap-y snap-mandatory scroll-smooth md:pt-14"
        style={{ scrollbarWidth: 'none' }}
      >
        {videos.map((video, idx) => (
          <VideoSlide
            key={video.id}
            video={video}
            isActive={idx === activeIndex}
            shouldPreload={idx === activeIndex + 1 || idx === activeIndex - 1}
            autoplay={autoplay}
            isMuted={isMuted}
            isLiked={likedIds.has(video.id)}
            isFavorite={favoriteIds.has(video.id)}
            onToggleMute={onToggleMute}
            onToggleLike={onToggleLike}
            onToggleFavorite={onToggleFavorite}
            onOpenComments={onOpenComments}
            onShareVideo={onShareVideo}
            onOpenDownload={onOpenDownload}
            onSelectHashtag={onSelectHashtag}
            onOpenCreator={onOpenCreator}
            onAutoplayAudioBlocked={() => setAudioBlockedHint(true)}
          />
        ))}

        {isLoadingMore && (
          <div className="flex h-24 items-center justify-center gap-2 text-xs text-zinc-400 bg-black">
            <span className="h-4 w-4 rounded-full border-2 border-white/20 border-t-[#A855F7] animate-spin-smooth" />
            Yeni videolar yükleniyor…
          </div>
        )}
      </div>
    </div>
  );
}
