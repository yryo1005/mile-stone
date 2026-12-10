/**
 * mile-stone のアプリケーション本体．状態の管理，保存，画面の操作を結び付ける．
 */
import * as api from "./api.js";
import { openBoxDialog, openNewUserDialog, openPinChangeDialog, openPinDialog } from "./dialogs.js";
import * as model from "./model.js";
import { buildShortRequest, copyToClipboard, hideBanner, openAdminDialog, openAiDialog, openDetailDialog, openHistoryDialog, showBanner } from "./panels.js";
import { escapeHtml } from "./tex.js";
import { renderBoard } from "./view.js";

/** 保存までの待ち時間（ミリ秒）．連続した編集をまとめて1回で保存する． */
const SAVE_DELAY_MS = 400;
/** 保存に失敗した場合に再試行するまでの時間（ミリ秒）． */
const RETRY_MS = 5000;
/** 他の画面やAIによる変更を確認する間隔（ミリ秒）． */
const POLL_MS = 15000;

/** アプリケーションの状態． */
const state = {
  userId: null,
  users: [],
  board: null,
  version: 0,
  mode: localStorage.getItem("ms_sort") === model.SORT_DEADLINE ? model.SORT_DEADLINE : model.SORT_MANUAL,
  saving: false,
  dirty: false,
  timer: null,
};

const $ = (id) => document.getElementById(id);

/* ---------------- 編集用トークン ---------------- */

/**
 * 保存されている編集用トークンを取得する．有効期限が切れている場合は削除する．
 *
 * @param {string} userId - ユーザーID．
 * @returns {string|null} 有効なトークン．無い場合は null．
 */
function getToken(userId) {
  const raw = sessionStorage.getItem(`ms_token:${userId}`);
  if (!raw) return null;
  const { token, expiresAt } = JSON.parse(raw);
  if (expiresAt > Date.now()) return token;
  sessionStorage.removeItem(`ms_token:${userId}`);
  return null;
}

/**
 * 編集用トークンを sessionStorage に保存する．PINが分かっている場合は，AIへの依頼文や編集用リンクに用いるため同じ有効期限で保存する．
 * sessionStorage はタブを閉じると消え，ロックした場合も削除する．
 *
 * @param {string} userId - ユーザーID．
 * @param {{token: string, expiresAt: number}} session - APIが発行したトークンと有効期限．
 * @param {string|null} [pin=null] - 編集を開始したPIN．分からない場合（リンクから移動してきた場合等）は null．
 * @returns {void}
 */
function setToken(userId, session, pin = null) {
  sessionStorage.setItem(`ms_token:${userId}`, JSON.stringify({ token: session.token, expiresAt: session.expiresAt, pin }));
}

/**
 * 編集中のPINを取得する．
 *
 * @param {string} userId - ユーザーID．
 * @returns {string|null} 有効な編集用トークンと共に保存されたPIN．無い場合は null．
 */
function getPin(userId) {
  if (!getToken(userId)) return null;
  return JSON.parse(sessionStorage.getItem(`ms_token:${userId}`)).pin || null;
}

/**
 * 編集用トークンを削除する（編集のロック）．
 *
 * @param {string} userId - ユーザーID．
 * @returns {void}
 */
function clearToken(userId) {
  sessionStorage.removeItem(`ms_token:${userId}`);
}

/**
 * 現在のページが編集可能か（有効な編集用トークンを持つか）を返す．
 *
 * @returns {boolean} 編集可能な場合に true．
 */
function isEditable() {
  return !!state.userId && !!getToken(state.userId);
}

/**
 * ユーザーが管理者かを返す．
 *
 * @param {string|null} userId - ユーザーID．
 * @returns {boolean} 管理者の場合に true．
 */
function isAdminUser(userId) {
  return state.users.some((u) => u.userId === userId && u.isAdmin);
}

/* ---------------- 描画 ---------------- */

/**
 * 保存状態の表示を更新する．
 *
 * @param {string} text - 表示する文言．
 * @param {string} [kind=""] - 表示の種類（"saving"，"error" 等．CSSのclassに用いる）．
 * @returns {void}
 */
