/**
 * ボードの読み込み，保存，変更履歴．
 * ボードを保存するたびに，保存後のボードを変更履歴に記録し，ユーザーごとに直近 HISTORY_LIMIT 件を保持する．
 */
import { OpError, applyOps } from "./ops.js";
import { migrateBoard, stampTimestamps } from "./schema.js";
import { normalizeBoard, validateBoard } from "./validate.js";

/** ユーザーごとに保持する変更履歴の件数． */
export const HISTORY_LIMIT = 50;
/** 画面からの連続した保存を1件の履歴にまとめる時間（ミリ秒）． */
const UI_COALESCE_MS = 10 * 60 * 1000;
/** 同時に保存された場合に再試行する回数． */
const MAX_RETRY = 3;

/**
 * ボードを読み込む．
 *
 * @param {object} env - Workers の環境変数とバインディング．
 * @param {string} userId - ユーザーID．
 * @returns {Promise<{board: object, version: number, updatedAt: number}|null>} ボード．ユーザーが存在しない場合は null．
 */
export async function loadBoard(env, userId) {
  const row = await env.DB.prepare("SELECT data, version, updated_at FROM boards WHERE user_id = ?").bind(userId).first();
  if (!row) return null;
  return { board: migrateBoard(JSON.parse(row.data)), version: row.version, updatedAt: row.updated_at };
}

/**
 * ボードを保存し，変更履歴に記録する．バージョンが baseVersion と異なる場合は保存しない（楽観的排他制御）．
 * 保存の前に，現在のボードとの比較で各ボックスの作成日時，更新日時，完了日時を設定する．
 *
 * @param {object} env - Workers の環境変数とバインディング．
 * @param {string} userId - ユーザーID．
 * @param {number} baseVersion - 編集の元にしたバージョン．
 * @param {object} board - 保存するボード（検証済み）．
 * @param {string} source - 変更の経路（"ui"，"api"，"link"，"restore"）．
 * @param {string} [summary=""] - 変更の要約．
 * @returns {Promise<{version: number, updatedAt: number, board: object}|null>} 保存後のバージョンとボード．バージョンが一致しない場合は null．
 */
export async function commitBoard(env, userId, baseVersion, board, source, summary = "") {
  const now = Date.now();
  const current = await loadBoard(env, userId);
  if (!current || current.version !== baseVersion) return null;
  const data = JSON.stringify(normalizeBoard(stampTimestamps(current.board, structuredClone(board), now)));
  const result = await env.DB.prepare("UPDATE boards SET data = ?, version = version + 1, updated_at = ? WHERE user_id = ? AND version = ?")
    .bind(data, now, userId, baseVersion)
    .run();
  if (result.meta.changes === 0) return null;
  const version = baseVersion + 1;
  await recordHistory(env, userId, version, data, source, summary, now);
  return { version, updatedAt: now, board: JSON.parse(data) };
}

/**
 * 変更履歴を記録し，古い履歴を削除する．画面からの保存が続く場合は，直前の画面からの履歴を上書きして1件にまとめる．
 *
 * @param {object} env - Workers の環境変数とバインディング．
 * @param {string} userId - ユーザーID．
 * @param {number} version - 保存後のバージョン．
 * @param {string} data - 保存後のボードのJSON文字列．
 * @param {string} source - 変更の経路．
 * @param {string} summary - 変更の要約．
 * @param {number} now - 現在時刻（UNIXミリ秒）．
 * @returns {Promise<void>}
 */
