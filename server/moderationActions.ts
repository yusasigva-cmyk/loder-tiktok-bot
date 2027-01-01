import type {
  ModerationActionStatus,
  ModerationCapabilityStatus,
  ModerationViolationCategory,
} from '../src/types.ts';

export interface MuteActionRequest {
  roomHandle: string;
  roomId: string | null;
  userId: string | null;
  uniqueId: string;
  nickname: string;
  reason: string;
  category: ModerationViolationCategory;
  durationMinutes: number;
  cooldownSec: number;
  isHost: boolean;
  isModerator: boolean;
  isWhitelisted: boolean;
  isRoomConnected: boolean;
  timestampMs?: number;
}

export interface MuteActionResult {
  actionStatus: ModerationActionStatus;
  actionDetail: string;
  officialApiSupported: boolean;
  notifierSent: boolean;
  appliedMuteUntil: string | null;
  cooldownUntil: string | null;
}

export interface ModerationActionExecutor {
  readonly supportsOfficialMute: boolean;
  muteUser(req: {
    roomHandle: string;
    roomId: string | null;
    userId: string | null;
    uniqueId: string;
    durationMinutes: number;
    reason: string;
    category: ModerationViolationCategory;
  }): Promise<{ ok: boolean; detail: string }>;
}

function getSafeModerationProviderUrl(): string | null {
  const raw = (process.env.TIKTOK_MODERATION_API_URL || '').trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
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
    return u.toString();
  } catch {
    return null;
  }
}

/**
 * Reports REAL TikTok moderation API capabilities honestly.
 * TikTok Login Kit OAuth v2 (user.info.*) and tiktok-live-connector do NOT provide
 * LIVE chat mute/timeout/ban permissions. Never claims unsupported permissions exist.
 */
export function getModerationCapabilities(executor?: ModerationActionExecutor | null): ModerationCapabilityStatus {
  const providerUrl = getSafeModerationProviderUrl();
  const providerKey = Boolean((process.env.TIKTOK_MODERATION_API_KEY || '').trim());
  const providerConfigured = Boolean(providerUrl && providerKey);
  const officialMuteSupported = Boolean(executor?.supportsOfficialMute || providerConfigured);

  return {
    officialMuteSupported,
    officialProviderConfigured: providerConfigured,
    geminiServerKeyAvailable: Boolean((process.env.GEMINI_API_KEY || '').trim()),
    note: officialMuteSupported
      ? 'Yetkili moderasyon API sağlayıcısı yapılandırıldı; susturma işlemleri gerçek API yanıtıyla doğrulanır.'
      : 'TikTok’un resmî Login Kit API’si canlı yayında kullanıcı susturma/ban yetkisi vermez. Otomatik ceza uygulanmış gibi gösterilmez; ihlaller moderatöre bildirim olarak iletilir.',
  };
}

class ConfiguredHttpModerationExecutor implements ModerationActionExecutor {
  public get supportsOfficialMute(): boolean {
    return Boolean(getSafeModerationProviderUrl() && (process.env.TIKTOK_MODERATION_API_KEY || '').trim());
  }

  public async muteUser(req: {
    roomHandle: string;
    roomId: string | null;
    userId: string | null;
    uniqueId: string;
    durationMinutes: number;
    reason: string;
    category: ModerationViolationCategory;
  }): Promise<{ ok: boolean; detail: string }> {
    const endpoint = getSafeModerationProviderUrl();
    const apiKey = (process.env.TIKTOK_MODERATION_API_KEY || '').trim();
    if (!endpoint || !apiKey) {
      return {
        ok: false,
        detail: 'TikTok resmî API susturma yetkisi tanımlı değil.',
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const resp = await fetch(endpoint, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          action: 'mute',
          roomHandle: req.roomHandle,
          roomId: req.roomId,
          userId: req.userId,
          uniqueId: req.uniqueId,
          durationSeconds: Math.max(60, Math.round(req.durationMinutes * 60)),
          reason: req.reason,
          category: req.category,
        }),
      });

      if (!resp.ok) {
        return {
          ok: false,
          detail: `Moderasyon API isteği reddedildi (HTTP ${resp.status}). Moderatöre bildirim gönderildi.`,
        };
      }

      const body = (await resp.json().catch(() => null)) as { ok?: boolean; message?: string } | null;
      if (body && body.ok === false) {
        return {
          ok: false,
          detail: body.message || 'Moderasyon API susturma işlemini doğrulamadı.',
        };
      }

