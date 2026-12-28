/**
 * Safely parses a Fetch Response as JSON.
 * Prevents raw "Unexpected token '<', \"<!DOCTYPE \"... is not valid JSON" errors
 * when a host/proxy returns an HTML fallback or plain-text 404 instead of JSON.
 */
export async function readJsonResponse<T>(res: Response): Promise<T> {
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  const raw = await res.text();
  const trimmed = raw.trim();

  if (
    trimmed.toLowerCase().startsWith('<!doctype') ||
    trimmed.toLowerCase().startsWith('<html') ||
    (!ct.includes('application/json') && !ct.includes('+json'))
  ) {
    throw new Error(
      res.status === 404
        ? 'API servisi bu sunucuda bulunamadı (HTTP 404).'
        : 'Sunucudan JSON yerine beklenmeyen bir HTML/metin yanıtı döndü.'
    );
  }

  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new Error('Sunucu yanıtı geçerli bir JSON formatında değil.');
  }
}
