#!/usr/bin/env bash
# ユーザーを管理者に指定する（または指定を解除する）．
# 使い方（プロジェクトのルートで実行する）:
#   bash scripts/set_admin.sh <ユーザーID>                 ローカルのD1で管理者に指定する
#   bash scripts/set_admin.sh <ユーザーID> --remote        公開環境のD1で管理者に指定する
#   bash scripts/set_admin.sh <ユーザーID> --revoke [--remote]  管理者の指定を解除する
# 追加の引数（例: --persist-to <dir>）はそのまま wrangler に渡す．
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$ROOT/.tools/node/bin:$PATH"
# ユーザーIDは小文字で統一されているため，大文字は小文字に変換する
USER_ID="$(printf '%s' "${1:?ユーザーIDを指定してください}" | tr '[:upper:]' '[:lower:]')"
shift
if [[ ! "$USER_ID" =~ ^[a-z0-9_-]{1,32}$ ]]; then
  echo "ユーザーIDの形式が不正です: $USER_ID" >&2
  exit 1
fi
FLAG=1
TARGET="--local"
EXTRA=()
for arg in "$@"; do
  case "$arg" in
    --revoke) FLAG=0 ;;
    --remote) TARGET="--remote" ;;
    *) EXTRA+=("$arg") ;;
  esac
done
cd "$ROOT/worker"
npx wrangler d1 execute mile-stone "$TARGET" "${EXTRA[@]}" --json \
  --command "UPDATE users SET is_admin = $FLAG WHERE user_id = '$USER_ID'; SELECT user_id, is_admin FROM users WHERE user_id = '$USER_ID';"
