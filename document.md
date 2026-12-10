# mile-stone

mile-stone は，タスクとマイルストーンを箱（ボックス）として並べて進捗を管理するブラウザのアプリケーションである．
タスクごとに1つの列を割り当て，列の先頭にタスクボックス，その下にマイルストーンボックスを積み重ねて表示する．
ボックスは見出し（必須），本文（任意），期日，完了フラグを持ち，見出しと本文には Markdown と TeX の数式を記述できる．
ボックスには見出しのみを表示し，ボックスをクリックすると本文を表示する．
公開のURLは `https://yryo1005.github.io/mile-stone/`，API のURLは `https://mile-stone-api.yryo1005.workers.dev` である．
ページはユーザーIDごとに分かれており，閲覧は誰でも可能であるが，編集にはユーザーIDの作成時に設定した4桁のPINが必要である．
Claude，Gemini，ChatGPT 等の生成AIにボードの編集を依頼することもできる．
生成AIは編集の内容を含むリンクを作成し，利用者がそのリンクをクリックすると即座にボードへ反映される．
すべての変更は変更履歴に記録され，過去の版に戻すことができる．
管理者に指定されたユーザーは，他のユーザーを削除できる．

## 1. 構成

フロントエンドは GitHub Pages で配信する静的なページ（`docs/`）であり，データの保持とPINの照合は Cloudflare Workers と Cloudflare D1 によるAPI（`worker/`）が担う．
フロントエンドはビルド工程を持たないため，`docs/` のファイルをそのまま配信すれば動作する．

```mermaid
flowchart LR
  subgraph Browser["ブラウザ（docs/）"]
    app["app.js<br>状態管理・保存"] --> view["view.js<br>描画・ドラッグ"]
    app --> dialogs["dialogs.js<br>PIN・ユーザー・編集"]
    app --> model["model.js<br>データ操作・表示順"]
    app --> apijs["api.js<br>API通信"]
    app --> panels["panels.js<br>履歴・AIへの依頼・お知らせ"]
    panels --> view
    view --> model
    view --> color["color.js<br>色の計算"]
    view --> tex["tex.js<br>数式の描画"]
    dialogs --> tex
    apijs --> config["config.js<br>接続先"]
    tex -.-> katex["vendor/katex, marked, dompurify"]
    view -.-> sortable["vendor/sortablejs"]
  end
  subgraph CF["Cloudflare（worker/）"]
    index["src/index.js<br>ルーティング・画面用API"] --> auth["src/auth.js<br>PINの照合・トークン"]
    index --> v1["src/v1.js<br>生成AI向けJSON API"]
    index --> link["src/link.js<br>リンクによる編集"]
    v1 --> boards["src/boards.js<br>保存・変更履歴"]
    link --> boards
    v1 --> aitext["src/aitext.js<br>説明文・Markdown"]
    boards --> ops["src/ops.js<br>操作エンジン"]
    ops -.-> model
    auth --> crypto["src/crypto.js<br>PINのハッシュ"]
    boards --> d1[("D1<br>users / boards / sessions / create_log<br>board_history / applied_links")]
  end
  apijs -- "REST (JSON)" --> index
  AI["生成AI"] -. "リンクを提示" .-> User["利用者"]
  User -- "クリック（GET /l）" --> link
```

## 2. ディレクトリとファイルの役割

