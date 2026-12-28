import { Bookmark, ExternalLink, Heart, MessageCircle, Share2, X } from 'lucide-react';
import type { TikTokVideoItem } from '../types.ts';
import { formatCompactNumber, isSafeExternalUrl } from '../utils/format.ts';

interface CommentsSheetProps {
  video: TikTokVideoItem | null;
  onClose: () => void;
  onShare: (video: TikTokVideoItem) => void;
}

export function CommentsSheet({ video, onClose, onShare }: CommentsSheetProps) {
  if (!video) return null;
  const safeVideoUrl = isSafeExternalUrl(video.url) ? video.url : '#';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Video etkileşimleri ve yorumlar"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 backdrop-blur-sm sm:items-center sm:p-4 animate-fade-up"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-t-2xl sm:rounded-2xl border border-white/[0.12] bg-[#0C0C12] p-5 sm:p-6 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-white/[0.08] pb-3.5">
          <div className="flex items-center gap-2">
            <MessageCircle className="h-5 w-5 text-[#38BDF8]" />
            <h2 className="font-display text-base font-bold text-white">
              Yorumlar ve Etkileşim
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Kapat"
            className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.08] hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Real verified counters */}
        <div className="mt-4 grid grid-cols-3 gap-2 rounded-xl border border-white/[0.07] bg-black/40 p-3 text-center">
          <div>
            <Heart className="mx-auto h-4 w-4 text-[#EC4899]" />
            <p className="mt-1 font-mono-tabular text-sm font-bold text-white">
              {video.metrics.likes !== null ? formatCompactNumber(video.metrics.likes) : '—'}
            </p>
            <p className="text-[11px] text-zinc-400">Beğeni</p>
          </div>
          <div>
            <MessageCircle className="mx-auto h-4 w-4 text-[#38BDF8]" />
            <p className="mt-1 font-mono-tabular text-sm font-bold text-white">
              {video.metrics.comments !== null ? formatCompactNumber(video.metrics.comments) : '—'}
            </p>
            <p className="text-[11px] text-zinc-400">Yorum</p>
          </div>
          <div>
            <Bookmark className="mx-auto h-4 w-4 text-[#A855F7]" />
            <p className="mt-1 font-mono-tabular text-sm font-bold text-white">
              {video.metrics.saves !== null ? formatCompactNumber(video.metrics.saves) : '—'}
            </p>
            <p className="text-[11px] text-zinc-400">Kaydetme</p>
          </div>
        </div>

        <p className="mt-4 text-sm leading-relaxed text-zinc-300">
          TikTok’un herkese açık arayüzü üçüncü taraf yorum metinlerini sağlamadığı için sahte yorum gösterilmez. Gerçek yorumları okumak veya yanıtlamak için videoyu doğrudan TikTok’ta açabilirsiniz.
        </p>

        <div className="mt-5 flex items-center gap-2">
          <a
            href={safeVideoUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex flex-1 min-h-[42px] items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#A855F7] to-[#38BDF8] text-sm font-semibold text-white hover:brightness-110"
          >
            Yorumları TikTok’ta Gör
            <ExternalLink className="h-4 w-4" />
          </a>
          <button
            type="button"
            onClick={() => onShare(video)}
            className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-white/[0.12] bg-white/[0.05] px-4 text-sm font-medium text-white hover:bg-white/[0.1]"
          >
            <Share2 className="h-4 w-4" />
            Paylaş
          </button>
        </div>
      </div>
    </div>
  );
}
