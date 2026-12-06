"""フロントエンドの純粋な関数（docs/js/model.js，tex.js，color.js）のテスト．

Node.js でES Moduleを読み込み，結果をJSONで受け取って検証する．
"""

import json
import subprocess

import pytest

from conftest import NODE_BIN, ROOT

JS = ROOT / "docs" / "js"


def run_js(code: str):
    """docs/js のモジュールを読み込んだNode.jsでコードを実行し，最後に出力したJSONを返す．

    Args:
        code (str): 実行するJavaScript．変数 model, tex, color が使用でき，結果は out(value) で出力する．

    Returns:
        Any: out() に渡した値をJSONとして読み込んだもの．
    """
    node = NODE_BIN / "node"
    if not node.exists():
        pytest.skip("Node.js が .tools/node にありません")
    script = f"""
import * as model from "{(JS / 'model.js').as_uri()}";
import * as tex from "{(JS / 'tex.js').as_uri()}";
import * as color from "{(JS / 'color.js').as_uri()}";
const out = (v) => console.log(JSON.stringify(v));
{code}
"""
    res = subprocess.run([str(node), "--input-type=module", "-e", script], capture_output=True, text=True, check=True)
    return json.loads(res.stdout.strip().splitlines()[-1])


BOARD = """
const board = { tasks: [
  { id: "a", title: "A", deadline: "2027-03-01", done: false, milestones: [
      { id: "a1", title: "", deadline: "2027-02-01", done: false },
      { id: "a2", title: "", deadline: "", done: true },
      { id: "a3", title: "", deadline: "2027-01-01", done: false } ] },
  { id: "b", title: "B", deadline: "", done: true, milestones: [] },
  { id: "c", title: "C", deadline: "2027-01-15", done: false, milestones: [] },
  { id: "d", title: "D", deadline: "2027-02-01", done: true, milestones: [] },
  { id: "e", title: "E", deadline: "", done: false, milestones: [] },
] };
"""


def test_display_manual_puts_done_tasks_right():
    """任意の並びでは配列の順序を保ち，完了したタスクを右端に置く．"""
    r = run_js(BOARD + "const d = model.displayTasks(board, 'manual'); out([d.undone.map(t=>t.id), d.done.map(t=>t.id)]);")
    assert r == [["a", "c", "e"], ["b", "d"]]


def test_display_deadline_sort():
    """期日が近い順では締め切りの早い順に並べ，締め切りの無いものを最後に置く．"""
    r = run_js(BOARD + """
const d = model.displayTasks(board, 'deadline');
out([d.undone.map(t=>t.id), d.done.map(t=>t.id), model.displayMilestones(board.tasks[0], 'deadline').map(m=>m.id)]);""")
    assert r == [["c", "a", "e"], ["d", "b"], ["a3", "a1", "a2"]]


def test_display_does_not_mutate():
    """期日順の表示は保存されている任意の並びを変更しない．"""
    r = run_js(BOARD + "model.displayTasks(board, 'deadline'); model.displayMilestones(board.tasks[0], 'deadline'); out(board.tasks.map(t=>t.id).concat(board.tasks[0].milestones.map(m=>m.id)));")
    assert r == ["a", "b", "c", "d", "e", "a1", "a2", "a3"]


def test_move_task_within_group_keeps_other_slots():
    """未完了のタスクを移動しても，完了したタスクの配列上の位置は変わらない．"""
    r = run_js(BOARD + "out(model.moveTaskWithinGroup(board, false, 2, 0).tasks.map(t=>t.id));")
    assert r == ["e", "b", "a", "d", "c"]


def test_uncomplete_returns_to_original_position():
    """完了を取り消したタスクは元の位置に戻る．"""
    r = run_js(BOARD + "const b2 = model.updateBox(board, 'b', {done: false}); out(model.displayTasks(b2, 'manual').undone.map(t=>t.id));")
    assert r == ["a", "b", "c", "e"]


def test_move_milestone_and_insert():
    """マイルストーンの移動と，表示上の隣接するボックスに基づく挿入位置の計算．"""
    r = run_js(BOARD + """
const moved = model.moveMilestone(board, 'a', 0, 2).tasks[0].milestones.map(m=>m.id);
const ms = board.tasks[0].milestones;
out([moved, model.insertionIndex(ms, ms[0], ms[1]), model.insertionIndex(ms, null, ms[0]), model.insertionIndex(ms, ms[2], null), model.insertionIndex([], null, null)]);""")
    assert r == [["a2", "a3", "a1"], 1, 0, 3, 0]


def test_update_and_delete():
    """ボックスの更新と削除（タスクの削除ではマイルストーンも削除される）．"""
    r = run_js(BOARD + """
const u = model.updateBox(board, 'a2', {title: 'new', done: false});
const del = model.deleteBox(board, 'a');
out([model.findBox(u, 'a2'), model.findBox(board, 'a2').title, del.tasks.length, model.findBox(del, 'a1')]);""")
    assert r == [{"id": "a2", "title": "new", "deadline": "", "done": False}, "", 4, None]


def test_days_until():
    """締め切りまでの日数の計算．"""
    r = run_js("const t = new Date(2026, 11, 5); out([model.daysUntil('2026-12-05', t), model.daysUntil('2026-12-08', t), model.daysUntil('2026-12-01', t), model.daysUntil('', t)]);")
    assert r == [0, 3, -4, None]


def test_split_tex():
    """数式の区切りの解析（インライン，ディスプレイ，エスケープ，閉じていない記号）．"""
    r = run_js(r"""out([
  tex.splitTex('a $x^2$ b'),
  tex.splitTex('$$\\int f$$'),
  tex.splitTex('cost \\$5 and $y$'),
  tex.splitTex('price $5'),
]);""")
    assert r[0] == [{"type": "text", "value": "a "}, {"type": "inline", "value": "x^2"}, {"type": "text", "value": " b"}]
    assert r[1] == [{"type": "display", "value": "\\int f"}]
    assert r[2] == [{"type": "text", "value": "cost $5 and "}, {"type": "inline", "value": "y"}]
    assert r[3] == [{"type": "text", "value": "price $5"}]


def test_render_rich_escapes_html():
    """数式以外のテキストはHTMLエスケープされる．"""
    r = run_js("out(tex.renderRich('<img src=x onerror=alert(1)>\\nnext'));")
    assert "<img" not in r and "&lt;img" in r and "<br>" in r


def test_colors_adjacent_columns_differ():
    """隣接する列の色相は十分に離れ，同じ列のマイルストーンは隣同士で明度が異なる．"""
    r = run_js("out([[0,1,2,3,4,5,6,7].map(color.columnHue), color.milestoneColor(0,0,false), color.milestoneColor(0,1,false), color.taskColor(0,false)]);")
    hues = r[0]
    for h1, h2 in zip(hues, hues[1:]):
        diff = abs(h1 - h2) % 360
        assert min(diff, 360 - diff) >= 60
    assert r[1] != r[2] and r[3] != r[1]
