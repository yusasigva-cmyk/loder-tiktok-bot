import type { Request, Response } from 'express';
import {
  ControlEvent,
  TikTokLiveConnection,
  WebcastEvent,
} from 'tiktok-live-connector';
import type {
  LiveChatConnectionState,
  LiveChatMessage,
  LiveChatReasonCode,
  LiveChatRoomMeta,
  LivePkState,
  ModerationActionRecord,
  SpamViolationRecord,
} from '../src/types.ts';
import {
  applyLinkMicArmies,
  applyLinkMicBattle,
  applyLinkMicBattlePunishFinish,
} from './livePk.ts';
import { sharedModerationEngine } from './moderationEngine.ts';
import { getModerationAdminAuthStatus, hasValidCsrfGuard } from './moderationAuth.ts';
import { buildThumbnailProxyUrl, isAllowedThumbnailUrl } from './tiktok.ts';
import {
  clearCachedRoomId,
  fetchAuthoritativeTikTokRoom,
  isValidRoomId,
  syncEulerRouteConfig,
} from './tiktokLiveResolver.ts';
import { sanitizeHandle } from './users.ts';

syncEulerRouteConfig();

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const LIVE_POLL_INTERVAL_MS = 5000;
const IDLE_GRACE_MS = 15_000;
const HEARTBEAT_INTERVAL_MS = 20_000;
const MAX_RECENT_MESSAGES = 50;
const MAX_RECENT_SPAM_ALERTS = 20;
const RETRY_DELAYS_MS = [5000, 10_000, 20_000, 30_000, 60_000];
const RATE_LIMIT_BACKOFF_MS = 60_000;
const SEND_DUPLICATE_WINDOW_MS = 3000;

export interface LiveChatSendCapability {
  officialChatSendSupported: false;
  chatSendSupported: boolean;
  chatSendMode: 'none' | 'unofficial_euler_session';
  chatSendReason: string;
}

export function getLiveChatSendCapability(): LiveChatSendCapability {
  const apiKey = process.env.EULERSTREAM_API_KEY?.trim() || '';
  const sessionId = process.env.TIKTOK_SESSION_ID?.trim() || '';
  const ttTargetIdc = process.env.TIKTOK_TT_TARGET_IDC?.trim() || '';

  if (apiKey && sessionId && ttTargetIdc) {
    return {
      officialChatSendSupported: false,
      chatSendSupported: true,
      chatSendMode: 'unofficial_euler_session',
      chatSendReason:
        'Resmî TikTok Login Kit API sohbet gönderimini desteklemez; sunucudaki EulerStream + oturum paketi ile yönetici yetkili gönderim aktiftir.',
    };
  }

  return {
    officialChatSendSupported: false,
    chatSendSupported: false,
    chatSendMode: 'none',
    chatSendReason:
      'TikTok resmî Login Kit API’si canlı sohbete mesaj gönderme yetkisi vermez. Gerçek gönderim için sunucuda EULERSTREAM_API_KEY, TIKTOK_SESSION_ID ve TIKTOK_TT_TARGET_IDC tanımlı değildir.',
  };
}

export function getTargetLiveChatHandle(): string {
  const raw = (process.env.LIVE_CHAT_TARGET_HANDLE || 'real.blex').trim();
  return sanitizeHandle(raw).toLowerCase() || 'real.blex';
}

interface RawRoomChatState {
  meta: LiveChatRoomMeta;
  found: boolean;
  error?: boolean;
}

function toSafeNum(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val) && val >= 0) return Math.round(val);
  if (typeof val === 'string' && /^\d+$/.test(val.trim())) return Number(val.trim());
  return null;
}

/**
 * Reads authoritative public room & chat-enabled metadata via the shared
 * AppLinks/profile roomId resolver + Webcast `fetchRoomInfo(roomId)`.
 * Never masks network/403 verification errors as offline, and never fabricates messages.
 */
export async function fetchLiveRoomChatMeta(rawHandle: string): Promise<RawRoomChatState> {
  const handle = sanitizeHandle(rawHandle);
  const officialUrl = `https://www.tiktok.com/@${handle}/live`;

  const fallbackMeta: LiveChatRoomMeta = {
    handle,
    roomId: null,
    isLive: false,
    enableChat: null,
    showLiveChat: null,
    viewerCount: null,
    officialUrl,
    source: 'tiktok_live_connector',
  };

  if (!handle) return { meta: fallbackMeta, found: false };

  const res = await fetchAuthoritativeTikTokRoom(handle);

  if (res.kind === 'error') {
    return {
      meta: fallbackMeta,
      found: false,
      error: true,
    };
  }

  const d = res.data;
  const cleanHandle = (d?.owner?.display_id || handle).replace(/^@/, '');
  const roomId = isValidRoomId(res.roomId) ? res.roomId : null;
  const chatEnabled =
    typeof d?.room_auth?.Chat === 'boolean' ? d.room_auth.Chat : null;

  if (res.kind === 'live') {
    return {
      found: true,
      meta: {
        handle: cleanHandle,
        roomId,
        isLive: true,
        enableChat: chatEnabled,
        showLiveChat: chatEnabled,
        viewerCount: toSafeNum(res.data.user_count),
        officialUrl: `https://www.tiktok.com/@${cleanHandle}/live`,
        source: 'tiktok_live_connector',
      },
    };
  }

  return {
    found: true,
    meta: {
      handle: cleanHandle,
      roomId,
      isLive: false,
      enableChat: chatEnabled,
      showLiveChat: chatEnabled,
      viewerCount: null,
      officialUrl: `https://www.tiktok.com/@${cleanHandle}/live`,
      source: 'tiktok_live_connector',
    },
  };
}

/**
 * Checks whether an optional authorized external HTTPS SSE chat relay URL is configured.
 * Validates HTTPS and blocks localhost/private IP literals.
 */
function getAuthorizedProviderUrl(handle: string, roomId: string | null): string | null {
  const base = process.env.TIKTOK_LIVE_CHAT_PROVIDER_URL?.trim();
  if (!base) return null;
  try {
    const u = new URL(base);
    if (u.protocol !== 'https:') return null;
    const host = u.hostname.toLowerCase();
    if (
      !host ||
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ||
      host.includes(':')
    ) {
      return null;
    }
    u.searchParams.set('uniqueId', handle);
    if (roomId) u.searchParams.set('roomId', roomId);
    return u.toString();
  } catch {
    return null;
  }
}