| パス | 役割 |
| :--- | :--- |
| `docs/index.html` | 画面の骨格とダイアログ |
| `docs/css/style.css` | スタイル |
| `docs/js/app.js` | アプリケーション本体．状態の管理，自動保存，PINによるロックの解除，ユーザーの切り替え |
| `docs/js/view.js` | ボードの描画，＋ボタン，SortableJS によるドラッグの並べ替え |
| `docs/js/model.js` | ボードのデータ操作（追加，更新，削除，移動）と表示順の計算．DOMに依存しない |
| `docs/js/color.js` | ボックスの色の計算 |
| `docs/js/tex.js` | `$...$`，`$$...$$` の分割と KaTeX による描画，Markdown の描画（marked）と無害化（DOMPurify），HTMLエスケープ |
| `docs/js/dialogs.js` | PINの入力，ユーザーの作成，ボックスの編集のダイアログ |
| `docs/js/api.js` | APIとの通信 |
| `docs/js/panels.js` | 変更履歴のダイアログ，AIへの依頼のダイアログ，お知らせの帯 |
| `docs/js/config.js` | 接続先のAPIのURL（ローカルと公開時の切り替え） |
| `docs/vendor/` | KaTeX，SortableJS，marked，DOMPurify（`scripts/vendor.sh` で取り込む．ライセンスファイルを同梱） |
| `worker/src/index.js` | ルーティング，画面用のエンドポイント（ユーザーの作成，PINの照合，ボードの取得と保存） |
| `worker/src/auth.js` | PINの照合と連続失敗によるロック，編集用トークンの発行と検証 |
| `worker/src/v1.js` | 生成AI・スクリプト向けのJSON API（操作の適用，置き換え，変更履歴，説明文） |
| `worker/src/link.js` | リンク（`GET /l`）による編集，二重の適用の防止，画面へのリダイレクト |
| `worker/src/ops.js` | 操作エンジン（操作の配列の検証と適用，見出しによるボックスの特定）．`docs/js/model.js` を共用する |
| `worker/src/boards.js` | ボードの読み込み・保存，変更履歴の記録（直近50件）と復元 |
| `worker/src/schema.js` | 旧形式（`text`）のボードの移行，作成・更新・完了日時の記録 |
| `worker/src/aitext.js` | 生成AI向けの説明文とボードのMarkdownの生成 |
| `worker/src/admin.js` | 管理者向けの機能（ユーザーの削除） |
| `worker/src/http.js` | JSONのレスポンス，CORS等の共通の関数 |
| `worker/src/crypto.js` | PINのハッシュ化（PBKDF2-SHA256），トークンの生成 |
| `worker/src/validate.js` | ユーザーID（小文字への変換，予約語），PIN，ボードの形式の検証 |
| `worker/migrations/` | D1のテーブル定義（`0001_init.sql`，`0002_history_links.sql`，`0003_admin.sql`） |
| `worker/wrangler.toml` | Workers と D1 の設定．`[vars]` は公開環境の値（画面のURL，CORS，ユーザー作成の上限，リンクの有効期間） |
| `worker/.dev.vars` | ローカルの開発（`wrangler dev`）で `[vars]` を上書きする値（CORSを全て許可，画面のURLを `http://localhost:8000/`）．秘密の情報は含まない |
| `tests/` | pytest によるテスト（APIのテスト，純粋な関数のテスト，Playwright による画面のテスト） |
| `scripts/vendor.sh` | 外部ライブラリを `docs/vendor/` へ取り込むスクリプト |
| `scripts/set_admin.sh` | ユーザーを管理者に指定する（または解除する）スクリプト |
| `requirements_web.txt` | テストに用いるPythonのライブラリ |
| `.tools/node/` | プロジェクト内に置いた Node.js 22（Git管理外） |

## 3. データ構造

ボードはユーザーごとに1つのJSON文書として D1 の `boards` テーブルに保存する．
配列の順序が「任意の並び」であり，「期日が近い順」は表示の際にのみ計算するため，保存されている並びは変わらない．

```json
{
  "schemaVersion": 2,
  "tasks": [
    {
      "id": "t_xxxx", "title": "修士論文", "body": "## 方針\n- 第3章で手法を説明",
      "deadline": "2027-02-10", "done": false,
      "createdAt": 1796000000000, "updatedAt": 1796000000000, "doneAt": null,
      "milestones": [
        { "id": "m_xxxx", "title": "実験 $\\mathcal{L}$", "body": "", "deadline": "2026-12-08", "done": false,
          "createdAt": 1796000000000, "updatedAt": 1796000000000, "doneAt": null }
      ]
    }
  ]
}
```

