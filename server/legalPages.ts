import type { Request, Response } from 'express';

const APP_NAME = 'TikTok Smart Search AI';
const CONTACT_EMAIL = 'yusasigva@gmail.com';
const UPDATED_DATE = '2026-12-28';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderLegalPage(title: string, subtitle: string, active: 'terms' | 'privacy', bodyHtml: string): string {
  return `<!doctype html>
<html lang="tr">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} — ${escapeHtml(APP_NAME)}</title>
  <meta name="description" content="${escapeHtml(subtitle)}" />
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, Arial, sans-serif;
      background: #050507;
      color: #e4e4e7;
      line-height: 1.65;
    }
    .wrap {
      max-width: 820px;
      margin: 0 auto;
      padding: 40px 20px 64px;
    }
    header {
      border-bottom: 1px solid rgba(255,255,255,0.1);
      padding-bottom: 20px;
      margin-bottom: 28px;
    }
    .brand {
      display: inline-block;
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: #38bdf8;
      margin-bottom: 8px;
    }
    h1 {
      margin: 0 0 8px;
      font-size: 28px;
      line-height: 1.25;
      color: #ffffff;
    }
    .meta {
      margin: 0;
      font-size: 13px;
      color: #a1a1aa;
    }
    nav {
      display: flex;
      gap: 10px;
      margin-top: 18px;
      flex-wrap: wrap;
    }
    nav a {
      text-decoration: none;
      font-size: 13px;
      font-weight: 600;
      padding: 7px 14px;
      border-radius: 10px;
      border: 1px solid rgba(255,255,255,0.14);
      color: #d4d4d8;
      background: rgba(255,255,255,0.03);
    }
    nav a.active {
      border-color: rgba(168,85,247,0.65);
      background: rgba(168,85,247,0.18);
      color: #ffffff;
    }
    .card {
      background: #0c0c12;
      border: 1px solid rgba(255,255,255,0.09);
      border-radius: 18px;
      padding: 24px;
      margin-bottom: 20px;
    }
    h2 {
      margin: 0 0 10px;
      font-size: 18px;
      color: #ffffff;
    }
    h3 {
      margin: 18px 0 6px;
      font-size: 15px;
      color: #7dd3fc;
    }
    p, li {
      font-size: 14px;
      color: #d4d4d8;
    }
    ul {
      margin: 8px 0 0;
      padding-left: 20px;
    }
    a.link {
      color: #38bdf8;
      text-decoration: none;
    }
    a.link:hover { text-decoration: underline; }
    footer {
      margin-top: 32px;
      padding-top: 18px;
      border-top: 1px solid rgba(255,255,255,0.08);
      font-size: 12px;
      color: #71717a;
    }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div class="brand">${escapeHtml(APP_NAME)}</div>
      <h1>${escapeHtml(title)}</h1>
      <p class="meta">Son güncelleme / Last updated: ${UPDATED_DATE}</p>
      <nav>
        <a href="/terms" class="${active === 'terms' ? 'active' : ''}">Hizmet Şartları (Terms of Service)</a>
        <a href="/privacy" class="${active === 'privacy' ? 'active' : ''}">Gizlilik Politikası (Privacy Policy)</a>
        <a href="/">Uygulamaya Dön</a>
      </nav>
    </header>
    ${bodyHtml}
    <footer>
      © ${new Date().getFullYear()} ${escapeHtml(APP_NAME)} · İletişim / Contact:
      <a class="link" href="mailto:${CONTACT_EMAIL}">${CONTACT_EMAIL}</a>
    </footer>
  </div>
</body>
</html>`;
}

