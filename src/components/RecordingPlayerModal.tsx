import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Download,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  ShieldCheck,
  Volume2,
  VolumeX,
  Wrench,
  X,
} from 'lucide-react';
import type { LiveRecordingRecord } from '../types.ts';
import { apiUrl } from '../utils/api.ts';
import { formatBytes, formatDuration } from '../utils/storage.ts';

interface RecordingPlayerModalProps {
  recording: LiveRecordingRecord | null;
  isRepairing: boolean;
  onClose: () => void;
  onOpenDownload: (rec: LiveRecordingRecord) => void;
  onRepair: (id: string) => void;
}

export function RecordingPlayerModal({
  recording,
  isRepairing,
  onClose,
  onOpenDownload,
  onRepair,
}: RecordingPlayerModalProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [playbackError, setPlaybackError] = useState<string | null>(null);

  useEffect(() => {
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(recording?.durationSec || 0);
    setBufferedEnd(0);
    setPlaybackError(null);
  }, [recording?.id, recording?.durationSec, recording?.lastVerifiedAt]);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  if (!recording) return null;

  const togglePlay = () => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) {
      void el.play().catch(() => {
        setPlaybackError('Tarayıcı bu videoyu oynatamadı. FFmpeg ile onarmayı deneyin.');
      });
    } else {
      el.pause();
    }
  };

  const skip = (deltaSec: number) => {
    const el = videoRef.current;
    if (!el) return;
    const target = Math.max(0, Math.min(el.duration || duration || 0, el.currentTime + deltaSec));
    el.currentTime = target;
    setCurrentTime(target);
  };

  const handleSeek = (val: number) => {
    const el = videoRef.current;
    if (!el || !Number.isFinite(val)) return;
    el.currentTime = val;
    setCurrentTime(val);
  };

  const toggleMute = () => {
    const el = videoRef.current;
    const next = !isMuted;
    setIsMuted(next);
    if (el) el.muted = next;
  };

  const toggleFullscreen = async () => {
    const box = containerRef.current;
    if (!box) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (typeof box.requestFullscreen === 'function') {
        await box.requestFullscreen();
      }
    } catch {
      // ignore unsupported fullscreen
    }
  };

  const effectiveDuration = duration > 0 ? duration : recording.durationSec || 1;
  const progressPct = Math.min(100, Math.max(0, (currentTime / effectiveDuration) * 100));
  const bufferedPct = Math.min(100, Math.max(0, (bufferedEnd / effectiveDuration) * 100));

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`@${recording.handle} kayıt oynatıcı`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/92 backdrop-blur-md p-2 sm:p-6"
    >
      <div
        ref={containerRef}
        className="relative flex w-full max-w-2xl flex-col overflow-hidden rounded-3xl border border-white/[0.14] bg-[#08080D] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] px-4 py-3">
          <div className="min-w-0">
            <p className="font-display text-sm font-bold text-white truncate">
              {recording.customTitle || recording.title}
            </p>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] font-mono-tabular text-zinc-400">
              <span className="text-[#38BDF8]">@{recording.handle}</span>
              <span>· {recording.resolution || 'MP4'}</span>
              {recording.fps ? <span>· {recording.fps} FPS</span> : null}
              {recording.vcodec ? <span>· {recording.vcodec.toUpperCase()}</span> : null}
              {recording.audioSampleRate ? (
                <span>
                  · {(recording.acodec || 'AAC').toUpperCase()}{' '}
                  {Math.round(recording.audioSampleRate / 1000)} kHz
                </span>
              ) : null}
              <span>· {formatBytes(recording.fileSizeBytes)}</span>
              {recording.integrityVerified && (
                <span className="inline-flex items-center gap-0.5 text-emerald-300">
                  <ShieldCheck className="h-3 w-3" />
                  {recording.moovFastStart ? 'FastStart' : 'MP4'}
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => onOpenDownload(recording)}
              className="inline-flex items-center gap-1 rounded-lg bg-[#38BDF8] px-3 py-1.5 text-xs font-bold text-black hover:bg-[#7DD3FC]"
            >
              <Download className="h-3.5 w-3.5" />
              İNDİR
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Oynatıcıyı kapat"
              className="rounded-lg border border-white/15 p-1.5 text-zinc-300 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Real Video Surface */}
        <div className="relative bg-black flex items-center justify-center max-h-[66dvh] min-h-[240px]">
          <video
            key={`${recording.id}-${recording.lastVerifiedAt || 'v1'}`}
            ref={videoRef}
            src={apiUrl(recording.fileUrl)}
            poster={recording.thumbUrl ? apiUrl(recording.thumbUrl) : undefined}
            playsInline
            autoPlay
            muted={isMuted}
            onClick={togglePlay}
            onLoadedMetadata={(e) => {
              const el = e.currentTarget;
              if (Number.isFinite(el.duration) && el.duration > 0) {
                setDuration(el.duration);
              }
            }}
            onTimeUpdate={(e) => {
              const el = e.currentTarget;
              setCurrentTime(el.currentTime || 0);
              if (el.buffered.length > 0) {
                setBufferedEnd(el.buffered.end(el.buffered.length - 1));
              }
            }}
            onPlay={() => {
              setIsPlaying(true);
              setPlaybackError(null);
            }}
            onPause={() => setIsPlaying(false)}
            onEnded={() => setIsPlaying(false)}
            onError={() => {
              setIsPlaying(false);
              setPlaybackError(
                'Video oynatılamadı. MP4 kapsayıcısı veya codec uyumsuz olabilir; FFmpeg ile onarmayı deneyin.'
              );
            }}
            className="max-h-[66dvh] w-full object-contain cursor-pointer"
          />

          {playbackError && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/90 p-6 text-center">
              <AlertTriangle className="h-9 w-9 text-[#FCA5A5]" />
              <p className="mt-2 font-display text-sm font-bold text-white">
                Oynatma Hatası
              </p>
              <p className="mt-1 max-w-sm text-xs text-zinc-300 leading-relaxed">
                {playbackError}
              </p>
              <button
                type="button"
                disabled={isRepairing}
                onClick={() => onRepair(recording.id)}
                className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#A855F7] to-[#38BDF8] px-4 py-2 text-xs font-bold text-white hover:opacity-95 disabled:opacity-50"
              >
                <Wrench className={`h-3.5 w-3.5 ${isRepairing ? 'animate-spin' : ''}`} />
                {isRepairing ? 'Onarılıyor…' : 'FFmpeg ile Onar'}
              </button>
            </div>
          )}
        </div>

        {/* Custom Controls Bar */}
        <div className="border-t border-white/[0.08] bg-[#0B0B12] px-4 py-3 space-y-2.5">
          {/* Interactive Timeline Scrubber */}
          <div className="relative flex items-center h-5">
            <div className="pointer-events-none absolute inset-x-0 h-1.5 rounded-full bg-white/[0.12] overflow-hidden">
              <div
                className="absolute inset-y-0 left-0 bg-white/[0.22]"
                style={{ width: `${bufferedPct}%` }}
              />
              <div
                className="absolute inset-y-0 left-0 bg-gradient-to-r from-[#A855F7] to-[#38BDF8]"
                style={{ width: `${progressPct}%` }}
              />
            </div>
            <input
              type="range"
              min={0}
              max={effectiveDuration}
              step={0.1}
              value={Math.min(currentTime, effectiveDuration)}
              onChange={(e) => handleSeek(Number(e.target.value))}
              aria-label="Video zaman çubuğu"
              className="relative z-10 h-5 w-full cursor-pointer appearance-none bg-transparent accent-[#38BDF8]"
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={togglePlay}
                aria-label={isPlaying ? 'Duraklat' : 'Oynat'}
                className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/[0.1] text-white hover:bg-white/[0.18]"
              >
                {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 fill-current" />}
              </button>

              <button
                type="button"
                onClick={() => skip(-10)}
                aria-label="10 saniye geri sar"
                title="-10 sn"
                className="inline-flex h-9 items-center gap-0.5 rounded-xl border border-white/10 bg-white/[0.04] px-2 text-[11px] font-mono-tabular text-zinc-200 hover:bg-white/[0.1]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                10
              </button>

              <button
                type="button"
                onClick={() => skip(10)}
                aria-label="10 saniye ileri sar"
                title="+10 sn"
                className="inline-flex h-9 items-center gap-0.5 rounded-xl border border-white/10 bg-white/[0.04] px-2 text-[11px] font-mono-tabular text-zinc-200 hover:bg-white/[0.1]"
              >
                10
                <RotateCw className="h-3.5 w-3.5" />
              </button>

              <span className="ml-1.5 text-[11px] font-mono-tabular text-zinc-300">
                {formatDuration(currentTime)} / {formatDuration(effectiveDuration)}
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={toggleMute}
                aria-label={isMuted ? 'Sesi aç' : 'Sesi kapat'}
                className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-zinc-200 hover:bg-white/[0.1]"
              >
                {isMuted ? (
                  <VolumeX className="h-4 w-4 text-[#EC4899]" />
                ) : (
                  <Volume2 className="h-4 w-4 text-[#38BDF8]" />
                )}
              </button>

              <button
                type="button"
                onClick={() => void toggleFullscreen()}
                aria-label={isFullscreen ? 'Tam ekrandan çık' : 'Tam ekran'}
                className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-zinc-200 hover:bg-white/[0.1]"
              >
                {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
              </button>
            </div>
          </div>

          {recording.sha256 && (
            <p className="truncate text-[10px] font-mono-tabular text-zinc-500">
              SHA-256: {recording.sha256}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
