# LODER — Railway Backend Taşıma ve Vercel Bağlantı Rehberi

Bu rehber, **frontend'i Vercel üzerinde** (`https://loder-tiktok-bot.vercel.app`) tutup **Express + Node.js + FFmpeg + SQLite backend'ini Railway üzerinde** sürekli çalışan servis olarak ayağa kaldırmak için hazırlanmıştır.

> Bu hazırlık aşamasında **hiçbir yayınlama veya dağıtım yapılmamıştır**.

---

## Korunan Tüm Özellikler (10/10)

1. TikTok OAuth 2.0 Login Kit (`/api/auth/*`, `/auth/callback`)
2. Kullanıcı ve video arama API'leri (`/api/feed`, `/api/search`, `/api/users/*`, `/api/video/*`)
3. Canlı yayın akış proxy'si (`/api/live/stream-info/*`, `/api/live/hls/*`, `/api/live/segment`, `/api/live/flv/*`)
4. Canlı sohbet ve SSE (`/api/live/chat/:handle`)
5. FFmpeg kayıt motoru (`server/recordings.ts`)
6. Favori yayıncılar için otomatik kayıt zamanlayıcısı (`/api/favorites/creators*`, `/api/recordings/check-now`)
7. 1080p60 / en yüksek gerçek kaynak kalitesinde kayıt
8. SQLite kalıcı veritabanı (`WAL` modu, Railway Volume üzerinde)
9. 24 saatlik arşiv saklama ve 15 günlük çöp kutusu yaşam döngüsü
10. Kayıtları önizleme (`HTTP 206 Range` + küçük resim) ve doğrulanmış MP4 indirme

---

## 1. Railway Servisini Oluşturma

1. Railway panelinde **New Project -> Deploy from GitHub Repo** seçin.
2. Proje kökündeki `Dockerfile` ve `railway.json` otomatik algılanır.
   - Docker imajı `node:22-bookworm-slim` üzerine **`ffmpeg` + `ffprobe`** kurar.
   - `healthcheckPath` otomatik olarak `/api/health` ayarlanır.
3. Servis açıldıktan sonra **Settings -> Networking -> Generate Domain** ile kalıcı HTTPS adresinizi alın (örnek: `https://loder-backend-production.up.railway.app`).

---

## 2. Kalıcı Disk (Volume) Bağlama

SQLite veritabanı (`recorder.db`), MP4 kayıtları, küçük resimler ve sohbet arşivleri container yeniden başlatıldığında kaybolmaması için Volume bağlanmalıdır:

1. Railway servisinde **Volumes -> Add Volume**.
2. Mount Path değerini **`/data/recordings`** yapın.
3. `RECORDINGS_DATA_DIR=/data/recordings` değişkeni hem `Dockerfile` hem `.env.example` içinde tanımlıdır.

---

## 3. Railway Ortam Değişkenleri

Railway -> **Variables** sekmesine aşağıdakileri ekleyin:

| Değişken | Örnek / Açıklama |
| --- | --- |
| `NODE_ENV` | `production` |
| `PORT` | `3000` (Railway otomatik enjekte ederse olduğu gibi bırakılabilir) |
| `APP_URL` | `https://<railway-domaininiz>.up.railway.app` (**sonunda `/` olmasın**) |
| `FRONTEND_URL` | `https://loder-tiktok-bot.vercel.app` (**sonunda `/` olmasın**) |
| `ALLOWED_ORIGINS` | `https://loder-tiktok-bot.vercel.app` (ek domain varsa virgülle ayırın, `*` kullanmayın) |
| `RECORDINGS_DATA_DIR` | `/data/recordings` |
| `SESSION_SECRET` | En az 32 karakterlik rastgele gizli anahtar (OAuth oturumlarının restart sonrası korunması için) |
| `GEMINI_API_KEY` | Gemini API anahtarınız |
| `TIKTOK_CLIENT_KEY` | TikTok Developer Portal Client Key |
| `TIKTOK_CLIENT_SECRET` | TikTok Developer Portal Client Secret |
| `TIKTOK_OAUTH_SCOPES` | `user.info.basic,user.info.profile,user.info.stats` |
| `TIKTOK_LIVE_CHAT_PROVIDER_URL` | *(Opsiyonel)* Yetkili HTTPS SSE canlı sohbet servisi URL'i |
| `TIKTOK_LIVE_CHAT_API_KEY` | *(Opsiyonel)* Yetkili canlı sohbet servisi Bearer anahtarı |

