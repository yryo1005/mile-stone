/**
 * PINのハッシュ化とトークン生成に関する関数群．
 * Cloudflare Workers の Web Crypto API のみを用いる．
 */

/** PBKDF2の反復回数．無料プランのCPU時間の制限（10ms）に収まる値とする． */
const PBKDF2_ITERATIONS = 10000;

/**
 * バイト列を16進文字列へ変換する．
 *
 * @param {ArrayBuffer|Uint8Array} buf - 変換するバイト列．
 * @returns {string} 小文字の16進文字列（長さはバイト数の2倍）．
 */
export function toHex(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * 暗号論的に安全な乱数のバイト列を16進文字列で生成する．
 *
 * @param {number} nBytes - 生成するバイト数．
 * @returns {string} 長さ 2*nBytes の16進文字列．
 */
export function randomHex(nBytes) {
  const bytes = new Uint8Array(nBytes);
  crypto.getRandomValues(bytes);
  return toHex(bytes);
}

/**
 * PINをソルト付きのPBKDF2-SHA256でハッシュ化する．
 *
 * @param {string} pin - 4桁の数字のPIN．
 * @param {string} salt - 16進文字列のソルト．
 * @returns {Promise<string>} 32バイトの導出鍵の16進文字列（長さ64）．
 */
export async function hashPin(pin, salt) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: PBKDF2_ITERATIONS },
    key,
    256,
  );
  return toHex(bits);
}

/**
 * 文字列のSHA-256ハッシュを計算する．
 *
 * @param {string} text - ハッシュ化する文字列．
 * @returns {Promise<string>} ハッシュの16進文字列（長さ64）．
 */
export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return toHex(digest);
}

/**
 * 2つの文字列をタイミング攻撃に配慮して比較する．
 *
 * @param {string} a - 比較する文字列．
 * @param {string} b - 比較する文字列．
 * @returns {boolean} 2つの文字列が等しい場合に true．
 */
export function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
