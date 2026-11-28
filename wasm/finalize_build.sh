#!/bin/bash
# Copy a fresh Emscripten build into the shipped Sol Rally filenames and
# reapply the JS patches. Always start from the raw bin/ output: patch_js.py
# is not idempotent.
set -e

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUILD_TYPE="${1:-Release}"
BIN="$ROOT/cmake_build/$BUILD_TYPE/bin"
WEB="$ROOT/wasm/web/game"

cp "$BIN/supertuxkart.js"  "$WEB/solrally.js"
cp "$BIN/supertuxkart.wasm" "$WEB/solrally.wasm"
if [ -f "$BIN/supertuxkart.worker.js" ]; then
  cp "$BIN/supertuxkart.worker.js" "$WEB/solrally.worker.js"
fi

python3 "$ROOT/wasm/patch_js.py" "$ROOT/wasm/fragments" "$WEB/solrally.js"

python3 - "$WEB/solrally.js" <<'PY'
import re, sys
p = sys.argv[1]
s = open(p).read()
# Emscripten emits wasmBinaryFile="supertuxkart.wasm" (the CMake target name),
# but the shipped filename is solrally.wasm. Accept either name so this stays
# correct even if a future build already uses the shipped name.
s = re.sub(r'wasmBinaryFile\s*=\s*"(?:supertuxkart|solrally)\.wasm"',
           'wasmBinaryFile="solrally.wasm"', s)
s = re.sub(r"wasmBinaryFile\s*=\s*'(?:supertuxkart|solrally)\.wasm'",
           "wasmBinaryFile='solrally.wasm'", s)
open(p, 'w').write(s)
PY

echo "=== finalized shipped files ==="
ls -lh "$WEB/solrally.js" "$WEB/solrally.wasm" "$WEB/solrally.worker.js" 2>/dev/null || true
grep -oE 'wasmBinaryFile="[^"]+"|websocket creation denied' "$WEB/solrally.js" | sort | uniq -c
echo "FINALIZE_COMPLETE"