export function termsPageHandler(_req: Request, res: Response): void {
  const body = `
    <section class="card">
      <h2>Türkçe — Hizmet Şartları</h2>
      <p><strong>${escapeHtml(APP_NAME)}</strong> uygulamasını kullanarak aşağıdaki şartları kabul etmiş olursunuz.</p>
      <h3>1. Hizmetin Kapsamı</h3>
      <p>Uygulama; herkese açık TikTok içeriklerinin keşfi, anlamsal video araması, kullanıcı profili görüntüleme, erişilebilir canlı yayın ön izleme ve kullanıcı izinli TikTok OAuth 2.0 (Login Kit) hesap bağlantısı özellikleri sunar.</p>
      <h3>2. Hesap Girişi ve Yetkilendirme</h3>
      <ul>
        <li>TikTok hesabıyla giriş, yalnızca TikTok’un resmî OAuth 2.0 (Login Kit) yetkilendirme ekranı üzerinden gerçekleştirilir.</li>
        <li>Uygulama hiçbir zaman TikTok parolanızı veya tarayıcı çerezlerinizi talep etmez.</li>
        <li>Bağlı hesabın izinlerini dilediğiniz zaman uygulama içindeki <em>Bağlantıyı Kes</em> butonu veya TikTok hesap ayarlarınız üzerinden iptal edebilirsiniz.</li>
      </ul>
      <h3>3. Kullanıcı Sorumlulukları ve İçerik Hakları</h3>
      <ul>
        <li>Görüntülenen veya arşivlenen tüm üçüncü taraf içeriklerin telif hakları ilgili içerik üreticilerine ve platforma aittir.</li>
        <li>Uygulamayı yalnızca yürürlükteki yasalara ve TikTok platform kurallarına uygun, kişisel kullanım amacıyla kullanmanız gerekir.</li>
        <li>Başkalarının haklarını ihlal eden, yetkisiz erişim girişiminde bulunan veya platform güvenliğini tehlikeye atan kullanımlar yasaktır.</li>
      </ul>
      <h3>4. Sorumluluk Sınırı ve Değişiklikler</h3>
      <p>Hizmet “olduğu gibi” sunulur; üçüncü taraf API veya yayın erişilebilirliğindeki kesintilerden dolayı kesintisiz çalışma garanti edilmez. Hizmet şartları gerektiğinde güncellenebilir ve güncel sürüm bu sayfada yayımlanır.</p>
      <h3>5. İletişim</h3>
      <p>Hizmet şartları ile ilgili sorularınız için <a class="link" href="mailto:${CONTACT_EMAIL}">${CONTACT_EMAIL}</a> adresinden ulaşabilirsiniz.</p>
    </section>

    <section class="card">
      <h2>English — Terms of Service</h2>
      <p>By accessing or using <strong>${escapeHtml(APP_NAME)}</strong>, you agree to these Terms of Service.</p>
      <h3>1. Description of Service</h3>
      <p>The application provides semantic discovery of public TikTok videos, creator search, live stream preview where publicly accessible, and optional authentication through TikTok’s official OAuth 2.0 Login Kit.</p>
      <h3>2. Official Account Connection</h3>
      <ul>
        <li>Account login uses TikTok’s official OAuth 2.0 authorization flow with PKCE and CSRF state protection.</li>
        <li>We never ask for or store your TikTok password or raw browser cookies.</li>
        <li>You may disconnect your account and revoke access at any time from the app or your TikTok security settings.</li>
      </ul>
      <h3>3. Acceptable Use &amp; Intellectual Property</h3>
      <ul>
        <li>All third-party videos, profiles, and trademarks remain the property of their respective owners and TikTok.</li>
        <li>You agree to use the service only for lawful, personal purposes and in compliance with TikTok’s platform terms and applicable copyright laws.</li>
        <li>Attempting to bypass authorization, scrape restricted data, or misuse the service is prohibited.</li>
      </ul>
      <h3>4. Disclaimer &amp; Contact</h3>
      <p>The service is provided “as is” without warranties regarding uninterrupted availability of third-party APIs or live streams. For questions, contact <a class="link" href="mailto:${CONTACT_EMAIL}">${CONTACT_EMAIL}</a>.</p>
    </section>
  `;

  res.status(200).setHeader('Content-Type', 'text/html; charset=utf-8').send(
    renderLegalPage(
      'Hizmet Şartları',
      `${APP_NAME} Hizmet Şartları ve Kullanım Koşulları (Terms of Service).`,
      'terms',
      body
    )
  );
}