function sendSseEvent(res: Response, event: string, data: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch {
    // ignore broken pipe writes
  }
}

function extractAvatarUrl(rawUser: Record<string, unknown> | undefined): string | null {
  if (!rawUser) return null;
  const thumb = rawUser.avatarThumb as { urlList?: unknown[]; url?: unknown[] } | undefined;
  const med = rawUser.avatarMedium as { urlList?: unknown[]; url?: unknown[] } | undefined;
  const candidate =
    thumb?.urlList?.[0] ??
    thumb?.url?.[0] ??
    med?.urlList?.[0] ??
    med?.url?.[0] ??
    (typeof rawUser.profilePictureUrl === 'string' ? rawUser.profilePictureUrl : null);

  return typeof candidate === 'string' && isAllowedThumbnailUrl(candidate) ? candidate : null;
}

function mapConnectorChatPayload(
  raw: unknown,
  hostHandle: string
): { msg: LiveChatMessage; userId: string | null; timestampMs: number } | null {
  if (!raw || typeof raw !== 'object') return null;
  const d = raw as Record<string, unknown>;
  const common = (d.common && typeof d.common === 'object' ? d.common : {}) as Record<string, unknown>;
  const user = (d.user && typeof d.user === 'object' ? d.user : {}) as Record<string, unknown>;
  const userAttr = (user.userAttr && typeof user.userAttr === 'object'
    ? user.userAttr
    : {}) as Record<string, unknown>;
  const userIdentity = (d.userIdentity && typeof d.userIdentity === 'object'
    ? d.userIdentity
    : {}) as Record<string, unknown>;

  const textRaw =
    typeof d.content === 'string'
      ? d.content
      : typeof d.comment === 'string'
      ? d.comment
      : '';
  const text = textRaw.trim().slice(0, 500);
  if (!text) return null;

  const uniqueIdRaw =
    (typeof user.displayId === 'string' && user.displayId.trim()) ||
    (typeof user.uniqueId === 'string' && user.uniqueId.trim()) ||
    (typeof d.uniqueId === 'string' && d.uniqueId.trim()) ||
    (typeof user.nickname === 'string' && user.nickname.trim()) ||
    '';
  const uniqueId = uniqueIdRaw.replace(/^@/, '').slice(0, 60);
  if (!uniqueId) return null;

  const nickname = (
    (typeof user.nickname === 'string' && user.nickname.trim()) ||
    uniqueId
  ).slice(0, 80);

  const userId =
    (typeof user.idStr === 'string' && user.idStr.trim()) ||
    (typeof user.id === 'string' || typeof user.id === 'number' ? String(user.id) : null) ||
    null;

  const avatarUrl = extractAvatarUrl(user);

  const isHost = Boolean(
    userIdentity.isAnchor || uniqueId.toLowerCase() === hostHandle.toLowerCase()
  );
  const isModerator = Boolean(
    userIdentity.isModeratorOfAnchor ||
      userAttr.isAdmin ||
      userAttr.isSuperAdmin ||
      userAttr.isChannelAdmin ||
      user.isModerator
  );

  const createTimeNum = toSafeNum(common.createTime);
  const timestampMs =
    createTimeNum && createTimeNum > 1_600_000_000_000
      ? createTimeNum
      : Date.now();

  const rawMsgId =
    (typeof common.msgId === 'string' && common.msgId.trim()) ||
    (typeof common.msgId === 'number' ? String(common.msgId) : '') ||
    (typeof d.msgId === 'string' && d.msgId.trim()) ||
    `${timestampMs}-${uniqueId}-${text.slice(0, 12)}`;

  return {
    userId,
    timestampMs,
    msg: {
      id: rawMsgId.slice(0, 120),
      type: 'chat',
      uniqueId,
      nickname,
      avatarProxyUrl: buildThumbnailProxyUrl(avatarUrl),
      text,
      isModerator,
      isHost,
      timestamp: new Date(timestampMs).toISOString(),
    },
  };
}

function mapConnectorGiftPayload(raw: unknown, hostHandle: string): LiveChatMessage | null {
  if (!raw || typeof raw !== 'object') return null;
  const d = raw as Record<string, unknown>;
  // Skip intermediate combo ticks to avoid flooding chat
  const repeatEnd = d.repeatEnd;
  const giftType = toSafeNum((d.gift as Record<string, unknown> | undefined)?.type ?? d.giftType);
  if (giftType === 1 && repeatEnd === false) return null;

  const common = (d.common && typeof d.common === 'object' ? d.common : {}) as Record<string, unknown>;
  const user = (d.user && typeof d.user === 'object' ? d.user : {}) as Record<string, unknown>;
  const gift = (d.gift && typeof d.gift === 'object' ? d.gift : {}) as Record<string, unknown>;

  const uniqueId = String(user.displayId || user.uniqueId || user.nickname || hostHandle)
    .replace(/^@/, '')
    .slice(0, 60);
  const nickname = String(user.nickname || uniqueId).slice(0, 80);
  const giftName = String(gift.name || d.giftName || 'Hediye').slice(0, 80);
  const giftCount = toSafeNum(d.repeatCount ?? d.comboCount) ?? 1;
  const avatarUrl = extractAvatarUrl(user);
  const createTimeNum = toSafeNum(common.createTime);
  const timestampMs =
    createTimeNum && createTimeNum > 1_600_000_000_000 ? createTimeNum : Date.now();
  const id = String(common.msgId || `gift_${timestampMs}_${uniqueId}_${giftName}`).slice(0, 120);

  return {
    id,
    type: 'gift',
    uniqueId,
    nickname,
    avatarProxyUrl: buildThumbnailProxyUrl(avatarUrl),
    text: `${giftName}${giftCount > 1 ? ` ×${giftCount}` : ''}`,
    isModerator: false,
    isHost: uniqueId.toLowerCase() === hostHandle.toLowerCase(),
    giftName,
    giftCount,
    timestamp: new Date(timestampMs).toISOString(),
  };
}

