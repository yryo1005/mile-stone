"""リンクの有効期限（作成時点の版 base による失効，適用済みのリンクの記録の永久保持）とユーザーIDの小文字統一のテスト．"""

import urllib.request

from playwright.sync_api import expect

from conftest import call, link_query, unique_user
from test_api_v1 import open_link
from test_frontend import browser, open_user, page  # noqa: F401

DAY_MS = 24 * 60 * 60 * 1000


def create(api_base: str, user: str | None = None, pin: str = "1234") -> tuple[str, str]:
    """ユーザーを作成する．

    Args:
        api_base (str): APIのベースURL．
        user (str | None): ユーザーID．None の場合は重複しないIDを生成する．
        pin (str): PIN．

    Returns:
        tuple[str, str]: 作成されたユーザーID（小文字に変換された値）と編集用トークン．
    """
    status, body = call(api_base, "POST", "/api/users", {"userId": user or unique_user(), "pin": pin})
    assert status == 201, body
    return body["userId"], body["token"]


def add(api_base: str, user: str, title: str) -> int:
    """APIでタスクを追加する．

    Args:
        api_base (str): APIのベースURL．
        user (str): ユーザーID．
        title (str): 見出し．

    Returns:
        int: 保存後のバージョン．
    """
    status, res = call(api_base, "POST", f"/api/v1/boards/{user}/ops", {"pin": "1234", "ops": [{"op": "add_task", "title": title}]})
    assert status == 200
    return res["version"]


def age_history(run_sql, user: str, days: float) -> None:
    """ユーザーの変更履歴の作成時刻を指定した日数だけ過去にする．

    Args:
        run_sql (Callable[[str], None]): テスト用のD1でSQLを実行する関数．
        user (str): ユーザーID．
        days (float): 過去にずらす日数．
    """
    run_sql(f"UPDATE board_history SET created_at = created_at - {int(days * DAY_MS)} WHERE user_id = '{user}'")


def titles(api_base: str, user: str) -> list[str]:
    """タスクの見出しの一覧を取得する．

    Args:
        api_base (str): APIのベースURL．
        user (str): ユーザーID．

    Returns:
        list[str]: 見出しの一覧．
    """
    return [t["title"] for t in call(api_base, "GET", f"/api/boards/{user}")[1]["board"]["tasks"]]


def test_link_requires_valid_base(api_base):
    """base の無いリンク，不正な base，存在しない版の base は拒否される．"""
    user, _ = create(api_base)
    for base, word in [(None, "base"), ("abc", "正の整数"), ("0", "正の整数"), ("99", "存在しない")]:
        status, res, _ = open_link(link_query(api_base, user, {"pin": "1234", "op": "add_task", "title": "A", "base": base}), html=False)
        assert status == 400 and word in res["linkError"], (base, res)
    assert titles(api_base, user) == []


def test_link_expires_after_seven_days(api_base, run_sql):
    """base の版の保存から7日以内のリンクは適用され，7日を過ぎたリンクは 410 で拒否される．"""
    user, _ = create(api_base)
    base = add(api_base, user, "A")
    age_history(run_sql, user, 6)
    status, res, _ = open_link(link_query(api_base, user, {"pin": "1234", "n": "e1", "op": "add_task", "title": "B", "base": base}), html=False)
    assert status == 200, res
    age_history(run_sql, user, 2)
    status, res, _ = open_link(link_query(api_base, user, {"pin": "1234", "n": "e2", "op": "add_task", "title": "C", "base": base}), html=False)
    assert status == 410 and res["linkExpired"] == 1 and "古い" in res["linkError"]
    assert titles(api_base, user) == ["A", "B"]
    status, res, _ = open_link(link_query(api_base, user, {"pin": "1234", "n": "e3", "op": "add_task", "title": "C"}), html=False)
    assert status == 200, "最新の版を base とするリンクは適用される"


def test_link_base_outside_history_is_expired(api_base, run_sql):
    """base の版が変更履歴（直近50件）から外れている場合は期限切れとして扱う．"""
    user, _ = create(api_base)
    add(api_base, user, "A")
    run_sql(f"DELETE FROM board_history WHERE user_id = '{user}' AND version = 1")
    status, res, _ = open_link(link_query(api_base, user, {"pin": "1234", "op": "add_task", "title": "B", "base": 1}), html=False)
    assert status == 410 and res["linkExpired"] == 1


def test_link_base_in_coalesced_ui_saves(api_base):
    """画面からの連続した保存で変更履歴にまとめられた途中の版も base として受け付ける．"""
    user, token = create(api_base)
    board = {"tasks": [{"id": "t1", "title": "A", "deadline": "", "done": False, "milestones": []}]}
    assert call(api_base, "PUT", f"/api/boards/{user}", {"board": board, "version": 1}, token=token)[0] == 200
    board["tasks"][0]["title"] = "A2"
    assert call(api_base, "PUT", f"/api/boards/{user}", {"board": board, "version": 2}, token=token)[0] == 200
    _, history = call(api_base, "GET", f"/api/v1/boards/{user}/history")
    assert 2 not in [h["version"] for h in history["history"]], "版2は版3の記録にまとめられている"
    status, res, _ = open_link(link_query(api_base, user, {"pin": "1234", "op": "add_task", "title": "B", "base": 2}), html=False)
    assert status == 200, res


