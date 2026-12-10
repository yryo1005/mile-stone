/**
 * API（Cloudflare Workers）との通信．
 */
import { API_BASE } from "./config.js";

/** APIのエラー．HTTPステータスとレスポンスの本文を保持する． */
export class ApiError extends Error {
  /**
   * @param {number} status - HTTPステータスコード（通信失敗の場合は 0）．
   * @param {object} body - レスポンスの本文（{ error, ... }）．
   */
  constructor(status, body) {
    super(body.error || `HTTP ${status}`);
    this.status = status;
    this.body = body;
  }
}

/**
 * APIへリクエストを送り，JSONのレスポンスを返す．
 *
 * @param {string} path - "/api/..." 形式のパス．
 * @param {{method?: string, body?: object, token?: string}} [opts={}] - HTTPメソッド，送信する本文，編集用トークン．
 * @returns {Promise<object>} レスポンスの本文．
 * @throws {ApiError} HTTPステータスが2xx以外の場合や通信に失敗した場合．
 */
async function request(path, opts = {}) {
  const headers = {};
  if (opts.body) headers["Content-Type"] = "application/json";
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  let res;
  try {
    res = await fetch(API_BASE + path, { method: opts.method || "GET", headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
  } catch {
    throw new ApiError(0, { error: "サーバーに接続できません" });
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body);
  return body;
}

/**
 * ユーザーIDの一覧を取得する．
 *
 * @returns {Promise<{userId: string, createdAt: number, isAdmin: boolean}[]>} ユーザーの配列．
 */
export async function listUsers() {
  return (await request("/api/users")).users;
}

/**
 * ユーザーを作成する．
 *
 * @param {string} userId - 作成するユーザーID．
 * @param {string} pin - 数字4桁のPIN．
 * @returns {Promise<{userId: string, token: string, expiresAt: number, version: number}>} 作成結果と編集用トークン．
 */
export function createUser(userId, pin) {
  return request("/api/users", { method: "POST", body: { userId, pin } });
}

/**
 * PINを照合し，編集用トークンを取得する．
 *
 * @param {string} userId - ユーザーID．
 * @param {string} pin - 数字4桁のPIN．
 * @returns {Promise<{token: string, expiresAt: number}>} 編集用トークンと有効期限（UNIXミリ秒）．
 */
export function authenticate(userId, pin) {
  return request("/api/auth", { method: "POST", body: { userId, pin } });
}

/**
 * ボードを取得する．
 *
 * @param {string} userId - ボードの所有者のユーザーID．
 * @returns {Promise<{board: object, version: number, updatedAt: number}>} ボードとバージョン．
 */
export function fetchBoard(userId) {
  return request(`/api/boards/${encodeURIComponent(userId)}`);
}

/**
 * ボードを保存する．
 *
 * @param {string} userId - ボードの所有者のユーザーID．
 * @param {object} board - 保存するボード．
 * @param {number} version - 編集を始めた時点のバージョン．
 * @param {string} token - 編集用トークン．
 * @returns {Promise<{version: number, updatedAt: number}>} 保存後のバージョン．
 */
export function saveBoard(userId, board, version, token) {
  return request(`/api/boards/${encodeURIComponent(userId)}`, { method: "PUT", body: { board, version }, token });
}

/**
 * 変更履歴の一覧を取得する．
 *
 * @param {string} userId - ユーザーID．
 * @returns {Promise<{version: number, source: string, summary: string, createdAt: number}[]>} 新しい順の変更履歴．
 */
export async function fetchHistory(userId) {
  return (await request(`/api/v1/boards/${encodeURIComponent(userId)}/history`)).history;
}

/**
 * 変更履歴の指定したバージョンのボードを取得する．
 *
 * @param {string} userId - ユーザーID．
 * @param {number} version - バージョン．
 * @returns {Promise<{version: number, board: object}>} ボード．
 */
export function fetchHistoryBoard(userId, version) {
  return request(`/api/v1/boards/${encodeURIComponent(userId)}/history/${version}`);
}

/**
 * ボードを変更履歴の指定したバージョンに戻す．
 *
 * @param {string} userId - ユーザーID．
 * @param {number} version - 戻す先のバージョン．
 * @param {string} token - 編集用トークン．
 * @returns {Promise<{version: number, board: object}>} 戻した後のボードと新しいバージョン．
 */
export function restoreVersion(userId, version, token) {
  return request(`/api/v1/boards/${encodeURIComponent(userId)}/restore`, { method: "POST", body: { version }, token });
}

/**
 * 生成AI向けの説明文（現在のボードとリンクの作り方）のURLを返す．
 * AIの読み取りの道具が確実に扱えるよう，クエリを含まない短いURL（text/plain で返る）とする．
 *
 * @param {string} userId - ユーザーID．
 * @returns {string} 説明文のURL．
 */
export function helpUrl(userId) {
  return `${API_BASE}/help/${encodeURIComponent(userId)}`;
}

/**
 * 生成AI向けの説明文を取得する．
 *
 * @param {string} userId - ユーザーID．
 * @returns {Promise<string>} Markdown の説明文（PINは "{PIN}" という目印で含まれる）．
 * @throws {ApiError} 取得に失敗した場合．
 */
export async function fetchHelp(userId) {
  let res;
  try {
    res = await fetch(helpUrl(userId));
  } catch {
    throw new ApiError(0, { error: "サーバーに接続できません" });
  }
  if (!res.ok) throw new ApiError(res.status, { error: `HTTP ${res.status}` });
  return res.text();
}

/**
 * ユーザーを削除する（管理者のみ）．
 *
 * @param {string} userId - 削除するユーザーID．
 * @param {string} token - 管理者の編集用トークン．
 * @returns {Promise<{deleted: string, by: string}>} 削除の結果．
 */
export function deleteUser(userId, token) {
  return request(`/api/admin/users/${encodeURIComponent(userId)}`, { method: "DELETE", token });
}

/**
 * PINを変更する．成功すると他の編集用トークンは無効になり，新しい編集用トークンが発行される．
 *
 * @param {string} userId - ユーザーID．
 * @param {string} pin - 現在のPIN．
 * @param {string} newPin - 新しいPIN．
 * @returns {Promise<{token: string, expiresAt: number}>} 新しい編集用トークン．
 */
export function changePin(userId, pin, newPin) {
  return request(`/api/users/${encodeURIComponent(userId)}/pin`, { method: "POST", body: { pin, newPin } });
}
