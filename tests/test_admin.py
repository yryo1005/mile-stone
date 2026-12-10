"""管理者によるユーザーの削除のテスト（API と画面）．"""

import pytest
from playwright.sync_api import expect, sync_playwright

from conftest import call, unique_user
from test_frontend import open_menu, open_user, unlock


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


@pytest.fixture
def admin(api_base, make_admin):
    """管理者のユーザーを作成する．

    Returns:
        tuple[str, str]: 管理者のユーザーIDと編集用トークン．
    """
    user, token = create(api_base, pin="3333")
    make_admin(user)
    return user, token


def test_users_list_shows_admin(api_base, admin):
    """ユーザーの一覧に管理者か否かが含まれる．"""
    admin_id, _ = admin
    _, body = call(api_base, "GET", "/api/users")
    flags = {u["userId"]: u["isAdmin"] for u in body["users"]}
    assert flags[admin_id] is True
    assert all(isinstance(v, bool) for v in flags.values())


def test_admin_deletes_user(api_base, admin):
    """管理者はユーザーを削除でき，ボード，変更履歴，トークンも削除される．同じIDで再び作成できる．"""
    _, admin_token = admin
    user, user_token = create(api_base)
    call(api_base, "POST", f"/api/v1/boards/{user}/ops", {"pin": "1234", "ops": [{"op": "add_task", "title": "A"}]})
    status, body = call(api_base, "DELETE", f"/api/admin/users/{user}", token=admin_token)
    assert status == 200 and body["deleted"] == user
    _, users = call(api_base, "GET", "/api/users")
    assert user not in [u["userId"] for u in users["users"]]
    assert call(api_base, "GET", f"/api/v1/boards/{user}")[0] == 404
    assert call(api_base, "GET", f"/api/v1/boards/{user}/history")[1]["history"] == []
    board = {"tasks": []}
    assert call(api_base, "PUT", f"/api/boards/{user}", {"board": board, "version": 2}, token=user_token)[0] == 401
    assert call(api_base, "POST", "/api/users", {"userId": user, "pin": "5555"})[0] == 201


def test_admin_delete_with_pin(api_base, admin):
    """管理者のIDとPINを本文で渡しても削除できる．誤ったPINでは削除できない．"""
    admin_id, _ = admin
    user, _ = create(api_base)
    assert call(api_base, "DELETE", f"/api/admin/users/{user}", {"adminId": admin_id, "pin": "0000"})[0] == 401
    status, body = call(api_base, "DELETE", f"/api/admin/users/{user}", {"adminId": admin_id, "pin": "3333"})
    assert status == 200 and body["by"] == admin_id


def test_non_admin_cannot_delete(api_base):
    """管理者でないユーザーや未認証の場合は削除できない．"""
    user, token = create(api_base)
    other, _ = create(api_base)
    assert call(api_base, "DELETE", f"/api/admin/users/{other}", token=token)[0] == 403
    assert call(api_base, "DELETE", f"/api/admin/users/{other}", {"adminId": user, "pin": "1234"})[0] == 403
    assert call(api_base, "DELETE", f"/api/admin/users/{other}")[0] == 401
    assert call(api_base, "GET", f"/api/v1/boards/{other}")[0] == 200


def test_admin_cannot_be_deleted(api_base, admin, make_admin):
    """管理者（自分自身を含む）は削除できない．存在しないユーザーは 404 となる．"""
    admin_id, admin_token = admin
    assert call(api_base, "DELETE", f"/api/admin/users/{admin_id}", token=admin_token)[0] == 403
    other_admin, _ = create(api_base)
    make_admin(other_admin)
    assert call(api_base, "DELETE", f"/api/admin/users/{other_admin}", token=admin_token)[0] == 403
    assert call(api_base, "DELETE", f"/api/admin/users/{unique_user()}", token=admin_token)[0] == 404


@pytest.fixture(scope="module")
def browser():
    """Chromium（ヘッドレス）を起動する．

    Yields:
        playwright.sync_api.Browser: ブラウザ．
    """
    with sync_playwright() as p:
        b = p.chromium.launch()
        yield b
        b.close()


@pytest.fixture
def page(browser):
    """ダウンロードを許可した新しいブラウザの文脈でページを開く．

    Yields:
        Page: ページ．ページ内のJavaScriptのエラーはテストの失敗とする．
    """
    ctx = browser.new_context(viewport={"width": 1400, "height": 900}, accept_downloads=True)
    pg = ctx.new_page()
    errors = []
    pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.on("dialog", lambda d: d.accept())
    yield pg
    ctx.close()
    assert errors == []


def test_admin_dialog_deletes_user_with_backup(page, api_base, web_base, admin):
    """管理者は管理のダイアログからユーザーを削除でき，削除の前にボードのJSONが保存される．"""
    admin_id, _ = admin
    user, _ = create(api_base)
    call(api_base, "POST", f"/api/v1/boards/{user}/ops", {"pin": "1234", "ops": [{"op": "add_task", "title": "残す内容"}]})
    open_user(page, web_base, api_base, admin_id)
    expect(page.locator("#admin-btn")).to_be_hidden()
    unlock(page, pin="3333")
    open_menu(page)
    page.click("#admin-btn")
    row = page.locator(f"#admin-users tr[data-user-id='{user}']")
    expect(page.locator(f"#admin-users tr[data-user-id='{admin_id}'] button")).to_be_disabled()
    with page.expect_download() as dl:
        row.locator("button").click()
    backup = dl.value
    assert backup.suggested_filename == f"mile-stone_{user}_backup.json"
    with open(backup.path(), encoding="utf-8") as f:
        assert "残す内容" in f.read()
    expect(row).to_have_count(0)
    expect(page.locator("#banner")).to_contain_text("削除しました")
    assert call(api_base, "GET", f"/api/v1/boards/{user}")[0] == 404


def test_admin_button_hidden_for_normal_user(page, api_base, web_base):
    """管理者でないユーザーには，編集中でも管理のボタンが表示されない．"""
    user, _ = create(api_base)
    open_user(page, web_base, api_base, user)
    unlock(page)
    open_menu(page)
    expect(page.locator("#pin-change-btn")).to_be_visible()
    expect(page.locator("#admin-btn")).to_be_hidden()