| 項目 | 内容 |
| :--- | :--- |
| `title` | 見出し．必須，1行，200文字以内．Markdown（インライン）と TeX |
| `body` | 本文．任意，5000文字以内．Markdown と TeX |
| `deadline` | 期日．`YYYY-MM-DD` または空文字列 |
| `done` | 完了フラグ（真偽値） |
| `createdAt`，`updatedAt`，`doneAt` | 作成日時，内容の更新日時，完了日時（UNIX時間のミリ秒）．サーバーが保存の際に記録し，送信された値は用いない．移動のみでは更新日時は変わらない．完了を取り消すと `doneAt` は `null` になる |

`schemaVersion` はボードの形式の版である．
旧形式（`text` のみを持つボックス）のボードと変更履歴は，読み込みの際に変換する．
`text` の1行目を見出し，2行目以降を本文とし，見出しが `$$` を含む場合は `$$` 以降を本文に移す．
200文字を超える行は先頭30文字を見出しとし，全文を本文とする．見出しが空の場合は「（無題）」とする．

Markdown は marked で HTML に変換した後，DOMPurify で無害化する．
画像，動画，iframe，フォーム，`style` 属性は除去し，リンクは新しいタブで開く（`rel="noopener noreferrer"`）．
数式は Markdown の変換の前に退避し，変換の後に KaTeX で描画する．

D1 のテーブルは以下の6つである．

| テーブル | 内容 |
| :--- | :--- |
| `users` | ユーザーID，PINのハッシュとソルト，連続失敗回数，ロックの期限，管理者のフラグ（`is_admin`） |
| `boards` | ボードのJSON，バージョン，更新時刻 |
| `sessions` | 編集用トークンのSHA-256ハッシュ，ユーザーID，有効期限（12時間） |
| `create_log` | ユーザー作成の記録（IPアドレスごとの作成数の制限に用いる） |
| `board_history` | 変更履歴（保存後のボード，経路，要約，時刻）．ユーザーごとに直近50件 |
| `applied_links` | 適用済みのリンクの `n`（同じリンクの二重の適用を防ぐ．削除せずに永久に保持） |

## 4. API

画面が用いるAPIを以下に示す．

| メソッドとパス | 認証 | 内容 |
| :--- | :--- | :--- |
| `GET /api/users` | 不要 | ユーザーIDの一覧 |
| `POST /api/users` | 不要 | ユーザーの作成 `{ userId, pin }`．1つのIPアドレスから1時間に10件まで |
| `POST /api/auth` | 不要 | PINの照合 `{ userId, pin }`．5回連続で失敗すると15分間ロック |
| `POST /api/users/:userId/pin` | 現在のPIN | PINの変更 `{ pin, newPin }`．そのユーザーの編集用トークンをすべて無効にし，新しいトークンを返す．失敗回数のロックは照合と共通 |
| `GET /api/boards/:userId` | 不要 | ボードの取得 |
| `PUT /api/boards/:userId` | 編集用トークン | ボードの保存 `{ board, version }`．バージョンが一致しない場合は 409 |

生成AIやスクリプトが用いるAPIを以下に示す．
編集は本文の `pin`，または画面と同じ編集用トークンで認証する．

| メソッドとパス | 認証 | 内容 |
| :--- | :--- | :--- |
| `GET /help/<ユーザーID>` | 不要 | 生成AI向けの説明文（`/api/v1/help?u=` と同じ内容）を `text/plain` で返す．画面の短い依頼文はこのURLを用いる |
| `GET /md/<ユーザーID>` | 不要 | ボードの Markdown（件数の要約とIDを含む）を `text/plain` で返す．`.md` を付けてもよい |
| `GET /api/v1/help?u=<ユーザーID>` | 不要 | 生成AI向けの説明文（現在のボード，リンクの作り方，操作の一覧）．PINは `{PIN}` で出力される |
| `GET /api/v1/boards/:userId` | 不要 | ボードの取得．`?format=md` でIDを併記したMarkdown |
| `POST /api/v1/boards/:userId/ops` | PIN | 操作の配列の適用 `{ pin, ops }`．すべて成功した場合のみ保存する |
| `PUT /api/v1/boards/:userId` | PIN | ボード全体の置き換え `{ pin, board }`．ID等の欠けた値は補われる |
| `GET /api/v1/boards/:userId/history` | 不要 | 変更履歴の一覧（新しい順） |
| `GET /api/v1/boards/:userId/history/:version` | 不要 | 指定した版のボード |
| `POST /api/v1/boards/:userId/restore` | PIN | 指定した版に戻す `{ pin, version }`．戻した結果は新しい版として保存される |
| `GET /l?u=&pin=&base=&n=&op=...` | PIN | リンクによる編集．ブラウザで開くと画面へリダイレクトし，それ以外はJSONを返す |

