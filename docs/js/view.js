/**
 * ボードの描画とドラッグによる並べ替えの設定．
 * ボードが変化するたびに全体を描画し直す（ボックス数は高々数百のため，差分更新は行わない）．
 */
import { milestoneColor, taskColor } from "./color.js";
import { SORT_MANUAL, daysUntil, displayMilestones, displayTasks } from "./model.js";
import { renderMarkdown } from "./tex.js";

/** 締め切りが近いとみなす日数． */
const SOON_DAYS = 3;
/** 生成した Sortable のインスタンス（再描画時に破棄する）． */
let sortables = [];
/** 直近のドラッグの終了時刻（ドラッグ直後のクリックを無視するために用いる）． */
let lastDragEnd = 0;

/**
 * 要素を生成する．
 *
 * @param {string} tag - タグ名．
 * @param {string} [className=""] - class属性．
 * @param {object} [attrs={}] - 設定する属性（dataset は data-* として設定する）．
 * @returns {HTMLElement} 生成した要素．
 */
function el(tag, className = "", attrs = {}) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

/**
 * 締め切りの表示用の要素を生成する．
 *
 * @param {string} deadline - "YYYY-MM-DD" または ""．
 * @param {boolean} done - ボックスが完了しているか．
 * @returns {HTMLElement|null} 締め切りの要素．締め切りが無い場合は null．
 */
export function deadlineBadge(deadline, done) {
  if (!deadline) return null;
  const days = daysUntil(deadline);
  const [y, m, d] = deadline.split("-").map(Number);
  const date = y === new Date().getFullYear() ? `${m}/${d}` : `${y}/${m}/${d}`;
  const rel = days === 0 ? "今日" : days > 0 ? `あと${days}日` : `${-days}日超過`;
  let state = "";
  if (!done && days < 0) state = " overdue";
  else if (!done && days <= SOON_DAYS) state = " soon";
  // 日付と残り日数をそれぞれ折り返さない単位とし，幅が狭い場合も「あと62／日」のように途中で改行されないようにする
  const badge = el("div", `deadline${state}`);
  badge.append(Object.assign(el("span", "date"), { textContent: `締切 ${date}` }));
  if (!done) badge.append(Object.assign(el("span", "rel"), { textContent: `（${rel}）` }));
  return badge;
}

/**
 * 1つのボックス（タスクまたはマイルストーン）の要素を生成する．
 *
 * @param {object} box - ボックスのデータ．
 * @param {"task"|"milestone"} kind - ボックスの種類．
 * @param {string} color - 背景色．
 * @param {object} ctx - 描画の文脈 { editable, handlers }．
 * @param {object|null} task - マイルストーンの場合は所属するタスク，タスクの場合は null．
 * @returns {HTMLElement} ボックスの要素．
 */
function boxElement(box, kind, color, ctx, task) {
  const node = el("div", `box ${kind}-box${box.done ? " done" : ""}${ctx.editable ? " editable" : ""}`, { "data-id": box.id });
  node.style.background = color;

  const check = el("input", "done-check", { type: "checkbox", "aria-label": "完了" });
  check.checked = box.done;
  check.disabled = !ctx.editable;
  check.addEventListener("change", () => ctx.handlers.onToggle(box.id, check.checked));
  node.append(check);

  const title = el("div", "title");
  title.innerHTML = renderMarkdown(box.title, true);
  node.append(title);
  if (box.body) node.append(Object.assign(el("span", "body-mark", { title: "本文あり（クリックで表示）", "aria-label": "本文あり" }), { textContent: "≡" }));
  const badge = deadlineBadge(box.deadline, box.done);
  if (badge) node.append(badge);

  node.addEventListener("click", (e) => {
    if (e.target === check || e.target.closest("a") || Date.now() - lastDragEnd < 300) return;
    if (ctx.editable) ctx.handlers.onEdit?.(box, kind, task);
    else ctx.handlers.onDetail?.(box, kind, task);
  });
  return node;
}

/**
 * ＋ボタン（挿入位置）の要素を生成する．
 *
 * @param {string} className - class属性（"task-gutter" または "ms-gutter"）．
 * @param {string} label - ボタンの説明（aria-label と title）．
 * @param {() => void} onClick - クリック時の処理．
 * @returns {HTMLElement} ボタンの要素．
 */
function gutter(className, label, onClick) {
  const btn = el("button", `gutter ${className}`, { type: "button", "aria-label": label, title: label });
  btn.textContent = "+";
  btn.addEventListener("click", onClick);
  return btn;
}

/**
 * 1つの列（タスクとそのマイルストーン）の要素を生成する．
 *
 * @param {object} task - タスクのデータ．
 * @param {number} column - 列の表示上の位置（色の計算に用いる）．
 * @param {object} ctx - 描画の文脈 { mode, editable, handlers }．
 * @returns {HTMLElement} 列の要素．
 */
