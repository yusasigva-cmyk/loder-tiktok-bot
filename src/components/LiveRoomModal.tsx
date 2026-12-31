import { useCallback, useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import mpegts from 'mpegts.js';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  Eye,
  FolderOpen,
  Heart,
  Info,
  Maximize2,
  MessageSquare,
  Minimize2,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Share2,
  SlidersHorizontal,
  Square,
  Star,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type {
  LiveChatRoomMeta,
  LivePkState,
  LiveRecordingRecord,
  LiveStreamErrorCode,
  LiveStreamOption,
  RecordingQualityPref,
  TikTokLiveStatus,
} from '../types.ts';
import { apiUrl, isExternalApiConfigured } from '../utils/api.ts';
import { audioManager } from '../utils/audioManager.ts';
import { formatCompactNumber, formatTurkishDate, isSafeExternalUrl } from '../utils/format.ts';
import { formatBytes, formatDuration } from '../utils/storage.ts';
import { LiveChatPanel } from './LiveChatPanel.tsx';
import { LivePkScoreBar } from './LivePkScoreBar.tsx';

interface LiveRoomModalProps {
  live: TikTokLiveStatus | null;
  liveList?: TikTokLiveStatus[];
  nicknameHint?: string;
  isFavoriteCreator: boolean;
  activeRecordingForHandle?: LiveRecordingRecord | null;
  recordingDefaultQuality?: RecordingQualityPref;
  onStartRecording?: (
    handle: string,
    quality: RecordingQualityPref,
    exemptFromAutoDelete?: boolean
  ) => Promise<LiveRecordingRecord | null>;
  onPauseRecording?: (id: string) => Promise<void>;
  onResumeRecording?: (id: string) => Promise<void>;
  onStopRecording?: (id: string) => Promise<LiveRecordingRecord | null>;
  onOpenRecordingDownload?: (rec: LiveRecordingRecord) => void;
  onOpenRecordingsArchive?: () => void;
  onSelectLive?: (next: TikTokLiveStatus) => void;
  onClose: () => void;
  onOpenProfile: (handle: string) => void;
  onToggleFavoriteFromLive: (live: TikTokLiveStatus) => void;
  onShareLink: (url: string) => void;
}

type PlayerState =
  | 'verifying'
  | 'loading'
  | 'playing'
  | 'retrying'
  | 'error'
  | 'ended';

const ERROR_TITLES: Record<LiveStreamErrorCode, string> = {
  stream_ended: 'Yayın Sona Erdi',
  missing_stream_url: 'Ön İzleme Akışı Bulunamadı',
  invalid_stream_url: 'Geçersiz Yayın Bağlantısı',
  stream_restricted: 'Yayın Akışı Erişime Kapalı',
  embed_unsupported: 'Embed Oynatma Desteklenmiyor',
  network_error: 'Ağ Bağlantısı Başarısız',
  unsupported_format: 'Video Formatı Desteklenmiyor',
  player_init_failed: 'Oynatıcı Başlatılamıyor',
};

const ERROR_DESCRIPTIONS: Record<LiveStreamErrorCode, string> = {
  stream_ended: 'Bu canlı yayın sona erdi veya yayıncı şu anda çevrimdışı.',
  missing_stream_url:
    'Yayın aktif olarak doğrulandı ancak TikTok bu yayın için oynatılabilir bir video URL’si sağlamıyor.',
  invalid_stream_url:
    'Sağlanan yayın akış adresi geçersiz veya güvenlik doğrulamasından geçemedi.',
  stream_restricted:
    'Bu yayın akışı erişime kapalı (abone özel veya yetkilendirme gerektiren yayın).',
  embed_unsupported:
    'TikTok bu canlı yayın için gömülü oynatıcı (embed) desteğini sunmuyor.',
  network_error:
    'Canlı yayın akış sunucusuna bağlanılamadı. Bağlantınızı kontrol edip yeniden deneyebilirsiniz.',
  unsupported_format:
    'Bu yayının video formatı veya codec yapısı tarayıcı oynatıcısı tarafından desteklenmiyor.',
  player_init_failed:
    'Canlı video oynatıcısı bu cihazda başlatılamadı.',
};

const MAX_AUTO_RETRIES = 2;

export function LiveRoomModal({
  live,
  liveList = [],
  nicknameHint,
  isFavoriteCreator,
  activeRecordingForHandle = null,
  recordingDefaultQuality = 'auto',
  onStartRecording,
  onPauseRecording,
  onResumeRecording,
  onStopRecording,
  onOpenRecordingDownload,
  onOpenRecordingsArchive,
  onSelectLive,
  onClose,
  onOpenProfile,
  onToggleFavoriteFromLive,
  onShareLink,
}: LiveRoomModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const stageSwipeLayerRef = useRef<HTMLDivElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const flvRef = useRef<mpegts.Player | null>(null);
  const retryTimerRef = useRef<number | null>(null);
  const retryCountRef = useRef(0);
  const triedUrlsRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);
  const currentRoomIdRef = useRef<string | null>(null);
  const streamInfoAbortRef = useRef<AbortController | null>(null);
  const requestGenRef = useRef(0);
  const streamInfoCacheRef = useRef<Map<string, { status: TikTokLiveStatus; ts: number }>>(new Map());
  const dragStateRef = useRef<{
    active: boolean;
    pointerId: number;
    startY: number;
    startX: number;
    startTime: number;
    lastY: number;
    engaged: boolean;
  } | null>(null);
  const wheelLockRef = useRef(0);

  const [current, setCurrent] = useState<TikTokLiveStatus | null>(live);
  const [selectedOption, setSelectedOption] = useState<LiveStreamOption | null>(null);
  const [playerState, setPlayerState] = useState<PlayerState>('verifying');
  const [errorCode, setErrorCode] = useState<LiveStreamErrorCode | null>(null);
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const [isMuted, setIsMuted] = useState<boolean>(false); // Sound ON by default per user spec
  const [isPaused, setIsPaused] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showQualityMenu, setShowQualityMenu] = useState(false);
  const [qualityMode, setQualityMode] = useState<'auto' | 'origin' | '1080p60' | '720p'>('auto');
  const [hlsLevels, setHlsLevels] = useState<Array<{ index: number; width: number; height: number; bitrate: number; frameRate?: number }>>([]);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [showChat, setShowChat] = useState(true);
  const [chatExpanded, setChatExpanded] = useState(false);
  const [recordQuality, setRecordQuality] = useState<RecordingQualityPref>(recordingDefaultQuality);
  const [keepPermanent, setKeepPermanent] = useState(false);
  const [recBusy, setRecBusy] = useState(false);
  const [recError, setRecError] = useState<string | null>(null);
  const [lastCompletedRec, setLastCompletedRec] = useState<LiveRecordingRecord | null>(null);
  const [liveTickSec, setLiveTickSec] = useState(0);
  const [broadcastTick, setBroadcastTick] = useState(0);
  const [swipeDir, setSwipeDir] = useState<'next' | 'prev' | null>(null);
  const [swipeTransitionKey, setSwipeTransitionKey] = useState(0);
  const [showSwipeHint, setShowSwipeHint] = useState(true);
  const [pkState, setPkState] = useState<LivePkState | null>(null);
  const [liveLikeCount, setLiveLikeCount] = useState<number | null>(null);

  const liveElementId = live ? `live-room-${live.handle.toLowerCase()}` : '';
  const swipeableList = liveList.length > 1 ? liveList : [];
  const currentIndex = live
    ? swipeableList.findIndex((item) => item.handle.toLowerCase() === live.handle.toLowerCase())
    : -1;
  const canSwipe = Boolean(onSelectLive && swipeableList.length > 1 && currentIndex >= 0);

  // Sync preferred default quality when modal opens for a new handle
  useEffect(() => {
    setRecordQuality(recordingDefaultQuality);
    setRecError(null);
    setLastCompletedRec(null);
    setQualityMode('auto');
    setShowQualityMenu(false);
    setIsPaused(false);
    setPkState(null);
    setLiveLikeCount(null);
  }, [live?.handle, recordingDefaultQuality]);

  const handleRoomMetaUpdate = useCallback((meta: LiveChatRoomMeta) => {
    if (typeof meta.likeCount === 'number' && Number.isFinite(meta.likeCount)) {
      setLiveLikeCount(meta.likeCount);
    }
    if (typeof meta.viewerCount === 'number' && Number.isFinite(meta.viewerCount)) {
      setCurrent((prev) => (prev ? { ...prev, viewerCount: meta.viewerCount } : prev));
    }
  }, []);

  // Listen to fullscreen state changes
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Tick broadcast duration counter every second while live
  useEffect(() => {
    if (!current?.isLive || playerState === 'ended') {
      return;
    }
    const id = window.setInterval(() => setBroadcastTick((t) => t + 1), 1000);
    return () => window.clearInterval(id);
  }, [current?.isLive, playerState]);

  // Smooth 1-second local counter tick while recording is active (server remains authoritative)
  useEffect(() => {
    if (!activeRecordingForHandle || activeRecordingForHandle.status !== 'recording') {
      setLiveTickSec(0);
      return;
    }
    setLiveTickSec(0);
    const id = window.setInterval(() => setLiveTickSec((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, [activeRecordingForHandle?.id, activeRecordingForHandle?.status, activeRecordingForHandle?.durationSec]);

  const destroyEngines = useCallback(() => {
    if (retryTimerRef.current) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    if (hlsRef.current) {
      try {
        hlsRef.current.destroy();
      } catch {
        // ignore cleanup error
      }
      hlsRef.current = null;
    }
    if (flvRef.current) {
      try {
        flvRef.current.pause();
        flvRef.current.unload();
        flvRef.current.detachMediaElement();
        flvRef.current.destroy();
      } catch {
        // ignore cleanup error
      }
      flvRef.current = null;
    }
    const el = videoRef.current;
    if (el) {
      try {
        el.pause();
        el.removeAttribute('src');
        el.load();
      } catch {
        // ignore
      }
    }
    if (liveElementId) {
      audioManager.unregister(liveElementId);
    }
  }, [liveElementId]);

  const setFailure = useCallback(
    (code: LiveStreamErrorCode, detail?: string | null) => {
      if (!mountedRef.current) return;
      destroyEngines();
      setErrorCode(code);
      setErrorDetail(detail || ERROR_DESCRIPTIONS[code]);
      setPlayerState(code === 'stream_ended' ? 'ended' : 'error');
    },
    [destroyEngines]
  );

  // Track mount lifetime and stop all audio & in-flight fetches on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      streamInfoAbortRef.current?.abort();
      destroyEngines();
    };
  }, [destroyEngines]);

  // Apply a verified TikTokLiveStatus snapshot cleanly
  const applyVerifiedStatus = useCallback(
    (st: TikTokLiveStatus) => {
      setCurrent(st);
      currentRoomIdRef.current = st.roomId;

      if (!st.isLive) {
        setSelectedOption(null);
        setFailure('stream_ended', st.errorMessage || ERROR_DESCRIPTIONS.stream_ended);
        return;
      }

      if (!st.streamAvailable || st.streamOptions.length === 0) {
        setSelectedOption(null);
        const code: LiveStreamErrorCode = st.errorCode || 'missing_stream_url';
        setFailure(code, st.errorMessage || ERROR_DESCRIPTIONS[code]);
        return;
      }

      const primary = st.streamOptions.find((o) => o.verified) || st.streamOptions[0];
      setSelectedOption(primary);
      setPlayerState('loading');
    },
    [setFailure]
  );

  // Verify real stream info whenever live handle changes (with AbortController + 45s cache)
  const verifyAndLoadStreamInfo = useCallback(
    async (handle: string, isManual = false) => {
      const lower = handle.toLowerCase();
      streamInfoAbortRef.current?.abort();
      const myGen = ++requestGenRef.current;

      if (isManual) {
        setRefreshing(true);
        retryCountRef.current = 0;
        triedUrlsRef.current.clear();
        streamInfoCacheRef.current.delete(lower);
      } else {
        const cached = streamInfoCacheRef.current.get(lower);
        if (cached && Date.now() - cached.ts < 45_000 && cached.status.isLive && cached.status.streamAvailable) {
          applyVerifiedStatus(cached.status);
          return;
        }
      }

      const controller = new AbortController();
      streamInfoAbortRef.current = controller;
      setPlayerState('verifying');
      setErrorCode(null);
      setErrorDetail(null);

      try {
        const res = await fetch(apiUrl(`/api/live/stream-info/${encodeURIComponent(handle)}`), {
          signal: controller.signal,
        });
        if (!mountedRef.current || myGen !== requestGenRef.current) return;
        if (!res.ok) {
          if (res.status === 503) {
            setFailure(
              'network_error',
              'Canlı yayın akış proxy servisi bu sunucuda aktif değil. Sürekli çalışan Node.js backend adresini APP_API_BASE_URL olarak tanımlayın.'
            );
          } else {
            setFailure(res.status === 403 ? 'stream_restricted' : 'network_error');
          }
          return;
        }
        const data = (await res.json()) as { status?: TikTokLiveStatus };
        const st = data.status;
        if (!mountedRef.current || myGen !== requestGenRef.current) return;
        if (!st) {
          setFailure('network_error');
          return;
        }

        if (st.isLive && st.streamAvailable) {
          streamInfoCacheRef.current.set(lower, { status: st, ts: Date.now() });
        }
        applyVerifiedStatus(st);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (mountedRef.current && myGen === requestGenRef.current) {
          setFailure('network_error');
        }
      } finally {
        if (mountedRef.current && isManual && myGen === requestGenRef.current) {
          setRefreshing(false);
        }
      }
    },
    [applyVerifiedStatus, setFailure]
  );

  // Switch cleanly to next/previous live stream in the queue
  const navigateLive = useCallback(
    (direction: 'next' | 'prev') => {
      if (!canSwipe || !onSelectLive) return;
      const len = swipeableList.length;
      const nextIndex = direction === 'next' ? (currentIndex + 1) % len : (currentIndex - 1 + len) % len;
      const target = swipeableList[nextIndex];
      if (!target || target.handle.toLowerCase() === live?.handle.toLowerCase()) return;

      setShowSwipeHint(false);
      setSwipeDir(direction);
      setSwipeTransitionKey((k) => k + 1);
      streamInfoAbortRef.current?.abort();
      destroyEngines();
      onSelectLive(target);
    },
    [canSwipe, currentIndex, destroyEngines, live?.handle, onSelectLive, swipeableList]
  );

  // Background prefetch adjacent live streams so the next swipe starts instantly
  useEffect(() => {
    if (!canSwipe || playerState !== 'playing') return;
    const len = swipeableList.length;
    const adjacent = [
      swipeableList[(currentIndex + 1) % len],
      swipeableList[(currentIndex - 1 + len) % len],
    ].filter((item, idx, arr): item is TikTokLiveStatus => {
      if (!item) return false;
      const key = item.handle.toLowerCase();
      if (key === live?.handle.toLowerCase()) return false;
      if (arr.findIndex((a) => a?.handle.toLowerCase() === key) !== idx) return false;
      const cached = streamInfoCacheRef.current.get(key);
      return !(cached && Date.now() - cached.ts < 40_000);
    });

    if (adjacent.length === 0) return;
    const timer = window.setTimeout(() => {
      adjacent.forEach((item) => {
        const lower = item.handle.toLowerCase();
        void fetch(apiUrl(`/api/live/stream-info/${encodeURIComponent(item.handle)}`))
          .then((r) => (r.ok ? r.json() : null))
          .then((data: { status?: TikTokLiveStatus } | null) => {
            if (data?.status?.isLive && data.status.streamAvailable) {
              streamInfoCacheRef.current.set(lower, { status: data.status, ts: Date.now() });
            }
          })
          .catch(() => {
            // Silent optional prefetch
          });
      });
    }, 650);

    return () => window.clearTimeout(timer);
  }, [canSwipe, currentIndex, live?.handle, playerState, swipeableList]);

  // Keyboard shortcuts: ArrowDown/ArrowUp swipe between live streams, Escape closes
  useEffect(() => {
    if (!live) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
        return;
      }
      if (e.key === 'Escape') {
        destroyEngines();
        onClose();
      } else if (e.key === 'ArrowDown' && canSwipe) {
        e.preventDefault();
        navigateLive('next');
      } else if (e.key === 'ArrowUp' && canSwipe) {
        e.preventDefault();
        navigateLive('prev');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canSwipe, destroyEngines, live, navigateLive, onClose]);

  // Opening a new live room: silence feed audio immediately and run strict verification
  useEffect(() => {
    if (!live) {
      streamInfoAbortRef.current?.abort();
      destroyEngines();
      setCurrent(null);
      setSelectedOption(null);
      setSwipeDir(null);
      return;
    }

    audioManager.pauseAll();
    retryCountRef.current = 0;
    triedUrlsRef.current.clear();
    setAudioBlocked(false);
    setIsMuted(false);
    setCurrent(live);
    setSelectedOption(null);
    setHlsLevels([]);
    currentRoomIdRef.current = live.roomId;

    void verifyAndLoadStreamInfo(live.handle, false);
  }, [live, destroyEngines, verifyAndLoadStreamInfo]);

  // Attach real video stream engine (hls.js / native HLS / mpegts.js FLV)
  useEffect(() => {
    if (!live || !current?.isLive || !selectedOption) return;
    const el = videoRef.current;
    if (!el) return;

    destroyEngines();
    setPlayerState('loading');
    setErrorCode(null);
    setErrorDetail(null);
    triedUrlsRef.current.add(selectedOption.proxyUrl);

    // Register with CentralAudioManager so only this live room plays sound
    audioManager.register(liveElementId, el);

    const startPlayback = () => {
      if (!mountedRef.current) return;
      audioManager.activate(liveElementId, {
        autoplay: true,
        muted: isMuted,
        onBlocked: () => {
          if (mountedRef.current) setAudioBlocked(true);
        },
      });
    };

    const tryFallbackOrFail = (code: LiveStreamErrorCode, detail?: string) => {
      if (!mountedRef.current) return;

      // 1) Try an alternate stream option (e.g. HLS failed -> FLV fallback)
      const alternate = current.streamOptions.find(
        (o) => !triedUrlsRef.current.has(o.proxyUrl)
      );
      if (alternate) {
        setSelectedOption(alternate);
        return;
      }

      // 2) Retry transient network errors up to MAX_AUTO_RETRIES
      if (code === 'network_error' && retryCountRef.current < MAX_AUTO_RETRIES) {
        retryCountRef.current += 1;
        setPlayerState('retrying');
        destroyEngines();
        retryTimerRef.current = window.setTimeout(() => {
          if (mountedRef.current) {
            setReloadToken((n) => n + 1);
          }
        }, 1500 * retryCountRef.current);
        return;
      }

      setFailure(code, detail);
    };

    // Wait for real frames before marking player as 'playing'
    const onPlaying = () => {
      if (!mountedRef.current) return;
      if (el.readyState >= 2 || el.videoWidth > 0) {
        retryCountRef.current = 0;
        setPlayerState('playing');
      }
    };
    const onLoadedData = () => {
      if (!mountedRef.current) return;
      if (!el.paused && (el.readyState >= 2 || el.videoWidth > 0)) {
        retryCountRef.current = 0;
        setPlayerState('playing');
      }
    };
    const onWaiting = () => {
      if (!mountedRef.current) return;
      setPlayerState((prev) => (prev === 'playing' ? 'loading' : prev));
    };
    const onVideoError = () => {
      if (!mountedRef.current) return;
      tryFallbackOrFail('unsupported_format', ERROR_DESCRIPTIONS.unsupported_format);
    };

    el.addEventListener('playing', onPlaying);
    el.addEventListener('loadeddata', onLoadedData);
    el.addEventListener('waiting', onWaiting);
    el.addEventListener('error', onVideoError);

    try {
      if (selectedOption.format === 'hls') {
        if (Hls.isSupported()) {
          const hls = new Hls({
            enableWorker: true,
            lowLatencyMode: false,
            liveSyncDurationCount: 3,
            maxBufferLength: 20,
            manifestLoadingTimeOut: 10000,
            fragLoadingTimeOut: 10000,
            manifestLoadingMaxRetry: 1,
          });
          hlsRef.current = hls;

          hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
            if (mountedRef.current && Array.isArray(data?.levels)) {
              setHlsLevels(
                data.levels.map((lvl, index) => ({
                  index,
                  width: lvl.width || 0,
                  height: lvl.height || 0,
                  bitrate: lvl.bitrate || 0,
                  frameRate: lvl.frameRate || undefined,
                }))
              );
            }
            startPlayback();
          });

          hls.on(Hls.Events.ERROR, (_event, data) => {
            if (!data.fatal || !mountedRef.current) return;
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
              const status = data.response?.code;
              if (status === 401 || status === 403) {
                tryFallbackOrFail('stream_restricted');
              } else if (status === 404 || status === 410) {
                tryFallbackOrFail('stream_ended');
              } else if (status === 415) {
                tryFallbackOrFail('unsupported_format');
              } else {
                const detail = status
                  ? `Canlı akış sunucusu HTTP ${status} döndü. Backend bağlantısını veya yayın durumunu kontrol edin.`
                  : 'Canlı akış sunucusuna erişilemedi (ağ hatası veya CORS/bağlantı kesildi).';
                tryFallbackOrFail('network_error', detail);
              }
            } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
              hls.recoverMediaError();
            } else {
              tryFallbackOrFail('player_init_failed');
            }
          });

          const resolvedStreamUrl = apiUrl(selectedOption.proxyUrl);
          hls.loadSource(resolvedStreamUrl);
          hls.attachMedia(el);
        } else if (el.canPlayType('application/vnd.apple.mpegurl')) {
          // Native HLS (Safari / iOS)
          el.src = apiUrl(selectedOption.proxyUrl);
          el.load();
          startPlayback();
        } else {
          tryFallbackOrFail('unsupported_format');
        }
      } else if (selectedOption.format === 'flv') {
        if (!mpegts.isSupported()) {
          tryFallbackOrFail('unsupported_format', 'Tarayıcınız FLV canlı yayın akışını (MSE) desteklemiyor.');
        } else {
          const player = mpegts.createPlayer(
            {
              type: 'flv',
              isLive: true,
              cors: isExternalApiConfigured(),
              url: apiUrl(selectedOption.proxyUrl),
            },
            {
              enableWorker: false,
              lazyLoad: false,
              enableStashBuffer: false,
              stashInitialSize: 128,
              autoCleanupSourceBuffer: true,
              liveBufferLatencyChasing: true,
            }
          );
          flvRef.current = player;

          player.on(mpegts.Events.ERROR, (errType: string, errDetail: string) => {
            if (!mountedRef.current) return;
            if (errType === mpegts.ErrorTypes.NETWORK_ERROR) {
              if (/403|401/.test(String(errDetail))) {
                tryFallbackOrFail('stream_restricted');
              } else if (/404|410/.test(String(errDetail))) {
                tryFallbackOrFail('stream_ended');
              } else {
                tryFallbackOrFail('network_error');
              }
            } else if (errType === mpegts.ErrorTypes.MEDIA_ERROR) {
              tryFallbackOrFail('unsupported_format');
            } else {
              tryFallbackOrFail('player_init_failed');
            }
          });

          player.attachMediaElement(el);
          player.load();
          startPlayback();
        }
      } else {
        tryFallbackOrFail('unsupported_format');
      }
    } catch {
      tryFallbackOrFail('player_init_failed');
    }

    return () => {
      el.removeEventListener('playing', onPlaying);
      el.removeEventListener('loadeddata', onLoadedData);
      el.removeEventListener('waiting', onWaiting);
      el.removeEventListener('error', onVideoError);
      destroyEngines();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedOption, reloadToken, liveElementId]);

  // Keep mute synchronized via CentralAudioManager
  useEffect(() => {
    if (!liveElementId) return;
    audioManager.setMuted(isMuted);
    if (!isMuted) {
      setAudioBlocked(false);
    }
  }, [isMuted, liveElementId]);

  // Auto-poll live status every 20s: stop player immediately if ended or switch if roomId changes
  useEffect(() => {
    if (!live) return;
    const handle = live.handle;
    let active = true;

    const poll = async () => {
      if (document.hidden) return;
      try {
        const res = await fetch(apiUrl(`/api/live/status/${encodeURIComponent(handle)}?verify=0`));
        if (!res.ok) return;
        const data = (await res.json()) as { status?: TikTokLiveStatus };
        const st = data.status;
        if (!active || !st) return;

        setCurrent((prev) =>
          prev
            ? {
                ...prev,
                viewerCount: st.viewerCount,
                title: st.title || prev.title,
                isLive: st.isLive,
                checkedAt: st.checkedAt,
              }
            : st
        );

        if (!st.isLive) {
          setSelectedOption(null);
          setFailure('stream_ended', ERROR_DESCRIPTIONS.stream_ended);
        } else if (
          st.roomId &&
          currentRoomIdRef.current &&
          st.roomId !== currentRoomIdRef.current
        ) {
          // Broadcast room changed — refresh stream cleanly
          currentRoomIdRef.current = st.roomId;
          void verifyAndLoadStreamInfo(handle, true);
        }
      } catch {
        // Ignore transient poll errors; active video stream handles its own retry
      }
    };

    const id = window.setInterval(() => void poll(), 20000);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [live, setFailure, verifyAndLoadStreamInfo]);

  if (!current) return null;

  const safeLiveUrl = isSafeExternalUrl(current.liveUrl)
    ? current.liveUrl
    : `https://www.tiktok.com/@${encodeURIComponent(current.handle)}/live`;

  const displayName = nicknameHint || current.nickname || current.handle;
  const startedLabel = formatTurkishDate(current.startedAt);
  const broadcastElapsedSec = (() => {
    if (!current.startedAt) return null;
    const ms = new Date(current.startedAt).getTime();
    if (!Number.isFinite(ms)) return null;
    return Math.max(0, Math.floor((Date.now() - ms) / 1000) + (broadcastTick * 0));
  })();
  const showRealVideoStage = Boolean(selectedOption && playerState !== 'error' && playerState !== 'ended');
  const activeResolution = selectedOption?.resolution || current.streamResolution;

  const parseHeightFromOption = (opt: LiveStreamOption): number => {
    if (opt.resolution) {
      const m = /(\d{3,4})x(\d{3,4})/.exec(opt.resolution);
      if (m) return Math.min(Number(m[1]), Number(m[2]));
    }
    const q = opt.quality.toLowerCase();
    if (q.includes('2160') || q.includes('4k')) return 2160;
    if (q.includes('1440')) return 1440;
    if (q.includes('1080') || q.includes('fullhd') || q.includes('uhd')) return 1080;
    if (q.includes('720') || q === 'hd' || q.includes('hd1')) return 720;
    if (q.includes('540') || q === 'sd') return 540;
    return 0;
  };

  const bestOption = [...current.streamOptions].sort((a, b) => {
    const hDiff = parseHeightFromOption(b) - parseHeightFromOption(a);
    if (hDiff !== 0) return hDiff;
    return (b.bitrate ?? 0) - (a.bitrate ?? 0);
  })[0] ?? null;

  const option1080 = current.streamOptions.find((o) => parseHeightFromOption(o) >= 1080) ?? null;
  const hls1080 = hlsLevels.find((l) => Math.max(l.width, l.height) >= 1080 && (l.frameRate ?? 0) >= 50)
    ?? hlsLevels.find((l) => Math.min(l.width, l.height) >= 1080)
    ?? null;
  const option720 = current.streamOptions.find((o) => {
    const h = parseHeightFromOption(o);
    return h >= 700 && h <= 800;
  }) ?? null;
  const hls720 = hlsLevels.find((l) => {
    const shortEdge = Math.min(l.width, l.height);
    return shortEdge >= 700 && shortEdge <= 800;
  }) ?? null;

  const can1080p60 = Boolean(option1080 || hls1080);
  const can720p = Boolean(option720 || hls720);

  const applyQualityMode = (mode: 'auto' | 'origin' | '1080p60' | '720p') => {
    setShowQualityMenu(false);
    setQualityMode(mode);
    setIsPaused(false);
    if (mode === 'auto') {
      if (hlsRef.current && hlsLevels.length > 1) {
        hlsRef.current.currentLevel = -1;
      } else if (bestOption && bestOption.proxyUrl !== selectedOption?.proxyUrl) {
        setSelectedOption(bestOption);
      }
      return;
    }
    if (mode === 'origin') {
      if (hlsRef.current && hlsLevels.length > 1) {
        const top = [...hlsLevels].sort((a, b) => b.bitrate - a.bitrate)[0];
        if (top) hlsRef.current.currentLevel = top.index;
      }
      const originOpt =
        current.streamOptions.find((o) => o.quality.toLowerCase().includes('origin')) || bestOption;
      if (originOpt && originOpt.proxyUrl !== selectedOption?.proxyUrl) {
        setSelectedOption(originOpt);
      }
      return;
    }
    if (mode === '1080p60') {
      if (hls1080 && hlsRef.current) {
        hlsRef.current.currentLevel = hls1080.index;
      } else if (option1080 && option1080.proxyUrl !== selectedOption?.proxyUrl) {
        setSelectedOption(option1080);
      }
      return;
    }
    if (mode === '720p') {
      if (hls720 && hlsRef.current) {
        hlsRef.current.currentLevel = hls720.index;
      } else if (option720 && option720.proxyUrl !== selectedOption?.proxyUrl) {
        setSelectedOption(option720);
      }
    }
  };

  const handleTogglePause = () => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) {
      void el.play().then(() => setIsPaused(false)).catch(() => {});
    } else {
      el.pause();
      setIsPaused(true);
    }
  };

  const handleToggleFullscreen = async () => {
    const container = stageContainerRef.current;
    if (!container) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (typeof container.requestFullscreen === 'function') {
        await container.requestFullscreen();
      }
    } catch {
      // ignore unsupported fullscreen API
    }
  };

  const connectionBadge = (() => {
    if (playerState === 'playing') return { label: 'Bağlı', dot: 'bg-emerald-400' };
    if (playerState === 'retrying') return { label: 'Yeniden Bağlanıyor', dot: 'bg-amber-400 animate-pulse' };
    if (playerState === 'verifying' || playerState === 'loading') return { label: 'Bağlanıyor', dot: 'bg-[#38BDF8] animate-pulse' };
    return { label: 'Kesildi', dot: 'bg-zinc-500' };
  })();

  const handleToggleMute = () => {
    setIsMuted((prev) => {
      const next = !prev;
      audioManager.setMuted(next);
      return next;
    });
  };

  const handleManualRetry = () => {
    if (!current) return;
    retryCountRef.current = 0;
    triedUrlsRef.current.clear();
    setIsPaused(false);
    void verifyAndLoadStreamInfo(current.handle, true);
  };

  // Direct-DOM GPU drag gesture handlers (zero React re-renders during swipe)
  const resetSwipeTransform = () => {
    const layer = stageSwipeLayerRef.current;
    if (!layer) return;
    layer.style.transition = 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease';
    layer.style.transform = 'translate3d(0, 0, 0)';
    layer.style.opacity = '1';
  };

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!canSwipe || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input, select, textarea, [data-no-swipe]')) return;
    dragStateRef.current = {
      active: true,
      pointerId: e.pointerId,
      startY: e.clientY,
      startX: e.clientX,
      startTime: performance.now(),
      lastY: e.clientY,
      engaged: false,
    };
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || !drag.active || drag.pointerId !== e.pointerId) return;
    const dy = e.clientY - drag.startY;
    const dx = e.clientX - drag.startX;
    drag.lastY = e.clientY;

    if (!drag.engaged) {
      if (Math.abs(dy) < 10 && Math.abs(dx) < 10) return;
      if (Math.abs(dx) > Math.abs(dy)) {
        drag.active = false;
        return;
      }
      drag.engaged = true;
      setShowSwipeHint(false);
    }

    const layer = stageSwipeLayerRef.current;
    if (layer) {
      const clamped = Math.max(-160, Math.min(160, dy * 0.72));
      const fade = Math.max(0.55, 1 - Math.abs(clamped) / 360);
      layer.style.transition = 'none';
      layer.style.transform = `translate3d(0, ${clamped}px, 0)`;
      layer.style.opacity = String(fade);
    }
  };

  const handleStagePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    dragStateRef.current = null;
    if (!drag || !drag.engaged) {
      resetSwipeTransform();
      return;
    }
    const dy = e.clientY - drag.startY;
    const dt = Math.max(16, performance.now() - drag.startTime);
    const velocity = Math.abs(dy) / dt;
    const shouldSwitch = Math.abs(dy) >= 60 || (Math.abs(dy) >= 28 && velocity >= 0.45);

    const layer = stageSwipeLayerRef.current;
    if (layer) {
      layer.style.transition = 'none';
      layer.style.transform = 'translate3d(0, 0, 0)';
      layer.style.opacity = '1';
    }

    if (shouldSwitch) {
      navigateLive(dy < 0 ? 'next' : 'prev');
    } else {
      resetSwipeTransform();
    }
  };

  const handleStageWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!canSwipe) return;
    if (Math.abs(e.deltaY) < 28 || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    const now = Date.now();
    if (now - wheelLockRef.current < 550) return;
    wheelLockRef.current = now;
    navigateLive(e.deltaY > 0 ? 'next' : 'prev');
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`@${current.handle} canlı yayın`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/95 p-0 md:p-4"
    >
      <div
        className={`relative flex h-full w-full flex-col md:flex-row overflow-hidden bg-[#050507] md:rounded-3xl md:border md:border-white/[0.12] shadow-2xl transition-[max-width] duration-200 ${
          showChat
            ? chatExpanded
              ? 'md:h-[min(92dvh,820px)] md:max-w-[980px]'
              : 'md:h-[min(92dvh,800px)] md:max-w-[820px]'
            : 'md:h-[min(92dvh,800px)] md:max-w-[440px]'
        }`}
      >
        {/* LEFT / TOP: REAL 9:16 LIVE VIDEO PLAYER STAGE (GPU-accelerated vertical swipe) */}
        <div
          ref={stageContainerRef}
          onPointerDown={handleStagePointerDown}
          onPointerMove={handleStagePointerMove}
          onPointerUp={handleStagePointerEnd}
          onPointerCancel={handleStagePointerEnd}
          onWheel={handleStageWheel}
          className={`relative flex flex-col overflow-hidden bg-[#050507] touch-none select-none gpu-layer ${
            showChat
              ? chatExpanded
                ? 'h-[35dvh] md:h-full md:flex-1 md:min-w-[340px]'
                : 'h-[58dvh] md:h-full md:w-[440px] md:shrink-0'
              : 'h-full w-full'
          }`}
        >
        <div
          ref={stageSwipeLayerRef}
          key={swipeTransitionKey}
          className={`relative flex h-full w-full flex-col gpu-layer ${
            swipeDir === 'next'
              ? 'animate-live-slide-up'
              : swipeDir === 'prev'
              ? 'animate-live-slide-down'
              : ''
          }`}
        >
        {/* REAL 9:16 LIVE VIDEO ELEMENT — never replaced by a fake static cover */}
        <div className="absolute inset-0 bg-black">
          <video
            ref={videoRef}
            playsInline
            muted={isMuted}
            className={`h-full w-full object-contain bg-black transition-opacity duration-200 gpu-layer ${
              playerState === 'playing' ? 'opacity-100' : 'opacity-0'
            }`}
          />
        </div>

        {/* Contrast scrims */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 z-10 h-28 bg-gradient-to-b from-black/85 via-black/45 to-transparent"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-48 bg-gradient-to-t from-black/95 via-black/60 to-transparent"
        />

        {/* Top Bar */}
        <div className="relative z-20 flex items-center justify-between gap-2 p-4">
          <div className="flex items-center gap-2 min-w-0">
            {current.isLive && playerState !== 'ended' ? (
              <span className="inline-flex items-center gap-1.5 rounded-md bg-[#EF4444] px-2.5 py-1 text-[11px] font-bold tracking-wider text-white uppercase shadow">
                <span className="h-1.5 w-1.5 rounded-full bg-white animate-pulse" />
                LIVE
              </span>
            ) : (
              <span className="rounded-md bg-white/[0.14] px-2.5 py-1 text-[11px] font-semibold text-zinc-200">
                Yayın Sona Erdi
              </span>
            )}

            {current.isLive && playerState !== 'ended' && current.viewerCount !== null && (
              <span className="inline-flex items-center gap-1 rounded-md bg-black/65 px-2 py-1 text-[11px] font-mono-tabular font-semibold text-white border border-white/10">
                <Eye className="h-3.5 w-3.5 text-[#FCA5A5]" />
                {formatCompactNumber(current.viewerCount)}
              </span>
            )}

            {current.isLive && playerState !== 'ended' && liveLikeCount !== null && (
              <span className="inline-flex items-center gap-1 rounded-md bg-black/65 px-2 py-1 text-[11px] font-mono-tabular font-semibold text-white border border-white/10">
                <Heart className="h-3.5 w-3.5 text-[#F472B6]" />
                {formatCompactNumber(liveLikeCount)}
              </span>
            )}

            {activeRecordingForHandle && (
              <span className="inline-flex items-center gap-1.5 rounded-md bg-[#991B1B]/90 border border-[#EF4444]/70 px-2 py-1 text-[10px] font-mono-tabular font-bold text-white uppercase shadow">
                <span
                  className={`h-1.5 w-1.5 rounded-full bg-[#FCA5A5] ${
                    activeRecordingForHandle.status === 'recording' ? 'animate-pulse' : ''
                  }`}
                />
                {activeRecordingForHandle.status === 'paused' ? 'DURAKLATILDI' : 'REC'}{' '}
                {formatDuration(activeRecordingForHandle.durationSec + liveTickSec)}
              </span>
            )}

            {current.isLive && playerState !== 'ended' && (
              <span className="hidden sm:inline-flex items-center gap-1 rounded-md bg-black/65 px-2 py-1 text-[10px] font-medium text-zinc-200 border border-white/10">
                <span className={`h-1.5 w-1.5 rounded-full ${connectionBadge.dot}`} />
                {connectionBadge.label}
              </span>
            )}

            {current.isLive && playerState !== 'ended' && broadcastElapsedSec !== null && (
              <span className="hidden sm:inline-flex items-center rounded-md bg-black/65 px-2 py-1 text-[10px] font-mono-tabular text-zinc-200 border border-white/10">
                {formatDuration(broadcastElapsedSec)}
              </span>
            )}

            {playerState === 'playing' && selectedOption && (
              <span className="rounded-md bg-black/65 px-2 py-1 text-[10px] font-mono-tabular font-semibold text-[#7DD3FC] border border-[#38BDF8]/30 uppercase">
                {selectedOption.format}
                {activeResolution ? ` · ${activeResolution.split('x')[0]}p` : ''}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                setShowChat((prev) => {
                  const next = !prev;
                  if (!next) setChatExpanded(false);
                  return next;
                });
              }}
              aria-label={showChat ? 'Sohbeti gizle' : 'Sohbeti göster'}
              title={showChat ? 'Sohbeti gizle' : 'Sohbeti göster'}
              className={`flex h-9 w-9 items-center justify-center rounded-full border transition-colors ${
                showChat
                  ? 'bg-[#A855F7]/25 border-[#A855F7]/60 text-[#E9D5FF]'
                  : 'bg-black/65 border-white/15 text-zinc-200 hover:text-white'
              }`}
            >
              <MessageSquare className="h-4 w-4" />
            </button>
            {showRealVideoStage && playerState === 'playing' && (
              <button
                type="button"
                onClick={handleTogglePause}
                aria-label={isPaused ? 'Yayını devam ettir' : 'Yayını duraklat'}
                title={isPaused ? 'Devam et' : 'Duraklat'}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-black/65 border border-white/15 text-white hover:bg-black/90"
              >
                {isPaused ? <Play className="h-4 w-4 fill-current" /> : <Pause className="h-4 w-4" />}
              </button>
            )}
            {showRealVideoStage && (
              <button
                type="button"
                onClick={handleToggleMute}
                aria-label={isMuted ? 'Sesi aç' : 'Sesi kapat'}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-black/65 border border-white/15 text-white hover:bg-black/90"
              >
                {isMuted ? (
                  <VolumeX className="h-4 w-4 text-[#EC4899]" />
                ) : (
                  <Volume2 className="h-4 w-4 text-[#38BDF8]" />
                )}
              </button>
            )}
            {showRealVideoStage && (
              <button
                type="button"
                onClick={() => void handleToggleFullscreen()}
                aria-label={isFullscreen ? 'Tam ekrandan çık' : 'Tam ekran'}
                title={isFullscreen ? 'Tam ekrandan çık' : 'Tam ekran'}
                className="hidden sm:flex h-9 w-9 items-center justify-center rounded-full bg-black/65 border border-white/15 text-zinc-200 hover:text-white"
              >
                {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
              </button>
            )}
            <button
              type="button"
              onClick={handleManualRetry}
              aria-label="Yayın akışını yenile"
              className="flex h-9 w-9 items-center justify-center rounded-full bg-black/65 border border-white/15 text-zinc-200 hover:text-white"
            >
              <RefreshCw
                className={`h-4 w-4 ${
                  refreshing || playerState === 'verifying' ? 'animate-spin' : ''
                }`}
              />
            </button>
            <button
              type="button"
              onClick={() => {
                destroyEngines();
                onClose();
              }}
              aria-label="Canlı yayın ekranını kapat"
              className="flex h-9 w-9 items-center justify-center rounded-full bg-black/65 border border-white/15 text-white hover:bg-black/90"
            >
              <X className="h-4.5 w-4.5" />
            </button>
          </div>
        </div>

        {/* Real-time PK battle score overlay on video stage */}
        {pkState && current.isLive && playerState !== 'ended' && (
          <div className="relative z-20 px-4 -mt-1">
            <LivePkScoreBar pk={pkState} />
          </div>
        )}

        {/* Center Status / Loading / Honest Error Overlay */}
        <div className="relative z-20 flex flex-1 flex-col items-center justify-center px-6 text-center pointer-events-none">
          {(playerState === 'verifying' || playerState === 'loading' || playerState === 'retrying') && (
            <div className="flex flex-col items-center">
              <div className="h-12 w-12 rounded-full border-2 border-white/20 border-t-[#EF4444] border-r-[#A855F7] animate-spin-smooth" />
              <p className="mt-4 font-display text-sm font-semibold text-white">
                {playerState === 'verifying'
                  ? 'Gerçek canlı yayın akışı doğrulanıyor…'
                  : playerState === 'retrying'
                  ? `Bağlantı yenileniyor (${retryCountRef.current}/${MAX_AUTO_RETRIES})…`
                  : `Canlı ${selectedOption?.format.toUpperCase() || ''} akışı başlatılıyor…`}
              </p>
              <p className="mt-1 text-xs text-zinc-400">
                Yayın görüntüsü gelene kadar oynatıcı hazır olarak işaretlenmez.
              </p>
            </div>
          )}

          {playerState === 'playing' && audioBlocked && !isMuted && (
            <button
              type="button"
              onClick={() => {
                setAudioBlocked(false);
                audioManager.activate(liveElementId, { autoplay: true, muted: false });
              }}
              className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full bg-black/90 border border-[#38BDF8]/60 px-4 py-2 text-xs font-semibold text-white shadow-xl"
            >
              <Volume2 className="h-4 w-4 text-[#38BDF8]" />
              Sesi açmak için dokun
            </button>
          )}

          {(playerState === 'error' || playerState === 'ended') && errorCode && (
            <div className="pointer-events-auto w-full max-w-sm rounded-2xl border border-white/[0.12] bg-[#0D0D14]/95 p-6 text-center shadow-2xl">
              <div
                className={`mx-auto flex h-12 w-12 items-center justify-center rounded-full ${
                  playerState === 'ended'
                    ? 'bg-white/[0.08] text-zinc-300'
                    : 'bg-[#EF4444]/20 text-[#FCA5A5]'
                }`}
              >
                {playerState === 'ended' ? (
                  <Info className="h-6 w-6" />
                ) : (
                  <AlertCircle className="h-6 w-6" />
                )}
              </div>

              <h2 className="mt-3 font-display text-base font-bold text-white">
                {ERROR_TITLES[errorCode]}
              </h2>
              <p className="mt-2 text-xs text-zinc-300 leading-relaxed">
                {errorDetail || ERROR_DESCRIPTIONS[errorCode]}
              </p>

              <p className="mt-3 text-[11px] font-mono-tabular text-zinc-500">
                Durum kodu: {errorCode}
              </p>

              {playerState === 'error' && (
                <button
                  type="button"
                  onClick={handleManualRetry}
                  className="mt-4 inline-flex items-center gap-1.5 rounded-xl border border-white/[0.15] bg-white/[0.07] px-4 py-2 text-xs font-semibold text-white hover:bg-white/[0.12]"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Yeniden Dene
                </button>
              )}
            </div>
          )}
        </div>

        {/* Floating right-edge vertical swipe controls & queue counter */}
        {canSwipe && (
          <div
            data-no-swipe="true"
            className="absolute right-3 top-1/2 -translate-y-1/2 z-30 flex flex-col items-center gap-1.5"
          >
            <button
              type="button"
              onClick={() => navigateLive('prev')}
              aria-label="Önceki canlı yayın"
              title="Önceki yayın (↑)"
              className="flex h-9 w-9 items-center justify-center rounded-full border border-white/20 bg-black/80 text-white hover:border-[#38BDF8]/70 hover:bg-black active:scale-95 transition-transform duration-150"
            >
              <ChevronUp className="h-4.5 w-4.5" />
            </button>
            <span className="rounded-md bg-black/80 border border-white/10 px-1.5 py-0.5 text-[10px] font-mono-tabular font-semibold text-zinc-200">
              {currentIndex + 1}/{swipeableList.length}
            </span>
            <button
              type="button"
              onClick={() => navigateLive('next')}
              aria-label="Sonraki canlı yayın"
              title="Sonraki yayın (↓)"
              className="flex h-9 w-9 items-center justify-center rounded-full border border-white/20 bg-black/80 text-white hover:border-[#38BDF8]/70 hover:bg-black active:scale-95 transition-transform duration-150"
            >
              <ChevronDown className="h-4.5 w-4.5" />
            </button>
          </div>
        )}

        {/* Brief first-open swipe hint */}
        {canSwipe && showSwipeHint && playerState === 'playing' && (
          <div className="pointer-events-none absolute top-16 left-1/2 -translate-x-1/2 z-20 rounded-full border border-white/15 bg-black/75 px-3 py-1 text-[10px] font-medium text-zinc-200">
            ↑↓ Kaydırarak yayın değiştir
          </div>
        )}

        {/* Bottom Stream Info & Actions */}
        <div className="relative z-20 p-4 sm:p-5 space-y-3">
          {/* Creator row */}
          <div className="flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => {
                destroyEngines();
                onClose();
                onOpenProfile(current.handle);
              }}
              className="flex items-center gap-2.5 min-w-0 text-left group"
            >
              {current.avatarProxyUrl ? (
                <img
                  src={apiUrl(current.avatarProxyUrl)}
                  alt={displayName}
                  referrerPolicy="no-referrer"
                  className={`h-10 w-10 rounded-full object-cover shrink-0 ${
                    current.isLive && playerState !== 'ended'
                      ? 'ring-2 ring-[#EF4444]'
                      : 'border border-white/20'
                  }`}
                />
              ) : (
                <div className="flex h-10 w-10 items-center justify-center rounded-full bg-gradient-to-br from-[#EF4444] to-[#A855F7] text-xs font-bold text-white uppercase shrink-0">
                  {current.handle.slice(0, 2)}
                </div>
              )}
              <div className="min-w-0">
                <p className="font-display text-sm font-bold text-white truncate group-hover:text-[#38BDF8] transition-colors">
                  {displayName}
                </p>
                <p className="text-[11px] font-mono-tabular text-zinc-300 truncate">
                  @{current.handle}
                  {startedLabel && current.isLive ? ` · ${startedLabel}` : ''}
                </p>
              </div>
            </button>

            {/* Honest Real Preview Quality Switcher */}
            {showRealVideoStage && (
              <div className="relative shrink-0">
                <button
                  type="button"
                  onClick={() => setShowQualityMenu((v) => !v)}
                  aria-label="Ön izleme kalitesi seç"
                  className="inline-flex items-center gap-1 rounded-lg border border-white/[0.18] bg-black/75 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:border-[#38BDF8]/60"
                >
                  <SlidersHorizontal className="h-3 w-3 text-[#38BDF8]" />
                  {qualityMode === 'auto'
                    ? 'Otomatik'
                    : qualityMode === 'origin'
                    ? 'Orijinal'
                    : qualityMode === '1080p60'
                    ? '1080p 60'
                    : '720p'}
                </button>
                {showQualityMenu && (
                  <div className="absolute right-0 bottom-full mb-2 w-48 rounded-xl border border-white/[0.14] bg-[#0E0E16]/98 p-1.5 shadow-2xl z-30">
                    {(
                      [
                        { id: 'auto', label: 'Otomatik', enabled: true, note: 'Bağlantıya göre uyarlanır' },
                        { id: 'origin', label: 'Orijinal', enabled: true, note: bestOption?.resolution || 'En yüksek kaynak' },
                        {
                          id: '1080p60',
                          label: '1080p 60 FPS',
                          enabled: can1080p60,
                          note: can1080p60 ? 'Kaynakta mevcut' : 'Kaynak sağlamıyor',
                        },
                        {
                          id: '720p',
                          label: '720p HD',
                          enabled: can720p,
                          note: can720p ? 'Kaynakta mevcut' : 'Kaynak sağlamıyor',
                        },
                      ] as const
                    ).map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        disabled={!item.enabled}
                        onClick={() => applyQualityMode(item.id)}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-[11px] transition-colors ${
                          qualityMode === item.id
                            ? 'bg-[#38BDF8]/20 text-white font-semibold'
                            : item.enabled
                            ? 'text-zinc-200 hover:bg-white/[0.08]'
                            : 'text-zinc-500 cursor-not-allowed opacity-60'
                        }`}
                      >
                        <span>{item.label}</span>
                        <span className="text-[9px] text-zinc-400">{item.note}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {current.title && (
            <p className="text-xs text-white/95 line-clamp-2 drop-shadow">
              {current.title}
            </p>
          )}

          {/* Manual Live Recording Bar (lossless MP4 via FFmpeg) */}
          {onStartRecording && onStopRecording && (
            <div className="space-y-2">
              {recError && (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-[#EF4444]/50 bg-[#1A080C]/90 px-3 py-2 text-[11px] text-red-200">
                  <span className="truncate">{recError}</span>
                  <button
                    type="button"
                    onClick={() => setRecError(null)}
                    aria-label="Kayıt hatasını kapat"
                    className="shrink-0 text-red-300 hover:text-white"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              {activeRecordingForHandle ? (
                <div className="rounded-2xl border border-[#EF4444]/60 bg-[#18070B]/95 p-2.5 shadow-xl">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#EF4444] text-white ${
                          activeRecordingForHandle.status === 'recording' ? 'animate-pulse' : 'opacity-70'
                        }`}
                      >
                        <span className="h-2 w-2 rounded-full bg-white" />
                      </span>
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-white flex items-center gap-1.5">
                          <span>
                            {activeRecordingForHandle.status === 'paused' ? 'DURAKLATILDI' : 'REC'}
                          </span>
                          <span className="font-mono-tabular text-[#FCA5A5]">
                            {formatDuration(activeRecordingForHandle.durationSec + liveTickSec)}
                          </span>
                          {activeRecordingForHandle.mode === 'auto' && (
                            <span className="rounded bg-[#A855F7]/30 px-1 py-[1px] text-[9px] text-[#E9D5FF]">
                              AUTO
                            </span>
                          )}
                        </p>
                        <p className="text-[10px] font-mono-tabular text-zinc-300">
                          {formatBytes(activeRecordingForHandle.fileSizeBytes)} · Kayıpsız MP4
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {onPauseRecording && onResumeRecording && (
                        <button
                          type="button"
                          disabled={recBusy}
                          onClick={() => {
                            setRecBusy(true);
                            setRecError(null);
                            const op =
                              activeRecordingForHandle.status === 'paused'
                                ? onResumeRecording(activeRecordingForHandle.id)
                                : onPauseRecording(activeRecordingForHandle.id);
                            void op
                              .catch((err) =>
                                setRecError(err instanceof Error ? err.message : 'İşlem başarısız.')
                              )
                              .finally(() => setRecBusy(false));
                          }}
                          aria-label={
                            activeRecordingForHandle.status === 'paused'
                              ? 'Kayda devam et'
                              : 'Kaydı duraklat'
                          }
                          className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/20 bg-white/10 text-white hover:bg-white/20 disabled:opacity-50"
                        >
                          {activeRecordingForHandle.status === 'paused' ? (
                            <Play className="h-3.5 w-3.5 fill-current" />
                          ) : (
                            <Pause className="h-3.5 w-3.5" />
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={recBusy}
                        onClick={() => {
                          setRecBusy(true);
                          setRecError(null);
                          void onStopRecording(activeRecordingForHandle.id)
                            .then((done) => {
                              if (done && done.status === 'completed') {
                                setLastCompletedRec(done);
                              } else if (done?.errorMessage) {
                                setRecError(done.errorMessage);
                              }
                            })
                            .catch((err) =>
                              setRecError(err instanceof Error ? err.message : 'Kayıt durdurulamadı.')
                            )
                            .finally(() => setRecBusy(false));
                        }}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#EF4444] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#DC2626] disabled:opacity-50"
                      >
                        <Square className="h-3 w-3 fill-current" />
                        Durdur
                      </button>
                    </div>
                  </div>
                </div>
              ) : lastCompletedRec ? (
                <div className="flex items-center justify-between gap-2 rounded-2xl border border-[#38BDF8]/50 bg-[#08151F]/95 px-3 py-2.5 shadow-xl">
                  <div className="flex items-center gap-2 min-w-0">
                    <CheckCircle2 className="h-4.5 w-4.5 shrink-0 text-[#38BDF8]" />
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-white truncate">Kayıt tamamlandı</p>
                      <p className="text-[10px] font-mono-tabular text-zinc-300 truncate">
                        {formatDuration(lastCompletedRec.durationSec)} ·{' '}
                        {formatBytes(lastCompletedRec.fileSizeBytes)}
                        {lastCompletedRec.resolution ? ` · ${lastCompletedRec.resolution}` : ''}
                        {lastCompletedRec.fps ? ` · ${lastCompletedRec.fps}fps` : ''}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {onOpenRecordingDownload && (
                      <button
                        type="button"
                        onClick={() => onOpenRecordingDownload(lastCompletedRec)}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#38BDF8] px-2.5 py-1.5 text-[11px] font-bold text-black hover:bg-[#7DD3FC]"
                      >
                        <Download className="h-3.5 w-3.5" />
                        İNDİR
                      </button>
                    )}
                    {onOpenRecordingsArchive && (
                      <button
                        type="button"
                        onClick={() => {
                          destroyEngines();
                          onClose();
                          onOpenRecordingsArchive();
                        }}
                        aria-label="Kayıtlarımı aç"
                        title="Kayıtlarım"
                        className="rounded-lg border border-white/15 bg-white/10 p-1.5 text-zinc-200 hover:text-white"
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ) : current.isLive && playerState !== 'ended' ? (
                <div className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={recBusy || !current.streamAvailable}
                    title={
                      current.streamAvailable
                        ? 'Canlı yayını kayıpsız MP4 olarak kaydet'
                        : 'Oynatılabilir yayın akışı olmadığından kayıt başlatılamaz'
                    }
                    onClick={() => {
                      setRecBusy(true);
                      setRecError(null);
                      setLastCompletedRec(null);
                      void onStartRecording(current.handle, recordQuality, keepPermanent)
                        .then((started) => {
                          if (!started) {
                            setRecError('Kayıt başlatılamadı.');
                          }
                        })
                        .catch((err) =>
                          setRecError(err instanceof Error ? err.message : 'Kayıt başlatılamadı.')
                        )
                        .finally(() => setRecBusy(false));
                    }}
                    className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-[#EF4444]/70 bg-[#EF4444] py-2.5 text-xs font-extrabold tracking-wide text-white shadow-lg hover:bg-[#DC2626] disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                  >
                    <span className="h-2.5 w-2.5 rounded-full bg-white" />
                    {recBusy ? 'BAŞLATILIYOR…' : 'REC · KAYDI BAŞLAT'}
                  </button>

                  <button
                    type="button"
                    aria-pressed={keepPermanent}
                    onClick={() => setKeepPermanent((prev) => !prev)}
                    title={
                      keepPermanent
                        ? 'Otomatik 24 saat / 15 gün silmeden muaf tutulacak'
                        : 'Normal 24 saatlik arşiv süresine tabi olacak'
                    }
                    className={`rounded-xl border px-2.5 py-2.5 text-[10px] font-bold transition-colors shrink-0 ${
                      keepPermanent
                        ? 'border-[#38BDF8]/70 bg-[#38BDF8]/20 text-[#7DD3FC]'
                        : 'border-white/[0.16] bg-black/75 text-zinc-400 hover:text-white'
                    }`}
                  >
                    {keepPermanent ? 'KALICI ✓' : '24s'}
                  </button>

                  <select
                    value={recordQuality}
                    onChange={(e) => setRecordQuality(e.target.value as RecordingQualityPref)}
                    aria-label="Kayıt kalitesi seç"
                    className="rounded-xl border border-white/[0.18] bg-black/80 px-2.5 py-2.5 text-[11px] font-semibold text-white focus:border-[#EF4444] focus:outline-none shrink-0"
                  >
                    <option value="auto">En Yüksek</option>
                    <option value="origin">Orijinal</option>
                    <option value="1080p">1080p</option>
                    <option value="2160p">4K</option>
                    <option value="1440p">1440p</option>
                    <option value="720p">720p</option>
                  </select>
                </div>
                <p className="text-[10px] text-zinc-400 text-center">
                  Kayıt kalitesi ön izlemeden bağımsızdır: daima en yüksek gerçek kaynak kaydedilir.
                </p>
              </div>
              ) : null}
            </div>
          )}

          {/* Primary Official Fallback / Open on TikTok */}
          <a
            href={safeLiveUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={`flex w-full items-center justify-center gap-2 rounded-2xl py-3 text-sm font-bold text-white shadow-xl transition-opacity hover:opacity-95 ${
              current.isLive && playerState !== 'ended'
                ? 'bg-gradient-to-r from-[#EF4444] via-[#EC4899] to-[#A855F7]'
                : 'bg-white/[0.12] border border-white/[0.18]'
            }`}
          >
            {current.isLive && playerState !== 'ended' && (
              <Radio className="h-4 w-4 animate-pulse" />
            )}
            {current.isLive && playerState !== 'ended'
              ? 'TikTok’ta Canlı Yayını Aç'
              : 'TikTok Profilini Aç'}
            <ExternalLink className="h-4 w-4" />
          </a>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => onToggleFavoriteFromLive(current)}
              className={`flex items-center justify-center gap-1.5 rounded-xl border py-2 text-xs font-semibold transition-colors ${
                isFavoriteCreator
                  ? 'border-[#FDE047]/60 bg-[#FDE047]/15 text-[#FDE047]'
                  : 'border-white/[0.14] bg-white/[0.06] text-white hover:bg-white/[0.1]'
              }`}
            >
              <Star className={`h-3.5 w-3.5 ${isFavoriteCreator ? 'fill-current' : ''}`} />
              {isFavoriteCreator ? 'Favoride' : 'Favoriye Ekle'}
            </button>

            <button
              type="button"
              onClick={() => onShareLink(safeLiveUrl)}
              className="flex items-center justify-center gap-1.5 rounded-xl border border-white/[0.14] bg-white/[0.06] py-2 text-xs font-semibold text-white hover:bg-white/[0.1] transition-colors"
            >
              <Share2 className="h-3.5 w-3.5" />
              Paylaş
            </button>
          </div>
        </div>
        </div>
        </div>

        {/* RIGHT / BOTTOM: INDEPENDENT REAL-TIME LIVE CHAT PANEL */}
        {showChat && (
          <div
            className={`min-h-0 overflow-hidden ${
              chatExpanded
                ? 'h-[65dvh] md:h-full md:w-[540px] md:shrink-0'
                : 'h-[42dvh] md:h-full md:flex-1 md:min-w-[320px]'
            }`}
          >
            <LiveChatPanel
              handle={current.handle}
              liveUrl={safeLiveUrl}
              isStreamEnded={playerState === 'ended' || !current.isLive}
              isExpanded={chatExpanded}
              onToggleExpand={() => setChatExpanded((prev) => !prev)}
              onHideChat={() => {
                setShowChat(false);
                setChatExpanded(false);
              }}
              onPkUpdate={setPkState}
              onRoomMetaUpdate={handleRoomMetaUpdate}
            />
          </div>
        )}
      </div>
    </div>
  );
}
