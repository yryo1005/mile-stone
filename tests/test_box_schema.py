"""ボックスの構成要素（見出し，本文），時刻の記録，旧形式のデータの移行，PINの変更のテスト（API）．"""

import json
import subprocess

from conftest import NODE_BIN, ROOT, call, link_query, unique_user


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
        dict: ボード．
    """
    return call(api_base, "GET", f"/api/v1/boards/{user}")[1]["board"]


def test_title_and_body_validation(api_base):
    """見出しは必須かつ1行で200文字以内，本文は5000文字以内であり，text は使えない．"""
    user, _ = create(api_base)
    cases = {
        "指定": [{"op": "add_task", "body": "本文のみ"}],
        "1行": [{"op": "add_task", "title": "改行\nあり"}],
        "200文字": [{"op": "add_task", "title": "あ" * 201}],
        "5000文字": [{"op": "add_task", "title": "A", "body": "x" * 5001}],
        "title": [{"op": "add_task", "text": "旧形式"}],
        "必須": [{"op": "add_task", "title": "   "}],
    }
    for word, case in cases.items():
        status, res = ops(api_base, user, case)
        assert status == 400 and word in res["error"], (word, res)
    status, res = ops(api_base, user, [{"op": "add_task", "title": "  前後の空白  ", "body": "**本文**\n- 項目"}])
    assert status == 200
    task = res["board"]["tasks"][0]
    assert task["title"] == "前後の空白" and task["body"] == "**本文**\n- 項目"


def test_match_uses_title_only(api_base):
    """match は見出しのみを検索し，本文の内容には一致しない．"""
    user, _ = create(api_base)
    ops(api_base, user, [{"op": "add_task", "title": "論文", "body": "実験の詳細"}])
    status, res = ops(api_base, user, [{"op": "update", "match": "実験", "done": True}])
    assert status == 400 and res["candidates"] == [{"id": board_of(api_base, user)["tasks"][0]["id"], "title": "論文"}]


def test_append_body(api_base):
    """append_body は本文の末尾に改行して追記し，空の本文にはそのまま設定する．"""
    user, _ = create(api_base)
    ops(api_base, user, [{"op": "add_task", "title": "論文"}])
    assert ops(api_base, user, [{"op": "append_body", "match": "論文", "body": "12/5 開始"}])[0] == 200
    status, res = ops(api_base, user, [{"op": "append_body", "match": "論文", "body": "12/6 第3章"}])
    assert status == 200 and res["summary"] == "本文に追記「論文」"
    assert board_of(api_base, user)["tasks"][0]["body"] == "12/5 開始\n12/6 第3章"
    assert ops(api_base, user, [{"op": "append_body", "match": "論文", "body": ""}])[0] == 400
    assert ops(api_base, user, [{"op": "append_body", "match": "論文", "body": "x" * 5000}])[0] == 400


def test_link_with_title_and_body(api_base):
    """リンクの title，body のパラメータで本文を含むボックスを追加できる．"""
    user, _ = create(api_base)
    url = link_query(api_base, user, {"pin": "1234", "n": "b1", "op": "add_task", "title": "A+B", "body": "1行目\n2行目"})
    status, res = call(api_base, "GET", url.removeprefix(api_base))
    assert status == 200 and res["linkApplied"] == 2
    task = board_of(api_base, user)["tasks"][0]
    assert task["title"] == "A+B" and task["body"] == "1行目\n2行目"


def test_timestamps(api_base):
    """作成日時，更新日時，完了日時がサーバーで記録され，利用者の送信した時刻は用いられない．"""
    user, token = create(api_base)
    _, res = ops(api_base, user, [{"op": "add_task", "title": "A"}, {"op": "add_task", "title": "B"}])
    a = res["board"]["tasks"][0]
    assert isinstance(a["createdAt"], int) and a["updatedAt"] == a["createdAt"] and a["doneAt"] is None

    _, res = ops(api_base, user, [{"op": "move_task", "match": "A", "after_match": "B"}])
    moved = res["board"]["tasks"][1]
    assert moved["updatedAt"] == a["updatedAt"], "移動では更新日時は変わらない"

    _, res = ops(api_base, user, [{"op": "update", "match": "A", "done": True}])
    done = res["board"]["tasks"][1]
    assert done["doneAt"] >= a["createdAt"] and done["updatedAt"] >= a["updatedAt"] and done["createdAt"] == a["createdAt"]

    board = res["board"]
    board["tasks"][1]["createdAt"] = 1
    board["tasks"][1]["done"] = False
    status, saved = call(api_base, "PUT", f"/api/boards/{user}", {"board": board, "version": res["version"]}, token=token)
    assert status == 200
    restored = saved["board"]["tasks"][1]
    assert restored["createdAt"] == a["createdAt"] and restored["doneAt"] is None


def test_board_markdown_includes_body(api_base):
    """?format=md では本文が引用の形式で出力される．"""
    user, _ = create(api_base)
    ops(api_base, user, [{"op": "add_task", "title": "論文", "body": "1行目\n2行目", "milestones": [{"title": "調査", "body": "メモ"}]}])
    import urllib.request

    with urllib.request.urlopen(f"{api_base}/api/v1/boards/{user}?format=md") as r:
        text = r.read().decode()
    assert "> 1行目\n> 2行目" in text and "  > メモ" in text


def test_legacy_board_is_migrated(api_base, run_sql):
    """旧形式（text）で保存されたボードと変更履歴は，読み込みの際に見出しと本文に変換される．"""
    user, _ = create(api_base)
    legacy = {"tasks": [
        {"id": "t1", "text": "修士論文\n第3章を書く", "deadline": "2027-02-10", "done": False, "milestones": [
            {"id": "m1", "text": "予稿 $$\\int f$$", "deadline": "", "done": True},
            {"id": "m2", "text": "", "deadline": "", "done": False},
        ]},
    ]}
    data = json.dumps(legacy, ensure_ascii=False).replace("'", "''")
    run_sql(f"UPDATE boards SET data = '{data}' WHERE user_id = '{user}'; "
            f"UPDATE board_history SET data = '{data}' WHERE user_id = '{user}';")
    board = board_of(api_base, user)
    assert board["schemaVersion"] == 2
    t = board["tasks"][0]
    assert (t["title"], t["body"]) == ("修士論文", "第3章を書く")
    assert [(m["title"], m["body"]) for m in t["milestones"]] == [("予稿", "$$\\int f$$"), ("（無題）", "")]
    assert "text" not in t
    _, item = call(api_base, "GET", f"/api/v1/boards/{user}/history/1")
    assert item["board"]["tasks"][0]["title"] == "修士論文"
    status, res = ops(api_base, user, [{"op": "update", "match": "修士論文", "done": True}])
    assert status == 200 and res["board"]["tasks"][0]["doneAt"] is not None


def test_change_pin(api_base):
    """PINを変更すると，古いPINと古い編集用トークンは無効になり，新しいPINと新しいトークンが有効になる．"""
    user, old_token = create(api_base, pin="1111")
    board = {"tasks": []}
    assert call(api_base, "POST", f"/api/users/{user}/pin", {"pin": "1111", "newPin": "12"})[0] == 400
    status, res = call(api_base, "POST", f"/api/users/{user}/pin", {"pin": "9999", "newPin": "2222"})
    assert status == 401 and res["remaining"] == 4
    status, res = call(api_base, "POST", f"/api/users/{user}/pin", {"pin": "1111", "newPin": "2222"})
    assert status == 200 and len(res["token"]) == 64
    new_token = res["token"]
    assert call(api_base, "PUT", f"/api/boards/{user}", {"board": board, "version": 1}, token=old_token)[0] == 401
    assert call(api_base, "PUT", f"/api/boards/{user}", {"board": board, "version": 1}, token=new_token)[0] == 200
    assert call(api_base, "POST", "/api/auth", {"userId": user, "pin": "1111"})[0] == 401
    assert call(api_base, "POST", "/api/auth", {"userId": user, "pin": "2222"})[0] == 200
    _, res = call(api_base, "POST", "/api/auth", {"userId": user, "pin": "0000"})
    assert res["remaining"] == 4, "PINの変更で失敗回数がリセットされている"


def run_schema_js(code: str):
    """worker/src/schema.js を読み込んだNode.jsでコードを実行し，out() に渡した値を返す．

    Args:
        code (str): 実行するJavaScript．変数 schema が使用できる．

    Returns:
        Any: out() に渡した値．
    """
    script = f"""import * as schema from "{(ROOT / 'worker' / 'src' / 'schema.js').as_uri()}";
