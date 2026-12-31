import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Pause,
  Play,
  RotateCcw,
  Share2,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { LiveRecordingRecord } from '../types.ts';
import { apiUrl } from '../utils/api.ts';
import {
  isRecordingDownloaded,
  isRecordingReady,
  markRecordingDownloaded,
} from '../utils/downloadedTracker.ts';
import { formatBytes, formatDuration } from '../utils/storage.ts';

interface RecordingDownloadModalProps {
  recording: LiveRecordingRecord | null;
  onClose: () => void;
  onToast: (msg: string) => void;
}

type DownloadState = 'idle' | 'downloading' | 'verifying' | 'paused' | 'completed' | 'error';

function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return 'Hesaplanıyor…';
  if (seconds < 1) return 'Tamamlanıyor…';
  if (seconds < 60) return `${Math.ceil(seconds)} sn`;
  const m = Math.floor(seconds / 60);
  const s = Math.ceil(seconds % 60);
  return `${m} dk ${s} sn`;
}

async function computeBlobSha256Hex(blob: Blob): Promise<string | null> {
  try {
    if (typeof crypto === 'undefined' || !crypto.subtle) return null;
    const buffer = await blob.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return null;
  }
}

async function hasValidMp4FtypHeader(blob: Blob): Promise<boolean> {
  if (blob.size < 16) return false;
  try {
    const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
    const boxType = String.fromCharCode(head[4], head[5], head[6], head[7]);
    return boxType === 'ftyp';
  } catch {
    return false;
  }
}

