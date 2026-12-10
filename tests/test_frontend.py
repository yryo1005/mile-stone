"""ブラウザでの画面操作のテスト（Playwright）．"""

import re

import pytest
from playwright.sync_api import Page, expect, sync_playwright

from conftest import call, unique_user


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
    """新しいブラウザの文脈（sessionStorage 等が空）でページを開く．

    Yields:
        Page: ページ．ページ内のJavaScriptのエラーはテストの失敗とする．
    """
    ctx = browser.new_context(viewport={"width": 1400, "height": 900})
    pg = ctx.new_page()
    errors = []
    pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.on("dialog", lambda d: d.accept())
    yield pg
    ctx.close()
    assert errors == []


def open_user(page: Page, web_base: str, api_base: str, user: str | None = None) -> None:
    """指定したユーザーのページを開く．

    Args:
        page (Page): ページ．
        web_base (str): フロントエンドのURL．
        api_base (str): APIのURL．
        user (str | None): ユーザーID．None の場合はユーザーの一覧を開く．
    """
    query = f"?api={api_base}" + (f"&u={user}" if user else "")
    page.goto(f"{web_base}/{query}")


def seed_user(api_base: str, board: dict, pin: str = "1234") -> str:
    """APIでユーザーを作成し，ボードを保存する．

    Args:
        api_base (str): APIのURL．
        board (dict): 保存するボード．
        pin (str): PIN．

    Returns:
        str: 作成したユーザーID．
    """
    user = unique_user()
    _, body = call(api_base, "POST", "/api/users", {"userId": user, "pin": pin})
    status, _ = call(api_base, "PUT", f"/api/boards/{user}", {"board": board, "version": 1}, token=body["token"])
    assert status == 200
    return user


def box(text: str, deadline: str = "", done: bool = False, ms: list | None = None, prefix: str = "t") -> dict:
    """テスト用のボックスを生成する．

    Args:
        text (str): テキスト（IDにも用いる）．
        deadline (str): 締め切り．
        done (bool): 完了フラグ．
        ms (list | None): マイルストーンの配列（タスクの場合）．
        prefix (str): IDの接頭辞．

    Returns:
        dict: ボックス．
    """
    b = {"id": f"{prefix}{text}", "title": text, "body": "", "deadline": deadline, "done": done}
    if ms is not None:
        b["milestones"] = ms
    return b


def unlock(page: Page, pin: str = "1234") -> None:
    """PINを入力して編集可能にする．

    Args:
        page (Page): ページ．
        pin (str): PIN．
    """
    page.click("#lock-btn")
    page.fill("#pin-input", pin)
    page.click("#pin-dialog button[type=submit]")
    expect(page.locator("#lock-btn")).to_contain_text("編集中")


def open_menu(page: Page) -> None:
    """ヘッダーの「その他」のメニューを開く．

    Args:
        page (Page): ページ．
    """
    page.click("#menu-btn")
    expect(page.locator("#menu")).to_be_visible()


def column_texts(page: Page, group: str) -> list[str]:
    """列群に表示されているタスクのテキストを取得する．

    Args:
        page (Page): ページ．
        group (str): "undone" または "done"．

    Returns:
        list[str]: 表示順のタスクのテキスト．
    """
    return page.locator(f"#board-root .group.{group} > .column > .task-box .title").all_inner_texts()


def wait_saved(page: Page) -> None:
    """保存が完了するまで待つ．

    Args:
        page (Page): ページ．
    """
    expect(page.locator("#save-status")).to_have_text("保存済み", timeout=10000)


def test_create_user_and_build_board(page, web_base, api_base):
    """ユーザーを作成し，タスクとマイルストーンを追加すると，数式が描画され保存される．"""
    open_user(page, web_base, api_base)
    user = unique_user()
    page.click("#new-user-btn")
    page.fill("#user-dialog [name=userId]", user)
    page.fill("#user-dialog [name=pin]", "2468")
    page.fill("#user-dialog [name=pin2]", "2468")
    page.click("#user-dialog button[type=submit]")
    expect(page.locator("#lock-btn")).to_contain_text("編集中")
    assert f"u={user}" in page.url

    page.click(".group.undone > .task-gutter")
    page.fill("#box-dialog [name=boxTitle]", "論文 $E=mc^2$")
    expect(page.locator("#box-preview .katex")).to_be_visible()
    page.fill("#box-dialog [name=deadline]", "2027-01-31")
    page.click("#box-dialog button.primary")
    expect(page.locator(".task-box .katex")).to_be_visible()

    page.click(".column .ms-gutter")
    page.fill("#box-dialog [name=boxTitle]", "関連研究")
    page.click("#box-dialog button.primary")
    expect(page.locator(".milestone-box")).to_have_count(1)
    wait_saved(page)

    _, got = call(api_base, "GET", f"/api/boards/{user}")
    task = got["board"]["tasks"][0]
    assert task["title"] == "論文 $E=mc^2$" and task["deadline"] == "2027-01-31"
    assert task["milestones"][0]["title"] == "関連研究"


