/**
 * 操作エンジン：操作の配列をボードに順に適用する．
 * JSON API とリンクの両方から用いる．いずれかの操作が失敗した場合は例外を送出し，ボードは保存しない．
 * ボードの基本操作は画面と共通の docs/js/model.js を用いる．
 */
import {
  cloneBoard, deleteBox, insertMilestone, insertTask, makeMilestone, makeTask, moveMilestone, updateBox,
} from "../../docs/js/model.js";
import { bodyError, titleError } from "./validate.js";

/** 1回に適用できる操作の数の上限． */
export const MAX_OPS = 100;
/** 締め切りの形式． */
const DEADLINE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 操作の失敗．利用者（AI）に返すメッセージと，曖昧な指定の場合の候補を持つ． */
export class OpError extends Error {
  /**
   * @param {string} message - エラーメッセージ．
   * @param {object[]} [candidates=[]] - 候補のボックス（{ id, text }）．
   */
  constructor(message, candidates = []) {
    super(message);
    this.candidates = candidates;
  }
}

/**
 * ボード内のボックスを種類ごとに列挙する．
 *
 * @param {object} board - ボード．
 * @param {"task"|"milestone"|"any"} kind - 列挙するボックスの種類．
 * @returns {{box: object, task: object|null, kind: string}[]} ボックス，所属するタスク（タスクの場合は null），種類．
 */
function listBoxes(board, kind) {
  const out = [];
  for (const t of board.tasks) {
    if (kind !== "milestone") out.push({ box: t, task: null, kind: "task" });
    if (kind !== "task") for (const m of t.milestones) out.push({ box: m, task: t, kind: "milestone" });
  }
  return out;
}

/**
 * IDまたは見出しでボックスを特定する．見出しは完全一致を優先し，無ければ部分一致（大文字と小文字を区別しない）で探す．
 *
 * @param {object} board - ボード．
 * @param {string|undefined} id - ボックスのID．
 * @param {string|undefined} match - ボックスの見出し．
 * @param {"task"|"milestone"|"any"} kind - 探すボックスの種類．
 * @param {string} label - エラーメッセージに用いる引数の名前（操作の対象そのものの場合は空文字）．
 * @returns {{box: object, task: object|null, kind: string}} 特定したボックス．
 * @throws {OpError} 見つからない場合，または複数に一致した場合．
 */
export function resolveBox(board, id, match, kind, label) {
  const all = listBoxes(board, kind);
  const pre = label ? `${label}: ` : "";
  const kindName = { task: "タスク", milestone: "マイルストーン", any: "ボックス" }[kind];
  if (id) {
    const hit = all.find((x) => x.box.id === id);
    if (!hit) throw new OpError(`${pre}ID "${id}" の${kindName}が見つかりません`);
    return hit;
  }
  if (typeof match !== "string" || match === "") throw new OpError(`${pre}id または match を指定してください`);
  let hits = all.filter((x) => x.box.title === match);
  if (hits.length === 0) hits = all.filter((x) => x.box.title.toLowerCase().includes(match.toLowerCase()));
  if (hits.length === 1) return hits[0];
  const candidates = (hits.length ? hits : all).slice(0, 20).map((x) => ({ id: x.box.id, title: x.box.title }));
  if (hits.length === 0) throw new OpError(`${pre}"${match}" に一致する${kindName}がありません`, candidates);
  throw new OpError(`${pre}"${match}" に一致する${kindName}が複数あります．id で指定してください`, candidates);
}

/**
 * 見出しの値を検証する．
 *
 * @param {any} v - 値．
 * @returns {string} 検証した見出し（前後の空白を除く）．
 * @throws {OpError} 空，改行を含む，長すぎる場合．
 */
function checkTitle(v) {
  const t = typeof v === "string" ? v.trim() : v;
  const err = titleError(t);
  if (err) throw new OpError(err);
  return t;
}

/**
 * 本文の値を検証する．
 *
 * @param {any} v - 値．
 * @returns {string} 検証した本文．
 * @throws {OpError} 文字列でない場合や長すぎる場合．
 */
