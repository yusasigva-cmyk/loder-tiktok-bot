import crypto from 'node:crypto';
import type {
  ModerationActionRecord,
  ModerationActionStatus,
  ModerationCapabilityStatus,
  ModerationSettings,
  ModerationSeverity,
  ModerationStats,
  ModerationUserHistorySummary,
  ModerationViolationCategory,
  SpamViolationRecord,
} from '../src/types.ts';
import {
  ModerationActionManager,
  sharedModerationActions,
} from './moderationActions.ts';
import {
  getModerationAggregateFromLogs,
  listUserViolationHistory,
  recordModerationLog,
} from './moderationLogs.ts';
import {
  getModerationSettings,
  normalizeModerationHandle,
} from './moderationSettings.ts';
import {
  normalizeChatText,
  recordSpamViolation,
  SpamDetector,
} from './spamDetector.ts';

export interface ModerationMessageInput {
  roomHandle: string;
  roomId?: string | null;
  userId?: string | null;
  uniqueId: string;
  nickname: string;
  messageId?: string | null;
  text: string;
  isHost: boolean;
  isModerator: boolean;
  timestampMs?: number;
}

export interface ModerationEvaluationResult {
  flagged: boolean;
  exempt: boolean;
  category: ModerationViolationCategory | null;
  severity: ModerationSeverity | null;
  reason: string | null;
  actionStatus: ModerationActionStatus;
  spamViolation: SpamViolationRecord | null;
  logEntry: ModerationActionRecord | null;
}

interface ContentMatch {
  category: ModerationViolationCategory;
  severity: ModerationSeverity;
  reason: string;
  confidence: number;
}

// Turkish-aware obfuscation normalizer (leetspeak, zero-width, repeated letters, dotted chars)
function normalizeForContentScan(raw: string): string {
  const base = (raw || '')
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\u2060\uFEFF\uFE0E\uFE0F]/g, '')
    .toLocaleLowerCase('tr-TR');

  const unleet = base
    .replace(/0/g, 'o')
    .replace(/1/g, 'i')
    .replace(/3/g, 'e')
    .replace(/4/g, 'a')
    .replace(/5/g, 's')
    .replace(/@/g, 'a')
    .replace(/\$/g, 's')
    .replace(/ı/g, 'i');

  // Collapse dotted/separated single letters (e.g. "a.m.k" or "o r o s p u") -> compact word tokens
  const punctuationToSpace = unleet
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Collapse 3+ repeated letters (e.g. "siiik" -> "siik")
  return punctuationToSpace.replace(/(.)\1{2,}/gu, '$1$1');
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasWordMatch(haystack: string, needle: string): boolean {
  if (!haystack || !needle) return false;
  const escaped = escapeRegex(needle);
  const re = new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, 'iu');
  return re.test(haystack);
}

// Starter Turkish profanity & severe slur patterns (word-boundary safe, minimal false positives)
const TURKISH_PROFANITY_TERMS: string[] = [
  'amk',
  'aq',
  'amq',
  'mk',
  'oç',
  'oc',
  'orospu',
  'orspu',
  'oruspu',
  'piç',
  'pic',
  'sikeyim',
  'sikerim',
  'siktir',
  'siktiğim',
  'siktigim',
  'sikiş',
  'sikis',
  'yarrak',
  'yarak',
  'göt',
  'gotveren',
  'götveren',
  'pezevenk',
  'kahpe',
  'kaltak',
  'ibne',
  'puşt',
  'pust',
  'şerefsiz',
  'serefsiz',
  'gerizekalı',
  'gerizekali',
  'aptal',
  'salak',
  'mal',
  'amına',
  'amina',
  'ananı',
  'anani',
  'bacını',
  'bacini',
];

const TURKISH_HARASSMENT_PATTERNS: RegExp[] = [
  /\b(?:geber|kendini\s*öldür|intihar\s*et|öl\s*artık)\b/iu,
  /\b(?:seni\s*(?:bulurum|döverim|öldürürüm|keserim|bitiririm))\b/iu,
  /\b(?:adresini\s*ver|evini\s*biliyorum|annen\s*baban)\b/iu,
  /\b(?:kys|kill\s*yourself|go\s*die)\b/i,
];