def test_read_only_without_pin(page, web_base, api_base):
    """PINを入力していない場合は閲覧のみで，＋ボタンが表示されず完了の切り替えもできない．"""
    user = seed_user(api_base, {"tasks": [box("A", ms=[box("a1", prefix="m")])]})
    open_user(page, web_base, api_base, user)
    expect(page.locator(".task-box")).to_have_count(1)
    expect(page.locator(".gutter")).to_have_count(0)
    expect(page.locator(".done-check").first).to_be_disabled()
    expect(page.locator("#lock-btn")).to_contain_text("編集する")


def test_wrong_pin_then_right_pin(page, web_base, api_base):
    """誤ったPINでは残り回数が表示され，正しいPINで編集可能になる．"""
    user = seed_user(api_base, {"tasks": [box("A", ms=[])]}, pin="1357")
    open_user(page, web_base, api_base, user)
    page.click("#lock-btn")
    page.fill("#pin-input", "0000")
    page.click("#pin-dialog button[type=submit]")
    expect(page.locator("#pin-dialog .error")).to_contain_text("残り4回")
    page.fill("#pin-input", "1357")
    page.click("#pin-dialog button[type=submit]")
    expect(page.locator("#lock-btn")).to_contain_text("編集中")
    expect(page.locator(".task-gutter")).to_have_count(2)


def test_completed_task_moves_right_and_milestone_stays(page, web_base, api_base):
    """完了したタスクは右端に移動し，完了したマイルストーンは薄い色でその位置に残る．"""
    ms = [box("m1", prefix="m"), box("m2", prefix="m"), box("m3", prefix="m")]
    user = seed_user(api_base, {"tasks": [box("A", ms=ms), box("B", ms=[]), box("C", ms=[])]})
    open_user(page, web_base, api_base, user)
    unlock(page)

    page.locator(".task-box", has_text="A").locator(".done-check").check()
    assert column_texts(page, "undone") == ["B", "C"]
    assert column_texts(page, "done") == ["A"]

    m2 = page.locator(".milestone-box", has_text="m2")
    before = m2.evaluate("e => getComputedStyle(e).backgroundColor")
    m2.locator(".done-check").check()
    m2 = page.locator(".milestone-box", has_text="m2")
    expect(m2).to_have_class(re.compile(r"\bdone\b"))
    assert page.locator(".milestone-box .title").all_inner_texts() == ["m1", "m2", "m3"]
    after = m2.evaluate("e => getComputedStyle(e).backgroundColor")
    assert before != after
    wait_saved(page)

    _, got = call(api_base, "GET", f"/api/boards/{user}")
    a = got["board"]["tasks"][0]
    assert a["done"] is True and [m["done"] for m in a["milestones"]] == [False, True, False]


def test_all_milestones_done_does_not_complete_task(page, web_base, api_base):
    """マイルストーンがすべて完了しても，タスクは完了にならない．"""
    user = seed_user(api_base, {"tasks": [box("A", ms=[box("m1", prefix="m")])]})
    open_user(page, web_base, api_base, user)
    unlock(page)
    page.locator(".milestone-box .done-check").check()
    assert column_texts(page, "undone") == ["A"]


def test_adjacent_boxes_have_different_colors(page, web_base, api_base):
    """隣接する列，タスクと先頭のマイルストーン，隣接するマイルストーンの背景色が異なる．"""
    ms = [box("m1", prefix="m"), box("m2", prefix="m")]
    user = seed_user(api_base, {"tasks": [box("A", ms=ms), box("B", ms=[]), box("C", ms=[])]})
    open_user(page, web_base, api_base, user)
    expect(page.locator(".task-box")).to_have_count(3)
    colors = page.locator(".task-box").evaluate_all("els => els.map(e => getComputedStyle(e).backgroundColor)")
    assert len(set(colors)) == 3
    col = page.locator(".column").first
    task_bg = col.locator(".task-box").evaluate("e => getComputedStyle(e).backgroundColor")
    ms_bg = col.locator(".milestone-box").evaluate_all("els => els.map(e => getComputedStyle(e).backgroundColor)")
    assert task_bg != ms_bg[0] and ms_bg[0] != ms_bg[1]


def test_sort_by_deadline_and_back(page, web_base, api_base):
    """期日が近い順に切り替えると締め切り順に並び，任意の並びに戻すと元の順序に戻る．"""
    tasks = [box("A", "2027-03-01", ms=[]), box("B", "", ms=[]), box("C", "2027-01-01", ms=[]), box("D", "2027-02-01", ms=[])]
    user = seed_user(api_base, {"tasks": tasks})
    open_user(page, web_base, api_base, user)
    page.click(".sort-toggle [data-mode=deadline]")
    expect(page.locator(".task-box")).to_have_count(4)
    assert column_texts(page, "undone") == ["C", "D", "A", "B"]
    page.reload()
    expect(page.locator(".task-box")).to_have_count(4)
    assert column_texts(page, "undone") == ["C", "D", "A", "B"]
    page.click(".sort-toggle [data-mode=manual]")
    assert column_texts(page, "undone") == ["A", "B", "C", "D"]


