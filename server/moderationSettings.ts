import fs from 'node:fs';
import { createRequire } from 'node:module';
import type { ModerationSettings } from '../src/types.ts';
import { DATA_ROOT, DB_PATH } from './recorderDb.ts';

const require = createRequire(import.meta.url);

interface SqliteStatement {
  run: (...params: unknown[]) => { changes?: number | bigint };
  get: (...params: unknown[]) => Record<string, unknown> | undefined;
}

interface SqliteDatabase {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatement;
}

const SETTINGS_ROW_ID = 'default';
const MAX_LIST_ITEMS = 200;
const MAX_WORD_LENGTH = 60;

export function createDefaultModerationSettings(): ModerationSettings {
  return {
    enabled: true,
    spamEnabled: true,
    spamThreshold: 3,
    spamWindowMs: 5000,
    spamMaxIntervening: 1,
    profanityEnabled: true,
    linkAdEnabled: true,
    autoPunishEnabled: true,
    muteDurationMinutes: 5,
    punishmentCooldownSec: 300,
    escalationEnabled: true,
    escalationWarnThreshold: 1,
    escalationShortMuteThreshold: 2,
    escalationShortMuteMinutes: 1,
    escalationLongMuteThreshold: 3,
    escalationLongMuteMinutes: 5,
    escalationBlacklistThreshold: 5,
    aiClassifierEnabled: false,
    bannedWords: [],
    whitelistUsers: [],
    blacklistUsers: [],
    appModerators: [],
    updatedAt: new Date().toISOString(),
  };
}

function clampInt(val: unknown, fallback: number, min: number, max: number): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

export function normalizeModerationHandle(raw: string): string {
  return raw
    .trim()
    .replace(/^@+/, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '')
    .slice(0, 60);
}

function normalizeHandleList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const clean = normalizeModerationHandle(item);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= MAX_LIST_ITEMS) break;
  }
  return out;
}

function normalizeWordList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const clean = item.normalize('NFKC').trim().toLocaleLowerCase('tr-TR').slice(0, MAX_WORD_LENGTH);
    if (!clean || clean.length < 2 || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= MAX_LIST_ITEMS) break;
  }
  return out;
}

function sanitizeSettings(raw: Partial<ModerationSettings>, base: ModerationSettings): ModerationSettings {
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : base.enabled,
    spamEnabled: typeof raw.spamEnabled === 'boolean' ? raw.spamEnabled : base.spamEnabled,
    spamThreshold: clampInt(raw.spamThreshold, base.spamThreshold, 2, 10),
    spamWindowMs: clampInt(raw.spamWindowMs, base.spamWindowMs, 1000, 30_000),
    spamMaxIntervening: clampInt(raw.spamMaxIntervening, base.spamMaxIntervening, 0, 3),
    profanityEnabled: typeof raw.profanityEnabled === 'boolean' ? raw.profanityEnabled : base.profanityEnabled,
    linkAdEnabled: typeof raw.linkAdEnabled === 'boolean' ? raw.linkAdEnabled : base.linkAdEnabled,
    autoPunishEnabled: typeof raw.autoPunishEnabled === 'boolean' ? raw.autoPunishEnabled : base.autoPunishEnabled,
    muteDurationMinutes: clampInt(raw.muteDurationMinutes, base.muteDurationMinutes, 1, 60),
    punishmentCooldownSec: clampInt(raw.punishmentCooldownSec, base.punishmentCooldownSec, 30, 3600),
    escalationEnabled:
      typeof raw.escalationEnabled === 'boolean' ? raw.escalationEnabled : base.escalationEnabled,
    escalationWarnThreshold: clampInt(
      raw.escalationWarnThreshold,
      base.escalationWarnThreshold,
      1,
      10
    ),
    escalationShortMuteThreshold: clampInt(
      raw.escalationShortMuteThreshold,
      base.escalationShortMuteThreshold,
      1,
      20
    ),
    escalationShortMuteMinutes: clampInt(
      raw.escalationShortMuteMinutes,
      base.escalationShortMuteMinutes,
      1,
      60
    ),
    escalationLongMuteThreshold: clampInt(
      raw.escalationLongMuteThreshold,
      base.escalationLongMuteThreshold,
      1,
      30
    ),
    escalationLongMuteMinutes: clampInt(
      raw.escalationLongMuteMinutes,
      base.escalationLongMuteMinutes,
      1,
      60
    ),
    escalationBlacklistThreshold: clampInt(
      raw.escalationBlacklistThreshold,
      base.escalationBlacklistThreshold,
      2,
      50
    ),
    aiClassifierEnabled:
      typeof raw.aiClassifierEnabled === 'boolean' ? raw.aiClassifierEnabled : base.aiClassifierEnabled,
    bannedWords: raw.bannedWords !== undefined ? normalizeWordList(raw.bannedWords) : base.bannedWords,
    whitelistUsers:
      raw.whitelistUsers !== undefined ? normalizeHandleList(raw.whitelistUsers) : base.whitelistUsers,
    blacklistUsers:
      raw.blacklistUsers !== undefined ? normalizeHandleList(raw.blacklistUsers) : base.blacklistUsers,
    appModerators:
      raw.appModerators !== undefined
        ? normalizeHandleList(raw.appModerators)
        : base.appModerators ?? [],
    updatedAt: new Date().toISOString(),
  };
}