function setStatus(text, kind = "") {
  const node = $("save-status");
  node.textContent = text;
  node.className = kind;
}

/**
 * ヘッダー（ロックの状態，並び順の切り替え）とボードを描画する．
 *
 * @returns {void}
 */
function render() {
  const editable = isEditable();
  const lock = $("lock-btn");
  lock.hidden = !state.userId;
  lock.textContent = editable ? "🔓 編集中" : "🔒 編集する";
  lock.title = editable ? "クリックするとロックします（編集できない状態に戻ります）" : "PINを入力して編集します";
  lock.classList.toggle("unlocked", editable);
  const pin = editable ? getPin(state.userId) : null;
  $("admin-btn").hidden = !(editable && isAdminUser(state.userId));
  $("pin-change-btn").hidden = !editable;
  $("edit-link-btn").hidden = !pin;
  document.querySelector(".sort-toggle").hidden = !state.userId;
  for (const btn of document.querySelectorAll(".sort-toggle button")) btn.classList.toggle("active", btn.dataset.mode === state.mode);
  $("export-btn").hidden = !state.board;
  $("history-btn").hidden = !state.board;
  $("ai-group").hidden = !state.board;
  const ai = $("ai-btn");
  ai.textContent = pin ? "📋 AIに依頼" : "AIに依頼";
  ai.title = pin ? "AIへの依頼文（PIN入り）をコピーします．AIのチャットに貼り付け，続けて依頼を書いてください" : "生成AIに編集を依頼するための依頼文と説明文を表示します";
  $("menu-btn").hidden = !state.userId;
  $("hint").textContent =
    editable && state.mode === model.SORT_DEADLINE ? "期日が近い順の表示中はドラッグで並べ替えできません．「任意の並び」に切り替えてください．" : "";

  if (!state.userId) return renderWelcome();
  if (!state.board) return;
  renderBoard($("board-root"), state.board, { mode: state.mode, editable, handlers });
}

/**
 * ユーザーを選択していないときの画面（ユーザーの一覧）を描画する．
 *
 * @returns {Promise<void>}
 */
async function renderWelcome() {
  const root = $("board-root");
  root.innerHTML = `<div class="welcome">
    <p class="lead">タスクとマイルストーンを並べて進捗を管理するボードです．ボードは誰でも閲覧でき，編集にはユーザーごとのPINが必要です．</p>
    <button id="welcome-create" type="button" class="primary">＋ 自分のボードを作る</button>
    <h2>ボードを見る</h2>
    <ul id="welcome-list" class="user-chips"></ul>
  </div>`;
  $("welcome-create").addEventListener("click", createUserFlow);
  const users = await api.listUsers().catch(() => []);
  const list = $("welcome-list");
  if (users.length === 0) list.outerHTML = "<p>ボードはまだありません．</p>";
  const apiOverride = new URLSearchParams(location.search).get("api");
  for (const u of users) {
    const params = new URLSearchParams(apiOverride ? { api: apiOverride, u: u.userId } : { u: u.userId });
    const li = document.createElement("li");
    li.innerHTML = `<a href="?${escapeHtml(params.toString())}">${escapeHtml(u.userId)}</a>`;
    list.append(li);
  }
}

/**
 * ユーザーの選択欄を最新の一覧で更新する．
 *
 * @returns {Promise<void>}
 */
async function refreshUserSelect() {
  const select = $("user-select");
  let users = [];
  try {
    users = await api.listUsers();
  } catch (e) {
    setStatus(e.message, "error");
  }
  state.users = users;
  select.replaceChildren(new Option("ユーザーを選択", ""));
  for (const u of users) select.append(new Option(u.userId, u.userId));
  select.value = state.userId || "";
}

/* ---------------- 読み込みと保存 ---------------- */

/**
 * 指定したユーザーのボードを読み込んで表示する．
 *
 * @param {string|null} userId - ユーザーID．null の場合はユーザーの一覧を表示する．
 * @returns {Promise<void>}
 */
