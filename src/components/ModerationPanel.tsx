import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  History,
  KeyRound,
  Link2,
  ListFilter,
  Lock,
  MessageSquarePlus,
  MessageSquareWarning,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Sliders,
  Sparkles,
  Trash2,
  TrendingUp,
  UserCheck,
  X,
} from 'lucide-react';
import type {
  ModerationActionRecord,
  ModerationActionStatus,
  ModerationAdminAuthStatus,
  ModerationAiRuntimeStats,
  ModerationCapabilityStatus,
  ModerationEscalationStage,
  ModerationSettings,
  ModerationSeverity,
  ModerationStats,
  ModerationUserHistorySummary,
  ModerationUserNote,
  ModerationViolationCategory,
} from '../types.ts';
import { apiUrl } from '../utils/api.ts';

type ModTab = 'logs' | 'history' | 'settings' | 'lists';
type SseState = 'connecting' | 'connected' | 'reconnecting' | 'offline';

interface ModerationPanelProps {
  defaultHandle?: string;
  onToast: (msg: string) => void;
  onClose?: () => void;
  compact?: boolean;
}

const CATEGORY_META: Record<
  ModerationViolationCategory,
  { label: string; badgeClass: string }
> = {
  spam: {
    label: 'Spam',
    badgeClass: 'bg-red-500/20 text-red-200 border-red-500/45',
  },
  profanity: {
    label: 'Küfür',
    badgeClass: 'bg-rose-500/20 text-rose-200 border-rose-500/45',
  },
  harassment: {
    label: 'Hakaret / Taciz',
    badgeClass: 'bg-pink-500/20 text-pink-200 border-pink-500/45',
  },
  threat: {
    label: 'Tehdit',
    badgeClass: 'bg-red-600/35 text-red-100 border-red-400/70',
  },
  scam: {
    label: 'Dolandırıcılık',
    badgeClass: 'bg-amber-600/25 text-amber-100 border-amber-400/55',
  },
  scam_link: {
    label: 'Şüpheli Link',
    badgeClass: 'bg-amber-500/20 text-amber-200 border-amber-500/45',
  },
  advertising: {
    label: 'Reklam',
    badgeClass: 'bg-purple-500/20 text-purple-200 border-purple-500/45',
  },
  blacklisted_word: {
    label: 'Yasaklı Kelime',
    badgeClass: 'bg-orange-500/20 text-orange-200 border-orange-500/45',
  },
  blacklisted_user: {
    label: 'Kara Liste',
    badgeClass: 'bg-fuchsia-500/25 text-fuchsia-200 border-fuchsia-500/45',
  },
};

const RISK_META: Record<ModerationSeverity, { label: string; className: string }> = {
  low: {
    label: 'Düşük',
    className: 'bg-emerald-500/15 text-emerald-200 border-emerald-500/35',
  },
  medium: {
    label: 'Orta',
    className: 'bg-amber-500/15 text-amber-200 border-amber-500/35',
  },
  high: {
    label: 'Yüksek',
    className: 'bg-orange-500/20 text-orange-200 border-orange-500/45',
  },
  critical: {
    label: 'Kritik',
    className: 'bg-red-600/30 text-red-100 border-red-400/65',
  },
};

const ACTION_STATUS_META: Record<
  ModerationActionStatus,
  { label: string; className: string }
> = {
  applied: {
    label: 'Susturma Uygulandı',
    className: 'bg-emerald-500/20 text-emerald-200 border-emerald-500/40',
  },
  unsupported_no_api_permission: {
    label: 'API Yetkisi Yok · Öneri',
    className: 'bg-amber-500/20 text-amber-200 border-amber-500/40',
  },
  failed: {
    label: 'İşlem Başarısız · Bildirildi',
    className: 'bg-red-500/20 text-red-200 border-red-500/45',
  },
  alert_only: {
    label: 'Yalnızca Uyarı / Öneri',
    className: 'bg-[#38BDF8]/15 text-[#7DD3FC] border-[#38BDF8]/35',
  },
  skipped_exempt: {
    label: 'Muaf (Korundu)',
    className: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  },
  skipped_duplicate: {
    label: 'Tekrar Ceza Engellendi',
    className: 'bg-zinc-500/20 text-zinc-300 border-white/15',
  },
  skipped_disabled: {
    label: 'Moderatör Kapalı',
    className: 'bg-zinc-500/20 text-zinc-300 border-white/15',
  },
  disconnected_safe: {
    label: 'Güvenli Mod (Bağlantı Yok)',
    className: 'bg-zinc-500/25 text-zinc-200 border-white/20',
  },
};

function getEscalationBadge(
  stage: ModerationEscalationStage | null | undefined,
  muteMinutes: number
): { label: string; className: string } | null {
  if (!stage) return null;
  if (stage === 'warn') {
    return {
      label: 'Uyarı',
      className: 'bg-[#38BDF8]/15 text-[#7DD3FC] border-[#38BDF8]/35',
    };
  }
  if (stage === 'mute_short') {
    return {
      label: `${muteMinutes || 1} dk Susturma Önerisi`,
      className: 'bg-amber-500/15 text-amber-200 border-amber-500/35',
    };
  }
  if (stage === 'mute_long') {
    return {
      label: `${muteMinutes || 5} dk Susturma Önerisi`,
      className: 'bg-orange-500/20 text-orange-200 border-orange-500/40',
    };
  }
  return {
    label: 'Kara Liste Önerisi',
    className: 'bg-fuchsia-500/20 text-fuchsia-200 border-fuchsia-500/45',
  };
}

interface ModerationInitPayload {
  settings?: ModerationSettings;
  capabilities?: ModerationCapabilityStatus;
  adminAuth?: ModerationAdminAuthStatus;
  stats?: ModerationStats;
  logs?: ModerationActionRecord[];
  history?: ModerationUserHistorySummary[];
  notes?: ModerationUserNote[];
  aiStats?: ModerationAiRuntimeStats;
}

