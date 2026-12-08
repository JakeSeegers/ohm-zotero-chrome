#!/bin/sh
set -eu

cd "$(dirname "$0")/.."

echo "==> Validating manifest.json"
node -e "JSON.parse(require('fs').readFileSync('manifest.json'))"

echo "==> Syntax-checking ES modules"
for f in background.js popup.js options.js options-gestures.js offscreen.js bookshelf.js lib/*.js lib/gesture/*.js; do
  node --check --input-type=module < "$f"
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
  options.html options.js options-gestures.js \
  offscreen.html offscreen.js \
  bookshelf.html bookshelf.css bookshelf.js \
  icons \
  lib \
  -x '*.DS_Store' '*/.DS_Store' \
  > /dev/null

echo "==> Built:"
ls -lh "$OUT"
