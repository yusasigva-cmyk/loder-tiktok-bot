import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ChevronDown,
  ExternalLink,
  Gift,
  Maximize2,
  MessageSquare,
  Minimize2,
  RefreshCw,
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
} from '../types.ts';
import { formatCompactNumber, isSafeExternalUrl } from '../utils/format.ts';

const MAX_CHAT_MESSAGES = 150;
const MAX_RECONNECT_ATTEMPTS = 3;

interface LiveChatPanelProps {
  handle: string;
  liveUrl: string;
  isStreamEnded: boolean;
  isExpanded: boolean;
  onToggleExpand: () => void;
  onHideChat: () => void;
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
  const [autoScroll, setAutoScroll] = useState(true);
  const [newMessageCount, setNewMessageCount] = useState(0);
  const [connectToken, setConnectToken] = useState(0);

  useEffect(() => {
    autoScrollRef.current = autoScroll;
  }, [autoScroll]);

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

  // Reset messages cleanly when switching live rooms
  useEffect(() => {
    seenIdsRef.current.clear();
    setMessages([]);
    setNewMessageCount(0);
    setRoomMeta(null);
    reconnectAttemptsRef.current = 0;
  }, [handle]);

  // Establish independent SSE chat connection
  useEffect(() => {
    if (!handle || isStreamEnded) return;

    closeConnection();
    setConnState(reconnectAttemptsRef.current > 0 ? 'reconnecting' : 'connecting');

    const url = `/api/live/chat/${encodeURIComponent(handle)}`;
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

        // Terminal states stop SSE immediately to avoid wasteful reconnect requests
        if (
          data.state === 'unavailable' ||
          data.state === 'chat_disabled' ||
          data.state === 'ended'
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
      } catch {
        // ignore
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

    es.addEventListener('status', onStatus);
    es.addEventListener('chat_meta', onChatMeta);
    es.addEventListener('message', onMessage);

    es.onerror = () => {
      es.close();
      if (isStreamEnded) return;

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
      es.removeEventListener('message', onMessage);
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
        return { label: 'Sona Erdi', dot: 'bg-zinc-500', text: 'text-zinc-400' };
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
                  : connState === 'ended'
                  ? 'Sohbet Akışı Durduruldu'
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
            <div key={msg.id} className="flex items-start gap-2 text-xs leading-snug animate-fade-up">
              {msg.avatarProxyUrl ? (
                <img
                  src={msg.avatarProxyUrl}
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
          {connState === 'connected'
            ? `Gerçek zamanlı akış aktif · en fazla ${MAX_CHAT_MESSAGES} mesaj`
            : 'Sahte mesaj üretilmez · yalnızca resmi veri'}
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
