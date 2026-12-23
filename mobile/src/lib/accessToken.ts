/** Margen para no enviar un token que caduca mientras la petición viaja. */
const EXPIRY_MARGIN_MS = 20_000;

const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** Hermes no garantiza `atob`. El contenido del token es ASCII. */
function decodeBase64Url(text: string): string {
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const char of text) {
    const value = BASE64URL.indexOf(char);
    if (value < 0) break;
    buffer = ((buffer << 6) | value) & 0xfff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out += String.fromCharCode((buffer >> bits) & 0xff);
    }
  }
  return out;
}

function expiryMs(token: string): number | null {
  try {
    const exp = (JSON.parse(decodeBase64Url(token.split('.')[1])) as { exp?: unknown }).exp;
    return typeof exp === 'number' ? exp * 1000 : null;
  } catch {
    return null;
  }
}

/** `false` si no se puede leer la caducidad: decide el servidor con un 401. */
export function isAccessTokenExpired(token: string, now: number = Date.now()): boolean {
  const exp = expiryMs(token);
  return exp !== null && exp - EXPIRY_MARGIN_MS <= now;
}
