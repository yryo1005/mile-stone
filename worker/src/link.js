/**
 * リンク（GET /l）による編集．
 * 生成AIが作成したリンクを利用者がクリックすると，操作を即座に適用し，ボードの画面へ移動する．
 * 画面には URL のフラグメント（#以降）で結果と編集用トークンを渡し，画面から元に戻せるようにする．
 */
import { issueSession, verifyPin } from "./auth.js";
import { applyOpsAndSave } from "./boards.js";
import { json } from "./http.js";
import { OpError } from "./ops.js";
import { normalizeUserId } from "./validate.js";

/** 1つの操作のリンクで受け付けるクエリパラメータ． */
const OP_PARAMS = ["op", "id", "match", "title", "body", "text", "deadline", "done", "task", "task_match", "after", "after_match", "position"];
/** リンクの有効期間の既定値（日）．環境変数 LINK_MAX_AGE_DAYS で変更できる． */
const DEFAULT_MAX_AGE_DAYS = 7;
/** 1日のミリ秒． */
const DAY_MS = 24 * 60 * 60 * 1000;
/** ランダムな値 n の形式． */
const NONCE_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** ローカルでの画面のURLの既定値． */
const DEFAULT_FRONTEND = "http://localhost:8000/";

/**
 * クエリパラメータから操作の配列を組み立てる．
 *
 * @param {URLSearchParams} params - リンクのクエリパラメータ．
 * @returns {object[]} 操作の配列．
 * @throws {OpError} ops のJSONが不正な場合や，操作が指定されていない場合．
 */
export function opsFromParams(params) {
  if (params.has("ops")) {
    try {
      const ops = JSON.parse(params.get("ops"));
      return Array.isArray(ops) ? ops : [ops];
    } catch {
      throw new OpError("ops のJSONを解釈できません．URLエンコードされているか確認してください");
    }
  }
  if (!params.has("op")) throw new OpError("op または ops を指定してください");
  const op = {};
  for (const key of OP_PARAMS) if (params.has(key)) op[key] = params.get(key);
  return [op];
}

/**
 * リンクの作成時点の版（base）が有効期間内かを判定する．
 * 画面からの連続した保存は変更履歴の1件にまとめられ，途中の版は履歴に残らないため，
 * base 以上の最初の版の記録の作成時刻を base の保存時刻とみなす．
 *
 * @param {object} env - Workers の環境変数とバインディング．
 * @param {string} userId - ユーザーID．
 * @param {string|null} baseParam - クエリパラメータ base の値．
 * @param {number} now - 現在時刻（UNIXミリ秒）．
 * @returns {Promise<{linkError: string, linkExpired?: number}|null>} 無効な場合はエラーの内容（期限切れの場合は linkExpired=1），有効な場合は null．
 */
export async function checkBase(env, userId, baseParam, now) {
  if (baseParam === null) return { linkError: "base（リンクを作成した時点のボードの version）を指定してください．説明文を読み直してリンクを作り直してください" };
  if (!/^[1-9][0-9]{0,9}$/.test(baseParam)) return { linkError: "base は正の整数で指定してください" };
  const base = Number(baseParam);
  const row = await env.DB.prepare(
    `SELECT (SELECT MIN(version) FROM board_history WHERE user_id = ?1) AS oldest,
            (SELECT MAX(version) FROM board_history WHERE user_id = ?1) AS latest,
            (SELECT created_at FROM board_history WHERE user_id = ?1 AND version >= ?2 ORDER BY version LIMIT 1) AS saved_at`,
  ).bind(userId, base).first();
  if (!row || row.latest === null || base > row.latest) return { linkError: `base=${base} は存在しない版です` };
  const maxAgeDays = Number(env.LINK_MAX_AGE_DAYS) || DEFAULT_MAX_AGE_DAYS;
  if (base < row.oldest || now - row.saved_at > maxAgeDays * DAY_MS) {
    return {
      linkError: `このリンクは古いため適用しませんでした（作成から${maxAgeDays}日以上経過）．AIに現在のボードを読み直してリンクを作り直すよう依頼してください`,
      linkExpired: 1,
    };
  }
  return null;
}

