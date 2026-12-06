/**
 * ボードのデータ操作（追加，更新，削除，並べ替え，表示順の計算）．
 * DOMに依存しない純粋な関数のみを置く．関数はボードを直接変更せず，新しいボードを返す．
 *
 * データ構造：
 *   Board     = { tasks: Task[] }
 *   Task      = { id, title, body, deadline, done, createdAt, updatedAt, doneAt, milestones: Milestone[] }
 *   Milestone = { id, title, body, deadline, done, createdAt, updatedAt, doneAt }
 *   title は1行の見出し（必須），body は本文（Markdown）．deadline は "" または "YYYY-MM-DD"．
 *   時刻（UNIXミリ秒または null）はサーバーが保存時に設定する．配列の順序が「任意の並び」を表す．
 */

/** 並び順のモード：任意の並び． */
export const SORT_MANUAL = "manual";
/** 並び順のモード：期日が近い順． */
export const SORT_DEADLINE = "deadline";

/**
 * 重複しにくいボックスIDを生成する．
 *
 * @param {string} prefix - IDの接頭辞（タスクは "t"，マイルストーンは "m"）．
 * @returns {string} "<prefix>_<乱数>" 形式のID．
 */
export function newId(prefix) {
  const rand = crypto.getRandomValues(new Uint32Array(2));
  return `${prefix}_${rand[0].toString(36)}${rand[1].toString(36)}`;
}

/**
 * ボードを深くコピーする．
 *
 * @param {object} board - コピーするボード．
 * @returns {object} 元のボードと共有部分を持たないボード．
 */
export function cloneBoard(board) {
  return JSON.parse(JSON.stringify(board));
}

/**
 * 新しいタスクを生成する．
 *
 * @param {{title?: string, body?: string, deadline?: string, done?: boolean}} fields - 初期値．
 * @returns {object} マイルストーンを持たないタスク．
 */
export function makeTask(fields = {}) {
  return { ...makeBox("t", fields), milestones: [] };
}

/**
 * 新しいボックスの共通部分を生成する．
 *
 * @param {string} prefix - IDの接頭辞．
 * @param {{title?: string, body?: string, deadline?: string, done?: boolean}} fields - 初期値．
 * @returns {object} ボックス（時刻は null）．
 */
function makeBox(prefix, fields) {
  return {
    id: newId(prefix),
    title: fields.title ?? "",
    body: fields.body ?? "",
    deadline: fields.deadline ?? "",
    done: fields.done ?? false,
    createdAt: null,
    updatedAt: null,
    doneAt: null,
  };
}

/**
 * 新しいマイルストーンを生成する．
 *
 * @param {{title?: string, body?: string, deadline?: string, done?: boolean}} fields - 初期値．
 * @returns {object} マイルストーン．
 */
export function makeMilestone(fields = {}) {
  return makeBox("m", fields);
}

/**
 * タスクを指定した配列上の位置に挿入する．
 *
 * @param {object} board - 元のボード．
 * @param {number} index - 挿入位置（0 〜 tasks.length）．
 * @param {object} task - 挿入するタスク．
 * @returns {object} タスクを挿入した新しいボード．
 */
export function insertTask(board, index, task) {
  const next = cloneBoard(board);
  next.tasks.splice(clamp(index, 0, next.tasks.length), 0, task);
  return next;
}

/**
 * マイルストーンを指定したタスクの配列上の位置に挿入する．
 *
 * @param {object} board - 元のボード．
 * @param {string} taskId - 挿入先のタスクのID．
 * @param {number} index - 挿入位置（0 〜 milestones.length）．
 * @param {object} milestone - 挿入するマイルストーン．
 * @returns {object} マイルストーンを挿入した新しいボード．
 */
export function insertMilestone(board, taskId, index, milestone) {
  const next = cloneBoard(board);
  const task = next.tasks.find((t) => t.id === taskId);
  if (task) task.milestones.splice(clamp(index, 0, task.milestones.length), 0, milestone);
  return next;
}

/**
 * IDで指定したボックス（タスクまたはマイルストーン）の値を更新する．
 *
 * @param {object} board - 元のボード．
 * @param {string} boxId - 更新するボックスのID．
 * @param {{title?: string, body?: string, deadline?: string, done?: boolean}} fields - 更新する値．
 * @returns {object} 値を更新した新しいボード．
 */
export function updateBox(board, boxId, fields) {
  const next = cloneBoard(board);
  const box = findBox(next, boxId);
  if (box) {
    for (const key of ["title", "body", "deadline", "done"]) if (key in fields) box[key] = fields[key];
  }
  return next;
}

/**
 * IDで指定したボックスを削除する．タスクを削除した場合はそのマイルストーンも削除される．
 *
 * @param {object} board - 元のボード．
 * @param {string} boxId - 削除するボックスのID．
 * @returns {object} ボックスを削除した新しいボード．
 */
export function deleteBox(board, boxId) {
  const next = cloneBoard(board);
  next.tasks = next.tasks.filter((t) => t.id !== boxId);
  for (const t of next.tasks) t.milestones = t.milestones.filter((m) => m.id !== boxId);
  return next;
}

/**
 * IDでボックスを検索する．
 *
 * @param {object} board - 検索するボード．
 * @param {string} boxId - ボックスのID．
 * @returns {object|null} 見つかったボックス（ボード内の実体），見つからない場合は null．
 */
