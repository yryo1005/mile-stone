/**
 * 生成AIやスクリプト向けのJSON API（/api/v1/...）．
 * 編集は PIN（本文の pin）または編集用トークン（Authorization ヘッダー）で認証する．
 */
import { boardMarkdown, helpText } from "./aitext.js";
import { authorizeWrite } from "./auth.js";
import { applyOpsAndSave, getHistoryBoard, listHistory, loadBoard, replaceBoard, restoreVersion } from "./boards.js";
import { fail, json, markdown, plainText, readJson } from "./http.js";
import { OpError } from "./ops.js";
import { normalizeBoard, normalizeUserId, validateBoard } from "./validate.js";
import { newId } from "../../docs/js/model.js";

/**
 * OpError をエラーのレスポンスに変換する．
 *
 * @param {OpError} e - 操作のエラー．
 * @returns {Response} 400 と { error, candidates }．
 */
function opFail(e) {
  return fail(400, e.message, e.candidates.length ? { candidates: e.candidates } : {});
}

/**
 * GET /api/v1/help：生成AI向けの使い方を返す．?u= を指定すると，そのユーザーの現在のボードを含める．
 *
 * @param {Request} request - 受信したリクエスト．
 * @param {object} env - Workers の環境変数とバインディング．
 * @returns {Promise<Response>} Markdown の説明文．
 */
export async function getHelp(request, env) {
  return markdown(await buildHelp(env, new URL(request.url).origin, new URL(request.url).searchParams.get("u")));
}

/**
 * 説明文を生成する．ユーザーが存在する場合は現在のボードと版を含める．
 *
 * @param {object} env - Workers の環境変数とバインディング．
 * @param {string} apiOrigin - APIのオリジン．
 * @param {string|null} rawUserId - 入力されたユーザーID．
 * @returns {Promise<string>} Markdown の説明文．
 */
async function buildHelp(env, apiOrigin, rawUserId) {
  const userId = normalizeUserId(rawUserId);
  const opts = { apiOrigin };
  if (userId) {
    const current = await loadBoard(env, userId);
    if (current) Object.assign(opts, { userId, board: current.board, version: current.version });
  }
  return helpText(opts);
}

/**
 * GET /help/:userId：生成AI向けの説明文（現在のボードを含む）を text/plain で返す．
 * クエリを含まない短いURLとし，AIの読み取りの道具が確実に取得できるようにする．
 *
 * @param {object} env - Workers の環境変数とバインディング．
 * @param {string} apiOrigin - APIのオリジン．
 * @param {string} userId - ユーザーID（正規化済み）．
 * @returns {Promise<Response>} 説明文．ユーザーが存在しない場合は 404 のテキスト．
 */
export async function getHelpText(env, apiOrigin, userId) {
  if (!(await loadBoard(env, userId))) return plainText(`ユーザー「${userId}」は存在しません．ボードの内容を推測せず，利用者にユーザーIDを確認してください．\n`, 404);
  return plainText(await buildHelp(env, apiOrigin, userId));
}

/**
 * GET /md/:userId：ボードの Markdown を text/plain で返す．
 *
 * @param {object} env - Workers の環境変数とバインディング．
 * @param {string} userId - ユーザーID（正規化済み）．
 * @returns {Promise<Response>} ボードの Markdown．ユーザーが存在しない場合は 404 のテキスト．
 */
export async function getBoardText(env, userId) {
  const current = await loadBoard(env, userId);
  if (!current) return plainText(`ユーザー「${userId}」は存在しません．ボードの内容を推測せず，利用者にユーザーIDを確認してください．\n`, 404);
  return plainText(boardMarkdown(userId, current.board, current.version));
}

/**
 * GET /api/v1/boards/:userId：ボードを返す．?format=md の場合は Markdown で返す．
 *
 * @param {Request} request - 受信したリクエスト．
 * @param {object} env - Workers の環境変数とバインディング．
 * @param {string} userId - ユーザーID．
 * @returns {Promise<Response>} { userId, board, version, updatedAt } または Markdown．
 */
export async function getBoardV1(request, env, userId) {
  const current = await loadBoard(env, userId);
  if (!current) return fail(404, "ユーザーが存在しません");
  if (new URL(request.url).searchParams.get("format") === "md") return markdown(boardMarkdown(userId, current.board, current.version));
  return json({ userId, ...current });
}

