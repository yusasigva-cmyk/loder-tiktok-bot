import { useEffect, useRef, useState } from 'react';
import {
  Bookmark,
  Check,
  Copy,
  ExternalLink,
  Eye,
  Heart,
  MessageCircle,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { TikTokVideoItem } from '../types.ts';
import {
  formatCompactNumber,
  formatLanguageLabel,
  formatTurkishDate,
  isSafeExternalUrl,
} from '../utils/format.ts';

interface ExpandedPlayerModalProps {
  video: TikTokVideoItem | null;
  isSaved: boolean;
  onClose: () => void;
  onToggleSave: (video: TikTokVideoItem) => void;
  onCopyLink: (video: TikTokVideoItem) => void;
}

export function ExpandedPlayerModal({
  video,
  isSaved,
  onClose,
  onToggleSave,
  onCopyLink,
}: ExpandedPlayerModalProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [iframeLoading, setIframeLoading] = useState(true);
  const [isMuted, setIsMuted] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!video) return;
    setIframeLoading(true);
    setIsMuted(false);

    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', handleKey);
    return () => {
      document.body.style.overflow = '';
      window.removeEventListener('keydown', handleKey);
    };
  }, [video, onClose]);

  if (!video) return null;

  const safeVideoUrl = isSafeExternalUrl(video.url) ? video.url : '#';
  const safeAuthorUrl = isSafeExternalUrl(video.authorUrl) ? video.authorUrl : safeVideoUrl;
  const formattedDate = formatTurkishDate(video.publishedAt);
  const playableUrl = `${video.embedUrl}&autoplay=1`;

  const handleToggleMute = () => {
    const next = !isMuted;
    setIsMuted(next);
    try {
      iframeRef.current?.contentWindow?.postMessage(
        { 'x-tiktok-player': true, type: next ? 'mute' : 'unMute' },
        'https://www.tiktok.com'
      );
    } catch {
      // Ignore cross-origin timing error
    }
  };

  const handleCopy = () => {
    onCopyLink(video);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const hasAnyMetric =
    video.metrics.likes !== null ||
    video.metrics.views !== null ||
    video.metrics.comments !== null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`@${video.authorHandle} video ön izleme penceresi`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/88 p-3 sm:p-6 backdrop-blur-lg animate-fade-up"
      onClick={onClose}
    >
      <div
        className="relative flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-white/[0.12] bg-[#0B0B10] shadow-[0_28px_100px_rgba(0,0,0,0.8)] md:flex-row"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Ön izlemeyi kapat"
          className="absolute top-3 right-3 z-30 flex h-9 w-9 items-center justify-center rounded-lg bg-black/70 text-zinc-200 border border-white/15 hover:bg-white/15 hover:text-white transition-colors"
        >
          <X className="h-5 w-5" />
        </button>

        {/* Left: Large 9:16 video viewport */}
        <div className="relative flex items-center justify-center bg-black md:w-[380px] lg:w-[410px] shrink-0">
          <div className="relative aspect-[9/16] w-full max-h-[58vh] md:max-h-[86vh] overflow-hidden bg-black">
            {video.embedSupported ? (
              <>
                {iframeLoading && (
                  <div className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-[#08080D] animate-shimmer">
                    <div className="h-10 w-10 rounded-full border-2 border-white/15 border-t-[#A855F7] border-r-[#38BDF8] animate-spin-smooth" />
                    <p className="mt-3 text-xs text-zinc-300">Oynatıcı hazırlanıyor</p>
                  </div>
                )}

                <iframe
                  ref={iframeRef}
                  src={playableUrl}
                  title={`@${video.authorHandle} büyük TikTok ön izleme`}
                  allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
                  allowFullScreen
                  sandbox="allow-scripts allow-same-origin allow-popups allow-presentation allow-forms"
                  onLoad={() => setIframeLoading(false)}
                  className="h-full w-full border-0 bg-black"
                />

                <button
                  type="button"
                  onClick={handleToggleMute}
                  aria-label={isMuted ? 'Sesi aç' : 'Sesi kapat'}
                  className="absolute bottom-3 right-3 z-20 flex h-9 items-center gap-1.5 rounded-lg bg-black/75 px-3 text-xs font-medium text-white border border-white/15 backdrop-blur-md hover:bg-black/90 transition-colors"
                >
                  {isMuted ? (
                    <>
                      <VolumeX className="h-4 w-4 text-[#EC4899]" />
                      Sessiz
                    </>
                  ) : (
                    <>
                      <Volume2 className="h-4 w-4 text-[#38BDF8]" />
                      Ses Açık
                    </>
                  )}
                </button>
              </>
            ) : (
              <div className="flex h-full flex-col items-center justify-center p-6 text-center">
                <p className="text-sm font-medium text-white">
                  Bu video gömülü oynatmaya izin vermiyor.
                </p>
                <p className="mt-2 text-xs text-zinc-400">
                  İçerik üreticisinin gizlilik ayarı nedeniyle doğrudan TikTok üzerinde izleyebilirsiniz.
                </p>
                <a
                  href={safeVideoUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-5 inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-[#A855F7] to-[#EC4899] px-5 py-2.5 text-sm font-semibold text-white"
                >
                  TikTok’ta İzle
                  <ExternalLink className="h-4 w-4" />
                </a>
              </div>
            )}
          </div>
        </div>

        {/* Right: Video context, semantic reasoning & actions */}
        <div className="flex flex-1 flex-col overflow-y-auto p-5 sm:p-7">
          <div className="pr-10">
            <a
              href={safeAuthorUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="font-display text-lg font-bold text-white hover:text-[#38BDF8] transition-colors"
            >
              {video.authorName}
            </a>
            <p className="text-sm text-zinc-400">@{video.authorHandle}</p>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-400">
            <span className="font-mono-tabular text-[#A855F7]">
              %{video.relevanceScore} uyum
            </span>
            <span aria-hidden="true">·</span>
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

          <div className="mt-5 border-t border-white/[0.08] pt-5">
            <h3 className="text-xs font-semibold text-zinc-400 mb-2">
              Video Açıklaması
            </h3>
            <p className="text-sm sm:text-[15px] leading-relaxed text-zinc-100 whitespace-pre-wrap">
              {video.title}
            </p>
          </div>

          <div className="mt-5 border-t border-white/[0.08] pt-5">
            <h3 className="text-xs font-semibold text-zinc-400 mb-2">
              Neden Seçildi?
            </h3>
            <p className="text-sm leading-relaxed text-zinc-300">
              {video.matchReason}
            </p>
            <p className="mt-2 text-xs text-zinc-500">
              Keşif ekseni: {video.sourceAngle}
            </p>
          </div>

          <div className="mt-5 border-t border-white/[0.08] pt-5">
            <h3 className="text-xs font-semibold text-zinc-400 mb-2">
              Doğrulanmış İstatistikler
            </h3>
            {hasAnyMetric ? (
              <div className="flex flex-wrap items-center gap-5 text-sm font-mono-tabular text-zinc-100">
                {video.metrics.likes !== null && (
                  <span className="inline-flex items-center gap-1.5">
                    <Heart className="h-4 w-4 text-[#EC4899]" />
                    {formatCompactNumber(video.metrics.likes)} beğeni
                  </span>
                )}
                {video.metrics.views !== null && (
                  <span className="inline-flex items-center gap-1.5">
                    <Eye className="h-4 w-4 text-[#38BDF8]" />
                    {formatCompactNumber(video.metrics.views)} görüntülenme
                  </span>
                )}
                {video.metrics.comments !== null && (
                  <span className="inline-flex items-center gap-1.5">
                    <MessageCircle className="h-4 w-4 text-[#A855F7]" />
                    {formatCompactNumber(video.metrics.comments)} yorum
                  </span>
                )}
              </div>
            ) : (
              <p className="text-xs text-zinc-500 leading-relaxed">
                TikTok’un resmi oEmbed servisi herkese açık beğeni, görüntülenme ve yorum sayılarını sağlamadığı için bu alanda uydurma veri gösterilmez.
              </p>
            )}
          </div>

          <div className="mt-auto pt-6 flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl border border-white/[0.12] bg-white/[0.06] px-4 py-2 text-sm font-medium text-white hover:bg-white/[0.12] transition-colors whitespace-nowrap shrink-0"
            >
              {copied ? (
                <>
                  <Check className="h-4 w-4 text-[#38BDF8]" />
                  Kopyalandı
                </>
              ) : (
                <>
                  <Copy className="h-4 w-4" />
                  Bağlantıyı Kopyala
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => onToggleSave(video)}
              className={`inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl border px-4 py-2 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                isSaved
                  ? 'border-[#A855F7]/60 bg-[#A855F7]/20 text-white'
                  : 'border-white/[0.12] bg-white/[0.04] text-zinc-200 hover:bg-white/[0.1]'
              }`}
            >
              <Bookmark className={`h-4 w-4 ${isSaved ? 'fill-current text-[#A855F7]' : ''}`} />
              {isSaved ? 'Kaydedildi' : 'Kaydet'}
            </button>

            <a
              href={safeVideoUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#A855F7] via-[#7C3AED] to-[#EC4899] px-5 py-2 text-sm font-semibold text-white hover:brightness-110 transition-all whitespace-nowrap shrink-0"
            >
              TikTok’ta Aç
              <ExternalLink className="h-4 w-4" />
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}