export function findBox(board, boxId) {
  for (const t of board.tasks) {
    if (t.id === boxId) return t;
    const m = t.milestones.find((x) => x.id === boxId);
    if (m) return m;
  }
  return null;
}

/**
 * 締め切りの比較関数．締め切りが早いものを前に，締め切りの無いものを最後に並べる．
 *
 * @param {{deadline: string}} a - 比較するボックス．
 * @param {{deadline: string}} b - 比較するボックス．
 * @returns {number} a を先にする場合は負，b を先にする場合は正，同等の場合は 0．
 */
function compareDeadline(a, b) {
  if (a.deadline === b.deadline) return 0;
  if (!a.deadline) return 1;
  if (!b.deadline) return -1;
  return a.deadline < b.deadline ? -1 : 1;
}

/**
 * 並び順のモードに従ってボックスの配列を並べた新しい配列を返す（安定ソート）．
 *
 * @param {object[]} boxes - 並べるボックスの配列．
 * @param {string} mode - SORT_MANUAL または SORT_DEADLINE．
 * @returns {object[]} 並べ替えた新しい配列．
 */
function sortBoxes(boxes, mode) {
  const copy = [...boxes];
  return mode === SORT_DEADLINE ? copy.sort(compareDeadline) : copy;
}

/**
 * 画面に表示するタスクの順序を計算する．未完了のタスクを左に，完了したタスクを右端に並べる．
 *
 * @param {object} board - ボード．
 * @param {string} mode - SORT_MANUAL または SORT_DEADLINE．
 * @returns {{undone: object[], done: object[]}} 未完了と完了のタスクをそれぞれ表示順に並べた配列．
 */
export function displayTasks(board, mode) {
  return {
    undone: sortBoxes(board.tasks.filter((t) => !t.done), mode),
    done: sortBoxes(board.tasks.filter((t) => t.done), mode),
  };
}

/**
 * 画面に表示するマイルストーンの順序を計算する．完了したマイルストーンもその位置に残す．
 *
 * @param {object} task - タスク．
 * @param {string} mode - SORT_MANUAL または SORT_DEADLINE．
 * @returns {object[]} 表示順に並べたマイルストーンの配列．
 */
export function displayMilestones(task, mode) {
  return sortBoxes(task.milestones, mode);
}

/**
 * 表示上の隣接するボックスから，新しいボックスを挿入する配列上の位置を求める．
 *
 * @param {object[]} array - 挿入先の配列（任意の並び）．
 * @param {object|null} before - 表示上で挿入位置の直前にあるボックス（無ければ null）．
 * @param {object|null} after - 表示上で挿入位置の直後にあるボックス（無ければ null）．
 * @returns {number} 挿入する配列上の位置．
 */
export function insertionIndex(array, before, after) {
  if (before) return array.findIndex((x) => x.id === before.id) + 1;
  if (after) return array.findIndex((x) => x.id === after.id);
  return array.length;
}

/**
 * 同じ完了状態のタスクの中で，タスクを移動する．異なる完了状態のタスクの配列上の位置は変えない．
 *
 * @param {object} board - 元のボード．
 * @param {boolean} done - 移動するタスクの完了状態．
 * @param {number} from - 移動前の位置（同じ完了状態のタスクの中での順位）．
 * @param {number} to - 移動後の位置（同じ完了状態のタスクの中での順位）．
 * @returns {object} タスクを移動した新しいボード．
 */
export function moveTaskWithinGroup(board, done, from, to) {
  const next = cloneBoard(board);
  const slots = [];
  next.tasks.forEach((t, i) => t.done === done && slots.push(i));
  const group = slots.map((i) => next.tasks[i]);
  if (from < 0 || from >= group.length) return next;
  const [moved] = group.splice(from, 1);
  group.splice(clamp(to, 0, group.length), 0, moved);
  slots.forEach((slot, k) => (next.tasks[slot] = group[k]));
  return next;
}

/**
 * タスクの中でマイルストーンを移動する．
 *
 * @param {object} board - 元のボード．
 * @param {string} taskId - マイルストーンを持つタスクのID．
 * @param {number} from - 移動前の位置．
 * @param {number} to - 移動後の位置．
 * @returns {object} マイルストーンを移動した新しいボード．
 */
export function moveMilestone(board, taskId, from, to) {
  const next = cloneBoard(board);
  const task = next.tasks.find((t) => t.id === taskId);
  if (!task || from < 0 || from >= task.milestones.length) return next;
  const [moved] = task.milestones.splice(from, 1);
  task.milestones.splice(clamp(to, 0, task.milestones.length), 0, moved);
  return next;
}

/**
 * 今日から締め切りまでの日数を計算する（ローカル時刻の日付で比較する）．
 *
 * @param {string} deadline - "YYYY-MM-DD" 形式の締め切り．
 * @param {Date} [today=new Date()] - 基準日．
 * @returns {number|null} 締め切りまでの日数（過ぎている場合は負），締め切りが無い場合は null．
 */
export function daysUntil(deadline, today = new Date()) {
  if (!deadline) return null;
  const [y, m, d] = deadline.split("-").map(Number);
  const target = Date.UTC(y, m - 1, d);
  const base = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((target - base) / 86400000);
}

/**
 * 値を指定した範囲に収める．
 *
 * @param {number} v - 値．
 * @param {number} lo - 下限．
 * @param {number} hi - 上限．
 * @returns {number} lo 以上 hi 以下に収めた値．
 */
function clamp(v, lo, hi) {
  return Math.min(Math.max(v, lo), hi);
}