管理者が用いるAPIを以下に示す．

| メソッドとパス | 認証 | 内容 |
| :--- | :--- | :--- |
| `DELETE /api/admin/users/:userId` | 管理者の編集用トークン，または本文の `{ adminId, pin }` | ユーザーと，そのボード，変更履歴，編集用トークン，適用済みのリンクの記録を削除する．管理者は削除できない |

`GET /api/users` の各ユーザーには，管理者か否かを表す `isAdmin` が含まれる．
API のすべての応答には `Cache-Control: no-store` を付け，AIの読み取りの道具やブラウザに古いボードを使い回させない．
生成AI向けの `/help/<ユーザーID>` と `/md/<ユーザーID>` は，読み取りの道具が JSON や `text/markdown`，クエリを含むURLを扱えない場合に備え，クエリを含まない短いURLで `text/plain` を返す．
説明文の冒頭には，取得できなかった場合に推測で答えないこと，回答の最初に読み込んだ版と件数を書くことを指示している．

操作（`op`）は `add_task`，`add_milestone`，`update`，`append_body`，`delete`，`move_task`，`move_milestone` の7種類である．
ボックスの内容は `title`，`body`，`deadline`，`done` で指定する．`append_body` は本文の末尾に改行して追記する．旧形式の `text` はエラーになる．
ボックスは `id`，または見出しの `match`（完全一致，次に部分一致．複数に一致する場合はエラー）で指定する．
位置は `after`（ID），`after_match`（見出し），`position=first` で指定し，省略すると末尾になる．
リンクでは1つの操作をクエリパラメータで，複数の操作を `ops`（URLエンコードしたJSONの配列）で指定する．
`n` はリンクごとのランダムな値であり，同じ `n` のリンクは2回目以降は適用されない（記録は削除しないため，期間に関係なく適用されない）．
`base` はリンクを作成した時点のボードの版（必須）であり，説明文のリンクの雛形に埋め込まれている．
`base` の版の保存から7日（`LINK_MAX_AGE_DAYS`）を過ぎたリンク，`base` の版が変更履歴の直近50件から外れたリンクは 410 で拒否する．
画面からの連続した保存は変更履歴の1件にまとめられ途中の版が残らないため，`base` 以上の最初の版の記録の作成時刻を `base` の保存時刻とみなす．
適用済みの判定は期限切れの判定より先に行う．
生成AIは現在の日時を正確に知らないことが多いため，有効期限は日時ではなく版で指定する．
詳細は `GET /api/v1/help` の説明文に記載している．

## 5. 画面の仕様