function checkBody(v) {
  const err = bodyError(v);
  if (err) throw new OpError(err);
  return v;
}

/**
 * 締め切りの値を検証する．
 *
 * @param {any} v - 値（"YYYY-MM-DD" または "" で締め切りなし）．
 * @returns {string} 検証した締め切り．
 * @throws {OpError} 形式が不正な場合．
 */
function checkDeadline(v) {
  if (v === "" || v === null) return "";
  if (typeof v !== "string" || !DEADLINE_RE.test(v) || Number.isNaN(Date.parse(v))) {
    throw new OpError(`deadline "${v}" は YYYY-MM-DD 形式で指定してください（締め切りなしは空文字）`);
  }
  return v;
}

/**
 * 完了フラグの値を検証する．リンクから渡される文字列（"true"，"1" 等）も受け付ける．
 *
 * @param {any} v - 値．
 * @returns {boolean} 完了フラグ．
 * @throws {OpError} 解釈できない場合．
 */
function checkDone(v) {
  if (typeof v === "boolean") return v;
  if (["true", "1", "yes"].includes(String(v).toLowerCase())) return true;
  if (["false", "0", "no"].includes(String(v).toLowerCase())) return false;
  throw new OpError(`done "${v}" は true または false で指定してください`);
}

/**
 * 操作からボックスの値（title，body，deadline，done）を取り出す．
 *
 * @param {object} op - 操作．
 * @param {boolean} requireTitle - title を必須とするか．
 * @returns {{title?: string, body?: string, deadline?: string, done?: boolean}} 指定された値のみを持つオブジェクト．
 */
function boxFields(op, requireTitle) {
  const f = {};
  if (op.text !== undefined && op.title === undefined) throw new OpError("text は使えません．見出しは title，本文は body で指定してください");
  if (op.title !== undefined) f.title = checkTitle(op.title);
  else if (requireTitle) throw new OpError("title（見出し）を指定してください");
  if (op.body !== undefined) f.body = checkBody(op.body);
  if (op.deadline !== undefined) f.deadline = checkDeadline(op.deadline);
  if (op.done !== undefined) f.done = checkDone(op.done);
  return f;
}

/**
 * 挿入または移動の位置を，配列上の位置に変換する．
 * after（ID）または after_match（見出し）で指定したボックスの直後，position が "first" なら先頭，それ以外は末尾とする．
 *
 * @param {object} board - ボード．
 * @param {object[]} array - 挿入先の配列（タスクの配列，またはマイルストーンの配列）．
 * @param {object} op - 操作．
 * @param {"task"|"milestone"} kind - 配列の要素の種類．
 * @returns {number} 配列上の位置．
 */
function positionIndex(board, array, op, kind) {
  if (op.after || op.after_match) {
    const { box } = resolveBox(board, op.after, op.after_match, kind, "after");
    const i = array.findIndex((x) => x.id === box.id);
    if (i < 0) throw new OpError("after: 同じタスクのマイルストーンを指定してください");
    return i + 1;
  }
  return op.position === "first" ? 0 : array.length;
}

/**
 * 表示用に長いテキストを切り詰める．
 *
 * @param {string} s - テキスト．
 * @returns {string} 30文字以内のテキスト．
 */
function short(s) {
  return s.length > 30 ? `${s.slice(0, 29)}…` : s;
}