/**
 * POST /api/v1/boards/:userId/ops：操作の配列を適用する．
 *
 * @param {Request} request - 本文が { pin, ops } のリクエスト．
 * @param {object} env - Workers の環境変数とバインディング．
 * @param {string} userId - ユーザーID．
 * @returns {Promise<Response>} { version, prevVersion, results, summary, board }．
 */
export async function postOps(request, env, userId) {
  const body = await readJson(request);
  if (!body) return fail(400, "本文は {\"pin\": \"1234\", \"ops\": [...]} 形式のJSONで指定してください");
  const authError = await authorizeWrite(request, env, userId, body.pin);
  if (authError) return authError;
  try {
    return json(await applyOpsAndSave(env, userId, body.ops, "api"));
  } catch (e) {
    if (e instanceof OpError) return opFail(e);
    throw e;
  }
}

/**
 * 置き換え用のボードの欠けている値（id，body，deadline，done，milestones）を補う．title は補わない（必須）．
 *
 * @param {any} board - 送信されたボード．
 * @returns {any} 値を補ったボード（形式が明らかに異なる場合はそのまま返す）．
 */
function fillDefaults(board) {
  if (!board || !Array.isArray(board.tasks)) return board;
  const fill = (b, prefix) => (b && typeof b === "object" ? { body: "", deadline: "", done: false, ...b, id: b.id || newId(prefix) } : b);
  return {
    tasks: board.tasks.map((t) => {
      const task = fill(t, "t");
      if (task && typeof task === "object") task.milestones = Array.isArray(task.milestones) ? task.milestones.map((m) => fill(m, "m")) : [];
      return task;
    }),
  };
}

/**
 * PUT /api/v1/boards/:userId：ボード全体を置き換える．
 *
 * @param {Request} request - 本文が { pin, board } のリクエスト．
 * @param {object} env - Workers の環境変数とバインディング．
 * @param {string} userId - ユーザーID．
 * @returns {Promise<Response>} { version, prevVersion, removed, board }．
 */
export async function putBoardV1(request, env, userId) {
  const body = await readJson(request);
  if (!body) return fail(400, "本文は {\"pin\": \"1234\", \"board\": {\"tasks\": [...]}} 形式のJSONで指定してください");
  const authError = await authorizeWrite(request, env, userId, body.pin);
  if (authError) return authError;
  const board = fillDefaults(body.board);
  const err = validateBoard(board);
  if (err) return fail(400, err);
  const normalized = normalizeBoard(board);
  return json({ ...(await replaceBoard(env, userId, normalized, "api")), board: normalized });
}

/**
 * GET /api/v1/boards/:userId/history：変更履歴の一覧を返す．
 *
 * @param {object} env - Workers の環境変数とバインディング．
 * @param {string} userId - ユーザーID．
 * @returns {Promise<Response>} { history: [{ version, source, summary, createdAt }] }（新しい順）．
 */
export async function getHistoryList(env, userId) {
  return json({ history: await listHistory(env, userId) });
}

/**
 * GET /api/v1/boards/:userId/history/:version：指定したバージョンのボードを返す．
 *
 * @param {object} env - Workers の環境変数とバインディング．
 * @param {string} userId - ユーザーID．
 * @param {number} version - バージョン．
 * @returns {Promise<Response>} { version, board }．
 */
export async function getHistoryItem(env, userId, version) {
  const board = await getHistoryBoard(env, userId, version);
  if (!board) return fail(404, `version ${version} は変更履歴にありません`);
  return json({ version, board });
}

/**
 * POST /api/v1/boards/:userId/restore：変更履歴の指定したバージョンに戻す．
 *
 * @param {Request} request - 本文が { version, pin? } のリクエスト（画面からは編集用トークンを用いる）．
 * @param {object} env - Workers の環境変数とバインディング．
 * @param {string} userId - ユーザーID．
 * @returns {Promise<Response>} { version, board }．
 */
export async function postRestore(request, env, userId) {
  const body = await readJson(request);
  if (!body || !Number.isInteger(body.version)) return fail(400, "本文は {\"version\": 12} 形式のJSONで指定してください");
  const authError = await authorizeWrite(request, env, userId, body.pin);
  if (authError) return authError;
  const result = await restoreVersion(env, userId, body.version);
  if (!result) return fail(404, `version ${body.version} は変更履歴にありません`);
  return json(result);
}
