"""生成AI向けのAPI（/api/v1，リンク，変更履歴）のテスト．"""

import json
import re
import urllib.error
import urllib.parse
import urllib.request

from conftest import call, link_query, unique_user


def create(api_base: str, pin: str = "1234") -> tuple[str, str]:
    """ユーザーを作成する．

    Args:
        api_base (str): APIのベースURL．
        pin (str): PIN．

    Returns:
        tuple[str, str]: ユーザーIDと編集用トークン．
    """
    user = unique_user()
    status, body = call(api_base, "POST", "/api/users", {"userId": user, "pin": pin})
    assert status == 201
    return user, body["token"]


def ops(api_base: str, user: str, op_list: list, pin: str = "1234") -> tuple[int, dict]:
    """操作の配列を適用する．

    Args:
        api_base (str): APIのベースURL．
        user (str): ユーザーID．
        op_list (list): 操作の配列．
        pin (str): PIN．

    Returns:
        tuple[int, dict]: HTTPステータスコードとレスポンスの本文．
    """
    return call(api_base, "POST", f"/api/v1/boards/{user}/ops", {"pin": pin, "ops": op_list})


def board_of(api_base: str, user: str) -> dict:
    """ボードを取得する．

    Args:
        api_base (str): APIのベースURL．
        user (str): ユーザーID．

    Returns:
        dict: { board, version, ... }．
    """
    return call(api_base, "GET", f"/api/v1/boards/{user}")[1]


def titles(board: dict) -> list:
    """ボードを「タスクのテキストとマイルストーンのテキストの配列」の配列に変換する．

    Args:
        board (dict): ボード．

    Returns:
        list: [[タスクのテキスト, [マイルストーンのテキスト, ...]], ...]．
    """
    return [[t["title"], [m["title"] for m in t["milestones"]]] for t in board["tasks"]]


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """リダイレクトを追わない urllib のハンドラ．"""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        """リダイレクトを追わずに None を返す．"""
        return None


def open_link(url: str, html: bool) -> tuple[int, dict, str]:
    """リンクを開く．

    Args:
        url (str): リンクのURL．
        html (bool): ブラウザとして開く（Accept: text/html を送る）か．

    Returns:
        tuple[int, dict, str]: HTTPステータスコード，JSONの本文（リダイレクトの場合は空），Location ヘッダー．
    """
    headers = {"Accept": "text/html"} if html else {}
    opener = urllib.request.build_opener(NoRedirect)
    try:
        with opener.open(urllib.request.Request(url, headers=headers)) as res:
            return res.status, json.loads(res.read() or b"{}"), res.headers.get("Location", "")
    except urllib.error.HTTPError as e:
        body = e.read()
        return e.code, (json.loads(body) if body and not html else {}), e.headers.get("Location", "")


def link(api_base: str, user: str, pin: str = "1234", **params) -> str:
    """リンクのURLを組み立てる．

    Args:
        api_base (str): APIのベースURL．
        user (str): ユーザーID．
        pin (str): PIN．
        **params: クエリパラメータ．

    Returns:
        str: リンクのURL．
    """
    return link_query(api_base, user, {"pin": pin, **params})


def test_ops_all_operations(api_base):
    """各操作（追加，更新，移動，削除）が意図した位置と内容で適用される．"""
    user, _ = create(api_base)
    status, res = ops(api_base, user, [
        {"op": "add_task", "title": "論文", "deadline": "2027-02-01", "milestones": [{"title": "調査"}, {"title": "執筆"}]},
        {"op": "add_task", "title": "発表", "position": "first"},
        {"op": "add_milestone", "task_match": "論文", "title": "実験 $x^2$", "after_match": "調査", "deadline": "2027-01-10"},
        {"op": "update", "match": "調査", "done": True},
        {"op": "add_task", "title": "英語"},
    ])
    assert status == 200, res
    assert [r["op"] for r in res["results"]] == ["add_task", "add_task", "add_milestone", "update", "add_task"]
    assert titles(res["board"]) == [["発表", []], ["論文", ["調査", "実験 $x^2$", "執筆"]], ["英語", []]]
    assert res["board"]["tasks"][1]["milestones"][0]["done"] is True
    assert res["prevVersion"] == 1 and res["version"] == 2

    paper_id = res["board"]["tasks"][1]["id"]
    status, res = ops(api_base, user, [
        {"op": "move_task", "id": paper_id, "position": "first"},
        {"op": "move_milestone", "match": "執筆", "position": "first"},
        {"op": "move_task", "match": "発表", "after_match": "英語"},
        {"op": "delete", "match": "実験"},
        {"op": "update", "match": "英語", "title": "TOEIC", "deadline": ""},
    ])
    assert status == 200, res
    assert titles(res["board"]) == [["論文", ["執筆", "調査"]], ["TOEIC", []], ["発表", []]]


