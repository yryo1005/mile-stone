/**
 * 生成AI向けのテキスト（ボードのMarkdown，使い方の説明）の生成．
 * 説明文のPINは "{PIN}" という目印で出力し，画面側で利用者が入力したPINに置き換える．
 */

/**
 * ボックスの見出しの行を生成する．
 *
 * @param {object} box - ボックス．
 * @returns {string} "[x] 見出し（締切 YYYY-MM-DD） `id`" 形式の文字列．
 */
function boxLine(box) {
  const check = box.done ? "[x]" : "[ ]";
  const deadline = box.deadline ? `（締切 ${box.deadline}）` : "";
  return `${check} ${box.title}${deadline} \`${box.id}\``;
}

/**
 * 本文を引用の形式（各行の先頭に "> "）に変換する．
 *
 * @param {string} body - 本文．
 * @param {string} indent - 各行の先頭に加える字下げ．
 * @returns {string[]} 引用の行の配列．本文が空の場合は空の配列．
 */
function bodyLines(body, indent) {
  if (!body) return [];
  return body.split(/\r?\n/).map((line) => `${indent}> ${line}`.trimEnd());
}

/**
 * ボードの件数の要約を生成する．AIが実際にボードを読み込んだかを利用者が確認するために用いる．
 *
 * @param {object} board - ボード．
 * @returns {string} "タスク N 件（未完了 a 件，完了 b 件），マイルストーン M 件" 形式の文字列．
 */
export function boardSummary(board) {
  const done = board.tasks.filter((t) => t.done).length;
  const milestones = board.tasks.reduce((n, t) => n + t.milestones.length, 0);
  return `タスク ${board.tasks.length} 件（未完了 ${board.tasks.length - done} 件，完了 ${done} 件），マイルストーン ${milestones} 件`;
}

/**
 * ボードを Markdown に変換する．タスクを見出し，マイルストーンを箇条書き，本文を引用とし，各ボックスのIDを併記する．
 *
 * @param {string} userId - ユーザーID．
 * @param {object} board - ボード．
 * @param {number} version - バージョン．
 * @returns {string} Markdown の文字列．
 */
export function boardMarkdown(userId, board, version) {
  const lines = [`# ${userId} のボード（version ${version}）`, "", boardSummary(board), ""];
  if (board.tasks.length === 0) lines.push("（タスクはまだありません）");
  for (const t of board.tasks) {
    lines.push(`## ${boxLine(t)}`, ...bodyLines(t.body, ""));
    for (const m of t.milestones) lines.push(`- ${boxLine(m)}`, ...bodyLines(m.body, "  "));
    lines.push("");
  }
  return lines.join("\n");
}

/**
 * 生成AI向けの使い方の説明を生成する．
 *
 * @param {{apiOrigin: string, userId?: string, board?: object, version?: number}} opts
 *   APIのオリジン（"https://..."），説明に含めるユーザーID，ボード，バージョン．
 * @returns {string} Markdown の説明文．
 */
