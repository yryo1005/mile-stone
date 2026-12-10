/**
 * 変更履歴のダイアログ，AIへの依頼のダイアログ，お知らせの帯（バナー）．
 */
import { renderMarkdown } from "./tex.js";
import { deadlineBadge, renderPreview } from "./view.js";

/** 変更の経路の表示名． */
const SOURCE_LABELS = { ui: "画面", api: "API", link: "リンク", restore: "復元", init: "初期" };

const $ = (id) => document.getElementById(id);

/**
 * ダイアログを開き，閉じられるまで待つ．閉じるボタンと Esc キーで閉じる．
 *
 * @param {HTMLDialogElement} dialog - 開くダイアログ．
 * @returns {Promise<void>} ダイアログが閉じられたときに解決する．
 */
function showUntilClosed(dialog) {
  return new Promise((resolve) => {
    const close = () => dialog.close();
    const closeBtn = dialog.querySelector(".cancel");
    closeBtn.addEventListener("click", close);
    dialog.addEventListener("close", function onClose() {
      dialog.removeEventListener("close", onClose);
      closeBtn.removeEventListener("click", close);
      resolve();
    });
    dialog.showModal();
  });
}

/**
 * UNIXミリ秒を "M/D HH:MM" 形式に変換する．
 *
 * @param {number} ms - 時刻（UNIXミリ秒）．
 * @returns {string} 表示用の文字列．
 */
function formatTime(ms) {
  const d = new Date(ms);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * 変更履歴のダイアログを開く．各版をプレビューし，編集可能な場合はその版に戻せる．
 *
 * @param {object} opts - 設定．
 * @param {() => Promise<object[]>} opts.load - 変更履歴の一覧を取得する処理．
 * @param {(version: number) => Promise<object>} opts.loadBoard - 指定した版のボードを取得する処理．
 * @param {(version: number) => Promise<string|null>} opts.restore - 指定した版に戻す処理．失敗時はエラーメッセージを返す．
 * @param {boolean} opts.editable - 編集可能か（false の場合は戻すボタンを無効にする）．
 * @param {number} opts.currentVersion - 現在のバージョン．
 * @param {string} opts.mode - プレビューの並び順のモード．
 * @returns {Promise<void>} ダイアログが閉じられたときに解決する．
 */
export async function openHistoryDialog(opts) {
  const dialog = $("history-dialog");
  const list = $("history-list");
  const preview = $("history-preview");
  const error = dialog.querySelector(".error");
  error.textContent = opts.editable ? "" : "版を戻すには，先に「編集する」からPINを入力してください．";
  list.replaceChildren();
  preview.replaceChildren();
  const closed = showUntilClosed(dialog);

  let history = [];
  try {
    history = await opts.load();
  } catch (e) {
    error.textContent = e.message;
  }
  const show = async (item, li) => {
    list.querySelectorAll("li").forEach((x) => x.classList.toggle("selected", x === li));
    try {
      renderPreview(preview, (await opts.loadBoard(item.version)).board, opts.mode);
    } catch (e) {
      error.textContent = e.message;
    }
  };
  history.forEach((item, i) => list.append(historyItem(item, i === 0 && item.version === opts.currentVersion, opts, show, dialog, error)));
  if (history.length) show(history[0], list.firstChild);
  return closed;
}

/**
 * 変更履歴の1行を生成する．
 *
 * @param {object} item - 変更履歴の項目 { version, source, summary, createdAt }．
 * @param {boolean} isCurrent - 現在の版か．
 * @param {object} opts - openHistoryDialog の設定．
 * @param {(item: object, li: HTMLElement) => void} show - プレビューを表示する処理．
 * @param {HTMLDialogElement} dialog - ダイアログ．
 * @param {HTMLElement} error - エラーの表示先．
 * @returns {HTMLElement} li 要素．
 */
function historyItem(item, isCurrent, opts, show, dialog, error) {
  const li = document.createElement("li");
  const label = document.createElement("button");
  label.type = "button";
  label.className = "history-label";
  label.innerHTML = `<b>v${item.version}</b> <span class="src src-${item.source}">${SOURCE_LABELS[item.source] || item.source}</span> <span class="time">${formatTime(item.createdAt)}</span>`;
  const summary = document.createElement("span");
  summary.className = "summary";
  summary.textContent = item.summary;
  label.append(summary);
  label.addEventListener("click", () => show(item, li));
  li.append(label);

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "restore";
  btn.textContent = isCurrent ? "現在" : "この版に戻す";
  btn.disabled = isCurrent || !opts.editable;
  btn.addEventListener("click", async () => {
    if (!confirm(`v${item.version} の内容に戻しますか？（戻した結果は新しい版として保存され，後から再び戻せます）`)) return;
    btn.disabled = true;
    const err = await opts.restore(item.version);
    if (err) {
      error.textContent = err;
      btn.disabled = false;
    } else {
      dialog.close();
    }
  });
  li.append(btn);
  return li;
}

/**
 * AIへの短い依頼文を生成する．AIが説明文のURLを読み込み，その内容に従ってリンクを作成することを想定する．
 *
 * @param {string} helpUrl - 説明文のURL（/help/<ユーザーID>）．
 * @param {string} pin - PIN．4桁の数字でない場合は記入欄とする．
 * @returns {string} チャットに貼り付ける依頼文．
 */
export function buildShortRequest(helpUrl, pin) {
  const pinText = /^[0-9]{4}$/.test(pin) ? pin : "（ここにPINを記入）";
  return `次のURLの説明（現在のボードを含むテキスト）を取得して読み，mile-stone のボードを編集するリンクを作ってください．
${helpUrl}
PIN: ${pinText}
最初に，読み込んだボードの version とタスクの件数を書いてください．URLを取得できなかった場合は，ボードの内容を推測せずにそう伝えてください．
依頼：`;
}

/**
 * テキストをクリップボードにコピーする．Clipboard API が使えない場合は一時的なテキストエリアを用いる．
 *
 * @param {string} text - コピーするテキスト．
 * @returns {Promise<void>}
 */
export async function copyToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = Object.assign(document.createElement("textarea"), { value: text });
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    document.execCommand("copy");
    area.remove();
  }
}