      return {
        ok: true,
        detail: `Yetkili moderasyon API üzerinden ${req.durationMinutes} dk susturma uygulandı.`,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Bağlantı hatası';
      return {
        ok: false,
        detail: `Moderasyon API hatası (${msg.slice(0, 120)}). Moderatöre bildirim gönderildi.`,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

export class ModerationActionManager {
  private readonly cooldowns = new Map<string, number>();
  private readonly aliasToKey = new Map<string, string>();
  private readonly inFlight = new Set<string>();
  private readonly executor: ModerationActionExecutor;
  private readonly maxTrackedCooldowns = 3000;

  constructor(executor?: ModerationActionExecutor) {
    this.executor = executor || new ConfiguredHttpModerationExecutor();
  }

  public getCapabilities(): ModerationCapabilityStatus {
    return getModerationCapabilities(this.executor);
  }

  public getCooldownUntil(
    roomHandle: string,
    uniqueId: string,
    now = Date.now(),
    userId?: string | null
  ): string | null {
    const candidates: string[] = [];
    if (userId) {
      candidates.push(this.makeKey(roomHandle, `uid:${userId}`));
      candidates.push(this.makeKey(roomHandle, userId));
    }
    const handleKey = this.makeKey(roomHandle, uniqueId);
    const mappedKey = this.aliasToKey.get(handleKey);
    if (mappedKey) candidates.push(mappedKey);
    candidates.push(handleKey);

    for (const key of candidates) {
      const until = this.cooldowns.get(key);
      if (!until) continue;
      if (until <= now) {
        this.cooldowns.delete(key);
        if (mappedKey === key) this.aliasToKey.delete(handleKey);
        continue;
      }
      return new Date(until).toISOString();
    }
    if (mappedKey && !this.cooldowns.has(mappedKey)) {
      this.aliasToKey.delete(handleKey);
    }
    return null;
  }

  public resetRoom(roomHandle: string): void {
    const prefix = `${roomHandle.toLowerCase().replace(/^@/, '')}::`;
    for (const key of this.cooldowns.keys()) {
      if (key.startsWith(prefix)) this.cooldowns.delete(key);
    }
    for (const key of this.aliasToKey.keys()) {
      if (key.startsWith(prefix)) this.aliasToKey.delete(key);
    }
    for (const key of this.inFlight) {
      if (key.startsWith(prefix)) this.inFlight.delete(key);
    }
  }

  public clearAll(): void {
    this.cooldowns.clear();
    this.aliasToKey.clear();
    this.inFlight.clear();
  }

  public async executeMute(req: MuteActionRequest, autoPunishEnabled: boolean): Promise<MuteActionResult> {
    const now = typeof req.timestampMs === 'number' && Number.isFinite(req.timestampMs)
      ? req.timestampMs
      : Date.now();
    const durationMinutes = Math.max(1, Math.min(60, Math.round(req.durationMinutes || 5)));
    const cooldownMs = Math.max(30, Math.min(3600, Math.round(req.cooldownSec || 300))) * 1000;
    const handleKey = this.makeKey(req.roomHandle, req.uniqueId);
    const key = req.userId ? this.makeKey(req.roomHandle, `uid:${req.userId}`) : handleKey;
    const caps = this.getCapabilities();

    // 1. Strict exemption guard: hosts, moderators, and whitelisted users are NEVER punished
    if (req.isHost || req.isModerator || req.isWhitelisted) {
      return {
        actionStatus: 'skipped_exempt',
        actionDetail: req.isHost
          ? 'Yayıncı koruması aktif — ceza uygulanmadı.'
          : req.isModerator
          ? 'Moderatör koruması aktif — ceza uygulanmadı.'
          : 'Beyaz liste kullanıcısı — ceza uygulanmadı.',
        officialApiSupported: caps.officialMuteSupported,
        notifierSent: false,
        appliedMuteUntil: null,
        cooldownUntil: null,
      };
    }

    // 2. Safe state guard when live room connection is disconnected
    if (!req.isRoomConnected) {
      return {
        actionStatus: 'disconnected_safe',
        actionDetail: 'Yayın bağlantısı kesik — güvenli modda uzaktan ceza uygulanmadı; kayıt oluşturuldu.',
        officialApiSupported: caps.officialMuteSupported,
        notifierSent: true,
        appliedMuteUntil: null,
        cooldownUntil: null,
      };
    }

    // 3. Duplicate punishment & concurrent request guard (matches either userId or uniqueId alias)
    const mappedAliasKey = this.aliasToKey.get(handleKey);
    const existingUntil = Math.max(
      this.cooldowns.get(key) ?? 0,
      this.cooldowns.get(handleKey) ?? 0,
      mappedAliasKey ? (this.cooldowns.get(mappedAliasKey) ?? 0) : 0
    );
    const isBusy =
      this.inFlight.has(key) ||
      this.inFlight.has(handleKey) ||
      Boolean(mappedAliasKey && this.inFlight.has(mappedAliasKey));

    if (existingUntil > now || isBusy) {
      return {
        actionStatus: 'skipped_duplicate',
        actionDetail: `Bu kullanıcı için tekrar ceza engellendi (bekleme süresi aktif).`,
        officialApiSupported: caps.officialMuteSupported,
        notifierSent: false,
        appliedMuteUntil: null,
        cooldownUntil: existingUntil > now ? new Date(existingUntil).toISOString() : null,
      };
    }

    // 4. Alert-only mode when automatic punishment is switched off
    if (!autoPunishEnabled) {
      this.recordCooldown(key, now + cooldownMs, now, handleKey);
      return {
        actionStatus: 'alert_only',
        actionDetail: `Otomatik susturma kapalı — ${durationMinutes} dk susturma önerisi moderatöre bildirildi.`,
        officialApiSupported: caps.officialMuteSupported,
        notifierSent: true,
        appliedMuteUntil: null,
        cooldownUntil: new Date(now + cooldownMs).toISOString(),
      };
    }

    // 5. Honest TikTok API permission check — NEVER fake success!
    if (!caps.officialMuteSupported) {
      this.recordCooldown(key, now + cooldownMs, now, handleKey);
      return {
        actionStatus: 'unsupported_no_api_permission',
        actionDetail: `TikTok resmî API susturma yetkisi bulunmuyor — ${durationMinutes} dk susturma uygulanamadı, moderatöre bildirim gönderildi.`,
        officialApiSupported: false,
        notifierSent: true,
        appliedMuteUntil: null,
        cooldownUntil: new Date(now + cooldownMs).toISOString(),
      };
    }

    // 6. Execute verified authorized provider mute request with in-flight deduplication
    this.inFlight.add(key);
    try {
      const outcome = await this.executor.muteUser({
        roomHandle: req.roomHandle,
        roomId: req.roomId,
        userId: req.userId,
        uniqueId: req.uniqueId,
        durationMinutes,
        reason: req.reason,
        category: req.category,
      });

      this.recordCooldown(key, now + cooldownMs, now, handleKey);

      if (outcome.ok) {
        return {
          actionStatus: 'applied',
          actionDetail: outcome.detail || `${durationMinutes} dk susturma uygulandı.`,
          officialApiSupported: true,
          notifierSent: true,
          appliedMuteUntil: new Date(now + durationMinutes * 60_000).toISOString(),
          cooldownUntil: new Date(now + cooldownMs).toISOString(),
        };
      }

      return {
        actionStatus: 'failed',
        actionDetail: outcome.detail || 'Susturma API isteği başarısız oldu; moderatöre bildirim gönderildi.',
        officialApiSupported: true,
        notifierSent: true,
        appliedMuteUntil: null,
        cooldownUntil: new Date(now + cooldownMs).toISOString(),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Bilinmeyen hata';
      this.recordCooldown(key, now + cooldownMs, now, handleKey);
      return {
        actionStatus: 'failed',
        actionDetail: `Susturma işlemi hata verdi (${msg.slice(0, 120)}); moderatöre bildirim gönderildi.`,
        officialApiSupported: true,
        notifierSent: true,
        appliedMuteUntil: null,
        cooldownUntil: new Date(now + cooldownMs).toISOString(),
      };
    } finally {
      this.inFlight.delete(key);
    }
  }

  private makeKey(roomHandle: string, identity: string): string {
    return `${roomHandle.toLowerCase().replace(/^@/, '')}::${identity.toLowerCase().replace(/^@/, '')}`;
  }

  private recordCooldown(key: string, untilMs: number, now: number, aliasKey?: string): void {
    this.cooldowns.delete(key);
    this.cooldowns.set(key, untilMs);
    if (aliasKey && aliasKey !== key) {
      this.aliasToKey.set(aliasKey, key);
    }
    if (this.cooldowns.size > this.maxTrackedCooldowns) {
      for (const [k, exp] of this.cooldowns) {
        if (exp <= now || this.cooldowns.size > this.maxTrackedCooldowns) {
          this.cooldowns.delete(k);
        }
        if (this.cooldowns.size <= this.maxTrackedCooldowns) break;
      }
    }
    if (this.aliasToKey.size > this.maxTrackedCooldowns) {
      for (const [alias, target] of this.aliasToKey) {
        if (!this.cooldowns.has(target)) {
          this.aliasToKey.delete(alias);
        }
      }
    }
  }
}

export const sharedModerationActions = new ModerationActionManager();
