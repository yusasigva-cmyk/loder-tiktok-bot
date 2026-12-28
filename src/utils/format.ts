import type { SearchHistoryEntry, TikTokVideoItem } from '../types.ts';

const SAVED_KEY = 'tiktok_smart_search_saved_v1';
const HISTORY_KEY = 'tiktok_smart_search_history_v1';

export function isSafeExternalUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function looksLikeTikTokUrl(input: string): boolean {
  const trimmed = input.trim();
  return /^https?:\/\/(?:www\.|m\.|vm\.|vt\.)?tiktok\.com\//i.test(trimmed);
}

export function formatCompactNumber(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  if (value >= 1_000_000_000) {
    return `${(value / 1_000_000_000).toFixed(1).replace('.', ',')} Mr`;
  }
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1).replace('.', ',')} Mn`;
  }
  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(value >= 10_000 ? 0 : 1).replace('.', ',')} B`;
  }
  return new Intl.NumberFormat('tr-TR').format(value);
}

export function formatTurkishDate(isoDate: string | null | undefined): string | null {
  if (!isoDate) return null;
  try {
    const date = new Date(isoDate);
    if (Number.isNaN(date.getTime())) return null;
    return new Intl.DateTimeFormat('tr-TR', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    }).format(date);
  } catch {
    return null;
  }
}

export function formatLanguageLabel(code: string): string {
  const normalized = (code || '').toLowerCase();
  if (normalized === 'tr') return 'Türkçe';
  if (normalized === 'en') return 'İngilizce';
  if (normalized === 'de') return 'Almanca';
  if (normalized === 'fr') return 'Fransızca';
  if (normalized === 'es') return 'İspanyolca';
  if (normalized === 'ar') return 'Arapça';
  if (normalized === 'ru') return 'Rusça';
  if (normalized === 'und' || !normalized) return 'Çok Dilli';
  return normalized.toUpperCase();
}

export function loadSavedVideos(): TikTokVideoItem[] {
  try {
    const raw = localStorage.getItem(SAVED_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function persistSavedVideos(items: TikTokVideoItem[]): void {
  try {
    localStorage.setItem(SAVED_KEY, JSON.stringify(items.slice(0, 100)));
  } catch {
    // Ignore storage quota errors gracefully
  }
}

export function loadSearchHistory(): SearchHistoryEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function persistSearchHistory(items: SearchHistoryEntry[]): void {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(items.slice(0, 30)));
  } catch {
    // Ignore storage quota errors gracefully
  }
}
