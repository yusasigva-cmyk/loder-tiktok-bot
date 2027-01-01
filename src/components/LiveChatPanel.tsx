import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  Gift,
  KeyRound,
  Lock,
  Maximize2,
  MessageSquare,
  Minimize2,
  RefreshCw,
  SendHorizontal,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserMinus,
  UserPlus,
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
  ModerationAdminAuthStatus,
  ModerationCapabilityStatus,
  ModerationSettings,
  SpamViolationRecord,
} from '../types.ts';
import { apiUrl } from '../utils/api.ts';
import { formatCompactNumber, isSafeExternalUrl } from '../utils/format.ts';
import { LivePkScoreBar } from './LivePkScoreBar.tsx';

const MAX_CHAT_MESSAGES = 150;
const MAX_RECONNECT_ATTEMPTS = 5;
const MAX_SEND_LENGTH = 200;

interface LiveChatPanelProps {
  handle: string;
  liveUrl: string;
  isStreamEnded: boolean;
  isExpanded: boolean;
  openModeratorsToken?: number;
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

function normalizeHandleKey(raw: string): string {
  return raw
    .trim()
    .replace(/^@+/, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '')
    .slice(0, 60);
}

function formatModCategoryLabel(category: LiveChatMessage['moderationCategory']): string {
  switch (category) {
    case 'profanity':
      return 'Küfür';
    case 'harassment':
      return 'Hakaret';
    case 'threat':
      return 'Tehdit';
    case 'scam':
      return 'Dolandırıcılık';
    case 'scam_link':
      return 'Şüpheli Link';
    case 'advertising':
      return 'Reklam';
    case 'blacklisted_word':
      return 'Yasaklı';
    case 'blacklisted_user':
      return 'Kara Liste';
    default:
      return 'Spam';
  }
}

export function LiveChatPanel({
  handle,
  liveUrl,
  isStreamEnded,
  isExpanded,
  openModeratorsToken = 0,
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
  const spamIdsRef = useRef<Set<string>>(new Set());
  const modIdsRef = useRef<Set<string>>(new Set());
  const spamBannerTimerRef = useRef<number | null>(null);
  const reasonCodeRef = useRef<LiveChatReasonCode | null>(null);
  const onPkUpdateRef = useRef(onPkUpdate);
  const onRoomMetaUpdateRef = useRef(onRoomMetaUpdate);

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
  const [modSettings, setModSettings] = useState<ModerationSettings | null>(null);
  const [modCapabilities, setModCapabilities] = useState<ModerationCapabilityStatus | null>(null);
  const [adminAuth, setAdminAuth] = useState<ModerationAdminAuthStatus | null>(null);
  const [activeModBanner, setActiveModBanner] = useState<ModerationActionRecord | null>(null);
  const [activeSpamBanner, setActiveSpamBanner] = useState<SpamViolationRecord | null>(null);
  const [showSpamLog, setShowSpamLog] = useState(false);
  const [showModeratorsSheet, setShowModeratorsSheet] = useState(false);

  // Moderator management state (app-level moderators stored in SQLite via PUT /api/moderation/settings)
  const [newModHandle, setNewModHandle] = useState('');
  const [adminToken, setAdminToken] = useState('');
  const [adminAuthBusy, setAdminAuthBusy] = useState(false);
  const [showTokenInput, setShowTokenInput] = useState(false);
  const [modBusy, setModBusy] = useState(false);
  const [modFeedback, setModFeedback] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);
  const [copiedHandle, setCopiedHandle] = useState<string | null>(null);

  // Honest chat send capability state
  const sendingRef = useRef(false);
  const [chatSendSupported, setChatSendSupported] = useState(false);
  const [chatSendMode, setChatSendMode] = useState<'none' | 'unofficial_euler_session'>('none');
  const [chatSendReason, setChatSendReason] = useState(
    'TikTok resmî sohbet gönderim API yetkisi yok · salt okunur'
  );
  const [draftText, setDraftText] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sendNotice, setSendNotice] = useState<string | null>(null);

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

  useEffect(() => {
    if (openModeratorsToken > 0) {
      setShowModeratorsSheet(true);
      setShowSpamLog(false);
    }
  }, [openModeratorsToken]);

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

  // Stop chat stream & clear stale broadcast buffers immediately if broadcast ends
  useEffect(() => {
    if (isStreamEnded) {
      closeConnection();
      seenIdsRef.current.clear();
      setMessages([]);
      setNewMessageCount(0);
      setActiveModBanner(null);
      setActiveSpamBanner(null);
      setPkState(null);
      onPkUpdateRef.current?.(null);
      setConnState('ended');
      setReasonCode('stream_ended');
      setStatusMessage('Canlı yayın sona erdi — sohbet akışı durduruldu.');
    }
  }, [isStreamEnded, closeConnection]);

  // Reset messages cleanly when switching live rooms & hydrate recent moderation/settings/send capabilities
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
    setSendError(null);
    setSendNotice(null);
    setDraftText('');
    onPkUpdateRef.current?.(null);
    reconnectAttemptsRef.current = 0;

    if (!handle) return;
    let active = true;

