import { useEffect, useRef, useState } from 'react';
import {
  Bookmark,
  Check,
  Copy,
  ExternalLink,
  Eye,
  Heart,
  Maximize2,
  MessageCircle,
  Pause,
  Play,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { apiUrl } from '../utils/api.ts';
import type { TikTokVideoItem } from '../types.ts';
import {
  formatCompactNumber,
  formatLanguageLabel,
  formatTurkishDate,
  isSafeExternalUrl,
} from '../utils/format.ts';

interface VideoCardProps {
  video: TikTokVideoItem;
  isPlaying: boolean;
  isSaved: boolean;
  onTogglePlay: (videoId: string) => void;
  onExpand: (video: TikTokVideoItem) => void;
  onToggleSave: (video: TikTokVideoItem) => void;
  onCopyLink: (video: TikTokVideoItem) => void;
}

export function VideoCard({
  video,
  isPlaying,
  isSaved,
  onTogglePlay,
  onExpand,
  onToggleSave,
  onCopyLink,
}: VideoCardProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [thumbStage, setThumbStage] = useState<'proxy' | 'direct' | 'fallback'>(
    video.thumbnailProxyUrl ? 'proxy' : video.thumbnailUrl ? 'direct' : 'fallback'
  );
  const [iframeLoading, setIframeLoading] = useState(true);
  const [isMuted, setIsMuted] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setThumbStage(
      video.thumbnailProxyUrl ? 'proxy' : video.thumbnailUrl ? 'direct' : 'fallback'
    );
  }, [video.id, video.thumbnailProxyUrl, video.thumbnailUrl]);

  useEffect(() => {
    if (isPlaying) {
      setIframeLoading(true);
      setIsMuted(false);
    }
  }, [isPlaying]);

  const sendPlayerCommand = (type: 'mute' | 'unMute' | 'play' | 'pause') => {
    try {
      iframeRef.current?.contentWindow?.postMessage(
        { 'x-tiktok-player': true, type },
        'https://www.tiktok.com'
      );
    } catch {
      // Cross-origin frame might still be mounting
    }
  };

  const handleToggleMute = () => {
    const nextMuted = !isMuted;
    setIsMuted(nextMuted);
    sendPlayerCommand(nextMuted ? 'mute' : 'unMute');
  };

  const handleCopy = () => {
    onCopyLink(video);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const handleThumbError = () => {
    if (thumbStage === 'proxy' && video.thumbnailUrl) {
      setThumbStage('direct');
    } else {
      setThumbStage('fallback');
    }
  };

  const activeThumbSrc =
    thumbStage === 'proxy'
      ? video.thumbnailProxyUrl
        ? apiUrl(video.thumbnailProxyUrl)
        : null
      : thumbStage === 'direct'
      ? video.thumbnailUrl
      : null;

  const formattedDate = formatTurkishDate(video.publishedAt);
  const safeVideoUrl = isSafeExternalUrl(video.url) ? video.url : '#';
  const safeAuthorUrl = isSafeExternalUrl(video.authorUrl) ? video.authorUrl : safeVideoUrl;
  const hasAnyMetric =
    video.metrics.likes !== null ||
    video.metrics.views !== null ||
    video.metrics.comments !== null;

  const playableEmbedUrl = `${video.embedUrl}&autoplay=1`;

  return (
    <article className="group flex flex-col overflow-hidden rounded-2xl border border-white/[0.08] bg-[#0C0C11] transition-colors duration-200 hover:border-white/[0.16]">
      {/* Vertical 9:16 video preview container */}
      <div className="relative aspect-[9/16] w-full overflow-hidden bg-[#08080C]">
        {isPlaying && video.embedSupported ? (
          <>
            {iframeLoading && (
              <div className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-[#09090F] animate-shimmer">
                <div className="h-10 w-10 rounded-full border-2 border-white/15 border-t-[#A855F7] border-r-[#38BDF8] animate-spin-smooth" />
                <p className="mt-3 text-xs font-medium text-zinc-300">
                  Video ön izleme yükleniyor
                </p>
              </div>
            )}

            <iframe
              ref={iframeRef}
              src={playableEmbedUrl}
              title={`@${video.authorHandle} — TikTok video ön izleme`}
              allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
              allowFullScreen
              sandbox="allow-scripts allow-same-origin allow-popups allow-presentation allow-forms"
              onLoad={() => setIframeLoading(false)}
              className="h-full w-full border-0 bg-black"
            />

            {/* Compact floating player overlay controls */}
            <div className="absolute top-2.5 right-2.5 z-20 flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleToggleMute}
                aria-label={isMuted ? 'Sesi aç' : 'Sesi kapat'}
                title={isMuted ? 'Sesi aç' : 'Sesi kapat'}
                className="flex h-9 w-9 items-center justify-center rounded-lg bg-black/75 text-white backdrop-blur-md border border-white/15 hover:bg-black/90 transition-colors"
              >
                {isMuted ? (
                  <VolumeX className="h-4 w-4 text-[#EC4899]" />
                ) : (
                  <Volume2 className="h-4 w-4 text-[#38BDF8]" />
                )}
              </button>

              <button
                type="button"
                onClick={() => onExpand(video)}
                aria-label="Videoyu büyüt"
                title="Videoyu büyüt"
                className="flex h-9 w-9 items-center justify-center rounded-lg bg-black/75 text-white backdrop-blur-md border border-white/15 hover:bg-black/90 transition-colors"
              >
                <Maximize2 className="h-4 w-4" />
              </button>

              <button
                type="button"
                onClick={() => onTogglePlay(video.id)}
                aria-label="Videoyu durdur"
                title="Videoyu durdur"
                className="flex h-9 w-9 items-center justify-center rounded-lg bg-black/75 text-white backdrop-blur-md border border-white/15 hover:bg-[#EC4899]/80 transition-colors"
              >
                <Pause className="h-4 w-4" />
              </button>
            </div>
          </>
        ) : (
          <div className="relative h-full w-full">
            {activeThumbSrc ? (
              <img
                src={activeThumbSrc}
                alt={video.title || `@${video.authorHandle} video kapağı`}
                loading="lazy"
                referrerPolicy="no-referrer"
                onError={handleThumbError}
                className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
              />
            ) : (
              /* Polished OLED typographic fallback if TikTok CDN thumbnail expires */
              <div
                className="flex h-full w-full flex-col justify-between p-5"
                style={{
                  background:
                    'radial-gradient(ellipse 80% 60% at 20% 20%, rgba(168,85,247,0.22), transparent 65%), radial-gradient(ellipse 70% 55% at 85% 80%, rgba(56,189,248,0.16), transparent 65%), #0B0B12',
                }}
              >
                <span className="text-xs font-medium text-zinc-400">
                  @{video.authorHandle}
                </span>
                <p className="font-display text-lg font-semibold leading-snug text-white/95 line-clamp-6">
                  {video.title}
                </p>
                <span className="text-xs text-zinc-400">{video.category}</span>
              </div>
            )}

            {/* Measured bottom contrast scrim */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/85 via-black/20 to-black/30"
            />

            {/* Top-right expand trigger */}
            <button
              type="button"
              onClick={() => onExpand(video)}
              aria-label="Videoyu büyük izle"
              title="Büyüt"
              className="absolute top-2.5 right-2.5 flex h-9 w-9 items-center justify-center rounded-lg bg-black/55 text-white backdrop-blur-md border border-white/15 opacity-90 hover:opacity-100 hover:bg-black/80 transition-all"
            >
              <Maximize2 className="h-4 w-4" />
            </button>

            {/* Primary play / preview click area */}
            <button
              type="button"
              onClick={() => {
                if (video.embedSupported) {
                  onTogglePlay(video.id);
                } else {
                  onExpand(video);
                }
              }}
              aria-label={
                video.embedSupported
                  ? `@${video.authorHandle} videosunu sesli oynat`
                  : `@${video.authorHandle} video detayını aç`
              }
              className="absolute inset-0 flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#A855F7]"
            >
              <span className="flex h-14 w-14 items-center justify-center rounded-full bg-black/55 text-white border border-white/25 backdrop-blur-md transition-all duration-200 group-hover:scale-110 group-hover:border-[#A855F7] group-hover:bg-[#A855F7]/80 shadow-[0_8px_28px_rgba(0,0,0,0.45)]">
                <Play className="h-6 w-6 translate-x-[1px] fill-current" />
              </span>
            </button>

            {/* Bottom overlay metadata preview */}
            <div className="pointer-events-none absolute inset-x-0 bottom-0 p-3.5">
              <p className="text-xs font-semibold text-white truncate">
                @{video.authorHandle}
              </p>
              <p className="mt-1 text-xs text-zinc-200/95 line-clamp-2 leading-relaxed">
                {video.title}
              </p>
              {!video.embedSupported && (
                <p className="mt-1.5 text-[11px] text-[#EC4899]">
                  Gömülü oynatma kısıtlı — TikTok’ta açabilirsiniz
                </p>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Card editorial metadata & actions */}
      <div className="flex flex-1 flex-col p-4">
        {/* Creator & quiet unboxed metadata */}
        <div className="flex items-center justify-between gap-2">
          <a
            href={safeAuthorUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sm font-semibold text-white hover:text-[#38BDF8] transition-colors truncate"
          >
            @{video.authorHandle}
          </a>
          <span className="font-mono-tabular text-xs font-medium text-[#A855F7] whitespace-nowrap shrink-0">
            %{video.relevanceScore}
          </span>
        </div>

        <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-zinc-400">
          <span>{video.category}</span>
          <span aria-hidden="true">·</span>
          <span>{formatLanguageLabel(video.detectedLanguage)}</span>
          {formattedDate && (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-mono-tabular">{formattedDate}</span>
            </>
          )}
        </div>

        {/* Full caption snippet */}
        <p className="mt-2.5 text-sm leading-relaxed text-zinc-200 line-clamp-3">
          {video.title}
        </p>

        {/* Semantic relevance reason */}
        <p className="mt-2 text-xs leading-relaxed text-zinc-400 line-clamp-2">
          {video.matchReason}
        </p>

        {/* Verified metrics row (strictly honest: never fabricated) */}
        <div className="mt-3 pt-3 border-t border-white/[0.06] flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-zinc-300 font-mono-tabular">
          {hasAnyMetric ? (
            <>
              {video.metrics.likes !== null && (
                <span className="inline-flex items-center gap-1" title="Beğeni">
                  <Heart className="h-3.5 w-3.5 text-[#EC4899]" />
                  {formatCompactNumber(video.metrics.likes)}
                </span>
              )}
              {video.metrics.views !== null && (
                <span className="inline-flex items-center gap-1" title="Görüntülenme">
                  <Eye className="h-3.5 w-3.5 text-[#38BDF8]" />
                  {formatCompactNumber(video.metrics.views)}
                </span>
              )}
              {video.metrics.comments !== null && (
                <span className="inline-flex items-center gap-1" title="Yorum">
                  <MessageCircle className="h-3.5 w-3.5 text-[#A855F7]" />
                  {formatCompactNumber(video.metrics.comments)}
                </span>
              )}
            </>
          ) : (
            <span className="text-zinc-500 font-body">
              {video.verifiedByOembed
                ? 'Resmi oEmbed doğrulandı · Sayaçlar TikTok’ta'
                : 'Dizin doğrulandı · Sayaçlar TikTok’ta'}
            </span>
          )}
        </div>

        {/* Action buttons */}
        <div className="mt-auto pt-3.5 flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => (video.embedSupported ? onTogglePlay(video.id) : onExpand(video))}
            className={`inline-flex flex-1 min-h-[38px] items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition-all duration-150 whitespace-nowrap shrink-0 ${
              isPlaying
                ? 'bg-[#EC4899]/20 text-[#F9A8D4] border border-[#EC4899]/40'
                : 'bg-white/[0.08] text-white border border-white/[0.1] hover:border-[#A855F7]/60 hover:bg-[#A855F7]/20'
            }`}
          >
            {isPlaying ? (
              <>
                <Pause className="h-3.5 w-3.5" />
                Durdur
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5 fill-current" />
                İzle
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleCopy}
            aria-label="Video bağlantısını kopyala"
            title="Bağlantıyı kopyala"
            className="inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-lg border border-white/[0.09] bg-white/[0.03] text-zinc-300 hover:border-white/[0.2] hover:text-white transition-colors shrink-0"
          >
            {copied ? (
              <Check className="h-4 w-4 text-[#38BDF8]" />
            ) : (
              <Copy className="h-4 w-4" />
            )}
          </button>

          <button
            type="button"
            onClick={() => onToggleSave(video)}
            aria-label={isSaved ? 'Kaydedilenlerden çıkar' : 'Videoyu kaydet'}
            title={isSaved ? 'Kaydedilenlerden çıkar' : 'Kaydet'}
            className={`inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-lg border transition-colors shrink-0 ${
              isSaved
                ? 'border-[#A855F7]/60 bg-[#A855F7]/20 text-[#E9D5FF]'
                : 'border-white/[0.09] bg-white/[0.03] text-zinc-300 hover:border-white/[0.2] hover:text-white'
            }`}
          >
            <Bookmark className={`h-4 w-4 ${isSaved ? 'fill-current' : ''}`} />
          </button>

          <a
            href={safeVideoUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="TikTok’ta aç"
            title="TikTok’ta aç"
            className="inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-lg border border-white/[0.09] bg-white/[0.03] text-zinc-300 hover:border-[#38BDF8]/50 hover:text-[#38BDF8] transition-colors shrink-0"
          >
            <ExternalLink className="h-4 w-4" />
          </a>
        </div>
      </div>
    </article>
  );
}