let settingsDb: SqliteDatabase | null = null;
let dbAttempted = false;
let cachedSettings: ModerationSettings | null = null;
let whitelistSet = new Set<string>();
let blacklistSet = new Set<string>();
let appModeratorSet = new Set<string>();

function rebuildLookupSets(s: ModerationSettings): void {
  whitelistSet = new Set(s.whitelistUsers.map(normalizeModerationHandle).filter(Boolean));
  blacklistSet = new Set(s.blacklistUsers.map(normalizeModerationHandle).filter(Boolean));
  appModeratorSet = new Set((s.appModerators ?? []).map(normalizeModerationHandle).filter(Boolean));
}

function ensureSettingsDb(): SqliteDatabase | null {
  if (settingsDb) return settingsDb;
  if (dbAttempted) return null;
  dbAttempted = true;
  try {
    if (!fs.existsSync(DATA_ROOT)) {
      fs.mkdirSync(DATA_ROOT, { recursive: true });
    }
    const sqlite = require('node:sqlite') as { DatabaseSync: new (p: string) => SqliteDatabase };
    const instance = new sqlite.DatabaseSync(DB_PATH);
    instance.exec('PRAGMA journal_mode = WAL;');
    instance.exec(`
      CREATE TABLE IF NOT EXISTS moderation_settings (
        id TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    settingsDb = instance;
    return instance;
  } catch (err) {
    console.warn('Moderation settings SQLite init skipped:', err instanceof Error ? err.message : err);
    return null;
  }
}

function cloneSettings(s: ModerationSettings): ModerationSettings {
  return {
    ...s,
    bannedWords: [...s.bannedWords],
    whitelistUsers: [...s.whitelistUsers],
    blacklistUsers: [...s.blacklistUsers],
    appModerators: [...(s.appModerators ?? [])],
  };
}

function persistSettings(next: ModerationSettings): void {
  const db = ensureSettingsDb();
  if (!db) return;
  try {
    db.prepare(`
      INSERT OR REPLACE INTO moderation_settings (id, payload_json, updated_at)
      VALUES (?, ?, ?)
    `).run(SETTINGS_ROW_ID, JSON.stringify(next), next.updatedAt);
  } catch (err) {
    console.warn('Failed to persist moderation settings:', err instanceof Error ? err.message : err);
  }
}

export function getModerationSettings(): ModerationSettings {
  if (cachedSettings) return cloneSettings(cachedSettings);

  const defaults = createDefaultModerationSettings();
  const db = ensureSettingsDb();
  if (db) {
    try {
      const row = db
        .prepare('SELECT payload_json FROM moderation_settings WHERE id = ?')
        .get(SETTINGS_ROW_ID);
      if (row && typeof row.payload_json === 'string') {
        const parsed = JSON.parse(row.payload_json) as Partial<ModerationSettings>;
        cachedSettings = sanitizeSettings(parsed, defaults);
        cachedSettings.updatedAt =
          typeof parsed.updatedAt === 'string' && parsed.updatedAt ? parsed.updatedAt : defaults.updatedAt;
        rebuildLookupSets(cachedSettings);
        return cloneSettings(cachedSettings);
      }
    } catch {
      // fall through to defaults
    }
  }

  cachedSettings = defaults;
  rebuildLookupSets(defaults);
  return cloneSettings(defaults);
}

export function updateModerationSettings(patch: Partial<ModerationSettings>): ModerationSettings {
  const current = getModerationSettings();
  const next = sanitizeSettings(patch, current);
  cachedSettings = next;
  rebuildLookupSets(next);
  persistSettings(next);
  return cloneSettings(next);
}

export function resetModerationSettings(): ModerationSettings {
  const next = createDefaultModerationSettings();
  cachedSettings = next;
  rebuildLookupSets(next);
  persistSettings(next);
  return cloneSettings(next);
}

export function isUserWhitelisted(uniqueId: string): boolean {
  if (!cachedSettings) getModerationSettings();
  const clean = normalizeModerationHandle(uniqueId);
  return Boolean(clean && whitelistSet.has(clean));
}

export function isUserBlacklisted(uniqueId: string): boolean {
  if (!cachedSettings) getModerationSettings();
  const clean = normalizeModerationHandle(uniqueId);
  return Boolean(clean && blacklistSet.has(clean));
}

export function isAppModerator(uniqueId: string): boolean {
  if (!cachedSettings) getModerationSettings();
  const clean = normalizeModerationHandle(uniqueId);
  return Boolean(clean && appModeratorSet.has(clean));
}