- ボックスには見出しを表示し，本文がある場合は右上に「≡」を表示する．閲覧中にボックスをクリックすると，本文，期日，完了の状態，作成・更新・完了日時を表示する．
- 編集中にボックスをクリックすると編集のダイアログを開く．幅760px以上の画面では左にエディタ（見出し，本文，期日，完了），右にプレビューを並べ，狭い画面では縦に並べる．プレビューは見出しをボックスに近い形で，本文を詳細表示に近い形で表示する．見出しが空の場合は保存できない．
- ユーザーを選択していない場合は，アプリの説明，「自分のボードを作る」ボタン，ボードの一覧を表示する．
- 完了したタスクは右端に移動する．完了を取り消すと元の位置に戻る．
- 完了したマイルストーンは色を薄くし，その位置に残す．マイルストーンがすべて完了しても，タスクは完了にならない．
- 隣接する列の色相は黄金角（137.5°）ずつずらす．同じ列のボックスは同じ色相とし，タスクボックスは濃く，マイルストーンボックスは淡く，隣接するマイルストーンボックスは明度を交互に変える．
- 編集中は，列の左右にタスクを追加する＋ボタン，タスクボックスの下とマイルストーンボックスの上下にマイルストーンを追加する＋ボタンを表示する．マイルストーンの＋ボタンはボックスの色や文字に重ならないよう，編集中のみボックスの間に隙間を空けて置く．
- 編集中かつ「任意の並び」の表示中は，タスクボックスをドラッグして列を左右に，マイルストーンボックスをドラッグして同じタスク内で上下に移動できる．タッチ操作では長押し（0.2秒）でドラッグを開始する．
- 「期日が近い順」では締め切りの早い順に並べ，締め切りの無いボックスは最後に置く．並び順の選択は閲覧者のブラウザに保存される．
- 締め切りを過ぎた未完了のボックスは赤，3日以内のボックスは橙で締め切りを表示する．
- 編集は自動で保存される（最後の操作から0.4秒後）．右上に保存の状態を表示する．
- ヘッダーには，ユーザーの選択，ユーザーの作成，並び順の切り替え，「AIに依頼」，「履歴」，「⋯」（その他）のメニュー，編集の状態のボタンを置く．「⋯」のメニューには「編集用リンクをコピー」（編集中でPINが分かっている場合），「JSONで保存」，「PINを変更」（編集中），「ユーザーの管理」（管理者の編集中）を置く．スマートフォンの幅（640px以下）では並び順の表示名を「任意」「期日順」に短縮し，ヘッダーを2行に収める．
- 文字の大きさは基準を17px（スマートフォンの幅では16px）とする．締め切りは日付と残り日数をそれぞれ途中で改行しない単位とし，期限が近い・過ぎた場合の残り日数には白い下地を付けて色付きの背景の上でも読めるようにする．
- 「JSONで保存」でボードをJSONファイルとしてダウンロードできる．
- 編集中でPINが分かっている場合，「📋 AIに依頼」ボタンの1回のクリックで，PINを埋め込んだ短い依頼文をクリップボードにコピーする．その他の場合，および「▾」ボタンでは，生成AIに渡す「短い依頼文」と「説明文全体」のダイアログを表示する．ダイアログでPINを入力すると両方にPINが埋め込まれ，それぞれのボタンでコピーできる．
- 編集を開始したPINは，AIへの依頼文と編集用リンクに用いるため，編集用トークンと共にタブの sessionStorage に保持する（タブを閉じるか，ロックすると削除される）．AIのリンクから移動してきた場合はPINが分からないため，「AIに依頼」はダイアログを開く．
- 編集用リンク（`?u=<ユーザーID>#pin=<PIN>`）を開くと，PINを照合して最初から編集中になる．PINはURLのフラグメントで渡すためサーバーに送信されず，読み取った後はアドレスバーから取り除く．開いているページと同じユーザーの編集用リンクを開いた場合（フラグメントのみが変わる場合）も同様に処理する．ユーザーを作成した直後には，編集用リンクのブックマークを勧めるお知らせを表示する．
  - 短い依頼文は，説明文のURL（`/api/v1/help?u=<ユーザーID>`）とPINのみを含む．AIがURLを読み込める場合に用いる．APIを公開した後でなければAIはURLを読み込めないため，ローカル環境ではその旨を表示する．
  - 説明文全体は，現在のボードとリンクの作り方を含む．AIがURLを読み込めない場合に用いる．
- 生成AIが作成したリンクを開くと，画面上部に反映した内容と「元に戻す」ボタンが表示される．リンクを開いたブラウザは編集可能な状態になる．
- 「履歴」ボタンで変更履歴（経路：画面，API，リンク，復元）を表示し，各版をプレビューして戻せる．画面からの連続した保存は10分ごとに1件にまとめられる．
- 画面を開いている間は15秒ごとに変更を確認し，AIやほかの画面による変更を自動で反映する．
- 編集中は「PIN変更」ボタンでPINを変更できる．変更すると，ほかのブラウザの編集中の状態は解除され，古いPINを含むリンクは使えなくなる．
- 管理者が自分のページでPINを入力すると「管理」ボタンが表示される．管理のダイアログでは管理者以外のユーザーを削除でき，削除の前にそのボードのJSONが自動でダウンロードされる．

