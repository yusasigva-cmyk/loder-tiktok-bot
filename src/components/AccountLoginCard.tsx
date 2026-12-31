import {
  AlertCircle,
  CheckCircle2,
  LogOut,
  Radio,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';

interface AccountLoginCardProps {
  onToast: (msg: string) => void;
}

export function AccountLoginCard({ onToast }: AccountLoginCardProps) {
  const { user, authReady, busy, error, signInWithGoogle, signOutAccount } = useAuth();

  const handleGoogleSignIn = async () => {
    const ok = await signInWithGoogle();
    if (ok) {
      onToast('Google hesabınla LODER oturumu açıldı.');
    }
  };

  const handleSignOut = async () => {
    const ok = await signOutAccount();
    if (ok) {
      onToast('Google oturumu kapatıldı.');
    }
  };

  const safePhoto =
    user?.photoURL && /^https:\/\//i.test(user.photoURL) ? user.photoURL : null;

  return (
    <section
      aria-label="LODER Hesap Girişi"
      className="mt-5 rounded-2xl border border-white/[0.1] bg-gradient-to-br from-[#0A101C] via-[#0B0B11] to-[#110D1C] p-4 sm:p-5 shadow-xl"
    >
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <div className="flex items-start gap-3.5 min-w-0">
          {user && safePhoto ? (
            <img
              src={safePhoto}
              alt={user.displayName || 'Google hesabı'}
              referrerPolicy="no-referrer"
              className="h-14 w-14 rounded-2xl object-cover border border-emerald-400/40 shrink-0"
            />
          ) : (
            <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border border-[#38BDF8]/35 bg-[#38BDF8]/12 text-[#7DD3FC]">
              {user ? (
                <UserCheck className="h-6 w-6 text-emerald-400" />
              ) : (
                <ShieldCheck className="h-6 w-6" />
              )}
            </div>
          )}

          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-base font-bold text-white">
                {user ? user.displayName || 'Google Kullanıcısı' : 'Hızlı LODER Girişi'}
              </h2>
              <span
                className={`rounded-md px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                  user
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
                    : 'bg-[#38BDF8]/15 text-[#7DD3FC] border border-[#38BDF8]/30'
                }`}
              >
                {!authReady ? 'Kontrol ediliyor' : user ? 'Google Bağlı' : 'Tek Tıkla Hazır'}
              </span>
            </div>

            {user ? (
              <p className="text-xs text-zinc-300 flex flex-wrap items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                <span className="truncate">{user.email}</span>
                <span className="text-zinc-500">· Google hesabı</span>
              </p>
            ) : (
              <p className="text-xs text-zinc-400 max-w-xl leading-relaxed">
                Geliştirici anahtarı ayarıyla uğraşmadan tek tıkla Google hesabınla LODER oturumu
                açabilirsin. Not: Bu giriş LODER oturumu içindir; TikTok hesabını bağlamak için
                aşağıdaki resmî TikTok OAuth kartı ayrı çalışır.
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {user ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSignOut()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.14] bg-white/[0.06] px-3.5 py-2 text-xs font-semibold text-white hover:border-[#EF4444]/60 hover:text-[#FCA5A5] disabled:opacity-45 transition-colors"
            >
              <LogOut className="h-3.5 w-3.5" />
              Çıkış Yap
            </button>
          ) : (
            <button
              type="button"
              disabled={!authReady || busy}
              onClick={() => void handleGoogleSignIn()}
              className="inline-flex items-center gap-2.5 rounded-xl bg-white px-4 py-2.5 text-xs sm:text-sm font-bold text-[#111827] shadow-lg hover:bg-zinc-100 disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap transition-colors"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="h-4 w-4 shrink-0"
              >
                <path
                  fill="#4285F4"
                  d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z"
                />
                <path
                  fill="#34A853"
                  d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18A10.96 10.96 0 0 0 1 12c0 1.77.42 3.45 1.18 4.93l3.66-2.84z"
                />
                <path
                  fill="#EA4335"
                  d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                />
              </svg>
              {busy ? 'Giriş penceresi açık…' : 'Google ile Giriş Yap'}
            </button>
          )}
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-white/[0.07] pt-3 text-[11px] text-zinc-400">
        <span className="inline-flex items-center gap-1.5 text-emerald-300/90">
          <Radio className="h-3.5 w-3.5 shrink-0" />
          Canlı sohbet ve spam algılama girişsiz de <code className="text-zinc-200">@kullaniciadi</code> ile çalışır.
        </span>
      </div>

      {error && (
        <p className="mt-3 flex items-start gap-2 rounded-xl border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-xs text-red-200">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </p>
      )}
    </section>
  );
}