const SUSPICIOUS_URL_PATTERNS: RegExp[] = [
  /\bhttps?:\/\/\S+/i,
  /\bwww\.[a-z0-9-]+\.[a-z]{2,}\b/i,
  /\b(?:bit\.ly|tinyurl\.com|cutt\.ly|rb\.gy|t\.me|discord\.gg|wa\.me|goo\.gl|is\.gd|shorturl\.at)\/\S*/i,
  /\b[a-z0-9-]{3,}\s*(?:\[\.\]|\(\.\)|\.)\s*(?:com|net|org|xyz|top|site|shop|club|vip|online|info|bet|link|click|gg)\b/i,
];

const ADVERTISING_PATTERNS: RegExp[] = [
  /\b(?:bedava|ücretsiz|ucretsiz)\s+(?:takipçi|takipci|jeton|coin|elmas|beğeni|begeni|izlenme|para)\b/iu,
  /\b(?:jeton|takipçi|takipci|elmas|beğeni|begeni)\s+(?:hilesi|kasma|satışı|satisi|panel|paket)\b/iu,
  /\b(?:deneme\s*bonusu|yasa\s*dışı\s*bahis|canlı\s*bahis|kumar|casino|slot\s*oyna|kripto\s*kazan)\b/iu,
  /\b(?:dm\s*gel(?:in)?|bio\s*(?:daki|da)\s*link|link\s*(?:bio|profil)(?:da|de)?|telegram\s*(?:kanalım|link|grubu)|whatsapp\s*(?:hattı|yaz))\b/iu,
  /\b(?:iban|papara)\s*(?:no|at|gönder|gonder)?\b/iu,
  /\b(?:hesap\s*satılık|ucuz\s*uc|vp\s*satış|promo\s*kod)\b/iu,
];

export function detectContentViolation(
  rawText: string,
  settings: Pick<ModerationSettings, 'profanityEnabled' | 'linkAdEnabled' | 'bannedWords'>
): ContentMatch | null {
  const originalLower = (rawText || '').normalize('NFKC').toLocaleLowerCase('tr-TR');
  const folded = normalizeForContentScan(rawText);
  // Also build a compact version for obfuscated single-letter spacing like "a m k" or "s.i.k.t.i.r"
  const compactTokens = originalLower
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '')
    .replace(/([a-zçğıöşü])[\s._\-*]+(?=[a-zçğıöşü](?:[\s._\-*]|$))/gi, '$1');

  // 1. User-configured banned words (always highest custom priority)
  if (settings.bannedWords.length > 0) {
    for (const rawWord of settings.bannedWords) {
      const normalizedWord = normalizeForContentScan(rawWord);
      if (!normalizedWord) continue;
      if (hasWordMatch(folded, normalizedWord) || hasWordMatch(originalLower, rawWord)) {
        return {
          category: 'blacklisted_word',
          severity: 'high',
          reason: `Yasaklı kelime tespit edildi: "${rawWord}"`,
          confidence: 0.99,
        };
      }
    }
  }

  // 2. Suspicious links & scam/advertising detection
  if (settings.linkAdEnabled) {
    for (const re of SUSPICIOUS_URL_PATTERNS) {
      if (re.test(rawText)) {
        const isShortenerOrTelegram = /(bit\.ly|tinyurl|t\.me|discord\.gg|wa\.me|xyz|top|bet|click|cutt\.ly|rb\.gy)/i.test(rawText);
        return {
          category: 'scam_link',
          severity: isShortenerOrTelegram ? 'critical' : 'high',
          reason: isShortenerOrTelegram
            ? 'Şüpheli kısaltılmış/yönlendirme bağlantısı tespit edildi'
            : 'Canlı sohbette harici bağlantı tespit edildi',
          confidence: 0.95,
        };
      }
    }

    for (const re of ADVERTISING_PATTERNS) {
      if (re.test(originalLower) || re.test(folded)) {
        return {
          category: 'advertising',
          severity: 'medium',
          reason: 'Reklam, tanıtım veya dolandırıcılık amaçlı ifade tespit edildi',
          confidence: 0.88,
        };
      }
    }
  }

  // 3. Harassment / threats & Turkish profanity detection
  if (settings.profanityEnabled) {
    for (const re of TURKISH_HARASSMENT_PATTERNS) {
      if (re.test(originalLower) || re.test(folded)) {
        return {
          category: 'harassment',
          severity: 'critical',
          reason: 'Taciz, tehdit veya ağır hakaret içeriği tespit edildi',
          confidence: 0.93,
        };
      }
    }

    for (const term of TURKISH_PROFANITY_TERMS) {
      const normalizedTerm = term.replace(/ı/g, 'i');
      // Avoid flagging very short ambiguous terms like "oc" inside words (hasWordMatch guards boundaries)
      if (
        hasWordMatch(folded, normalizedTerm) ||
        hasWordMatch(originalLower, term) ||
        (term.length >= 3 && hasWordMatch(compactTokens, term))
      ) {
        return {
          category: 'profanity',
          severity: term.length <= 3 ? 'medium' : 'high',
          reason: 'Küfür veya hakaret içeriği tespit edildi',
          confidence: 0.91,
        };
      }
    }
  }

  return null;
}