async function loadUser(userId) {
  if (userId !== state.userId) hideBanner();
  state.userId = userId;
  state.board = null;
  state.dirty = false;
  $("user-select").value = userId || "";
  document.title = userId ? `${userId} - mile-stone` : "mile-stone";
  setStatus("");
  if (!userId) return render();
  try {
    const res = await api.fetchBoard(userId);
    state.board = res.board;
    state.version = res.version;
  } catch (e) {
    $("board-root").innerHTML = `<p class="empty">${escapeHtml(e.message)}</p>`;
  }
  render();
}

/**
 * URLのユーザーIDを変更し，そのユーザーのボードを読み込む．
 *
 * @param {string|null} userId - 移動先のユーザーID．
 * @returns {Promise<void>}
 */
async function navigate(userId) {
  if (state.dirty || state.saving) await flushSave();
  const url = new URL(location.href);
  if (userId) url.searchParams.set("u", userId);
  else url.searchParams.delete("u");
  history.pushState(null, "", url);
  await loadUser(userId);
}

/**
 * ボードを更新して再描画し，保存を予約する．
 *
 * @param {object} board - 新しいボード．
 * @returns {void}
 */
function commit(board) {
  state.board = board;
  state.dirty = true;
  render();
  setStatus("未保存", "saving");
  clearTimeout(state.timer);
  state.timer = setTimeout(flushSave, SAVE_DELAY_MS);
}

/**
 * 未保存の変更をAPIへ保存する．保存中に変更があった場合は続けて保存する．
 *
 * @returns {Promise<void>}
 */
async function flushSave() {
  clearTimeout(state.timer);
  if (state.saving || !state.dirty) return;
  const token = getToken(state.userId);
  if (!token) return handleUnauthorized();
  state.saving = true;
  state.dirty = false;
  setStatus("保存中…", "saving");
  try {
    const res = await api.saveBoard(state.userId, state.board, state.version, token);
    state.version = res.version;
    // 保存中に変更が無ければ，サーバーが設定した時刻を含むボードに置き換える（表示は変わらないため再描画しない）
    if (!state.dirty && res.board) state.board = res.board;
    setStatus("保存済み", "saved");
  } catch (e) {
    handleSaveError(e);
  } finally {
    state.saving = false;
  }
  if (state.dirty) state.timer = setTimeout(flushSave, SAVE_DELAY_MS);
}

/**
 * 保存の失敗を処理する．
 *
 * @param {api.ApiError} e - 発生したエラー．
 * @returns {void}
 */
function handleSaveError(e) {
  if (e.status === 409) {
    alert("他の画面で更新されたため，最新の内容を読み込み直します．直前の変更は保存されていません．");
    loadUser(state.userId);
    return;
  }
  if (e.status === 401) return handleUnauthorized();
  state.dirty = true;
  setStatus(`保存に失敗しました（${e.message}）．再試行します`, "error");
  state.timer = setTimeout(flushSave, RETRY_MS);
}

/**
 * 編集用トークンが無効になった場合の処理．PINを再入力させ，成功すれば保存を再開する．
 *
 * @returns {Promise<void>}
 */
async function handleUnauthorized() {
  clearToken(state.userId);
  state.dirty = true;
  setStatus("未保存（PINの再入力が必要です）", "error");
  render();
  if (await unlock()) flushSave();
}

/**
 * ボードを変更履歴の指定した版に戻す．編集できない場合は先にPINを入力させる．
 *
 * @param {number} version - 戻す先のバージョン．
 * @returns {Promise<string|null>} 失敗した場合はエラーメッセージ，成功またはキャンセルの場合は null．
 */
async function restoreTo(version) {
  if (!isEditable() && !(await unlock())) return null;
  await flushSave();
  try {
    const res = await api.restoreVersion(state.userId, version, getToken(state.userId));
    state.board = res.board;
    state.version = res.version;
    render();
    showBanner(`v${version} の内容に戻しました（新しい版：v${res.version}）．`, { kind: "ok" });
    return null;
  } catch (e) {
    if (e.status === 401) clearToken(state.userId);
    return e.message;
  }
}

