/**
 * ダイアログ（PINの入力，ユーザーの作成，ボックスの編集）．
 * 各ダイアログは index.html の <dialog> 要素を用い，結果を Promise で返す．
 */
import { renderMarkdown } from "./tex.js";

/**
 * IDで要素を取得する．
 *
 * @param {string} id - 要素のID．
 * @returns {HTMLElement} 要素．
 */
const $ = (id) => document.getElementById(id);

/**
 * フォームを持つダイアログを開き，送信またはキャンセルされるまで待つ．
 * submit は送信時に呼ばれ，エラーメッセージを返した場合はダイアログを閉じずに表示する．
 *
 * @param {HTMLDialogElement} dialog - 開くダイアログ．
 * @param {(form: HTMLFormElement, submitter: HTMLElement|null) => Promise<string|null|{close: any}>} submit
 *   送信時の処理．エラーメッセージ（文字列），または { close: 戻り値 } を返す．
 * @returns {Promise<any>} { close } で指定された値．キャンセルされた場合は null．
 */
function runDialog(dialog, submit) {
  const form = dialog.querySelector("form");
  const error = dialog.querySelector(".error");
  error.textContent = "";
  return new Promise((resolve) => {
    const cleanup = (value) => {
      form.removeEventListener("submit", onSubmit);
      dialog.removeEventListener("cancel", onCancel);
      dialog.querySelector(".cancel").removeEventListener("click", onCancel);
      dialog.close();
      resolve(value);
    };
    const onCancel = (e) => {
      e.preventDefault();
      cleanup(null);
    };
    const onSubmit = async (e) => {
      e.preventDefault();
      const buttons = form.querySelectorAll("button");
      buttons.forEach((b) => (b.disabled = true));
      try {
        const result = await submit(form, e.submitter);
        if (typeof result === "string") error.textContent = result;
        else cleanup(result ? result.close : null);
      } finally {
        buttons.forEach((b) => (b.disabled = false));
      }
    };
    form.addEventListener("submit", onSubmit);
    dialog.addEventListener("cancel", onCancel);
    dialog.querySelector(".cancel").addEventListener("click", onCancel);
    dialog.showModal();
  });
}

/**
 * PINの入力ダイアログを開く．
 *
 * @param {string} userId - 編集するページのユーザーID．
 * @param {(pin: string) => Promise<string|null>} verify - PINを照合する処理．失敗時はエラーメッセージを返す．
 * @returns {Promise<boolean>} 照合に成功した場合は true，キャンセルされた場合は false．
 */
export async function openPinDialog(userId, verify) {
  const dialog = $("pin-dialog");
  $("pin-user").textContent = userId;
  $("pin-input").value = "";
  const ok = await runDialog(dialog, async (form) => {
    const pin = form.pin.value;
    if (!/^[0-9]{4}$/.test(pin)) return "PINは数字4桁です";
    const err = await verify(pin);
    if (err) {
      form.pin.value = "";
      return err;
    }
    return { close: true };
  });
  return ok === true;
}

/**
 * ユーザーの作成ダイアログを開く．
 *
 * @param {(userId: string, pin: string) => Promise<string|null>} create - ユーザーを作成する処理．失敗時はエラーメッセージを返す．
 * @returns {Promise<string|null>} 作成したユーザーID．キャンセルされた場合は null．
 */
export function openNewUserDialog(create) {
  const dialog = $("user-dialog");
  dialog.querySelector("form").reset();
  return runDialog(dialog, async (form) => {
    const userId = form.userId.value.trim().toLowerCase();
    const pin = form.pin.value;
    if (!/^[a-z0-9_-]{1,32}$/.test(userId)) return "ユーザーIDは英数字，-，_ の1〜32文字です";
    if (!/^[0-9]{4}$/.test(pin)) return "PINは数字4桁です";
    if (pin !== form.pin2.value) return "確認用のPINが一致しません";
    const err = await create(userId, pin);
    return err || { close: userId };
  });
}

/**
 * ボックスの編集ダイアログを開く．見出しと本文の入力中は Markdown と数式を描画したプレビューを表示する．
 *
 * @param {{title: string, box: {title: string, body: string, deadline: string, done: boolean}, isNew: boolean}} opts
 *   ダイアログの見出し，初期値，新規作成か否か（新規作成の場合は削除ボタンを隠す）．
 * @returns {Promise<{action: "save", fields: object}|{action: "delete"}|null>} 操作の結果．キャンセルされた場合は null．
 */
export function openBoxDialog({ title, box, isNew }) {
  const dialog = $("box-dialog");
  const form = dialog.querySelector("form");
  $("box-title").textContent = title;
  form.boxTitle.value = box.title;
  form.boxBody.value = box.body;
  form.deadline.value = box.deadline;
  form.done.checked = box.done;
  $("box-delete").hidden = isNew;
  const update = () => {
    $("box-preview-title").innerHTML = form.boxTitle.value.trim() ? renderMarkdown(form.boxTitle.value, true) : '<span class="placeholder">（見出し）</span>';
    $("box-preview-body").innerHTML = form.boxBody.value.trim() ? renderMarkdown(form.boxBody.value) : "";
  };
  update();
  form.boxTitle.addEventListener("input", update);
  form.boxBody.addEventListener("input", update);
  const clearDeadline = () => (form.deadline.value = "");
  $("box-clear-deadline").addEventListener("click", clearDeadline);
  setTimeout(() => form.boxTitle.focus(), 0);

  return runDialog(dialog, async (f, submitter) => {
    if (submitter && submitter.id === "box-delete") {
      if (!confirm("このボックスを削除しますか？")) return "";
      return { close: { action: "delete" } };
    }
    const t = f.boxTitle.value.trim();
    if (!t) return "見出しを入力してください";
    return { close: { action: "save", fields: { title: t, body: f.boxBody.value, deadline: f.deadline.value, done: f.done.checked } } };
  }).finally(() => {
    form.boxTitle.removeEventListener("input", update);
    form.boxBody.removeEventListener("input", update);
    $("box-clear-deadline").removeEventListener("click", clearDeadline);
  });
}

/**
 * PINの変更ダイアログを開く．
 *
 * @param {(pin: string, newPin: string) => Promise<string|null>} change - PINを変更する処理．失敗時はエラーメッセージを返す．
 * @returns {Promise<boolean>} 変更に成功した場合は true，キャンセルされた場合は false．
 */
export async function openPinChangeDialog(change) {
  const dialog = $("pinchange-dialog");
  dialog.querySelector("form").reset();
  const ok = await runDialog(dialog, async (form) => {
    const pin = form.pin.value;
    const newPin = form.newPin.value;
    if (!/^[0-9]{4}$/.test(pin) || !/^[0-9]{4}$/.test(newPin)) return "PINは数字4桁です";
    if (newPin !== form.newPin2.value) return "確認用の新しいPINが一致しません";
    if (newPin === pin) return "新しいPINが現在のPINと同じです";
    const err = await change(pin, newPin);
    return err || { close: true };
  });
  return ok === true;
}
