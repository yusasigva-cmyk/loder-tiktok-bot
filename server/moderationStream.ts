import type { Response } from 'express';

export type ModerationSseEventType =
  | 'init'
  | 'violation'
  | 'settings_updated'
  | 'stats_updated'
  | 'logs_cleared'
  | 'note_added'
  | 'note_deleted'
  | 'ai_status'
  | 'heartbeat';

interface ModerationSubscriber {
  res: Response;
  roomFilter: string;
  heartbeatTimer: NodeJS.Timeout;
}

const subscribers = new Set<ModerationSubscriber>();
const HEARTBEAT_MS = 20_000;

function writeEvent(res: Response, event: ModerationSseEventType, data: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch {
    // ignore broken pipe writes
  }
}

export function subscribeModerationStream(
  res: Response,
  roomFilter: string,
  initPayload: unknown
): () => void {
  const cleanRoom = roomFilter.toLowerCase().replace(/^@+/, '').trim();
  const heartbeatTimer = setInterval(() => {
    writeEvent(res, 'heartbeat', { ts: Date.now() });
  }, HEARTBEAT_MS);

  const sub: ModerationSubscriber = {
    res,
    roomFilter: cleanRoom,
    heartbeatTimer,
  };
  subscribers.add(sub);

  writeEvent(res, 'init', initPayload);

  return () => {
    clearInterval(sub.heartbeatTimer);
    subscribers.delete(sub);
  };
}

export function publishModerationEvent(
  event: ModerationSseEventType,
  payload: unknown,
  roomHandle?: string
): void {
  const targetRoom = roomHandle ? roomHandle.toLowerCase().replace(/^@+/, '').trim() : '';
  for (const sub of subscribers) {
    if (sub.roomFilter && targetRoom && sub.roomFilter !== targetRoom) {
      continue;
    }
    writeEvent(sub.res, event, payload);
  }
}

export function getModerationSubscriberCount(): number {
  return subscribers.size;
}