def test_ops_are_atomic(api_base):
    """途中の操作が失敗した場合，それ以前の操作も含めて何も保存されない．"""
    user, _ = create(api_base)
    status, res = ops(api_base, user, [{"op": "add_task", "title": "A"}, {"op": "update", "match": "存在しない", "done": True}])
    assert status == 400 and "ops[1]" in res["error"]
    got = board_of(api_base, user)
    assert got["board"]["tasks"] == [] and got["version"] == 1


def test_ops_ambiguous_match_returns_candidates(api_base):
    """テキストが複数のボックスに一致する場合はエラーとなり，候補が返る．"""
    user, _ = create(api_base)
    ops(api_base, user, [{"op": "add_task", "title": "実験A"}, {"op": "add_task", "title": "実験B"}])
    status, res = ops(api_base, user, [{"op": "update", "match": "実験", "done": True}])
    assert status == 400 and "複数" in res["error"]
    assert sorted(c["title"] for c in res["candidates"]) == ["実験A", "実験B"]
    status, _ = ops(api_base, user, [{"op": "update", "match": "実験A", "done": True}])
    assert status == 200


def test_ops_validation_errors(api_base):
    """不正な操作（不明な操作，締め切りの形式，text の欠落，多すぎる操作）は拒否される．"""
    user, _ = create(api_base)
    cases = [
        [{"op": "explode"}],
        [{"op": "add_task", "title": "A", "deadline": "2027/01/01"}],
        [{"op": "add_task"}],
        [{"op": "update", "match": "A"}],
        [{"op": "add_task", "title": "x"}] * 101,
        [],
    ]
    for case in cases:
        status, res = ops(api_base, user, case)
        assert status == 400, (case[:1], res)


def test_ops_require_pin(api_base):
    """PINが無い場合や誤っている場合は編集できない．"""
    user, _ = create(api_base, pin="1234")
    status, _ = call(api_base, "POST", f"/api/v1/boards/{user}/ops", {"ops": [{"op": "add_task", "title": "A"}]})
    assert status == 401
    status, res = ops(api_base, user, [{"op": "add_task", "title": "A"}], pin="9999")
    assert status == 401 and res["remaining"] == 4


def test_board_markdown(api_base):
    """?format=md でIDと完了の状態を含むMarkdownが返る．"""
    user, _ = create(api_base)
    _, res = ops(api_base, user, [{"op": "add_task", "title": "論文", "deadline": "2027-02-01", "milestones": [{"title": "調査", "done": True}]}])
    req = urllib.request.Request(f"{api_base}/api/v1/boards/{user}?format=md")
    with urllib.request.urlopen(req) as r:
        text = r.read().decode()
        assert r.headers["Content-Type"].startswith("text/markdown")
    task_id = res["board"]["tasks"][0]["id"]
    assert f"## [ ] 論文（締切 2027-02-01） `{task_id}`" in text
    assert "- [x] 調査" in text


def test_help_text_and_examples(api_base):
    """説明文に現在のボードとリンクの書式が含まれ，例のリンクのエンコードが正しい．"""
    user, _ = create(api_base)
    ops(api_base, user, [{"op": "add_task", "title": "論文"}])
    with urllib.request.urlopen(f"{api_base}/api/v1/help?u={user}") as r:
        text = r.read().decode()
    assert f"{api_base}/l?u={user}&pin={{PIN}}" in text
    assert "論文" in text and "add_milestone" in text
    examples = re.findall(r"`(http[^`]*op=[^`]*)`", text)
    decoded = [urllib.parse.parse_qs(urllib.parse.urlsplit(e).query) for e in examples]
    assert {"学会発表", "予稿"} <= {v for d in decoded for k in ("title", "match") for v in d.get(k, [])}


