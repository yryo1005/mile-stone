"""API（worker/src/index.js）のテスト．"""

from conftest import call, unique_user


def make_board(n_tasks: int = 1) -> dict:
    """テスト用のボードを生成する．

    Args:
        n_tasks (int): タスクの数．

    Returns:
        dict: 各タスクがマイルストーンを1つ持つボード．
    """
    return {
        "tasks": [
            {"id": f"t{i}", "title": f"task {i} $x^{i}$", "deadline": "2027-01-0" + str(i + 1), "done": False,
             "milestones": [{"id": f"m{i}", "title": "ms", "deadline": "", "done": i % 2 == 0}]}
            for i in range(n_tasks)
        ]
    }


def create(api_base: str, pin: str = "1234") -> tuple[str, str]:
    """ユーザーを作成する．

    Args:
        api_base (str): APIのベースURL．
        pin (str): PIN．

    Returns:
        tuple[str, str]: 作成したユーザーIDと編集用トークン．
    """
    user = unique_user()
    status, body = call(api_base, "POST", "/api/users", {"userId": user, "pin": pin})
    assert status == 201, body
    return user, body["token"]


def test_create_and_list(api_base):
    """ユーザーを作成すると一覧に現れ，空のボードがバージョン1で作成される．"""
    user, token = create(api_base)
    assert len(token) == 64
    _, body = call(api_base, "GET", "/api/users")
    assert user in [u["userId"] for u in body["users"]]
    status, board = call(api_base, "GET", f"/api/boards/{user}")
    assert status == 200 and board["board"] == {"schemaVersion": 2, "tasks": []} and board["version"] == 1


def test_create_duplicate_and_invalid(api_base):
    """重複したユーザーIDや不正な形式のユーザーID，PINは拒否される．"""
    user, _ = create(api_base)
    assert call(api_base, "POST", "/api/users", {"userId": user, "pin": "1111"})[0] == 409
    assert call(api_base, "POST", "/api/users", {"userId": "bad id!", "pin": "1111"})[0] == 400
    assert call(api_base, "POST", "/api/users", {"userId": unique_user(), "pin": "12345"})[0] == 400
    assert call(api_base, "POST", "/api/users", {"userId": unique_user(), "pin": "12a4"})[0] == 400


def test_auth_success_and_failure(api_base):
    """正しいPINではトークンが発行され，誤ったPINでは残り回数が返る．"""
    user, _ = create(api_base, pin="4321")
    status, body = call(api_base, "POST", "/api/auth", {"userId": user, "pin": "0000"})
    assert status == 401 and body["remaining"] == 4
    status, body = call(api_base, "POST", "/api/auth", {"userId": user, "pin": "4321"})
    assert status == 200 and len(body["token"]) == 64
    assert call(api_base, "POST", "/api/auth", {"userId": unique_user(), "pin": "0000"})[0] == 404


def test_lockout_after_repeated_failures(api_base):
    """PINを5回連続で誤るとロックされ，正しいPINでも一時的に拒否される．"""
    user, _ = create(api_base, pin="1234")
    statuses = [call(api_base, "POST", "/api/auth", {"userId": user, "pin": "9999"})[0] for _ in range(5)]
    assert statuses == [401, 401, 401, 401, 429]
    status, body = call(api_base, "POST", "/api/auth", {"userId": user, "pin": "1234"})
    assert status == 429 and body["retryAfterMs"] > 0


def test_success_resets_failure_count(api_base):
    """PINの照合に成功すると失敗回数がリセットされる．"""
    user, _ = create(api_base, pin="1234")
    for _ in range(4):
        call(api_base, "POST", "/api/auth", {"userId": user, "pin": "9999"})
    assert call(api_base, "POST", "/api/auth", {"userId": user, "pin": "1234"})[0] == 200
    _, body = call(api_base, "POST", "/api/auth", {"userId": user, "pin": "9999"})
    assert body["remaining"] == 4


def test_put_requires_valid_token(api_base):
    """トークンが無い場合や他のユーザーのトークンでは保存できない．"""
    user, _ = create(api_base)
    _, other_token = create(api_base)
    body = {"board": make_board(), "version": 1}
    assert call(api_base, "PUT", f"/api/boards/{user}", body)[0] == 401
    assert call(api_base, "PUT", f"/api/boards/{user}", body, token=other_token)[0] == 401
    assert call(api_base, "PUT", f"/api/boards/{user}", body, token="0" * 64)[0] == 401


def test_put_and_version_conflict(api_base):
    """保存するとバージョンが増え，古いバージョンでの保存は 409 で拒否される．"""
    user, token = create(api_base)
    board = make_board(3)
    status, body = call(api_base, "PUT", f"/api/boards/{user}", {"board": board, "version": 1}, token=token)
    assert status == 200 and body["version"] == 2
    status, _ = call(api_base, "PUT", f"/api/boards/{user}", {"board": board, "version": 1}, token=token)
    assert status == 409
    _, got = call(api_base, "GET", f"/api/boards/{user}")
    assert got["version"] == 2 and got["board"]["schemaVersion"] == 2
    assert [(t["id"], t["title"], t["deadline"]) for t in got["board"]["tasks"]] == [(t["id"], t["title"], t["deadline"]) for t in board["tasks"]]


def test_put_validation_and_normalization(api_base):
    """不正なボードは拒否され，未知のプロパティは保存時に除去される．"""
    user, token = create(api_base)
    bad_boards = [
        {"tasks": "x"},
        {"tasks": [{"id": "t1", "title": "a", "deadline": "2027/01/01", "done": False, "milestones": []}]},
        {"tasks": [{"id": "t1", "title": "a", "deadline": "", "done": "no", "milestones": []}]},
        {"tasks": [{"id": "t1", "title": "a", "deadline": "", "done": False, "milestones": [{"id": "t1", "title": "", "deadline": "", "done": False}]}]},
        {"tasks": [{"id": "t1", "title": "a" * 2001, "deadline": "", "done": False, "milestones": []}]},
    ]
    for bad in bad_boards:
        assert call(api_base, "PUT", f"/api/boards/{user}", {"board": bad, "version": 1}, token=token)[0] == 400
    board = make_board(1)
    board["tasks"][0]["extra"] = "<script>"
    board["evil"] = 1
    assert call(api_base, "PUT", f"/api/boards/{user}", {"board": board, "version": 1}, token=token)[0] == 200
    _, got = call(api_base, "GET", f"/api/boards/{user}")
    assert "extra" not in got["board"]["tasks"][0] and "evil" not in got["board"]


def test_cors_preflight(api_base):
    """CORSのプリフライトに応答する．"""
    import urllib.request

    req = urllib.request.Request(f"{api_base}/api/users", method="OPTIONS", headers={"Origin": "https://example.github.io"})
    with urllib.request.urlopen(req) as res:
        assert res.status == 204
        assert res.headers["Access-Control-Allow-Origin"] == "*"
        assert "PUT" in res.headers["Access-Control-Allow-Methods"]
