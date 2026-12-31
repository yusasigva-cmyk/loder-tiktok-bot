import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ChevronDown,
  ExternalLink,
  Eye,
  Gift,
  Heart,
  Maximize2,
  MessageSquare,
  Minimize2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  LiveChatConnectionState,
  LiveChatMessage,
  LiveChatReasonCode,
  LiveChatRoomMeta,
  LivePkState,
  ModerationActionRecord,
  SpamViolationRecord,
} from '../types.ts';
import { formatCompactNumber, isSafeExternalUrl } from '../utils/format.ts';
import { apiUrl } from '../utils/api.ts';
import { LivePkScoreBar } from './LivePkScoreBar.tsx';

const MAX_CHAT_MESSAGES = 150;
const MAX_RECONNECT_ATTEMPTS = 3;

interface LiveChatPanelProps {
  handle: string;
  liveUrl: string;
  isStreamEnded: boolean;
  isExpanded: boolean;
  onToggleExpand: () => void;
  onHideChat: () => void;
  onPkUpdate?: (pk: LivePkState | null) => void;
  onRoomMetaUpdate?: (meta: LiveChatRoomMeta) => void;
}

interface StatusPayload {
  state: LiveChatConnectionState;
  message: string;
  reasonCode: LiveChatReasonCode | null;
  officialUrl: string;
  updatedAt: string;
}