def test_put_replace_board(api_base):
    """ボード全体を置き換えられ，欠けたIDや値は補われ，削除されたボックスの数が返る．"""
    user, _ = create(api_base)
    ops(api_base, user, [{"op": "add_task", "title": "A", "milestones": [{"title": "a1"}]}, {"op": "add_task", "title": "B"}])
    status, res = call(api_base, "PUT", f"/api/v1/boards/{user}", {"pin": "1234", "board": {"tasks": [{"title": "C", "milestones": [{"title": "c1"}]}]}})
    assert status == 200, res
    assert res["removed"] == 3
    task = res["board"]["tasks"][0]
    assert task["id"].startswith("t_") and task["deadline"] == "" and task["done"] is False
    assert titles(board_of(api_base, user)["board"]) == [["C", ["c1"]]]
    status, _ = call(api_base, "PUT", f"/api/v1/boards/{user}", {"pin": "1234", "board": {"tasks": [{"title": 1}]}})
    assert status == 400


def test_history_and_restore(api_base):
    """変更ごとに履歴が記録され，過去の版に戻せる．戻した結果も履歴に残る．"""
    user, _ = create(api_base)
    ops(api_base, user, [{"op": "add_task", "title": "A"}])
    ops(api_base, user, [{"op": "add_task", "title": "B"}])
    _, res = call(api_base, "GET", f"/api/v1/boards/{user}/history")
    assert [(h["version"], h["source"]) for h in res["history"]] == [(3, "api"), (2, "api"), (1, "init")]
    assert "タスク追加「B」" in res["history"][0]["summary"]

    _, item = call(api_base, "GET", f"/api/v1/boards/{user}/history/2")
    assert titles(item["board"]) == [["A", []]]
    status, res = call(api_base, "POST", f"/api/v1/boards/{user}/restore", {"pin": "1234", "version": 2})
    assert status == 200 and res["version"] == 4
    assert titles(board_of(api_base, user)["board"]) == [["A", []]]
    _, res = call(api_base, "GET", f"/api/v1/boards/{user}/history")
    assert res["history"][0]["source"] == "restore" and res["history"][0]["summary"] == "v2 に戻す"
    assert call(api_base, "POST", f"/api/v1/boards/{user}/restore", {"pin": "1234", "version": 99})[0] == 404
    assert call(api_base, "POST", f"/api/v1/boards/{user}/restore", {"version": 2})[0] == 401


def test_history_keeps_latest_50(api_base):
    """変更履歴はユーザーごとに直近50件のみ保持される．"""
    user, _ = create(api_base)
    for i in range(55):
        ops(api_base, user, [{"op": "add_task", "title": f"T{i}"}])
    _, res = call(api_base, "GET", f"/api/v1/boards/{user}/history")
    versions = [h["version"] for h in res["history"]]
    assert len(versions) == 50 and versions[0] == 56 and versions[-1] == 7


def test_ui_saves_are_coalesced(api_base):
    """画面からの連続した保存は1件の履歴にまとめられる．"""
    user, token = create(api_base)
    for v, text in [(1, "A"), (2, "B")]:
        board = {"tasks": [{"id": "t1", "title": text, "deadline": "", "done": False, "milestones": []}]}
        assert call(api_base, "PUT", f"/api/boards/{user}", {"board": board, "version": v}, token=token)[0] == 200
    _, res = call(api_base, "GET", f"/api/v1/boards/{user}/history")
    assert [(h["version"], h["source"]) for h in res["history"]] == [(3, "ui"), (1, "init")]


def test_link_json_and_duplicate(api_base):
    """リンクで操作が適用され，同じ n のリンクは2回目以降は適用されない．"""
    user, _ = create(api_base)
    url = link(api_base, user, n="abc123", op="add_task", title="英語 $x+y$ & 数学", deadline="2027-01-01")
    status, res, _ = open_link(url, html=False)
    assert status == 200 and res["linkApplied"] == 2 and res["prev"] == 1
    status, res, _ = open_link(url, html=False)
    assert status == 200 and res["linkDuplicate"] == 2
    got = board_of(api_base, user)
    assert titles(got["board"]) == [["英語 $x+y$ & 数学", []]] and got["version"] == 2
    _, hist = call(api_base, "GET", f"/api/v1/boards/{user}/history")
    assert hist["history"][0]["source"] == "link"


