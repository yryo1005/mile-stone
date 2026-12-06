/**
 * TeXの数式を含むテキストのHTMLへの変換．
 * `$...$` をインライン数式，`$$...$$` をディスプレイ数式として KaTeX で描画する．
 * `\$` はドル記号そのものとして表示する．数式以外の部分はHTMLエスケープする．
 */

/**
 * HTMLの特殊文字をエスケープする．
 *
 * @param {string} s - エスケープする文字列．
 * @returns {string} &, <, >, ", ' を実体参照に置き換えた文字列．
 */
export function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

/**
 * テキストを「文字列」と「数式」の断片に分割する．
 *
 * @param {string} text - 分割するテキスト．
 * @returns {{type: "text"|"inline"|"display", value: string}[]} 断片の配列．閉じていない $ は文字列として扱う．
 */
export function splitTex(text) {
  const parts = [];
  let buf = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] === "\\" && text[i + 1] === "$") {
      buf += "$";
      i += 2;
      continue;
    }
    if (text[i] !== "$") {
      buf += text[i++];
      continue;
    }
    const display = text[i + 1] === "$";
    const delim = display ? "$$" : "$";
    const end = findClosing(text, i + delim.length, delim);
    if (end < 0) {
      buf += text[i++];
      continue;
    }
    if (buf) parts.push({ type: "text", value: buf });
    buf = "";
    parts.push({ type: display ? "display" : "inline", value: text.slice(i + delim.length, end) });
    i = end + delim.length;
  }
  if (buf) parts.push({ type: "text", value: buf });
  return parts;
}

/**
 * 数式の閉じ記号の位置を探す．`\$` は閉じ記号とみなさない．
 *
 * @param {string} text - 対象のテキスト．
 * @param {number} from - 探索を開始する位置．
 * @param {string} delim - 閉じ記号（"$" または "$$"）．
 * @returns {number} 閉じ記号の開始位置．見つからない場合や数式が空の場合は -1．
 */
function findClosing(text, from, delim) {
  for (let j = from; j < text.length; j++) {
    if (text[j] === "\\") {
      j++;
      continue;
    }
    if (text.startsWith(delim, j)) return j > from ? j : -1;
  }
  return -1;
}

/**
 * テキストを数式を描画したHTMLに変換する．改行は <br> に変換する．
 *
 * @param {string} text - 変換するテキスト．
 * @returns {string} HTML文字列．KaTeX が読み込まれていない場合，数式はソースのまま表示する．
 */
export function renderRich(text) {
  return splitTex(text)
    .map((p) => (p.type === "text" ? escapeHtml(p.value).replace(/\n/g, "<br>") : renderMath(p.value, p.type === "display")))
    .join("");
}

/**
 * 1つの数式を KaTeX でHTMLへ変換する．
 *
 * @param {string} src - 数式のTeXソース．
 * @param {boolean} display - ディスプレイ数式として描画するか．
 * @returns {string} HTML文字列．構文エラーの場合はエラー表示のHTML．
 */
function renderMath(src, display) {
  const katex = globalThis.katex;
  if (!katex) return escapeHtml(display ? `$$${src}$$` : `$${src}$`);
  return katex.renderToString(src, { displayMode: display, throwOnError: false, trust: false, strict: "ignore", maxExpand: 1000 });
}

/** Markdown から生成したHTMLで許可しないタグ（画像は閲覧者の情報が外部に送られるため表示しない）． */
const FORBID_TAGS = ["img", "picture", "source", "video", "audio", "iframe", "object", "embed", "style", "form", "input", "button", "textarea", "select"];
/** DOMPurify のフックを登録したか． */
let hookInstalled = false;

/**
 * DOMPurify にリンクを新しいタブで開くフックを登録する（初回のみ）．
 *
 * @param {object} purify - DOMPurify．
 * @returns {void}
 */
function installLinkHook(purify) {
  if (hookInstalled) return;
  purify.addHook("afterSanitizeAttributes", (node) => {
    if (node.tagName === "A") {
      node.setAttribute("target", "_blank");
      node.setAttribute("rel", "noopener noreferrer");
    }
  });
  hookInstalled = true;
}

/**
 * Markdown と TeX の数式を含むテキストを，サニタイズしたHTMLに変換する．
 * 数式は Markdown の解析の前に目印に置き換えて保護し，解析とサニタイズの後に KaTeX のHTMLへ戻す．
 *
 * @param {string} text - 変換するテキスト．
 * @param {boolean} [inline=false] - インラインの書式のみを用いるか（見出しに用いる）．
 * @returns {string} HTML文字列．marked または DOMPurify が読み込まれていない場合は renderRich の結果．
 */
export function renderMarkdown(text, inline = false) {
  const { marked, DOMPurify: purify } = globalThis;
  if (!marked || !purify) return renderRich(text);
  installLinkHook(purify);
  const maths = [];
  const src = splitTex(text)
    .map((p) => {
      if (p.type === "text") return p.value;
      maths.push(p);
      return `MSMATH${maths.length - 1}X`;
    })
    .join("");
  const options = { breaks: true, gfm: true, async: false };
  const html = inline ? marked.parseInline(src, options) : marked.parse(src, options);
  const safe = purify.sanitize(html, { FORBID_TAGS, FORBID_ATTR: ["style"] });
  return safe.replace(/MSMATH(\d+)X/g, (token, i) => {
    const m = maths[Number(i)];
    return m ? renderMath(m.value, m.type === "display") : token;
  });
}
