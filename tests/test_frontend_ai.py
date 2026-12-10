"""生成AI向けの機能（リンク，変更履歴，自動反映，説明文）の画面のテスト．"""


import re

import pytest
from playwright.sync_api import expect, sync_playwright

from conftest import call, link_query, unique_user
from test_frontend import column_texts, open_menu, open_user, unlock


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
    """クリップボードの読み書きを許可した新しいブラウザの文脈でページを開く．

    Yields:
        Page: ページ．ページ内のJavaScriptのエラーはテストの失敗とする．
    """
    ctx = browser.new_context(viewport={"width": 1400, "height": 900}, permissions=["clipboard-read", "clipboard-write"])
    pg = ctx.new_page()
    errors = []
    pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.on("dialog", lambda d: d.accept())
    yield pg
    ctx.close()
    assert errors == []


def create_with_tasks(api_base: str, texts: list[str], pin: str = "1234") -> str:
    """ユーザーを作成し，タスクを追加する．

    Args:
        api_base (str): APIのURL．
        texts (list[str]): 追加するタスクのテキスト．
        pin (str): PIN．

    Returns:
        str: ユーザーID．
    """
    user = unique_user()
    call(api_base, "POST", "/api/users", {"userId": user, "pin": pin})
    if texts:
        status, _ = call(api_base, "POST", f"/api/v1/boards/{user}/ops", {"pin": pin, "ops": [{"op": "add_task", "title": t} for t in texts]})
        assert status == 200
    return user


def link_url(api_base: str, user: str, **params) -> str:
    """リンクのURLを組み立てる．

    Args:
        api_base (str): APIのURL．
        user (str): ユーザーID．
        **params: クエリパラメータ（pin を含む）．

    Returns:
        str: URL．
    """
    return link_query(api_base, user, params)


def test_link_click_applies_and_undo(page, api_base, web_base):
    """リンクを開くと反映されてボードの画面に移動し，「元に戻す」で反映前に戻せる．"""
    user = create_with_tasks(api_base, ["A", "B"])
    page.goto(link_url(api_base, user, pin="1234", n="x1", op="add_task", title="AIが追加", position="first"))
    expect(page.locator("#banner")).to_contain_text("反映しました")
    expect(page.locator("#banner")).to_contain_text("AIが追加")
    assert page.url.startswith(f"{web_base}/?") and page.url.endswith(f"u={user}")
    assert column_texts(page, "undone") == ["AIが追加", "A", "B"]
    expect(page.locator("#lock-btn")).to_contain_text("編集中")

    page.click("#banner-undo")
    expect(page.locator("#banner")).to_contain_text("戻しました")
    assert column_texts(page, "undone") == ["A", "B"]
    _, got = call(api_base, "GET", f"/api/v1/boards/{user}")
    assert [t["title"] for t in got["board"]["tasks"]] == ["A", "B"]


def test_link_error_and_duplicate_banner(page, api_base):
    """誤ったリンクではエラーが，反映済みのリンクでは既に反映済みであることが表示される．"""
    user = create_with_tasks(api_base, ["A"])
    page.goto(link_url(api_base, user, pin="1234", op="update", match="なし", done="true"))
    expect(page.locator("#banner.error")).to_contain_text("反映できませんでした")
    url = link_url(api_base, user, pin="1234", n="dup1", op="update", match="A", done="true")
    page.goto(url)
    expect(page.locator("#banner.ok")).to_be_visible()
    page.goto(url)
    expect(page.locator("#banner.info")).to_contain_text("既に反映済み")


def test_history_dialog_restore(page, api_base, web_base):
    """変更履歴のダイアログで過去の版をプレビューし，その版に戻せる．"""
    user = create_with_tasks(api_base, ["A"])
    call(api_base, "POST", f"/api/v1/boards/{user}/ops", {"pin": "1234", "ops": [{"op": "add_task", "title": "B"}]})
    open_user(page, web_base, api_base, user)
    unlock(page)
    page.click("#history-btn")
    items = page.locator("#history-list li")
    expect(items).to_have_count(3)
    expect(items.nth(0)).to_contain_text("現在")
    items.nth(1).locator(".history-label").click()
    expect(page.locator("#history-preview .task-box")).to_have_count(1)
    items.nth(1).locator(".restore").click()
    expect(page.locator("#history-dialog")).not_to_be_visible()
    assert column_texts(page, "undone") == ["A"]
    _, got = call(api_base, "GET", f"/api/v1/boards/{user}")
    assert [t["title"] for t in got["board"]["tasks"]] == ["A"]