export function privacyPageHandler(_req: Request, res: Response): void {
  const body = `
    <section class="card">
      <h2>Türkçe — Gizlilik Politikası</h2>
      <p><strong>${escapeHtml(APP_NAME)}</strong> gizliliğinize önem verir. Bu politika, hangi verilerin nasıl işlendiğini ve korunduğunu açıklar.</p>
      <h3>1. İşlenen Veriler</h3>
      <ul>
        <li><strong>TikTok OAuth Profil Bilgileri (isteğe bağlı giriş yapıldığında):</strong> Yalnızca izin verdiğiniz temel profil verileri (open ID, kullanıcı adı, görünen ad, profil fotoğrafı ve izin verildiyse herkese açık istatistikler).</li>
        <li><strong>Yerel Uygulama Tercihleri:</strong> Favoriler, arama/izleme geçmişi ve oynatma tercihleri cihazınızın yerel depolamasında tutulur.</li>
      </ul>
      <h3>2. Veri Güvenliği ve Saklama</h3>
      <ul>
        <li>OAuth erişim ve yenileme anahtarları (token) tarayıcıda açık tutulmaz; yalnızca sunucuda güvenli şekilde ve <code>HttpOnly</code>, <code>Secure</code>, <code>SameSite=None</code> oturum çereziyle korunur.</li>
        <li>Uygulama, verilerinizi üçüncü taraflara satmaz veya reklam amaçlı paylaşmaz.</li>
      </ul>
      <h3>3. Veri Silme ve Hesap Bağlantısını Kesme</h3>
      <p>Uygulama içindeki <em>Bağlantıyı Kes</em> butonu ile oturumunuzu ve sunucudaki token kaydınızı hemen silebilir, ayrıca Profil → Tercihler üzerinden yerel verilerinizi temizleyebilirsiniz. Talep için <a class="link" href="mailto:${CONTACT_EMAIL}">${CONTACT_EMAIL}</a> adresine yazabilirsiniz.</p>
    </section>

    <section class="card">
      <h2>English — Privacy Policy</h2>
      <p><strong>${escapeHtml(APP_NAME)}</strong> respects your privacy. This policy explains what data we process when you use the app.</p>
      <h3>1. Information We Collect</h3>
      <ul>
        <li><strong>TikTok OAuth Profile Data (only if you sign in):</strong> Scoped profile data you explicitly authorize (open ID, username, display name, avatar URL, and public stats if granted).</li>
        <li><strong>Local Preferences:</strong> Favorites, history, and playback settings stored locally in your browser.</li>
      </ul>
      <h3>2. Security &amp; Data Sharing</h3>
      <ul>
        <li>OAuth tokens are never exposed to client-side JavaScript; they are handled server-side behind <code>HttpOnly</code>, <code>Secure</code>, <code>SameSite=None</code> session cookies.</li>
        <li>We do not sell or share your personal data with third parties for advertising.</li>
      </ul>
      <h3>3. Data Deletion</h3>
      <p>You can revoke access and delete your session tokens immediately via the <em>Disconnect</em> button inside the app, or contact <a class="link" href="mailto:${CONTACT_EMAIL}">${CONTACT_EMAIL}</a> for deletion inquiries.</p>
    </section>
  `;

  res.status(200).setHeader('Content-Type', 'text/html; charset=utf-8').send(
    renderLegalPage(
      'Gizlilik Politikası',
      `${APP_NAME} Gizlilik Politikası (Privacy Policy).`,
      'privacy',
      body
    )
  );
}
