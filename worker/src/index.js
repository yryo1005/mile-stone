/**
 * mile-stone のAPI（Cloudflare Workers + D1）．
 *
 * 画面用：
 *   GET  /api/users                          ユーザーIDの一覧（誰でも可）
 *   POST /api/users                          ユーザーの作成 { userId, pin }（誰でも可）
 *   POST /api/auth                           PINの照合と編集用トークンの発行 { userId, pin }
 *   POST /api/users/:userId/pin              PINの変更 { pin, newPin }（他の編集用トークンは無効になる）
 *   GET  /api/boards/:userId                 ボードの取得（誰でも可）
 *   PUT  /api/boards/:userId                 ボードの保存 { board, version }（編集用トークンが必要）
 * 生成AI・スクリプト用（v1.js）：
 *   GET  /api/v1/help                        使い方の説明（?u= で現在のボードを含める）
 *   GET  /api/v1/boards/:userId              ボードの取得（?format=md でMarkdown）
 *   POST /api/v1/boards/:userId/ops          操作の適用 { pin, ops }
 *   PUT  /api/v1/boards/:userId              ボード全体の置き換え { pin, board }
 *   GET  /api/v1/boards/:userId/history      変更履歴の一覧
 *   GET  /api/v1/boards/:userId/history/:v   指定したバージョンのボード
 *   POST /api/v1/boards/:userId/restore      指定したバージョンへの復元 { version, pin? }
 * 管理者用（admin.js）：
 *   DELETE /api/admin/users/:userId          ユーザーの削除（管理者の編集用トークン，または { adminId, pin }）
 * リンク（link.js）：
 *   GET  /l?u=&pin=&n=&op=...               操作を適用してボードの画面へ移動する
 */
import { hasValidToken, issueSession, verifyPin } from "./auth.js";
import { commitBoard, initialHistoryStatement, loadBoard } from "./boards.js";
import { hashPin, randomHex } from "./crypto.js";
import { corsHeaders, fail, json, readJson } from "./http.js";
import { handleLink } from "./link.js";
import { deleteUser } from "./admin.js";
import { PIN_RE, RESERVED_USER_IDS, SCHEMA_VERSION, normalizeUserId, validateBoard } from "./validate.js";
import * as v1 from "./v1.js";

/** 1つのIPアドレスから1時間に作成できるユーザー数の既定値（環境変数 MAX_CREATE_PER_HOUR で変更できる）． */
const DEFAULT_MAX_CREATE_PER_HOUR = 10;

/**
 * ユーザーIDの一覧を返す．
 *
 * @param {object} env - Workers の環境変数とバインディング．
 * @returns {Promise<Response>} { users: [{ userId, createdAt, isAdmin }] }．
 */
async function listUsers(env) {
  const { results } = await env.DB.prepare("SELECT user_id, created_at, is_admin FROM users ORDER BY user_id").all();
  return json({ users: results.map((r) => ({ userId: r.user_id, createdAt: r.created_at, isAdmin: r.is_admin === 1 })) });
}

/**
 * ユーザーを作成し，空のボードと編集用トークンを発行する．
 *
 * @param {Request} request - 本文が { userId: string, pin: string } のリクエスト．
 * @param {object} env - Workers の環境変数とバインディング．
 * @returns {Promise<Response>} 成功時は 201 と { userId, token, expiresAt, version }．
 */
async function createUser(request, env) {
  const body = await readJson(request);
  const userId = normalizeUserId(body?.userId);
  if (!userId) return fail(400, "ユーザーIDは英数字，-，_ の1〜32文字で指定してください（大文字は小文字として扱います）");
  if (RESERVED_USER_IDS.has(userId)) return fail(400, "このユーザーIDは予約されているため使えません");
  if (!PIN_RE.test(body.pin || "")) return fail(400, "PINは数字4桁で指定してください");

  const now = Date.now();
  const ip = request.headers.get("CF-Connecting-IP") || "local";
  await env.DB.prepare("DELETE FROM create_log WHERE created_at < ?").bind(now - 3600_000).run();
  const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM create_log WHERE ip = ?").bind(ip).first();
  const maxCreate = Number(env.MAX_CREATE_PER_HOUR) || DEFAULT_MAX_CREATE_PER_HOUR;
  if (recent.n >= maxCreate) return fail(429, "ユーザーの作成が多すぎます．時間をおいて再度お試しください");

  const exists = await env.DB.prepare("SELECT 1 FROM users WHERE user_id = ?").bind(userId).first();
  if (exists) return fail(409, "このユーザーIDは既に使われています");

  const salt = randomHex(16);
  const pinHash = await hashPin(body.pin, salt);
  const emptyBoard = JSON.stringify({ schemaVersion: SCHEMA_VERSION, tasks: [] });
  await env.DB.batch([
    env.DB.prepare("INSERT INTO users (user_id, pin_hash, pin_salt, created_at) VALUES (?, ?, ?, ?)").bind(userId, pinHash, salt, now),
    env.DB.prepare("INSERT INTO boards (user_id, data, version, updated_at) VALUES (?, ?, 1, ?)").bind(userId, emptyBoard, now),
    env.DB.prepare("INSERT INTO create_log (ip, created_at) VALUES (?, ?)").bind(ip, now),
    initialHistoryStatement(env, userId, emptyBoard, now),
  ]);
  return json({ userId, version: 1, ...(await issueSession(env, userId)) }, 201);
}