function columnElement(task, column, ctx) {
  const col = el("section", "column", { "data-id": task.id });
  col.append(boxElement(task, "task", taskColor(column, task.done), ctx, null));

  const list = el("div", "milestones", { "data-task-id": task.id });
  const items = displayMilestones(task, ctx.mode);
  const addAt = (k) => () => ctx.handlers.onAddMilestone(task, items[k - 1] || null, items[k] || null);
  if (ctx.editable) list.append(gutter("ms-gutter", "ここにマイルストーンを追加", addAt(0)));
  items.forEach((m, row) => {
    list.append(boxElement(m, "milestone", milestoneColor(column, row, m.done), ctx, task));
    if (ctx.editable) list.append(gutter("ms-gutter", "ここにマイルストーンを追加", addAt(row + 1)));
  });
  col.append(list);
  return col;
}

/**
 * 未完了のタスクの列群を生成する．編集可能な場合は列の左右に＋ボタンを置く．
 *
 * @param {object[]} tasks - 表示順に並べた未完了のタスク．
 * @param {object} ctx - 描画の文脈．
 * @returns {HTMLElement} 列群の要素．
 */
function undoneGroup(tasks, ctx) {
  const group = el("div", "group undone");
  const addAt = (k) => () => ctx.handlers.onAddTask(tasks[k - 1] || null, tasks[k] || null);
  if (ctx.editable) group.append(gutter("task-gutter", "ここにタスクを追加", addAt(0)));
  tasks.forEach((t, k) => {
    group.append(columnElement(t, k, ctx));
    if (ctx.editable) group.append(gutter("task-gutter", "ここにタスクを追加", addAt(k + 1)));
  });
  return group;
}

/**
 * ボードを描画する．
 *
 * @param {HTMLElement} root - 描画先の要素．
 * @param {object} board - ボード．
 * @param {{mode: string, editable: boolean, handlers: object}} ctx - 並び順のモード，編集可否，各操作のコールバック．
 *   handlers = { onAddTask(before, after), onAddMilestone(task, before, after), onEdit(box, kind, task), onDetail(box, kind, task),
 *                onToggle(boxId, done), onMoveTask(done, from, to), onMoveMilestone(taskId, from, to) }
 * @returns {void}
 */
export function renderBoard(root, board, ctx) {
  sortables.forEach((s) => s.destroy());
  sortables = [];
  root.replaceChildren();

  const { undone, done } = displayTasks(board, ctx.mode);
  if (board.tasks.length === 0 && !ctx.editable) {
    root.append(Object.assign(el("p", "empty"), { textContent: "タスクはまだありません．" }));
    return;
  }
  const boardEl = el("div", "board");
  const doneGroup = el("div", "group done");
  done.forEach((t, k) => doneGroup.append(columnElement(t, undone.length + k, ctx)));
  boardEl.append(undoneGroup(undone, ctx), doneGroup);
  root.append(boardEl);

  if (ctx.editable && ctx.mode === SORT_MANUAL) enableDrag(boardEl, ctx.handlers);
}

/**
 * ボードを閲覧専用で描画する（変更履歴のプレビューに用いる）．メインのボードのドラッグの設定には影響しない．
 *
 * @param {HTMLElement} root - 描画先の要素．
 * @param {object} board - ボード．
 * @param {string} mode - 並び順のモード．
 * @returns {void}
 */
export function renderPreview(root, board, mode) {
  const ctx = { mode, editable: false, handlers: {} };
  root.replaceChildren();
  if (board.tasks.length === 0) {
    root.append(Object.assign(el("p", "empty"), { textContent: "タスクはありません．" }));
    return;
  }
  const { undone, done } = displayTasks(board, mode);
  const boardEl = el("div", "board");
  const doneGroup = el("div", "group done");
  done.forEach((t, k) => doneGroup.append(columnElement(t, undone.length + k, ctx)));
  boardEl.append(undoneGroup(undone, ctx), doneGroup);
  root.append(boardEl);
}

/**
 * SortableJS を用いて，タスクの左右とマイルストーンの上下のドラッグによる並べ替えを有効にする．
 *
 * @param {HTMLElement} boardEl - ボードの要素．
 * @param {object} handlers - onMoveTask と onMoveMilestone を持つコールバック．
 * @returns {void}
 */
function enableDrag(boardEl, handlers) {
  const Sortable = globalThis.Sortable;
  if (!Sortable) return;
  const common = { animation: 150, forceFallback: true, fallbackTolerance: 4, delay: 200, delayOnTouchOnly: true, filter: ".done-check", preventOnFilter: false, ghostClass: "drag-ghost" };
  const finish = (cb) => (e) => {
    lastDragEnd = Date.now();
    if (e.oldDraggableIndex !== e.newDraggableIndex) cb(e);
    else handlers.onRerender();
  };

  for (const [selector, done] of [[".group.undone", false], [".group.done", true]]) {
    const group = boardEl.querySelector(selector);
    sortables.push(
      Sortable.create(group, {
        ...common,
        draggable: ".column",
        handle: ".task-box",
        direction: "horizontal",
        onEnd: finish((e) => handlers.onMoveTask(done, e.oldDraggableIndex, e.newDraggableIndex)),
      }),
    );
  }
  for (const list of boardEl.querySelectorAll(".milestones")) {
    const taskId = list.dataset.taskId;
    sortables.push(
      Sortable.create(list, {
        ...common,
        group: { name: `ms-${taskId}`, pull: false, put: false },
        draggable: ".milestone-box",
        direction: "vertical",
        onEnd: finish((e) => handlers.onMoveMilestone(taskId, e.oldDraggableIndex, e.newDraggableIndex)),
      }),
    );
  }
}