function normalizeProviderMessage(
  raw: unknown,
  hostHandle: string
): { msg: LiveChatMessage; userId: string | null } | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const text = typeof obj.text === 'string'
    ? obj.text.trim()
    : typeof obj.comment === 'string'
    ? obj.comment.trim()
    : '';
  const uniqueId = typeof obj.uniqueId === 'string'
    ? obj.uniqueId.replace(/^@/, '').slice(0, 60)
    : '';
  const typeRaw = obj.type;
  const type: LiveChatMessage['type'] =
    typeRaw === 'gift' || typeRaw === 'system' ? typeRaw : 'chat';

  if (type === 'chat' && (!text || !uniqueId)) return null;

  const userId =
    (typeof obj.userId === 'string' && obj.userId.trim()) ||
    (typeof obj.userId === 'number' && Number.isFinite(obj.userId) ? String(obj.userId) : null) ||
    null;

  const rawAvatar = typeof obj.avatarUrl === 'string' ? obj.avatarUrl : null;
  const safeAvatar = rawAvatar && isAllowedThumbnailUrl(rawAvatar) ? rawAvatar : null;
  const id =
    typeof obj.id === 'string' && obj.id.trim()
      ? obj.id.trim().slice(0, 100)
      : `${Date.now()}-${uniqueId}-${text.slice(0, 12)}`;

  return {
    userId,
    msg: {
      id,
      type,
      uniqueId: uniqueId || hostHandle,
      nickname: (typeof obj.nickname === 'string' && obj.nickname.trim()
        ? obj.nickname.trim()
        : uniqueId || hostHandle
      ).slice(0, 80),
      avatarProxyUrl: buildThumbnailProxyUrl(safeAvatar),
      text: text.slice(0, 500),
      isModerator: Boolean(obj.isModerator),
      isHost: Boolean(obj.isHost || (uniqueId && uniqueId.toLowerCase() === hostHandle.toLowerCase())),
      giftName: typeof obj.giftName === 'string' ? obj.giftName.slice(0, 80) : null,
      giftCount: typeof obj.giftCount === 'number' && Number.isFinite(obj.giftCount) ? obj.giftCount : null,
      timestamp:
        typeof obj.timestamp === 'string' && obj.timestamp
          ? obj.timestamp
          : new Date().toISOString(),
    },
  };
}

interface RoomSessionSubscriber {
  res: Response;
  cleanup: () => void;
}

class LiveRoomChatSession {
  public readonly handle: string;
  public readonly isPersistentTarget: boolean;

  private subscribers = new Set<RoomSessionSubscriber>();
  private pollTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private pollingInFlight = false;
  private disposed = false;

  private connection: TikTokLiveConnection | null = null;
  private connecting = false;
  private connected = false;
  private currentRoomId: string | null = null;
  private retryAttempt = 0;
  private nextRetryAtMs = 0;

  private state: LiveChatConnectionState = 'connecting';
  private statusMessage = 'Canlı yayın durumu kontrol ediliyor…';
  private reasonCode: LiveChatReasonCode | null = null;
  private lastError: string | null = null;
  private lastCheckedAt: string | null = null;
  private latestMeta: LiveChatRoomMeta;

  private recentMessages: LiveChatMessage[] = [];
  private recentSpams: SpamViolationRecord[] = [];
  private recentModerationEvents: ModerationActionRecord[] = [];
  private currentPk: LivePkState | null = null;
  private lastMetaBroadcastMs = 0;
  private seenMsgIds = new Set<string>();
  private totalMessages = 0;
  private totalSpams = 0;
  private totalModerationEvents = 0;

  constructor(handle: string, isPersistentTarget: boolean) {
    this.handle = handle.toLowerCase();
    this.isPersistentTarget = isPersistentTarget;
    this.latestMeta = {
      handle: this.handle,
      roomId: null,
      isLive: false,
      enableChat: null,
      showLiveChat: null,
      viewerCount: null,
      likeCount: null,
      pkActive: false,
      officialUrl: `https://www.tiktok.com/@${this.handle}/live`,
      connectorActive: false,
      source: 'tiktok_live_connector',
    };
  }

  public start(): void {
    if (this.pollTimer || this.disposed) return;

    this.heartbeatTimer = setInterval(() => {
      this.broadcast('heartbeat', { ts: Date.now() });
    }, HEARTBEAT_INTERVAL_MS);

    void this.pollTick();
    this.pollTimer = setInterval(() => {
      void this.pollTick();
    }, LIVE_POLL_INTERVAL_MS);
  }

