import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  History,
  Link2,
  ListFilter,
  MessageSquareWarning,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Sliders,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import type {
  ModerationActionRecord,
  ModerationActionStatus,
  ModerationCapabilityStatus,
  ModerationSettings,
  ModerationStats,
  ModerationUserHistorySummary,
  ModerationViolationCategory,
} from '../types.ts';
import { apiUrl } from '../utils/api.ts';

type ModTab = 'logs' | 'history' | 'settings' | 'lists';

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
    label: 'Küfür / Hakaret',
    badgeClass: 'bg-rose-500/20 text-rose-200 border-rose-500/45',
  },
  harassment: {
    label: 'Taciz / Tehdit',
    badgeClass: 'bg-red-600/30 text-red-100 border-red-400/60',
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

const ACTION_STATUS_META: Record<
  ModerationActionStatus,
  { label: string; className: string }
> = {
  applied: {
    label: 'Susturma Uygulandı',
    className: 'bg-emerald-500/20 text-emerald-200 border-emerald-500/40',
  },
  unsupported_no_api_permission: {
    label: 'API Yetkisi Yok · Bildirildi',
    className: 'bg-amber-500/20 text-amber-200 border-amber-500/40',
  },
  failed: {
    label: 'İşlem Başarısız · Bildirildi',
    className: 'bg-red-500/20 text-red-200 border-red-500/45',
  },
  alert_only: {
    label: 'Yalnızca Uyarı',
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

export function ModerationPanel({
  defaultHandle,
  onToast,
  onClose,
  compact = false,
}: ModerationPanelProps) {
  const [tab, setTab] = useState<ModTab>('logs');
  const [settings, setSettings] = useState<ModerationSettings | null>(null);
  const [capabilities, setCapabilities] = useState<ModerationCapabilityStatus | null>(null);
  const [stats, setStats] = useState<ModerationStats | null>(null);
  const [logs, setLogs] = useState<ModerationActionRecord[]>([]);
  const [history, setHistory] = useState<ModerationUserHistorySummary[]>([]);
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [roomFilter, setRoomFilter] = useState<string>(defaultHandle || '');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [newBannedWord, setNewBannedWord] = useState('');
  const [newWhitelistUser, setNewWhitelistUser] = useState('');
  const [newBlacklistUser, setNewBlacklistUser] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const qs = roomFilter ? `?handle=${encodeURIComponent(roomFilter)}` : '';
      const logQs = new URLSearchParams();
      if (roomFilter) logQs.set('handle', roomFilter);
      if (categoryFilter && categoryFilter !== 'all') logQs.set('category', categoryFilter);
      logQs.set('limit', '80');

      const [settingsRes, statsRes, logsRes, historyRes] = await Promise.all([
        fetch(apiUrl('/api/moderation/settings')),
        fetch(apiUrl(`/api/moderation/stats${qs}`)),
        fetch(apiUrl(`/api/moderation/logs?${logQs.toString()}`)),
        fetch(apiUrl(`/api/moderation/history${qs ? `${qs}&limit=50` : '?limit=50'}`)),
      ]);

      if (settingsRes.ok) {
        const d = (await settingsRes.json()) as {
          settings?: ModerationSettings;
          capabilities?: ModerationCapabilityStatus;
        };
        if (d.settings) setSettings(d.settings);
        if (d.capabilities) setCapabilities(d.capabilities);
      }
      if (statsRes.ok) {
        const d = (await statsRes.json()) as {
          stats?: ModerationStats;
          capabilities?: ModerationCapabilityStatus;
        };
        if (d.stats) setStats(d.stats);
        if (d.capabilities) setCapabilities(d.capabilities);
      }
      if (logsRes.ok) {
        const d = (await logsRes.json()) as { logs?: ModerationActionRecord[] };
        setLogs(d.logs ?? []);
      }
      if (historyRes.ok) {
        const d = (await historyRes.json()) as { history?: ModerationUserHistorySummary[] };
        setHistory(d.history ?? []);
      }
    } catch {
      onToast('Moderasyon verileri yüklenemedi.');
    } finally {
      setLoading(false);
    }
  }, [roomFilter, categoryFilter, onToast]);

  useEffect(() => {
    void loadAll();
    const timer = window.setInterval(() => {
      if (!document.hidden) void loadAll();
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [loadAll]);

  const patchSettings = async (partial: Partial<ModerationSettings>, toastMsg?: string) => {
    setSaving(true);
    try {
      const res = await fetch(apiUrl('/api/moderation/settings'), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(partial),
      });
      const data = (await res.json()) as {
        settings?: ModerationSettings;
        capabilities?: ModerationCapabilityStatus;
      };
      if (res.ok && data.settings) {
        setSettings(data.settings);
        if (data.capabilities) setCapabilities(data.capabilities);
        if (toastMsg) onToast(toastMsg);
      } else {
        onToast('Ayar güncellenemedi.');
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
      const res = await fetch(apiUrl('/api/moderation/settings/reset'), { method: 'POST' });
      const data = (await res.json()) as { settings?: ModerationSettings };
      if (res.ok && data.settings) {
        setSettings(data.settings);
        onToast('Moderasyon ayarları varsayılana sıfırlandı.');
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
      const res = await fetch(apiUrl(`/api/moderation/logs${qs}`), { method: 'DELETE' });
      if (res.ok) {
        setLogs([]);
        setHistory([]);
        onToast('Moderasyon kayıtları temizlendi.');
        void loadAll();
      }
    } catch {
      onToast('Kayıtlar temizlenemedi.');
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

  const modEnabled = settings?.enabled ?? false;
  const officialMute = capabilities?.officialMuteSupported ?? false;

  return (
    <section
      aria-label="LODER AI Moderatör Paneli"
      className={`rounded-2xl border border-white/[0.1] bg-[#09090F] ${
        compact ? 'p-3.5 sm:p-4' : 'p-4 sm:p-6'
      } shadow-2xl space-y-4`}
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
              <h2 className="font-display text-lg font-bold text-white">
                LODER AI Moderatör
              </h2>
              <span
                className={`rounded-md border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                  modEnabled
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                    : 'border-zinc-500/40 bg-zinc-500/15 text-zinc-300'
                }`}
              >
                {modEnabled ? 'Aktif' : 'Kapalı'}
              </span>
              {stats && (
                <span
                  className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold ${
                    stats.safeModeActive
                      ? 'border-amber-500/35 bg-amber-500/10 text-amber-200'
                      : 'border-[#38BDF8]/35 bg-[#38BDF8]/10 text-[#7DD3FC]'
                  }`}
                >
                  {stats.safeModeActive
                    ? 'Güvenli Mod (Yayın Bekleniyor)'
                    : `${stats.connectedRooms.length} Oda Bağlı`}
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-zinc-400">
              Spam (5 sn / 3 tekrar, en fazla 1 ara mesaj), küfür/taciz, şüpheli bağlantı ve reklam denetimi.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            role="switch"
            aria-checked={modEnabled}
            disabled={!settings || saving}
            onClick={() => void patchSettings({ enabled: !modEnabled }, modEnabled ? 'AI Moderatör kapatıldı.' : 'AI Moderatör açıldı.')}
            className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-bold transition-colors disabled:opacity-50 ${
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
            onClick={() => void loadAll()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.12] bg-white/[0.05] px-3 py-2 text-xs font-semibold text-zinc-200 hover:border-[#38BDF8]/50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Yenile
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
        className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs ${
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
            'TikTok resmî Login Kit API’si canlı yayında kullanıcı susturma/ban yetkisi vermez. Hiçbir işlem sahte olarak başarılı gösterilmez.'}
        </div>
      </div>

      {/* Live Moderation Statistics */}
      {stats && (
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-6">
          <StatCard label="Analiz Edilen" value={stats.totalEvaluatedMessages} tone="neutral" />
          <StatCard label="Toplam İhlal" value={stats.totalViolations} tone="red" />
          <StatCard label="Spam" value={stats.byCategory.spam ?? 0} tone="red" />
          <StatCard
            label="Küfür / Taciz"
            value={(stats.byCategory.profanity ?? 0) + (stats.byCategory.harassment ?? 0)}
            tone="rose"
          />
          <StatCard
            label="Link / Reklam"
            value={(stats.byCategory.scam_link ?? 0) + (stats.byCategory.advertising ?? 0)}
            tone="amber"
          />
          <StatCard
            label={officialMute ? 'Uygulanan Ceza' : 'Bildirilen (API Yok)'}
            value={officialMute ? stats.appliedCount : stats.unsupportedCount}
            tone={officialMute ? 'emerald' : 'amber'}
          />
        </div>
      )}

      {/* Sub-navigation tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] pb-2">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {(
            [
              { id: 'logs', label: `İşlem Kayıtları (${logs.length})`, icon: ListFilter },
              { id: 'history', label: `İhlal Geçmişi (${history.length})`, icon: History },
              { id: 'settings', label: 'Kurallar & 5 dk Susturma', icon: Sliders },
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
          className="rounded-lg border border-white/[0.12] bg-[#12121A] px-2.5 py-1 text-xs text-white placeholder-zinc-500 focus:border-[#38BDF8] focus:outline-none w-44"
        />
      </div>

      {/* TAB 1: LOGS */}
      {tab === 'logs' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'all', label: 'Tümü' },
                  { id: 'spam', label: 'Spam' },
                  { id: 'profanity', label: 'Küfür' },
                  { id: 'harassment', label: 'Taciz' },
                  { id: 'scam_link', label: 'Link' },
                  { id: 'advertising', label: 'Reklam' },
                  { id: 'blacklisted_word', label: 'Yasaklı' },
                  { id: 'blacklisted_user', label: 'Kara Liste' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setCategoryFilter(f.id)}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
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
                className="inline-flex items-center gap-1 rounded-lg border border-white/[0.1] px-2.5 py-1 text-[11px] text-zinc-300 hover:border-red-500/50 hover:text-red-200"
              >
                <Trash2 className="h-3 w-3" />
                Kayıtları Temizle
              </button>
            )}
          </div>

          {logs.length === 0 ? (
            <div className="rounded-xl border border-white/[0.07] bg-black/30 p-8 text-center">
              <ShieldCheck className="mx-auto h-7 w-7 text-zinc-500" />
              <p className="mt-2 text-sm font-semibold text-zinc-200">Henüz moderasyon kaydı yok</p>
              <p className="mt-1 text-xs text-zinc-500">
                Canlı yayında spam, küfür, taciz veya şüpheli bağlantı algılandığında gerçek kayıtlar burada görünür.
              </p>
            </div>
          ) : (
            <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
              {logs.map((log) => {
                const cat = CATEGORY_META[log.category] || CATEGORY_META.spam;
                const status = ACTION_STATUS_META[log.actionStatus] || ACTION_STATUS_META.alert_only;
                return (
                  <div
                    key={log.id}
                    className="rounded-xl border border-white/[0.08] bg-white/[0.025] p-3 text-xs space-y-1.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                        <span className="font-bold text-white truncate">@{log.uniqueId}</span>
                        <span className="text-[10px] text-zinc-500">#{log.handle}</span>
                        <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${cat.badgeClass}`}>
                          {cat.label}
                        </span>
                        <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${status.className}`}>
                          {status.label}
                        </span>
                      </div>
                      <span className="text-[10px] font-mono-tabular text-zinc-500 shrink-0">
                        {new Date(log.detectedAt).toLocaleString('tr-TR')}
                      </span>
                    </div>
                    <p className="text-zinc-200 break-words bg-black/35 rounded-lg px-2.5 py-1.5 border border-white/[0.05]">
                      {log.messageText}
                    </p>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
                      <span>
                        {log.reason} · Hedef: {log.muteDurationMinutes} dk susturma
                      </span>
                      <span className="text-zinc-500">{log.actionDetail}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: USER VIOLATION HISTORY */}
      {tab === 'history' && (
        <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
          {history.length === 0 ? (
            <div className="rounded-xl border border-white/[0.07] bg-black/30 p-8 text-center">
              <History className="mx-auto h-7 w-7 text-zinc-500" />
              <p className="mt-2 text-sm font-semibold text-zinc-200">Kullanıcı ihlal geçmişi boş</p>
            </div>
          ) : (
            history.map((u) => {
              const isWhite = settings?.whitelistUsers.includes(u.uniqueId.toLowerCase()) ?? false;
              const isBlack = settings?.blacklistUsers.includes(u.uniqueId.toLowerCase()) ?? false;
              return (
                <div
                  key={`${u.handle}-${u.uniqueId}`}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-white/[0.025] p-3 text-xs"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-white">@{u.uniqueId}</span>
                      <span className="rounded bg-red-500/20 border border-red-500/35 px-1.5 py-0.5 text-[10px] font-mono-tabular font-bold text-red-200">
                        {u.totalViolations} ihlal
                      </span>
                      <span className="text-[10px] text-zinc-500">@{u.handle}</span>
                      {u.activeCooldownUntil && (
                        <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 border border-amber-500/30 px-1.5 py-0.5 text-[10px] text-amber-200">
                          <Clock className="h-2.5 w-2.5" />
                          Bekleme: {new Date(u.activeCooldownUntil).toLocaleTimeString('tr-TR')}
                        </span>
                      )}
                    </div>
                    <p className="text-zinc-300 truncate">{u.lastMessage}</p>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={isWhite || saving}
                      onClick={() => addListItem('whitelistUsers', u.uniqueId)}
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-40"
                    >
                      <UserCheck className="h-3 w-3" />
                      {isWhite ? 'Muaf' : 'Beyaz Liste'}
                    </button>
                    <button
                      type="button"
                      disabled={isBlack || saving}
                      onClick={() => addListItem('blacklistUsers', u.uniqueId)}
                      className="inline-flex items-center gap-1 rounded-lg border border-fuchsia-500/35 bg-fuchsia-500/10 px-2.5 py-1 text-[11px] font-semibold text-fuchsia-200 hover:bg-fuchsia-500/20 disabled:opacity-40"
                    >
                      <Ban className="h-3 w-3" />
                      {isBlack ? 'Engelli' : 'Kara Liste'}
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* TAB 3: SETTINGS */}
      {tab === 'settings' && settings && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <ModToggleRow
              icon={<ShieldAlert className="h-4 w-4 text-red-400" />}
              title="Spam Algılama"
              description="Tekrarlanan benzer mesajları ve emoji floodlarını tespit eder."
              checked={settings.spamEnabled}
              onChange={(v) => void patchSettings({ spamEnabled: v })}
            />
            <ModToggleRow
              icon={<MessageSquareWarning className="h-4 w-4 text-rose-400" />}
              title="Küfür, Hakaret ve Taciz Tespiti"
              description="Türkçe karakter ve gizleme (0/1/3/nokta) normalizasyonu ile denetler."
              checked={settings.profanityEnabled}
              onChange={(v) => void patchSettings({ profanityEnabled: v })}
            />
            <ModToggleRow
              icon={<Link2 className="h-4 w-4 text-amber-400" />}
              title="Şüpheli Bağlantı ve Reklam Tespiti"
              description="Harici linkler, kısaltılmış URL’ler, bahis ve hile reklamlarını yakalar."
              checked={settings.linkAdEnabled}
              onChange={(v) => void patchSettings({ linkAdEnabled: v })}
            />
            <ModToggleRow
              icon={<Ban className="h-4 w-4 text-purple-400" />}
              title="Otomatik Ceza Denemesi (5 dk Susturma)"
              description="TikTok API yetkisi varsa susturur; yetki yoksa sahte başarı göstermeden bildirir."
              checked={settings.autoPunishEnabled}
              onChange={(v) => void patchSettings({ autoPunishEnabled: v })}
            />
          </div>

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
              label="Hedef Susturma Süresi"
              value={settings.muteDurationMinutes}
              options={[1, 3, 5, 10, 15, 30, 60]}
              format={(n) => `${n} dakika`}
              onChange={(n) => void patchSettings({ muteDurationMinutes: n })}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.07] pt-3 text-xs text-zinc-400">
            <span>
              Tekrar ceza engelleme süresi: <strong className="text-zinc-200">{settings.punishmentCooldownSec} sn</strong> · Yayıncı, moderatör ve beyaz liste her zaman korunur.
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
  tone: 'neutral' | 'red' | 'rose' | 'amber' | 'emerald';
}) {
  const colors = {
    neutral: 'border-white/[0.08] bg-white/[0.03] text-white',
    red: 'border-red-500/30 bg-red-500/[0.07] text-red-200',
    rose: 'border-rose-500/30 bg-rose-500/[0.07] text-rose-200',
    amber: 'border-amber-500/30 bg-amber-500/[0.07] text-amber-200',
    emerald: 'border-emerald-500/30 bg-emerald-500/[0.07] text-emerald-200',
  }[tone];

  return (
    <div className={`rounded-xl border px-3 py-2.5 ${colors}`}>
      <p className="text-[10px] font-medium text-zinc-400 truncate">{label}</p>
      <p className="mt-0.5 font-mono-tabular text-lg font-bold">{value}</p>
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
