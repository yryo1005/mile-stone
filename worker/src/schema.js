/**
 * ボードのデータの版の移行と，作成日時・更新日時・完了日時の記録．
 */
import { LIMITS, SCHEMA_VERSION } from "./validate.js";

/** 見出しが空になる場合に用いる見出し． */
const UNTITLED = "（無題）";

/**
 * 版1のボックス（text を持つ）を版2のボックス（title と body を持つ）に変換する．
 * テキストの1行目を見出しとし，2行目以降を本文とする．1行目のディスプレイ数式（$$...$$）以降は本文に移す．
 * 1行目が長すぎる場合は，先頭の30文字を見出しとし，テキスト全体を本文とする．見出しが空になる場合は「（無題）」とする．
 *
 * @param {object} box - 版1のボックス { id, text, deadline, done }．
 * @returns {object} 版2のボックス { id, title, body, deadline, done, createdAt, updatedAt, doneAt }．
 */
export function migrateBox(box) {
  if (typeof box.title === "string") return box;
  const text = typeof box.text === "string" ? box.text : "";
  const [first, ...rest] = text.split(/\r?\n/);
  let title = first.trim();
  let body = rest.join("\n").trim();
  const display = title.indexOf("$$");
  if (display >= 0) {
    body = [title.slice(display), body].filter(Boolean).join("\n");
    title = title.slice(0, display).trim();
  }
  if (title.length > LIMITS.maxTitleLength) {
    body = text.trim();
    title = `${title.slice(0, 30)}…`;
  }
  const { text: _omit, ...others } = box;
  return { ...others, title: title || UNTITLED, body, createdAt: null, updatedAt: null, doneAt: null };
}

/**
 * ボードを現在の版に移行する．現在の版のボードはそのまま返す．
 *
 * @param {object} board - 任意の版のボード．
 * @returns {object} 現在の版のボード．
 */
export function migrateBoard(board) {
  if (board && board.schemaVersion >= SCHEMA_VERSION) return board;
  return {
    schemaVersion: SCHEMA_VERSION,
    tasks: (board?.tasks ?? []).map((t) => ({ ...migrateBox(t), milestones: (t.milestones ?? []).map(migrateBox) })),
  };
}

/**
 * ボックスの内容（見出し，本文，期日，完了）が変化したかを判定する．
 *
 * @param {object} a - 変更前のボックス．
 * @param {object} b - 変更後のボックス．
 * @returns {boolean} いずれかが変化した場合に true．
 */
function contentChanged(a, b) {
  return a.title !== b.title || a.body !== b.body || a.deadline !== b.deadline || a.done !== b.done;
}

/**
 * 1つのボックスの時刻を，変更前のボックスと比較して設定する．
 *
 * @param {object} box - 変更後のボックス（変更する）．
 * @param {object|undefined} prev - 変更前の同じIDのボックス（新しいボックスの場合は undefined）．
 * @param {number} now - 現在時刻（UNIXミリ秒）．
 * @returns {void}
 */
function stampBox(box, prev, now) {
  if (!prev) {
    box.createdAt = Number.isInteger(box.createdAt) ? box.createdAt : now;
    box.updatedAt = Number.isInteger(box.updatedAt) ? box.updatedAt : now;
    box.doneAt = box.done ? (Number.isInteger(box.doneAt) ? box.doneAt : now) : null;
    return;
  }
  box.createdAt = prev.createdAt ?? null;
  box.updatedAt = contentChanged(prev, box) ? now : prev.updatedAt ?? null;
  if (box.done === prev.done) box.doneAt = prev.doneAt ?? null;
  else box.doneAt = box.done ? now : null;
}

/**
 * ボード内の各ボックスの作成日時，更新日時，完了日時を設定する．
 * 利用者やAIが送信した時刻は用いず，変更前のボードとの比較のみで決める（復元等で現れたボックスは保持している時刻を用いる）．
 *
 * @param {object|null} prevBoard - 変更前のボード（版2）．
 * @param {object} nextBoard - 変更後のボード（変更する）．
 * @param {number} now - 現在時刻（UNIXミリ秒）．
 * @returns {object} 時刻を設定した nextBoard．
 */
export function stampTimestamps(prevBoard, nextBoard, now) {
  const prev = new Map();
  for (const t of prevBoard?.tasks ?? []) {
    prev.set(t.id, t);
    for (const m of t.milestones) prev.set(m.id, m);
  }
  for (const t of nextBoard.tasks) {
    stampBox(t, prev.get(t.id), now);
    for (const m of t.milestones) stampBox(m, prev.get(m.id), now);
  }
  return nextBoard;
}