  public addSubscriber(res: Response): () => void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }

    const subscriber: RoomSessionSubscriber = {
      res,
      cleanup: () => {
        if (this.subscribers.delete(subscriber)) {
          this.scheduleIdleStopIfNeeded();
        }
      },
    };
    this.subscribers.add(subscriber);

    // Send immediate authoritative snapshot
    sendSseEvent(res, 'chat_meta', this.latestMeta);
    sendSseEvent(res, 'status', this.buildStatusPayload());
    if (this.currentPk) {
      sendSseEvent(res, 'pk_update', this.currentPk);
    }

    // Replay recent real messages, spam alerts & moderation events received during this active broadcast
    for (const msg of this.recentMessages) {
      sendSseEvent(res, 'message', msg);
    }
    for (const alert of this.recentSpams) {
      sendSseEvent(res, 'spam_alert', alert);
    }
    for (const ev of this.recentModerationEvents) {
      sendSseEvent(res, 'moderation_event', ev);
    }

    this.start();
    return subscriber.cleanup;
  }

  public getStatusSnapshot() {
    const retryInSec =
      this.nextRetryAtMs > Date.now()
        ? Math.ceil((this.nextRetryAtMs - Date.now()) / 1000)
        : 0;
    return {
      handle: this.handle,
      targetHandle: getTargetLiveChatHandle(),
      isPersistentTarget: this.isPersistentTarget,
      isLive: this.latestMeta.isLive,
      connected: this.connected,
      connecting: this.connecting,
      state: this.state,
      message: this.statusMessage,
      reasonCode: this.reasonCode,
      roomId: this.currentRoomId || this.latestMeta.roomId,
      viewerCount: this.latestMeta.viewerCount,
      likeCount: this.latestMeta.likeCount ?? null,
      pkActive: Boolean(this.currentPk?.active),
      pkState: this.currentPk,
      subscriberCount: this.subscribers.size,
      messageCount: this.totalMessages,
      spamCount: this.totalSpams,
      moderationCount: this.totalModerationEvents,
      lastCheckedAt: this.lastCheckedAt,
      lastError: this.lastError,
      retryAttempt: this.retryAttempt,
      retryInSec,
      usingFreeCommunitySigner: !process.env.EULERSTREAM_API_KEY?.trim(),
      ...getLiveChatSendCapability(),
      source: 'tiktok_live_connector',
    };
  }

  private lastSentText = '';
  private lastSentAtMs = 0;

  public async sendChatMessage(
    text: string
  ): Promise<
    | { ok: true; roomId: string | null }
    | { ok: false; status: number; error: string }
  > {
    if (this.disposed || !this.connected || !this.connection) {
      return {
        ok: false,
        status: 409,
        error: 'Canlı sohbet bağlantısı aktif değil. Bağlantı kurulduktan sonra tekrar deneyin.',
      };
    }

    const now = Date.now();
    const normalized = text.trim().toLocaleLowerCase('tr-TR');
    if (
      normalized &&
      this.lastSentText === normalized &&
      now - this.lastSentAtMs < SEND_DUPLICATE_WINDOW_MS
    ) {
      return {
        ok: false,
        status: 429,
        error: 'Aynı mesajı çok hızlı tekrar gönderemezsiniz (3 sn bekleyin).',
      };
    }

    try {
      const roomId = this.currentRoomId || this.latestMeta.roomId || undefined;
      await this.connection.sendMessage(text.trim(), roomId);
      this.lastSentText = normalized;
      this.lastSentAtMs = Date.now();
      return { ok: true, roomId: roomId ?? null };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || 'Mesaj gönderilemedi');
      if (/rate|429|limit/i.test(msg)) {
        return { ok: false, status: 429, error: 'TikTok gönderim hız limitine ulaşıldı. Biraz bekleyip tekrar deneyin.' };
      }
      if (/auth|401|403|session|login/i.test(msg)) {
        return { ok: false, status: 403, error: 'TikTok oturum anahtarı geçersiz veya gönderim yetkisi reddedildi.' };
      }
      return {
        ok: false,
        status: 502,
        error: `Mesaj TikTok sohbetine iletilemedi: ${msg.slice(0, 140)}`,
      };
    }
  }

  public dispose(): void {
    this.disposed = true;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    void this.disconnectConnector();
    for (const sub of this.subscribers) {
      if (!sub.res.writableEnded) sub.res.end();
    }
    this.subscribers.clear();
  }

  private scheduleIdleStopIfNeeded(): void {
    if (this.isPersistentTarget || this.subscribers.size > 0 || this.idleTimer) return;
    this.idleTimer = setTimeout(() => {
      if (this.subscribers.size === 0 && !this.isPersistentTarget) {
        this.dispose();
        roomSessions.delete(this.handle);
      }
    }, IDLE_GRACE_MS);
  }

  private buildStatusPayload() {
    return {
      state: this.state,
      message: this.statusMessage,
      reasonCode: this.reasonCode,
      officialUrl: this.latestMeta.officialUrl,
      updatedAt: new Date().toISOString(),
    };
  }

  private setStatus(
    state: LiveChatConnectionState,
    message: string,
    reasonCode: LiveChatReasonCode | null = null
  ): void {
    this.state = state;
    this.statusMessage = message;
    this.reasonCode = reasonCode;
    this.broadcast('status', this.buildStatusPayload());
  }

  private broadcast(event: string, data: unknown): void {
    for (const sub of this.subscribers) {
      sendSseEvent(sub.res, event, data);
    }
  }

  private async pollTick(): Promise<void> {
    if (this.disposed || this.pollingInFlight) return;
    this.pollingInFlight = true;

    try {
      const roomState = await fetchLiveRoomChatMeta(this.handle);
      if (this.disposed) return;

      this.lastCheckedAt = new Date().toISOString();
      if (roomState.error) {
        if (!this.connected) {
          this.latestMeta = {
            ...this.latestMeta,
            connectorActive: false,
            source: 'tiktok_live_connector',
          };
          this.broadcast('chat_meta', this.latestMeta);
          this.setStatus(
            'error',
            'TikTok canlı yayın durumu şu anda doğrulanamıyor (geçici erişim kısıtı veya ağ hatası). 5 saniye sonra tekrar denenecek.',
            'network_error'
          );
        }
        return;
      }

      this.latestMeta = {
        ...roomState.meta,
        viewerCount: roomState.meta.isLive
          ? roomState.meta.viewerCount ?? this.latestMeta.viewerCount
          : null,
        likeCount: roomState.meta.isLive ? this.latestMeta.likeCount ?? null : null,
        pkActive: roomState.meta.isLive ? Boolean(this.currentPk?.active) : false,
        connectorActive: this.connected,
        source: 'tiktok_live_connector',
      };
      this.broadcast('chat_meta', this.latestMeta);

      if (!roomState.meta.isLive) {
        const wasActive = this.connected || this.connecting || Boolean(this.connection);
        if (wasActive) {
          await this.disconnectConnector();
          sharedModerationEngine.resetRoom(this.handle);
          sharedModerationEngine.setRoomConnectionState(this.handle, false);
          this.resetRoomBuffers();
          this.retryAttempt = 0;
          this.nextRetryAtMs = 0;
        }
        const nextMsg = this.isPersistentTarget
          ? `@${this.handle} şu anda canlı yayında değil. 5 saniyede bir kontrol ediliyor; yayın açıldığında otomatik bağlanacak.`
          : 'Canlı yayın sona erdi veya yayıncı şu anda çevrimdışı. Yayın açıldığında otomatik bağlanacak.';
        if (this.state !== 'ended' || this.reasonCode !== 'waiting_for_live' || wasActive) {
          this.setStatus('ended', nextMsg, 'waiting_for_live');
        }
        return;
      }

      if (roomState.meta.enableChat === false || roomState.meta.showLiveChat === false) {
        if (this.connected || this.connecting) {
          await this.disconnectConnector();
          sharedModerationEngine.setRoomConnectionState(this.handle, false);
        }
        this.setStatus(
          'chat_disabled',
          'Yayıncı bu canlı yayın için sohbeti kapatmış.',
          'chat_disabled_by_host'
        );
        return;
      }

      // If roomId changed (streamer restarted a new broadcast), cleanly reconnect and reset moderation state
      if (
        this.connected &&
        roomState.meta.roomId &&
        this.currentRoomId &&
        roomState.meta.roomId !== this.currentRoomId
      ) {
        await this.disconnectConnector();
        sharedModerationEngine.resetRoom(this.handle);
        sharedModerationEngine.setRoomConnectionState(this.handle, false);
        this.resetRoomBuffers();
      }

      if (!this.connected && !this.connecting) {
        if (Date.now() < this.nextRetryAtMs) {
          return;
        }
        this.currentRoomId = roomState.meta.roomId;
        void this.connectConnector(roomState.meta.roomId);
      }
    } finally {
      this.pollingInFlight = false;
    }
  }

  private resetRoomBuffers(): void {
    this.recentMessages = [];
    this.recentSpams = [];
    this.recentModerationEvents = [];
    this.currentPk = null;
    this.latestMeta = { ...this.latestMeta, likeCount: null, pkActive: false };
    this.seenMsgIds.clear();
  }

  private emitThrottledMeta(force = false): void {
    const now = Date.now();
    if (!force && now - this.lastMetaBroadcastMs < 1500) return;
    this.lastMetaBroadcastMs = now;
    this.broadcast('chat_meta', this.latestMeta);
  }

  private async disconnectConnector(): Promise<void> {
    const conn = this.connection;
    this.connection = null;
    this.connected = false;
    this.connecting = false;
    sharedModerationEngine.setRoomConnectionState(this.handle, false);
    if (conn) {
      try {
        conn.removeAllListeners();
        await conn.disconnect();
      } catch {
        // ignore disconnect cleanup errors
      }
    }
    this.latestMeta = { ...this.latestMeta, connectorActive: false };
  }

  private scheduleRetry(errMsg: string, isRateLimited: boolean): void {
    this.lastError = errMsg.slice(0, 240);
    const delayMs = isRateLimited
      ? RATE_LIMIT_BACKOFF_MS
      : RETRY_DELAYS_MS[Math.min(this.retryAttempt, RETRY_DELAYS_MS.length - 1)];
    this.retryAttempt += 1;
    this.nextRetryAtMs = Date.now() + delayMs;
    const sec = Math.round(delayMs / 1000);

    this.setStatus(
      'reconnecting',
      isRateLimited
        ? `Ücretsiz imzalama limiti doldu. ${sec} saniye sonra otomatik yeniden denenecek.`
        : `Sohbet bağlantısı kurulamadı (${sec} sn sonra yeniden denenecek, deneme #${this.retryAttempt}).`,
      isRateLimited ? 'rate_limited' : 'connector_error'
    );
  }

  private async connectConnector(roomIdHint: string | null): Promise<void> {
    if (this.disposed || this.connecting || this.connected) return;
    this.connecting = true;
    this.setStatus(
      this.retryAttempt > 0 ? 'reconnecting' : 'connecting',
      this.retryAttempt > 0
        ? `@${this.handle} canlı sohbetine yeniden bağlanılıyor…`
        : `@${this.handle} gerçek zamanlı sohbet bağlantısı kuruluyor…`
    );

    const apiKey = process.env.EULERSTREAM_API_KEY?.trim() || '';
    const sessionId = process.env.TIKTOK_SESSION_ID?.trim() || '';
    const ttTargetIdc = process.env.TIKTOK_TT_TARGET_IDC?.trim() || '';
    const hasSendBundle = Boolean(apiKey && sessionId && ttTargetIdc);

    const conn = hasSendBundle
      ? new TikTokLiveConnection(this.handle, {
          enableExtendedGiftInfo: false,
          apiKey,
          authenticateWs: true,
          session: {
            cookie: {
              type: 'cookie',
              value: {
                sessionId,
                ttTargetIdc,
              },
            },
          },
        })
      : new TikTokLiveConnection(this.handle, {
          enableExtendedGiftInfo: false,
          ...(apiKey ? { apiKey } : {}),
        });
    this.connection = conn;

    const isStale = () => this.disposed || this.connection !== conn;

    conn.on(ControlEvent.CONNECTED, (state: { roomId?: string }) => {
      if (isStale()) return;
      this.connecting = false;
      this.connected = true;
      this.retryAttempt = 0;
      this.nextRetryAtMs = 0;
      this.lastError = null;
      if (state?.roomId) {
        this.currentRoomId = String(state.roomId);
      }
      this.latestMeta = {
        ...this.latestMeta,
        roomId: this.currentRoomId || roomIdHint,
        isLive: true,
        connectorActive: true,
        source: 'tiktok_live_connector',
      };
      this.broadcast('chat_meta', this.latestMeta);
      sharedModerationEngine.setRoomConnectionState(this.handle, true);
      this.setStatus('connected', 'Gerçek zamanlı TikTok LIVE sohbeti bağlandı.');
    });

    conn.on(ControlEvent.DISCONNECTED, () => {
      if (isStale()) return;
      const wasConnected = this.connected;
      this.connected = false;
      this.connecting = false;
      sharedModerationEngine.setRoomConnectionState(this.handle, false);
      this.latestMeta = { ...this.latestMeta, connectorActive: false };
      this.broadcast('chat_meta', this.latestMeta);
      if (wasConnected && this.latestMeta.isLive) {
        this.scheduleRetry('WebSocket bağlantısı kesildi.', false);
      }
    });

    conn.on(ControlEvent.ERROR, (err: unknown) => {
      if (isStale()) return;
      const errText =
        err instanceof Error
          ? err.message
          : typeof err === 'object' && err && 'info' in err
          ? String((err as { info?: unknown }).info)
          : String(err || '');
      if (/cancelled by disconnect/i.test(errText)) return;
      this.lastError = errText.slice(0, 240);
    });

    conn.on(WebcastEvent.CHAT, (data: unknown) => {
      if (isStale()) return;
      const mapped = mapConnectorChatPayload(data, this.handle);
      if (!mapped) return;

      const { msg, userId, timestampMs } = mapped;
      if (this.seenMsgIds.has(msg.id)) return;
      this.seenMsgIds.add(msg.id);
      if (this.seenMsgIds.size > MAX_RECENT_MESSAGES * 4) {
        const oldest = this.seenMsgIds.values().next().value;
        if (oldest) this.seenMsgIds.delete(oldest);
      }

      // Run full AI moderation pipeline once per message (host/mod/whitelist protected)
      void sharedModerationEngine
        .evaluateMessage({
          roomHandle: this.handle,
          roomId: this.currentRoomId,
          userId,
          uniqueId: msg.uniqueId,
          nickname: msg.nickname,
          messageId: msg.id,
          text: msg.text,
          isHost: msg.isHost,
          isModerator: msg.isModerator,
          timestampMs,
        })
        .then((modRes) => {
          if (isStale()) return;
          if (modRes.flagged && modRes.logEntry) {
            msg.moderationFlag = true;
            msg.moderationCategory = modRes.category;
            msg.moderationSeverity = modRes.severity;
            msg.moderationActionStatus = modRes.actionStatus;
            msg.moderationReason = modRes.reason;

            const allEntries = [modRes.logEntry, ...modRes.additionalLogEntries];
            for (const entry of allEntries) {
              this.totalModerationEvents += 1;
              this.recentModerationEvents.push(entry);
              if (this.recentModerationEvents.length > MAX_RECENT_SPAM_ALERTS) {
                this.recentModerationEvents.shift();
              }
            }

            if (modRes.spamViolation) {
              msg.spamFlag = true;
              msg.spamReason = modRes.reason;
              this.totalSpams += 1;
              this.recentSpams.push(modRes.spamViolation);
              if (this.recentSpams.length > MAX_RECENT_SPAM_ALERTS) {
                this.recentSpams.shift();
              }
              this.broadcast('spam_alert', modRes.spamViolation);
            }

            for (const entry of allEntries) {
              this.broadcast('moderation_event', entry);
            }
          }

          this.totalMessages += 1;
          this.recentMessages.push(msg);
          if (this.recentMessages.length > MAX_RECENT_MESSAGES) {
            this.recentMessages.shift();
          }
          this.broadcast('message', msg);
        })
        .catch(() => {
          if (isStale()) return;
          this.totalMessages += 1;
          this.recentMessages.push(msg);
          if (this.recentMessages.length > MAX_RECENT_MESSAGES) {
            this.recentMessages.shift();
          }
          this.broadcast('message', msg);
        });
    });

    conn.on(WebcastEvent.GIFT, (data: unknown) => {
      if (isStale()) return;
      const giftMsg = mapConnectorGiftPayload(data, this.handle);
      if (!giftMsg || this.seenMsgIds.has(giftMsg.id)) return;
      this.seenMsgIds.add(giftMsg.id);
      if (this.seenMsgIds.size > MAX_RECENT_MESSAGES * 4) {
        const oldest = this.seenMsgIds.values().next().value;
        if (oldest) this.seenMsgIds.delete(oldest);
      }
      this.recentMessages.push(giftMsg);
      if (this.recentMessages.length > MAX_RECENT_MESSAGES) {
        this.recentMessages.shift();
      }
      this.broadcast('message', giftMsg);
    });

    conn.on(WebcastEvent.ROOM_USER, (data: unknown) => {
      if (isStale() || !data || typeof data !== 'object') return;
      const d = data as Record<string, unknown>;
      const count = toSafeNum(d.total ?? d.totalUser);
      if (count !== null && count !== this.latestMeta.viewerCount) {
        this.latestMeta = { ...this.latestMeta, viewerCount: count };
        this.emitThrottledMeta(false);
      }
    });

    conn.on(WebcastEvent.LIKE, (data: unknown) => {
      if (isStale() || !data || typeof data !== 'object') return;
      const d = data as Record<string, unknown>;
      const total = toSafeNum(d.total);
      if (total !== null && total !== this.latestMeta.likeCount) {
        this.latestMeta = { ...this.latestMeta, likeCount: total };
        this.emitThrottledMeta(false);
      }
    });

    conn.on(WebcastEvent.LINK_MIC_BATTLE, (data: unknown) => {
      if (isStale()) return;
      const nextPk = applyLinkMicBattle(this.currentPk, data, Date.now(), this.handle);
      if (!nextPk) return;
      const prevActive = Boolean(this.currentPk?.active);
      this.currentPk = nextPk;
      this.latestMeta = { ...this.latestMeta, pkActive: nextPk.active };
      this.broadcast('pk_update', nextPk);
      if (prevActive !== nextPk.active) {
        this.emitThrottledMeta(true);
      }
    });

    conn.on(WebcastEvent.LINK_MIC_ARMIES, (data: unknown) => {
      if (isStale()) return;
      const nextPk = applyLinkMicArmies(this.currentPk, data, Date.now(), this.handle);
      if (!nextPk) return;
      const prevActive = Boolean(this.currentPk?.active);
      this.currentPk = nextPk;
      this.latestMeta = { ...this.latestMeta, pkActive: nextPk.active };
      this.broadcast('pk_update', nextPk);
      if (prevActive !== nextPk.active) {
        this.emitThrottledMeta(true);
      }
    });

    conn.on(WebcastEvent.LINK_MIC_BATTLE_PUNISH_FINISH, (data: unknown) => {
      if (isStale()) return;
      const nextPk = applyLinkMicBattlePunishFinish(this.currentPk, data, Date.now());
      if (!nextPk) return;
      this.currentPk = nextPk;
      this.latestMeta = { ...this.latestMeta, pkActive: false };
      this.broadcast('pk_update', nextPk);
      this.emitThrottledMeta(true);
    });

    conn.on(WebcastEvent.STREAM_END, () => {
      if (isStale()) return;
      clearCachedRoomId(this.handle);
      void this.disconnectConnector().then(() => {
        sharedModerationEngine.resetRoom(this.handle);
        sharedModerationEngine.setRoomConnectionState(this.handle, false);
        this.resetRoomBuffers();
        this.latestMeta = {
          ...this.latestMeta,
          isLive: false,
          viewerCount: null,
          likeCount: null,
          pkActive: false,
          connectorActive: false,
        };
        this.broadcast('chat_meta', this.latestMeta);
        this.setStatus(
          'ended',
          'Canlı yayın sona erdi — sohbet bağlantısı kapatıldı. Yeni yayın açıldığında otomatik bağlanacak.',
          'waiting_for_live'
        );
      });
    });

    try {
      await conn.connect(roomIdHint || undefined);
    } catch (err) {
      if (isStale()) return;
      const msg = err instanceof Error ? err.message : String(err || 'Bağlantı hatası');
      if (/cancelled by disconnect/i.test(msg)) {
        this.connecting = false;
        return;
      }
      await this.disconnectConnector();
      const isOffline = /offline|isn't online|UserOfflineError/i.test(msg);
      if (isOffline) {
        clearCachedRoomId(this.handle);
        this.resetRoomBuffers();
        this.latestMeta = {
          ...this.latestMeta,
          isLive: false,
          viewerCount: null,
          likeCount: null,
          pkActive: false,
          connectorActive: false,
        };
        this.broadcast('chat_meta', this.latestMeta);
        this.setStatus(
          'ended',
          'Yayıncı şu anda çevrimdışı. Yayın açıldığında otomatik bağlanacak.',
          'waiting_for_live'
        );
        return;
      }
      const isRateLimited = /rate limit|429|SignatureRateLimitError/i.test(msg);
      this.scheduleRetry(msg, isRateLimited);
    }
  }
}

