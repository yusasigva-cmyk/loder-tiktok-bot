import { ArrowRight, Bookmark, Clock, Trash2 } from 'lucide-react';
import type { SearchHistoryEntry, TikTokVideoItem } from '../types.ts';
import { formatTurkishDate } from '../utils/format.ts';
import { VideoCard } from './VideoCard.tsx';

interface SavedViewProps {
  savedVideos: TikTokVideoItem[];
  activeVideoId: string | null;
  onTogglePlay: (videoId: string) => void;
  onExpand: (video: TikTokVideoItem) => void;
  onToggleSave: (video: TikTokVideoItem) => void;
  onCopyLink: (video: TikTokVideoItem) => void;
  onClearSaved: () => void;
  onGoDiscover: () => void;
}

export function SavedView({
  savedVideos,
  activeVideoId,
  onTogglePlay,
  onExpand,
  onToggleSave,
  onCopyLink,
  onClearSaved,
  onGoDiscover,
}: SavedViewProps) {
  return (
    <section className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-10 sm:py-12">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between border-b border-white/[0.08] pb-5 mb-8">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-white">
            Kaydedilen Videolar
          </h1>
          <p className="mt-1.5 text-sm text-zinc-400">
            Beğendiğiniz ve tekrar izlemek istediğiniz videolar bu cihazda saklanır.
          </p>
        </div>

        {savedVideos.length > 0 && (
          <button
            type="button"
            onClick={onClearSaved}
            className="inline-flex items-center gap-1.5 self-start rounded-lg border border-white/[0.1] px-3.5 py-2 text-xs font-medium text-zinc-300 hover:border-[#EC4899]/50 hover:text-[#F9A8D4] transition-colors whitespace-nowrap shrink-0"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Tümünü Temizle
          </button>
        )}
      </div>

      {savedVideos.length === 0 ? (
        <div className="mx-auto max-w-lg rounded-2xl border border-white/[0.08] bg-[#0C0C11] p-10 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-white/[0.05] text-zinc-400">
            <Bookmark className="h-6 w-6" />
          </div>
          <h2 className="mt-4 font-display text-lg font-semibold text-white">
            Henüz kaydedilmiş video yok
          </h2>
          <p className="mt-2 text-sm text-zinc-400">
            Keşfettiğiniz herhangi bir TikTok videosunun üzerindeki kaydet simgesine dokunarak koleksiyonunuza ekleyebilirsiniz.
          </p>
          <button
            type="button"
            onClick={onGoDiscover}
            className="mt-6 inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-[#A855F7] to-[#EC4899] px-5 py-2.5 text-sm font-semibold text-white hover:brightness-110 transition-all"
          >
            Video Keşfetmeye Başla
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {savedVideos.map((video) => (
            <VideoCard
              key={video.id}
              video={video}
              isPlaying={activeVideoId === video.id}
              isSaved={true}
              onTogglePlay={onTogglePlay}
              onExpand={onExpand}
              onToggleSave={onToggleSave}
              onCopyLink={onCopyLink}
            />
          ))}
        </div>
      )}
    </section>
  );
}

interface HistoryViewProps {
  history: SearchHistoryEntry[];
  onRerunSearch: (query: string, language: 'tr' | 'all') => void;
  onRemoveEntry: (id: string) => void;
  onClearHistory: () => void;
  onGoDiscover: () => void;
}

export function HistoryView({
  history,
  onRerunSearch,
  onRemoveEntry,
  onClearHistory,
  onGoDiscover,
}: HistoryViewProps) {
  return (
    <section className="mx-auto max-w-4xl px-4 sm:px-6 lg:px-8 py-10 sm:py-12">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between border-b border-white/[0.08] pb-5 mb-8">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-white">
            Arama Geçmişi
          </h1>
          <p className="mt-1.5 text-sm text-zinc-400">
            Önceki konu aramalarınıza tek tıkla yeniden ulaşın.
          </p>
        </div>

        {history.length > 0 && (
          <button
            type="button"
            onClick={onClearHistory}
            className="inline-flex items-center gap-1.5 self-start rounded-lg border border-white/[0.1] px-3.5 py-2 text-xs font-medium text-zinc-300 hover:border-[#EC4899]/50 hover:text-[#F9A8D4] transition-colors whitespace-nowrap shrink-0"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Geçmişi Temizle
          </button>
        )}
      </div>

      {history.length === 0 ? (
        <div className="mx-auto max-w-lg rounded-2xl border border-white/[0.08] bg-[#0C0C11] p-10 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-white/[0.05] text-zinc-400">
            <Clock className="h-6 w-6" />
          </div>
          <h2 className="mt-4 font-display text-lg font-semibold text-white">
            Arama geçmişiniz boş
          </h2>
          <p className="mt-2 text-sm text-zinc-400">
            Yaptığınız keşif aramaları burada listelenir ve istediğiniz zaman tekrar çalıştırabilirsiniz.
          </p>
          <button
            type="button"
            onClick={onGoDiscover}
            className="mt-6 inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-[#A855F7] to-[#38BDF8] px-5 py-2.5 text-sm font-semibold text-white hover:brightness-110 transition-all"
          >
            İlk Aramanı Yap
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      ) : (
        <ul className="divide-y divide-white/[0.07] rounded-2xl border border-white/[0.08] bg-[#0C0C11] overflow-hidden">
          {history.map((entry) => (
            <li
              key={entry.id}
              className="flex items-center justify-between gap-4 px-5 py-4 hover:bg-white/[0.03] transition-colors"
            >
              <button
                type="button"
                onClick={() => onRerunSearch(entry.query, entry.language)}
                className="flex flex-1 flex-col text-left min-w-0"
              >
                <span className="font-display text-base font-semibold text-white truncate">
                  {entry.query}
                </span>
                <span className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-zinc-400">
                  <span>{entry.language === 'tr' ? 'Türkçe' : 'Tüm Diller'}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-tabular">{entry.resultCount} video</span>
                  {formatTurkishDate(entry.timestamp) && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-tabular">
                        {formatTurkishDate(entry.timestamp)}
                      </span>
                    </>
                  )}
                </span>
              </button>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => onRerunSearch(entry.query, entry.language)}
                  className="rounded-lg border border-white/[0.1] bg-white/[0.05] px-3 py-1.5 text-xs font-medium text-white hover:border-[#A855F7]/60 transition-colors whitespace-nowrap shrink-0"
                >
                  Tekrar Ara
                </button>
                <button
                  type="button"
                  onClick={() => onRemoveEntry(entry.id)}
                  aria-label="Geçmiş kaydını sil"
                  className="rounded-lg p-2 text-zinc-500 hover:bg-white/[0.06] hover:text-[#F9A8D4] transition-colors"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
