#!/bin/sh
set -eu

cd "$(dirname "$0")/.."

echo "==> Validating manifest.json"
node -e "JSON.parse(require('fs').readFileSync('manifest.json'))"

echo "==> Syntax-checking ES modules"
for f in background.js lib/zotero.js; do
  node --check --input-type=module < "$f"
  echo "    ok: $f"
done

echo "==> Syntax-checking classic scripts"
for f in popup.js options.js; do
  node --check "$f"
  echo "    ok: $f"
done

VERSION=$(node -e "process.stdout.write(require('./manifest.json').version)")
NAME="zotero-link-attacher"
OUT_DIR="dist"
OUT="${OUT_DIR}/${NAME}-${VERSION}.zip"

mkdir -p "$OUT_DIR"
rm -f "$OUT"

echo "==> Packaging $OUT"
zip -r "$OUT" \
  manifest.json \
  background.js \
  popup.html popup.css popup.js \
  options.html options.js \
  lib \
  -x '*.DS_Store' '*/.DS_Store' \
  > /dev/null

echo "==> Built:"
ls -lh "$OUT"