async function recordHistory(env, userId, version, data, source, summary, now) {
  if (source === "ui") {
    const last = await env.DB.prepare("SELECT id, source, created_at FROM board_history WHERE user_id = ? ORDER BY id DESC LIMIT 1").bind(userId).first();
    if (last && last.source === "ui" && now - last.created_at < UI_COALESCE_MS) {
      await env.DB.prepare("UPDATE board_history SET version = ?, data = ? WHERE id = ?").bind(version, data, last.id).run();
      return;
    }
  }
  await env.DB.batch([
    env.DB.prepare("INSERT INTO board_history (user_id, version, data, source, summary, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(userId, version, data, source, summary, now),
    env.DB.prepare("DELETE FROM board_history WHERE user_id = ? AND id NOT IN (SELECT id FROM board_history WHERE user_id = ? ORDER BY id DESC LIMIT ?)")
      .bind(userId, userId, HISTORY_LIMIT),
  ]);
}

/**
 * ユーザーを作成した直後の空のボードを変更履歴に記録する．
 *
 * @param {object} env - Workers の環境変数とバインディング．
 * @param {string} userId - ユーザーID．
 * @param {string} data - ボードのJSON文字列．
 * @param {number} now - 現在時刻（UNIXミリ秒）．
 * @returns {D1PreparedStatement} 履歴を挿入するSQL文（呼び出し側の batch に含める）．
 */
export function initialHistoryStatement(env, userId, data, now) {
  return env.DB.prepare("INSERT INTO board_history (user_id, version, data, source, summary, created_at) VALUES (?, 1, ?, 'init', '', ?)")
    .bind(userId, data, now);
}

/**
 * 操作の配列を最新のボードに適用して保存する．他の保存と衝突した場合は最新のボードに適用し直す．
 *
 * @param {object} env - Workers の環境変数とバインディング．
 * @param {string} userId - ユーザーID．
 * @param {object[]} ops - 操作の配列．
 * @param {string} source - 変更の経路（"api" または "link"）．
 * @returns {Promise<{version: number, prevVersion: number, results: object[], summary: string, board: object}>} 保存結果．
 * @throws {OpError} 操作が不正な場合，またはユーザーが存在しない場合．
 */
export async function applyOpsAndSave(env, userId, ops, source) {
  for (let attempt = 0; attempt < MAX_RETRY; attempt++) {
    const current = await loadBoard(env, userId);
    if (!current) throw new OpError("ユーザーが存在しません");
    const { board, results, summary } = applyOps(current.board, ops);
    const err = validateBoard(board);
    if (err) throw new OpError(err);
    const saved = await commitBoard(env, userId, current.version, board, source, summary);
    if (saved) return { version: saved.version, prevVersion: current.version, results, summary, board: saved.board };
  }
  throw new OpError("他の保存と衝突したため，保存できませんでした．再度お試しください");
}

/**
 * 変更履歴の一覧を新しい順に返す．
 *
 * @param {object} env - Workers の環境変数とバインディング．
 * @param {string} userId - ユーザーID．
 * @returns {Promise<{version: number, source: string, summary: string, createdAt: number}[]>} 変更履歴．
 */
export async function listHistory(env, userId) {
  const { results } = await env.DB.prepare("SELECT version, source, summary, created_at FROM board_history WHERE user_id = ? ORDER BY id DESC")
    .bind(userId)
    .all();
  return results.map((r) => ({ version: r.version, source: r.source, summary: r.summary, createdAt: r.created_at }));
}

/**
 * 指定したバージョンのボードを変更履歴から取得する．
 *
 * @param {object} env - Workers の環境変数とバインディング．
 * @param {string} userId - ユーザーID．
 * @param {number} version - バージョン．
 * @returns {Promise<object|null>} ボード．履歴に無い場合は null．
 */
export async function getHistoryBoard(env, userId, version) {
  const row = await env.DB.prepare("SELECT data FROM board_history WHERE user_id = ? AND version = ? ORDER BY id DESC LIMIT 1")
    .bind(userId, version)
    .first();
  return row ? migrateBoard(JSON.parse(row.data)) : null;
}

/**
 * ボードを変更履歴の指定したバージョンの内容に戻す（戻した結果を新しいバージョンとして保存する）．
 *
 * @param {object} env - Workers の環境変数とバインディング．
 * @param {string} userId - ユーザーID．
 * @param {number} version - 戻す先のバージョン．
 * @returns {Promise<{version: number, board: object}|null>} 保存結果．履歴に無い場合は null．
 */
export async function restoreVersion(env, userId, version) {
  const target = await getHistoryBoard(env, userId, version);
  if (!target) return null;
  for (let attempt = 0; attempt < MAX_RETRY; attempt++) {
    const current = await loadBoard(env, userId);
    const saved = await commitBoard(env, userId, current.version, target, "restore", `v${version} に戻す`);
    if (saved) return { version: saved.version, board: saved.board };
  }
  throw new OpError("他の保存と衝突したため，戻せませんでした．再度お試しください");
}

/**
 * ボード全体を置き換える．
 *
 * @param {object} env - Workers の環境変数とバインディング．
 * @param {string} userId - ユーザーID．
 * @param {object} board - 新しいボード（検証済み）．
 * @param {string} source - 変更の経路．
 * @returns {Promise<{version: number, prevVersion: number, removed: number}>} 保存結果と，削除されたボックスの数．
 */
export async function replaceBoard(env, userId, board, source) {
  const newIds = new Set(board.tasks.flatMap((t) => [t.id, ...t.milestones.map((m) => m.id)]));
  for (let attempt = 0; attempt < MAX_RETRY; attempt++) {
    const current = await loadBoard(env, userId);
    const oldIds = current.board.tasks.flatMap((t) => [t.id, ...t.milestones.map((m) => m.id)]);
    const removed = oldIds.filter((id) => !newIds.has(id)).length;
    const summary = `ボード全体を置き換え（タスク${board.tasks.length}件，削除${removed}件）`;
    const saved = await commitBoard(env, userId, current.version, board, source, summary);
    if (saved) return { version: saved.version, prevVersion: current.version, removed };
  }
  throw new OpError("他の保存と衝突したため，保存できませんでした．再度お試しください");
}
