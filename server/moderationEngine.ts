import crypto from 'node:crypto';
import type {
  ModerationActionRecord,
  ModerationActionStatus,
  ModerationAiRuntimeStats,
  ModerationCapabilityStatus,
  ModerationDetectionSource,
  ModerationEscalationStage,
  ModerationSettings,
  ModerationSeverity,
  ModerationStats,
  ModerationTargetAction,
  ModerationUserHistorySummary,
  ModerationViolationCategory,
  SpamViolationRecord,
} from '../src/types.ts';
import {
  GeminiModerationClassifier,
  sharedGeminiModerationClassifier,
} from './geminiModeration.ts';
import {
  ModerationActionManager,
  sharedModerationActions,
} from './moderationActions.ts';
import {
  countUserViolationIncidents,
  getModerationAggregateFromLogs,
  listUserViolationHistory,
  recordModerationLog,
} from './moderationLogs.ts';
import {
  getModerationSettings,
  normalizeModerationHandle,
} from './moderationSettings.ts';
import { publishModerationEvent } from './moderationStream.ts';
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
  allCategories: ModerationViolationCategory[];
  severity: ModerationSeverity | null;
  reason: string | null;
  actionStatus: ModerationActionStatus;
  escalationStage: ModerationEscalationStage | null;
  targetAction: ModerationTargetAction | null;
  violationCount: number;
  source: ModerationDetectionSource;
  aiUsed: boolean;
  aiModel: string | null;
  aiLatencyMs: number | null;
  spamViolation: SpamViolationRecord | null;
  logEntry: ModerationActionRecord | null;
  additionalLogEntries: ModerationActionRecord[];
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

const TURKISH_THREAT_PATTERNS: RegExp[] = [
  /\b(?:geber|kendini\s*öldür|intihar\s*et|öl\s*artık)\b/iu,
  /\b(?:seni\s*(?:bulurum|döverim|öldürürüm|keserim|bitiririm|yakalarım))\b/iu,
  /\b(?:adresini\s*ver|evini\s*biliyorum|çıkışta\s*görüşürüz|sana\s*zarar)\b/iu,
  /\b(?:kys|kill\s*yourself|go\s*die|i\s*will\s*(?:find|kill|hurt)\s*you|watch\s*your\s*back)\b/i,
];