const roomSessions = new Map<string, LiveRoomChatSession>();
let defaultMonitorStarted = false;

function getOrCreateRoomSession(handle: string): LiveRoomChatSession {
  const key = sanitizeHandle(handle).toLowerCase();
  let session = roomSessions.get(key);
  if (!session) {
    session = new LiveRoomChatSession(key, key === getTargetLiveChatHandle());
    roomSessions.set(key, session);
  }
  return session;
}

/**
 * Starts the automatic 5-second background LIVE monitor for @real.blex
 * (or LIVE_CHAT_TARGET_HANDLE if overridden).
 */
export function startDefaultLiveChatMonitor(): void {
  if (defaultMonitorStarted) return;
  defaultMonitorStarted = true;
  const target = getTargetLiveChatHandle();
  const session = getOrCreateRoomSession(target);
  session.start();
  console.log(`Live chat monitor active for @${target} (5s interval, free community signer)`);
}

export function getLiveChatConnectorStatus(rawHandle: string) {
  const handle = sanitizeHandle(rawHandle).toLowerCase() || getTargetLiveChatHandle();
  const existing = roomSessions.get(handle);
  if (existing) return existing.getStatusSnapshot();
  return {
    handle,
    targetHandle: getTargetLiveChatHandle(),
    isPersistentTarget: handle === getTargetLiveChatHandle(),
    isLive: false,
    connected: false,
    connecting: false,
    state: 'ended' as LiveChatConnectionState,
    message: 'Bu oda için aktif sohbet dinleyicisi henüz başlatılmadı.',
    reasonCode: 'waiting_for_live' as LiveChatReasonCode,
    roomId: null,
    viewerCount: null,
    subscriberCount: 0,
    messageCount: 0,
    spamCount: 0,
    lastCheckedAt: null,
    lastError: null,
    retryAttempt: 0,
    retryInSec: 0,
    usingFreeCommunitySigner: !process.env.EULERSTREAM_API_KEY?.trim(),
    ...getLiveChatSendCapability(),
    source: 'tiktok_live_connector',
  };
}