def test_link_batch_ops(api_base):
    """ops パラメータで複数の操作を1つのリンクにまとめられる．"""
    user, _ = create(api_base)
    batch = [{"op": "add_task", "title": "論文", "milestones": [{"title": "調査"}]}, {"op": "update", "match": "調査", "done": True}]
    status, res, _ = open_link(link(api_base, user, n="b1", ops=json.dumps(batch, ensure_ascii=False)), html=False)
    assert status == 200, res
    board = board_of(api_base, user)["board"]
    assert titles(board) == [["論文", ["調査"]]] and board["tasks"][0]["milestones"][0]["done"] is True


def test_link_errors(api_base):
    """PINの誤り，操作の誤り，ops の不正なJSONはエラーとなり，ボードは変更されない．"""
    user, _ = create(api_base, pin="1234")
    status, res, _ = open_link(link(api_base, user, pin="0000", op="add_task", title="A"), html=False)
    assert status == 401 and res["remaining"] == 4
    status, res, _ = open_link(link(api_base, user, op="update", match="なし", done="true"), html=False)
    assert status == 400 and "なし" in res["linkError"]
    status, res, _ = open_link(link(api_base, user, ops="[{bad"), html=False)
    assert status == 400 and "JSON" in res["linkError"]
    status, res, _ = open_link(link(api_base, user, n="bad nonce!", op="add_task", title="A"), html=False)
    assert status == 400
    assert board_of(api_base, user)["version"] == 1


def test_link_redirects_browser(api_base, web_base):
    """ブラウザで開いた場合は画面へリダイレクトし，結果と編集用トークンをフラグメントで渡す．"""
    user, _ = create(api_base)
    status, _, location = open_link(link(api_base, user, n="r1", op="add_task", title="A"), html=True)
    assert status == 303
    parts = urllib.parse.urlsplit(location)
    assert location.startswith(f"{web_base}/?")
    assert urllib.parse.parse_qs(parts.query)["u"] == [user]
    frag = urllib.parse.parse_qs(parts.fragment)
    assert frag["linkApplied"] == ["2"] and frag["prev"] == ["1"] and len(frag["token"][0]) == 64
    status, _, location = open_link(link(api_base, user, pin="0000", op="add_task", title="A"), html=True)
    assert status == 303 and "linkError=" in location and "token" not in location


def fetch_text(url: str) -> tuple[int, str, dict]:
    """URLを取得し，本文とヘッダーを返す（エラーの場合も本文を読む）．

    Args:
        url (str): URL．

    Returns:
        tuple[int, str, dict]: HTTPステータスコード，本文，ヘッダー．
    """
    try:
        with urllib.request.urlopen(url) as r:
            return r.status, r.read().decode(), dict(r.headers)
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode(), dict(e.headers)


def test_ai_text_endpoints(api_base):
    """AI向けの短いURL（/help/<ID>，/md/<ID>）は text/plain で保存の禁止を指定し，件数の要約を含む．"""
    user, _ = create(api_base)
    ops(api_base, user, [{"op": "add_task", "title": "論文", "milestones": [{"title": "調査"}]}, {"op": "add_task", "title": "発表", "done": True}])
    for path in (f"/help/{user}", f"/md/{user}", f"/md/{user}.md", f"/help/{user.upper()}"):
        status, text, headers = fetch_text(api_base + path)
        assert status == 200, path
        assert headers["Content-Type"] == "text/plain; charset=utf-8" and headers["Cache-Control"] == "no-store"
        assert "タスク 2 件（未完了 1 件，完了 1 件），マイルストーン 1 件" in text and "論文" in text
    _, help_text, _ = fetch_text(f"{api_base}/help/{user}")
    assert "推測" in help_text and f"{api_base}/md/{user}" in help_text and "version 2" in help_text
    _, md, _ = fetch_text(f"{api_base}/md/{user}")
    assert md.startswith(f"# {user} のボード（version 2）")


def test_ai_text_unknown_user(api_base):
    """存在しないユーザーの場合は 404 で，推測しないよう促すテキストを返す．"""
    for path in ("/help/", "/md/"):
        status, text, headers = fetch_text(f"{api_base}{path}{unique_user()}")
        assert status == 404 and "推測せず" in text and headers["Content-Type"].startswith("text/plain")


def test_json_responses_are_not_cached(api_base):
    """JSON の応答にも保存の禁止が指定される．"""
    user, _ = create(api_base)
    _, _, headers = fetch_text(f"{api_base}/api/v1/boards/{user}")
    assert headers["Cache-Control"] == "no-store"