> **Güvenlik notu:** Backend hiçbir zaman wildcard (`*`) CORS kullanmaz. Yalnızca `APP_URL`, `FRONTEND_URL` ve `ALLOWED_ORIGINS` içindeki tam eşleşen origin adreslerine `Access-Control-Allow-Credentials: true` ile izin verilir.

---

## 4. Vercel Ortam Değişkeni

Vercel projeniz -> **Settings -> Environment Variables** bölümüne ekleyin ve yeniden build alın:

| Değişken | Değer |
| --- | --- |
| `APP_API_BASE_URL` | `https://<railway-domaininiz>.up.railway.app` (**sonunda `/` olmasın**) |

`vite.config.ts`, build sırasında `APP_API_BASE_URL` değerini (gerekirse `VITE_API_BASE_URL` yedeğiyle) frontend'e aktarır. Tüm API istekleri, SSE sohbet akışı, HLS/FLV canlı yayın proxy'si, medya önizlemeleri ve MP4 indirmeleri otomatik olarak Railway backend'ine gider.

> **TikTok doğrulama TXT dosyası:** `https://loder-tiktok-bot.vercel.app/tiktokia4hGgE9Uq0TlGWdsr8R4mTZvF45WU4T.txt` doğrudan Vercel `public/` kök dizininden `HTTP 200` ve `text/plain; charset=utf-8` olarak sunulmaya devam eder.

---

## 5. TikTok Developer Portal Güncellemesi

TikTok Developer Portal -> **Login Kit -> Redirect URI** alanına Railway backend adresinizi ekleyin:

```text
https://<railway-domaininiz>.up.railway.app/auth/callback
```

Yasal sayfalar (gerekirse Vercel veya Railway üzerinden erişilebilir):
- Kullanım Şartları: `/terms`
- Gizlilik Politikası: `/privacy`

---

## 6. Dağıtım Sonrası Doğrulama Komutları

1. **Sağlık ve FFmpeg/SQLite kontrolü:**
   ```bash
   curl -i https://<railway-domaininiz>.up.railway.app/api/health
   ```
   Beklenen: `ok: true`, `runtime: "node-express"`, `ffmpegAvailable: true`, `ffprobeAvailable: true`, `dataRootWritable: true`.

2. **CORS ön kontrolü (Vercel origin kabul edilmeli):**
   ```bash
   curl -i -X OPTIONS \
     -H "Origin: https://loder-tiktok-bot.vercel.app" \
     -H "Access-Control-Request-Method: POST" \
     https://<railway-domaininiz>.up.railway.app/api/feed
   ```
   Beklenen: `HTTP/2 204`, `Access-Control-Allow-Origin: https://loder-tiktok-bot.vercel.app`, `Access-Control-Allow-Credentials: true`.

3. **İzinsiz origin reddi:**
   ```bash
   curl -i -X OPTIONS \
     -H "Origin: https://evil.example.com" \
     -H "Access-Control-Request-Method: POST" \
     https://<railway-domaininiz>.up.railway.app/api/feed
   ```
   Beklenen: `HTTP/2 403`.

4. **TikTok doğrulama TXT (Vercel):**
   ```bash
   curl -i https://loder-tiktok-bot.vercel.app/tiktokia4hGgE9Uq0TlGWdsr8R4mTZvF45WU4T.txt
   ```
   Beklenen: `HTTP/2 200`, `Content-Type: text/plain; charset=utf-8`, 68 byte.