/**
 * Honest chat-send endpoint.
 * Official TikTok Login Kit OAuth does not provide live chat write permissions.
 * Uses tiktok-live-connector's documented `sendMessage()` ONLY when all required
 * server-side credentials (EULERSTREAM_API_KEY + TIKTOK_SESSION_ID + TIKTOK_TT_TARGET_IDC)
 * are configured AND the caller passes admin/OAuth verification.
 * Otherwise rejects honestly with HTTP 403 and never fakes a sent message.
 */
export async function handleLiveChatSend(req: Request, res: Response): Promise<void> {
  const handle = sanitizeHandle(String(req.params.handle || ''));
  if (!handle) {
    res.status(400).json({ ok: false, supported: false, error: 'Geçersiz TikTok kullanıcı adı.' });
    return;
  }
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (!text) {
    res.status(400).json({ ok: false, supported: false, error: 'Mesaj metni boş olamaz.' });
    return;
  }
  if (text.length > 200) {
    res.status(400).json({
      ok: false,
      supported: false,
      error: 'Mesaj en fazla 200 karakter olabilir.',
    });
    return;
  }

  const cap = getLiveChatSendCapability();
  if (!cap.chatSendSupported) {
    res.status(403).json({
      ok: false,
      supported: false,
      officialSupported: false,
      mode: cap.chatSendMode,
      error: cap.chatSendReason,
      officialUrl: `https://www.tiktok.com/@${encodeURIComponent(handle)}/live`,
    });
    return;
  }

  const auth = getModerationAdminAuthStatus(req);
  if (!auth.authorized) {
    res.status(401).json({
      ok: false,
      supported: true,
      officialSupported: false,
      mode: cap.chatSendMode,
      error: 'Mesaj göndermek için yönetici anahtarı veya yetkili TikTok OAuth oturumu gereklidir.',
    });
    return;
  }
  if (auth.cookieSession && !hasValidCsrfGuard(req)) {
    res.status(403).json({
      ok: false,
      supported: true,
      officialSupported: false,
      mode: cap.chatSendMode,
      error: 'İstek güvenlik doğrulamasından geçemedi. Lütfen uygulamadan tekrar deneyin.',
    });
    return;
  }

  const session = roomSessions.get(handle);
  if (!session) {
    res.status(409).json({
      ok: false,
      supported: true,
      officialSupported: false,
      mode: cap.chatSendMode,
      error: 'Aktif canlı sohbet bağlantısı bulunamadı. Önce sohbet bağlantısını açın.',
    });
    return;
  }

  const result = await session.sendChatMessage(text);
  if (!result.ok) {
    res.status(result.status).json({
      ok: false,
      supported: true,
      officialSupported: false,
      mode: cap.chatSendMode,
      error: result.error,
    });
    return;
  }

  res.json({
    ok: true,
    supported: true,
    officialSupported: false,
    mode: cap.chatSendMode,
    roomId: result.roomId,
    note: 'Mesaj TikTok sunucusuna iletildi; doğrulandığında gerçek sohbet akışında görünecektir.',
  });
}