def test_history_restore_disabled_without_pin(page, api_base, web_base):
    """PINを入力していない場合，変更履歴は閲覧できるが戻すボタンは無効である．"""
    user = create_with_tasks(api_base, ["A"])
    open_user(page, web_base, api_base, user)
    page.click("#history-btn")
    expect(page.locator("#history-list li")).to_have_count(2)
    expect(page.locator("#history-list li .restore").nth(1)).to_be_disabled()
    expect(page.locator("#history-dialog .error")).to_contain_text("PIN")


def test_open_page_reflects_api_changes(page, api_base, web_base):
    """画面を開いたままAPIで変更すると，画面に自動で反映される．"""
    user = create_with_tasks(api_base, ["A"])
    open_user(page, web_base, api_base, user)
    expect(page.locator(".task-box")).to_have_count(1)
    call(api_base, "POST", f"/api/v1/boards/{user}/ops", {"pin": "1234", "ops": [{"op": "add_task", "title": "B"}]})
    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    expect(page.locator(".task-box")).to_have_count(2)
    expect(page.locator("#save-status")).to_contain_text("最新の内容")


def test_ai_dialog_inserts_pin(page, api_base, web_base):
    """AIへの説明文にボードとリンクの書式が含まれ，入力したPINが埋め込まれてコピーされる．"""
    user = create_with_tasks(api_base, ["論文"])
    open_user(page, web_base, api_base, user)
    page.click("#ai-btn")
    text = page.locator("#ai-text")
    page.wait_for_function("document.getElementById('ai-text').value.includes('{PIN}')")
    assert "論文" in text.input_value()
    page.fill("#ai-pin", "1234")
    value = text.input_value()
    assert "{PIN}" not in value and f"/l?u={user}&pin=1234" in value
    page.click("#ai-copy")
    expect(page.locator("#ai-copy")).to_have_text("コピーしました")
    assert page.evaluate("navigator.clipboard.readText()") == value


def test_ai_dialog_short_request(page, api_base, web_base):
    """短い依頼文に説明文のURLとPINが含まれてコピーされ，ローカル環境ではその旨が表示される．"""
    user = create_with_tasks(api_base, ["論文"])
    open_user(page, web_base, api_base, user)
    page.click("#ai-btn")
    short = page.locator("#ai-short")
    url = f"{api_base}/help/{user}"
    assert url in short.input_value() and "（ここにPINを記入）" in short.input_value()
    expect(page.locator("#ai-local-warning")).to_be_visible()
    page.fill("#ai-pin", "1234")
    value = short.input_value()
    assert "PIN: 1234" in value and value.rstrip().endswith("依頼：")
    page.click("#ai-copy-short")
    expect(page.locator("#ai-copy-short")).to_have_text("コピーしました")
    assert page.evaluate("navigator.clipboard.readText()") == value
    expect(page.locator("#ai-copy-short")).to_have_text("短い依頼文をコピー", timeout=3000)
    res = page.request.get(url)
    assert res.ok and "mile-stone の編集方法" in res.text()


def test_ai_one_click_copy_when_editing(page, api_base, web_base):
    """編集中は「AIに依頼」の1回のクリックでPIN入りの短い依頼文がコピーされ，ロックするとダイアログに戻る．"""
    user = create_with_tasks(api_base, ["論文"])
    open_user(page, web_base, api_base, user)
    unlock(page)
    expect(page.locator("#ai-btn")).to_contain_text("📋")
    page.click("#ai-btn")
    expect(page.locator("#banner")).to_contain_text("依頼文をコピーしました")
    copied = page.evaluate("navigator.clipboard.readText()")
    assert f"/help/{user}" in copied and "PIN: 1234" in copied and "推測せず" in copied
    expect(page.locator("#ai-dialog")).to_be_hidden()
    page.click("#banner-undo")
    expect(page.locator("#ai-dialog")).to_be_visible()
    expect(page.locator("#ai-pin")).to_have_value("1234")
    page.keyboard.press("Escape")
    page.click("#lock-btn")
    expect(page.locator("#ai-btn")).not_to_contain_text("📋")
    page.click("#ai-btn")
    expect(page.locator("#ai-dialog")).to_be_visible()
    expect(page.locator("#ai-pin")).to_have_value("")