export function LiveChatPanel({
  handle,
  liveUrl,
  isStreamEnded,
  isExpanded,
  onToggleExpand,
  onHideChat,
  onPkUpdate,
  onRoomMetaUpdate,
}: LiveChatPanelProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const eventSourceRef = useRef<EventSource | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const reconnectAttemptsRef = useRef(0);
  const seenIdsRef = useRef<Set<string>>(new Set());
  const autoScrollRef = useRef(true);
  const atBottomRef = useRef(true);

  const [messages, setMessages] = useState<LiveChatMessage[]>([]);
  const [connState, setConnState] = useState<LiveChatConnectionState>('connecting');
  const [statusMessage, setStatusMessage] = useState<string>('Sohbet bağlantısı kuruluyor…');
  const [reasonCode, setReasonCode] = useState<LiveChatReasonCode | null>(null);
  const [roomMeta, setRoomMeta] = useState<LiveChatRoomMeta | null>(null);
  const [pkState, setPkState] = useState<LivePkState | null>(null);
  const [autoScroll, setAutoScroll] = useState(true);
  const [newMessageCount, setNewMessageCount] = useState(0);
  const [connectToken, setConnectToken] = useState(0);
  const [spamAlerts, setSpamAlerts] = useState<SpamViolationRecord[]>([]);
  const [modEvents, setModEvents] = useState<ModerationActionRecord[]>([]);
  const [activeModBanner, setActiveModBanner] = useState<ModerationActionRecord | null>(null);
  const [activeSpamBanner, setActiveSpamBanner] = useState<SpamViolationRecord | null>(null);
  const [showSpamLog, setShowSpamLog] = useState(false);
  const spamIdsRef = useRef<Set<string>>(new Set());
  const modIdsRef = useRef<Set<string>>(new Set());
  const spamBannerTimerRef = useRef<number | null>(null);
  const reasonCodeRef = useRef<LiveChatReasonCode | null>(null);
  const onPkUpdateRef = useRef(onPkUpdate);
  const onRoomMetaUpdateRef = useRef(onRoomMetaUpdate);

  useEffect(() => {
    onPkUpdateRef.current = onPkUpdate;
  }, [onPkUpdate]);

  useEffect(() => {
    onRoomMetaUpdateRef.current = onRoomMetaUpdate;
  }, [onRoomMetaUpdate]);

  useEffect(() => {
    autoScrollRef.current = autoScroll;
  }, [autoScroll]);

  useEffect(() => {
    reasonCodeRef.current = reasonCode;
  }, [reasonCode]);

  const scrollToBottom = useCallback((smooth = true) => {
    const el = scrollContainerRef.current;
    if (!el) return;
    el.scrollTo({
      top: el.scrollHeight,
      behavior: smooth ? 'smooth' : 'auto',
    });
    atBottomRef.current = true;
    setNewMessageCount(0);
  }, []);

  const closeConnection = useCallback(() => {
    if (reconnectTimerRef.current) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (eventSourceRef.current) {
      try {
        eventSourceRef.current.close();
      } catch {
        // ignore
      }
      eventSourceRef.current = null;
    }
  }, []);

  // Stop chat stream immediately if broadcast ends
  useEffect(() => {
    if (isStreamEnded) {
      closeConnection();
      setConnState('ended');
      setReasonCode('stream_ended');
      setStatusMessage('Canlı yayın sona erdi — sohbet akışı durduruldu.');
    }
  }, [isStreamEnded, closeConnection]);

  // Reset messages cleanly when switching live rooms & hydrate recent SQLite spam log
  useEffect(() => {
    seenIdsRef.current.clear();
    spamIdsRef.current.clear();
    modIdsRef.current.clear();
    setMessages([]);
    setSpamAlerts([]);
    setModEvents([]);
    setActiveModBanner(null);
    setActiveSpamBanner(null);
    setShowSpamLog(false);
    setNewMessageCount(0);
    setRoomMeta(null);
    setPkState(null);
    onPkUpdateRef.current?.(null);
    reconnectAttemptsRef.current = 0;

    if (!handle) return;
    let active = true;
    void fetch(apiUrl(`/api/live/spam-events?handle=${encodeURIComponent(handle)}&limit=25`))
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { violations?: SpamViolationRecord[] } | null) => {
        if (!active || !data?.violations) return;
        const fresh: SpamViolationRecord[] = [];
        for (const v of data.violations) {
          if (v?.id && !spamIdsRef.current.has(v.id)) {
            spamIdsRef.current.add(v.id);
            fresh.push(v);
          }
        }
        if (fresh.length > 0) {
          setSpamAlerts((prev) =>
            [...prev, ...fresh]
              .sort((a, b) => Date.parse(b.detectedAt) - Date.parse(a.detectedAt))
              .slice(0, 40)
          );
        }
      })
      .catch(() => {
        // Optional history load
      });
    return () => {
      active = false;
      if (spamBannerTimerRef.current) {
        window.clearTimeout(spamBannerTimerRef.current);
        spamBannerTimerRef.current = null;
      }
    };
  }, [handle]);

  // Establish independent SSE chat connection
  useEffect(() => {
    if (!handle) return;
    // Allow SSE to stay connected when waiting for target streamer to go live again
    if (isStreamEnded && reasonCodeRef.current !== 'waiting_for_live') return;

    closeConnection();
    setConnState(reconnectAttemptsRef.current > 0 ? 'reconnecting' : 'connecting');

    const url = apiUrl(`/api/live/chat/${encodeURIComponent(handle)}`);
    const es = new EventSource(url);
    eventSourceRef.current = es;

    const onStatus = (ev: MessageEvent) => {
      try {
        const data = JSON.parse(ev.data) as StatusPayload;
        setConnState(data.state);
        setStatusMessage(data.message);
        setReasonCode(data.reasonCode);

        // Reset backoff on successful connection or honest terminal state
        if (
          data.state === 'connected' ||
          data.state === 'unavailable' ||
          data.state === 'chat_disabled' ||
          data.state === 'ended'
        ) {
          reconnectAttemptsRef.current = 0;
        }

        // Terminal states stop SSE immediately EXCEPT waiting_for_live (auto-connects when live resumes)
        if (
          data.state === 'unavailable' ||
          data.state === 'chat_disabled' ||
          (data.state === 'ended' && data.reasonCode !== 'waiting_for_live')
        ) {
          es.close();
        }
      } catch {
        // ignore malformed payload
      }
    };

    const onChatMeta = (ev: MessageEvent) => {
      try {
        const meta = JSON.parse(ev.data) as LiveChatRoomMeta;
        setRoomMeta(meta);
        onRoomMetaUpdateRef.current?.(meta);
      } catch {
        // ignore
      }
    };

    const onPkEvent = (ev: MessageEvent) => {
      try {
        const pk = JSON.parse(ev.data) as LivePkState;
        if (pk && Array.isArray(pk.participants)) {
          setPkState(pk);
          onPkUpdateRef.current?.(pk);
        }
      } catch {
        // ignore malformed PK payload
      }
    };

    const onMessage = (ev: MessageEvent) => {
      try {
        const msg = JSON.parse(ev.data) as LiveChatMessage;
        if (!msg.id || seenIdsRef.current.has(msg.id)) return;
        seenIdsRef.current.add(msg.id);

        // Keep deduplication cache bounded
        if (seenIdsRef.current.size > MAX_CHAT_MESSAGES * 3) {
          const oldest = seenIdsRef.current.values().next().value;
          if (oldest) seenIdsRef.current.delete(oldest);
        }

        setMessages((prev) => {
          const next = [...prev, msg];
          return next.length > MAX_CHAT_MESSAGES ? next.slice(next.length - MAX_CHAT_MESSAGES) : next;
        });

        if (autoScrollRef.current && atBottomRef.current) {
          window.requestAnimationFrame(() => scrollToBottom(true));
        } else {
          setNewMessageCount((n) => n + 1);
        }
      } catch {
        // ignore malformed message
      }
    };

    const onSpamAlert = (ev: MessageEvent) => {
      try {
        const alert = JSON.parse(ev.data) as SpamViolationRecord;
        if (!alert?.id || spamIdsRef.current.has(alert.id)) return;
        spamIdsRef.current.add(alert.id);
        setSpamAlerts((prev) => [alert, ...prev].slice(0, 40));
        setActiveSpamBanner(alert);
        if (spamBannerTimerRef.current) {
          window.clearTimeout(spamBannerTimerRef.current);
        }
        spamBannerTimerRef.current = window.setTimeout(() => {
          setActiveSpamBanner((curr) => (curr?.id === alert.id ? null : curr));
        }, 7000);
      } catch {
        // ignore malformed alert
      }
    };

    const onModerationEvent = (ev: MessageEvent) => {
      try {
        const record = JSON.parse(ev.data) as ModerationActionRecord;
        if (!record?.id || modIdsRef.current.has(record.id)) return;
        modIdsRef.current.add(record.id);
        setModEvents((prev) => [record, ...prev].slice(0, 40));
        setActiveModBanner(record);
        if (spamBannerTimerRef.current) {
          window.clearTimeout(spamBannerTimerRef.current);
        }
        spamBannerTimerRef.current = window.setTimeout(() => {
          setActiveModBanner((curr) => (curr?.id === record.id ? null : curr));
        }, 7000);
      } catch {
        // ignore malformed moderation event
      }
    };

    es.addEventListener('status', onStatus);
    es.addEventListener('chat_meta', onChatMeta);
    es.addEventListener('pk_update', onPkEvent);
    es.addEventListener('message', onMessage);
    es.addEventListener('spam_alert', onSpamAlert);
    es.addEventListener('moderation_event', onModerationEvent);

    es.onerror = () => {
      es.close();
      if (isStreamEnded && reasonCodeRef.current !== 'waiting_for_live') return;

      // Only retry transient failures, never spam unavailable/ended rooms
      if (reconnectAttemptsRef.current < MAX_RECONNECT_ATTEMPTS) {
        reconnectAttemptsRef.current += 1;
        setConnState('reconnecting');
        setStatusMessage(
          `Sohbet bağlantısı kesildi — yeniden bağlanılıyor (${reconnectAttemptsRef.current}/${MAX_RECONNECT_ATTEMPTS})…`
        );
        reconnectTimerRef.current = window.setTimeout(() => {
          setConnectToken((t) => t + 1);
        }, 2500 * reconnectAttemptsRef.current);
      } else {
        setConnState('error');
        setReasonCode('network_error');
        setStatusMessage('Canlı sohbet bağlantısı kurulamadı. Yeniden deneyebilirsiniz.');
      }
    };

    return () => {
      es.removeEventListener('status', onStatus);
      es.removeEventListener('chat_meta', onChatMeta);
      es.removeEventListener('pk_update', onPkEvent);
      es.removeEventListener('message', onMessage);
      es.removeEventListener('spam_alert', onSpamAlert);
      es.removeEventListener('moderation_event', onModerationEvent);
      closeConnection();
    };
  }, [handle, isStreamEnded, connectToken, closeConnection, scrollToBottom]);

  const handleScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const isNearBottom = distanceFromBottom < 48;
    atBottomRef.current = isNearBottom;
    if (isNearBottom) {
      setNewMessageCount(0);
    }
  };

  const handleClear = () => {
    setMessages([]);
    setNewMessageCount(0);
  };

  const handleManualReconnect = () => {
    reconnectAttemptsRef.current = 0;
    setConnectToken((t) => t + 1);
  };

  const isSpamSystemActive = connState === 'connected' || Boolean(roomMeta?.connectorActive);

  const safeOfficialUrl = isSafeExternalUrl(roomMeta?.officialUrl || liveUrl)
    ? roomMeta?.officialUrl || liveUrl
    : `https://www.tiktok.com/@${encodeURIComponent(handle)}/live`;

  const statusBadge = (() => {
    switch (connState) {
      case 'connected':
        return { label: 'Canlı', dot: 'bg-[#38BDF8] animate-pulse', text: 'text-[#7DD3FC]' };
      case 'connecting':
      case 'reconnecting':
        return {
          label: connState === 'reconnecting' ? 'Yeniden Bağlanıyor' : 'Bağlanıyor',
          dot: 'bg-[#A855F7] animate-pulse',
          text: 'text-[#D8B4FE]',
        };
      case 'ended':
        return reasonCode === 'waiting_for_live'
          ? { label: 'Bekleniyor', dot: 'bg-amber-400 animate-pulse', text: 'text-amber-300' }
          : { label: 'Sona Erdi', dot: 'bg-zinc-500', text: 'text-zinc-400' };
      case 'chat_disabled':
        return { label: 'Kapalı', dot: 'bg-amber-400', text: 'text-amber-300' };
      case 'unavailable':
        return { label: 'API Yok', dot: 'bg-[#A855F7]', text: 'text-[#C084FC]' };
      case 'error':
      default:
        return { label: 'Bağlantı Yok', dot: 'bg-[#EF4444]', text: 'text-red-300' };
    }
  })();

  return (
    <aside
      aria-label="Canlı yayın sohbeti"
      className="relative flex h-full w-full flex-col overflow-hidden bg-[#06060B]/95 backdrop-blur-xl border-t md:border-t-0 md:border-l border-white/[0.1]"
    >
      {/* Header & Controls */}
      <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] px-3.5 py-2.5 bg-gradient-to-r from-[#A855F7]/12 via-transparent to-[#38BDF8]/12 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <MessageSquare className="h-4 w-4 text-[#A855F7] shrink-0" />
          <h3 className="font-display text-xs sm:text-sm font-bold text-white truncate">
            Canlı Sohbet
          </h3>
          <span
            className={`inline-flex items-center gap-1 rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-semibold ${statusBadge.text}`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${statusBadge.dot}`} />
            {statusBadge.label}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setShowSpamLog((v) => !v)}
            title={`Spam algılama: ${isSpamSystemActive ? 'Aktif' : 'Pasif'} (otomatik susturma kapalı)`}
            aria-label="Spam kayıtlarını göster"
            className={`inline-flex items-center gap-1 rounded-lg px-1.5 py-1 text-[10px] font-mono-tabular font-semibold transition-colors ${
              spamAlerts.length > 0
                ? 'bg-red-500/20 text-red-300 border border-red-500/45 hover:bg-red-500/30'
                : showSpamLog
                ? 'bg-white/[0.1] text-white'
                : 'text-zinc-400 hover:bg-white/[0.08] hover:text-white'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                isSpamSystemActive ? 'bg-emerald-400' : 'bg-zinc-500'
              }`}
            />
            <ShieldAlert className="h-3.5 w-3.5" />
            <span>{Math.max(spamAlerts.length, modEvents.length)}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const next = !autoScroll;
              setAutoScroll(next);
              if (next) scrollToBottom(true);
            }}
            title={autoScroll ? 'Otomatik kaydırmayı durdur' : 'Otomatik kaydırmayı aç'}
            aria-label="Otomatik kaydır"
            className={`rounded-lg p-1.5 text-[11px] transition-colors ${
              autoScroll
                ? 'bg-[#38BDF8]/20 text-[#7DD3FC]'
                : 'text-zinc-400 hover:bg-white/[0.08] hover:text-white'
            }`}
          >
            <ArrowDown className="h-3.5 w-3.5" />
          </button>

          {messages.length > 0 && (
            <button
              type="button"
              onClick={handleClear}
              title="Sohbeti temizle"
              aria-label="Sohbeti temizle"
              className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.08] hover:text-[#F472B6] transition-colors"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={handleManualReconnect}
            title="Sohbet bağlantısını yenile"
            aria-label="Sohbeti yeniden bağla"
            disabled={isStreamEnded}
            className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.08] hover:text-white disabled:opacity-35 transition-colors"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${
                connState === 'connecting' || connState === 'reconnecting' ? 'animate-spin' : ''
              }`}
            />
          </button>

          <button
            type="button"
            onClick={onToggleExpand}
            title={isExpanded ? 'Sohbeti daralt' : 'Sohbeti genişlet'}
            aria-label={isExpanded ? 'Sohbeti daralt' : 'Sohbeti genişlet'}
            className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.08] hover:text-white transition-colors"
          >
            {isExpanded ? (
              <Minimize2 className="h-3.5 w-3.5" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" />
            )}
          </button>

          <button
            type="button"
            onClick={onHideChat}
            title="Sohbeti gizle (video devam eder)"
            aria-label="Sohbeti gizle"
            className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.08] hover:text-white transition-colors"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Real-time verified viewer & like counters + PK score bar */}
      {roomMeta && (roomMeta.viewerCount !== null || (roomMeta.likeCount ?? null) !== null) && (
        <div className="flex items-center gap-3 border-b border-white/[0.06] bg-black/30 px-3.5 py-1.5 text-[10px] font-mono-tabular text-zinc-300 shrink-0">
          {roomMeta.viewerCount !== null && (
            <span className="inline-flex items-center gap-1">
              <Eye className="h-3 w-3 text-[#FCA5A5]" />
              {formatCompactNumber(roomMeta.viewerCount)} izleyici
            </span>
          )}
          {typeof roomMeta.likeCount === 'number' && roomMeta.likeCount >= 0 && (
            <span className="inline-flex items-center gap-1">
              <Heart className="h-3 w-3 text-[#F472B6]" />
              {formatCompactNumber(roomMeta.likeCount)} beğeni
            </span>
          )}
        </div>
      )}

      {pkState && (
        <div className="border-b border-white/[0.08] bg-black/45 px-2.5 py-2 shrink-0">
          <LivePkScoreBar pk={pkState} compact />
        </div>
      )}

      {/* Instant real-time AI moderation / spam alert banner */}
      {(activeModBanner || activeSpamBanner) && (
        <div
          role="alert"
          className="flex items-start justify-between gap-2 border-b border-red-500/45 bg-red-500/15 px-3 py-2 text-[11px] text-red-100 shrink-0 animate-fade-up"
        >
          <div className="flex items-start gap-2 min-w-0">
            <ShieldAlert className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
            <div className="min-w-0">
              {activeModBanner ? (
                <>
                  <p className="font-semibold text-red-200 truncate">
                    {activeModBanner.category === 'spam'
                      ? `Spam: @${activeModBanner.uniqueId}`
                      : activeModBanner.category === 'profanity'
                      ? `Küfür: @${activeModBanner.uniqueId}`
                      : activeModBanner.category === 'harassment'
                      ? `Taciz: @${activeModBanner.uniqueId}`
                      : activeModBanner.category === 'scam_link'
                      ? `Şüpheli Link: @${activeModBanner.uniqueId}`
                      : activeModBanner.category === 'advertising'
                      ? `Reklam: @${activeModBanner.uniqueId}`
                      : `İhlal: @${activeModBanner.uniqueId}`}
                  </p>
                  <p className="text-[10px] text-red-100/85 truncate">
                    “{activeModBanner.messageText}” ·{' '}
                    {activeModBanner.actionStatus === 'applied'
                      ? `${activeModBanner.muteDurationMinutes} dk susturuldu`
                      : activeModBanner.actionStatus === 'unsupported_no_api_permission'
                      ? 'API yetkisi yok · moderatöre bildirildi'
                      : activeModBanner.actionStatus === 'disconnected_safe'
                      ? 'Bağlantı yok · güvenli mod'
                      : activeModBanner.actionStatus === 'failed'
                      ? 'Susturma başarısız · bildirildi'
                      : 'Uyarı kaydedildi'}
                  </p>
                </>
              ) : activeSpamBanner ? (
                <>
                  <p className="font-semibold text-red-200 truncate">
                    Spam algılandı: @{activeSpamBanner.uniqueId} ({activeSpamBanner.repeatCount}× / 5 sn)
                  </p>
                  <p className="text-[10px] text-red-100/85 truncate">
                    “{activeSpamBanner.sampleText}” · Moderatöre bildirildi
                  </p>
                </>
              ) : null}
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setActiveModBanner(null);
              setActiveSpamBanner(null);
            }}
            aria-label="Moderasyon uyarısını kapat"
            className="text-red-200 hover:text-white shrink-0"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Collapsible recent spam violations log */}
      {showSpamLog && (
        <div className="border-b border-white/[0.08] bg-[#0B0910] px-3 py-2.5 max-h-48 overflow-y-auto shrink-0 space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[10px] text-zinc-400">
            <span className="font-semibold text-red-300 inline-flex items-center gap-1.5">
              Son Tespit Edilen Spamlar ({spamAlerts.length})
            </span>
            <span
              className={`inline-flex items-center gap-1 font-semibold ${
                isSpamSystemActive ? 'text-emerald-300' : 'text-zinc-500'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  isSpamSystemActive ? 'bg-emerald-400' : 'bg-zinc-500'
                }`}
              />
              {isSpamSystemActive ? 'Aktif' : 'Pasif'}
            </span>
          </div>
          <div className="text-[10px] text-zinc-500">
            5 sn / 3 benzer ardışık mesaj · Yalnızca uyarı modu
          </div>
          {spamAlerts.length === 0 ? (
            <p className="text-[11px] text-zinc-500 py-2">Henüz spam ihlali tespit edilmedi.</p>
          ) : (
            spamAlerts.map((v) => (
              <div
                key={v.id}
                className="rounded-lg border border-red-500/35 bg-red-500/12 px-2.5 py-1.5 text-[10px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-red-200 truncate">@{v.uniqueId}</span>
                  <span className="font-mono-tabular text-red-300 shrink-0">
                    {v.repeatCount}× · {new Date(v.detectedAt).toLocaleTimeString('tr-TR')}
                  </span>
                </div>
                <p className="text-zinc-100 break-words mt-0.5">{v.sampleText}</p>
              </div>
            ))
          )}
        </div>
      )}

      {/* Scrollable Real Messages / Honest State Area */}
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className="relative flex-1 overflow-y-auto px-3.5 py-3 space-y-2.5"
        style={{ scrollbarWidth: 'thin' }}
      >
        {(connState === 'connecting' || connState === 'reconnecting') && messages.length === 0 && (
          <div className="flex h-full min-h-[160px] flex-col items-center justify-center text-center px-4">
            <div className="h-8 w-8 rounded-full border-2 border-white/15 border-t-[#A855F7] border-r-[#38BDF8] animate-spin-smooth" />
            <p className="mt-3 text-xs font-medium text-zinc-300">{statusMessage}</p>
          </div>
        )}

        {(connState === 'unavailable' ||
          connState === 'chat_disabled' ||
          connState === 'ended' ||
          connState === 'error') &&
          messages.length === 0 && (
            <div className="flex h-full min-h-[180px] flex-col items-center justify-center text-center px-3">
              <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-white/[0.1] bg-gradient-to-br from-[#A855F7]/20 to-[#38BDF8]/15 text-[#C084FC]">
                {connState === 'error' ? (
                  <WifiOff className="h-5 w-5 text-[#FCA5A5]" />
                ) : (
                  <MessageSquare className="h-5 w-5" />
                )}
              </div>

              <h4 className="mt-3 font-display text-sm font-bold text-white">
                {connState === 'chat_disabled'
                  ? 'Sohbet Yayıncı Tarafından Kapalı'
                  : reasonCode === 'waiting_for_live'
                  ? 'Yayın Açılması Bekleniyor'
                  : connState === 'ended'
                  ? 'Sohbet Akışı Durduruldu'
                  : reasonCode === 'rate_limited'
                  ? 'Ücretsiz Bağlantı Limiti Doldu'
                  : connState === 'error'
                  ? 'Sohbet Bağlantısı Başarısız'
                  : 'Resmi Canlı Sohbet API Erişimi Yok'}
              </h4>

              <p className="mt-1.5 text-xs text-zinc-400 leading-relaxed max-w-[290px]">
                {statusMessage}
              </p>

              {/* Real verified room metadata (never fake chat messages) */}
              {roomMeta && (
                <div className="mt-3 flex flex-wrap items-center justify-center gap-2 text-[10px] font-mono-tabular text-zinc-400">
                  {roomMeta.viewerCount !== null && (
                    <span className="rounded-md bg-white/[0.05] px-2 py-0.5">
                      {formatCompactNumber(roomMeta.viewerCount)} izleyici
                    </span>
                  )}
                  {roomMeta.enableChat !== null && (
                    <span className="rounded-md bg-white/[0.05] px-2 py-0.5">
                      Oda Sohbeti: {roomMeta.enableChat ? 'Açık' : 'Kapalı'}
                    </span>
                  )}
                  {reasonCode && (
                    <span className="rounded-md bg-white/[0.04] px-2 py-0.5 text-zinc-500">
                      {reasonCode}
                    </span>
                  )}
                </div>
              )}

              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <a
                  href={safeOfficialUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#A855F7] to-[#38BDF8] px-4 py-2 text-xs font-bold text-white hover:opacity-95 transition-opacity"
                >
                  TikTok’ta Sohbeti Aç
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
                {connState === 'error' && !isStreamEnded && (
                  <button
                    type="button"
                    onClick={handleManualReconnect}
                    className="rounded-xl border border-white/[0.15] bg-white/[0.05] px-3 py-2 text-xs font-semibold text-white hover:bg-white/[0.1]"
                  >
                    Tekrar Dene
                  </button>
                )}
              </div>
            </div>
          )}

        {/* Real streaming chat messages */}
        {messages.map((msg) => {
          if (msg.type === 'gift') {
            return (
              <div
                key={msg.id}
                className="flex items-center gap-2 rounded-xl border border-[#EC4899]/35 bg-[#EC4899]/10 px-2.5 py-2 text-xs animate-fade-up"
              >
                <Gift className="h-4 w-4 text-[#F472B6] shrink-0" />
                <div className="min-w-0">
                  <span className="font-semibold text-white">@{msg.uniqueId}</span>{' '}
                  <span className="text-pink-200">
                    {msg.giftName || msg.text || 'hediye gönderdi'}
                    {msg.giftCount && msg.giftCount > 1 ? ` ×${msg.giftCount}` : ''}
                  </span>
                </div>
              </div>
            );
          }

          if (msg.type === 'system') {
            return (
              <div
                key={msg.id}
                className="rounded-lg bg-white/[0.04] px-2.5 py-1.5 text-[11px] text-zinc-400 animate-fade-up"
              >
                {msg.text}
              </div>
            );
          }

          return (
            <div
              key={msg.id}
              className={`flex items-start gap-2 text-xs leading-snug animate-fade-up ${
                msg.spamFlag || msg.moderationFlag
                  ? 'rounded-xl border border-red-500/55 bg-red-500/15 px-2.5 py-2'
                  : ''
              }`}
            >
              {msg.avatarProxyUrl ? (
                <img
                  src={apiUrl(msg.avatarProxyUrl)}
                  alt={msg.uniqueId}
                  referrerPolicy="no-referrer"
                  className="h-6 w-6 rounded-full object-cover border border-white/15 shrink-0 mt-0.5"
                />
              ) : (
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-gradient-to-br from-[#A855F7]/60 to-[#38BDF8]/60 text-[10px] font-bold text-white uppercase shrink-0 mt-0.5">
                  {msg.uniqueId.slice(0, 1)}
                </span>
              )}

              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1">
                  <span className="font-semibold text-[#C4B5FD] truncate max-w-[140px]">
                    @{msg.uniqueId}
                  </span>
                  {msg.isHost && (
                    <span className="rounded bg-[#EF4444]/85 px-1 py-[1px] text-[9px] font-bold text-white uppercase">
                      Yayıncı
                    </span>
                  )}
                  {!msg.isHost && msg.isModerator && (
                    <span className="inline-flex items-center gap-0.5 rounded bg-[#38BDF8]/25 border border-[#38BDF8]/40 px-1 py-[1px] text-[9px] font-bold text-[#7DD3FC]">
                      <ShieldCheck className="h-2.5 w-2.5" />
                      Mod
                    </span>
                  )}
                  {(msg.spamFlag || msg.moderationFlag) && (
                    <span
                      title={msg.moderationReason || msg.spamReason || 'Moderasyon ihlali tespit edildi'}
                      className="inline-flex items-center gap-0.5 rounded bg-red-500/90 border border-red-400/70 px-1.5 py-[1px] text-[9px] font-bold text-white uppercase tracking-wide"
                    >
                      <ShieldAlert className="h-2.5 w-2.5" />
                      {msg.moderationCategory === 'profanity'
                        ? 'Küfür'
                        : msg.moderationCategory === 'harassment'
                        ? 'Taciz'
                        : msg.moderationCategory === 'scam_link'
                        ? 'Link'
                        : msg.moderationCategory === 'advertising'
                        ? 'Reklam'
                        : msg.moderationCategory === 'blacklisted_word'
                        ? 'Yasaklı'
                        : msg.moderationCategory === 'blacklisted_user'
                        ? 'Kara Liste'
                        : 'Spam'}
                    </span>
                  )}
                </div>
                <p className="text-zinc-100 break-words mt-0.5">{msg.text}</p>
              </div>
            </div>
          );
        })}
      </div>

      {/* Floating New Messages Indicator */}
      {newMessageCount > 0 && (
        <button
          type="button"
          onClick={() => scrollToBottom(true)}
          className="absolute bottom-12 left-1/2 -translate-x-1/2 inline-flex items-center gap-1 rounded-full bg-gradient-to-r from-[#A855F7] to-[#38BDF8] px-3 py-1 text-[11px] font-bold text-white shadow-xl"
        >
          <ChevronDown className="h-3.5 w-3.5" />
          {newMessageCount} yeni mesaj
        </button>
      )}

      {/* Footer note */}
      <div className="border-t border-white/[0.07] px-3.5 py-2 flex items-center justify-between gap-2 text-[10px] text-zinc-500 bg-black/40 shrink-0">
        <span className="truncate">
          {isSpamSystemActive
            ? `Gerçek sohbet · Spam Koruma: Aktif · maks. ${MAX_CHAT_MESSAGES} mesaj`
            : reasonCode === 'waiting_for_live'
            ? 'Spam Koruma: Pasif · 5 sn’de bir yayın kontrol ediliyor'
            : 'Spam Koruma: Pasif · yalnızca gerçek veri'}
        </span>
        <a
          href={safeOfficialUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="text-[#7DD3FC] hover:text-white whitespace-nowrap shrink-0 inline-flex items-center gap-0.5"
        >
          TikTok
          <ExternalLink className="h-2.5 w-2.5" />
        </a>
      </div>
    </aside>
  );
}
