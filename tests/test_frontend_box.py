"""見出しと本文（マークダウン），詳細表示，PINの変更の画面のテスト（Playwright）．"""

import re

from playwright.sync_api import expect

from conftest import call
from test_frontend import box, browser, open_menu, open_user, page, seed_user, unlock, wait_saved  # noqa: F401


def test_markdown_title_and_detail_dialog(page, web_base, api_base):
    """見出しはマークダウンと数式で表示され，閲覧時にクリックすると本文を含む詳細が表示される．"""
    task = box("A", ms=[])
    task["title"] = "**重要** $x^2$"
    task["body"] = "# 手順\n- 項目1\n- [リンク](https://example.com)\n\n$$\\int_0^1 f$$"
    user = seed_user(api_base, {"tasks": [task]})
    open_user(page, web_base, api_base, user)
    title = page.locator(".task-box .title")
    expect(title.locator("strong")).to_have_text("重要")
    expect(title.locator(".katex")).to_have_count(1)
    expect(page.locator(".task-box .body-mark")).to_have_count(1)

    title.click()
    dialog = page.locator("#detail-dialog")
    expect(dialog).to_be_visible()
    expect(dialog.locator("#detail-body h1")).to_have_text("手順")
    expect(dialog.locator("#detail-body li")).to_have_count(2)
    link = dialog.locator("#detail-body a")
    expect(link).to_have_attribute("target", "_blank")
    expect(link).to_have_attribute("rel", re.compile("noopener"))
    expect(dialog.locator("#detail-body .katex-display")).to_have_count(1)
    expect(dialog.locator("#detail-status")).to_have_text("未完了")


def test_markdown_is_sanitized(page, web_base, api_base):
    """本文に書かれたHTMLのうち，画像，スクリプト，イベント属性は除去される．"""
    task = box("A", ms=[])
    task["body"] = '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script><a href="javascript:window.__xss=3">x</a> ok'
    user = seed_user(api_base, {"tasks": [task]})
    open_user(page, web_base, api_base, user)
    page.locator(".task-box .title").click()
    body = page.locator("#detail-body")
    expect(body).to_contain_text("ok")
    assert body.locator("img, script").count() == 0
    assert "javascript:" not in body.inner_html()
    assert page.evaluate("window.__xss") is None


def test_edit_dialog_preview_and_body(page, web_base, api_base):
    """編集画面では見出しと本文のプレビューが表示され，空の見出しでは保存できない．"""
    user = seed_user(api_base, {"tasks": [box("A", ms=[])]})
    open_user(page, web_base, api_base, user)
    unlock(page)
    page.locator(".task-box .title").click()
    page.fill("#box-dialog [name=boxTitle]", "")
    page.click("#box-dialog button.primary")
    expect(page.locator("#box-dialog .error")).to_contain_text("見出し")
    page.fill("#box-dialog [name=boxTitle]", "*新* $y$")
    page.fill("#box-dialog [name=boxBody]", "- a\n- b")
    expect(page.locator("#box-preview-title em")).to_have_text("新")
    expect(page.locator("#box-preview-body li")).to_have_count(2)
    page.click("#box-dialog button.primary")
    expect(page.locator(".task-box .body-mark")).to_have_count(1)
    wait_saved(page)
    _, got = call(api_base, "GET", f"/api/boards/{user}")
    t = got["board"]["tasks"][0]
    assert (t["title"], t["body"]) == ("*新* $y$", "- a\n- b")


def test_change_pin_from_ui(page, web_base, api_base):
    """編集中にPINを変更でき，変更後は新しいPINで編集できる．"""
    user = seed_user(api_base, {"tasks": []}, pin="1111")
    open_user(page, web_base, api_base, user)
    expect(page.locator("#pin-change-btn")).to_be_hidden()
    unlock(page, "1111")
    open_menu(page)
    page.click("#pin-change-btn")
    dialog = page.locator("#pinchange-dialog")
    dialog.locator("[name=pin]").fill("1111")
    dialog.locator("[name=newPin]").fill("2222")
    dialog.locator("[name=newPin2]").fill("3333")
    dialog.locator("button[type=submit]").click()
    expect(dialog.locator(".error")).to_contain_text("一致しません")
    dialog.locator("[name=pin]").fill("9999")
    dialog.locator("[name=newPin2]").fill("2222")
    dialog.locator("button[type=submit]").click()
    expect(dialog.locator(".error")).not_to_be_empty()
    dialog.locator("[name=pin]").fill("1111")
    dialog.locator("button[type=submit]").click()
    expect(dialog).to_be_hidden()
    expect(page.locator("#lock-btn")).to_contain_text("編集中")
    assert call(api_base, "POST", "/api/auth", {"userId": user, "pin": "2222"})[0] == 200
    assert call(api_base, "POST", "/api/auth", {"userId": user, "pin": "1111"})[0] == 401