def drag(page: Page, source, target, dx: float = 0, dy: float = 0) -> None:
    """マウスで要素をドラッグする．

    Args:
        page (Page): ページ．
        source (Locator): ドラッグする要素．
        target (Locator): ドロップ先の要素．
        dx (float): ドロップ位置のx方向のずれ（target の幅に対する割合）．
        dy (float): ドロップ位置のy方向のずれ（target の高さに対する割合）．
    """
    s = source.bounding_box()
    t = target.bounding_box()
    page.mouse.move(s["x"] + s["width"] / 2, s["y"] + s["height"] / 2)
    page.mouse.down()
    page.mouse.move(s["x"] + s["width"] / 2 + 10, s["y"] + s["height"] / 2 + 10, steps=5)
    tx = t["x"] + t["width"] * (0.5 + dx)
    ty = t["y"] + t["height"] * (0.5 + dy)
    page.mouse.move(tx, ty, steps=20)
    page.wait_for_timeout(200)
    page.mouse.up()
    page.wait_for_timeout(300)


def test_drag_task_and_milestone(page, web_base, api_base):
    """タスクを左右に，マイルストーンを上下にドラッグして並べ替えられる．"""
    ms = [box("m1", prefix="m"), box("m2", prefix="m"), box("m3", prefix="m")]
    user = seed_user(api_base, {"tasks": [box("A", ms=ms), box("B", ms=[]), box("C", ms=[])]})
    open_user(page, web_base, api_base, user)
    unlock(page)

    drag(page, page.locator(".task-box", has_text="A"), page.locator(".task-box", has_text="C"), dx=0.3)
    assert column_texts(page, "undone") == ["B", "C", "A"]

    drag(page, page.locator(".milestone-box", has_text="m3"), page.locator(".milestone-box", has_text="m1"), dy=-0.3)
    assert page.locator(".milestone-box .title").all_inner_texts() == ["m3", "m1", "m2"]
    wait_saved(page)

    _, got = call(api_base, "GET", f"/api/boards/{user}")
    assert [t["title"] for t in got["board"]["tasks"]] == ["B", "C", "A"]
    assert [m["title"] for m in got["board"]["tasks"][2]["milestones"]] == ["m3", "m1", "m2"]


def test_drag_disabled_in_deadline_mode(page, web_base, api_base):
    """期日が近い順の表示中はドラッグで並べ替えできない．"""
    user = seed_user(api_base, {"tasks": [box("A", "2027-01-01", ms=[]), box("B", "2027-02-01", ms=[])]})
    open_user(page, web_base, api_base, user)
    unlock(page)
    page.click(".sort-toggle [data-mode=deadline]")
    expect(page.locator("#hint")).to_contain_text("ドラッグ")
    drag(page, page.locator(".task-box", has_text="A"), page.locator(".task-box", has_text="B"), dx=0.3)
    assert column_texts(page, "undone") == ["A", "B"]


def test_edit_and_delete_box(page, web_base, api_base):
    """ボックスをクリックして編集し，削除できる．"""
    user = seed_user(api_base, {"tasks": [box("A", ms=[box("m1", prefix="m")]), box("B", ms=[])]})
    open_user(page, web_base, api_base, user)
    unlock(page)
    page.locator(".milestone-box .title", has_text="m1").click()
    page.fill("#box-dialog [name=boxTitle]", "renamed")
    page.click("#box-dialog button.primary")
    expect(page.locator(".milestone-box")).to_have_text(re.compile("renamed"))
    page.locator(".task-box .title", has_text="B").click()
    page.click("#box-delete")
    expect(page.locator(".task-box")).to_have_count(1)
    wait_saved(page)
    _, got = call(api_base, "GET", f"/api/boards/{user}")
    assert [t["title"] for t in got["board"]["tasks"]] == ["A"]
    assert got["board"]["tasks"][0]["milestones"][0]["title"] == "renamed"


def test_insert_task_between_columns(page, web_base, api_base):
    """列の間の＋ボタンで，その位置にタスクを追加できる．"""
    user = seed_user(api_base, {"tasks": [box("A", ms=[]), box("B", ms=[])]})
    open_user(page, web_base, api_base, user)
    unlock(page)
    page.locator(".group.undone > .task-gutter").nth(1).click()
    page.fill("#box-dialog [name=boxTitle]", "X")
    page.click("#box-dialog button.primary")
    assert column_texts(page, "undone") == ["A", "X", "B"]


def test_overdue_deadline_is_highlighted(page, web_base, api_base):
    """締め切りを過ぎた未完了のボックスは強調表示される．"""
    user = seed_user(api_base, {"tasks": [box("A", "2000-01-01", ms=[]), box("B", "2000-01-01", done=True, ms=[])]})
    open_user(page, web_base, api_base, user)
    expect(page.locator(".deadline.overdue")).to_have_count(1)
