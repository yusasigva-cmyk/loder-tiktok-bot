import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BadgeCheck,
  Check,
  Copy,
  ExternalLink,
  LogIn,
  LogOut,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  UserCheck,
} from 'lucide-react';
import type { TikTokAuthStatus } from '../types.ts';
import { formatCompactNumber, formatTurkishDate, isSafeExternalUrl } from '../utils/format.ts';
import { getOAuthApiOrigin, isAllowedOAuthOrigin, oauthApiUrl } from '../utils/api.ts';

interface TikTokAccountCardProps {
  authStatus: TikTokAuthStatus | null;
  isLoading: boolean;
  connectionError?: string | null;
  onRefreshStatus: () => Promise<void>;
  onToast: (msg: string) => void;
}

export function TikTokAccountCard({
  authStatus,
  isLoading,
  connectionError = null,
  onRefreshStatus,
  onToast,
}: TikTokAccountCardProps) {
  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const [busyAction, setBusyAction] = useState<'login' | 'refresh' | 'logout' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copiedUri, setCopiedUri] = useState(false);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      // Strictly validate origin (same-origin or configured backend origin) and popup source
      if (!isAllowedOAuthOrigin(event.origin)) return;
      if (popupRef.current && event.source !== popupRef.current) return;
      const data = event.data as { type?: string; error?: string } | null;
      if (!data || typeof data.type !== 'string') return;

      if (data.type === 'OAUTH_AUTH_SUCCESS') {
        stopPolling();
        popupRef.current = null;
        setBusyAction(null);
        setActionError(null);
        void onRefreshStatus();
        onToast('TikTok hesabınız başarıyla bağlandı.');
      } else if (data.type === 'OAUTH_AUTH_ERROR') {
        stopPolling();
        popupRef.current = null;
        setBusyAction(null);
        setActionError(data.error || 'TikTok yetkilendirmesi tamamlanamadı.');
      }
    };

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      stopPolling();
    };
  }, [onRefreshStatus, onToast, stopPolling]);

  const handleLogin = async () => {
    setActionError(null);
    setBusyAction('login');
    try {
      const res = await fetch(oauthApiUrl('/api/auth/url'), {
        method: 'GET',
        credentials: 'include',
      });
      const data = (await res.json().catch(() => ({}))) as {
        url?: string;
        error?: string;
      };
      if (!res.ok || !data.url) {
        setActionError(data.error || 'TikTok giriş bağlantısı hazırlanamadı.');
        setBusyAction(null);
        return;
      }

      const popup = window.open(
        data.url,
        'tiktok_oauth',
        'width=600,height=720,menubar=no,toolbar=no,location=yes,resizable=yes,scrollbars=yes'
      );
      if (!popup) {
        setActionError(
          'Açılır pencere (popup) engellendi. Lütfen bu site için açılır pencerelere izin verip tekrar deneyin.'
        );
        setBusyAction(null);
        return;
      }
      popupRef.current = popup;
      stopPolling();
      pollTimerRef.current = window.setInterval(() => {
        if (!popupRef.current || popupRef.current.closed) {
          stopPolling();
          popupRef.current = null;
          setBusyAction(null);
          void onRefreshStatus();
        }
      }, 900);
    } catch {
      setActionError('Sunucuya ulaşılamadı. Bağlantınızı kontrol edip yeniden deneyin.');
      setBusyAction(null);
    }
  };

  const handleRefreshToken = async () => {
    setActionError(null);
    setBusyAction('refresh');
    try {
      const res = await fetch(oauthApiUrl('/api/auth/refresh'), {
        method: 'POST',
        credentials: 'include',
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setActionError(data.error || 'Oturum yenilenemedi.');
      } else {
        onToast('TikTok oturumu ve profil bilgileri yenilendi.');
      }
      await onRefreshStatus();
    } catch {
      setActionError('Oturum yenileme sırasında bağlantı hatası oluştu.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleLogout = async () => {
    setActionError(null);
    setBusyAction('logout');
    try {
      const res = await fetch(oauthApiUrl('/api/auth/logout'), {
        method: 'POST',
        credentials: 'include',
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setActionError(data.error || 'Hesap bağlantısı kesilemedi.');
      } else {
        onToast('TikTok hesap bağlantısı güvenli şekilde kesildi.');
      }
      await onRefreshStatus();
    } catch {
      setActionError('Bağlantı kesilirken ağ hatası oluştu.');
    } finally {
      setBusyAction(null);
    }
  };

  const rawRedirectUri = authStatus?.redirectUri || '';
  const callbackUrl =
    rawRedirectUri && !/ais-(?:dev|pre)-[^/]+\.run\.app/i.test(rawRedirectUri)
      ? rawRedirectUri
      : `${getOAuthApiOrigin()}/auth/callback`;

  const handleCopyCallback = async () => {
    try {
      await navigator.clipboard.writeText(callbackUrl);
      setCopiedUri(true);
      onToast('OAuth callback adresi kopyalandı.');
      window.setTimeout(() => setCopiedUri(false), 1800);
    } catch {
      onToast('Adres kopyalanamadı.');
    }
  };

  const user = authStatus?.user ?? null;
  const configured = authStatus?.configured ?? false;
  const authenticated = Boolean(authStatus?.authenticated && user);
  const safeProfileUrl =
    user?.profileUrl && isSafeExternalUrl(user.profileUrl)
      ? user.profileUrl
      : null;

  return (
    <section
      aria-label="Resmî TikTok Hesap Bağlantısı"
      className="mt-5 rounded-2xl border border-white/[0.1] bg-gradient-to-br from-[#0E0B18] via-[#0B0B11] to-[#08121B] p-4 sm:p-5 shadow-xl"
    >
      <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
        {/* Left: Brand / Connected Account */}
        <div className="flex items-start gap-3.5 min-w-0">
          {authenticated && user?.avatarProxyUrl ? (
            <img
              src={oauthApiUrl(user.avatarProxyUrl)}
              alt={user.displayName}
              referrerPolicy="no-referrer"
              className="h-14 w-14 rounded-2xl object-cover border border-[#38BDF8]/40 shrink-0"
            />
          ) : (
            <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border border-[#A855F7]/35 bg-[#A855F7]/15 text-[#E9D5FF]">
              {authenticated ? (
                <UserCheck className="h-6 w-6 text-[#38BDF8]" />
              ) : (
                <ShieldCheck className="h-6 w-6" />
              )}
            </div>
          )}

          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-base font-bold text-white">
                {authenticated && user
                  ? user.displayName
                  : 'Resmî TikTok Hesap Girişi (OAuth 2.0)'}
              </h2>
              {authenticated && user?.isVerified && (
                <BadgeCheck className="h-4 w-4 text-[#38BDF8] shrink-0" />
              )}
              <span
                className={`rounded-md px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                  authenticated
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
                    : authStatus?.sessionStatus === 'expired'
                    ? 'bg-amber-500/20 text-amber-200 border border-amber-500/35'
                    : configured
                    ? 'bg-[#38BDF8]/15 text-[#7DD3FC] border border-[#38BDF8]/30'
                    : 'bg-white/[0.08] text-zinc-300 border border-white/10'
                }`}
              >
                {authenticated
                  ? 'Bağlı'
                  : authStatus?.sessionStatus === 'expired'
                  ? 'Oturum Süresi Doldu'
                  : configured
                  ? 'Girişe Hazır'
                  : connectionError
                  ? 'CORS / Bağlantı Bekliyor'
                  : 'Uygulama Ayarı Bekliyor'}
              </span>
            </div>

            {authenticated && user ? (
              <>
                <p className="text-xs font-mono-tabular text-[#7DD3FC] flex flex-wrap items-center gap-2">
                  <span>{user.username ? `@${user.username}` : `ID: ${user.openId.slice(0, 12)}…`}</span>
                  {safeProfileUrl && (
                    <a
                      href={safeProfileUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-zinc-300 hover:text-white underline underline-offset-2"
                    >
                      Profili Aç
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </p>
                {user.bio && (
                  <p className="text-xs text-zinc-300 line-clamp-2 max-w-xl">{user.bio}</p>
                )}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-[11px] font-mono-tabular text-zinc-400">
                  {user.followerCount !== null && (
                    <span>{formatCompactNumber(user.followerCount)} takipçi</span>
                  )}
                  {user.followingCount !== null && (
                    <span>{formatCompactNumber(user.followingCount)} takip</span>
                  )}
                  {user.likesCount !== null && (
                    <span>{formatCompactNumber(user.likesCount)} beğeni</span>
                  )}
                  {user.videoCount !== null && (
                    <span>{formatCompactNumber(user.videoCount)} video</span>
                  )}
                  {authStatus?.expiresAt && (
                    <span>Bitiş: {formatTurkishDate(authStatus.expiresAt)}</span>
                  )}
                </div>
                {authStatus?.grantedScopes && authStatus.grantedScopes.length > 0 && (
                  <p className="text-[10px] font-mono-tabular text-zinc-500">
                    Verilen izinler: {authStatus.grantedScopes.join(', ')}
                  </p>
                )}
              </>
            ) : (
              <p className="text-xs text-zinc-400 max-w-xl leading-relaxed">
                TikTok’un resmî OAuth 2.0 Login Kit akışı (PKCE + CSRF koruması + şifreli sunucu oturumu)
                ile güvenli giriş yapın. Parola veya tarayıcı çerezi hiçbir zaman istenmez.
              </p>
            )}
          </div>
        </div>

        {/* Right: Actions */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {authenticated ? (
            <>
              <button
                type="button"
                disabled={busyAction !== null || isLoading}
                onClick={() => void handleRefreshToken()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.14] bg-white/[0.06] px-3 py-2 text-xs font-semibold text-white hover:border-[#38BDF8]/60 disabled:opacity-45"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${busyAction === 'refresh' ? 'animate-spin' : ''}`}
                />
                Hesabı Yenile
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleLogin()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#A855F7]/45 bg-[#A855F7]/15 px-3 py-2 text-xs font-semibold text-[#E9D5FF] hover:bg-[#A855F7]/25 disabled:opacity-45"
              >
                <LogIn className="h-3.5 w-3.5" />
                Yeniden Bağlan
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleLogout()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#EF4444]/40 bg-[#EF4444]/12 px-3 py-2 text-xs font-semibold text-[#FCA5A5] hover:bg-[#EF4444]/25 disabled:opacity-45"
              >
                <LogOut className="h-3.5 w-3.5" />
                Bağlantıyı Kes
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={!configured || busyAction !== null || isLoading}
              onClick={() => void handleLogin()}
              title={
                configured
                  ? 'TikTok resmî giriş penceresini aç'
                  : 'TikTok OAuth uygulama anahtarları henüz tanımlanmadı'
              }
              className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-[#A855F7] via-[#EC4899] to-[#38BDF8] px-4 py-2.5 text-xs sm:text-sm font-bold text-white shadow-lg hover:opacity-95 disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
            >
              <LogIn className="h-4 w-4" />
              {busyAction === 'login'
                ? 'TikTok Penceresi Açık…'
                : 'TikTok Hesabımla Giriş Yap'}
            </button>
          )}
        </div>
      </div>

      {/* Unconfigured setup guidance (no API key input fields!) */}
      {!configured && !connectionError && (
        <div className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] p-3.5 space-y-2">
          <p className="text-xs font-semibold text-amber-200 flex items-center gap-1.5">
            <AlertCircle className="h-4 w-4 shrink-0" />
            TikTok geliştirici uygulaması henüz yapılandırılmadı
          </p>
          <p className="text-[11px] text-zinc-300 leading-relaxed">
            Resmî girişin çalışması için sunucu ortam değişkenlerinde{' '}
            <code className="rounded bg-black/40 px-1 py-0.5 text-amber-200">TIKTOK_CLIENT_KEY</code>{' '}
            ve{' '}
            <code className="rounded bg-black/40 px-1 py-0.5 text-amber-200">
              TIKTOK_CLIENT_SECRET
            </code>{' '}
            tanımlanmalı ve aşağıdaki callback adresi TikTok Developer Portal’a eklenmelidir:
          </p>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-lg border border-white/10 bg-black/50 px-2.5 py-1.5 text-[11px] font-mono-tabular text-[#7DD3FC]">
              {callbackUrl}
            </code>
            <button
              type="button"
              onClick={() => void handleCopyCallback()}
              className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-white/10 shrink-0"
            >
              {copiedUri ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedUri ? 'Kopyalandı' : 'Kopyala'}
            </button>
          </div>
        </div>
      )}

      {/* Honest capability matrix */}
      <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-3 border-t border-white/[0.07] pt-3.5 text-[11px]">
        <div className="flex items-center gap-2 rounded-lg border border-white/[0.06] bg-black/30 px-2.5 py-2">
          {authStatus?.capabilities.profileAccess ? (
            <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-400" />
          ) : (
            <ShieldOff className="h-4 w-4 shrink-0 text-zinc-500" />
          )}
          <div className="min-w-0">
            <p className="font-semibold text-zinc-200 truncate">Profil Erişimi</p>
            <p className="text-[10px] text-zinc-400 truncate">
              {authStatus?.capabilities.profileAccess
                ? 'Yetkilendirildi (Login Kit)'
                : 'Giriş yapıldığında aktif'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 rounded-lg border border-white/[0.06] bg-black/30 px-2.5 py-2">
          {authStatus?.capabilities.liveChatAuthorized ? (
            <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-400" />
          ) : (
            <ShieldOff className="h-4 w-4 shrink-0 text-zinc-500" />
          )}
          <div className="min-w-0">
            <p className="font-semibold text-zinc-200 truncate">Resmî LIVE Sohbet</p>
            <p className="text-[10px] text-zinc-400 truncate">
              {authStatus?.capabilities.liveChatAuthorized
                ? 'Yetkili sağlayıcı bağlı'
                : 'Login Kit bu izni vermez'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 rounded-lg border border-white/[0.06] bg-black/30 px-2.5 py-2">
          {authStatus?.capabilities.officialLiveApiAuthorized ? (
            <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-400" />
          ) : (
            <ShieldOff className="h-4 w-4 shrink-0 text-zinc-500" />
          )}
          <div className="min-w-0">
            <p className="font-semibold text-zinc-200 truncate">Resmî LIVE Yayın API</p>
            <p className="text-[10px] text-zinc-400 truncate">
              {authStatus?.capabilities.officialLiveApiAuthorized
                ? 'Yetkilendirildi'
                : 'Ayrı TikTok onayı gerekir'}
            </p>
          </div>
        </div>
      </div>

      {(actionError || connectionError || authStatus?.lastError) && (
        <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between rounded-xl border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-xs text-red-200">
          <p className="flex items-start gap-2 min-w-0">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{actionError || connectionError || authStatus?.lastError}</span>
          </p>
          {!authenticated && (
            <button
              type="button"
              disabled={isLoading}
              onClick={() => {
                setActionError(null);
                void onRefreshStatus();
              }}
              className="inline-flex items-center justify-center gap-1 rounded-lg border border-white/20 bg-black/30 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-black/50 disabled:opacity-50 shrink-0"
            >
              <RefreshCw className={`h-3 w-3 ${isLoading ? 'animate-spin' : ''}`} />
              Tekrar Kontrol Et
            </button>
          )}
        </div>
      )}
    </section>
  );
}