export interface ModerationEngineOptions {
  settingsProvider?: () => ModerationSettings;
  actionManager?: ModerationActionManager;
  spamDetector?: SpamDetector;
  persistLogs?: boolean;
}

export class ModerationEngine {
  private readonly settingsProvider: () => ModerationSettings;
  private readonly actionManager: ModerationActionManager;
  private readonly spamDetector: SpamDetector;
  private readonly persistLogs: boolean;

  private readonly roomConnected = new Map<string, boolean>();
  private totalEvaluatedMessages = 0;
  private exemptSkippedCount = 0;
  private readonly seenMessageIds = new Set<string>();
  private readonly maxSeenIds = 1500;
  private readonly localLogs: ModerationActionRecord[] = [];
  private readonly maxLocalLogs = 200;

  constructor(options: ModerationEngineOptions = {}) {
    this.settingsProvider = options.settingsProvider || getModerationSettings;
    this.actionManager = options.actionManager || sharedModerationActions;
    this.spamDetector =
      options.spamDetector ||
      new SpamDetector({
        threshold: 3,
        windowMs: 5000,
        maxIntervening: 1,
        cooldownMs: 10_000,
        maxUsers: 2500,
      });
    this.persistLogs = options.persistLogs ?? true;
    this.syncSpamDetectorOptions();
  }

  public syncSpamDetectorOptions(): void {
    const settings = this.settingsProvider();
    this.spamDetector.updateOptions({
      threshold: settings.spamThreshold,
      windowMs: settings.spamWindowMs,
      maxIntervening: settings.spamMaxIntervening,
    });
  }

  public setRoomConnectionState(roomHandle: string, connected: boolean): void {
    const key = normalizeModerationHandle(roomHandle);
    if (!key) return;
    const prev = this.roomConnected.get(key);
    this.roomConnected.set(key, connected);

    // Safe state transition on disconnect: clear transient repeat buffers
    if (prev && !connected) {
      this.spamDetector.resetRoom(key);
    }
  }

  public isRoomConnected(roomHandle: string): boolean {
    const key = normalizeModerationHandle(roomHandle);
    return Boolean(this.roomConnected.get(key));
  }

  public resetRoom(roomHandle: string): void {
    const key = normalizeModerationHandle(roomHandle);
    if (!key) return;
    this.spamDetector.resetRoom(key);
    this.actionManager.resetRoom(key);
  }

  public getCapabilities(): ModerationCapabilityStatus {
    return this.actionManager.getCapabilities();
  }

  public getCooldownUntil(roomHandle: string, uniqueId: string): string | null {
    return this.actionManager.getCooldownUntil(roomHandle, uniqueId);
  }

  public getUserHistory(handle?: string, limit = 60): ModerationUserHistorySummary[] {
    return listUserViolationHistory(handle, limit, (h, u) => this.actionManager.getCooldownUntil(h, u));
  }