/**
 * Real-time SSE handler for TikTok LIVE chat.
 *
 * Uses tiktok-live-connector (with free EulerStream community signing limits)
 * to deliver genuine TikTok CHAT/GIFT/STREAM_END events and synchronous spam alerts.
 * Optionally supports an external HTTPS SSE provider if TIKTOK_LIVE_CHAT_PROVIDER_URL is set.
 * NEVER fabricates messages or connections.
 */
export async function handleLiveChatSse(req: Request, res: Response): Promise<void> {
  const handle = sanitizeHandle(String(req.params.handle || ''));
  if (!handle) {
    res.status(400).json({ error: 'Geçersiz TikTok kullanıcı adı.' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  // Optional external authorized SSE provider override
  const providerBase = getAuthorizedProviderUrl(handle, null);
  if (providerBase) {
    await streamFromExternalProvider(req, res, handle, providerBase);
    return;
  }

  const session = getOrCreateRoomSession(handle);
  const unsubscribe = session.addSubscriber(res);

  req.on('close', () => {
    unsubscribe();
    if (!res.writableEnded) res.end();
  });
}

async function streamFromExternalProvider(
  req: Request,
  res: Response,
  handle: string,
  _initialProviderUrl: string
): Promise<void> {
  let closed = false;
  let heartbeatTimer: NodeJS.Timeout | null = null;
  let statusPollTimer: NodeJS.Timeout | null = null;
  const providerAbort = new AbortController();

  let moderationHandle = handle;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    if (statusPollTimer) clearInterval(statusPollTimer);
    providerAbort.abort();
    sharedModerationEngine.resetRoom(moderationHandle);
    sharedModerationEngine.setRoomConnectionState(moderationHandle, false);
    if (!res.writableEnded) res.end();
  };

  req.on('close', cleanup);

  const emitStatus = (
    state: LiveChatConnectionState,
    message: string,
    reasonCode: LiveChatReasonCode | null = null,
    officialUrl?: string
  ) => {
    sendSseEvent(res, 'status', {
      state,
      message,
      reasonCode,
      officialUrl: officialUrl || `https://www.tiktok.com/@${handle}/live`,
      updatedAt: new Date().toISOString(),
    });
  };

  emitStatus('connecting', 'Canlı yayın sohbet bağlantısı kontrol ediliyor…');
  const roomState = await fetchLiveRoomChatMeta(handle);
  if (closed) return;

  sendSseEvent(res, 'chat_meta', { ...roomState.meta, source: 'provider' });

  if (!roomState.meta.isLive) {
    emitStatus('ended', 'Canlı yayın sona erdi veya yayıncı çevrimdışı.', 'stream_ended', roomState.meta.officialUrl);
    cleanup();
    return;
  }

  const providerUrl = getAuthorizedProviderUrl(roomState.meta.handle, roomState.meta.roomId);
  if (!providerUrl) {
    cleanup();
    return;
  }

  const apiKey = process.env.TIKTOK_LIVE_CHAT_API_KEY?.trim();

  try {
    const upstream = await fetch(providerUrl, {
      method: 'GET',
      signal: providerAbort.signal,
      headers: {
        Accept: 'text/event-stream',
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
    });

    if (!upstream.ok || !upstream.body) {
      emitStatus(
        'unavailable',
        'Harici canlı sohbet servisi şu anda yanıt vermedi.',
        upstream.status === 403 || upstream.status === 401 ? 'access_forbidden' : 'network_error',
        roomState.meta.officialUrl
      );
      cleanup();
      return;
    }

    moderationHandle = roomState.meta.handle;
    sharedModerationEngine.setRoomConnectionState(moderationHandle, true);
    emitStatus('connected', 'Gerçek zamanlı canlı sohbet bağlandı.', null, roomState.meta.officialUrl);

    heartbeatTimer = setInterval(() => {
      sendSseEvent(res, 'heartbeat', { ts: Date.now() });
    }, HEARTBEAT_INTERVAL_MS);

    statusPollTimer = setInterval(async () => {
      if (closed) return;
      const latest = await fetchLiveRoomChatMeta(roomState.meta.handle);
      if (closed) return;
      sendSseEvent(res, 'chat_meta', { ...latest.meta, source: 'provider' });
      if (!latest.meta.isLive) {
        emitStatus('ended', 'Yayın sona erdi — sohbet durduruldu.', 'stream_ended', latest.meta.officialUrl);
        cleanup();
      }
    }, 15_000);

    const reader = upstream.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (!closed) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() || '';

      for (const frame of frames) {
        const dataLine = frame.split(/\r?\n/).find((l) => l.startsWith('data:'));
        if (!dataLine) continue;
        const jsonStr = dataLine.slice(5).trim();
        if (!jsonStr) continue;
        try {
          const parsed = JSON.parse(jsonStr);
          const normalizedPair = normalizeProviderMessage(parsed, roomState.meta.handle);
          if (normalizedPair) {
            const { msg: normalized, userId } = normalizedPair;
            if (normalized.type === 'chat') {
              const modRes = await sharedModerationEngine.evaluateMessage({
                roomHandle: roomState.meta.handle,
                roomId: roomState.meta.roomId,
                userId,
                uniqueId: normalized.uniqueId,
                nickname: normalized.nickname,
                messageId: normalized.id,
                text: normalized.text,
                isHost: normalized.isHost,
                isModerator: normalized.isModerator,
              });
              if (modRes.flagged && modRes.logEntry) {
                normalized.moderationFlag = true;
                normalized.moderationCategory = modRes.category;
                normalized.moderationSeverity = modRes.severity;
                normalized.moderationActionStatus = modRes.actionStatus;
                normalized.moderationReason = modRes.reason;
                if (modRes.spamViolation) {
                  normalized.spamFlag = true;
                  normalized.spamReason = modRes.reason;
                  sendSseEvent(res, 'spam_alert', modRes.spamViolation);
                }
                for (const entry of [modRes.logEntry, ...modRes.additionalLogEntries]) {
                  sendSseEvent(res, 'moderation_event', entry);
                }
              }
            }
            sendSseEvent(res, 'message', normalized);
          }
        } catch {
          // ignore malformed frame
        }
      }
    }
  } catch {
    if (!closed) {
      emitStatus('error', 'Canlı sohbet bağlantısı sırasında ağ hatası oluştu.', 'network_error', roomState.meta.officialUrl);
    }
  } finally {
    cleanup();
  }
}