/**
 * テキストをクリップボードにコピーし，ボタンの表示を一時的に「コピーしました」に変える．
 *
 * @param {HTMLTextAreaElement} textArea - コピーするテキストを持つ要素．
 * @param {HTMLButtonElement} button - 押されたボタン．
 * @returns {Promise<void>}
 */
async function copyText(textArea, button) {
  await copyToClipboard(textArea.value);
  const label = button.dataset.label || (button.dataset.label = button.textContent);
  button.textContent = "コピーしました";
  setTimeout(() => (button.textContent = label), 1500);
}

/**
 * AIへの依頼のダイアログを開く．
 * 短い依頼文（説明文のURLとPIN）と説明文全体を表示し，それぞれの {PIN} を入力されたPINに置き換えてコピーできるようにする．
 *
 * @param {object} opts - 設定．
 * @param {() => Promise<string>} opts.loadText - 説明文全体を取得する処理．
 * @param {string} opts.helpUrl - 説明文のURL．
 * @param {boolean} opts.isLocal - ローカル環境で開いているか（AIがURLを読み込めない旨を表示する）．
 * @param {string} [opts.pin=""] - あらかじめ入力しておくPIN（編集中に分かっている場合）．
 * @returns {Promise<void>} ダイアログが閉じられたときに解決する．
 */
export async function openAiDialog({ loadText, helpUrl, isLocal, pin = "" }) {
  const dialog = $("ai-dialog");
  const pinInput = $("ai-pin");
  const shortArea = $("ai-short");
  const textArea = $("ai-text");
  const copyShortBtn = $("ai-copy-short");
  const copyBtn = $("ai-copy");
  const error = dialog.querySelector(".error");
  let template = "";
  const update = () => {
    const pin = pinInput.value;
    shortArea.value = buildShortRequest(helpUrl, pin);
    if (template) textArea.value = /^[0-9]{4}$/.test(pin) ? template.replaceAll("{PIN}", pin) : template;
  };
  const copyShort = () => copyText(shortArea, copyShortBtn);
  const copyFull = () => copyText(textArea, copyBtn);
  pinInput.value = pin;
  textArea.value = "読み込み中…";
  error.textContent = "";
  $("ai-local-warning").hidden = !isLocal;
  update();
  pinInput.addEventListener("input", update);
  copyShortBtn.addEventListener("click", copyShort);
  copyBtn.addEventListener("click", copyFull);
  const closed = showUntilClosed(dialog);
  try {
    template = await loadText();
    update();
  } catch (e) {
    error.textContent = e.message;
  }
  await closed;
  pinInput.removeEventListener("input", update);
  copyShortBtn.removeEventListener("click", copyShort);
  copyBtn.removeEventListener("click", copyFull);
}

/**
 * ユーザーの管理のダイアログを開く（管理者のみ）．管理者以外のユーザーを削除できる．
 *
 * @param {object} opts - 設定．
 * @param {() => Promise<object[]>} opts.loadUsers - ユーザーの一覧（{ userId, createdAt, isAdmin }）を取得する処理．
 * @param {(userId: string) => Promise<string|null>} opts.remove - ユーザーを削除する処理．失敗時はエラーメッセージを返す．
 * @returns {Promise<void>} ダイアログが閉じられたときに解決する．
 */