def test_ai_more_button_opens_dialog(page, api_base, web_base):
    """編集中でも「▾」ボタンで依頼文と説明文全体のダイアログを開ける．"""
    user = create_with_tasks(api_base, ["論文"])
    open_user(page, web_base, api_base, user)
    unlock(page)
    page.click("#ai-more-btn")
    expect(page.locator("#ai-dialog")).to_be_visible()
    expect(page.locator("#ai-short")).to_have_value(re.compile("PIN: 1234"))


def test_pin_link_starts_editing(page, api_base, web_base):
    """ユーザーIDとPINを含むリンクを開くと最初から編集中になり，PINはURLから取り除かれる．"""
    user = create_with_tasks(api_base, ["論文"])
    page.goto(f"{web_base}/?api={api_base}&u={user}#pin=1234")
    expect(page.locator("#lock-btn")).to_contain_text("編集中")
    expect(page.locator(".task-gutter").first).to_be_visible()
    assert "pin" not in page.url
    page.click("#ai-btn")
    assert "PIN: 1234" in page.evaluate("navigator.clipboard.readText()")


def test_pin_link_on_open_page(page, api_base, web_base):
    """開いているページで同じユーザーの編集用リンクを開く（フラグメントのみが変わる）場合も編集中になる．"""
    user = create_with_tasks(api_base, ["論文"])
    open_user(page, web_base, api_base, user)
    expect(page.locator("#lock-btn")).to_contain_text("編集する")
    page.goto(f"{web_base}/?api={api_base}&u={user}#pin=1234")
    expect(page.locator("#lock-btn")).to_contain_text("編集中")
    assert "pin" not in page.url


def test_pin_link_with_wrong_pin(page, api_base, web_base):
    """誤ったPINのリンクでは編集中にならず，理由が表示される．"""
    user = create_with_tasks(api_base, ["論文"])
    page.goto(f"{web_base}/?api={api_base}&u={user}#pin=0000")
    expect(page.locator("#banner")).to_contain_text("PINが違います")
    expect(page.locator("#lock-btn")).to_contain_text("編集する")
    assert "pin" not in page.url


def test_copy_edit_link(page, api_base, web_base, browser):
    """編集中は「その他」のメニューから編集用リンクをコピーでき，そのリンクを別のブラウザで開くと編集中になる．"""
    user = create_with_tasks(api_base, ["論文"])
    open_user(page, web_base, api_base, user)
    open_menu(page)
    expect(page.locator("#edit-link-btn")).to_be_hidden()
    page.keyboard.press("Escape")
    unlock(page)
    open_menu(page)
    page.click("#edit-link-btn")
    expect(page.locator("#menu")).to_be_hidden()
    url = page.evaluate("navigator.clipboard.readText()")
    assert url.endswith("#pin=1234") and f"u={user}" in url
    other = browser.new_context().new_page()
    other.goto(url)
    expect(other.locator("#lock-btn")).to_contain_text("編集中")
    other.context.close()


def test_link_session_without_pin_opens_dialog(page, api_base, web_base):
    """AIのリンクから移動してきた場合はPINが分からないため，「AIに依頼」はダイアログを開く．"""
    user = create_with_tasks(api_base, ["論文"])
    page.goto(link_url(api_base, user, pin="1234", n="np1", op="add_task", title="B"))
    expect(page.locator("#lock-btn")).to_contain_text("編集中")
    page.click("#ai-btn")
    expect(page.locator("#ai-dialog")).to_be_visible()
    expect(page.locator("#ai-pin")).to_have_value("")


def test_new_user_banner_offers_edit_link(page, api_base, web_base):
    """ユーザーを作成すると，編集用リンクをコピーするボタン付きのお知らせが表示される．"""
    user = unique_user()
    open_user(page, web_base, api_base)
    page.click("#welcome-create")
    page.fill("#user-dialog [name=userId]", user)
    page.fill("#user-dialog [name=pin]", "4321")
    page.fill("#user-dialog [name=pin2]", "4321")
    page.click("#user-dialog button[type=submit]")
    expect(page.locator("#banner")).to_contain_text("ボードを作成しました")
    page.click("#banner-undo")
    assert page.evaluate("navigator.clipboard.readText()").endswith(f"u={user}#pin=4321")
