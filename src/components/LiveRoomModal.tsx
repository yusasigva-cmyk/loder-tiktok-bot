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
  MoreHorizontal,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Share2,
  ShieldCheck,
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

type PlayerState = 'verifying' | 'loading' | 'playing' | 'retrying' | 'error' | 'ended';

interface FloatingHeart {
  id: number;
  driftX: string;
  driftXEnd: string;
  rot: string;
  rotEnd: string;
  color: string;
  size: number;
}

const HEART_COLORS = ['#fb7185', '#f472b6', '#f43f5e', '#c084fc', '#38bdf8'];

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
  player_init_failed: 'Canlı video oynatıcısı bu cihazda başlatılamadı.',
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
  const prevLikeCountRef = useRef<number | null>(null);
  const heartSeqRef = useRef(0);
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
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [isPaused, setIsPaused] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showQualityMenu, setShowQualityMenu] = useState(false);
  const [showActionsSheet, setShowActionsSheet] = useState(false);
  const [openModeratorsToken, setOpenModeratorsToken] = useState(0);
  const [qualityMode, setQualityMode] = useState<'auto' | 'origin' | '1080p60' | '720p'>('auto');
  const [hlsLevels, setHlsLevels] = useState<
    Array<{ index: number; width: number; height: number; bitrate: number; frameRate?: number }>
  >([]);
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
  const [swipeDir, setSwipeDir] = useState<'next' | 'prev' | null>(null);
  const [swipeTransitionKey, setSwipeTransitionKey] = useState(0);
  const [pkState, setPkState] = useState<LivePkState | null>(null);
  const [liveLikeCount, setLiveLikeCount] = useState<number | null>(null);
  const [likePopKey, setLikePopKey] = useState(0);
  const [floatingHearts, setFloatingHearts] = useState<FloatingHeart[]>([]);
  const [viewportHeight, setViewportHeight] = useState<number | null>(null);

  const liveElementId = live ? `live-room-${live.handle.toLowerCase()}` : '';
  const swipeableList = liveList.length > 1 ? liveList : [];
  const currentIndex = live
    ? swipeableList.findIndex((item) => item.handle.toLowerCase() === live.handle.toLowerCase())
    : -1;
  const canSwipe = Boolean(onSelectLive && swipeableList.length > 1 && currentIndex >= 0);

  // Spawn lightweight floating heart visual (never mutates server likeCount!)
  const spawnHeartBurst = useCallback((count = 1) => {
    const created: FloatingHeart[] = [];
    for (let i = 0; i < count; i++) {
      const id = ++heartSeqRef.current;
      const drift = Math.round((Math.random() - 0.5) * 32);
      const driftEnd = Math.round((Math.random() - 0.5) * 44);
      const rot = Math.round((Math.random() - 0.5) * 26);
      const rotEnd = Math.round((Math.random() - 0.5) * 36);
      created.push({
        id,
        driftX: `${drift}px`,
        driftXEnd: `${driftEnd}px`,
        rot: `${rot}deg`,
        rotEnd: `${rotEnd}deg`,
        color: HEART_COLORS[id % HEART_COLORS.length],
        size: 16 + (id % 3) * 4,
      });
    }
    setFloatingHearts((prev) => [...prev.slice(-14), ...created]);
    setLikePopKey((k) => k + 1);
    const ids = new Set(created.map((h) => h.id));
    window.setTimeout(() => {
      if (mountedRef.current) {
        setFloatingHearts((prev) => prev.filter((h) => !ids.has(h.id)));
      }
    }, 1750);
  }, []);

  // Track mobile keyboard resizing via visualViewport so bottom composer stays visible
  useEffect(() => {
    if (!live || typeof window === 'undefined' || !window.visualViewport) return;
    const vv = window.visualViewport;
    const update = () => {
      if (window.innerWidth < 768) {
        setViewportHeight(Math.round(vv.height));
      } else {
        setViewportHeight(null);
      }
    };
    update();
    vv.addEventListener('resize', update);
    window.addEventListener('resize', update);
    return () => {
      vv.removeEventListener('resize', update);
      window.removeEventListener('resize', update);
    };
  }, [live]);

  // Reset per-room transient states when switching broadcasts
  useEffect(() => {
    setRecordQuality(recordingDefaultQuality);
    setRecError(null);
    setLastCompletedRec(null);
    setQualityMode('auto');
    setShowQualityMenu(false);
    setShowActionsSheet(false);
    setIsPaused(false);
    setPkState(null);
    setLiveLikeCount(null);
    setFloatingHearts([]);
    prevLikeCountRef.current = null;
  }, [live?.handle, recordingDefaultQuality]);

  const handleRoomMetaUpdate = useCallback(
    (meta: LiveChatRoomMeta) => {
      if (typeof meta.likeCount === 'number' && Number.isFinite(meta.likeCount)) {
        const prev = prevLikeCountRef.current;
        if (prev !== null && meta.likeCount > prev) {
          const delta = meta.likeCount - prev;
          spawnHeartBurst(delta > 20 ? 3 : delta > 5 ? 2 : 1);
        }
        prevLikeCountRef.current = meta.likeCount;
        setLiveLikeCount(meta.likeCount);
      }
      if (typeof meta.viewerCount === 'number' && Number.isFinite(meta.viewerCount)) {
        setCurrent((prev) => (prev ? { ...prev, viewerCount: meta.viewerCount } : prev));
      }
    },
    [spawnHeartBurst]
  );

  // Listen to fullscreen state changes
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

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

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      streamInfoAbortRef.current?.abort();
      destroyEngines();
    };
  }, [destroyEngines]);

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

  const navigateLive = useCallback(
    (direction: 'next' | 'prev') => {
      if (!canSwipe || !onSelectLive) return;
      const len = swipeableList.length;
      const nextIndex = direction === 'next' ? (currentIndex + 1) % len : (currentIndex - 1 + len) % len;
      const target = swipeableList[nextIndex];
      if (!target || target.handle.toLowerCase() === live?.handle.toLowerCase()) return;

      setSwipeDir(direction);
      setSwipeTransitionKey((k) => k + 1);
      streamInfoAbortRef.current?.abort();
      destroyEngines();
      onSelectLive(target);
    },
    [canSwipe, currentIndex, destroyEngines, live?.handle, onSelectLive, swipeableList]
  );

  // Background prefetch adjacent live streams for instant swipe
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
          .catch(() => {});
      });
    }, 650);

    return () => window.clearTimeout(timer);
  }, [canSwipe, currentIndex, live?.handle, playerState, swipeableList]);

  useEffect(() => {
    if (!live) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
        return;
      }
      if (e.key === 'Escape') {
        if (showActionsSheet) {
          setShowActionsSheet(false);
          return;
        }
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
  }, [canSwipe, destroyEngines, live, navigateLive, onClose, showActionsSheet]);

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
      const alternate = current.streamOptions.find((o) => !triedUrlsRef.current.has(o.proxyUrl));
      if (alternate) {
        setSelectedOption(alternate);
        return;
      }
      if (code === 'network_error' && retryCountRef.current < MAX_AUTO_RETRIES) {
        retryCountRef.current += 1;
        setPlayerState('retrying');
        destroyEngines();
        retryTimerRef.current = window.setTimeout(() => {
          if (mountedRef.current) setReloadToken((n) => n + 1);
        }, 1500 * retryCountRef.current);
        return;
      }
      setFailure(code, detail);
    };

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
              if (status === 401 || status === 403) tryFallbackOrFail('stream_restricted');
              else if (status === 404 || status === 410) tryFallbackOrFail('stream_ended');
              else if (status === 415) tryFallbackOrFail('unsupported_format');
              else {
                tryFallbackOrFail(
                  'network_error',
                  status
                    ? `Canlı akış sunucusu HTTP ${status} döndü.`
                    : 'Canlı akış sunucusuna erişilemedi.'
                );
              }
            } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
              hls.recoverMediaError();
            } else {
              tryFallbackOrFail('player_init_failed');
            }
          });

          hls.loadSource(apiUrl(selectedOption.proxyUrl));
          hls.attachMedia(el);
        } else if (el.canPlayType('application/vnd.apple.mpegurl')) {
          el.src = apiUrl(selectedOption.proxyUrl);
          el.load();
          startPlayback();
        } else {
          tryFallbackOrFail('unsupported_format');
        }
      } else if (selectedOption.format === 'flv') {
        if (!mpegts.isSupported()) {
          tryFallbackOrFail('unsupported_format', 'Tarayıcınız FLV canlı yayın akışını desteklemiyor.');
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
              if (/403|401/.test(String(errDetail))) tryFallbackOrFail('stream_restricted');
              else if (/404|410/.test(String(errDetail))) tryFallbackOrFail('stream_ended');
              else tryFallbackOrFail('network_error');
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

  useEffect(() => {
    if (!liveElementId) return;
    audioManager.setMuted(isMuted);
    if (!isMuted) setAudioBlocked(false);
  }, [isMuted, liveElementId]);

  // Auto-poll live status every 20s (only kill active video on authoritative statusCode === 4 ended)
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
                viewerCount: st.isLive ? st.viewerCount : prev.viewerCount,
                title: st.title || prev.title,
                isLive:
                  st.isLive || st.errorCode !== 'stream_ended' || st.statusCode !== 4
                    ? prev.isLive || st.isLive
                    : false,
                checkedAt: st.checkedAt,
              }
            : st
        );

        if (!st.isLive && st.errorCode === 'stream_ended' && st.statusCode === 4) {
          setSelectedOption(null);
          setFailure('stream_ended', ERROR_DESCRIPTIONS.stream_ended);
        } else if (
          st.roomId &&
          currentRoomIdRef.current &&
          st.roomId !== currentRoomIdRef.current
        ) {
          currentRoomIdRef.current = st.roomId;
          void verifyAndLoadStreamInfo(handle, true);
        }
      } catch {
        // Ignore transient poll errors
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
  const showRealVideoStage = Boolean(selectedOption && playerState !== 'error' && playerState !== 'ended');
  const activeResolution = selectedOption?.resolution || current.streamResolution;
  const resolutionBadge = (() => {
    if (!activeResolution) return null;
    const m = /^(\d+)x(\d+)$/i.exec(activeResolution);
    const edge = m ? Math.min(Number(m[1]), Number(m[2])) : Number(activeResolution.split('x')[0]);
    return Number.isFinite(edge) && edge > 0 ? `${edge}p` : null;
  })();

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

  const bestOption =
    [...current.streamOptions].sort((a, b) => {
      const hDiff = parseHeightFromOption(b) - parseHeightFromOption(a);
      if (hDiff !== 0) return hDiff;
      return (b.bitrate ?? 0) - (a.bitrate ?? 0);
    })[0] ?? null;

  const option1080 = current.streamOptions.find((o) => parseHeightFromOption(o) >= 1080) ?? null;
  const hls1080 =
    hlsLevels.find((l) => Math.max(l.width, l.height) >= 1080 && (l.frameRate ?? 0) >= 50) ??
    hlsLevels.find((l) => Math.min(l.width, l.height) >= 1080) ??
    null;
  const option720 =
    current.streamOptions.find((o) => {
      const h = parseHeightFromOption(o);
      return h >= 700 && h <= 800;
    }) ?? null;
  const hls720 =
    hlsLevels.find((l) => {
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
      if (hls1080 && hlsRef.current) hlsRef.current.currentLevel = hls1080.index;
      else if (option1080 && option1080.proxyUrl !== selectedOption?.proxyUrl) {
        setSelectedOption(option1080);
      }
      return;
    }
    if (mode === '720p') {
      if (hls720 && hlsRef.current) hlsRef.current.currentLevel = hls720.index;
      else if (option720 && option720.proxyUrl !== selectedOption?.proxyUrl) {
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
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (typeof container.requestFullscreen === 'function') await container.requestFullscreen();
    } catch {
      // ignore unsupported fullscreen API
    }
  };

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
    const shouldSwitch = Math.abs(dy) >= 60 || (Math.abs(dy) >= 28 && Math.abs(dy) / dt >= 0.45);
    const layer = stageSwipeLayerRef.current;
    if (layer) {
      layer.style.transition = 'none';
      layer.style.transform = 'translate3d(0, 0, 0)';
      layer.style.opacity = '1';
    }
    if (shouldSwitch) navigateLive(dy < 0 ? 'next' : 'prev');
    else resetSwipeTransform();
  };

  const handleStageWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!canSwipe) return;
    if (Math.abs(e.deltaY) < 28 || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    const now = Date.now();
    if (now - wheelLockRef.current < 550) return;
    wheelLockRef.current = now;
    navigateLive(e.deltaY > 0 ? 'next' : 'prev');
  };

  const isLiveNow = current.isLive && playerState !== 'ended';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`@${current.handle} canlı yayın`}
      style={viewportHeight ? { height: `${viewportHeight}px` } : undefined}
      className="fixed inset-0 z-50 flex h-[100dvh] w-full items-center justify-center overflow-hidden bg-black md:bg-black/95 md:p-4"
    >
      <div
        className={`relative flex h-full w-full min-w-0 flex-col md:flex-row overflow-hidden bg-black md:rounded-3xl md:border md:border-white/[0.1] shadow-2xl transition-[max-width] duration-200 ${
          showChat
            ? chatExpanded
              ? 'md:h-[min(92dvh,840px)] md:max-w-[1060px]'
              : 'md:h-[min(92dvh,820px)] md:max-w-[920px]'
            : 'md:h-[min(92dvh,820px)] md:max-w-[480px]'
        }`}
      >
        {/* LEFT / TOP COLUMN: CLEAN TOP BAR + WIDE OLED VIDEO STAGE */}
        <div
          className={`flex min-w-0 flex-col overflow-hidden bg-black ${
            showChat
              ? chatExpanded
                ? 'shrink-0 md:shrink md:flex-1 md:h-full md:min-w-[340px]'
                : 'shrink-0 md:shrink md:flex-1 md:h-full md:min-w-[380px]'
              : 'flex-1 h-full w-full'
          }`}
        >
          {/* 1. ÜST BAR — Yayıncı avatarı, kullanıcı adı, beğeni + animasyon, izleyici sayısı, kapatma */}
          <header className="flex items-center justify-between gap-2 border-b border-white/[0.08] bg-black px-3 pt-[max(0.55rem,env(safe-area-inset-top))] pb-2.5 shrink-0">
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
                  className={`h-9 w-9 rounded-full object-cover shrink-0 ${
                    isLiveNow ? 'ring-2 ring-rose-500' : 'border border-white/15'
                  }`}
                />
              ) : (
                <div className="flex h-9 w-9 items-center justify-center rounded-full bg-zinc-800 text-xs font-bold text-white uppercase shrink-0">
                  {current.handle.slice(0, 2)}
                </div>
              )}
              <div className="min-w-0">
                <p className="font-display text-[13px] font-semibold text-white truncate group-hover:text-sky-300 transition-colors">
                  {displayName}
                </p>
                <p className="text-[11px] text-zinc-400 truncate">@{current.handle}</p>
              </div>
            </button>

            <div className="flex items-center gap-1.5 shrink-0">
              {/* Like count + heart animation trigger (visual burst only — never fakes TikTok count) */}
              {isLiveNow && (
                <button
                  type="button"
                  onClick={() => spawnHeartBurst(2)}
                  aria-label="Beğeni animasyonu"
                  title="Gerçek TikTok beğeni sayısı (yerel animasyon)"
                  className="inline-flex h-8 items-center gap-1 rounded-full bg-white/[0.08] hover:bg-white/[0.14] px-2.5 text-[11px] font-mono-tabular font-semibold text-white transition-colors"
                >
                  <Heart
                    key={likePopKey}
                    className={`h-3.5 w-3.5 text-rose-400 fill-rose-400 ${
                      likePopKey > 0 ? 'animate-live-like-pop' : ''
                    }`}
                  />
                  <span>{liveLikeCount !== null ? formatCompactNumber(liveLikeCount) : '—'}</span>
                </button>
              )}

              {/* Live viewer count */}
              {isLiveNow && current.viewerCount !== null && (
                <div
                  aria-label={`${current.viewerCount} canlı izleyici`}
                  className="inline-flex h-8 items-center gap-1 rounded-full bg-white/[0.08] px-2.5 text-[11px] font-mono-tabular font-semibold text-zinc-100"
                >
                  <Eye className="h-3.5 w-3.5 text-zinc-300" />
                  <span>{formatCompactNumber(current.viewerCount)}</span>
                </div>
              )}

              {/* Close stream button */}
              <button
                type="button"
                onClick={() => {
                  destroyEngines();
                  onClose();
                }}
                aria-label="Canlı yayını kapat"
                className="flex h-9 w-9 items-center justify-center rounded-full bg-white/[0.08] text-white hover:bg-white/[0.16] transition-colors"
              >
                <X className="h-4.5 w-4.5" />
              </button>
            </div>
          </header>

          {/* 2. VİDEO ALANI — Pure OLED black, aspect-ratio preserved (object-contain, no crop), minimal indicators */}
          <div
            ref={stageContainerRef}
            onPointerDown={handleStagePointerDown}
            onPointerMove={handleStagePointerMove}
            onPointerUp={handleStagePointerEnd}
            onPointerCancel={handleStagePointerEnd}
            onWheel={handleStageWheel}
            className={`relative w-full overflow-hidden bg-black touch-none select-none gpu-layer ${
              showChat
                ? chatExpanded
                  ? 'h-[32dvh] min-h-[200px] md:h-auto md:min-h-0 md:flex-1'
                  : 'h-[43dvh] min-h-[230px] max-h-[50dvh] md:max-h-none md:h-auto md:min-h-0 md:flex-1'
                : 'flex-1 h-full'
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
              {/* Actual video stream element */}
              <video
                ref={videoRef}
                playsInline
                muted={isMuted}
                className={`absolute inset-0 h-full w-full object-contain bg-black transition-opacity duration-200 gpu-layer ${
                  playerState === 'playing' ? 'opacity-100' : 'opacity-0'
                }`}
              />

              {/* Floating hearts layer (subtle, pointer-events-none) */}
              {floatingHearts.length > 0 && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute right-3 bottom-14 z-20 h-40 w-16 overflow-hidden"
                >
                  {floatingHearts.map((h) => (
                    <Heart
                      key={h.id}
                      style={
                        {
                          width: h.size,
                          height: h.size,
                          color: h.color,
                          fill: h.color,
                          '--heart-drift-x': h.driftX,
                          '--heart-drift-x-end': h.driftXEnd,
                          '--heart-rot': h.rot,
                          '--heart-rot-end': h.rotEnd,
                        } as React.CSSProperties
                      }
                      className="absolute right-3 bottom-0 animate-live-heart-float drop-shadow"
                    />
                  ))}
                </div>
              )}

              {/* Minimal top-left micro-indicators (LIVE / REC only) */}
              <div className="pointer-events-none absolute top-3 left-3 z-20 flex items-center gap-1.5">
                {isLiveNow ? (
                  <span className="inline-flex items-center gap-1 rounded-md bg-rose-600/95 px-2 py-0.5 text-[10px] font-bold tracking-wide text-white shadow">
                    <span className="h-1.5 w-1.5 rounded-full bg-white animate-pulse" />
                    LIVE
                  </span>
                ) : (
                  <span className="rounded-md bg-white/[0.16] px-2 py-0.5 text-[10px] font-semibold text-zinc-200">
                    Sona Erdi
                  </span>
                )}

                {activeRecordingForHandle && (
                  <span className="inline-flex items-center gap-1 rounded-md bg-black/80 border border-rose-500/60 px-2 py-0.5 text-[10px] font-mono-tabular font-semibold text-rose-200">
                    <span
                      className={`h-1.5 w-1.5 rounded-full bg-rose-500 ${
                        activeRecordingForHandle.status === 'recording' ? 'animate-pulse' : ''
                      }`}
                    />
                    {activeRecordingForHandle.status === 'paused' ? 'DURDU' : 'REC'}{' '}
                    {formatDuration(activeRecordingForHandle.durationSec + liveTickSec)}
                  </span>
                )}
              </div>

              {/* Desktop PK score bar over video stage */}
              {pkState && isLiveNow && (
                <div className="hidden md:block absolute top-11 inset-x-3 z-20">
                  <LivePkScoreBar pk={pkState} />
                </div>
              )}

              {/* Subtle bottom-left resolution tag only when playing */}
              {playerState === 'playing' && selectedOption && (
                <div className="pointer-events-none absolute bottom-3 left-3 z-20 text-[10px] font-mono-tabular font-medium text-white/75 drop-shadow">
                  {selectedOption.format.toUpperCase()}
                  {resolutionBadge ? ` · ${resolutionBadge}` : ''}
                </div>
              )}

              {/* Minimal bottom-right controls over video (zero clutter) */}
              <div
                data-no-swipe="true"
                className="absolute bottom-2.5 right-2.5 z-30 flex items-center gap-1.5"
              >
                {showRealVideoStage && playerState === 'playing' && (
                  <button
                    type="button"
                    onClick={handleTogglePause}
                    aria-label={isPaused ? 'Yayını devam ettir' : 'Yayını duraklat'}
                    className="flex h-8 w-8 items-center justify-center rounded-full bg-black/65 backdrop-blur-sm text-white hover:bg-black/90 transition-colors"
                  >
                    {isPaused ? <Play className="h-3.5 w-3.5 fill-current" /> : <Pause className="h-3.5 w-3.5" />}
                  </button>
                )}

                {showRealVideoStage && (
                  <button
                    type="button"
                    onClick={handleToggleMute}
                    aria-label={isMuted ? 'Sesi aç' : 'Sesi kapat'}
                    className="flex h-8 w-8 items-center justify-center rounded-full bg-black/65 backdrop-blur-sm text-white hover:bg-black/90 transition-colors"
                  >
                    {isMuted ? (
                      <VolumeX className="h-3.5 w-3.5 text-rose-400" />
                    ) : (
                      <Volume2 className="h-3.5 w-3.5" />
                    )}
                  </button>
                )}

                {showRealVideoStage && (
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setShowQualityMenu((v) => !v)}
                      aria-label="Yayın kalitesi seç"
                      className="flex h-8 w-8 items-center justify-center rounded-full bg-black/65 backdrop-blur-sm text-white hover:bg-black/90 transition-colors"
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5" />
                    </button>
                    {showQualityMenu && (
                      <div className="absolute right-0 bottom-full mb-2 w-44 rounded-2xl border border-white/[0.12] bg-[#0B0B10]/98 p-1.5 shadow-2xl z-40">
                        {(
                          [
                            { id: 'auto', label: 'Otomatik', enabled: true },
                            { id: 'origin', label: 'Orijinal', enabled: true },
                            { id: '1080p60', label: '1080p 60 FPS', enabled: can1080p60 },
                            { id: '720p', label: '720p HD', enabled: can720p },
                          ] as const
                        ).map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            disabled={!item.enabled}
                            onClick={() => applyQualityMode(item.id)}
                            className={`flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-[11px] transition-colors ${
                              qualityMode === item.id
                                ? 'bg-white text-black font-semibold'
                                : item.enabled
                                ? 'text-zinc-200 hover:bg-white/[0.08]'
                                : 'text-zinc-600 cursor-not-allowed'
                            }`}
                          >
                            <span>{item.label}</span>
                            {!item.enabled && <span className="text-[9px]">Yok</span>}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {showRealVideoStage && (
                  <button
                    type="button"
                    onClick={() => void handleToggleFullscreen()}
                    aria-label={isFullscreen ? 'Tam ekrandan çık' : 'Tam ekran'}
                    className="hidden sm:flex h-8 w-8 items-center justify-center rounded-full bg-black/65 backdrop-blur-sm text-white hover:bg-black/90 transition-colors"
                  >
                    {isFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
                  </button>
                )}

                {!showChat && (
                  <button
                    type="button"
                    onClick={() => setShowChat(true)}
                    aria-label="Sohbeti aç"
                    className="flex h-8 w-8 items-center justify-center rounded-full bg-white text-black hover:bg-zinc-200 transition-colors"
                  >
                    <MessageSquare className="h-3.5 w-3.5" />
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setShowQualityMenu(false);
                    setShowActionsSheet((v) => !v);
                  }}
                  aria-label="Yayın araçları ve kayıt"
                  title="Kayıt, moderatör ve yayın seçenekleri"
                  className={`flex h-8 w-8 items-center justify-center rounded-full backdrop-blur-sm transition-colors ${
                    showActionsSheet
                      ? 'bg-white text-black'
                      : 'bg-black/65 text-white hover:bg-black/90'
                  }`}
                >
                  <MoreHorizontal className="h-4 w-4" />
                </button>
              </div>

              {/* Minimal swipe arrows (only when multiple streams queued) */}
              {canSwipe && (
                <div
                  data-no-swipe="true"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 z-20 flex flex-col items-center gap-1"
                >
                  <button
                    type="button"
                    onClick={() => navigateLive('prev')}
                    aria-label="Önceki canlı yayın"
                    className="flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/90 transition-colors"
                  >
                    <ChevronUp className="h-4 w-4" />
                  </button>
                  <span className="text-[10px] font-mono-tabular text-white/75 drop-shadow">
                    {currentIndex + 1}/{swipeableList.length}
                  </span>
                  <button
                    type="button"
                    onClick={() => navigateLive('next')}
                    aria-label="Sonraki canlı yayın"
                    className="flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/90 transition-colors"
                  >
                    <ChevronDown className="h-4 w-4" />
                  </button>
                </div>
              )}

              {/* Center loading / audio unlock / honest error state */}
              <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center px-6 text-center">
                {(playerState === 'verifying' || playerState === 'loading' || playerState === 'retrying') && (
                  <div className="flex flex-col items-center">
                    <div className="h-10 w-10 rounded-full border-2 border-white/15 border-t-white animate-spin-smooth" />
                    <p className="mt-3 text-xs font-medium text-zinc-200">
                      {playerState === 'verifying'
                        ? 'Canlı yayın doğrulanıyor…'
                        : playerState === 'retrying'
                        ? `Bağlantı yenileniyor (${retryCountRef.current}/${MAX_AUTO_RETRIES})…`
                        : 'Akış başlatılıyor…'}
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
                    className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full bg-black/85 border border-white/25 px-4 py-2 text-xs font-semibold text-white shadow-xl"
                  >
                    <Volume2 className="h-4 w-4" />
                    Sesi açmak için dokun
                  </button>
                )}

                {(playerState === 'error' || playerState === 'ended') && errorCode && (
                  <div className="pointer-events-auto w-full max-w-xs rounded-2xl border border-white/[0.12] bg-[#09090D]/95 p-5 text-center shadow-2xl">
                    <div
                      className={`mx-auto flex h-10 w-10 items-center justify-center rounded-full ${
                        playerState === 'ended'
                          ? 'bg-white/[0.08] text-zinc-300'
                          : 'bg-rose-500/20 text-rose-300'
                      }`}
                    >
                      {playerState === 'ended' ? (
                        <Info className="h-5 w-5" />
                      ) : (
                        <AlertCircle className="h-5 w-5" />
                      )}
                    </div>
                    <h2 className="mt-2.5 font-display text-sm font-bold text-white">
                      {ERROR_TITLES[errorCode]}
                    </h2>
                    <p className="mt-1.5 text-xs text-zinc-400 leading-relaxed">
                      {errorDetail || ERROR_DESCRIPTIONS[errorCode]}
                    </p>
                    <div className="mt-4 flex items-center justify-center gap-2">
                      {playerState === 'error' && (
                        <button
                          type="button"
                          onClick={handleManualRetry}
                          className="inline-flex items-center gap-1.5 rounded-full bg-white px-4 py-2 text-xs font-semibold text-black hover:bg-zinc-200"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          Tekrar Dene
                        </button>
                      )}
                      <a
                        href={safeLiveUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-full border border-white/[0.16] bg-white/[0.06] px-4 py-2 text-xs font-semibold text-white hover:bg-white/[0.12]"
                      >
                        TikTok
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Clean single-line caption bar under video on desktop only */}
          {current.title && (
            <div className="hidden md:flex items-center justify-between gap-3 border-t border-white/[0.07] bg-black px-4 py-2.5 shrink-0">
              <p className="text-xs text-zinc-300 truncate">{current.title}</p>
              {startedLabel && isLiveNow && (
                <span className="text-[11px] font-mono-tabular text-zinc-500 shrink-0">
                  {startedLabel}
                </span>
              )}
            </div>
          )}
        </div>

        {/* 3. CANLI SOHBET + MESAJ GÖNDERME + MODERATÖR YETKİLERİ */}
        {showChat && (
          <div
            className={`min-h-0 min-w-0 overflow-hidden ${
              chatExpanded
                ? 'flex-1 md:flex-none md:h-full md:w-[500px] md:shrink-0'
                : 'flex-1 md:flex-none md:h-full md:w-[390px] lg:w-[420px] md:shrink-0'
            }`}
          >
            <LiveChatPanel
              handle={current.handle}
              liveUrl={safeLiveUrl}
              isStreamEnded={playerState === 'ended' || !current.isLive}
              isExpanded={chatExpanded}
              openModeratorsToken={openModeratorsToken}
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

        {/* Collapsible Actions & Recording Sheet (keeps video unobstructed!) */}
        {showActionsSheet && (
          <div
            className="absolute inset-0 z-40 flex items-end justify-center bg-black/70 backdrop-blur-[2px] md:items-center md:p-4"
            onClick={() => setShowActionsSheet(false)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md rounded-t-3xl md:rounded-3xl border border-white/[0.12] bg-[#0B0B10] p-4 pb-[max(1rem,env(safe-area-inset-bottom))] space-y-3 shadow-2xl"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="font-display text-sm font-semibold text-white truncate">
                    Yayın Araçları
                  </h3>
                  <p className="text-[11px] text-zinc-400 truncate">
                    @{current.handle}
                    {current.title ? ` · ${current.title}` : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowActionsSheet(false)}
                  aria-label="Araçlar panelini kapat"
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-white/[0.08] text-white hover:bg-white/[0.16]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Quick actions */}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => onToggleFavoriteFromLive(current)}
                  className={`flex items-center justify-center gap-1.5 rounded-xl border py-2.5 text-xs font-semibold transition-colors ${
                    isFavoriteCreator
                      ? 'border-amber-400/50 bg-amber-400/15 text-amber-200'
                      : 'border-white/[0.1] bg-white/[0.05] text-white hover:bg-white/[0.1]'
                  }`}
                >
                  <Star className={`h-3.5 w-3.5 ${isFavoriteCreator ? 'fill-current' : ''}`} />
                  {isFavoriteCreator ? 'Favoride' : 'Favoriye Ekle'}
                </button>

                <button
                  type="button"
                  onClick={() => onShareLink(safeLiveUrl)}
                  className="flex items-center justify-center gap-1.5 rounded-xl border border-white/[0.1] bg-white/[0.05] py-2.5 text-xs font-semibold text-white hover:bg-white/[0.1] transition-colors"
                >
                  <Share2 className="h-3.5 w-3.5" />
                  Paylaş
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setShowActionsSheet(false);
                    setShowChat(true);
                    setOpenModeratorsToken((n) => n + 1);
                  }}
                  className="flex items-center justify-center gap-1.5 rounded-xl border border-white/[0.1] bg-white/[0.05] py-2.5 text-xs font-semibold text-white hover:bg-white/[0.1] transition-colors"
                >
                  <ShieldCheck className="h-3.5 w-3.5 text-amber-300" />
                  Moderatörler
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setShowActionsSheet(false);
                    handleManualRetry();
                  }}
                  className="flex items-center justify-center gap-1.5 rounded-xl border border-white/[0.1] bg-white/[0.05] py-2.5 text-xs font-semibold text-white hover:bg-white/[0.1] transition-colors"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                  Akışı Yenile
                </button>
              </div>

              {/* Preserved lossless MP4 recording controls */}
              {onStartRecording && onStopRecording && (
                <div className="space-y-2 border-t border-white/[0.08] pt-3">
                  <p className="text-[11px] font-semibold text-zinc-300">Kayıpsız MP4 Kayıt</p>
                  {recError && (
                    <p className="rounded-xl border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-[11px] text-rose-200">
                      {recError}
                    </p>
                  )}

                  {activeRecordingForHandle ? (
                    <div className="flex items-center justify-between gap-2 rounded-xl border border-rose-500/50 bg-rose-500/10 p-2.5">
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-white font-mono-tabular">
                          {activeRecordingForHandle.status === 'paused' ? 'DURAKLATILDI' : 'REC'}{' '}
                          {formatDuration(activeRecordingForHandle.durationSec + liveTickSec)}
                        </p>
                        <p className="text-[10px] text-zinc-300 font-mono-tabular">
                          {formatBytes(activeRecordingForHandle.fileSizeBytes)}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5">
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
                            className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/10 text-white hover:bg-white/20 disabled:opacity-50"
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
                                if (done && done.status === 'completed') setLastCompletedRec(done);
                                else if (done?.errorMessage) setRecError(done.errorMessage);
                              })
                              .catch((err) =>
                                setRecError(
                                  err instanceof Error ? err.message : 'Kayıt durdurulamadı.'
                                )
                              )
                              .finally(() => setRecBusy(false));
                          }}
                          className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-rose-500 disabled:opacity-50"
                        >
                          <Square className="h-3 w-3 fill-current" />
                          Durdur
                        </button>
                      </div>
                    </div>
                  ) : lastCompletedRec ? (
                    <div className="flex items-center justify-between gap-2 rounded-xl border border-sky-500/40 bg-sky-500/10 px-3 py-2.5">
                      <div className="flex items-center gap-2 min-w-0">
                        <CheckCircle2 className="h-4 w-4 text-sky-400 shrink-0" />
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-white truncate">Kayıt tamamlandı</p>
                          <p className="text-[10px] font-mono-tabular text-zinc-300 truncate">
                            {formatDuration(lastCompletedRec.durationSec)} ·{' '}
                            {formatBytes(lastCompletedRec.fileSizeBytes)}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {onOpenRecordingDownload && (
                          <button
                            type="button"
                            onClick={() => onOpenRecordingDownload(lastCompletedRec)}
                            className="inline-flex items-center gap-1 rounded-lg bg-sky-400 px-2.5 py-1.5 text-[11px] font-bold text-black"
                          >
                            <Download className="h-3.5 w-3.5" />
                            İndir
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
                            aria-label="Kayıtlarım"
                            className="rounded-lg bg-white/10 p-1.5 text-white"
                          >
                            <FolderOpen className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ) : isLiveNow ? (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={recBusy || !current.streamAvailable}
                        onClick={() => {
                          setRecBusy(true);
                          setRecError(null);
                          setLastCompletedRec(null);
                          void onStartRecording(current.handle, recordQuality, keepPermanent)
                            .then((started) => {
                              if (!started) setRecError('Kayıt başlatılamadı.');
                            })
                            .catch((err) =>
                              setRecError(
                                err instanceof Error ? err.message : 'Kayıt başlatılamadı.'
                              )
                            )
                            .finally(() => setRecBusy(false));
                        }}
                        className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-rose-600 py-2.5 text-xs font-bold text-white hover:bg-rose-500 disabled:opacity-40"
                      >
                        <Radio className="h-3.5 w-3.5" />
                        {recBusy ? 'Başlatılıyor…' : 'Kaydı Başlat'}
                      </button>

                      <button
                        type="button"
                        aria-pressed={keepPermanent}
                        onClick={() => setKeepPermanent((prev) => !prev)}
                        className={`rounded-xl border px-2.5 py-2.5 text-[11px] font-semibold shrink-0 ${
                          keepPermanent
                            ? 'border-sky-400/60 bg-sky-400/15 text-sky-200'
                            : 'border-white/[0.12] bg-white/[0.05] text-zinc-300'
                        }`}
                      >
                        {keepPermanent ? 'Kalıcı' : '24s'}
                      </button>

                      <select
                        value={recordQuality}
                        onChange={(e) => setRecordQuality(e.target.value as RecordingQualityPref)}
                        aria-label="Kayıt kalitesi"
                        className="rounded-xl border border-white/[0.12] bg-black px-2 py-2.5 text-[11px] font-semibold text-white shrink-0"
                      >
                        <option value="auto">Oto</option>
                        <option value="origin">Orijinal</option>
                        <option value="1080p">1080p</option>
                        <option value="720p">720p</option>
                      </select>
                    </div>
                  ) : (
                    <p className="text-[11px] text-zinc-500">Yayın sona erdiğinden kayıt başlatılamaz.</p>
                  )}
                </div>
              )}

              <a
                href={safeLiveUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex w-full items-center justify-center gap-2 rounded-full bg-white py-2.5 text-xs font-bold text-black hover:bg-zinc-200 transition-colors"
              >
                {isLiveNow ? 'TikTok’ta Canlı Yayını Aç' : 'TikTok Profilini Aç'}
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