def test_applied_link_is_never_reapplied(api_base, run_sql):
    """適用済みのリンクの記録は古くなっても削除されず，期限切れより先に「適用済み」と判定される．"""
    user, _ = create(api_base)
    base = 1
    url = link_query(api_base, user, {"pin": "1234", "n": "keep1", "op": "add_task", "title": "A", "base": base})
    assert open_link(url, html=False)[0] == 200
    run_sql(f"UPDATE applied_links SET created_at = 1 WHERE user_id = '{user}'")
    assert open_link(link_query(api_base, user, {"pin": "1234", "n": "other", "op": "add_task", "title": "B"}), html=False)[0] == 200
    age_history(run_sql, user, 365)
    status, res, _ = open_link(url, html=False)
    assert status == 200 and res["linkDuplicate"] == 2
    assert titles(api_base, user) == ["A", "B"]


def test_help_embeds_base(api_base):
    """説明文のリンクの雛形には現在の版が base として埋め込まれ，ユーザーの指定が無い場合は {VERSION} となる．"""
    user, _ = create(api_base)
    version = add(api_base, user, "A")
    with urllib.request.urlopen(f"{api_base}/api/v1/help?u={user}") as r:
        text = r.read().decode()
    assert f"/l?u={user}&pin={{PIN}}&base={version}" in text and "7日" in text
    with urllib.request.urlopen(f"{api_base}/api/v1/help") as r:
        assert "&base={VERSION}" in r.read().decode()


def test_expired_link_shows_error_in_browser(page, api_base, web_base, run_sql):
    """ブラウザで期限切れのリンクを開くと，画面に理由が表示され，ボードは変更されない．"""
    user, _ = create(api_base)
    add(api_base, user, "A")
    age_history(run_sql, user, 8)
    page.goto(link_query(api_base, user, {"pin": "1234", "n": "old1", "op": "add_task", "title": "B", "base": 2}))
    expect(page.locator("#banner")).to_contain_text("古いため適用しませんでした")
    assert titles(api_base, user) == ["A"]


def test_user_id_is_lowercased(api_base):
    """ユーザーIDの大文字は小文字に変換され，大文字と小文字の違いのみのIDは重複として拒否される．"""
    raw = "Mix" + unique_user().upper()
    user, _ = create(api_base, raw)
    assert user == raw.lower()
    assert call(api_base, "POST", "/api/users", {"userId": raw.lower(), "pin": "1111"})[0] == 409
    status, res = call(api_base, "POST", "/api/auth", {"userId": raw, "pin": "1234"})
    assert status == 200 and res["userId"] == user
    assert call(api_base, "GET", f"/api/boards/{raw}")[0] == 200
    status, res, _ = open_link(link_query(api_base, raw, {"pin": "1234", "op": "add_task", "title": "A", "base": 1}), html=False)
    assert status == 200 and titles(api_base, user) == ["A"]
    _, listed = call(api_base, "GET", "/api/users")
    ids = [u["userId"] for u in listed["users"]]
    assert user in ids and raw not in ids


def test_reserved_user_ids(api_base):
    """予約されたユーザーID（大文字を含む場合も）は作成できない．"""
    for raw in ["admin", "Admin", "API", "help", "mile-stone"]:
        status, res = call(api_base, "POST", "/api/users", {"userId": raw, "pin": "1234"})
        assert status == 400 and "予約" in res["error"], raw


def test_uppercase_url_opens_lowercase_board(page, api_base, web_base):
    """URLのユーザーIDが大文字を含む場合も，小文字のユーザーのボードを表示する．"""
    user, _ = create(api_base)
    add(api_base, user, "見出しA")
    open_user(page, web_base, api_base, user.upper())
    expect(page.locator(".task-box .title")).to_have_text("見出しA")
    expect(page.locator("#user-select")).to_have_value(user)


def test_new_user_dialog_lowercases(page, api_base, web_base):
    """画面からのユーザーの作成では，入力した大文字が小文字に変換される．"""
    raw = "New" + unique_user()
    open_user(page, web_base, api_base)
    page.click("#new-user-btn")
    page.fill("#user-dialog [name=userId]", raw)
    page.fill("#user-dialog [name=pin]", "1234")
    page.fill("#user-dialog [name=pin2]", "1234")
    page.click("#user-dialog button[type=submit]")
    expect(page.locator("#user-select")).to_have_value(raw.lower())
    assert call(api_base, "GET", f"/api/boards/{raw.lower()}")[0] == 200