/**
 * PINを照合し，正しければ編集用トークンを発行する．
 *
 * @param {Request} request - 本文が { userId: string, pin: string } のリクエスト．
 * @param {object} env - Workers の環境変数とバインディング．
 * @returns {Promise<Response>} 成功時は { token, expiresAt }，失敗時は 401（残り回数）または 429（ロック中）．
 */
async function authenticate(request, env) {
  const body = await readJson(request);
  const userId = normalizeUserId(body?.userId);
  if (!userId) return fail(400, "ユーザーIDまたはPINの形式が不正です");
  const authError = await verifyPin(env, userId, body.pin);
  if (authError) return authError;
  return json({ userId, ...(await issueSession(env, userId)) });
}

/**
 * PINを変更する．現在のPINの照合に成功した場合のみ変更し，そのユーザーの編集用トークンをすべて無効にした上で，新しい編集用トークンを発行する．
 *
 * @param {Request} request - 本文が { pin: 現在のPIN, newPin: 新しいPIN } のリクエスト．
 * @param {object} env - Workers の環境変数とバインディング．
 * @param {string} userId - ユーザーID．
 * @returns {Promise<Response>} 成功時は { token, expiresAt }．
 */
async function changePin(request, env, userId) {
  const body = await readJson(request);
  if (!body) return fail(400, "本文は {\"pin\": \"現在のPIN\", \"newPin\": \"新しいPIN\"} 形式のJSONで指定してください");
  if (!PIN_RE.test(body.newPin || "")) return fail(400, "新しいPINは数字4桁で指定してください");
  const authError = await verifyPin(env, userId, body.pin);
  if (authError) return authError;
  const salt = randomHex(16);
  const pinHash = await hashPin(body.newPin, salt);
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET pin_hash = ?, pin_salt = ?, failed_count = 0 WHERE user_id = ?").bind(pinHash, salt, userId),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId),
  ]);
  return json(await issueSession(env, userId));
}

/**
 * ボードを取得する（画面用）．
 *
 * @param {object} env - Workers の環境変数とバインディング．
 * @param {string} userId - ボードの所有者のユーザーID．
 * @returns {Promise<Response>} { userId, board, version, updatedAt }．
 */
async function getBoard(env, userId) {
  const current = await loadBoard(env, userId);
  if (!current) return fail(404, "ユーザーが存在しません");
  return json({ userId, ...current });
}

/**
 * ボードを保存する（画面用）．保存時のバージョンが現在のバージョンと異なる場合は 409 を返す．
 *
 * @param {Request} request - 本文が { board: Board, version: number } のリクエスト．
 * @param {object} env - Workers の環境変数とバインディング．
 * @param {string} userId - ボードの所有者のユーザーID．
 * @returns {Promise<Response>} 成功時は { version, updatedAt }．
 */
async function putBoard(request, env, userId) {
  if (!(await hasValidToken(request, env, userId))) return fail(401, "編集するにはPINを入力してください");
  const body = await readJson(request);
  if (!body || !Number.isInteger(body.version)) return fail(400, "リクエストの形式が不正です");
  const err = validateBoard(body.board);
  if (err) return fail(400, err);
  const saved = await commitBoard(env, userId, body.version, body.board, "ui");
  if (!saved) return fail(409, "他の画面で更新されています．再読み込みしてください");
  return json(saved);
}

