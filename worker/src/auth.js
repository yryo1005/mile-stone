/**
 * PINの照合（連続失敗によるロックを含む）と編集用トークンの管理．
 */
import { hashPin, randomHex, safeEqual, sha256Hex } from "./crypto.js";
import { fail } from "./http.js";
import { PIN_RE, normalizeUserId } from "./validate.js";

/** PINの連続失敗でロックするまでの回数． */
export const MAX_FAILED = 5;
/** ロックの時間（ミリ秒）． */
export const LOCK_MS = 15 * 60 * 1000;
/** 編集用トークンの有効期間（ミリ秒）． */
const SESSION_MS = 12 * 60 * 60 * 1000;

/** ロック中のエラーメッセージ． */
const LOCKED_MESSAGE = "PINの入力に連続して失敗したため，一時的にロックされています";

/**
 * PINを照合する．失敗した場合は失敗回数を記録し，上限に達するとロックする．
 *
 * @param {object} env - Workers の環境変数とバインディング．
 * @param {string} userId - ユーザーID．
 * @param {any} pin - 照合するPIN．
 * @returns {Promise<Response|null>} 成功した場合は null，失敗した場合はエラーのレスポンス
 *   （400：形式の誤り，404：ユーザーなし，401：PINの誤り（残り回数付き），429：ロック中）．
 */
export async function verifyPin(env, userId, pin) {
  if (typeof pin !== "string" || !PIN_RE.test(pin)) return fail(400, "PINは数字4桁で指定してください");
  const user = await env.DB.prepare("SELECT * FROM users WHERE user_id = ?").bind(userId).first();
  if (!user) return fail(404, "ユーザーが存在しません");

  const now = Date.now();
  if (user.locked_until > now) return fail(429, LOCKED_MESSAGE, { retryAfterMs: user.locked_until - now });

  if (safeEqual(await hashPin(pin, user.pin_salt), user.pin_hash)) {
    if (user.failed_count) await env.DB.prepare("UPDATE users SET failed_count = 0 WHERE user_id = ?").bind(userId).run();
    return null;
  }
  const failed = user.failed_count + 1;
  if (failed >= MAX_FAILED) {
    await env.DB.prepare("UPDATE users SET failed_count = 0, locked_until = ? WHERE user_id = ?").bind(now + LOCK_MS, userId).run();
    return fail(429, LOCKED_MESSAGE, { retryAfterMs: LOCK_MS });
  }
  await env.DB.prepare("UPDATE users SET failed_count = ? WHERE user_id = ?").bind(failed, userId).run();
  return fail(401, "PINが違います", { remaining: MAX_FAILED - failed });
}

/**
 * 編集用トークンを発行し，そのハッシュを保存する．
 *
 * @param {object} env - Workers の環境変数とバインディング．
 * @param {string} userId - トークンを発行するユーザーID．
 * @returns {Promise<{token: string, expiresAt: number}>} トークン（64文字の16進文字列）と有効期限（UNIXミリ秒）．
 */
export async function issueSession(env, userId) {
  const now = Date.now();
  const token = randomHex(32);
  const expiresAt = now + SESSION_MS;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now),
    env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").bind(await sha256Hex(token), userId, expiresAt),
  ]);
  return { token, expiresAt };
}

/**
 * Authorization ヘッダーの編集用トークンが，指定したユーザーの有効なトークンかを確認する．
 *
 * @param {Request} request - 受信したリクエスト．
 * @param {object} env - Workers の環境変数とバインディング．
 * @param {string} userId - 編集対象のユーザーID．
 * @returns {Promise<boolean>} 有効なトークンの場合に true．
 */
export async function hasValidToken(request, env, userId) {
  const match = /^Bearer ([0-9a-f]{64})$/.exec(request.headers.get("Authorization") || "");
  if (!match) return false;
  const row = await env.DB.prepare("SELECT user_id, expires_at FROM sessions WHERE token_hash = ?").bind(await sha256Hex(match[1])).first();
  return !!row && row.user_id === userId && row.expires_at > Date.now();
}

/**
 * Authorization ヘッダーの編集用トークンの所有者を返す．
 *
 * @param {Request} request - 受信したリクエスト．
 * @param {object} env - Workers の環境変数とバインディング．
 * @returns {Promise<string|null>} 有効なトークンの場合はそのユーザーID，それ以外は null．
 */
export async function tokenUserId(request, env) {
  const match = /^Bearer ([0-9a-f]{64})$/.exec(request.headers.get("Authorization") || "");
  if (!match) return null;
  const row = await env.DB.prepare("SELECT user_id, expires_at FROM sessions WHERE token_hash = ?").bind(await sha256Hex(match[1])).first();
  return row && row.expires_at > Date.now() ? row.user_id : null;
}

/**
 * 管理者の権限を確認する．管理者の編集用トークン，または本文の { adminId, pin } のいずれかを受け付ける．
 *
 * @param {Request} request - 受信したリクエスト．
 * @param {object} env - Workers の環境変数とバインディング．
 * @param {object|null} body - リクエストの本文（無い場合は null）．
 * @returns {Promise<{adminId: string}|Response>} 管理者の場合はそのユーザーID，それ以外はエラーのレスポンス（401 または 403）．
 */
export async function authorizeAdmin(request, env, body) {
  let adminId = await tokenUserId(request, env);
  const bodyAdminId = normalizeUserId(body?.adminId);
  if (!adminId && bodyAdminId) {
    const err = await verifyPin(env, bodyAdminId, body.pin);
    if (err) return err;
    adminId = bodyAdminId;
  }
  if (!adminId) return fail(401, "管理者としてPINを入力してください");
  const row = await env.DB.prepare("SELECT is_admin FROM users WHERE user_id = ?").bind(adminId).first();
  if (!row || row.is_admin !== 1) return fail(403, "管理者の権限がありません");
  return { adminId };
}

/**
 * 編集の権限を確認する．編集用トークン（画面から）またはPIN（AIやスクリプトから）のいずれかを受け付ける．
 *
 * @param {Request} request - 受信したリクエスト．
 * @param {object} env - Workers の環境変数とバインディング．
 * @param {string} userId - 編集対象のユーザーID．
 * @param {any} pin - リクエストに含まれるPIN（無い場合は undefined）．
 * @returns {Promise<Response|null>} 権限がある場合は null，無い場合はエラーのレスポンス．
 */
export async function authorizeWrite(request, env, userId, pin) {
  if (await hasValidToken(request, env, userId)) return null;
  if (pin === undefined) return fail(401, "編集するには pin（数字4桁のPIN）を指定してください");
  return verifyPin(env, userId, pin);
}
