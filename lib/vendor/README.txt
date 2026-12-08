pdf.js 4.10.38 (pdfjs-dist), https://github.com/mozilla/pdf.js
Licensed under the Apache License 2.0 (see pdfjs-LICENSE.txt).
Files: build/pdf.min.mjs, build/pdf.worker.min.mjs, unchanged.

anthropic.mjs: @anthropic-ai/sdk 1.16.0 (Apache-2.0) and zod 4.6.7 (MIT), bundled with
esbuild from vendor-src/ by scripts/build-vendor.sh. Licence notices are at the end of the file.

supabase.js: @supabase/supabase-js 2.120.0 (MIT, see supabase-LICENSE.txt), the file dist/umd/supabase.js
from the npm package, unchanged. It sets window.supabase. Used by offscreen.html for the phone connection.

qrcode.mjs: qrcode-generator 2.0.4 by Kazuhiko Arase (MIT, licence in the file header), dist/qrcode.mjs
from the npm package, unchanged. Used by the options page for the pairing QR code.