/**
 * 他の画面やAIによる変更を確認し，新しい版があれば表示を更新する．
 * 未保存の変更がある場合や，ダイアログを開いている場合は確認しない．
 *
 * @returns {Promise<void>}
 */
async function poll() {
  const busy = () => document.hidden || !state.userId || !state.board || state.dirty || state.saving || document.querySelector("dialog[open]");
  if (busy()) return;
  try {
    const res = await api.fetchBoard(state.userId);
    if (busy() || res.version <= state.version) return;
    state.board = res.board;
    state.version = res.version;
    render();
    setStatus("最新の内容を反映しました", "saved");
  } catch {
    /* 通信の失敗は次回の確認で再試行する */
  }
}

/**
 * リンクから移動してきた場合に，URLのフラグメントに含まれる結果を読み取る．
 * 編集用トークンを保存し，フラグメントをURLから取り除く．
 *
 * @param {string|null} userId - URLのユーザーID．
 * @returns {object|null} リンクの結果（linkApplied，linkDuplicate，linkError 等）．リンクから来ていない場合は null．
 */
function takeLinkResult(userId) {
  const h = new URLSearchParams(location.hash.slice(1));
  if (!["linkApplied", "linkDuplicate", "linkError"].some((k) => h.has(k))) return null;
  if (userId && h.get("token") && h.get("exp")) setToken(userId, { token: h.get("token"), expiresAt: Number(h.get("exp")) });
  history.replaceState(null, "", location.pathname + location.search);
  return Object.fromEntries(h.entries());
}

/**
 * ユーザーIDとPINを含むリンク（?u=<ユーザーID>#pin=<PIN>）から開いた場合に，PINを照合して編集可能にする．
 * PINはフラグメントで渡されるためサーバーには送信されず，読み取った後はURLから取り除く．
 *
 * @param {string|null} userId - URLのユーザーID．
 * @returns {Promise<void>}
 */
async function takePinLink(userId) {
  const h = new URLSearchParams(location.hash.slice(1));
  const pin = h.get("pin");
  if (pin === null) return;
  history.replaceState(null, "", location.pathname + location.search);
  if (!userId) return;
  try {
    setToken(userId, await api.authenticate(userId, pin), pin);
  } catch (e) {
    const reason = e.status === 401 ? `PINが違います（残り${e.body.remaining}回でロックされます）` : e.message;
    showBanner(`編集用リンクのPINで編集を開始できませんでした：${reason}`, { kind: "error" });
  }
}

/**
 * 編集用リンク（ユーザーIDとPINを含むURL）を生成する．
 *
 * @param {string} userId - ユーザーID．
 * @param {string} pin - PIN．
 * @returns {string} このページを開くと最初から編集中になるURL．
 */
function editLinkUrl(userId, pin) {
  const url = new URL(location.pathname, location.origin);
  const apiOverride = new URLSearchParams(location.search).get("api");
  if (apiOverride) url.searchParams.set("api", apiOverride);
  url.searchParams.set("u", userId);
  url.hash = `pin=${pin}`;
  return url.toString();
}

/**
 * 編集用リンクをクリップボードにコピーする．PINが分からない場合は何もしない．
 *
 * @returns {Promise<void>}
 */
async function copyEditLink() {
  const pin = getPin(state.userId);
  if (!pin) return;
  await copyToClipboard(editLinkUrl(state.userId, pin));
  showBanner("編集用リンクをコピーしました．開くと最初から編集中になります．PINを含むため，他の人には渡さないでください．", { kind: "ok" });
}

/**
 * AIへの依頼のダイアログを開く．
 *
 * @returns {Promise<void>}
 */