export function helpText({ apiOrigin, userId, board, version }) {
  const u = userId || "{USER}";
  const base = board ? String(version) : "{VERSION}";
  const link = `${apiOrigin}/l?u=${encodeURIComponent(u)}&pin={PIN}&base=${base}`;
  const body = board ? boardMarkdown(u, board, version).replace(/^# .*\n\n.*\n\n/, "").replace(/^## /gm, "### ") : "";
  const current = board
    ? `\n## 現在のボード（version ${version}，${boardSummary(board)}．各行の末尾の \`...\` はボックスのID，> の行は本文）\n\n${body}`
    : "";
  return `# mile-stone の編集方法（生成AI向け）

## 最初に守ること

- ボードの内容は，この説明文の「現在のボード」または ${apiOrigin}/md/${u} （Markdown のテキスト）に書かれたものだけを用いる．書かれていないタスクやマイルストーンを推測して答えたり，作ったりしてはならない．
- この説明文やボードを取得できなかった場合，または内容が途中で切れていた場合は，推測で続けずに「取得できなかった」と利用者に伝え，画面の「AIに依頼 ▾」→「説明文全体をコピー」で貼り付けてもらうよう頼む．
- 回答の最初に「version ○○ のボードを読みました（タスク ○ 件）」と，読み込んだ版と件数を書く．利用者はこれで正しく読み込めたかを確認する．
- ボードの最新の内容を読み直す場合は ${apiOrigin}/md/${u} を取得する（JSON の API は使わない）．

mile-stone は進捗管理のボードである．タスク（列の見出し）の下にマイルストーンが並ぶ．
各ボックスは次の値を持つ．
- title：見出し（必須，1行，200文字以内）．Markdown のインラインの書式（**太字**，[リンク](URL) 等）と TeX の数式（$...$）を使える．
- body：本文（任意，5000文字以内）．Markdown（箇条書き等）と TeX の数式（$...$，$$...$$）を使える．画面ではボックスをクリックすると表示される．画像は表示されない．
- deadline：期日（YYYY-MM-DD，期日なしは空）．
- done：完了フラグ（true / false）．
完了したタスクは画面の右端に表示される．マイルストーンを完了しても，タスクは自動では完了にならない．
${current}
## 編集の方法：リンクを提示する

ボードを変更する場合は，**変更を反映するリンク**を作成し，Markdownのリンクとして利用者に提示すること．
利用者がリンクをクリックすると即座に反映され，ボードの画面が開く（画面で元に戻せる）．
複数の変更は ops を使って **1つのリンクにまとめる** こと．

### 1つの操作のリンク

\`\`\`
${link}&n={ランダムな値}&op=<操作>&<引数>=<値>...
\`\`\`

例：
- タスクを追加：\`${link}&n=k3x9q2&op=add_task&title=%E5%AD%A6%E4%BC%9A%E7%99%BA%E8%A1%A8&deadline=2027-03-05\`
- 「予稿」を完了：\`${link}&n=p8w1z7&op=update&match=%E4%BA%88%E7%A8%BF&done=true\`

### 複数の操作をまとめたリンク

ops に操作の配列のJSONを **URLエンコードして** 渡す．

\`\`\`
${link}&n={ランダムな値}&ops=<URLエンコードしたJSON>
\`\`\`

エンコード前の ops の例：
\`\`\`json
[{"op":"add_task","title":"学会発表","deadline":"2027-03-05","milestones":[{"title":"予稿","deadline":"2027-01-10"},{"title":"スライド","body":"- 背景\\n- 提案手法\\n- 結果"}]},
 {"op":"update","match":"実験","done":true},
 {"op":"append_body","match":"論文","body":"12/6：第3章の図を作成した"}]
\`\`\`

### リンクを作るときの規則

- 値はすべてUTF-8でURLエンコードする（空白は %20，改行は %0A，+ は %2B，& は %26，# は %23，$ は %24）．エンコードしないとリンクが途中で切れたり，文字が変わったりする．
- n はリンクごとに異なる8文字程度の英数字にする．同じ n のリンクは2回目以降は反映されない（二重の反映を防ぐ）．
- base はこの説明文を読んだ時点のボードの version であり，上の雛形の値をそのまま用いる（変更しない）．リンクは base の版の保存から7日で無効になる．無効になった場合や，ボードの内容が分からない場合は，説明文を読み直してからリンクを作る．
- PIN は {PIN} に記載された4桁の数字を用いる．{PIN} のままの場合は，利用者にPINを尋ねるか，リンク中の {PIN} を置き換えるよう伝える．
- ボックスはIDで指定するのが確実である．見出しで指定する場合（match 等）は，完全一致，次に部分一致で探し，複数に一致するとエラーになる．
- 本文は簡潔に書く．進捗の記録は本文全体を書き直さず append_body で追記する．

## 操作の一覧

| op | 引数 | 内容 |
| --- | --- | --- |
| add_task | title（必須），body，deadline，done，milestones（配列，ops のJSONでのみ），位置 | タスクを追加する |
| add_milestone | task（タスクのID）または task_match（タスクの見出し），title（必須），body，deadline，done，位置 | マイルストーンを追加する |
| update | id または match，title / body / deadline / done の少なくとも1つ | 指定した項目のみ変更する．deadline を空にすると期日なし |
| append_body | id または match，body（必須） | 本文の末尾に改行して追記する |
| delete | id または match | 削除する（タスクの場合はマイルストーンも削除される） |
| move_task | id または match，位置 | タスクを移動する |
| move_milestone | id または match，位置 | 同じタスク内でマイルストーンを移動する |

位置の指定：after（ボックスのID）または after_match（見出し）でそのボックスの直後，position=first で先頭，省略すると末尾．
1回に適用できる操作は100件まで．

## HTTPを送信できる場合（Claude Code，スクリプト等）

\`\`\`bash
# ボードの取得（Markdown のテキスト．JSON は ${apiOrigin}/api/v1/boards/${u}）
curl ${apiOrigin}/md/${u}
# 操作の適用
curl -X POST ${apiOrigin}/api/v1/boards/${u}/ops -H 'Content-Type: application/json' \\
  -d '{"pin":"{PIN}","ops":[{"op":"update","match":"予稿","done":true}]}'
# ボード全体の置き換え（各ボックスの id，body，deadline，done は省略可）
curl -X PUT ${apiOrigin}/api/v1/boards/${u} -H 'Content-Type: application/json' \\
  -d '{"pin":"{PIN}","board":{"tasks":[{"title":"論文","milestones":[]}]}}'
# 変更履歴の一覧と，指定したバージョンへの復元
curl ${apiOrigin}/api/v1/boards/${u}/history
curl -X POST ${apiOrigin}/api/v1/boards/${u}/restore -H 'Content-Type: application/json' -d '{"pin":"{PIN}","version":12}'
\`\`\`

PINを5回続けて誤ると15分間ロックされ，利用者も編集できなくなるため，PINは推測せずに利用者に確認すること．
`;
}