export function ModerationPanel({
  defaultHandle,
  onToast,
  onClose,
  compact = false,
}: ModerationPanelProps) {
  const [tab, setTab] = useState<ModTab>('logs');
  const [settings, setSettings] = useState<ModerationSettings | null>(null);
  const [capabilities, setCapabilities] = useState<ModerationCapabilityStatus | null>(null);
  const [adminAuth, setAdminAuth] = useState<ModerationAdminAuthStatus | null>(null);
  const [adminToken, setAdminToken] = useState('');
  const [adminAuthBusy, setAdminAuthBusy] = useState(false);
  const [adminAuthError, setAdminAuthError] = useState<string | null>(null);
  const [stats, setStats] = useState<ModerationStats | null>(null);
  const [aiStats, setAiStats] = useState<ModerationAiRuntimeStats | null>(null);
  const [logs, setLogs] = useState<ModerationActionRecord[]>([]);
  const [history, setHistory] = useState<ModerationUserHistorySummary[]>([]);
  const [notes, setNotes] = useState<ModerationUserNote[]>([]);
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [roomFilter, setRoomFilter] = useState<string>(defaultHandle || '');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [sseState, setSseState] = useState<SseState>('connecting');
  const [streamToken, setStreamToken] = useState(0);
  const [copiedUser, setCopiedUser] = useState<string | null>(null);
  const [activeNoteUserKey, setActiveNoteUserKey] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');

  const [newBannedWord, setNewBannedWord] = useState('');
  const [newWhitelistUser, setNewWhitelistUser] = useState('');
  const [newBlacklistUser, setNewBlacklistUser] = useState('');

  const seenLogIdsRef = useRef<Set<string>>(new Set());
  const seenNoteIdsRef = useRef<Set<string>>(new Set());
  const reconnectTimerRef = useRef<number | null>(null);
  const reconnectAttemptsRef = useRef(0);
  const onToastRef = useRef(onToast);

  useEffect(() => {
    onToastRef.current = onToast;
  }, [onToast]);

  const buildAuthHeaders = useCallback(
    (includeJson = false): Record<string, string> => {
      const headers: Record<string, string> = {
        'X-Requested-With': 'LODER',
      };
      if (includeJson) headers['Content-Type'] = 'application/json';
      const trimmed = adminToken.trim();
      if (trimmed) {
        headers['X-Moderation-Admin-Token'] = trimmed;
      }
      return headers;
    },
    [adminToken]
  );

  const refreshHistory = useCallback(async () => {
    try {
      const qs = roomFilter ? `?handle=${encodeURIComponent(roomFilter)}&limit=60` : '?limit=60';
      const res = await fetch(apiUrl(`/api/moderation/history${qs}`), {
        credentials: 'include',
        headers: buildAuthHeaders(false),
      });
      if (res.ok) {
        const d = (await res.json()) as { history?: ModerationUserHistorySummary[] };
        setHistory(d.history ?? []);
      }
    } catch {
      // silent refresh
    }
  }, [roomFilter, buildAuthHeaders]);

  const refreshAuthStatus = useCallback(async () => {
    try {
      const res = await fetch(apiUrl('/api/moderation/auth-status'), {
        credentials: 'include',
        headers: { 'X-Requested-With': 'LODER' },
        cache: 'no-store',
      });
      if (res.ok) {
        const d = (await res.json()) as { adminAuth?: ModerationAdminAuthStatus };
        if (d.adminAuth) setAdminAuth(d.adminAuth);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void refreshAuthStatus();
  }, [refreshAuthStatus]);

  const handleAdminLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = adminToken.trim();
    if (!trimmed) {
      setAdminAuthError('Lütfen yönetici anahtarını girin.');
      return;
    }
    setAdminAuthBusy(true);
    setAdminAuthError(null);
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
        const msg = data.error || 'Yönetici anahtarı doğrulanamadı.';
        setAdminAuthError(msg);
        onToast(msg);
        return;
      }
      setAdminToken('');
      setAdminAuthError(null);
      onToast('Yönetici oturumu güvenli olarak açıldı.');
    } catch {
      setAdminAuthError('Sunucuya bağlanılamadı. Lütfen tekrar deneyin.');
    } finally {
      setAdminAuthBusy(false);
    }
  };

  const handleAdminLogout = async () => {
    setAdminAuthBusy(true);
    setAdminAuthError(null);
    try {
      const res = await fetch(apiUrl('/api/moderation/auth/logout'), {
        method: 'POST',
        credentials: 'include',
        headers: { 'X-Requested-With': 'LODER' },
      });
      const data = (await res.json().catch(() => ({}))) as {
        adminAuth?: ModerationAdminAuthStatus;
        error?: string;
      };
      if (data.adminAuth) setAdminAuth(data.adminAuth);
      setAdminToken('');
      if (res.ok) {
        onToast('Yönetici oturumu kapatıldı.');
      } else {
        onToast(data.error || 'Oturum kapatılamadı.');
      }
    } catch {
      onToast('Oturum kapatılırken bağlantı hatası oluştu.');
    } finally {
      setAdminAuthBusy(false);
    }
  };

  // Real-time SSE connection (replaces 10-second polling completely)
  useEffect(() => {
    if (reconnectTimerRef.current) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }

    setSseState(reconnectAttemptsRef.current > 0 ? 'reconnecting' : 'connecting');
    const qs = roomFilter ? `?handle=${encodeURIComponent(roomFilter)}` : '';
    const es = new EventSource(apiUrl(`/api/moderation/stream${qs}`), {
      withCredentials: true,
    });

    const onInit = (ev: MessageEvent) => {
      try {
        const d = JSON.parse(ev.data) as ModerationInitPayload;
        reconnectAttemptsRef.current = 0;
        setSseState('connected');
        setLoading(false);

        if (d.settings) setSettings(d.settings);
        if (d.capabilities) setCapabilities(d.capabilities);
        if (d.adminAuth) setAdminAuth(d.adminAuth);
        if (d.stats) setStats(d.stats);
        if (d.aiStats) setAiStats(d.aiStats);

        const initLogs = d.logs ?? [];
        seenLogIdsRef.current = new Set(initLogs.map((l) => l.id));
        setLogs(initLogs);

        setHistory(d.history ?? []);

        const initNotes = d.notes ?? [];
        seenNoteIdsRef.current = new Set(initNotes.map((n) => n.id));
        setNotes(initNotes);
      } catch {
        setLoading(false);
      }
    };

    const onViolation = (ev: MessageEvent) => {
      try {
        const rec = JSON.parse(ev.data) as ModerationActionRecord;
        if (!rec?.id || seenLogIdsRef.current.has(rec.id)) return;
        seenLogIdsRef.current.add(rec.id);
        if (seenLogIdsRef.current.size > 400) {
          const oldest = seenLogIdsRef.current.values().next().value;
          if (oldest) seenLogIdsRef.current.delete(oldest);
        }
        setLogs((prev) => [rec, ...prev].slice(0, 120));
        void refreshHistory();
      } catch {
        // ignore malformed event
      }
    };

    const onSettingsUpdated = (ev: MessageEvent) => {
      try {
        const next = JSON.parse(ev.data) as ModerationSettings;
        if (next && typeof next.enabled === 'boolean') setSettings(next);
      } catch {
        // ignore
      }
    };

    const onStatsUpdated = (ev: MessageEvent) => {
      try {
        const next = JSON.parse(ev.data) as ModerationStats;
        if (next && typeof next.totalViolations === 'number') {
          setStats(next);
          if (next.aiStats) setAiStats(next.aiStats);
        }
      } catch {
        // ignore
      }
    };

    const onAiStatus = (ev: MessageEvent) => {
      try {
        const next = JSON.parse(ev.data) as ModerationAiRuntimeStats;
        if (next && next.model) setAiStats(next);
      } catch {
        // ignore
      }
    };

    const onLogsCleared = () => {
      seenLogIdsRef.current.clear();
      setLogs([]);
      setHistory([]);
    };

    const onNoteAdded = (ev: MessageEvent) => {
      try {
        const note = JSON.parse(ev.data) as ModerationUserNote;
        if (!note?.id || seenNoteIdsRef.current.has(note.id)) return;
        seenNoteIdsRef.current.add(note.id);
        setNotes((prev) => [note, ...prev].slice(0, 150));
        void refreshHistory();
      } catch {
        // ignore
      }
    };

    const onNoteDeleted = (ev: MessageEvent) => {
      try {
        const data = JSON.parse(ev.data) as { id?: string };
        if (!data?.id) return;
        seenNoteIdsRef.current.delete(data.id);
        setNotes((prev) => prev.filter((n) => n.id !== data.id));
        void refreshHistory();
      } catch {
        // ignore
      }
    };

    es.addEventListener('init', onInit);
    es.addEventListener('violation', onViolation);
    es.addEventListener('settings_updated', onSettingsUpdated);
    es.addEventListener('stats_updated', onStatsUpdated);
    es.addEventListener('ai_status', onAiStatus);
    es.addEventListener('logs_cleared', onLogsCleared);
    es.addEventListener('note_added', onNoteAdded);
    es.addEventListener('note_deleted', onNoteDeleted);

    es.onerror = () => {
      es.close();
      setLoading(false);
      if (reconnectAttemptsRef.current < 5) {
        reconnectAttemptsRef.current += 1;
        setSseState('reconnecting');
        const delayMs = Math.min(15_000, 1500 * Math.pow(1.6, reconnectAttemptsRef.current - 1));
        reconnectTimerRef.current = window.setTimeout(() => {
          setStreamToken((t) => t + 1);
        }, delayMs);
      } else {
        setSseState('offline');
      }
    };

    return () => {
      if (reconnectTimerRef.current) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      es.removeEventListener('init', onInit);
      es.removeEventListener('violation', onViolation);
      es.removeEventListener('settings_updated', onSettingsUpdated);
      es.removeEventListener('stats_updated', onStatsUpdated);
      es.removeEventListener('ai_status', onAiStatus);
      es.removeEventListener('logs_cleared', onLogsCleared);
      es.removeEventListener('note_added', onNoteAdded);
      es.removeEventListener('note_deleted', onNoteDeleted);
      es.close();
    };
  }, [roomFilter, streamToken, refreshHistory]);

  const handleManualReconnect = () => {
    reconnectAttemptsRef.current = 0;
    setLoading(true);
    setStreamToken((t) => t + 1);
  };

  const patchSettings = async (partial: Partial<ModerationSettings>, toastMsg?: string) => {
    setSaving(true);
    try {
      const res = await fetch(apiUrl('/api/moderation/settings'), {
        method: 'PUT',
        credentials: 'include',
        headers: buildAuthHeaders(true),
        body: JSON.stringify(partial),
      });
      const data = (await res.json().catch(() => ({}))) as {
        settings?: ModerationSettings;
        capabilities?: ModerationCapabilityStatus;
        adminAuth?: ModerationAdminAuthStatus;
        error?: string;
      };
      if (data.adminAuth) setAdminAuth(data.adminAuth);
      if (res.ok && data.settings) {
        setSettings(data.settings);
        if (data.capabilities) setCapabilities(data.capabilities);
        if (toastMsg) onToast(toastMsg);
      } else {
        onToast(data.error || `Ayar güncellenemedi (HTTP ${res.status}).`);
      }
    } catch {
      onToast('Ayar kaydedilirken ağ hatası oluştu.');
    } finally {
      setSaving(false);
    }
  };

  const handleResetSettings = async () => {
    setSaving(true);
    try {
      const res = await fetch(apiUrl('/api/moderation/settings/reset'), {
        method: 'POST',
        credentials: 'include',
        headers: buildAuthHeaders(false),
      });
      const data = (await res.json().catch(() => ({}))) as {
        settings?: ModerationSettings;
        adminAuth?: ModerationAdminAuthStatus;
        error?: string;
      };
      if (data.adminAuth) setAdminAuth(data.adminAuth);
      if (res.ok && data.settings) {
        setSettings(data.settings);
        onToast('Moderasyon ayarları varsayılana sıfırlandı.');
      } else {
        onToast(data.error || `Ayarlar sıfırlanamadı (HTTP ${res.status}).`);
      }
    } catch {
      onToast('Ayarlar sıfırlanamadı.');
    } finally {
      setSaving(false);
    }
  };

  const handleClearLogs = async () => {
    try {
      const qs = roomFilter ? `?handle=${encodeURIComponent(roomFilter)}` : '';
      const res = await fetch(apiUrl(`/api/moderation/logs${qs}`), {
        method: 'DELETE',
        credentials: 'include',
        headers: buildAuthHeaders(false),
      });
      const data = (await res.json().catch(() => ({}))) as {
        adminAuth?: ModerationAdminAuthStatus;
        error?: string;
      };
      if (data.adminAuth) setAdminAuth(data.adminAuth);
      if (res.ok) {
        seenLogIdsRef.current.clear();
        setLogs([]);
        setHistory([]);
        onToast('Moderasyon kayıtları temizlendi.');
      } else {
        onToast(data.error || `Kayıtlar temizlenemedi (HTTP ${res.status}).`);
      }
    } catch {
      onToast('Kayıtlar temizlenemedi.');
    }
  };

  const handleCopyUsername = async (uniqueId: string) => {
    const text = `@${uniqueId.replace(/^@+/, '')}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedUser(uniqueId);
      onToast(`${text} kopyalandı.`);
      window.setTimeout(() => {
        setCopiedUser((prev) => (prev === uniqueId ? null : prev));
      }, 1800);
    } catch {
      onToast(`Kopyalama başarısız: ${text}`);
    }
  };

  const handleAddNote = async (handle: string, uniqueId: string) => {
    const cleanNote = noteDraft.trim();
    if (!cleanNote) return;
    setSaving(true);
    try {
      const res = await fetch(apiUrl('/api/moderation/notes'), {
        method: 'POST',
        credentials: 'include',
        headers: buildAuthHeaders(true),
        body: JSON.stringify({ handle, uniqueId, note: cleanNote }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        note?: ModerationUserNote;
        adminAuth?: ModerationAdminAuthStatus;
        error?: string;
      };
      if (data.adminAuth) setAdminAuth(data.adminAuth);
      if (res.ok && data.note) {
        if (!seenNoteIdsRef.current.has(data.note.id)) {
          seenNoteIdsRef.current.add(data.note.id);
          setNotes((prev) => [data.note!, ...prev]);
        }
        setNoteDraft('');
        setActiveNoteUserKey(null);
        onToast(`@${uniqueId} için moderatör notu eklendi.`);
        void refreshHistory();
      } else {
        onToast(data.error || `Not eklenemedi (HTTP ${res.status}).`);
      }
    } catch {
      onToast('Not kaydedilirken ağ hatası oluştu.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteNote = async (note: ModerationUserNote) => {
    try {
      const qs = `?handle=${encodeURIComponent(note.handle)}&uniqueId=${encodeURIComponent(note.uniqueId)}`;
      const res = await fetch(apiUrl(`/api/moderation/notes/${encodeURIComponent(note.id)}${qs}`), {
        method: 'DELETE',
        credentials: 'include',
        headers: buildAuthHeaders(false),
      });
      const data = (await res.json().catch(() => ({}))) as {
        adminAuth?: ModerationAdminAuthStatus;
        error?: string;
      };
      if (data.adminAuth) setAdminAuth(data.adminAuth);
      if (res.ok) {
        seenNoteIdsRef.current.delete(note.id);
        setNotes((prev) => prev.filter((n) => n.id !== note.id));
        onToast('Not silindi.');
        void refreshHistory();
      } else {
        onToast(data.error || `Not silinemedi (HTTP ${res.status}).`);
      }
    } catch {
      onToast('Not silinirken ağ hatası oluştu.');
    }
  };

  const addListItem = (field: 'bannedWords' | 'whitelistUsers' | 'blacklistUsers', raw: string) => {
    if (!settings) return;
    const clean =
      field === 'bannedWords'
        ? raw.trim().toLocaleLowerCase('tr-TR')
        : raw.trim().replace(/^@+/, '').toLowerCase();
    if (clean.length < 2) return;
    const existing = settings[field];
    if (existing.includes(clean)) {
      onToast('Bu kayıt zaten listede var.');
      return;
    }
    void patchSettings({ [field]: [...existing, clean] }, 'Liste güncellendi.');
    if (field === 'bannedWords') setNewBannedWord('');
    if (field === 'whitelistUsers') setNewWhitelistUser('');
    if (field === 'blacklistUsers') setNewBlacklistUser('');
  };

  const removeListItem = (
    field: 'bannedWords' | 'whitelistUsers' | 'blacklistUsers',
    item: string
  ) => {
    if (!settings) return;
    void patchSettings(
      { [field]: settings[field].filter((x) => x !== item) },
      'Kayıt listeden çıkarıldı.'
    );
  };

  const filteredLogs = useMemo(() => {
    if (categoryFilter === 'all') return logs;
    if (categoryFilter === 'scam_group') {
      return logs.filter((l) => l.category === 'scam' || l.category === 'scam_link');
    }
    return logs.filter((l) => l.category === categoryFilter);
  }, [logs, categoryFilter]);

  const notesByUser = useMemo(() => {
    const map = new Map<string, ModerationUserNote[]>();
    for (const n of notes) {
      const k = `${n.handle.toLowerCase()}::${n.uniqueId.toLowerCase()}`;
      const arr = map.get(k);
      if (arr) arr.push(n);
      else map.set(k, [n]);
    }
    return map;
  }, [notes]);

  const modEnabled = settings?.enabled ?? false;
  const officialMute = capabilities?.officialMuteSupported ?? false;
  const geminiConfigured = Boolean(aiStats?.configured ?? capabilities?.geminiServerKeyAvailable);

  const sseBadge = (() => {
    if (sseState === 'connected') {
      return { label: 'Canlı SSE', cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200', dot: 'bg-emerald-400 animate-pulse' };
    }
    if (sseState === 'reconnecting' || sseState === 'connecting') {
      return {
        label: sseState === 'reconnecting' ? 'Yeniden Bağlanıyor' : 'Bağlanıyor',
        cls: 'border-[#38BDF8]/35 bg-[#38BDF8]/10 text-[#7DD3FC]',
        dot: 'bg-[#38BDF8] animate-pulse',
      };
    }
    return { label: 'SSE Koptu', cls: 'border-red-500/40 bg-red-500/15 text-red-200', dot: 'bg-red-400' };
  })();

  return (
    <section
      aria-label="LODER AI Moderatör Paneli"
      className={`rounded-2xl border border-white/[0.1] bg-[#09090F] ${
        compact ? 'p-3 sm:p-4' : 'p-3.5 sm:p-6'
      } shadow-2xl space-y-4 overflow-hidden`}
    >
      {/* Top Bar */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between border-b border-white/[0.08] pb-4">
        <div className="flex items-start gap-3 min-w-0">
          <div
            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border ${
              modEnabled
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                : 'border-white/15 bg-white/[0.06] text-zinc-400'
            }`}
          >
            {modEnabled ? <ShieldCheck className="h-5 w-5" /> : <ShieldOff className="h-5 w-5" />}
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-base sm:text-lg font-bold text-white">
                LODER AI Moderatör
              </h2>
              <span
                className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                  modEnabled
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                    : 'border-zinc-500/40 bg-zinc-500/15 text-zinc-300'
                }`}
              >
                {modEnabled ? 'Aktif' : 'Kapalı'}
              </span>
              <span className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[10px] font-semibold ${sseBadge.cls}`}>
                <span className={`h-1.5 w-1.5 rounded-full ${sseBadge.dot}`} />
                <Radio className="h-3 w-3" />
                {sseBadge.label}
              </span>
              {settings?.aiClassifierEnabled && (
                <span className="inline-flex items-center gap-1 rounded-md border border-[#A855F7]/45 bg-[#A855F7]/15 px-2 py-0.5 text-[10px] font-semibold text-[#E9D5FF]">
                  <Sparkles className="h-3 w-3" />
                  Gemini AI
                </span>
              )}
              {stats && (
                <span
                  className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold ${
                    stats.safeModeActive
                      ? 'border-amber-500/35 bg-amber-500/10 text-amber-200'
                      : 'border-[#38BDF8]/35 bg-[#38BDF8]/10 text-[#7DD3FC]'
                  }`}
                >
                  {stats.safeModeActive
                    ? 'Güvenli Mod'
                    : `${stats.connectedRooms.length} Oda Bağlı`}
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-zinc-400">
              Gerçek zamanlı SSE akışı · çoklu ihlal kaydı · kademeli yaptırım · Gemini bağlam analizi.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            role="switch"
            aria-checked={modEnabled}
            disabled={!settings || saving}
            onClick={() =>
              void patchSettings(
                { enabled: !modEnabled },
                modEnabled ? 'AI Moderatör kapatıldı.' : 'AI Moderatör açıldı.'
              )
            }
            className={`inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-bold transition-colors disabled:opacity-50 ${
              modEnabled
                ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                : 'border-white/15 bg-white/[0.06] text-zinc-200 hover:bg-white/[0.1]'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                modEnabled ? 'bg-emerald-400' : 'bg-zinc-500'
              }`}
            />
            {modEnabled ? 'Moderatör Açık' : 'Moderatörü Aç'}
          </button>

          <button
            type="button"
            onClick={handleManualReconnect}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.12] bg-white/[0.05] px-3 py-2 text-xs font-semibold text-zinc-200 hover:border-[#38BDF8]/50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Yeniden Bağlan
          </button>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Moderasyon panelini kapat"
              className="rounded-xl border border-white/[0.12] bg-white/[0.05] p-2 text-zinc-300 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Honest TikTok API capability notice */}
      <div
        className={`flex items-start gap-2.5 rounded-xl border px-3 py-2.5 text-xs ${
          officialMute
            ? 'border-emerald-500/35 bg-emerald-500/[0.07] text-emerald-100'
            : 'border-amber-500/35 bg-amber-500/[0.07] text-amber-100'
        }`}
      >
        {officialMute ? (
          <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
        ) : (
          <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
        )}
        <div className="min-w-0 leading-relaxed">
          <span className="font-semibold">
            {officialMute
              ? 'Yetkili Susturma Sağlayıcısı Aktif:'
              : 'Gerçek API Durumu — Otomatik Susturma Yetkisi Yok:'}
          </span>{' '}
          {capabilities?.note ||
            'TikTok resmî Login Kit API’si canlı yayında kullanıcı susturma/ban yetkisi vermez. Sadece uyarı ve öneri üretilir; sahte başarı gösterilmez.'}
        </div>
      </div>

      {/* Admin authentication banner */}
      {adminAuth && !adminAuth.authorized && (
        <div className="space-y-2 rounded-xl border border-[#38BDF8]/30 bg-[#38BDF8]/[0.06] px-3 py-2.5 text-xs text-zinc-200">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="flex items-start gap-2 min-w-0">
              <Lock className="h-4 w-4 text-[#7DD3FC] shrink-0 mt-0.5" />
              <div className="min-w-0 leading-relaxed">
                <span className="font-semibold text-white">Yönetim Koruması Aktif:</span>{' '}
                Ayarları değiştirmek, moderatör eklemek/kaldırmak, kayıtları silmek veya not eklemek için{' '}
                {adminAuth.tokenConfigured
                  ? 'yönetici anahtarını doğrulayın veya yetkili TikTok hesabınızla giriş yapın.'
                  : 'TikTok hesabınızla giriş yapın (sunucuda MODERATION_ADMIN_TOKEN henüz tanımlı değil).'}
              </div>
            </div>
            {adminAuth.tokenConfigured && (
              <form onSubmit={handleAdminLogin} className="flex items-center gap-1.5 shrink-0">
                <KeyRound className="h-3.5 w-3.5 text-zinc-400 shrink-0" />
                <input
                  type="password"
                  value={adminToken}
                  onChange={(e) => {
                    setAdminToken(e.target.value);
                    if (adminAuthError) setAdminAuthError(null);
                  }}
                  placeholder="Yönetici anahtarı"
                  autoComplete="off"
                  disabled={adminAuthBusy}
                  className="w-40 rounded-lg border border-white/[0.15] bg-[#12121A] px-2.5 py-1.5 text-xs text-white placeholder-zinc-500 focus:border-[#38BDF8] focus:outline-none disabled:opacity-50"
                />
                <button
                  type="submit"
                  disabled={adminAuthBusy || !adminToken.trim()}
                  className="rounded-lg bg-[#38BDF8]/20 border border-[#38BDF8]/45 px-2.5 py-1.5 text-[11px] font-semibold text-[#7DD3FC] hover:bg-[#38BDF8]/30 hover:text-white disabled:opacity-40 transition-colors"
                >
                  {adminAuthBusy ? 'Kontrol…' : 'Doğrula'}
                </button>
              </form>
            )}
          </div>
          {adminAuthError && (
            <p role="alert" className="text-[11px] font-medium text-rose-300 pl-6">
              {adminAuthError}
            </p>
          )}
        </div>
      )}

      {adminAuth && adminAuth.authorized && adminAuth.method === 'admin_token' && adminAuth.cookieSession && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/[0.06] px-3 py-2 text-xs text-emerald-100">
          <div className="flex items-center gap-2 min-w-0">
            <ShieldCheck className="h-4 w-4 text-emerald-400 shrink-0" />
            <span className="truncate">
              <span className="font-semibold text-white">Yönetici Oturumu Aktif</span> — Sayfa yenilense de güvenli oturum korunur.
            </span>
          </div>
          <button
            type="button"
            onClick={() => void handleAdminLogout()}
            disabled={adminAuthBusy}
            className="shrink-0 rounded-lg border border-white/15 bg-white/[0.06] px-2.5 py-1 text-[11px] font-semibold text-zinc-200 hover:bg-white/[0.12] hover:text-white disabled:opacity-50 transition-colors"
          >
            Çıkış Yap
          </button>
        </div>
      )}

      {/* Separate Category Statistics */}
      {stats && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
          <StatCard label="Analiz" value={stats.totalEvaluatedMessages} tone="neutral" />
          <StatCard label="Toplam İhlal" value={stats.totalViolations} tone="red" />
          <StatCard label="Spam" value={stats.byCategory.spam ?? 0} tone="red" />
          <StatCard label="Küfür" value={stats.byCategory.profanity ?? 0} tone="rose" />
          <StatCard label="Hakaret/Taciz" value={stats.byCategory.harassment ?? 0} tone="rose" />
          <StatCard label="Tehdit" value={stats.byCategory.threat ?? 0} tone="red" />
          <StatCard
            label="Dolandırıcılık"
            value={(stats.byCategory.scam ?? 0) + (stats.byCategory.scam_link ?? 0)}
            tone="amber"
          />
          <StatCard label="Reklam" value={stats.byCategory.advertising ?? 0} tone="purple" />
        </div>
      )}

      {/* Sub-navigation tabs */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-white/[0.07] pb-2">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {(
            [
              { id: 'logs', label: `Kayıtlar (${filteredLogs.length})`, icon: ListFilter },
              { id: 'history', label: `Geçmiş & Notlar (${history.length})`, icon: History },
              { id: 'settings', label: 'AI & Kurallar', icon: Sliders },
              { id: 'lists', label: 'Listeler', icon: Ban },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                  tab === item.id
                    ? 'bg-gradient-to-r from-[#A855F7]/30 to-[#38BDF8]/25 text-white border border-[#A855F7]/50'
                    : 'text-zinc-400 border border-transparent hover:bg-white/[0.06] hover:text-white'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>

        <input
          type="text"
          value={roomFilter}
          onChange={(e) => setRoomFilter(e.target.value.replace(/^@+/, '').trim())}
          placeholder="Oda filtresi (@tümü)"
          aria-label="Yayıncı odası filtresi"
          className="rounded-lg border border-white/[0.12] bg-[#12121A] px-2.5 py-1.5 text-xs text-white placeholder-zinc-500 focus:border-[#38BDF8] focus:outline-none w-full sm:w-44"
        />
      </div>

      {/* TAB 1: LOGS */}
      {tab === 'logs' && (
        <div className="space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
              {(
                [
                  { id: 'all', label: 'Tümü' },
                  { id: 'spam', label: 'Spam' },
                  { id: 'profanity', label: 'Küfür' },
                  { id: 'harassment', label: 'Hakaret' },
                  { id: 'threat', label: 'Tehdit' },
                  { id: 'scam_group', label: 'Dolandırıcılık / Link' },
                  { id: 'advertising', label: 'Reklam' },
                  { id: 'blacklisted_word', label: 'Yasaklı' },
                  { id: 'blacklisted_user', label: 'Kara Liste' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setCategoryFilter(f.id)}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                    categoryFilter === f.id
                      ? 'bg-[#38BDF8]/20 text-[#7DD3FC] border border-[#38BDF8]/40'
                      : 'bg-white/[0.04] text-zinc-400 border border-white/[0.06] hover:text-white'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            {logs.length > 0 && (
              <button
                type="button"
                onClick={() => void handleClearLogs()}
                className="inline-flex items-center justify-center gap-1 rounded-lg border border-white/[0.1] px-2.5 py-1.5 text-[11px] text-zinc-300 hover:border-red-500/50 hover:text-red-200 shrink-0"
              >
                <Trash2 className="h-3 w-3" />
                Kayıtları Temizle
              </button>
            )}
          </div>

          {filteredLogs.length === 0 ? (
            <div className="rounded-xl border border-white/[0.07] bg-black/30 p-8 text-center">
              <ShieldCheck className="mx-auto h-7 w-7 text-zinc-500" />
              <p className="mt-2 text-sm font-semibold text-zinc-200">Henüz moderasyon kaydı yok</p>
              <p className="mt-1 text-xs text-zinc-500">
                Yeni ihlaller anında SSE üzerinden bu ekrana düşer.
              </p>
            </div>
          ) : (
            <div className="space-y-2 max-h-[460px] overflow-y-auto pr-1">
              {filteredLogs.map((log) => {
                const cat = CATEGORY_META[log.category] || CATEGORY_META.spam;
                const status = ACTION_STATUS_META[log.actionStatus] || ACTION_STATUS_META.alert_only;
                const risk = RISK_META[log.severity] || RISK_META.medium;
                const escBadge = getEscalationBadge(log.escalationStage, log.muteDurationMinutes);
                const extraCats = (log.allCategories ?? []).filter((c) => c !== log.category);
                return (
                  <div
                    key={log.id}
                    className="rounded-xl border border-white/[0.08] bg-white/[0.025] p-3 text-xs space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                        <button
                          type="button"
                          onClick={() => void handleCopyUsername(log.uniqueId)}
                          title="Kullanıcı adını kopyala"
                          className="inline-flex items-center gap-1 font-bold text-white hover:text-[#7DD3FC] transition-colors truncate"
                        >
                          @{log.uniqueId}
                          {copiedUser === log.uniqueId ? (
                            <Check className="h-3 w-3 text-emerald-400" />
                          ) : (
                            <Copy className="h-3 w-3 text-zinc-500" />
                          )}
                        </button>
                        <span className="text-[10px] text-zinc-500">#{log.handle}</span>
                        <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${cat.badgeClass}`}>
                          {cat.label}
                        </span>
                        <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${risk.className}`}>
                          Risk: {risk.label}
                        </span>
                        {log.violationCount ? (
                          <span className="rounded border border-white/15 bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-mono-tabular text-zinc-200">
                            #{log.violationCount} ihlal
                          </span>
                        ) : null}
                        {escBadge && (
                          <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${escBadge.className}`}>
                            {escBadge.label}
                          </span>
                        )}
                        <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${status.className}`}>
                          {status.label}
                        </span>
                        {log.aiUsed && (
                          <span className="inline-flex items-center gap-1 rounded border border-[#A855F7]/40 bg-[#A855F7]/15 px-1.5 py-0.5 text-[10px] text-[#E9D5FF]">
                            <Sparkles className="h-2.5 w-2.5" />
                            Gemini{typeof log.aiLatencyMs === 'number' ? ` · ${log.aiLatencyMs}ms` : ''}
                          </span>
                        )}
                      </div>
                      <span className="text-[10px] font-mono-tabular text-zinc-500 shrink-0">
                        {new Date(log.detectedAt).toLocaleString('tr-TR')}
                      </span>
                    </div>

                    <p className="text-zinc-200 break-words bg-black/35 rounded-lg px-2.5 py-1.5 border border-white/[0.05]">
                      {log.messageText}
                    </p>

                    {extraCats.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1 text-[10px] text-zinc-400">
                        <span>Aynı mesajdaki diğer ihlaller:</span>
                        {extraCats.map((ec) => (
                          <span
                            key={ec}
                            className={`rounded border px-1.5 py-0.5 ${CATEGORY_META[ec]?.badgeClass || 'border-white/15 bg-white/5 text-zinc-300'}`}
                          >
                            {CATEGORY_META[ec]?.label || ec}
                          </span>
                        ))}
                      </div>
                    )}

                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-[11px] text-zinc-400">
                      <span>{log.reason}</span>
                      <span className="text-zinc-500">{log.actionDetail}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: USER VIOLATION HISTORY & MANUAL NOTES */}
      {tab === 'history' && (
        <div className="space-y-2.5 max-h-[480px] overflow-y-auto pr-1">
          {history.length === 0 ? (
            <div className="rounded-xl border border-white/[0.07] bg-black/30 p-8 text-center">
              <History className="mx-auto h-7 w-7 text-zinc-500" />
              <p className="mt-2 text-sm font-semibold text-zinc-200">Kullanıcı ihlal geçmişi boş</p>
            </div>
          ) : (
            history.map((u) => {
              const userKey = `${u.handle.toLowerCase()}::${u.uniqueId.toLowerCase()}`;
              const userNotes = notesByUser.get(userKey) ?? [];
              const isWhite = settings?.whitelistUsers.includes(u.uniqueId.toLowerCase()) ?? false;
              const isBlack = settings?.blacklistUsers.includes(u.uniqueId.toLowerCase()) ?? false;
              const risk = RISK_META[u.highestRiskLevel || 'low'] || RISK_META.low;
              const noteOpen = activeNoteUserKey === userKey;

              return (
                <div
                  key={userKey}
                  className="rounded-xl border border-white/[0.08] bg-white/[0.025] p-3 text-xs space-y-2.5"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleCopyUsername(u.uniqueId)}
                          title="Kullanıcı adını kopyala"
                          className="inline-flex items-center gap-1 font-bold text-white hover:text-[#7DD3FC]"
                        >
                          @{u.uniqueId}
                          {copiedUser === u.uniqueId ? (
                            <Check className="h-3 w-3 text-emerald-400" />
                          ) : (
                            <Copy className="h-3 w-3 text-zinc-500" />
                          )}
                        </button>
                        <span className="rounded bg-red-500/20 border border-red-500/35 px-1.5 py-0.5 text-[10px] font-mono-tabular font-bold text-red-200">
                          {u.totalViolations} ihlal
                        </span>
                        <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${risk.className}`}>
                          Risk: {risk.label}
                        </span>
                        <span className="text-[10px] text-zinc-500">#{u.handle}</span>
                        {u.activeCooldownUntil && (
                          <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 border border-amber-500/30 px-1.5 py-0.5 text-[10px] text-amber-200">
                            <Clock className="h-2.5 w-2.5" />
                            Bekleme: {new Date(u.activeCooldownUntil).toLocaleTimeString('tr-TR')}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap gap-1">
                        {Object.entries(u.categories).map(([catKey, count]) => {
                          const meta = CATEGORY_META[catKey as ModerationViolationCategory];
                          if (!meta || !count) return null;
                          return (
                            <span
                              key={catKey}
                              className={`rounded border px-1.5 py-0.5 text-[10px] ${meta.badgeClass}`}
                            >
                              {meta.label}: {count}
                            </span>
                          );
                        })}
                      </div>

                      <p className="text-zinc-300 break-words">{u.lastMessage}</p>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setActiveNoteUserKey(noteOpen ? null : userKey);
                          setNoteDraft('');
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#38BDF8]/35 bg-[#38BDF8]/10 px-2.5 py-1.5 text-[11px] font-semibold text-[#7DD3FC] hover:bg-[#38BDF8]/20"
                      >
                        <MessageSquarePlus className="h-3 w-3" />
                        Not ({userNotes.length})
                      </button>
                      <button
                        type="button"
                        disabled={isWhite || saving}
                        onClick={() => addListItem('whitelistUsers', u.uniqueId)}
                        className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-40"
                      >
                        <UserCheck className="h-3 w-3" />
                        {isWhite ? 'Muaf' : 'Beyaz Liste'}
                      </button>
                      <button
                        type="button"
                        disabled={isBlack || saving}
                        onClick={() => addListItem('blacklistUsers', u.uniqueId)}
                        className="inline-flex items-center gap-1 rounded-lg border border-fuchsia-500/35 bg-fuchsia-500/10 px-2.5 py-1.5 text-[11px] font-semibold text-fuchsia-200 hover:bg-fuchsia-500/20 disabled:opacity-40"
                      >
                        <Ban className="h-3 w-3" />
                        {isBlack ? 'Engelli' : 'Kara Liste'}
                      </button>
                    </div>
                  </div>

                  {/* Manual Moderator Notes */}
                  {(noteOpen || userNotes.length > 0) && (
                    <div className="border-t border-white/[0.06] pt-2.5 space-y-2">
                      {noteOpen && (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            void handleAddNote(u.handle, u.uniqueId);
                          }}
                          className="flex flex-col sm:flex-row gap-1.5"
                        >
                          <input
                            type="text"
                            value={noteDraft}
                            onChange={(e) => setNoteDraft(e.target.value)}
                            maxLength={400}
                            placeholder={`@${u.uniqueId} için manuel işlem notu ekle…`}
                            className="min-w-0 flex-1 rounded-lg border border-white/[0.12] bg-[#12121A] px-2.5 py-1.5 text-xs text-white placeholder-zinc-500 focus:border-[#38BDF8] focus:outline-none"
                          />
                          <button
                            type="submit"
                            disabled={saving || !noteDraft.trim()}
                            className="rounded-lg bg-gradient-to-r from-[#A855F7] to-[#38BDF8] px-3 py-1.5 text-xs font-bold text-white disabled:opacity-40"
                          >
                            Kaydet
                          </button>
                        </form>
                      )}

                      {userNotes.length > 0 && (
                        <div className="space-y-1">
                          {userNotes.map((n) => (
                            <div
                              key={n.id}
                              className="flex items-start justify-between gap-2 rounded-lg bg-black/35 border border-white/[0.06] px-2.5 py-1.5 text-[11px]"
                            >
                              <div className="min-w-0">
                                <p className="text-zinc-200 break-words">{n.note}</p>
                                <p className="text-[10px] text-zinc-500 mt-0.5">
                                  {n.author} · {new Date(n.createdAt).toLocaleString('tr-TR')}
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={() => void handleDeleteNote(n)}
                                aria-label="Notu sil"
                                className="text-zinc-500 hover:text-red-300 shrink-0 p-0.5"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* TAB 3: AI & RULES SETTINGS */}
      {tab === 'settings' && settings && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <ModToggleRow
              icon={<Sparkles className="h-4 w-4 text-[#C084FC]" />}
              title="Gemini AI Bağlam Sınıflandırıcı"
              description="Kural motorunun yakalayamadığı şüpheli Türkçe, İngilizce ve çok dilli mesajları (ironi, gizli küfür, tehdit, dolandırıcılık, reklam) bağlamıyla analiz eder."
              checked={settings.aiClassifierEnabled}
              onChange={(v) =>
                void patchSettings(
                  { aiClassifierEnabled: v },
                  v ? 'Gemini AI sınıflandırıcı açıldı.' : 'Gemini AI sınıflandırıcı kapatıldı.'
                )
              }
            />
            <ModToggleRow
              icon={<TrendingUp className="h-4 w-4 text-[#7DD3FC]" />}
              title="Kademeli Yaptırım Sistemi"
              description="1. ihlalde uyarı, 2. ihlalde kısa susturma önerisi, 3. ihlalde uzun susturma önerisi, 5. ihlalde kara liste önerisi üretir."
              checked={settings.escalationEnabled}
              onChange={(v) => void patchSettings({ escalationEnabled: v })}
            />
            <ModToggleRow
              icon={<ShieldAlert className="h-4 w-4 text-red-400" />}
              title="Spam Algılama"
              description="Tekrarlanan benzer mesajları ve emoji floodlarını tespit eder."
              checked={settings.spamEnabled}
              onChange={(v) => void patchSettings({ spamEnabled: v })}
            />
            <ModToggleRow
              icon={<MessageSquareWarning className="h-4 w-4 text-rose-400" />}
              title="Küfür, Hakaret ve Tehdit Tespiti"
              description="Türkçe karakter ve gizleme (0/1/3/nokta) normalizasyonu ile denetler."
              checked={settings.profanityEnabled}
              onChange={(v) => void patchSettings({ profanityEnabled: v })}
            />
            <ModToggleRow
              icon={<Link2 className="h-4 w-4 text-amber-400" />}
              title="Dolandırıcılık, Link ve Reklam Tespiti"
              description="Harici linkler, kısaltılmış URL’ler, bahis, ödeme avı ve hile reklamlarını yakalar."
              checked={settings.linkAdEnabled}
              onChange={(v) => void patchSettings({ linkAdEnabled: v })}
            />
            <ModToggleRow
              icon={<Ban className="h-4 w-4 text-purple-400" />}
              title="Otomatik Ceza Denemesi"
              description="TikTok API yetkisi varsa uygular; yetki yoksa sahte başarı göstermeden yalnızca öneri bildirir."
              checked={settings.autoPunishEnabled}
              onChange={(v) => void patchSettings({ autoPunishEnabled: v })}
            />
          </div>

          {/* Live Gemini Runtime Metrics */}
          {aiStats && (
            <div className="rounded-xl border border-[#A855F7]/30 bg-[#A855F7]/[0.06] p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-bold text-white">
                  <Sparkles className="h-4 w-4 text-[#C084FC]" />
                  <span>Gemini AI Çalışma Durumu ({aiStats.model})</span>
                </div>
                <span
                  className={`rounded border px-2 py-0.5 text-[10px] font-semibold ${
                    !geminiConfigured
                      ? 'border-amber-500/40 bg-amber-500/15 text-amber-200'
                      : aiStats.circuitOpenUntil
                      ? 'border-red-500/40 bg-red-500/15 text-red-200'
                      : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                  }`}
                >
                  {!geminiConfigured
                    ? 'Sunucu anahtarı tanımlı değil (kural motoru aktif)'
                    : aiStats.circuitOpenUntil
                    ? 'Geçici koruma modu (kural motoru aktif)'
                    : 'Hazır · Backend Proxy'}
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-[11px]">
                <MiniMetric label="API İsteği" value={`${aiStats.totalRequests}`} />
                <MiniMetric label="Önbellek İsabeti" value={`${aiStats.cacheHits}`} />
                <MiniMetric label="Kuyruk" value={`${aiStats.queueDepth}/${aiStats.maxQueueSize}`} />
                <MiniMetric label="Ort. Gecikme" value={`${aiStats.avgLatencyMs} ms`} />
                <MiniMetric label="Rate Limit" value={`${aiStats.rateLimitedCount}`} />
                <MiniMetric label="Hata" value={`${aiStats.errorCount}`} />
              </div>
              {aiStats.lastError && (
                <p className="text-[10px] text-amber-200/90 break-words">
                  Son hata: {aiStats.lastError}
                </p>
              )}
            </div>
          )}

          {/* Escalation Thresholds */}
          {settings.escalationEnabled && (
            <div className="border-t border-white/[0.07] pt-4 space-y-2.5">
              <p className="text-xs font-bold text-white">Kademeli Yaptırım Eşikleri</p>
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
                <NumberSelect
                  label="Uyarı Eşiği"
                  value={settings.escalationWarnThreshold}
                  options={[1, 2, 3]}
                  format={(n) => `${n}. ihlal`}
                  onChange={(n) => void patchSettings({ escalationWarnThreshold: n })}
                />
                <NumberSelect
                  label="Kısa Susturma Eşiği"
                  value={settings.escalationShortMuteThreshold}
                  options={[1, 2, 3, 4]}
                  format={(n) => `${n}. ihlal`}
                  onChange={(n) => void patchSettings({ escalationShortMuteThreshold: n })}
                />
                <NumberSelect
                  label="Kısa Susturma Süresi"
                  value={settings.escalationShortMuteMinutes}
                  options={[1, 2, 3, 5]}
                  format={(n) => `${n} dk`}
                  onChange={(n) => void patchSettings({ escalationShortMuteMinutes: n })}
                />
                <NumberSelect
                  label="Uzun Susturma Süresi"
                  value={settings.escalationLongMuteMinutes}
                  options={[3, 5, 10, 15, 30]}
                  format={(n) => `${n} dk (${settings.escalationLongMuteThreshold}.+ ihlal)`}
                  onChange={(n) => void patchSettings({ escalationLongMuteMinutes: n })}
                />
                <NumberSelect
                  label="Kara Liste Önerisi"
                  value={settings.escalationBlacklistThreshold}
                  options={[4, 5, 6, 8, 10]}
                  format={(n) => `${n}. ihlal`}
                  onChange={(n) => void patchSettings({ escalationBlacklistThreshold: n })}
                />
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 border-t border-white/[0.07] pt-4">
            <NumberSelect
              label="Spam Tekrar Eşiği"
              value={settings.spamThreshold}
              options={[2, 3, 4, 5]}
              format={(n) => `${n} mesaj`}
              onChange={(n) => void patchSettings({ spamThreshold: n })}
            />
            <NumberSelect
              label="Analiz Penceresi"
              value={settings.spamWindowMs}
              options={[3000, 5000, 10000, 15000]}
              format={(n) => `${n / 1000} saniye`}
              onChange={(n) => void patchSettings({ spamWindowMs: n })}
            />
            <NumberSelect
              label="İzin Verilen Ara Mesaj"
              value={settings.spamMaxIntervening}
              options={[0, 1, 2]}
              format={(n) => (n === 0 ? 'Ardışık (0)' : `En fazla ${n}`)}
              onChange={(n) => void patchSettings({ spamMaxIntervening: n })}
            />
            <NumberSelect
              label="Varsayılan Susturma"
              value={settings.muteDurationMinutes}
              options={[1, 3, 5, 10, 15, 30, 60]}
              format={(n) => `${n} dakika`}
              onChange={(n) => void patchSettings({ muteDurationMinutes: n })}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.07] pt-3 text-xs text-zinc-400">
            <span>
              Tekrar ceza bekleme süresi: <strong className="text-zinc-200">{settings.punishmentCooldownSec} sn</strong> · Yayıncı, moderatör ve beyaz liste her zaman korunur.
            </span>
            <button
              type="button"
              onClick={() => void handleResetSettings()}
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.12] px-3 py-1.5 text-xs font-semibold text-zinc-200 hover:border-[#A855F7]/50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Varsayılana Dön
            </button>
          </div>
        </div>
      )}

      {/* TAB 4: LISTS */}
      {tab === 'lists' && settings && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <EditableListCard
            title="Yasaklı Kelimeler"
            placeholder="kelime veya ifade…"
            value={newBannedWord}
            onValueChange={setNewBannedWord}
            items={settings.bannedWords}
            tone="orange"
            onAdd={() => addListItem('bannedWords', newBannedWord)}
            onRemove={(w) => removeListItem('bannedWords', w)}
          />
          <EditableListCard
            title="Beyaz Liste (Muaf)"
            placeholder="@kullaniciadi"
            value={newWhitelistUser}
            onValueChange={setNewWhitelistUser}
            items={settings.whitelistUsers}
            tone="emerald"
            onAdd={() => addListItem('whitelistUsers', newWhitelistUser)}
            onRemove={(u) => removeListItem('whitelistUsers', u)}
          />
          <EditableListCard
            title="Kara Liste"
            placeholder="@kullaniciadi"
            value={newBlacklistUser}
            onValueChange={setNewBlacklistUser}
            items={settings.blacklistUsers}
            tone="fuchsia"
            onAdd={() => addListItem('blacklistUsers', newBlacklistUser)}
            onRemove={(u) => removeListItem('blacklistUsers', u)}
          />
        </div>
      )}
    </section>
  );
}

function StatCard({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone: 'neutral' | 'red' | 'rose' | 'amber' | 'emerald' | 'purple';
}) {
  const colors = {
    neutral: 'border-white/[0.08] bg-white/[0.03] text-white',
    red: 'border-red-500/30 bg-red-500/[0.07] text-red-200',
    rose: 'border-rose-500/30 bg-rose-500/[0.07] text-rose-200',
    amber: 'border-amber-500/30 bg-amber-500/[0.07] text-amber-200',
    emerald: 'border-emerald-500/30 bg-emerald-500/[0.07] text-emerald-200',
    purple: 'border-purple-500/30 bg-purple-500/[0.07] text-purple-200',
  }[tone];

  return (
    <div className={`rounded-xl border px-2.5 py-2 ${colors}`}>
      <p className="text-[10px] font-medium text-zinc-400 truncate">{label}</p>
      <p className="mt-0.5 font-mono-tabular text-base sm:text-lg font-bold">{value}</p>
    </div>
  );
}

function MiniMetric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-white/[0.08] bg-black/30 px-2.5 py-1.5">
      <p className="text-[9px] text-zinc-500 truncate">{label}</p>
      <p className="font-mono-tabular text-xs font-bold text-white">{value}</p>
    </div>
  );
}

function ModToggleRow({
  icon,
  title,
  description,
  checked,
  onChange,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-3 rounded-xl border border-white/[0.08] bg-white/[0.025] p-3">
      <div className="flex items-start gap-2.5 min-w-0">
        <span className="mt-0.5 shrink-0">{icon}</span>
        <div className="min-w-0">
          <p className="text-xs font-semibold text-white">{title}</p>
          <p className="text-[11px] text-zinc-400 mt-0.5 leading-relaxed">{description}</p>
        </div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`relative h-5 w-9 rounded-full transition-colors shrink-0 mt-0.5 ${
          checked ? 'bg-gradient-to-r from-[#A855F7] to-[#38BDF8]' : 'bg-white/15'
        }`}
      >
        <span
          className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white transition-transform ${
            checked ? 'translate-x-4' : 'translate-x-0'
          }`}
        />
      </button>
    </div>
  );
}

function NumberSelect({
  label,
  value,
  options,
  format,
  onChange,
}: {
  label: string;
  value: number;
  options: number[];
  format: (n: number) => string;
  onChange: (n: number) => void;
}) {
  return (
    <label className="block space-y-1">
      <span className="text-[11px] font-medium text-zinc-400">{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full rounded-lg border border-white/[0.12] bg-[#13131C] px-2.5 py-2 text-xs text-white focus:border-[#38BDF8] focus:outline-none"
      >
        {options.map((n) => (
          <option key={n} value={n}>
            {format(n)}
          </option>
        ))}
      </select>
    </label>
  );
}

function EditableListCard({
  title,
  placeholder,
  value,
  onValueChange,
  items,
  tone,
  onAdd,
  onRemove,
}: {
  title: string;
  placeholder: string;
  value: string;
  onValueChange: (v: string) => void;
  items: string[];
  tone: 'orange' | 'emerald' | 'fuchsia';
  onAdd: () => void;
  onRemove: (item: string) => void;
}) {
  const chipTone = {
    orange: 'border-orange-500/35 bg-orange-500/15 text-orange-200',
    emerald: 'border-emerald-500/35 bg-emerald-500/15 text-emerald-200',
    fuchsia: 'border-fuchsia-500/35 bg-fuchsia-500/15 text-fuchsia-200',
  }[tone];

  return (
    <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-3.5 space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-bold text-white">{title}</h3>
        <span className="text-[10px] font-mono-tabular text-zinc-500">{items.length}</span>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onAdd();
        }}
        className="flex gap-1.5"
      >
        <input
          type="text"
          value={value}
          onChange={(e) => onValueChange(e.target.value)}
          placeholder={placeholder}
          className="min-w-0 flex-1 rounded-lg border border-white/[0.12] bg-[#12121A] px-2.5 py-1.5 text-xs text-white placeholder-zinc-500 focus:border-[#38BDF8] focus:outline-none"
        />
        <button
          type="submit"
          className="inline-flex items-center justify-center rounded-lg bg-white/[0.1] px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-white/[0.18]"
          aria-label={`${title} listesine ekle`}
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </form>
      <div className="flex flex-wrap gap-1.5 max-h-40 overflow-y-auto">
        {items.length === 0 ? (
          <span className="text-[11px] text-zinc-500">Liste boş.</span>
        ) : (
          items.map((item) => (
            <span
              key={item}
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] ${chipTone}`}
            >
              {item}
              <button
                type="button"
                onClick={() => onRemove(item)}
                aria-label={`${item} sil`}
                className="hover:text-white"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))
        )}
      </div>
    </div>
  );
}