function openAi() {
  const url = api.helpUrl(state.userId);
  const isLocal = ["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname);
  return openAiDialog({ loadText: () => api.fetchHelp(state.userId), helpUrl: url, isLocal, pin: getPin(state.userId) || "" });
}

/**
 * 「AIに依頼」ボタンの処理．編集中でPINが分かっている場合は，PINを埋め込んだ短い依頼文を1回のクリックでコピーする．
 * それ以外の場合は，PINを入力できるダイアログを開く．
 *
 * @returns {Promise<void>}
 */
async function aiQuickCopy() {
  const pin = isEditable() ? getPin(state.userId) : null;
  if (!pin) return openAi();
  await copyToClipboard(buildShortRequest(api.helpUrl(state.userId), pin));
  showBanner("AIへの依頼文をコピーしました．AIのチャットに貼り付け，「依頼：」の後に頼みたいことを書いてください．", {
    kind: "ok",
    action: { label: "説明文全体を表示", run: openAi },
  });
}

/**
 * 「その他」のメニューを開閉する．
 *
 * @param {boolean} open - 開く場合は true．
 * @returns {void}
 */
function toggleMenu(open) {
  $("menu").hidden = !open;
  $("menu-btn").setAttribute("aria-expanded", String(open));
}

/**
 * リンクの結果をお知らせの帯に表示する．反映した場合は「元に戻す」ボタンを付ける．
 *
 * @param {object} r - takeLinkResult の戻り値．
 * @returns {void}
 */
function showLinkResult(r) {
  if (r.linkApplied) {
    const prev = Number(r.prev);
    showBanner(`リンクの内容を反映しました（v${r.linkApplied}）：${r.summary || ""}`, {
      kind: "ok",
      undo: async () => {
        const err = await restoreTo(prev);
        if (err) showBanner(`元に戻せませんでした：${err}`, { kind: "error" });
      },
    });
  } else if (r.linkDuplicate) {
    showBanner(`このリンクは既に反映済みです（v${r.linkDuplicate}）：${r.summary || ""}`, { kind: "info" });
  } else {
    showBanner(`リンクの内容を反映できませんでした：${r.linkError}`, { kind: "error" });
  }
}

/* ---------------- 操作 ---------------- */

/**
 * PINを入力させ，編集可能にする．
 *
 * @returns {Promise<boolean>} 編集可能になった場合は true．
 */
async function unlock() {
  const userId = state.userId;
  const ok = await openPinDialog(userId, async (pin) => {
    try {
      setToken(userId, await api.authenticate(userId, pin), pin);
      return null;
    } catch (e) {
      if (e.status === 401) return `PINが違います（残り${e.body.remaining}回でロックされます）`;
      if (e.status === 429) return `${e.message}（約${Math.ceil(e.body.retryAfterMs / 60000)}分後に再試行できます）`;
      return e.message;
    }
  });
  render();
  return ok;
}

/** ボードの各操作のコールバック（view.js の renderBoard に渡す）． */
const handlers = {
  /**
   * 表示上の2つのタスクの間に新しいタスクを追加する．
   *
   * @param {object|null} before - 直前のタスク．
   * @param {object|null} after - 直後のタスク．
   * @returns {Promise<void>}
   */
  async onAddTask(before, after) {
    const res = await openBoxDialog({ title: "タスクを追加", box: model.makeTask(), isNew: true });
    if (res?.action !== "save") return;
    const index = model.insertionIndex(state.board.tasks, before, after);
    commit(model.insertTask(state.board, index, model.makeTask(res.fields)));
  },

  /**
   * 表示上の2つのマイルストーンの間に新しいマイルストーンを追加する．
   *
   * @param {object} task - 追加先のタスク．
   * @param {object|null} before - 直前のマイルストーン．
   * @param {object|null} after - 直後のマイルストーン．
   * @returns {Promise<void>}
   */
  async onAddMilestone(task, before, after) {
    const res = await openBoxDialog({ title: "マイルストーンを追加", box: model.makeMilestone(), isNew: true });
    if (res?.action !== "save") return;
    const index = model.insertionIndex(task.milestones, before, after);
    commit(model.insertMilestone(state.board, task.id, index, model.makeMilestone(res.fields)));
  },

  /**
   * ボックスの詳細（本文を含む）を表示する（閲覧時）．
   *
   * @param {object} box - 対象のボックス．
   * @param {"task"|"milestone"} kind - ボックスの種類．
   * @returns {Promise<void>}
   */
  async onDetail(box, kind) {
    await openDetailDialog(model.findBox(state.board, box.id) || box, kind);
  },

  /**
   * ボックスを編集または削除する．
   *
   * @param {object} box - 対象のボックス．
   * @param {"task"|"milestone"} kind - ボックスの種類．
   * @returns {Promise<void>}
   */
  async onEdit(box, kind) {
    const title = kind === "task" ? "タスクを編集" : "マイルストーンを編集";
    const res = await openBoxDialog({ title, box, isNew: false });
    if (res?.action === "save") commit(model.updateBox(state.board, box.id, res.fields));
    if (res?.action === "delete") commit(model.deleteBox(state.board, box.id));
  },

  /**
   * ボックスの完了フラグを切り替える．
   *
   * @param {string} boxId - 対象のボックスのID．
   * @param {boolean} done - 新しい完了フラグ．
   * @returns {void}
   */
  onToggle(boxId, done) {
    commit(model.updateBox(state.board, boxId, { done }));
  },

  /**
   * ドラッグによるタスクの移動を反映する．
   *
   * @param {boolean} done - 移動したタスクの完了状態．
   * @param {number} from - 移動前の位置．
   * @param {number} to - 移動後の位置．
   * @returns {void}
   */
  onMoveTask(done, from, to) {
    commit(model.moveTaskWithinGroup(state.board, done, from, to));
  },

  /**
   * ドラッグによるマイルストーンの移動を反映する．
   *
   * @param {string} taskId - マイルストーンを持つタスクのID．
   * @param {number} from - 移動前の位置．
   * @param {number} to - 移動後の位置．
   * @returns {void}
   */
  onMoveMilestone(taskId, from, to) {
    commit(model.moveMilestone(state.board, taskId, from, to));
  },

  /**
   * 再描画する（位置の変わらないドラッグの後にDOMを元に戻すために用いる）．
   *
   * @returns {void}
   */
  onRerender() {
    render();
  },
};

/**
 * ボードをJSONファイルとしてダウンロードする．
 *
 * @returns {void}
 */
function exportJson() {
  downloadJson(`mile-stone_${state.userId}.json`, { userId: state.userId, ...state.board });
}

/**
 * 値をJSONファイルとしてダウンロードする．
 *
 * @param {string} filename - ファイル名．
 * @param {any} value - JSONに変換する値．
 * @returns {void}
 */
function downloadJson(filename, value) {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: "application/json" });
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: filename });
  a.click();
  URL.revokeObjectURL(a.href);
}

