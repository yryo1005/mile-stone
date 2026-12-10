/**
 * HTTPのレスポンスとリクエストに関する共通の関数．
 */
import { LIMITS } from "./validate.js";

/** 応答を保存させないヘッダー．AIの読み取りの道具やブラウザに古いボードを使い回させない． */
const NO_STORE = { "Cache-Control": "no-store" };

/**
 * CORSのレスポンスヘッダーを生成する．
 *
 * @param {Request} request - 受信したリクエスト．
 * @param {object} env - Workers の環境変数とバインディング．
 * @returns {Record<string,string>} CORS関連のヘッダー．
 */
export function corsHeaders(request, env) {
  const allowed = (env.ALLOWED_ORIGINS || "*").split(",").map((s) => s.trim());
  const origin = request.headers.get("Origin") || "";
  const allowOrigin = allowed.includes("*") ? "*" : allowed.includes(origin) ? origin : allowed[0];
  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

/**
 * JSONのレスポンスを生成する．
 *
 * @param {any} body - レスポンスの本文としてJSON化する値．
 * @param {number} [status=200] - HTTPステータスコード．
 * @returns {Response} Content-Type が application/json のレスポンス．
 */
export function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...NO_STORE },
  });
}

/**
 * テキスト（Markdown）のレスポンスを生成する．
 *
 * @param {string} body - 本文．
 * @returns {Response} Content-Type が text/markdown のレスポンス．
 */
export function markdown(body) {
  return new Response(body, { headers: { "Content-Type": "text/markdown; charset=utf-8", ...NO_STORE } });
}

/**
 * 生成AIの読み取りの道具向けのテキストのレスポンスを生成する．
 * 道具によっては text/markdown や application/json を扱えないため，最も確実に読める text/plain で返す．
 *
 * @param {string} body - 本文（Markdown）．
 * @param {number} [status=200] - HTTPステータスコード．
 * @returns {Response} Content-Type が text/plain のレスポンス．
 */
export function plainText(body, status = 200) {
  return new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", ...NO_STORE } });
}

/**
 * エラーのレスポンスを生成する．
 *
 * @param {number} status - HTTPステータスコード．
 * @param {string} message - 利用者に表示するエラーメッセージ．
 * @param {object} [extra={}] - レスポンスに追加するプロパティ．
 * @returns {Response} { error, ...extra } を本文とするレスポンス．
 */
export function fail(status, message, extra = {}) {
  return json({ error: message, ...extra }, status);
}

/**
 * リクエストの本文をJSONとして読み込む．
 *
 * @param {Request} request - 受信したリクエスト．
 * @returns {Promise<object|null>} 読み込んだオブジェクト．不正なJSONや過大な本文の場合は null．
 */
export async function readJson(request) {
  const text = await request.text();
  if (text.length > LIMITS.maxBoardBytes) return null;
  try {
    const value = JSON.parse(text);
    return typeof value === "object" && value !== null ? value : null;
  } catch {
    return null;
  }
}