/**
 * /api/boards/:userId および /api/v1/boards/:userId 以下のパスを振り分ける．
 *
 * @param {Request} request - 受信したリクエスト．
 * @param {object} env - Workers の環境変数とバインディング．
 * @param {string} pathname - リクエストのパス．
 * @returns {Promise<Response|null>} 該当するエンドポイントのレスポンス．該当しない場合は null．
 */
async function routeBoards(request, env, pathname) {
  const m = /^\/api\/(v1\/)?boards\/([^/]+)(?:\/(ops|history|restore)(?:\/(\d+))?)?$/.exec(pathname);
  if (!m) return null;
  const [, isV1, rawUser, sub, num] = m;
  const userId = normalizeUserId(decodeURIComponent(rawUser));
  if (!userId) return fail(400, "ユーザーIDが不正です");
  const method = request.method;

  if (!isV1) {
    if (sub) return null;
    if (method === "GET") return getBoard(env, userId);
    if (method === "PUT") return putBoard(request, env, userId);
    return null;
  }
  if (!sub && method === "GET") return v1.getBoardV1(request, env, userId);
  if (!sub && method === "PUT") return v1.putBoardV1(request, env, userId);
  if (sub === "ops" && method === "POST") return v1.postOps(request, env, userId);
  if (sub === "history" && method === "GET") return num ? v1.getHistoryItem(env, userId, Number(num)) : v1.getHistoryList(env, userId);
  if (sub === "restore" && method === "POST") return v1.postRestore(request, env, userId);
  return null;
}

/**
 * パスとメソッドに応じて処理を振り分ける．
 *
 * @param {Request} request - 受信したリクエスト．
 * @param {object} env - Workers の環境変数とバインディング．
 * @returns {Promise<Response>} 各エンドポイントのレスポンス．
 */
async function route(request, env) {
  const { pathname } = new URL(request.url);
  const method = request.method;
  if (pathname === "/l" && method === "GET") return handleLink(request, env);
  if (pathname === "/api/v1/help" && method === "GET") return v1.getHelp(request, env);
  if (pathname === "/api/users" && method === "GET") return listUsers(env);
  if (pathname === "/api/users" && method === "POST") return createUser(request, env);
  if (pathname === "/api/auth" && method === "POST") return authenticate(request, env);
  // 生成AI向けの短いURL（クエリを含まず，text/plain で返す）
  const aiMatch = /^\/(help|md)\/([^/]+?)(?:\.md)?\/?$/.exec(pathname);
  if (aiMatch && method === "GET") {
    const userId = normalizeUserId(decodeURIComponent(aiMatch[2]));
    if (!userId) return fail(400, "ユーザーIDが不正です");
    return aiMatch[1] === "help" ? v1.getHelpText(env, new URL(request.url).origin, userId) : v1.getBoardText(env, userId);
  }
  const pinMatch = /^\/api\/users\/([^/]+)\/pin$/.exec(pathname);
  if (pinMatch && method === "POST") {
    const userId = normalizeUserId(decodeURIComponent(pinMatch[1]));
    if (!userId) return fail(400, "ユーザーIDが不正です");
    return changePin(request, env, userId);
  }
  const adminMatch = /^\/api\/admin\/users\/([^/]+)$/.exec(pathname);
  if (adminMatch && method === "DELETE") {
    const userId = normalizeUserId(decodeURIComponent(adminMatch[1]));
    if (!userId) return fail(400, "ユーザーIDが不正です");
    return deleteUser(request, env, userId);
  }
  return (await routeBoards(request, env, pathname)) || fail(404, "Not Found");
}

export default {
  /**
   * Workers のエントリポイント．CORSのプリフライトに応答し，各レスポンスにCORSヘッダーを付与する．
   *
   * @param {Request} request - 受信したリクエスト．
   * @param {object} env - Workers の環境変数とバインディング（DB: D1Database）．
   * @returns {Promise<Response>} CORSヘッダー付きのレスポンス．
   */
  async fetch(request, env) {
    const cors = corsHeaders(request, env);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    let response;
    try {
      response = await route(request, env);
    } catch (e) {
      console.error(e);
      response = fail(500, "サーバーでエラーが発生しました");
    }
    if (response.status >= 300 && response.status < 400) return response;
    const headers = new Headers(response.headers);
    for (const [k, v] of Object.entries(cors)) headers.set(k, v);
    return new Response(response.body, { status: response.status, headers });
  },
};