/**
 * ユーザーを削除する（管理者のみ）．削除の前にボードのJSONをダウンロードしてバックアップとする．
 *
 * @param {string} userId - 削除するユーザーID．
 * @returns {Promise<string|null>} 失敗した場合はエラーメッセージ，成功した場合は null．
 */
async function removeUser(userId) {
  try {
    const { board } = await api.fetchBoard(userId);
    downloadJson(`mile-stone_${userId}_backup.json`, { userId, ...board });
    await api.deleteUser(userId, getToken(state.userId));
    sessionStorage.removeItem(`ms_token:${userId}`);
    await refreshUserSelect();
    showBanner(`ユーザー「${userId}」を削除しました（ボードのJSONを保存しました）．`, { kind: "ok" });
    return null;
  } catch (e) {
    return e.message;
  }
}

/**
 * PINを変更する．成功した場合は新しい編集用トークンを保存する．
 *
 * @returns {Promise<void>}
 */
async function changePinFlow() {
  const userId = state.userId;
  const ok = await openPinChangeDialog(async (pin, newPin) => {
    try {
      setToken(userId, await api.changePin(userId, pin, newPin), newPin);
      return null;
    } catch (e) {
      if (e.status === 401) return `現在のPINが違います（残り${e.body.remaining}回でロックされます）`;
      if (e.status === 429) return `${e.message}（約${Math.ceil(e.body.retryAfterMs / 60000)}分後に再試行できます）`;
      return e.message;
    }
  });
  if (ok) showBanner("PINを変更しました．他のブラウザでは新しいPINの入力が必要です．AIに渡す説明文も新しいPINで作り直してください．", { kind: "ok" });
  render();
}