const out = (v) => console.log(JSON.stringify(v));
{code}"""
    res = subprocess.run([str(NODE_BIN / "node"), "--input-type=module", "-e", script], capture_output=True, text=True, check=True)
    return json.loads(res.stdout.strip().splitlines()[-1])


def test_migrate_box_rules():
    """旧形式のテキストを見出しと本文に分ける規則．"""
    r = run_schema_js(r"""out([
  schema.migrateBox({id: "a", text: "見出し", deadline: "", done: false}),
  schema.migrateBox({id: "b", text: "見出し\n本文1\n本文2", deadline: "", done: true}),
  schema.migrateBox({id: "c", text: "$$x$$ だけ", deadline: "", done: false}),
  schema.migrateBox({id: "d", text: "あ".repeat(250), deadline: "", done: false}),
  schema.migrateBox({id: "e", title: "新形式", body: "", deadline: "", done: false}),
]);""")
    assert (r[0]["title"], r[0]["body"]) == ("見出し", "")
    assert (r[1]["title"], r[1]["body"]) == ("見出し", "本文1\n本文2")
    assert (r[2]["title"], r[2]["body"]) == ("（無題）", "$$x$$ だけ")
    assert r[3]["title"] == "あ" * 30 + "…" and r[3]["body"] == "あ" * 250
    assert r[4] == {"id": "e", "title": "新形式", "body": "", "deadline": "", "done": False}


def test_stamp_timestamps_rules():
    """時刻の記録の規則（新規，内容の変更，移動のみ，完了と取り消し）．"""
    r = run_schema_js(r"""
const prev = {tasks: [{id: "t", title: "A", body: "", deadline: "", done: false, createdAt: 10, updatedAt: 20, doneAt: null, milestones: []}]};
const same = schema.stampTimestamps(prev, {tasks: [{...prev.tasks[0], createdAt: 1, updatedAt: 2}]}, 100);
const edited = schema.stampTimestamps(prev, {tasks: [{...prev.tasks[0], body: "x"}]}, 100);
const done = schema.stampTimestamps(prev, {tasks: [{...prev.tasks[0], done: true}]}, 100);
const undone = schema.stampTimestamps(done, {tasks: [{...done.tasks[0], done: false}]}, 200);
const added = schema.stampTimestamps(prev, {tasks: [...prev.tasks, {id: "n", title: "N", body: "", deadline: "", done: true, milestones: []}]}, 100);
const pick = (b, i = 0) => [b.tasks[i].createdAt, b.tasks[i].updatedAt, b.tasks[i].doneAt];
out([pick(same), pick(edited), pick(done), pick(undone), pick(added, 1)]);""")
    assert r == [[10, 20, None], [10, 100, None], [10, 100, 100], [10, 200, None], [100, 100, 100]]
