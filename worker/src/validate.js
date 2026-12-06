/**
 * 入力値（ユーザーID，PIN，ボード）の検証を行う関数群．
 */

/** ユーザーIDの形式：小文字の英字，数字，ハイフン，アンダースコアの1〜32文字． */
export const USER_ID_RE = /^[a-z0-9_-]{1,32}$/;
/** 作成できないユーザーID（管理者や機能の名前と紛らわしいもの）． */
export const RESERVED_USER_IDS = new Set([
  "admin", "administrator", "root", "system", "owner", "official", "support", "staff", "moderator",
  "api", "help", "l", "login", "logout", "new", "settings", "static", "assets", "docs", "www",
  "mile-stone", "milestone", "null", "undefined",
]);

/**
 * ユーザーIDを正規化する．大文字は小文字に変換する．
 *
 * @param {any} value - 入力されたユーザーID．
 * @returns {string|null} 小文字に変換したユーザーID．形式が不正な場合は null．
 */
export function normalizeUserId(value) {
  if (typeof value !== "string") return null;
  const id = value.toLowerCase();
  return USER_ID_RE.test(id) ? id : null;
}
/** PINの形式：数字4桁． */
export const PIN_RE = /^[0-9]{4}$/;
/** 締め切りの形式：空文字または YYYY-MM-DD． */
const DEADLINE_RE = /^$|^\d{4}-\d{2}-\d{2}$/;
/** ボックスIDの形式． */
const BOX_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

export const LIMITS = {
  maxTasks: 200,
  maxMilestones: 200,
  maxTitleLength: 200,
  maxBodyLength: 5000,
  maxBoardBytes: 512 * 1024,
};

/** 現在のボードのデータの版． */
export const SCHEMA_VERSION = 2;

/**
 * 見出しを検証する．見出しは空白以外の文字を含む1行の文字列である．
 *
 * @param {any} title - 見出し．
 * @returns {string|null} 問題がある場合はエラーメッセージ，問題が無い場合は null．
 */
export function titleError(title) {
  if (typeof title !== "string" || title.trim() === "") return "title（見出し）は必須です";
  if (/[\r\n]/.test(title)) return "title（見出し）は1行で指定してください（改行は body に書く）";
  if (title.length > LIMITS.maxTitleLength) return `title（見出し）は${LIMITS.maxTitleLength}文字以内で指定してください`;
  return null;
}

/**
 * 本文を検証する．
 *
 * @param {any} body - 本文．
 * @returns {string|null} 問題がある場合はエラーメッセージ，問題が無い場合は null．
 */
export function bodyError(body) {
  if (typeof body !== "string") return "body（本文）は文字列で指定してください";
  if (body.length > LIMITS.maxBodyLength) return `body（本文）は${LIMITS.maxBodyLength}文字以内で指定してください`;
  return null;
}

/**
 * 時刻（UNIXミリ秒）または null であるかを判定する．
 *
 * @param {any} v - 値．
 * @returns {boolean} 省略，null，または0以上の整数の場合に true．
 */
function isTimeOrNull(v) {
  return v === undefined || v === null || (Number.isInteger(v) && v >= 0);
}

/**
 * 1つのボックス（タスクまたはマイルストーン）の形式を検証する．
 *
 * @param {any} box - 検証する値．
 * @param {string} where - エラーメッセージに用いる位置の説明．
 * @returns {string|null} 問題がある場合はエラーメッセージ，問題が無い場合は null．
 */
function validateBox(box, where) {
  if (typeof box !== "object" || box === null) return `${where} がオブジェクトではありません`;
  if (typeof box.id !== "string" || !BOX_ID_RE.test(box.id)) return `${where}.id が不正です`;
  const err = titleError(box.title) || (box.body === undefined ? null : bodyError(box.body));
  if (err) return `${where}: ${err}`;
  if (typeof box.deadline !== "string" || !DEADLINE_RE.test(box.deadline)) return `${where}.deadline が不正です`;
  if (typeof box.done !== "boolean") return `${where}.done が不正です`;
  for (const key of ["createdAt", "updatedAt", "doneAt"]) if (!isTimeOrNull(box[key])) return `${where}.${key} が不正です`;
  return null;
}

/**
 * ボード全体の形式を検証する．
 *
 * @param {any} board - 検証する値．形式は { tasks: Task[] }，Task は { id, title, body, deadline, done, milestones: Box[] }．
 * @returns {string|null} 問題がある場合はエラーメッセージ，問題が無い場合は null．
 */
export function validateBoard(board) {
  if (typeof board !== "object" || board === null || !Array.isArray(board.tasks)) return "board.tasks が配列ではありません";
  if (board.tasks.length > LIMITS.maxTasks) return "タスクが多すぎます";
  const ids = new Set();
  for (const [i, task] of board.tasks.entries()) {
    const err = validateBox(task, `tasks[${i}]`) || validateMilestones(task, i);
    if (err) return err;
    for (const id of [task.id, ...task.milestones.map((m) => m.id)]) {
      if (ids.has(id)) return `ボックスIDが重複しています: ${id}`;
      ids.add(id);
    }
  }
  return null;
}

/**
 * タスクが持つマイルストーンの配列を検証する．
 *
 * @param {object} task - 検証するタスク．
 * @param {number} i - タスクの添字．
 * @returns {string|null} 問題がある場合はエラーメッセージ，問題が無い場合は null．
 */
function validateMilestones(task, i) {
  if (!Array.isArray(task.milestones)) return `tasks[${i}].milestones が配列ではありません`;
  if (task.milestones.length > LIMITS.maxMilestones) return "マイルストーンが多すぎます";
  for (const [j, m] of task.milestones.entries()) {
    const err = validateBox(m, `tasks[${i}].milestones[${j}]`);
    if (err) return err;
  }
  return null;
}

/**
 * ボードから保存対象のプロパティのみを取り出す（未知のプロパティを除去する）．
 *
 * @param {object} board - 検証済みのボード．
 * @returns {object} { schemaVersion, tasks: Task[] } 形式の正規化されたボード．時刻が無い場合は null とする．
 */
export function normalizeBoard(board) {
  const pick = (b) => ({
    id: b.id,
    title: b.title,
    body: b.body ?? "",
    deadline: b.deadline,
    done: b.done,
    createdAt: b.createdAt ?? null,
    updatedAt: b.updatedAt ?? null,
    doneAt: b.doneAt ?? null,
  });
  return { schemaVersion: SCHEMA_VERSION, tasks: board.tasks.map((t) => ({ ...pick(t), milestones: t.milestones.map(pick) })) };
}