const SCAM_PATTERNS: RegExp[] = [
  /\b(?:iban|papara)\s*(?:no|at|gönder|gonder|yolla)\b/iu,
  /\b(?:şifreni|sifreni|doğrulama\s*kodu|sms\s*kodu|kart\s*bilgi)\b/iu,
  /\b(?:2\s*katını|iki\s*katını|garanti\s*kazanç|sahte\s*çekiliş|hediye\s*çeki\s*kazandınız)\b/iu,
  /\b(?:send\s*\$?\d+.*double|free\s*(?:crypto|coins?|money)\s*dm|verify\s*your\s*account\s*now)\b/i,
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

const SEVERITY_RANK: Record<ModerationSeverity, number> = {
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

const CATEGORY_PRIORITY: Record<ModerationViolationCategory, number> = {
  threat: 9,
  harassment: 8,
  scam_link: 7,
  scam: 6,
  blacklisted_user: 5,
  blacklisted_word: 4,
  profanity: 3,
  spam: 2,
  advertising: 1,
};

function compareMatchesByPriority(a: ContentMatch, b: ContentMatch): number {
  const sevDiff = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
  if (sevDiff !== 0) return sevDiff;
  return CATEGORY_PRIORITY[b.category] - CATEGORY_PRIORITY[a.category];
}

export function detectAllContentViolations(
  rawText: string,
  settings: Pick<ModerationSettings, 'profanityEnabled' | 'linkAdEnabled' | 'bannedWords'>
): ContentMatch[] {
  const originalLower = (rawText || '').normalize('NFKC').toLocaleLowerCase('tr-TR');
  const folded = normalizeForContentScan(rawText);
  const unleetedLower = originalLower
    .replace(/[\u200B-\u200D\u2060\uFEFF\uFE0E\uFE0F]/g, '')
    .replace(/0/g, 'o')
    .replace(/1/g, 'i')
    .replace(/3/g, 'e')
    .replace(/4/g, 'a')
    .replace(/5/g, 's')
    .replace(/@/g, 'a')
    .replace(/\$/g, 's')
    .replace(/ı/g, 'i');
  const compactTokens = unleetedLower.replace(
    /([a-zçğıöşü])[\s._\-*]+(?=[a-zçğıöşü](?:[\s._\-*]|$))/gi,
    '$1'
  );

  const matches: ContentMatch[] = [];
  const seenCategories = new Set<ModerationViolationCategory>();
  const pushOnce = (m: ContentMatch) => {
    if (seenCategories.has(m.category)) return;
    seenCategories.add(m.category);
    matches.push(m);
  };

  // 1. User-configured banned words
  if (settings.bannedWords.length > 0) {
    for (const rawWord of settings.bannedWords) {
      const normalizedWord = normalizeForContentScan(rawWord);
      if (!normalizedWord) continue;
      if (hasWordMatch(folded, normalizedWord) || hasWordMatch(originalLower, rawWord)) {
        pushOnce({
          category: 'blacklisted_word',
          severity: 'high',
          reason: `Yasaklı kelime tespit edildi: "${rawWord}"`,
          confidence: 0.99,
        });
        break;
      }
    }
  }

  // 2. Suspicious links & scam/advertising detection
  if (settings.linkAdEnabled) {
    for (const re of SUSPICIOUS_URL_PATTERNS) {
      if (re.test(rawText)) {
        const isShortenerOrTelegram = /(bit\.ly|tinyurl|t\.me|discord\.gg|wa\.me|xyz|top|bet|click|cutt\.ly|rb\.gy)/i.test(rawText);
        pushOnce({
          category: 'scam_link',
          severity: isShortenerOrTelegram ? 'critical' : 'high',
          reason: isShortenerOrTelegram
            ? 'Şüpheli kısaltılmış/yönlendirme bağlantısı tespit edildi'
            : 'Canlı sohbette harici bağlantı tespit edildi',
          confidence: 0.95,
        });
        break;
      }
    }

    for (const re of SCAM_PATTERNS) {
      if (re.test(originalLower) || re.test(folded)) {
        pushOnce({
          category: 'scam',
          severity: 'high',
          reason: 'Dolandırıcılık veya kimlik/ödeme avı şüphesi tespit edildi',
          confidence: 0.9,
        });
        break;
      }
    }

    for (const re of ADVERTISING_PATTERNS) {
      if (re.test(originalLower) || re.test(folded)) {
        pushOnce({
          category: 'advertising',
          severity: 'medium',
          reason: 'Reklam veya tanıtım amaçlı ifade tespit edildi',
          confidence: 0.88,
        });
        break;
      }
    }
  }

  // 3. Threat / harassment & Turkish profanity detection
  if (settings.profanityEnabled) {
    for (const re of TURKISH_THREAT_PATTERNS) {
      if (re.test(originalLower) || re.test(folded)) {
        const isDoxOrSevere = /(seni\s*(?:bulurum|döverim|öldürürüm|keserim)|adresini|evini|kill\s*yourself|kys)/iu.test(originalLower);
        pushOnce({
          category: isDoxOrSevere ? 'harassment' : 'threat',
          severity: 'critical',
          reason: isDoxOrSevere
            ? 'Taciz, tehdit veya ağır hakaret içeriği tespit edildi'
            : 'Tehdit veya şiddet/zarar çağrısı tespit edildi',
          confidence: 0.93,
        });
        break;
      }
    }

    for (const term of TURKISH_PROFANITY_TERMS) {
      const normalizedTerm = term.replace(/ı/g, 'i');
      if (
        hasWordMatch(folded, normalizedTerm) ||
        hasWordMatch(originalLower, term) ||
        (term.length >= 3 && hasWordMatch(compactTokens, term))
      ) {
        pushOnce({
          category: 'profanity',
          severity: term.length <= 3 ? 'medium' : 'high',
          reason: 'Küfür veya hakaret içeriği tespit edildi',
          confidence: 0.91,
        });
        break;
      }
    }
  }

  return matches.sort(compareMatchesByPriority);
}

export function detectContentViolation(
  rawText: string,
  settings: Pick<ModerationSettings, 'profanityEnabled' | 'linkAdEnabled' | 'bannedWords'>
): ContentMatch | null {
  return detectAllContentViolations(rawText, settings)[0] ?? null;
}

export interface EscalationPlan {
  stage: ModerationEscalationStage;
  targetAction: ModerationTargetAction;
  durationMinutes: number;
}

export function resolveEscalationPlan(
  incidentCount: number,
  settings: Pick<
    ModerationSettings,
    | 'escalationEnabled'
    | 'escalationWarnThreshold'
    | 'escalationShortMuteThreshold'
    | 'escalationShortMuteMinutes'
    | 'escalationLongMuteThreshold'
    | 'escalationLongMuteMinutes'
    | 'escalationBlacklistThreshold'
    | 'muteDurationMinutes'
  >
): EscalationPlan {
  if (!settings.escalationEnabled) {
    return {
      stage: settings.muteDurationMinutes >= 5 ? 'mute_long' : 'mute_short',
      targetAction: 'mute',
      durationMinutes: settings.muteDurationMinutes,
    };
  }

  if (incidentCount >= settings.escalationBlacklistThreshold) {
    return {
      stage: 'suggest_blacklist',
      targetAction: 'suggest_blacklist',
      durationMinutes: 0,
    };
  }
  if (incidentCount >= settings.escalationLongMuteThreshold) {
    return {
      stage: 'mute_long',
      targetAction: 'mute',
      durationMinutes: settings.escalationLongMuteMinutes,
    };
  }
  if (incidentCount >= settings.escalationShortMuteThreshold) {
    return {
      stage: 'mute_short',
      targetAction: 'mute',
      durationMinutes: settings.escalationShortMuteMinutes,
    };
  }
  return {
    stage: 'warn',
    targetAction: 'warn',
    durationMinutes: 0,
  };
}

export interface ModerationEngineOptions {
  settingsProvider?: () => ModerationSettings;
  actionManager?: ModerationActionManager;
  spamDetector?: SpamDetector;
  geminiClassifier?: GeminiModerationClassifier;
  persistLogs?: boolean;
  publishEvents?: boolean;
}

export class ModerationEngine {
  private readonly settingsProvider: () => ModerationSettings;
  private readonly actionManager: ModerationActionManager;
  private readonly spamDetector: SpamDetector;
  private readonly geminiClassifier: GeminiModerationClassifier;
  private readonly persistLogs: boolean;
  private readonly publishEvents: boolean;

  private readonly roomConnected = new Map<string, boolean>();
  private readonly recentRoomMessages = new Map<string, string[]>();
  private totalEvaluatedMessages = 0;
  private exemptSkippedCount = 0;
  private readonly seenMessageIds = new Set<string>();
  private readonly maxSeenIds = 1500;
  private readonly localLogs: ModerationActionRecord[] = [];
  private readonly maxLocalLogs = 200;
  private readonly localIncidentCounts = new Map<string, number>();

  constructor(options: ModerationEngineOptions = {}) {
    this.settingsProvider = options.settingsProvider || getModerationSettings;
    this.actionManager = options.actionManager || sharedModerationActions;
    this.geminiClassifier = options.geminiClassifier || sharedGeminiModerationClassifier;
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
    this.publishEvents = options.publishEvents ?? this.persistLogs;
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

  public getAiStats(): ModerationAiRuntimeStats {
    return this.geminiClassifier.getStats(Boolean(this.settingsProvider().aiClassifierEnabled));
  }

  public setRoomConnectionState(roomHandle: string, connected: boolean): void {
    const key = normalizeModerationHandle(roomHandle);
    if (!key) return;
    const prev = this.roomConnected.get(key);
    this.roomConnected.set(key, connected);

    // Safe state transition on disconnect: clear transient repeat buffers & AI queue
    if (prev && !connected) {
      this.spamDetector.resetRoom(key);
      this.geminiClassifier.resetRoom(key);
      this.recentRoomMessages.delete(key);
    }
    if (this.publishEvents) {
      publishModerationEvent('stats_updated', this.getStats(key), key);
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
    this.geminiClassifier.resetRoom(key);
    this.recentRoomMessages.delete(key);
    if (this.publishEvents) {
      publishModerationEvent('stats_updated', this.getStats(key), key);
      publishModerationEvent('ai_status', this.getAiStats(), key);
    }
  }

  private pushRoomContext(roomKey: string, text: string): string[] {
    let list = this.recentRoomMessages.get(roomKey);
    if (!list) {
      list = [];
      this.recentRoomMessages.set(roomKey, list);
    }
    const prior = [...list];
    const trimmed = text.trim().slice(0, 180);
    if (trimmed) {
      list.push(trimmed);
      if (list.length > 5) list.shift();
    }
    return prior;
  }

  private getNextIncidentCount(roomKey: string, uniqueId: string, userId?: string | null): number {
    const identityKey = `${roomKey}::${userId ? `uid:${userId}` : uniqueId.toLowerCase()}`;
    const currentMem = this.localIncidentCounts.get(identityKey) ?? 0;
    const baseCount = this.persistLogs
      ? Math.max(currentMem, countUserViolationIncidents(roomKey, uniqueId, userId))
      : currentMem;
    const next = baseCount + 1;
    this.localIncidentCounts.set(identityKey, next);
    if (this.localIncidentCounts.size > 4000) {
      const oldest = this.localIncidentCounts.keys().next().value;
      if (oldest) this.localIncidentCounts.delete(oldest);
    }
    return next;
  }

  public getCapabilities(): ModerationCapabilityStatus {
    return this.actionManager.getCapabilities();
  }

  public getCooldownUntil(
    roomHandle: string,
    uniqueId: string,
    userId?: string | null
  ): string | null {
    return this.actionManager.getCooldownUntil(roomHandle, uniqueId, undefined, userId);
  }

  public getUserHistory(
    handle?: string,
    limit = 60,
    roomId?: string
  ): ModerationUserHistorySummary[] {
    return listUserViolationHistory(
      handle,
      limit,
      (h, u, uid) => this.actionManager.getCooldownUntil(h, u, undefined, uid),
      roomId
    );
  }

  public getStats(handle?: string, roomId?: string): ModerationStats {
    const agg = this.persistLogs
      ? getModerationAggregateFromLogs(handle, roomId)
      : this.computeLocalAggregate(handle, roomId);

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
      aiStats: this.getAiStats(),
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
          allCategories: [],
          severity: null,
          reason: null,
          actionStatus: 'skipped_duplicate',
          escalationStage: null,
          targetAction: null,
          violationCount: 0,
          source: 'rules',
          aiUsed: false,
          aiModel: null,
          aiLatencyMs: null,
          spamViolation: null,
          logEntry: null,
          additionalLogEntries: [],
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
        allCategories: [],
        severity: null,
        reason: null,
        actionStatus: 'skipped_disabled',
        escalationStage: null,
        targetAction: null,
        violationCount: 0,
        source: 'rules',
        aiUsed: false,
        aiModel: null,
        aiLatencyMs: null,
        spamViolation: null,
        logEntry: null,
        additionalLogEntries: [],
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
        allCategories: [],
        severity: null,
        reason: null,
        actionStatus: 'skipped_exempt',
        escalationStage: null,
        targetAction: null,
        violationCount: 0,
        source: 'rules',
        aiUsed: false,
        aiModel: null,
        aiLatencyMs: null,
        spamViolation: null,
        logEntry: null,
        additionalLogEntries: [],
      };
    }

    const matches: ContentMatch[] = [];
    const seenCategories = new Set<ModerationViolationCategory>();
    const addMatch = (m: ContentMatch) => {
      if (seenCategories.has(m.category)) return;
      seenCategories.add(m.category);
      matches.push(m);
    };

    let spamViolation: SpamViolationRecord | null = null;
    let repeatCount: number | null = null;
    const normalizedText = normalizeChatText(input.text);

    // 1. Blacklisted user check
    if (isBlacklisted) {
      addMatch({
        category: 'blacklisted_user',
        severity: 'high',
        reason: 'Kara listedeki kullanıcı mesaj gönderdi',
        confidence: 1,
      });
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
        addMatch({
          category: 'spam',
          severity: spamRes.repeatCount >= settings.spamThreshold + 2 ? 'high' : 'medium',
          reason: `${Math.round(settings.spamWindowMs / 1000)} sn içinde ${spamRes.repeatCount} tekrarlı benzer mesaj (maks. ${settings.spamMaxIntervening} ara mesaj)`,
          confidence: 0.96,
        });
      }
    }

    // 3. Collect ALL deterministic content violations (never stop at the first match)
    for (const contentMatch of detectAllContentViolations(input.text, settings)) {
      addMatch(contentMatch);
    }

    // Track recent room messages for Gemini contextual analysis
    const priorContext = this.pushRoomContext(roomKey, input.text);
    const hadRuleMatches = matches.length > 0;
    let aiUsed = false;
    let aiModel: string | null = null;
    let aiLatencyMs: number | null = null;

    // 4. Optional Gemini contextual AI classifier for messages missed by deterministic rules
    if (!hadRuleMatches && settings.aiClassifierEnabled && this.geminiClassifier.isConfigured()) {
      const priorUserViolations = this.persistLogs
        ? countUserViolationIncidents(roomKey, cleanUniqueId, input.userId)
        : this.localIncidentCounts.get(
            `${roomKey}::${input.userId ? `uid:${input.userId}` : cleanUniqueId.toLowerCase()}`
          ) ?? 0;

      const aiOutcome = await this.geminiClassifier.classifyMessage({
        roomHandle: roomKey,
        messageText: input.text,
        recentUserViolations: priorUserViolations,
        recentContextMessages: priorContext,
      });

      if (aiOutcome.ok && !aiOutcome.skipped && aiOutcome.result) {
        aiUsed = true;
        aiModel = aiOutcome.model;
        aiLatencyMs = aiOutcome.latencyMs;
        if (aiOutcome.result.isViolation) {
          for (const v of aiOutcome.result.violations) {
            addMatch({
              category: v.category,
              severity: v.severity,
              reason: v.reason,
              confidence: v.confidence,
            });
          }
        }
      }
      if (this.publishEvents && !aiOutcome.skipped) {
        publishModerationEvent('ai_status', this.getAiStats(), roomKey);
      }
    }

    const detectionSource: ModerationDetectionSource = aiUsed
      ? hadRuleMatches
        ? 'hybrid'
        : 'gemini'
      : 'rules';

    if (matches.length === 0) {
      return {
        flagged: false,
        exempt: false,
        category: null,
        allCategories: [],
        severity: null,
        reason: null,
        actionStatus: 'alert_only',
        escalationStage: null,
        targetAction: null,
        violationCount: 0,
        source: detectionSource,
        aiUsed,
        aiModel,
        aiLatencyMs,
        spamViolation: null,
        logEntry: null,
        additionalLogEntries: [],
      };
    }

    matches.sort(compareMatchesByPriority);
    const primaryMatch = matches[0];
    const allCategories = matches.map((m) => m.category);

    // Count this message as 1 violation incident for graduated escalation
    const incidentCount = this.getNextIncidentCount(roomKey, cleanUniqueId, input.userId);
    const plan = resolveEscalationPlan(incidentCount, settings);
    const isConnected = Boolean(this.roomConnected.get(roomKey));
    const caps = this.actionManager.getCapabilities();

    let actionStatus: ModerationActionStatus;
    let actionDetail: string;
    let officialApiSupported = caps.officialMuteSupported;
    let notifierSent = true;

    if (!isConnected) {
      actionStatus = 'disconnected_safe';
      actionDetail =
        'Yayın bağlantısı kesik — güvenli modda uzaktan ceza uygulanmadı; kayıt oluşturuldu.';
    } else if (plan.targetAction === 'warn') {
      actionStatus = 'alert_only';
      actionDetail = `${incidentCount}. ihlal — Uyarı oluşturuldu (susturma önerilmedi).`;
    } else if (plan.targetAction === 'suggest_blacklist') {
      actionStatus = 'alert_only';
      actionDetail = `${incidentCount}. ihlal — Kara liste önerisi oluşturuldu (otomatik eklenmedi; yönetici onayı bekleniyor).`;
    } else {
      const actionResult = await this.actionManager.executeMute(
        {
          roomHandle: roomKey,
          roomId: input.roomId ?? null,
          userId: input.userId ?? null,
          uniqueId: cleanUniqueId,
          nickname: (input.nickname || input.uniqueId).slice(0, 80),
          reason: primaryMatch.reason,
          category: primaryMatch.category,
          durationMinutes: plan.durationMinutes,
          cooldownSec: settings.punishmentCooldownSec,
          isHost: input.isHost,
          isModerator: input.isModerator,
          isWhitelisted,
          isRoomConnected: isConnected,
          timestampMs: now,
        },
        settings.autoPunishEnabled
      );
      actionStatus = actionResult.actionStatus;
      officialApiSupported = actionResult.officialApiSupported;
      notifierSent = actionResult.notifierSent;
      actionDetail = settings.escalationEnabled
        ? `${incidentCount}. ihlal — ${actionResult.actionDetail}`
        : actionResult.actionDetail;
    }

    const baseMessageId = input.messageId ?? null;
    const detectedAt = new Date(now).toISOString();

    const makeRecord = (
      match: ContentMatch,
      index: number
    ): ModerationActionRecord => {
      const isPrimary = index === 0;
      return {
        id: `mod_${now}_${index}_${crypto.randomBytes(3).toString('hex')}`,
        handle: roomKey,
        roomId: input.roomId ?? null,
        userId: input.userId ?? null,
        uniqueId: input.uniqueId.replace(/^@/, '').slice(0, 60),
        nickname: (input.nickname || input.uniqueId).slice(0, 80),
        messageId: baseMessageId,
        messageText: input.text.slice(0, 400),
        normalizedText: normalizedText.slice(0, 400),
        category: match.category,
        severity: match.severity,
        reason: match.reason,
        confidence: match.confidence,
        repeatCount: match.category === 'spam' ? repeatCount : null,
        targetAction: plan.targetAction,
        muteDurationMinutes: plan.durationMinutes,
        violationCount: incidentCount,
        escalationStage: plan.stage,
        allCategories,
        source: detectionSource,
        aiUsed,
        aiModel,
        aiLatencyMs,
        actionStatus: isPrimary ? actionStatus : 'alert_only',
        actionDetail: isPrimary
          ? actionDetail
          : `Aynı mesajdaki ek ihlal kaydı (ana kategori: ${primaryMatch.category}).`,
        officialApiSupported,
        notifierSent: isPrimary ? notifierSent : false,
        detectedAt,
      };
    };

    const logEntry = makeRecord(primaryMatch, 0);
    const additionalLogEntries = matches.slice(1).map((m, i) => makeRecord(m, i + 1));
    const allRecords = [logEntry, ...additionalLogEntries];

    for (const rec of allRecords) {
      this.localLogs.unshift(rec);
    }
    if (this.localLogs.length > this.maxLocalLogs) {
      this.localLogs.length = this.maxLocalLogs;
    }

    if (this.persistLogs) {
      for (const rec of allRecords) {
        recordModerationLog(rec);
      }
      if (spamViolation) {
        recordSpamViolation(spamViolation);
      }
    }

    if (this.publishEvents) {
      for (const rec of allRecords) {
        publishModerationEvent('violation', rec, roomKey);
      }
      publishModerationEvent('stats_updated', this.getStats(roomKey), roomKey);
    }

    return {
      flagged: true,
      exempt: false,
      category: primaryMatch.category,
      allCategories,
      severity: primaryMatch.severity,
      reason: primaryMatch.reason,
      actionStatus,
      escalationStage: plan.stage,
      targetAction: plan.targetAction,
      violationCount: incidentCount,
      source: detectionSource,
      aiUsed,
      aiModel,
      aiLatencyMs,
      spamViolation,
      logEntry,
      additionalLogEntries,
    };
  }

  private computeLocalAggregate(handle?: string, roomId?: string) {
    const clean = handle ? normalizeModerationHandle(handle) : '';
    const cleanRoomId = roomId ? roomId.trim() : '';
    const filtered = this.localLogs.filter((l) => {
      if (clean && l.handle !== clean) return false;
      if (cleanRoomId && l.roomId !== cleanRoomId) return false;
      return true;
    });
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