    void fetch(apiUrl(`/api/live/chat/status/${encodeURIComponent(handle)}`))
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          data: {
            chatSendSupported?: boolean;
            chatSendMode?: 'none' | 'unofficial_euler_session';
            chatSendReason?: string;
          } | null
        ) => {
          if (!active || !data) return;
          setChatSendSupported(Boolean(data.chatSendSupported));
          setChatSendMode(data.chatSendMode === 'unofficial_euler_session' ? 'unofficial_euler_session' : 'none');
          if (typeof data.chatSendReason === 'string' && data.chatSendReason.trim()) {
            setChatSendReason(data.chatSendReason.trim());
          }
        }
      )
      .catch(() => {
        // Keep conservative default (chatSendSupported = false)
      });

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
      .catch(() => {});

    void fetch(apiUrl(`/api/moderation/logs?handle=${encodeURIComponent(handle)}&limit=25`))
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { logs?: ModerationActionRecord[] } | null) => {
        if (!active || !data?.logs) return;
        const fresh: ModerationActionRecord[] = [];
        for (const entry of data.logs) {
          if (entry?.id && !modIdsRef.current.has(entry.id)) {
            modIdsRef.current.add(entry.id);
            fresh.push(entry);
          }
        }
        if (fresh.length > 0) {
          setModEvents((prev) =>
            [...prev, ...fresh]
              .sort((a, b) => Date.parse(b.detectedAt) - Date.parse(a.detectedAt))
              .slice(0, 40)
          );
        }
      })
      .catch(() => {});

    void fetch(apiUrl('/api/moderation/settings'), { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          data: {
            settings?: ModerationSettings;
            capabilities?: ModerationCapabilityStatus;
            adminAuth?: ModerationAdminAuthStatus;
          } | null
        ) => {
          if (!active || !data) return;
          if (data.settings) setModSettings(data.settings);
          if (data.capabilities) setModCapabilities(data.capabilities);
          if (data.adminAuth) setAdminAuth(data.adminAuth);
        }
      )
      .catch(() => {});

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

        if (data.state === 'ended') {
          seenIdsRef.current.clear();
          setMessages([]);
          setNewMessageCount(0);
          setActiveModBanner(null);
          setActiveSpamBanner(null);
          setPkState(null);
          onPkUpdateRef.current?.(null);
        }

        if (
          data.state === 'connected' ||
          data.state === 'unavailable' ||
          data.state === 'chat_disabled' ||
          data.state === 'ended'
        ) {
          reconnectAttemptsRef.current = 0;
        }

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
        if (spamBannerTimerRef.current) window.clearTimeout(spamBannerTimerRef.current);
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
        if (spamBannerTimerRef.current) window.clearTimeout(spamBannerTimerRef.current);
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

      if (reconnectAttemptsRef.current < MAX_RECONNECT_ATTEMPTS) {
        reconnectAttemptsRef.current += 1;
        setConnState('reconnecting');
        setStatusMessage(
          `Bağlantı yenileniyor (${reconnectAttemptsRef.current}/${MAX_RECONNECT_ATTEMPTS})…`
        );
        const delayMs = Math.min(15_000, 2000 * Math.pow(1.6, reconnectAttemptsRef.current - 1));
        reconnectTimerRef.current = window.setTimeout(() => {
          setConnectToken((t) => t + 1);
        }, delayMs);
      } else {
        setConnState('error');
        setReasonCode('network_error');
        setStatusMessage('Canlı sohbet bağlantısı kurulamadı.');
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
    if (isNearBottom) setNewMessageCount(0);
  };

  const handleClear = () => {
    setMessages([]);
    setNewMessageCount(0);
  };

  const handleManualReconnect = () => {
    reconnectAttemptsRef.current = 0;
    setConnectToken((t) => t + 1);
  };

  const buildAuthHeaders = useCallback((): Record<string, string> => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Requested-With': 'LODER',
    };
    const trimmed = adminToken.trim();
    if (trimmed) headers['X-Moderation-Admin-Token'] = trimmed;
    return headers;
  }, [adminToken]);

  const handleAdminLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = adminToken.trim();
    if (!trimmed) {
      setModFeedback({ type: 'error', text: 'Lütfen yönetici anahtarını girin.' });
      return;
    }
    setAdminAuthBusy(true);
    setModFeedback(null);
    try {
      const res = await fetch(apiUrl('/api/moderation/auth/login'), {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'LODER',
        },
        body: JSON.stringify({ token: trimmed }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        adminAuth?: ModerationAdminAuthStatus;
      };
      if (data.adminAuth) setAdminAuth(data.adminAuth);
      if (!res.ok || !data.ok) {
        setModFeedback({
          type: 'error',
          text: data.error || 'Yönetici anahtarı doğrulanamadı.',
        });
        return;
      }
      setAdminToken('');
      setShowTokenInput(false);
      setModFeedback({ type: 'ok', text: 'Yönetici oturumu güvenli olarak açıldı.' });
    } catch {
      setModFeedback({ type: 'error', text: 'Sunucuya bağlanılamadı.' });
    } finally {
      setAdminAuthBusy(false);
    }
  };

  const handleAdminLogout = async () => {
    setAdminAuthBusy(true);
    setModFeedback(null);
    try {
      const res = await fetch(apiUrl('/api/moderation/auth/logout'), {
        method: 'POST',
        credentials: 'include',
        headers: { 'X-Requested-With': 'LODER' },
      });
      const data = (await res.json().catch(() => ({}))) as {
        adminAuth?: ModerationAdminAuthStatus;
      };
      if (data.adminAuth) setAdminAuth(data.adminAuth);
      setAdminToken('');
      setModFeedback({ type: 'ok', text: 'Yönetici oturumu kapatıldı.' });
    } catch {
      setModFeedback({ type: 'error', text: 'Oturum kapatılırken bağlantı hatası oluştu.' });
    } finally {
      setAdminAuthBusy(false);
    }
  };

  const appModerators = useMemo(
    () => (modSettings?.appModerators ?? []).map(normalizeHandleKey).filter(Boolean),
    [modSettings?.appModerators]
  );

  const appModeratorSet = useMemo(() => new Set(appModerators), [appModerators]);

  // Distinct TikTok-reported moderators observed in live chat (read-only)
  const observedTikTokMods = useMemo(() => {
    const seen = new Map<string, string>();
    for (const m of messages) {
      if (m.isModerator && !m.isHost) {
        const key = normalizeHandleKey(m.uniqueId);
        if (key && !seen.has(key)) {
          seen.set(key, m.uniqueId);
        }
      }
    }
    return Array.from(seen.values());
  }, [messages]);

  const saveAppModerators = async (nextList: string[], successMessage: string) => {
    setModBusy(true);
    setModFeedback(null);
    try {
      const res = await fetch(apiUrl('/api/moderation/settings'), {
        method: 'PUT',
        credentials: 'include',
        headers: buildAuthHeaders(),
        body: JSON.stringify({ appModerators: nextList }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        settings?: ModerationSettings;
        adminAuth?: ModerationAdminAuthStatus;
        error?: string;
      };
      if (data.adminAuth) setAdminAuth(data.adminAuth);
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          setShowTokenInput(true);
        }
        setModFeedback({
          type: 'error',
          text: data.error || 'Yetki doğrulaması başarısız oldu.',
        });
        return;
      }
      if (data.settings) setModSettings(data.settings);
      setNewModHandle('');
      setModFeedback({ type: 'ok', text: successMessage });
    } catch {
      setModFeedback({ type: 'error', text: 'Sunucuya bağlanılamadı.' });
    } finally {
      setModBusy(false);
    }
  };

  const handleAddModerator = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = normalizeHandleKey(newModHandle);
    if (!clean) {
      setModFeedback({ type: 'error', text: 'Geçerli bir kullanıcı adı girin.' });
      return;
    }
    if (appModeratorSet.has(clean)) {
      setModFeedback({ type: 'error', text: `@${clean} zaten listede.` });
      return;
    }
    void saveAppModerators(
      [...appModerators, clean],
      `@${clean} uygulama içi moderatör olarak eklendi.`
    );
  };

  const handleRemoveModerator = (target: string) => {
    const clean = normalizeHandleKey(target);
    const next = appModerators.filter((u) => u !== clean);
    void saveAppModerators(next, `@${clean} uygulama içi moderatör listesinden kaldırıldı.`);
  };

  const handleCopyHandle = (raw: string) => {
    const text = `@${raw.replace(/^@+/, '')}`;
    void navigator.clipboard?.writeText(text).then(() => {
      setCopiedHandle(raw);
      window.setTimeout(() => setCopiedHandle((c) => (c === raw ? null : c)), 1800);
    });
  };

  // Refresh chat send capability whenever connection reaches 'connected'
  useEffect(() => {
    if (!handle || connState !== 'connected') return;
    let active = true;
    void fetch(apiUrl(`/api/live/chat/status/${encodeURIComponent(handle)}`))
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          data: {
            chatSendSupported?: boolean;
            chatSendMode?: 'none' | 'unofficial_euler_session';
            chatSendReason?: string;
          } | null
        ) => {
          if (!active || !data) return;
          setChatSendSupported(Boolean(data.chatSendSupported));
          setChatSendMode(
            data.chatSendMode === 'unofficial_euler_session' ? 'unofficial_euler_session' : 'none'
          );
          if (typeof data.chatSendReason === 'string' && data.chatSendReason.trim()) {
            setChatSendReason(data.chatSendReason.trim());
          }
        }
      )
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [handle, connState]);

  const handleSendMessage = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (sendingRef.current) return;
    setSendError(null);
    setSendNotice(null);

    if (!chatSendSupported) {
      setSendError(chatSendReason);
      return;
    }
    if (isStreamEnded) {
      setSendError('Yayın sona erdiği için mesaj gönderilemez.');
      return;
    }
    if (connState !== 'connected') {
      setSendError('Canlı sohbet bağlantısı aktif değil. Bağlantı kurulduktan sonra tekrar deneyin.');
      return;
    }

    const cleanText = draftText.trim();
    if (!cleanText) {
      setSendError('Mesaj metni boş olamaz.');
      return;
    }
    if (cleanText.length > MAX_SEND_LENGTH) {
      setSendError(`Mesaj en fazla ${MAX_SEND_LENGTH} karakter olabilir.`);
      return;
    }

    sendingRef.current = true;
    setSending(true);
    try {
      const res = await fetch(apiUrl(`/api/live/chat/${encodeURIComponent(handle)}/send`), {
        method: 'POST',
        credentials: 'include',
        headers: buildAuthHeaders(),
        body: JSON.stringify({ text: cleanText }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        supported?: boolean;
        error?: string;
        note?: string;
      };
      if (!res.ok) {
        if (data.supported === false) {
          setChatSendSupported(false);
          setChatSendMode('none');
          if (data.error) setChatSendReason(data.error);
        }
        if (res.status === 401) {
          setShowModeratorsSheet(true);
          setShowTokenInput(true);
        }
        setSendError(data.error || 'Mesaj gönderilemedi.');
        return;
      }
      // Never inject a fake local message; real message arrives via SSE WebcastEvent.CHAT
      setDraftText('');
      setSendNotice(data.note || 'Mesaj iletildi — sohbet akışından doğrulanıyor.');
      window.setTimeout(() => setSendNotice(null), 4000);
    } catch {
      setSendError('Bağlantı hatası — mesaj gönderilemedi.');
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const handleComposerKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void handleSendMessage();
    }
  };

  const modEnabled = modSettings?.enabled ?? true;
  const officialMuteSupported = Boolean(modCapabilities?.officialMuteSupported);
  const spamThreshold = modSettings?.spamThreshold ?? 3;
  const spamWindowSec = Math.round((modSettings?.spamWindowMs ?? 5000) / 1000);
  const spamMaxIntervening = modSettings?.spamMaxIntervening ?? 1;
  const isSpamSystemActive =
    modEnabled && (connState === 'connected' || Boolean(roomMeta?.connectorActive));
  const alertCount = modEvents.length > 0 ? modEvents.length : spamAlerts.length;

  const safeOfficialUrl = isSafeExternalUrl(roomMeta?.officialUrl || liveUrl)
    ? roomMeta?.officialUrl || liveUrl
    : `https://www.tiktok.com/@${encodeURIComponent(handle)}/live`;

  const statusMeta = (() => {
    switch (connState) {
      case 'connected':
        return { label: 'Canlı', className: 'text-emerald-400' };
      case 'connecting':
        return { label: 'Bağlanıyor', className: 'text-sky-300' };
      case 'reconnecting':
        return { label: 'Yeniden bağlanıyor', className: 'text-amber-300' };
      case 'ended':
        return reasonCode === 'waiting_for_live'
          ? { label: 'Yayın bekleniyor', className: 'text-amber-300' }
          : { label: 'Sona erdi', className: 'text-zinc-500' };
      case 'chat_disabled':
        return { label: 'Kapalı', className: 'text-amber-300' };
      case 'unavailable':
        return { label: 'API yok', className: 'text-zinc-400' };
      case 'error':
      default:
        return { label: 'Bağlantı yok', className: 'text-rose-400' };
    }
  })();

  return (
    <aside
      aria-label="Canlı yayın sohbeti"
      className="relative flex h-full w-full min-w-0 flex-col overflow-hidden bg-black border-t md:border-t-0 md:border-l border-white/[0.08]"
    >
      {/* Compact OLED Chat Header */}
      <div className="flex items-center justify-between gap-2 border-b border-white/[0.07] px-3.5 py-2.5 bg-black shrink-0">
        <div className="flex items-center gap-2 min-w-0 text-xs">
          <h3 className="font-display font-semibold text-white truncate">Sohbet</h3>
          <span className="text-zinc-600" aria-hidden="true">
            ·
          </span>
          <span className={`font-medium whitespace-nowrap ${statusMeta.className}`}>
            {statusMeta.label}
          </span>
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={() => {
              setShowModeratorsSheet((v) => !v);
              setShowSpamLog(false);
            }}
            aria-label="Moderatör yetkilerini yönet"
            title="Moderatörler ve yetki durumu"
            className={`inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium transition-colors ${
              showModeratorsSheet
                ? 'bg-amber-500/20 text-amber-200'
                : 'text-zinc-300 hover:bg-white/[0.08] hover:text-white'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            <span className="font-mono-tabular">{appModerators.length}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setShowSpamLog((v) => !v);
              setShowModeratorsSheet(false);
            }}
            title={`AI Moderatör: ${isSpamSystemActive ? 'Aktif' : 'Pasif'}`}
            aria-label="Moderasyon kayıtlarını göster"
            className={`inline-flex h-8 items-center gap-1 rounded-full px-2 text-[11px] font-mono-tabular font-medium transition-colors ${
              alertCount > 0
                ? 'bg-rose-500/20 text-rose-300 hover:bg-rose-500/30'
                : showSpamLog
                ? 'bg-white/[0.12] text-white'
                : 'text-zinc-400 hover:bg-white/[0.08] hover:text-white'
            }`}
          >
            <ShieldAlert className="h-3.5 w-3.5" />
            <span>{alertCount}</span>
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
            className={`flex h-8 w-8 items-center justify-center rounded-full transition-colors ${
              autoScroll
                ? 'bg-white/[0.1] text-sky-300'
                : 'text-zinc-500 hover:bg-white/[0.08] hover:text-white'
            }`}
          >
            <ArrowDown className="h-3.5 w-3.5" />
          </button>

          {messages.length > 0 && (
            <button
              type="button"
              onClick={handleClear}
              title="Ekranı temizle"
              aria-label="Sohbet ekranını temizle"
              className="hidden sm:flex h-8 w-8 items-center justify-center rounded-full text-zinc-500 hover:bg-white/[0.08] hover:text-zinc-200 transition-colors"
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
            className="flex h-8 w-8 items-center justify-center rounded-full text-zinc-400 hover:bg-white/[0.08] hover:text-white disabled:opacity-35 transition-colors"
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
            className="hidden md:flex h-8 w-8 items-center justify-center rounded-full text-zinc-400 hover:bg-white/[0.08] hover:text-white transition-colors"
          >
            {isExpanded ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>

          <button
            type="button"
            onClick={onHideChat}
            title="Sohbeti gizle"
            aria-label="Sohbeti gizle"
            className="hidden md:flex h-8 w-8 items-center justify-center rounded-full text-zinc-400 hover:bg-white/[0.08] hover:text-white transition-colors"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Active PK score bar inside chat rail on compact layouts */}
      {pkState && (
        <div className="border-b border-white/[0.07] bg-[#08080C] px-3 py-2 shrink-0 md:hidden">
          <LivePkScoreBar pk={pkState} compact />
        </div>
      )}

      {/* App-level Moderator Management Drawer (explicitly separated from official TikTok permissions) */}
      {showModeratorsSheet && (
        <div className="border-b border-white/[0.09] bg-[#09090D] px-3.5 py-3 max-h-[55%] overflow-y-auto shrink-0 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="font-display text-xs font-semibold text-white">Moderatör Yetkileri</h4>
            <button
              type="button"
              onClick={() => setShowModeratorsSheet(false)}
              aria-label="Moderatör panelini kapat"
              className="flex h-7 w-7 items-center justify-center rounded-full text-zinc-400 hover:bg-white/[0.08] hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Honest permission separation */}
          <div className="rounded-xl border border-white/[0.08] bg-black/70 p-2.5 space-y-1.5 text-[11px]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-zinc-400">TikTok Resmî Moderatör / Susturma</span>
              <span className="font-semibold text-amber-300 shrink-0">
                {officialMuteSupported ? 'Yetkili' : 'Yetki Yok'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-zinc-400">LODER Uygulama İçi Moderatörlük</span>
              <span className="font-semibold text-emerald-300 shrink-0">Aktif (Rozet & Liste)</span>
            </div>
            {!officialMuteSupported && (
              <p className="text-[10px] text-zinc-500 leading-relaxed pt-0.5">
                TikTok Login Kit API gerçek susturma veya TikTok moderatör atama yetkisi vermez. Aşağıdaki liste yalnızca LODER içinde görünür.
              </p>
            )}
          </div>

          {/* Add App Moderator form */}
          <form onSubmit={handleAddModerator} className="flex items-center gap-2">
            <input
              type="text"
              value={newModHandle}
              onChange={(e) => setNewModHandle(e.target.value)}
              placeholder="@kullanici_adi"
              disabled={modBusy}
              className="flex-1 min-w-0 rounded-full border border-white/[0.12] bg-black px-3.5 py-2 text-xs text-white placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none"
            />
            <button
              type="submit"
              disabled={modBusy || !newModHandle.trim()}
              className="inline-flex h-9 shrink-0 items-center gap-1 rounded-full bg-white text-black px-3.5 text-xs font-semibold hover:bg-zinc-200 disabled:opacity-40 transition-colors"
            >
              <UserPlus className="h-3.5 w-3.5" />
              Ekle
            </button>
          </form>

          {/* Admin auth verification / active session panel */}
          {adminAuth && adminAuth.authorized && adminAuth.method === 'admin_token' && adminAuth.cookieSession ? (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/[0.06] px-2.5 py-2">
              <div className="flex items-center gap-1.5 text-[10px] font-medium text-emerald-200 min-w-0">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                <span className="truncate">Yönetici oturumu aktif (kalıcı)</span>
              </div>
              <button
                type="button"
                onClick={() => void handleAdminLogout()}
                disabled={adminAuthBusy}
                className="shrink-0 rounded-full border border-white/15 bg-white/[0.06] px-2.5 py-0.5 text-[10px] font-semibold text-zinc-200 hover:bg-white/[0.12] disabled:opacity-50"
              >
                Çıkış
              </button>
            </div>
          ) : (
            (showTokenInput || (adminAuth && !adminAuth.authorized && adminAuth.tokenConfigured)) && (
              <form
                onSubmit={handleAdminLogin}
                className="rounded-xl border border-amber-500/30 bg-amber-500/[0.06] p-2.5 space-y-1.5"
              >
                <div className="flex items-center gap-1.5 text-[10px] font-medium text-amber-200">
                  <KeyRound className="h-3 w-3 shrink-0" />
                  <span>Değişiklik için TikTok girişi veya yönetici anahtarı gerekli</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    type="password"
                    value={adminToken}
                    onChange={(e) => setAdminToken(e.target.value)}
                    placeholder="Yönetici anahtarı"
                    autoComplete="off"
                    disabled={adminAuthBusy}
                    className="flex-1 min-w-0 rounded-lg border border-white/[0.12] bg-black px-2.5 py-1.5 text-[11px] text-white placeholder:text-zinc-600 focus:border-amber-400/60 focus:outline-none disabled:opacity-50"
                  />
                  <button
                    type="submit"
                    disabled={adminAuthBusy || !adminToken.trim()}
                    className="shrink-0 rounded-lg bg-amber-400/20 border border-amber-400/45 px-2.5 py-1.5 text-[10px] font-semibold text-amber-200 hover:bg-amber-400/30 disabled:opacity-40"
                  >
                    {adminAuthBusy ? 'Kontrol…' : 'Doğrula'}
                  </button>
                </div>
              </form>
            )
          )}

          {modFeedback && (
            <p
              className={`text-[11px] ${
                modFeedback.type === 'ok' ? 'text-emerald-300' : 'text-rose-300'
              }`}
            >
              {modFeedback.text}
            </p>
          )}

          {/* App moderators list */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[10px] text-zinc-400">
              <span className="font-semibold text-amber-200">
                Uygulama İçi Moderatörler ({appModerators.length})
              </span>
              <span className="text-zinc-500">Yalnızca LODER</span>
            </div>
            {appModerators.length === 0 ? (
              <p className="text-[11px] text-zinc-500 py-1">Henüz uygulama içi moderatör eklenmedi.</p>
            ) : (
              <div className="space-y-1">
                {appModerators.map((modHandle) => (
                  <div
                    key={modHandle}
                    className="flex items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-black/60 px-2.5 py-1.5"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/20 px-1.5 py-0.5 text-[9px] font-semibold text-amber-200 shrink-0">
                        <UserCheck className="h-2.5 w-2.5" />
                        Uyg. Mod
                      </span>
                      <span className="text-xs font-medium text-white truncate">@{modHandle}</span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleCopyHandle(modHandle)}
                        aria-label={`@${modHandle} kopyala`}
                        className="flex h-7 w-7 items-center justify-center rounded-full text-zinc-400 hover:bg-white/[0.08] hover:text-white"
                      >
                        {copiedHandle === modHandle ? (
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={modBusy}
                        onClick={() => handleRemoveModerator(modHandle)}
                        aria-label={`@${modHandle} kaldır`}
                        className="inline-flex h-7 items-center gap-1 rounded-full px-2 text-[10px] font-medium text-rose-300 hover:bg-rose-500/15 disabled:opacity-40"
                      >
                        <UserMinus className="h-3 w-3" />
                        Kaldır
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Read-only TikTok moderators detected live */}
          {observedTikTokMods.length > 0 && (
            <div className="space-y-1.5 pt-1 border-t border-white/[0.07]">
              <div className="flex items-center justify-between text-[10px] text-zinc-400">
                <span className="font-semibold text-sky-300">
                  TikTok’tan Algılanan Moderatörler ({observedTikTokMods.length})
                </span>
                <span className="text-zinc-500">Salt okunur</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {observedTikTokMods.map((tm) => (
                  <span
                    key={tm}
                    className="inline-flex items-center gap-1 rounded-lg bg-sky-500/15 px-2 py-1 text-[10px] font-medium text-sky-200"
                  >
                    <ShieldCheck className="h-2.5 w-2.5" />@{tm}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Instant AI moderation / spam alert banner */}
      {(activeModBanner || activeSpamBanner) && (
        <div
          role="alert"
          className="flex items-start justify-between gap-2 border-b border-rose-500/35 bg-rose-500/15 px-3.5 py-2 text-[11px] text-rose-100 shrink-0 animate-fade-up"
        >
          <div className="flex items-start gap-2 min-w-0">
            <ShieldAlert className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
            <div className="min-w-0">
              {activeModBanner ? (
                <>
                  <p className="font-semibold text-rose-100 truncate">
                    {formatModCategoryLabel(activeModBanner.category)}: @{activeModBanner.uniqueId}
                    {activeModBanner.aiUsed ? ' · AI' : ''}
                  </p>
                  <p className="text-[10px] text-rose-100/80 truncate">
                    “{activeModBanner.messageText}” ·{' '}
                    {activeModBanner.actionStatus === 'unsupported_no_api_permission'
                      ? 'Öneri (API susturma yetkisi yok)'
                      : activeModBanner.targetAction === 'warn'
                      ? 'Uyarı'
                      : 'Kayıt oluşturuldu'}
                  </p>
                </>
              ) : activeSpamBanner ? (
                <>
                  <p className="font-semibold text-rose-100 truncate">
                    Spam: @{activeSpamBanner.uniqueId} ({activeSpamBanner.repeatCount}×)
                  </p>
                  <p className="text-[10px] text-rose-100/80 truncate">
                    “{activeSpamBanner.sampleText}”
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
            aria-label="Uyarıyı kapat"
            className="text-rose-200 hover:text-white shrink-0"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Collapsible recent moderation log */}
      {showSpamLog && (
        <div className="border-b border-white/[0.08] bg-[#09090D] px-3.5 py-2.5 max-h-48 overflow-y-auto shrink-0 space-y-2">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="font-semibold text-white">Moderasyon Kayıtları ({alertCount})</span>
            <span className={isSpamSystemActive ? 'text-emerald-400' : 'text-zinc-500'}>
              {isSpamSystemActive ? 'AI Aktif' : 'Pasif'}
            </span>
          </div>
          <p className="text-[10px] text-zinc-500">
            {spamWindowSec} sn / {spamThreshold} tekrar (maks. {spamMaxIntervening} ara mesaj) ·{' '}
            {officialMuteSupported ? 'Resmî API aktif' : 'API susturma yetkisi yok (öneri modu)'}
          </p>
          {modEvents.length === 0 && spamAlerts.length === 0 ? (
            <p className="text-[11px] text-zinc-500 py-1.5">Henüz ihlal tespit edilmedi.</p>
          ) : modEvents.length > 0 ? (
            modEvents.map((ev) => (
              <div
                key={ev.id}
                className="rounded-xl border border-rose-500/25 bg-rose-500/[0.08] px-3 py-2 text-[11px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-rose-200 truncate">
                    @{ev.uniqueId} · {formatModCategoryLabel(ev.category)}
                  </span>
                  <span className="font-mono-tabular text-[10px] text-zinc-400 shrink-0">
                    {new Date(ev.detectedAt).toLocaleTimeString('tr-TR')}
                  </span>
                </div>
                <p className="text-zinc-100 break-words mt-0.5">{ev.messageText}</p>
                <p className="text-[10px] text-zinc-400 mt-0.5">{ev.actionDetail}</p>
              </div>
            ))
          ) : (
            spamAlerts.map((v) => (
              <div
                key={v.id}
                className="rounded-xl border border-rose-500/25 bg-rose-500/[0.08] px-3 py-2 text-[11px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-rose-200 truncate">@{v.uniqueId}</span>
                  <span className="font-mono-tabular text-[10px] text-zinc-400 shrink-0">
                    {v.repeatCount}× · {new Date(v.detectedAt).toLocaleTimeString('tr-TR')}
                  </span>
                </div>
                <p className="text-zinc-100 break-words mt-0.5">{v.sampleText}</p>
              </div>
            ))
          )}
        </div>
      )}

      {/* Scrollable Real Messages Area */}
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className="relative flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-3 py-3 space-y-2"
        style={{ scrollbarWidth: 'thin' }}
      >
        {(connState === 'connecting' || connState === 'reconnecting') && messages.length === 0 && (
          <div className="flex h-full min-h-[140px] flex-col items-center justify-center text-center px-4">
            <div className="h-7 w-7 rounded-full border-2 border-white/15 border-t-white animate-spin-smooth" />
            <p className="mt-3 text-xs text-zinc-400">{statusMessage}</p>
          </div>
        )}

        {(connState === 'unavailable' ||
          connState === 'chat_disabled' ||
          connState === 'ended' ||
          connState === 'error') &&
          messages.length === 0 && (
            <div className="flex h-full min-h-[160px] flex-col items-center justify-center text-center px-4">
              <div className="flex h-10 w-10 items-center justify-center rounded-full bg-white/[0.07] text-zinc-300">
                {connState === 'error' ? (
                  <WifiOff className="h-5 w-5 text-rose-400" />
                ) : (
                  <MessageSquare className="h-5 w-5" />
                )}
              </div>

              <h4 className="mt-3 font-display text-sm font-semibold text-white">
                {connState === 'chat_disabled'
                  ? 'Sohbet Kapalı'
                  : reasonCode === 'waiting_for_live'
                  ? 'Yayın Bekleniyor'
                  : connState === 'ended'
                  ? 'Sohbet Durduruldu'
                  : reasonCode === 'rate_limited'
                  ? 'Bağlantı Limiti Doldu'
                  : connState === 'error'
                  ? 'Bağlantı Başarısız'
                  : 'Sohbet API Erişimi Yok'}
              </h4>

              <p className="mt-1 text-xs text-zinc-400 leading-relaxed max-w-[260px]">
                {statusMessage}
              </p>

              {roomMeta?.viewerCount !== null && roomMeta?.viewerCount !== undefined && (
                <p className="mt-2 text-[11px] font-mono-tabular text-zinc-500">
                  {formatCompactNumber(roomMeta.viewerCount)} izleyici
                </p>
              )}

              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <a
                  href={safeOfficialUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-full bg-white px-4 py-2 text-xs font-semibold text-black hover:bg-zinc-200 transition-colors"
                >
                  TikTok’ta Aç
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
                {connState === 'error' && !isStreamEnded && (
                  <button
                    type="button"
                    onClick={handleManualReconnect}
                    className="rounded-full border border-white/[0.14] bg-white/[0.06] px-4 py-2 text-xs font-semibold text-white hover:bg-white/[0.1]"
                  >
                    Tekrar Dene
                  </button>
                )}
              </div>
            </div>
          )}

        {messages.map((msg) => {
          if (msg.type === 'gift') {
            return (
              <div
                key={msg.id}
                className="flex items-center gap-2 rounded-2xl bg-pink-500/12 border border-pink-500/25 px-3 py-2 text-xs animate-fade-up"
              >
                <Gift className="h-4 w-4 text-pink-400 shrink-0" />
                <div className="min-w-0 truncate">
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
                className="rounded-xl bg-white/[0.04] px-3 py-1.5 text-[11px] text-zinc-400 animate-fade-up"
              >
                {msg.text}
              </div>
            );
          }

          const isAppMod = !msg.isHost && appModeratorSet.has(normalizeHandleKey(msg.uniqueId));
          const hasViolation = Boolean(msg.spamFlag || msg.moderationFlag);

          return (
            <div
              key={msg.id}
              className={`flex items-start gap-2.5 rounded-2xl px-2.5 py-2 text-[13px] leading-snug animate-fade-up ${
                hasViolation
                  ? 'bg-rose-500/14 border border-rose-500/40'
                  : 'bg-white/[0.05] hover:bg-white/[0.07] transition-colors'
              }`}
            >
              {msg.avatarProxyUrl ? (
                <img
                  src={apiUrl(msg.avatarProxyUrl)}
                  alt={msg.uniqueId}
                  referrerPolicy="no-referrer"
                  className="h-7 w-7 rounded-full object-cover border border-white/10 shrink-0 mt-0.5"
                />
              ) : (
                <span className="flex h-7 w-7 items-center justify-center rounded-full bg-zinc-800 text-[11px] font-semibold text-zinc-200 uppercase shrink-0 mt-0.5">
                  {msg.uniqueId.slice(0, 1)}
                </span>
              )}

              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={`text-xs font-semibold truncate max-w-[160px] ${
                      msg.isHost
                        ? 'text-rose-300'
                        : msg.isModerator
                        ? 'text-sky-300'
                        : isAppMod
                        ? 'text-amber-300'
                        : 'text-zinc-300'
                    }`}
                  >
                    {msg.nickname || msg.uniqueId}
                  </span>

                  {msg.isHost && (
                    <span className="rounded-md bg-rose-500/25 border border-rose-500/45 px-1.5 py-[1px] text-[9px] font-bold text-rose-200">
                      Yayıncı
                    </span>
                  )}

                  {!msg.isHost && msg.isModerator && (
                    <span
                      title="TikTok tarafından atanmış moderatör"
                      className="inline-flex items-center gap-0.5 rounded-md bg-sky-500/20 border border-sky-500/40 px-1.5 py-[1px] text-[9px] font-bold text-sky-200"
                    >
                      <ShieldCheck className="h-2.5 w-2.5" />
                      TikTok Mod
                    </span>
                  )}

                  {isAppMod && (
                    <span
                      title="Yalnızca LODER uygulama içi moderatör rozeti (TikTok yetkisi değildir)"
                      className="inline-flex items-center gap-0.5 rounded-md bg-amber-500/20 border border-amber-500/40 px-1.5 py-[1px] text-[9px] font-bold text-amber-200"
                    >
                      <UserCheck className="h-2.5 w-2.5" />
                      Uyg. Mod
                    </span>
                  )}

                  {hasViolation && (
                    <span
                      title={msg.moderationReason || msg.spamReason || 'Moderasyon ihlali'}
                      className="inline-flex items-center gap-0.5 rounded-md bg-rose-500/85 px-1.5 py-[1px] text-[9px] font-bold text-white"
                    >
                      <ShieldAlert className="h-2.5 w-2.5" />
                      {formatModCategoryLabel(msg.moderationCategory)}
                    </span>
                  )}
                </div>
                <p className="text-[13px] text-zinc-100 break-words mt-0.5">{msg.text}</p>
              </div>
            </div>
          );
        })}
      </div>

      {/* Floating New Messages Button */}
      {newMessageCount > 0 && (
        <button
          type="button"
          onClick={() => scrollToBottom(true)}
          className="absolute bottom-[88px] left-1/2 -translate-x-1/2 z-20 inline-flex items-center gap-1 rounded-full bg-white text-black px-3.5 py-1.5 text-[11px] font-bold shadow-2xl"
        >
          <ChevronDown className="h-3.5 w-3.5" />
          {newMessageCount} yeni mesaj
        </button>
      )}

      {/* Pinned Bottom Rounded Message Composer (keyboard & safe-area aware, honest capability state) */}
      <div className="shrink-0 border-t border-white/[0.07] bg-black px-3 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))]">
        <form onSubmit={handleSendMessage} className="flex items-center gap-2">
          <div className="relative flex-1 min-w-0">
            <input
              type="text"
              value={draftText}
              onChange={(e) => {
                setDraftText(e.target.value);
                if (sendError) setSendError(null);
              }}
              onKeyDown={handleComposerKeyDown}
              onFocus={(e) => {
                window.setTimeout(() => e.target.scrollIntoView({ block: 'nearest' }), 180);
              }}
              maxLength={MAX_SEND_LENGTH}
              readOnly={!chatSendSupported}
              aria-disabled={!chatSendSupported || sending || isStreamEnded}
              disabled={sending || isStreamEnded}
              placeholder={
                !chatSendSupported
                  ? 'Mesaj gönderimi desteklenmiyor (salt okunur)'
                  : connState !== 'connected'
                  ? 'Sohbet bağlantısı bekleniyor…'
                  : 'Mesaj yaz…'
              }
              aria-label="Canlı sohbete mesaj yaz"
              className={`w-full rounded-full border pl-4 pr-10 py-2.5 text-base sm:text-[13px] transition-colors focus:outline-none ${
                chatSendSupported && !isStreamEnded && connState === 'connected'
                  ? 'border-white/[0.14] bg-white/[0.08] text-white placeholder:text-zinc-500 focus:border-white/40'
                  : 'border-white/[0.08] bg-white/[0.04] text-zinc-400 placeholder:text-zinc-500 cursor-not-allowed'
              }`}
            />
            {!chatSendSupported && (
              <Lock
                aria-hidden="true"
                className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-zinc-500"
              />
            )}
          </div>

          <button
            type="submit"
            disabled={sending || isStreamEnded}
            aria-disabled={!chatSendSupported || connState !== 'connected' || !draftText.trim()}
            aria-label={chatSendSupported ? 'Mesaj gönder' : 'Mesaj gönderme devre dışı'}
            title={chatSendSupported ? 'Gönder' : chatSendReason}
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition-colors ${
              chatSendSupported && !isStreamEnded && connState === 'connected' && draftText.trim()
                ? 'bg-white text-black hover:bg-zinc-200'
                : 'bg-white/[0.08] text-zinc-500 hover:bg-white/[0.12]'
            }`}
          >
            {sending ? (
              <RefreshCw className="h-4 w-4 animate-spin" />
            ) : (
              <SendHorizontal className="h-4 w-4" />
            )}
          </button>
        </form>

        <div className="mt-1.5 flex items-start justify-between gap-2 px-1 text-[10px] leading-snug">
          <span
            role={sendError ? 'alert' : undefined}
            className={`min-w-0 break-words ${
              sendError ? 'text-rose-400' : sendNotice ? 'text-emerald-400' : 'text-zinc-500'
            }`}
          >
            {sendError
              ? sendError
              : sendNotice
              ? sendNotice
              : chatSendSupported
              ? chatSendMode === 'unofficial_euler_session'
                ? `Euler oturum gönderimi aktif (resmî değil) · ${draftText.length}/${MAX_SEND_LENGTH}`
                : `Gönderim aktif · ${draftText.length}/${MAX_SEND_LENGTH}`
              : 'Resmî TikTok sohbet gönderim yetkisi yok · salt okunur'}
          </span>
          <a
            href={safeOfficialUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-0.5 font-medium text-sky-400 hover:text-sky-300 whitespace-nowrap shrink-0"
          >
            TikTok’ta Yaz
            <ExternalLink className="h-2.5 w-2.5" />
          </a>
        </div>
      </div>
    </aside>
  );
}