/**
 * リンクの結果を返す．ブラウザで開いた場合はボードの画面へリダイレクトし，それ以外はJSONを返す．
 *
 * @param {Request} request - 受信したリクエスト．
 * @param {object} env - Workers の環境変数とバインディング．
 * @param {string|null} userId - ボードのユーザーID（不正な場合は null）．
 * @param {number} status - JSONで返す場合のHTTPステータスコード．
 * @param {object} result - 結果（画面にはフラグメントとして渡す）．
 * @returns {Response} リダイレクトまたはJSONのレスポンス．
 */
function respond(request, env, userId, status, result) {
  const accept = request.headers.get("Accept") || "";
  if (!accept.includes("text/html")) return json(result, status);
  const url = new URL(env.FRONTEND_URL || DEFAULT_FRONTEND);
  if (userId) url.searchParams.set("u", userId);
  const hash = new URLSearchParams();
  for (const [k, v] of Object.entries(result)) {
    if (v !== undefined && typeof v !== "object") hash.set(k, String(v));
  }
  url.hash = hash.toString();
  return new Response(null, { status: 303, headers: { Location: url.toString(), "Referrer-Policy": "no-referrer", "Cache-Control": "no-store" } });
}

/**
 * リンクによる編集を処理する．
 *
 * @param {Request} request - GET /l?u=...&pin=...&n=...&base=...&op=...（または ops=...）のリクエスト．
 * @param {object} env - Workers の環境変数とバインディング．
 * @returns {Promise<Response>} 結果（成功時は { linkApplied, prev, summary, token, exp }，失敗時は { linkError }）．
 */
export async function handleLink(request, env) {
  const params = new URL(request.url).searchParams;
  const userId = normalizeUserId(params.get("u"));
  if (!userId) return respond(request, env, null, 400, { linkError: "ユーザーID（u）が不正です" });

  const authError = await verifyPin(env, userId, params.get("pin") ?? undefined);
  if (authError) {
    const body = await authError.json();
    return respond(request, env, userId, authError.status, { linkError: body.error, remaining: body.remaining });
  }

  const nonce = params.get("n");
  if (nonce !== null && !NONCE_RE.test(nonce)) return respond(request, env, userId, 400, { linkError: "n は英数字で指定してください" });
  if (nonce) {
    const done = await env.DB.prepare("SELECT version, summary FROM applied_links WHERE user_id = ? AND nonce = ?").bind(userId, nonce).first();
    if (done) return respond(request, env, userId, 200, { linkDuplicate: done.version, summary: done.summary });
  }

  const baseError = await checkBase(env, userId, params.get("base"), Date.now());
  if (baseError) return respond(request, env, userId, baseError.linkExpired ? 410 : 400, baseError);

  let saved;
  try {
    saved = await applyOpsAndSave(env, userId, opsFromParams(params), "link");
  } catch (e) {
    if (!(e instanceof OpError)) throw e;
    const hint = e.candidates.length ? `（候補: ${e.candidates.slice(0, 8).map((c) => `${c.title} [${c.id}]`).join("，")}）` : "";
    return respond(request, env, userId, 400, { linkError: e.message + hint, candidates: e.candidates });
  }

  if (nonce) {
    // 適用済みのリンクの記録は削除せずに保持し，古いリンクが再び適用されることを防ぐ．
    await env.DB.prepare("INSERT OR IGNORE INTO applied_links (user_id, nonce, version, summary, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind(userId, nonce, saved.version, saved.summary, Date.now()).run();
  }
  const session = await issueSession(env, userId);
  return respond(request, env, userId, 200, {
    linkApplied: saved.version,
    prev: saved.prevVersion,
    summary: saved.summary,
    token: session.token,
    exp: session.expiresAt,
    results: saved.results,
  });
}