  public getStats(handle?: string): ModerationStats {
    const agg = this.persistLogs
      ? getModerationAggregateFromLogs(handle)
      : this.computeLocalAggregate(handle);

    const connectedRooms: string[] = [];
    for (const [room, isConn] of this.roomConnected) {
      if (isConn) connectedRooms.push(room);
    }

    const cleanHandle = handle ? normalizeModerationHandle(handle) : '';
    const safeModeActive = cleanHandle
      ? !this.roomConnected.get(cleanHandle)
      : connectedRooms.length === 0;

    return {
      totalEvaluatedMessages: this.totalEvaluatedMessages,
      totalViolations: agg.totalViolations,
      byCategory: agg.byCategory,
      byActionStatus: agg.byActionStatus,
      appliedCount: agg.appliedCount,
      unsupportedCount: agg.unsupportedCount,
      failedCount: agg.failedCount,
      alertOnlyCount: agg.alertOnlyCount,
      exemptSkippedCount: this.exemptSkippedCount + agg.exemptSkippedCount,
      duplicateSkippedCount: agg.duplicateSkippedCount,
      safeModeActive,
      connectedRooms,
      trackedUsers: this.spamDetector.getTrackedUserCount(),
    };
  }

  public async evaluateMessage(input: ModerationMessageInput): Promise<ModerationEvaluationResult> {
    const settings = this.settingsProvider();
    this.syncSpamDetectorOptions();

    const roomKey = normalizeModerationHandle(input.roomHandle);
    const cleanUniqueId = normalizeModerationHandle(input.uniqueId) || input.uniqueId.trim().slice(0, 60);
    const now = typeof input.timestampMs === 'number' && Number.isFinite(input.timestampMs)
      ? input.timestampMs
      : Date.now();

    // Prevent evaluating the exact same messageId more than once
    if (input.messageId) {
      const dedupeKey = `${roomKey}::${input.messageId}`;
      if (this.seenMessageIds.has(dedupeKey)) {
        return {
          flagged: false,
          exempt: false,
          category: null,
          severity: null,
          reason: null,
          actionStatus: 'skipped_duplicate',
          spamViolation: null,
          logEntry: null,
        };
      }
      this.seenMessageIds.add(dedupeKey);
      if (this.seenMessageIds.size > this.maxSeenIds) {
        const oldest = this.seenMessageIds.values().next().value;
        if (oldest) this.seenMessageIds.delete(oldest);
      }
    }

    this.totalEvaluatedMessages += 1;

    if (!settings.enabled) {
      return {
        flagged: false,
        exempt: false,
        category: null,
        severity: null,
        reason: null,
        actionStatus: 'skipped_disabled',
        spamViolation: null,
        logEntry: null,
      };
    }

    const whitelistSet = new Set(settings.whitelistUsers.map(normalizeModerationHandle));
    const blacklistSet = new Set(settings.blacklistUsers.map(normalizeModerationHandle));
    const isWhitelisted = whitelistSet.has(cleanUniqueId);
    const isBlacklisted = blacklistSet.has(cleanUniqueId);

    // Protect host, moderators, and whitelisted users unconditionally
    if (input.isHost || input.isModerator || isWhitelisted) {
      this.exemptSkippedCount += 1;
      return {
        flagged: false,
        exempt: true,
        category: null,
        severity: null,
        reason: null,
        actionStatus: 'skipped_exempt',
        spamViolation: null,
        logEntry: null,
      };
    }

    let match: ContentMatch | null = null;
    let spamViolation: SpamViolationRecord | null = null;
    let repeatCount: number | null = null;
    const normalizedText = normalizeChatText(input.text);

    // 1. Blacklisted user check
    if (isBlacklisted) {
      match = {
        category: 'blacklisted_user',
        severity: 'high',
        reason: 'Kara listedeki kullanıcı mesaj gönderdi',
        confidence: 1,
      };
    }

    // 2. Spam detection (always runs if spamEnabled so streaks remain accurate)
    if (settings.spamEnabled) {
      const spamRes = this.spamDetector.check({
        roomHandle: roomKey,
        roomId: input.roomId ?? null,
        userId: input.userId ?? null,
        uniqueId: input.uniqueId,
        nickname: input.nickname,
        text: input.text,
        isHost: input.isHost,
        isModerator: input.isModerator,
        isWhitelisted,
        timestampMs: now,
      });

      if (spamRes.isSpam && spamRes.violation) {
        spamViolation = spamRes.violation;
        repeatCount = spamRes.repeatCount;
        if (!match) {
          match = {
            category: 'spam',
            severity: spamRes.repeatCount >= settings.spamThreshold + 2 ? 'high' : 'medium',
            reason: `${Math.round(settings.spamWindowMs / 1000)} sn içinde ${spamRes.repeatCount} tekrarlı benzer mesaj (maks. ${settings.spamMaxIntervening} ara mesaj)`,
            confidence: 0.96,
          };
        }
      }
    }

    // 3. Deterministic banned words / profanity / harassment / suspicious links & ads
    if (!match) {
      match = detectContentViolation(input.text, settings);
    }

    if (!match) {
      return {
        flagged: false,
        exempt: false,
        category: null,
        severity: null,
        reason: null,
        actionStatus: 'alert_only',
        spamViolation: null,
        logEntry: null,
      };
    }

    // 4. Execute honest punishment / safe-disconnect / duplicate-guard action
    const isConnected = this.roomConnected.has(roomKey)
      ? Boolean(this.roomConnected.get(roomKey))
      : true;

    const actionResult = await this.actionManager.executeMute(
      {
        roomHandle: roomKey,
        roomId: input.roomId ?? null,
        userId: input.userId ?? null,
        uniqueId: cleanUniqueId,
        nickname: (input.nickname || input.uniqueId).slice(0, 80),
        reason: match.reason,
        category: match.category,
        durationMinutes: settings.muteDurationMinutes,
        cooldownSec: settings.punishmentCooldownSec,
        isHost: input.isHost,
        isModerator: input.isModerator,
        isWhitelisted,
        isRoomConnected: isConnected,
        timestampMs: now,
      },
      settings.autoPunishEnabled
    );

    const logEntry: ModerationActionRecord = {
      id: `mod_${now}_${crypto.randomBytes(3).toString('hex')}`,
      handle: roomKey,
      roomId: input.roomId ?? null,
      userId: input.userId ?? null,
      uniqueId: input.uniqueId.replace(/^@/, '').slice(0, 60),
      nickname: (input.nickname || input.uniqueId).slice(0, 80),
      messageId: input.messageId ?? null,
      messageText: input.text.slice(0, 400),
      normalizedText: normalizedText.slice(0, 400),
      category: match.category,
      severity: match.severity,
      reason: match.reason,
      confidence: match.confidence,
      repeatCount,
      targetAction: 'mute',
      muteDurationMinutes: settings.muteDurationMinutes,
      actionStatus: actionResult.actionStatus,
      actionDetail: actionResult.actionDetail,
      officialApiSupported: actionResult.officialApiSupported,
      notifierSent: actionResult.notifierSent,
      detectedAt: new Date(now).toISOString(),
    };

    this.localLogs.unshift(logEntry);
    if (this.localLogs.length > this.maxLocalLogs) {
      this.localLogs.length = this.maxLocalLogs;
    }

    if (this.persistLogs) {
      recordModerationLog(logEntry);
      if (spamViolation) {
        recordSpamViolation(spamViolation);
      }
    }

    return {
      flagged: true,
      exempt: false,
      category: match.category,
      severity: match.severity,
      reason: match.reason,
      actionStatus: actionResult.actionStatus,
      spamViolation,
      logEntry,
    };
  }

  private computeLocalAggregate(handle?: string) {
    const clean = handle ? normalizeModerationHandle(handle) : '';
    const filtered = clean ? this.localLogs.filter((l) => l.handle === clean) : this.localLogs;
    const byCategory: Partial<Record<ModerationViolationCategory, number>> = {};
    const byActionStatus: Partial<Record<ModerationActionStatus, number>> = {};
    for (const l of filtered) {
      byCategory[l.category] = (byCategory[l.category] ?? 0) + 1;
      byActionStatus[l.actionStatus] = (byActionStatus[l.actionStatus] ?? 0) + 1;
    }
    return {
      totalViolations: filtered.length,
      byCategory,
      byActionStatus,
      appliedCount: byActionStatus.applied ?? 0,
      unsupportedCount: byActionStatus.unsupported_no_api_permission ?? 0,
      failedCount: byActionStatus.failed ?? 0,
      alertOnlyCount: byActionStatus.alert_only ?? 0,
      exemptSkippedCount: byActionStatus.skipped_exempt ?? 0,
      duplicateSkippedCount: byActionStatus.skipped_duplicate ?? 0,
    };
  }
}

export const sharedModerationEngine = new ModerationEngine();