/**
 * 新しいユーザーを作成し，そのページへ移動する．
 *
 * @returns {Promise<void>}
 */
async function createUserFlow() {
  const userId = await openNewUserDialog(async (id, pin) => {
    try {
      setToken(id, await api.createUser(id, pin), pin);
      return null;
    } catch (e) {
      return e.message;
    }
  });
  if (!userId) return;
  await refreshUserSelect();
  await navigate(userId);
  showBanner("ボードを作成しました．編集用リンクをブックマークしておくと，次回からPINを入力せずに編集を始められます（「⋯」メニューからもコピーできます）．", {
    kind: "ok",
    action: { label: "編集用リンクをコピー", run: copyEditLink },
  });
}

/**
 * イベントを登録し，URLのユーザーのページを表示する．
 *
 * @returns {Promise<void>}
 */
async function main() {
  $("user-select").addEventListener("change", (e) => navigate(e.target.value || null));
  $("new-user-btn").addEventListener("click", createUserFlow);
  $("export-btn").addEventListener("click", exportJson);
  $("history-btn").addEventListener("click", async () => {
    await flushSave();
    await openHistoryDialog({
      load: () => api.fetchHistory(state.userId),
      loadBoard: (v) => api.fetchHistoryBoard(state.userId, v),
      restore: restoreTo,
      editable: isEditable(),
      currentVersion: state.version,
      mode: state.mode,
    });
  });
  $("pin-change-btn").addEventListener("click", changePinFlow);
  $("admin-btn").addEventListener("click", () =>
    openAdminDialog({
      loadUsers: async () => {
        await refreshUserSelect();
        return state.users;
      },
      remove: removeUser,
    }),
  );
  $("ai-btn").addEventListener("click", aiQuickCopy);
  $("ai-more-btn").addEventListener("click", openAi);
  $("menu-btn").addEventListener("click", (e) => {
    e.stopPropagation();
    toggleMenu($("menu").hidden);
  });
  $("menu").addEventListener("click", (e) => {
    if (e.target.closest("button")) toggleMenu(false);
  });
  document.addEventListener("click", (e) => {
    if (!e.target.closest(".menu-wrap")) toggleMenu(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") toggleMenu(false);
  });
  $("edit-link-btn").addEventListener("click", copyEditLink);
  $("lock-btn").addEventListener("click", async () => {
    if (isEditable()) {
      await flushSave();
      clearToken(state.userId);
      render();
    } else {
      await unlock();
    }
  });
  for (const btn of document.querySelectorAll(".sort-toggle button")) {
    btn.addEventListener("click", () => {
      state.mode = btn.dataset.mode;
      localStorage.setItem("ms_sort", state.mode);
      render();
    });
  }
  window.addEventListener("popstate", () => loadUser(urlUserId()));
  // 開いているページと同じURLの編集用リンクを開くとフラグメントのみが変わり再読み込みされないため，ここでも読み取る
  window.addEventListener("hashchange", async () => {
    if (!new URLSearchParams(location.hash.slice(1)).has("pin")) return;
    await takePinLink(state.userId);
    render();
  });
  window.addEventListener("beforeunload", (e) => {
    if (state.dirty || state.saving) e.preventDefault();
  });

  const userId = urlUserId();
  const linkResult = takeLinkResult(userId);
  await takePinLink(userId);
  await refreshUserSelect();
  await loadUser(userId);
  if (linkResult) showLinkResult(linkResult);
  setInterval(poll, POLL_MS);
  document.addEventListener("visibilitychange", poll);
}

/**
 * URLのクエリパラメータ u からユーザーIDを取得する．ユーザーIDは小文字で統一されているため，大文字は小文字に変換する．
 *
 * @returns {string|null} ユーザーID．指定されていない場合は null．
 */
function urlUserId() {
  const u = new URLSearchParams(location.search).get("u");
  return u ? u.toLowerCase() : null;
}

main();
