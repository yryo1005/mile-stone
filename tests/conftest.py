"""テストの共通の設定．

テスト用に，空のローカルD1を用いたAPI（wrangler dev）と，フロントエンドを配信するHTTPサーバーを起動する．
"""

import json
import os
import shutil
import socket
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
import uuid
import urllib.parse
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
NODE_BIN = ROOT / ".tools" / "node" / "bin"
WRANGLER = ROOT / "worker" / "node_modules" / ".bin" / "wrangler"


def free_port() -> int:
    """空いているTCPポートを取得する．

    Returns:
        int: 使用されていないポート番号．
    """
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wait_http(url: str, timeout: float = 60.0) -> None:
    """URLがHTTPで応答するまで待つ．

    Args:
        url (str): 確認するURL．
        timeout (float): 待つ最大の秒数．

    Raises:
        TimeoutError: 時間内に応答しなかった場合．
    """
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            urllib.request.urlopen(url, timeout=2)
            return
        except urllib.error.HTTPError:
            return
        except OSError:
            time.sleep(0.3)
    raise TimeoutError(url)


def node_env() -> dict:
    """プロジェクト内のNode.jsを優先する環境変数を生成する．

    Returns:
        dict: PATH に .tools/node/bin を加えた環境変数．
    """
    env = dict(os.environ)
    env["PATH"] = f"{NODE_BIN}:{env['PATH']}"
    env["WRANGLER_SEND_METRICS"] = "false"
    env["CI"] = "1"
    return env


@pytest.fixture(scope="session")
def api_server(web_base):
    """空のローカルD1を用いたAPIを起動する．リンクの移動先は web_base とする．

    Yields:
        dict: { "base": "http://127.0.0.1:<port>", "persist": ローカルのD1の保存先 }．
    """
    if not WRANGLER.exists():
        pytest.skip("wrangler がインストールされていません（worker/ で npm install を実行してください）")
    persist = tempfile.mkdtemp(prefix="ms-d1-")
    env = node_env()
    worker_dir = ROOT / "worker"
    subprocess.run(
        [str(WRANGLER), "d1", "migrations", "apply", "mile-stone", "--local", "--persist-to", persist],
        cwd=worker_dir, env=env, check=True, capture_output=True,
    )
    port = free_port()
    proc = subprocess.Popen(
        [str(WRANGLER), "dev", "--local", "--ip", "127.0.0.1", "--port", str(port), "--persist-to", persist,
         "--var", "MAX_CREATE_PER_HOUR:100000", "--var", "ALLOWED_ORIGINS:*", "--var", f"FRONTEND_URL:{web_base}/?api=http://127.0.0.1:{port}"],
        cwd=worker_dir, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    base = f"http://127.0.0.1:{port}"
    try:
        wait_http(f"{base}/api/users", timeout=90)
        yield {"base": base, "persist": persist}
    finally:
        proc.terminate()
        proc.wait(timeout=20)
        shutil.rmtree(persist, ignore_errors=True)


@pytest.fixture(scope="session")
def api_base(api_server):
    """テスト用のAPIのベースURLを返す．

    Returns:
        str: "http://127.0.0.1:<port>" 形式のURL．
    """
    return api_server["base"]


@pytest.fixture(scope="session")
def make_admin(api_server):
    """テスト用のD1でユーザーを管理者に指定する関数を返す．

    Returns:
        Callable[[str], None]: ユーザーIDを受け取り，scripts/set_admin.sh で管理者に指定する関数．
    """

    def _make_admin(user_id: str) -> None:
        subprocess.run(
            ["bash", str(ROOT / "scripts" / "set_admin.sh"), user_id, "--persist-to", api_server["persist"]],
            env=node_env(), check=True, capture_output=True,
        )

    return _make_admin


def current_version(api_base: str, user: str) -> int:
    """ボードの現在のバージョンを取得する．

    Args:
        api_base (str): APIのベースURL．
        user (str): ユーザーID．

    Returns:
        int: バージョン（ユーザーが存在しない場合は 1）．
    """
    status, body = call(api_base, "GET", f"/api/boards/{user}")
    return body["version"] if status == 200 else 1


def link_query(api_base: str, user: str, params: dict) -> str:
    """リンク（/l）のURLを組み立てる．base を指定しない場合は現在のバージョンを用い，None の場合は含めない．

    Args:
        api_base (str): APIのベースURL．
        user (str): ユーザーID．
        params (dict): クエリパラメータ（pin 等）．

    Returns:
        str: リンクのURL．
    """
    query = {"u": user, **params}
    if "base" not in query:
        query["base"] = current_version(api_base, user)
    query = {k: v for k, v in query.items() if v is not None}
    return f"{api_base}/l?" + urllib.parse.urlencode(query, quote_via=urllib.parse.quote)


@pytest.fixture(scope="session")
def run_sql(api_server):
    """テスト用のD1でSQLを実行する関数を返す．

    Returns:
        Callable[[str], None]: SQL文を受け取り，wrangler d1 execute で実行する関数．
    """

    def _run_sql(sql: str) -> None:
        subprocess.run(
            [str(WRANGLER), "d1", "execute", "mile-stone", "--local", "--persist-to", api_server["persist"], "--command", sql],
            cwd=ROOT / "worker", env=node_env(), check=True, capture_output=True,
        )

    return _run_sql


@pytest.fixture(scope="session")
def web_base():
    """docs/ を配信するHTTPサーバーを起動し，そのベースURLを返す．

    Yields:
        str: "http://localhost:<port>" 形式のURL．
    """
    port = free_port()
    proc = subprocess.Popen(
        ["python3", "-m", "http.server", str(port), "--bind", "127.0.0.1", "--directory", str(ROOT / "docs")],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    base = f"http://localhost:{port}"
    try:
        wait_http(f"{base}/index.html")
        yield base
    finally:
        proc.terminate()
        proc.wait(timeout=10)


def call(base: str, method: str, path: str, body: dict | None = None, token: str | None = None) -> tuple[int, dict]:
    """APIを呼び出す．

    Args:
        base (str): APIのベースURL．
        method (str): HTTPメソッド．
        path (str): "/api/..." 形式のパス．
        body (dict | None): 送信するJSONの本文．
        token (str | None): 編集用トークン．

    Returns:
        tuple[int, dict]: HTTPステータスコードとレスポンスの本文．
    """
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(base + path, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req) as res:
            return res.status, json.loads(res.read() or b"{}")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")


def unique_user() -> str:
    """テスト用の重複しないユーザーIDを生成する．

    Returns:
        str: "u" に続く12文字の16進文字列．
    """
    return "u" + uuid.uuid4().hex[:12]
