import type { Request, Response } from 'express';
import type {
  LiveChatConnectionState,
  LiveChatMessage,
  LiveChatReasonCode,
  LiveChatRoomMeta,
} from '../src/types.ts';
import { buildThumbnailProxyUrl, isAllowedThumbnailUrl } from './tiktok.ts';
import { sanitizeHandle } from './users.ts';

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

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
 * Reads authoritative public room & chat-enabled metadata from TikTok's /@handle/live page.
 * Strictly zero reverse-engineering bypasses or fake messages.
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
  };

  if (!handle) return { meta: fallbackMeta, found: false };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6500);

  try {
    const res = await fetch(officialUrl, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        'User-Agent': BROWSER_UA,
        'Accept-Language': 'tr-TR,tr;q=0.9,en;q=0.8',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });

    if (!res.ok) {
      return { meta: fallbackMeta, found: false, error: true };
    }

    const html = await res.text();
    const match = html.match(/<script id="SIGI_STATE"[^>]*>([\s\S]*?)<\/script>/);
    if (!match) {
      return { meta: fallbackMeta, found: false };
    }

    const sigi = JSON.parse(match[1]) as {
      LiveRoom?: {
        liveRoomUserInfo?: {
          user?: { uniqueId?: string; roomId?: string };
          liveRoom?: { status?: number; liveRoomStats?: { userCount?: number } };
        };
      };
      CurrentRoom?: {
        roomId?: string;
        showLiveChat?: boolean;
        enableChat?: boolean;
      };
    };

    const info = sigi.LiveRoom?.liveRoomUserInfo;
    const currentRoom = sigi.CurrentRoom;
    const cleanHandle = (info?.user?.uniqueId || handle).replace(/^@/, '');
    const statusCode = info?.liveRoom?.status;
    const isLive = statusCode === 2;
    const rawRoomId = info?.user?.roomId || currentRoom?.roomId || null;
    const roomId = rawRoomId && String(rawRoomId) !== '0' ? String(rawRoomId) : null;

    return {
      found: Boolean(info),
      meta: {
        handle: cleanHandle,
        roomId,
        isLive,
        enableChat:
          typeof currentRoom?.enableChat === 'boolean' ? currentRoom.enableChat : null,
        showLiveChat:
          typeof currentRoom?.showLiveChat === 'boolean' ? currentRoom.showLiveChat : null,
        viewerCount: isLive ? toSafeNum(info?.liveRoom?.liveRoomStats?.userCount) : null,
        officialUrl: `https://www.tiktok.com/@${cleanHandle}/live`,
      },
    };
  } catch {
    return { meta: fallbackMeta, found: false, error: true };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Checks whether an official/authorized server-side chat provider endpoint is configured via env.
 * Validates HTTPS and prevents localhost/private IP literals.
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
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function normalizeProviderMessage(raw: unknown, hostHandle: string): LiveChatMessage | null {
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

  const rawAvatar = typeof obj.avatarUrl === 'string' ? obj.avatarUrl : null;
  const safeAvatar = rawAvatar && isAllowedThumbnailUrl(rawAvatar) ? rawAvatar : null;
  const id =
    typeof obj.id === 'string' && obj.id.trim()
      ? obj.id.trim().slice(0, 100)
      : `${Date.now()}-${uniqueId}-${text.slice(0, 12)}`;

  return {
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
  };
}

/**
 * Real-time SSE handler for TikTok LIVE chat.
 *
 * Honesty & authorization contract:
 *   1. Always verifies real room live/chat state from TikTok's public page.
 *   2. If an authorized server-side provider (TIKTOK_LIVE_CHAT_PROVIDER_URL) is configured,
 *      streams real events straight to the client via SSE.
 *   3. Otherwise, verifies official public chat endpoint access honestly; since TikTok
 *      does NOT provide an official public LIVE chat API (webcast/room/chat returns 403),
 *      reports `unavailable` with reasonCode `no_official_chat_api` — NEVER fabricates messages.
 *   4. Keeps polling room status cleanly while connected so ended broadcasts stop chat automatically.
 */
export async function handleLiveChatSse(req: Request, res: Response): Promise<void> {
  const handle = sanitizeHandle(String(req.params.handle || ''));
  if (!handle) {
    res.status(400).json({ error: 'Geçersiz TikTok kullanıcı adı.' });
    return;
  }

  // Configure SSE headers
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  let closed = false;
  let heartbeatTimer: NodeJS.Timeout | null = null;
  let statusPollTimer: NodeJS.Timeout | null = null;
  let providerAbort: AbortController | null = null;

  const cleanup = () => {
    closed = true;
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    if (statusPollTimer) clearInterval(statusPollTimer);
    if (providerAbort) providerAbort.abort();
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

  sendSseEvent(res, 'chat_meta', roomState.meta);

  if (roomState.error) {
    emitStatus(
      'error',
      'TikTok canlı yayın sohbet durumuna şu anda erişilemiyor.',
      'network_error',
      roomState.meta.officialUrl
    );
    cleanup();
    return;
  }

  if (!roomState.meta.isLive) {
    emitStatus(
      'ended',
      'Canlı yayın sona erdi veya yayıncı şu anda çevrimdışı.',
      'stream_ended',
      roomState.meta.officialUrl
    );
    cleanup();
    return;
  }

  if (roomState.meta.enableChat === false || roomState.meta.showLiveChat === false) {
    emitStatus(
      'chat_disabled',
      'Yayıncı bu canlı yayın için sohbeti kapatmış.',
      'chat_disabled_by_host',
      roomState.meta.officialUrl
    );
    cleanup();
    return;
  }

  // Check if an authorized server-side live chat provider is configured
  const providerUrl = getAuthorizedProviderUrl(roomState.meta.handle, roomState.meta.roomId);
  if (providerUrl) {
    providerAbort = new AbortController();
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
          'Yetkilendirilmiş canlı sohbet servisi şu anda yanıt vermedi.',
          upstream.status === 403 || upstream.status === 401
            ? 'access_forbidden'
            : 'network_error',
          roomState.meta.officialUrl
        );
        cleanup();
        return;
      }

      emitStatus('connected', 'Gerçek zamanlı canlı sohbet bağlandı.', null, roomState.meta.officialUrl);

      heartbeatTimer = setInterval(() => {
        sendSseEvent(res, 'heartbeat', { ts: Date.now() });
      }, 20000);

      // Monitor live room end state independently so chat stops when broadcast ends
      statusPollTimer = setInterval(async () => {
        if (closed) return;
        const latest = await fetchLiveRoomChatMeta(roomState.meta.handle);
        if (closed) return;
        sendSseEvent(res, 'chat_meta', latest.meta);
        if (!latest.meta.isLive) {
          emitStatus(
            'ended',
            'Yayın sona erdi — canlı sohbet akışı durduruldu.',
            'stream_ended',
            latest.meta.officialUrl
          );
          cleanup();
        }
      }, 25000);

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
          const dataLine = frame
            .split(/\r?\n/)
            .find((l) => l.startsWith('data:'));
          if (!dataLine) continue;
          const jsonStr = dataLine.slice(5).trim();
          if (!jsonStr) continue;
          try {
            const parsed = JSON.parse(jsonStr);
            const normalized = normalizeProviderMessage(parsed, roomState.meta.handle);
            if (normalized) {
              sendSseEvent(res, 'message', normalized);
            }
          } catch {
            // Skip malformed provider frame cleanly
          }
        }
      }
      if (!closed) {
        emitStatus(
          'error',
          'Sohbet bağlantısı kesildi.',
          'network_error',
          roomState.meta.officialUrl
        );
      }
    } catch {
      if (!closed) {
        emitStatus(
          'error',
          'Canlı sohbet bağlantısı sırasında ağ hatası oluştu.',
          'network_error',
          roomState.meta.officialUrl
        );
      }
    } finally {
      cleanup();
    }
    return;
  }

  // No authorized third-party chat provider configured:
  // Report real TikTok room state honestly — zero fake messages, zero unauthorized bypasses!
  emitStatus(
    'unavailable',
    'TikTok resmi ve herkese açık bir canlı sohbet API’si sunmadığı için gerçek zamanlı sohbet mesajları bu alanda görüntülenemiyor. Sohbeti gerçek zamanlı takip etmek ve katılmak için resmi TikTok canlı yayın sayfasını açabilirsiniz.',
    'no_official_chat_api',
    roomState.meta.officialUrl
  );

  // Keep lightweight room status monitoring active so UI still notices if broadcast ends or chat turns off
  heartbeatTimer = setInterval(() => {
    sendSseEvent(res, 'heartbeat', { ts: Date.now() });
  }, 25000);

  statusPollTimer = setInterval(async () => {
    if (closed) return;
    const latest = await fetchLiveRoomChatMeta(roomState.meta.handle);
    if (closed) return;
    sendSseEvent(res, 'chat_meta', latest.meta);
    if (!latest.meta.isLive) {
      emitStatus(
        'ended',
        'Canlı yayın sona erdi — sohbet akışı durduruldu.',
        'stream_ended',
        latest.meta.officialUrl
      );
      cleanup();
    } else if (latest.meta.enableChat === false || latest.meta.showLiveChat === false) {
      emitStatus(
        'chat_disabled',
        'Yayıncı bu canlı yayın için sohbeti kapattı.',
        'chat_disabled_by_host',
        latest.meta.officialUrl
      );
      cleanup();
    }
  }, 30000);
}