export async function openAdminDialog({ loadUsers, remove }) {
  const dialog = $("admin-dialog");
  const tbody = $("admin-users");
  const error = dialog.querySelector(".error");
  error.textContent = "";
  tbody.replaceChildren();
  const closed = showUntilClosed(dialog);
  const refresh = async () => {
    let users = [];
    try {
      users = await loadUsers();
    } catch (e) {
      error.textContent = e.message;
    }
    tbody.replaceChildren(...users.map((u) => adminRow(u, remove, refresh, error)));
  };
  await refresh();
  return closed;
}

/**
 * ユーザーの管理のダイアログの1行を生成する．
 *
 * @param {{userId: string, createdAt: number, isAdmin: boolean}} user - ユーザー．
 * @param {(userId: string) => Promise<string|null>} remove - ユーザーを削除する処理．
 * @param {() => Promise<void>} refresh - 一覧を再読み込みする処理．
 * @param {HTMLElement} error - エラーの表示先．
 * @returns {HTMLTableRowElement} tr 要素．
 */
function adminRow(user, remove, refresh, error) {
  const tr = document.createElement("tr");
  tr.dataset.userId = user.userId;
  const name = document.createElement("td");
  name.textContent = user.userId;
  if (user.isAdmin) name.insertAdjacentHTML("beforeend", ' <span class="src src-restore">管理者</span>');
  const created = document.createElement("td");
  created.textContent = formatTime(user.createdAt);
  const action = document.createElement("td");
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "danger-btn";
  btn.textContent = user.isAdmin ? "削除不可" : "削除";
  btn.disabled = user.isAdmin;
  btn.addEventListener("click", async () => {
    if (!confirm(`ユーザー「${user.userId}」と，そのボード，変更履歴を削除しますか？\nこの操作は元に戻せません（削除の前にボードのJSONを保存します）．`)) return;
    btn.disabled = true;
    const err = await remove(user.userId);
    if (err) {
      error.textContent = err;
      btn.disabled = false;
      return;
    }
    error.textContent = "";
    await refresh();
  });
  action.append(btn);
  tr.append(name, created, action);
  return tr;
}

/**
 * ボックスの詳細（見出し，状態，期日，本文，時刻）のダイアログを開く．
 *
 * @param {object} box - ボックス．
 * @param {"task"|"milestone"} kind - ボックスの種類．
 * @returns {Promise<void>} ダイアログが閉じられたときに解決する．
 */
export function openDetailDialog(box, kind) {
  const dialog = $("detail-dialog");
  $("detail-kind").textContent = kind === "task" ? "タスク" : "マイルストーン";
  const status = $("detail-status");
  status.textContent = box.done ? "完了" : "未完了";
  status.className = `status ${box.done ? "is-done" : "is-open"}`;
  $("detail-deadline").replaceChildren(deadlineBadge(box.deadline, box.done) || document.createTextNode("期日なし"));
  $("detail-title").innerHTML = renderMarkdown(box.title, true);
  $("detail-body").innerHTML = box.body ? renderMarkdown(box.body) : '<p class="placeholder">本文はありません．</p>';
  const times = [["作成", box.createdAt], ["更新", box.updatedAt], ["完了", box.doneAt]]
    .filter(([, t]) => Number.isInteger(t))
    .map(([label, t]) => `${label} ${formatDate(t)}`);
  $("detail-times").textContent = times.join("　");
  dialog.querySelector(".error").textContent = "";
  return showUntilClosed(dialog);
}

/**
 * UNIXミリ秒を "YYYY/M/D HH:MM" 形式に変換する．
 *
 * @param {number} ms - 時刻（UNIXミリ秒）．
 * @returns {string} 表示用の文字列．
 */
function formatDate(ms) {
  return `${new Date(ms).getFullYear()}/${formatTime(ms)}`;
}

/**
 * 画面上部にお知らせの帯を表示する．
 *
 * @param {string} text - 表示する文言．
 * @param {{kind?: string, undo?: () => void, action?: {label: string, run: () => void}}} [opts={}]
 *   表示の種類（"ok"，"error"，"info"），「元に戻す」の処理，または任意のボタンの表示名と処理．
 * @returns {void}
 */
export function showBanner(text, opts = {}) {
  const banner = $("banner");
  banner.className = `banner ${opts.kind || "info"}`;
  $("banner-text").textContent = text;
  const action = opts.undo ? { label: "元に戻す", run: opts.undo } : opts.action;
  const button = $("banner-undo");
  button.hidden = !action;
  button.textContent = action?.label || "";
  button.onclick = action
    ? () => {
        hideBanner();
        action.run();
      }
    : null;
  $("banner-close").onclick = hideBanner;
  banner.hidden = false;
}

/**
 * お知らせの帯を隠す．
 *
 * @returns {void}
 */
export function hideBanner() {
  $("banner").hidden = true;
}
