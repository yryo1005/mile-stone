#!/usr/bin/env bash
# フロントエンドが用いる外部ライブラリ（KaTeX，SortableJS，marked，DOMPurify）を docs/vendor/ へ取り込む．
# 使い方: bash scripts/vendor.sh   （プロジェクトのルートで実行する）
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$ROOT/.tools/node/bin:$PATH"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
(cd "$TMP" && npm init -y >/dev/null && npm install --silent katex@0.16 sortablejs@1.15 marked@15 dompurify@3)
rm -rf "$ROOT/docs/vendor"
mkdir -p "$ROOT/docs/vendor/katex" "$ROOT/docs/vendor/sortablejs" "$ROOT/docs/vendor/marked" "$ROOT/docs/vendor/dompurify"
cp "$TMP/node_modules/katex/dist/katex.min.js" "$TMP/node_modules/katex/dist/katex.min.css" "$TMP/node_modules/katex/LICENSE" "$ROOT/docs/vendor/katex/"
cp -r "$TMP/node_modules/katex/dist/fonts" "$ROOT/docs/vendor/katex/"
cp "$TMP/node_modules/sortablejs/Sortable.min.js" "$TMP/node_modules/sortablejs/LICENSE" "$ROOT/docs/vendor/sortablejs/"
cp "$TMP/node_modules/marked/marked.min.js" "$TMP/node_modules/marked/LICENSE.md" "$ROOT/docs/vendor/marked/"
cp "$TMP/node_modules/dompurify/dist/purify.min.js" "$TMP/node_modules/dompurify/LICENSE" "$ROOT/docs/vendor/dompurify/"
echo "vendored: $(ls "$ROOT/docs/vendor")"