## 5.1 ユーザーID

ユーザーIDは小文字の英字，数字，`-`，`_` の1〜32文字である．
入力された大文字は小文字に変換して扱うため，`Alice` と `alice` は同じユーザーであり，URL，PINの照合，リンクのいずれで大文字を用いても同じボードを指す．
`admin`，`api`，`help`，`mile-stone` 等の管理者や機能の名前と紛らわしいIDは予約語として作成できない（一覧は `worker/src/validate.js` の `RESERVED_USER_IDS`）．

## 5.2 管理者

管理者の指定は D1 の `users.is_admin` で行い，画面やAPIからは変更できない．
ユーザーIDの名前で判定しないのは，公開環境で管理者より先に同じIDを登録した第三者が管理者になることを防ぐためである．
管理者に指定するには，先に通常の手順でユーザーを作成した上で，以下のスクリプトを実行する．

```bash
bash scripts/set_admin.sh <ユーザーID>                    # ローカルのD1
bash scripts/set_admin.sh <ユーザーID> --remote           # 公開環境のD1
bash scripts/set_admin.sh <ユーザーID> --revoke [--remote]  # 指定の解除
```

## 6. ローカルでの実行

Node.js 22 を `.tools/node/` に，wrangler を `worker/node_modules/` に配置している．
再構築する場合は，Node.js 22 を `.tools/node/` に展開した上で `worker/` で `npm install` を実行する．

```bash
# 端末1：API（ローカルのD1を初期化してから起動する）
export PATH=$PWD/.tools/node/bin:$PATH
cd worker
npm run migrate:local  # 新しいマイグレーションを追加した場合も実行する
npm run dev            # http://localhost:8787

# 端末2：フロントエンド
python3 -m http.server 8000 --bind 127.0.0.1 --directory docs
# ブラウザで http://localhost:8000/ を開く
```

`localhost` で開いた場合，フロントエンドは自動的に `http://localhost:8787` のAPIに接続する．
URLに `?api=<URL>` を付けると接続先を一時的に変更できる．
`npm run dev` は `worker/.dev.vars` を読み込むため，ローカルではリンクを開いた後に `http://localhost:8000/` へ移動し，CORSは全てのオリジンを許可する．
ローカルのD1のデータは `worker/.wrangler/` に保存される．

## 7. テスト

```bash
uv venv .venv_web --python 3.12
uv pip install --python .venv_web/bin/python -r requirements_web.txt
.venv_web/bin/python -m playwright install chromium
.venv_web/bin/python -m pytest tests -q
```

テストは一時ディレクトリに空のD1を作成して API を起動するため，`worker/.wrangler/` のデータには影響しない．

| ファイル | 内容 |
| :--- | :--- |
| `tests/test_api.py` | ユーザーの作成，PINの照合とロック，トークンの検証，バージョンの衝突，入力の検証，CORS |
| `tests/test_model.py` | 表示順（完了したタスクの移動，期日順），並べ替え，挿入位置，数式の分割とHTMLエスケープ，色 |
| `tests/test_frontend.py` | 画面からのユーザーの作成，ボックスの追加・編集・削除，閲覧のみの状態，PINの入力，完了時の移動，色，期日順，ドラッグ |
| `tests/test_api_v1.py` | 操作エンジン（各操作，一括適用，曖昧な指定，検証），Markdown，説明文，置き換え，変更履歴（50件，まとめ），リンク（二重の適用，リダイレクト，エラー） |
| `tests/test_box_schema.py` | 見出しと本文の検証，`append_body`，見出しによる特定，時刻の記録，旧形式の移行（`worker/src/schema.js` の単体テストを含む），PINの変更 |
| `tests/test_frontend_box.py` | Markdown と数式の表示，無害化，詳細表示，編集のプレビュー，画面からのPINの変更 |
| `tests/test_link_expiry.py` | リンクの `base` の検証，7日での失効，変更履歴から外れた版，まとめられた途中の版，適用済みのリンクの永久の記録，説明文の `base`，画面での期限切れの表示，ユーザーIDの小文字への変換と予約語 |
| `tests/test_admin.py` | 管理者の判定，ユーザーの削除（トークン，PIN），権限の無い削除の拒否，管理者の削除の拒否，管理のダイアログとバックアップ |
| `tests/test_frontend_ai.py` | リンクを開いた後の表示と元に戻す操作，変更履歴のダイアログ，自動反映，AIへの説明文と短い依頼文（PINの埋め込み，コピー），編集中の1回のクリックでのコピー，編集用リンク（開いた場合，誤ったPIN，開いているページ，コピー，ユーザー作成後のお知らせ） |