export function RecordingDownloadModal({
  recording,
  onClose,
  onToast,
}: RecordingDownloadModalProps) {
  const abortRef = useRef<AbortController | null>(null);
  const chunksRef = useRef<Uint8Array[]>([]);
  const downloadedRef = useRef(0);
  const totalRef = useRef(0);
  const expectedShaRef = useRef<string | null>(null);
  const startTimeRef = useRef(0);
  const completedBlobRef = useRef<Blob | null>(null);

  const [dlState, setDlState] = useState<DownloadState>('idle');
  const [downloadedBytes, setDownloadedBytes] = useState(0);
  const [totalBytes, setTotalBytes] = useState(0);
  const [etaSec, setEtaSec] = useState<number | null>(null);
  const [speedBps, setSpeedBps] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [verifiedSummary, setVerifiedSummary] = useState<string | null>(null);
  const [prevDownload, setPrevDownload] = useState<ReturnType<typeof isRecordingDownloaded>>(null);

  const resetAll = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    chunksRef.current = [];
    downloadedRef.current = 0;
    totalRef.current = 0;
    expectedShaRef.current = null;
    completedBlobRef.current = null;
    setDownloadedBytes(0);
    setTotalBytes(0);
    setEtaSec(null);
    setSpeedBps(0);
    setErrorMsg(null);
    setVerifiedSummary(null);
    setDlState('idle');
  }, []);

  useEffect(() => {
    resetAll();
    if (recording) {
      setTotalBytes(recording.fileSizeBytes);
      totalRef.current = recording.fileSizeBytes;
      expectedShaRef.current = recording.sha256 || null;
      setPrevDownload(isRecordingDownloaded(recording.id));
    } else {
      setPrevDownload(null);
    }
    return () => {
      if (abortRef.current) abortRef.current.abort();
    };
  }, [recording, resetAll]);

  const triggerFileSave = useCallback((blob: Blob, filename: string) => {
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
  }, []);

  const startOrResume = useCallback(async (forceRestart = false) => {
    if (!recording) return;
    if (!isRecordingReady(recording)) {
      setDlState('error');
      setErrorMsg('Bu kayıt henüz doğrulanmadığı veya oynatılabilir olmadığı için indirilemez.');
      return;
    }

    if (forceRestart) {
      chunksRef.current = [];
      downloadedRef.current = 0;
      completedBlobRef.current = null;
      setDownloadedBytes(0);
      setVerifiedSummary(null);
    }

    setDlState('downloading');
    setErrorMsg(null);

    const ac = new AbortController();
    abortRef.current = ac;
    const resumeFrom = forceRestart ? 0 : downloadedRef.current;
    startTimeRef.current = Date.now();
    let bytesThisRun = 0;

    try {
      const headers: Record<string, string> = {};
      if (resumeFrom > 0) {
        headers.Range = `bytes=${resumeFrom}-`;
      }

      const res = await fetch(apiUrl(recording.downloadUrl), {
        method: 'GET',
        headers,
        signal: ac.signal,
      });

      if (!res.ok && res.status !== 206) {
        throw new Error(
          res.status === 404
            ? 'Kayıt dosyası sunucuda bulunamadı.'
            : 'MP4 dosyası indirilemedi (sunucu yanıt vermedi).'
        );
      }

      const headerSha = res.headers.get('x-file-sha256');
      if (headerSha && headerSha.length >= 32) {
        expectedShaRef.current = headerSha.trim().toLowerCase();
      }

      // If server returned 200 instead of 206 when resuming, restart cleanly
      if (resumeFrom > 0 && res.status === 200) {
        chunksRef.current = [];
        downloadedRef.current = 0;
        setDownloadedBytes(0);
      }

      const contentRange = res.headers.get('content-range');
      if (contentRange) {
        const m = /\/(\d+)$/.exec(contentRange);
        if (m) {
          totalRef.current = Number(m[1]);
          setTotalBytes(Number(m[1]));
        }
      } else {
        const cl = Number(res.headers.get('content-length') || '0');
        if (cl > 0) {
          totalRef.current = (res.status === 206 ? resumeFrom : 0) + cl;
          setTotalBytes(totalRef.current);
        }
      }

      if (!res.body) throw new Error('İndirme veri akışı alınamadı.');
      const reader = res.body.getReader();

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) {
          chunksRef.current.push(value);
          downloadedRef.current += value.byteLength;
          bytesThisRun += value.byteLength;
          setDownloadedBytes(downloadedRef.current);

          const elapsedSec = Math.max(0.25, (Date.now() - startTimeRef.current) / 1000);
          const rate = bytesThisRun / elapsedSec;
          setSpeedBps(rate);

          const remaining = Math.max(0, totalRef.current - downloadedRef.current);
          setEtaSec(rate > 0 ? remaining / rate : null);
        }
      }

      setDlState('verifying');
      const blobParts: BlobPart[] = chunksRef.current.map((c) => new Uint8Array(c));
      const blob = new Blob(blobParts, { type: 'video/mp4' });

      // 1) Byte-length verification
      if (totalRef.current > 0 && blob.size !== totalRef.current) {
        throw new Error(
          `İndirilen dosya eksik (${formatBytes(blob.size)} / ${formatBytes(totalRef.current)}). Yeniden deneyebilirsiniz.`
        );
      }

      // 2) Real MP4 ftyp magic header verification
      const validFtyp = await hasValidMp4FtypHeader(blob);
      if (!validFtyp) {
        throw new Error('İndirilen veri geçerli bir MP4 video başlığı (ftyp) içermiyor.');
      }

      // 3) Optional SHA-256 verification when header/record provides checksum
      let computedSha: string | null = null;
      const expectedSha = expectedShaRef.current?.toLowerCase() || null;
      if (expectedSha) {
        computedSha = await computeBlobSha256Hex(blob);
        if (computedSha && computedSha !== expectedSha) {
          throw new Error('SHA-256 bütünlük doğrulaması başarısız oldu. Lütfen tekrar indirin.');
        }
      }

      completedBlobRef.current = blob;
      setDlState('completed');
      setEtaSec(0);
      setVerifiedSummary(
        computedSha
          ? `MP4 (ftyp) ve SHA-256 doğrulandı (${formatBytes(blob.size)})`
          : `MP4 (ftyp) ve dosya boyutu doğrulandı (${formatBytes(blob.size)})`
      );

      const dlMeta = {
        id: recording.id,
        downloadedAt: new Date().toISOString(),
        sizeBytes: blob.size,
        sha256: computedSha || expectedSha,
      };
      markRecordingDownloaded(dlMeta);
      setPrevDownload(dlMeta);

      const safeName = `tiktok-live-${recording.handle}-${recording.id}.mp4`;
      triggerFileSave(blob, safeName);
      onToast('Doğrulanmış MP4 kaydı cihazınıza indirildi.');

      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        try {
          new Notification(`Kayıt indirildi: @${recording.handle}`, {
            body: `${formatBytes(blob.size)} doğrulanmış MP4 dosyası hazır.`,
          });
        } catch {
          // ignore
        }
      }
    } catch (err) {
      if (ac.signal.aborted) return;
      setDlState('error');
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'İndirme sırasında bağlantı kesildi. Kaldığı yerden sürdürebilirsiniz.'
      );
    } finally {
      if (abortRef.current === ac) abortRef.current = null;
    }
  }, [recording, triggerFileSave, onToast]);

  const handlePause = () => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    setDlState('paused');
    setSpeedBps(0);
    setEtaSec(null);
  };

  const handleSaveToGallery = async () => {
    if (!recording || !completedBlobRef.current) return;
    const safeName = `tiktok-live-${recording.handle}-${recording.id}.mp4`;
    const file = new File([completedBlobRef.current], safeName, { type: 'video/mp4' });
    try {
      if (
        typeof navigator.canShare === 'function' &&
        navigator.canShare({ files: [file] }) &&
        typeof navigator.share === 'function'
      ) {
        await navigator.share({ files: [file], title: recording.customTitle || recording.title });
        onToast('Galeriye kaydetme / paylaşma penceresi açıldı.');
        return;
      }
    } catch {
      // User cancelled or unsupported — fall back to direct save
    }
    triggerFileSave(completedBlobRef.current, safeName);
    onToast('MP4 dosyası cihazınızın İndirilenler klasörüne kaydedildi.');
  };

  if (!recording) return null;

  const ready = isRecordingReady(recording);
  const pct =
    totalBytes > 0 ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)) : 0;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Kayıt MP4 indirme"
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 backdrop-blur-md p-4"
    >
      <div className="w-full max-w-md rounded-2xl border border-white/[0.12] bg-[#0C0C12] p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-bold text-white">MP4 Kayıt İndir</h2>
            <p className="text-xs text-zinc-400 mt-0.5 truncate max-w-[300px]">
              @{recording.handle} — {recording.customTitle || recording.title}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              if (abortRef.current) abortRef.current.abort();
              onClose();
            }}
            aria-label="Kapat"
            className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.08] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Duplicate-download notice */}
        {prevDownload && dlState !== 'completed' && (
          <div className="mt-3 flex items-start gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>
              Bu kayıt daha önce indirildi ({formatBytes(prevDownload.sizeBytes)}). İsterseniz
              aşağıdan tekrar indirebilirsiniz.
            </span>
          </div>
        )}

        {/* Real verified source metadata */}
        <div className="mt-4 grid grid-cols-3 gap-2 rounded-xl border border-white/[0.07] bg-white/[0.02] p-3 text-center">
          <div>
            <p className="text-[10px] text-zinc-500 uppercase">Çözünürlük</p>
            <p className="text-xs font-mono-tabular font-semibold text-white mt-0.5">
              {recording.resolution || recording.qualityActual || '—'}
            </p>
          </div>
          <div>
            <p className="text-[10px] text-zinc-500 uppercase">FPS / Ses</p>
            <p className="text-xs font-mono-tabular font-semibold text-[#7DD3FC] mt-0.5">
              {recording.fps ? `${recording.fps} FPS` : '—'}
              {recording.audioSampleRate ? ` · ${Math.round(recording.audioSampleRate / 1000)}k` : ''}
            </p>
          </div>
          <div>
            <p className="text-[10px] text-zinc-500 uppercase">Süre / Boyut</p>
            <p className="text-xs font-mono-tabular font-semibold text-white mt-0.5">
              {formatDuration(recording.durationSec) || '—'} · {formatBytes(recording.fileSizeBytes)}
            </p>
          </div>
        </div>

        {/* Progress Bar */}
        <div className="mt-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs font-mono-tabular">
            <span className="text-zinc-300">
              {formatBytes(downloadedBytes)} / {formatBytes(totalBytes)}
            </span>
            <span className="font-bold text-[#38BDF8]">
              {dlState === 'verifying' ? 'Doğrulanıyor…' : `%${pct}`}
            </span>
          </div>
          <div className="h-2.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
            <div
              className="h-full rounded-full bg-gradient-to-r from-[#A855F7] via-[#38BDF8] to-[#EC4899] transition-all duration-150"
              style={{ width: `${dlState === 'verifying' ? 100 : pct}%` }}
            />
          </div>
          {dlState === 'downloading' && (
            <div className="flex items-center justify-between text-[11px] font-mono-tabular text-zinc-400">
              <span>{formatBytes(speedBps)}/sn</span>
              <span>Kalan: {formatEta(etaSec)}</span>
            </div>
          )}
        </div>

        {errorMsg && (
          <p className="mt-3 rounded-xl border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-xs text-red-200">
            {errorMsg}
          </p>
        )}

        {dlState === 'completed' && (
          <div className="mt-3 space-y-1.5">
            <div className="flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
              <ShieldCheck className="h-4 w-4 shrink-0" />
              <span>{verifiedSummary || 'İndirme tamamlandı ve doğrulandı.'}</span>
            </div>
            <p className="text-[10px] text-zinc-400 leading-relaxed">
              Not: Tarayıcıda dosya İndirilenler’e kaydedilir veya Paylaş menüsünden Galeri’ye aktarılır.
              Doğrudan Android MediaStore galeri kaydı yalnızca kurulu yerel Android uygulamasında
              desteklenir.
            </p>
          </div>
        )}

        {!ready && dlState === 'idle' && (
          <div className="mt-3 flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>Kayıt henüz doğrulanmadı. İndirme yalnızca HAZIR durumundaki kayıtlarda açılır.</span>
          </div>
        )}

        {/* Controls */}
        <div className="mt-5 flex flex-wrap items-center gap-2">
          {(dlState === 'idle' || dlState === 'paused' || dlState === 'error') && (
            <>
              <button
                type="button"
                disabled={!ready}
                onClick={() => void startOrResume(false)}
                className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#A855F7] to-[#38BDF8] px-4 py-2.5 text-sm font-bold text-white hover:opacity-95 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {dlState === 'paused' || dlState === 'error' ? (
                  <>
                    <Play className="h-4 w-4 fill-current" />
                    {dlState === 'error' ? 'Yeniden Dene / Sürdür' : 'Kaldığı Yerden Devam Et'}
                  </>
                ) : (
                  <>
                    <Download className="h-4 w-4" />
                    {prevDownload ? 'Tekrar İndir' : 'İNDİR'}
                  </>
                )}
              </button>
              {dlState === 'error' && downloadedBytes > 0 && (
                <button
                  type="button"
                  onClick={() => void startOrResume(true)}
                  title="Sıfırdan başlat"
                  className="inline-flex items-center gap-1 rounded-xl border border-white/[0.15] bg-white/[0.06] px-3 py-2.5 text-xs font-semibold text-zinc-200 hover:bg-white/[0.12]"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Baştan
                </button>
              )}
            </>
          )}

          {(dlState === 'downloading' || dlState === 'verifying') && (
            <button
              type="button"
              disabled={dlState === 'verifying'}
              onClick={handlePause}
              className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl border border-white/[0.15] bg-white/[0.08] px-4 py-2.5 text-sm font-semibold text-white hover:bg-white/[0.12] disabled:opacity-50"
            >
              <Pause className="h-4 w-4" />
              {dlState === 'verifying' ? 'Doğrulanıyor…' : 'Duraklat'}
            </button>
          )}

          {dlState === 'completed' && (
            <>
              <button
                type="button"
                onClick={() => void handleSaveToGallery()}
                className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#A855F7] to-[#EC4899] px-4 py-2.5 text-xs font-bold text-white hover:opacity-95"
              >
                <Share2 className="h-4 w-4" />
                Galeriye Kaydet / Paylaş
              </button>
              <button
                type="button"
                onClick={() => {
                  if (completedBlobRef.current && recording) {
                    triggerFileSave(
                      completedBlobRef.current,
                      `tiktok-live-${recording.handle}-${recording.id}.mp4`
                    );
                  }
                }}
                className="rounded-xl border border-white/[0.15] bg-white/[0.06] px-4 py-2.5 text-xs font-semibold text-white hover:bg-white/[0.12]"
              >
                Tekrar Kaydet
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
