import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  Image as ImageIcon,
  Pause,
  Play,
  ShieldCheck,
  X,
} from 'lucide-react';
import type {
  DownloadHistoryEntry,
  DownloadInfoResponse,
  TikTokVideoItem,
  VideoQualityOption,
} from '../types.ts';
import { apiUrl } from '../utils/api.ts';
import { isSafeExternalUrl } from '../utils/format.ts';
import { formatBytes, formatDuration } from '../utils/storage.ts';

interface DownloadSheetProps {
  video: TikTokVideoItem | null;
  preferredQuality: 'highest' | '720p' | '540p';
  onClose: () => void;
  onRecordDownload: (entry: DownloadHistoryEntry) => void;
  onToast: (message: string) => void;
}

type DownloadStatus = 'idle' | 'downloading' | 'paused' | 'completed' | 'error';

export function DownloadSheet({
  video,
  preferredQuality,
  onClose,
  onRecordDownload,
  onToast,
}: DownloadSheetProps) {
  const [loadingInfo, setLoadingInfo] = useState(false);
  const [info, setInfo] = useState<DownloadInfoResponse | null>(null);
  const [infoError, setInfoError] = useState<string | null>(null);
  const [selectedQualityId, setSelectedQualityId] = useState<string>('');

  const [status, setStatus] = useState<DownloadStatus>('idle');
  const [progress, setProgress] = useState(0);
  const [receivedBytes, setReceivedBytes] = useState(0);
  const [totalBytes, setTotalBytes] = useState<number | null>(null);
  const [speedMBs, setSpeedMBs] = useState<number>(0);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const receivedRef = useRef<number>(0);
  const totalRef = useRef<number | null>(null);
  const activeQualityRef = useRef<VideoQualityOption | null>(null);

  useEffect(() => {
    if (!video) return;

    setStatus('idle');
    setProgress(0);
    setReceivedBytes(0);
    setTotalBytes(null);
    setDownloadError(null);
    chunksRef.current = [];
    receivedRef.current = 0;
    totalRef.current = null;
    setInfoError(null);
    setLoadingInfo(true);

    const controller = new AbortController();
    fetch(
      apiUrl(
        `/api/video/download-info/${encodeURIComponent(video.id)}?handle=${encodeURIComponent(
          video.authorHandle
        )}`
      ),
      { signal: controller.signal }
    )
      .then(async (res) => {
        const data = (await res.json()) as DownloadInfoResponse & { error?: string };
        if (!res.ok) throw new Error(data.error || 'İndirme bilgileri alınamadı.');
        setInfo(data);

        const list = data.qualities ?? [];
        if (list.length > 0) {
          let chosen = list[0];
          if (preferredQuality === '720p') {
            chosen =
              list.find((q) => {
                const s = q.width > 0 && q.height > 0 ? Math.min(q.width, q.height) : q.height;
                return s >= 720 && s < 1080;
              }) || list[0];
          } else if (preferredQuality === '540p') {
            chosen =
              list.find((q) => {
                const s = q.width > 0 && q.height > 0 ? Math.min(q.width, q.height) : q.height;
                return s >= 480 && s < 720;
              }) || list[0];
          }
          setSelectedQualityId(chosen.id);
        }
      })
      .catch((err) => {
        if (err instanceof Error && err.name === 'AbortError') return;
        setInfoError(err instanceof Error ? err.message : 'İndirme bilgileri alınamadı.');
      })
      .finally(() => setLoadingInfo(false));

    return () => {
      controller.abort();
      abortRef.current?.abort();
    };
  }, [preferredQuality, video]);

  if (!video) return null;

  const selectedQuality =
    info?.qualities.find((q) => q.id === selectedQualityId) || info?.qualities[0] || null;

  const triggerBlobSave = (blob: Blob, filename: string) => {
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
  };

  const startOrResumeDownload = async (resume: boolean) => {
    if (!info || !info.downloadAllowed || !selectedQuality) return;

    if (!resume) {
      chunksRef.current = [];
      receivedRef.current = 0;
      totalRef.current = selectedQuality.sizeBytes ?? null;
      setReceivedBytes(0);
      setTotalBytes(selectedQuality.sizeBytes ?? null);
      setProgress(0);
    }
    activeQualityRef.current = selectedQuality;
    setDownloadError(null);
    setStatus('downloading');

    const controller = new AbortController();
    abortRef.current = controller;

    const url = apiUrl(
      `/api/video/download/${encodeURIComponent(video.id)}?quality=${encodeURIComponent(
        selectedQuality.id
      )}&handle=${encodeURIComponent(video.authorHandle)}`
    );

    const headers: Record<string, string> = {};
    if (resume && receivedRef.current > 0) {
      headers.Range = `bytes=${receivedRef.current}-`;
    }

    const startTime = Date.now();
    const startBytes = receivedRef.current;

    try {
      const res = await fetch(url, { headers, signal: controller.signal });
      if (!res.ok && res.status !== 206) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || 'Video indirme bağlantısı başarısız oldu.');
      }

      const contentRange = res.headers.get('content-range');
      if (contentRange) {
        const m = contentRange.match(/\/(\d+)$/);
        if (m) {
          totalRef.current = Number(m[1]);
          setTotalBytes(totalRef.current);
        }
      } else {
        const cl = res.headers.get('content-length');
        if (cl && !resume) {
          totalRef.current = Number(cl);
          setTotalBytes(totalRef.current);
        }
      }

      const reader = res.body?.getReader();
      if (!reader) {
        throw new Error('Tarayıcı akışlı indirmeyi desteklemiyor.');
      }

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunksRef.current.push(value);
          receivedRef.current += value.byteLength;
          setReceivedBytes(receivedRef.current);

          const elapsedSec = Math.max(0.2, (Date.now() - startTime) / 1000);
          setSpeedMBs(((receivedRef.current - startBytes) / (1024 * 1024)) / elapsedSec);

          if (totalRef.current && totalRef.current > 0) {
            setProgress(Math.min(100, Math.round((receivedRef.current / totalRef.current) * 100)));
          }
        }
      }

      const blob = new Blob(chunksRef.current, { type: 'video/mp4' });
      const safeHandle = video.authorHandle.replace(/[^A-Za-z0-9_.-]/g, '') || 'tiktok';
      const filename = `tiktok-${safeHandle}-${video.id}-${selectedQuality.label
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '')}.mp4`;
      triggerBlobSave(blob, filename);

      setProgress(100);
      setStatus('completed');
      onRecordDownload({
        id: `${Date.now()}-${video.id}`,
        videoId: video.id,
        title: video.title,
        authorHandle: video.authorHandle,
        qualityLabel: selectedQuality.label,
        sizeBytes: blob.size,
        status: 'completed',
        downloadedAt: new Date().toISOString(),
        tiktokUrl: video.url,
        thumbnailProxyUrl: video.thumbnailProxyUrl,
      });
      onToast('Video MP4 olarak indirildi ve cihazınıza kaydedildi.');
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        // Intentional pause or cancel
        return;
      }
      const msg = err instanceof Error ? err.message : 'İndirme sırasında bağlantı hatası oluştu.';
      setDownloadError(msg);
      setStatus('error');
      onRecordDownload({
        id: `${Date.now()}-${video.id}`,
        videoId: video.id,
        title: video.title,
        authorHandle: video.authorHandle,
        qualityLabel: selectedQuality.label,
        sizeBytes: receivedRef.current || null,
        status: 'failed',
        errorMessage: msg,
        downloadedAt: new Date().toISOString(),
        tiktokUrl: video.url,
        thumbnailProxyUrl: video.thumbnailProxyUrl,
      });
    }
  };

  const handlePause = () => {
    abortRef.current?.abort();
    setStatus('paused');
  };

  const handleCancel = () => {
    abortRef.current?.abort();
    chunksRef.current = [];
    receivedRef.current = 0;
    setReceivedBytes(0);
    setProgress(0);
    setStatus('idle');
    onToast('İndirme iptal edildi.');
  };

  const coverDownloadUrl = video.thumbnailProxyUrl
    ? `${apiUrl(video.thumbnailProxyUrl)}&download=1`
    : null;
  const safeVideoUrl = isSafeExternalUrl(video.url) ? video.url : '#';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Video indirme seçenekleri"
      onClick={() => {
        abortRef.current?.abort();
        onClose();
      }}
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/80 backdrop-blur-md sm:items-center sm:p-4 animate-fade-up"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-t-2xl sm:rounded-2xl border border-white/[0.12] bg-[#0C0C12] p-5 sm:p-6 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-white/[0.08] pb-4">
          <div className="min-w-0">
            <h2 className="font-display text-lg font-bold text-white">
              Videoyu İndir
            </h2>
            <p className="mt-0.5 text-xs text-zinc-400 truncate">
              @{video.authorHandle}
              {video.durationSec ? ` · ${formatDuration(video.durationSec)}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              abortRef.current?.abort();
              onClose();
            }}
            aria-label="Kapat"
            className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.08] hover:text-white transition-colors"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-4">
          {loadingInfo && (
            <div className="flex flex-col items-center py-8 text-center">
              <div className="h-8 w-8 rounded-full border-2 border-white/15 border-t-[#A855F7] animate-spin-smooth" />
              <p className="mt-3 text-xs text-zinc-400">
                Gerçek kalite ve izin bilgileri kontrol ediliyor…
              </p>
            </div>
          )}

          {!loadingInfo && infoError && (
            <div className="rounded-xl border border-[#EC4899]/35 bg-[#160B12] p-4 text-center">
              <AlertCircle className="mx-auto h-6 w-6 text-[#EC4899]" />
              <p className="mt-2 text-sm text-zinc-200">{infoError}</p>
              <a
                href={safeVideoUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-4 inline-flex items-center gap-2 rounded-xl bg-white/10 px-4 py-2 text-xs font-semibold text-white hover:bg-white/15"
              >
                TikTok’ta Aç
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            </div>
          )}

          {!loadingInfo && info && (
            <>
              {/* Transparency status note */}
              <div className="flex items-start gap-2.5 rounded-xl border border-white/[0.08] bg-white/[0.03] p-3 text-xs text-zinc-300 leading-relaxed">
                <ShieldCheck
                  className={`h-4 w-4 shrink-0 mt-0.5 ${
                    info.downloadAllowed ? 'text-[#38BDF8]' : 'text-[#EC4899]'
                  }`}
                />
                <span>{info.statusNote}</span>
              </div>

              {info.downloadAllowed && info.qualities.length > 0 ? (
                <>
                  <h3 className="mt-4 mb-2 text-xs font-semibold text-zinc-400">
                    Mevcut Gerçek MP4 Kaliteleri
                  </h3>
                  <div className="space-y-2">
                    {info.qualities.map((q) => {
                      const active = selectedQuality?.id === q.id;
                      return (
                        <button
                          key={q.id}
                          type="button"
                          disabled={status === 'downloading' || status === 'paused'}
                          onClick={() => setSelectedQualityId(q.id)}
                          className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-3 text-left transition-all disabled:opacity-60 ${
                            active
                              ? 'border-[#A855F7]/70 bg-[#A855F7]/15 text-white'
                              : 'border-white/[0.08] bg-white/[0.02] text-zinc-300 hover:border-white/[0.2]'
                          }`}
                        >
                          <div>
                            <p className="text-sm font-semibold">{q.label}</p>
                            <p className="text-[11px] text-zinc-400 mt-0.5">
                              {q.resolution} · MP4 · {q.watermarkNote}
                            </p>
                          </div>
                          <span className="font-mono-tabular text-xs text-zinc-300 shrink-0">
                            {q.sizeBytes ? formatBytes(q.sizeBytes) : 'Akış'}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Active download progress */}
                  {(status === 'downloading' || status === 'paused' || status === 'completed') && (
                    <div className="mt-4 rounded-xl border border-white/[0.08] bg-black/40 p-3.5">
                      <div className="flex items-center justify-between text-xs mb-2">
                        <span className="font-medium text-white">
                          {status === 'completed'
                            ? 'İndirme tamamlandı'
                            : status === 'paused'
                            ? 'Duraklatıldı'
                            : 'İndiriliyor…'}
                        </span>
                        <span className="font-mono-tabular text-[#38BDF8]">
                          %{progress}
                        </span>
                      </div>

                      <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-[#A855F7] via-[#38BDF8] to-[#EC4899] transition-all duration-150"
                          style={{ width: `${progress}%` }}
                        />
                      </div>

                      <div className="mt-2 flex items-center justify-between text-[11px] font-mono-tabular text-zinc-400">
                        <span>
                          {formatBytes(receivedBytes)}
                          {totalBytes ? ` / ${formatBytes(totalBytes)}` : ''}
                        </span>
                        {status === 'downloading' && speedMBs > 0 && (
                          <span>{speedMBs.toFixed(1).replace('.', ',')} MB/sn</span>
                        )}
                        {status === 'completed' && (
                          <span className="inline-flex items-center gap-1 text-[#38BDF8]">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Kaydedildi
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                  {status === 'error' && downloadError && (
                    <p className="mt-3 text-xs text-[#F472B6]">{downloadError}</p>
                  )}

                  {/* Primary action buttons */}
                  <div className="mt-5 flex items-center gap-2">
                    {status === 'downloading' ? (
                      <>
                        <button
                          type="button"
                          onClick={handlePause}
                          className="inline-flex flex-1 min-h-[44px] items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/10 text-sm font-semibold text-white hover:bg-white/15"
                        >
                          <Pause className="h-4 w-4" />
                          Duraklat
                        </button>
                        <button
                          type="button"
                          onClick={handleCancel}
                          className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-[#EC4899]/40 px-4 text-sm font-medium text-[#F9A8D4] hover:bg-[#EC4899]/15"
                        >
                          İptal
                        </button>
                      </>
                    ) : status === 'paused' ? (
                      <>
                        <button
                          type="button"
                          onClick={() => startOrResumeDownload(true)}
                          className="inline-flex flex-1 min-h-[44px] items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#A855F7] to-[#38BDF8] text-sm font-semibold text-white hover:brightness-110"
                        >
                          <Play className="h-4 w-4 fill-current" />
                          Devam Et
                        </button>
                        <button
                          type="button"
                          onClick={handleCancel}
                          className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-[#EC4899]/40 px-4 text-sm font-medium text-[#F9A8D4] hover:bg-[#EC4899]/15"
                        >
                          İptal
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => startOrResumeDownload(false)}
                        className="inline-flex flex-1 min-h-[44px] items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#A855F7] via-[#7C3AED] to-[#EC4899] text-sm font-semibold text-white hover:brightness-110 transition-all"
                      >
                        <Download className="h-4 w-4" />
                        {status === 'completed' ? 'Tekrar İndir' : 'MP4 Olarak İndir'}
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <div className="mt-4">
                  <a
                    href={safeVideoUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex w-full min-h-[44px] items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#A855F7] to-[#EC4899] text-sm font-semibold text-white"
                  >
                    TikTok’ta Aç
                    <ExternalLink className="h-4 w-4" />
                  </a>
                </div>
              )}

              {/* Cover image download + open on TikTok */}
              <div className="mt-3 flex items-center gap-2">
                {coverDownloadUrl && (
                  <a
                    href={coverDownloadUrl}
                    download="tiktok-kapak-hd.jpg"
                    className="inline-flex flex-1 min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-white/[0.1] bg-white/[0.04] text-xs font-medium text-zinc-200 hover:bg-white/[0.1]"
                  >
                    <ImageIcon className="h-3.5 w-3.5 text-[#38BDF8]" />
                    Kapak Görseli (JPG)
                  </a>
                )}
                <a
                  href={safeVideoUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex flex-1 min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-white/[0.1] bg-white/[0.04] text-xs font-medium text-zinc-200 hover:bg-white/[0.1]"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  TikTok’ta Gör
                </a>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