## 8. 公開の手順

公開の際は，以下の手順で API を Cloudflare に，フロントエンドを GitHub Pages に配置する．
手順1〜4（API の公開）は完了しており，本番のD1の `database_id` と `PRODUCTION_API` は記入済みである．

1. `worker/` で `npx wrangler login` を実行し，Cloudflare のアカウントでログインする．
2. `npx wrangler d1 create mile-stone` を実行し，表示された `database_id` を `worker/wrangler.toml` に記入する．
3. `npm run migrate:remote` で本番のD1にテーブルを作成し，`npm run deploy` で API を公開する．`worker/wrangler.toml` の `FRONTEND_URL`（`https://yryo1005.github.io/mile-stone/`）と `ALLOWED_ORIGINS`（`https://yryo1005.github.io`）は設定済みである．
4. 表示された `https://mile-stone-api.<アカウント>.workers.dev` を `docs/js/config.js` の `PRODUCTION_API` に記入する．
5. GitHub にリポジトリ `mile-stone` を作成し，GitHub Desktop でコミットしてpushする．リポジトリの Settings → Pages で「Deploy from a branch」，ブランチ `main`，フォルダ `/docs` を選択する．
6. `https://yryo1005.github.io/mile-stone/` を開き，API に接続できることを確認する．
7. 公開した画面で管理者のユーザーを作成し，`bash scripts/set_admin.sh <ユーザーID> --remote` で管理者に指定する．

API のプログラム（`worker/src/`）やマイグレーションを変更した場合は，`worker/` で `npm run migrate:remote`（マイグレーションを追加した場合のみ）と `npm run deploy` を実行して再度公開する．
`database_id` を変更するとローカルのD1の保存先のファイル（`worker/.wrangler/state/v3/d1/` の下）も変わり，ローカルのデータが見えなくなるため注意する．
Cloudflare のダッシュボードで Workers をGitHubのリポジトリと連携させると，pushのたびに API も自動でデプロイされる．
無料のアカウントで GitHub Pages を用いる場合，リポジトリは公開となる．
`wrangler.toml` の `database_id` やAPIのURLは公開されても問題ないが，Cloudflare のAPIトークン等をリポジトリに含めてはならない．

## 9. Git管理上の注意

`.tools/`，`node_modules/`，`.wrangler/`，`.venv_*/` は `.gitignore` によりGit管理外である．
開発の記録とAIの作業用のファイル（`.orders/`，`.reports/`，`.logs/`，`.ai/`，`.gitmodules`，`a.pdf`，`CLAUDE.md`，`AGENTS.md`）も公開リポジトリに含めないため Git 管理外としている．
これらは手元のみに存在するため，必要に応じて別の非公開の場所に保存する．
公開リポジトリに含めるのは，`docs/`，`worker/`，`tests/`，`scripts/`，`document.md`，`requirements_web.txt`，`.gitignore`，`.vscode/settings.json`，`.vscode/pdf-style.css` である．
`docs/vendor/` は GitHub Pages で配信するためGit管理に含める．
`worker/.dev.vars` は秘密の情報を含まないためGit管理に含める．Cloudflare のAPIトークン等の秘密の情報を追加する場合は，`.dev.vars` に書かずに `wrangler secret` を用いる．