/** 各操作の実装．引数は (board, op)，戻り値は { board, id, summary }． */
const HANDLERS = {
  add_task(board, op) {
    const task = makeTask(boxFields(op, true));
    const milestones = op.milestones ?? [];
    if (!Array.isArray(milestones)) throw new OpError("add_task: milestones は配列で指定してください");
    task.milestones = milestones.map((m) => makeMilestone(boxFields({ op: "add_task.milestones", ...m }, true)));
    const index = positionIndex(board, board.tasks, op, "task");
    return { board: insertTask(board, index, task), id: task.id, summary: `タスク追加「${short(task.title)}」` };
  },
  add_milestone(board, op) {
    const { box: task } = resolveBox(board, op.task, op.task_match, "task", "task");
    const ms = makeMilestone(boxFields(op, true));
    const index = positionIndex(board, task.milestones, op, "milestone");
    return { board: insertMilestone(board, task.id, index, ms), id: ms.id, summary: `マイルストーン追加「${short(ms.title)}」` };
  },
  update(board, op) {
    const { box } = resolveBox(board, op.id, op.match, "any", "");
    const fields = boxFields(op, false);
    if (Object.keys(fields).length === 0) throw new OpError("title，body，deadline，done のいずれかを指定してください");
    let verb = "更新";
    if (fields.done === true && Object.keys(fields).length === 1) verb = "完了";
    if (fields.done === false && Object.keys(fields).length === 1) verb = "未完了に戻す";
    return { board: updateBox(board, box.id, fields), id: box.id, summary: `${verb}「${short(box.title)}」` };
  },
  append_body(board, op) {
    const { box } = resolveBox(board, op.id, op.match, "any", "");
    if (typeof op.body !== "string" || op.body.trim() === "") throw new OpError("追記する body を指定してください");
    const body = box.body ? `${box.body}\n${op.body}` : op.body;
    return { board: updateBox(board, box.id, { body: checkBody(body) }), id: box.id, summary: `本文に追記「${short(box.title)}」` };
  },
  delete(board, op) {
    const { box } = resolveBox(board, op.id, op.match, "any", "");
    return { board: deleteBox(board, box.id), id: box.id, summary: `削除「${short(box.title)}」` };
  },
  move_task(board, op) {
    const { box } = resolveBox(board, op.id, op.match, "task", "");
    const next = cloneBoard(board);
    const from = next.tasks.findIndex((t) => t.id === box.id);
    const [moved] = next.tasks.splice(from, 1);
    next.tasks.splice(positionIndex(next, next.tasks, op, "task"), 0, moved);
    return { board: next, id: box.id, summary: `タスク移動「${short(box.title)}」` };
  },
  move_milestone(board, op) {
    const { box, task } = resolveBox(board, op.id, op.match, "milestone", "");
    const from = task.milestones.findIndex((m) => m.id === box.id);
    const rest = task.milestones.filter((m) => m.id !== box.id);
    const to = positionIndex(board, rest, op, "milestone");
    return { board: moveMilestone(board, task.id, from, to), id: box.id, summary: `マイルストーン移動「${short(box.title)}」` };
  },
};

/** 利用できる操作の名前． */
export const OP_NAMES = Object.keys(HANDLERS);

/**
 * 操作の配列をボードに順に適用する．
 *
 * @param {object} board - 元のボード（変更しない）．
 * @param {object[]} ops - 操作の配列．各操作は { op: string, ... }．
 * @returns {{board: object, results: {op: string, id: string}[], summary: string}}
 *   適用後のボード，各操作の対象（追加した場合は新しいID），変更の要約．
 * @throws {OpError} 操作が不正な場合．メッセージには失敗した操作の番号を含む．
 */
export function applyOps(board, ops) {
  if (!Array.isArray(ops) || ops.length === 0) throw new OpError("ops は1つ以上の操作の配列で指定してください");
  if (ops.length > MAX_OPS) throw new OpError(`操作が多すぎます（${MAX_OPS}件以内）`);
  let current = cloneBoard(board);
  const results = [];
  const summaries = [];
  ops.forEach((op, i) => {
    const handler = op && typeof op === "object" ? HANDLERS[op.op] : undefined;
    if (!handler) throw new OpError(`ops[${i}]: 不明な操作 "${op?.op}"．利用できる操作: ${OP_NAMES.join(", ")}`);
    try {
      const r = handler(current, op);
      current = r.board;
      results.push({ op: op.op, id: r.id });
      summaries.push(r.summary);
    } catch (e) {
      if (e instanceof OpError) throw new OpError(`ops[${i}] (${op.op}): ${e.message}`, e.candidates);
      throw e;
    }
  });
  const summary = summaries.length > 3 ? `${summaries.slice(0, 3).join("，")} ほか${summaries.length - 3}件` : summaries.join("，");
  return { board: current, results, summary };
}
