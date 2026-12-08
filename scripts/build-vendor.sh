#!/bin/sh
# Rebuild lib/vendor/anthropic.mjs (Anthropic SDK + zod, bundled for the browser).
# Needs Node and network access to the npm registry. The result is committed, so
# building or loading the extension does not need this step.
set -eu
cd "$(dirname "$0")/../vendor-src"
npm install --no-audit --no-fund
npx esbuild anthropic-entry.mjs --bundle --format=esm --platform=browser --target=chrome120 \
  --minify --legal-comments=eof --outfile=../lib/vendor/anthropic.mjs
echo "Built lib/vendor/anthropic.mjs"
