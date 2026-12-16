#!/usr/bin/env bash
# Evi M1 build. zig 0.14+ on PATH or ZIG env var.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
SRC="$ROOT/src"
OUT="$ROOT/build"
mkdir -p "$OUT"
ZIG="${ZIG:-zig}"
COMMON=("$SRC/board.c" "$SRC/bitboard.c" "$SRC/eval.c" "$SRC/movegen.c" "$SRC/nnue.c" "$SRC/search.c" "$SRC/uci.c" "$SRC/util.c")

if [ "${1:-}" = "wasm" ]; then
  "$ZIG" cc -target wasm32-freestanding -O2 -fno-builtin -DEVI_WASM -nostdlib \
    -Wl,--no-entry \
    -Wl,--export=evi_init -Wl,--export=evi_uci_command -Wl,--export=evi_alloc \
    -Wl,--export=evi_set_stop -Wl,--export=evi_next_line -Wl,--export-memory \
    -Wl,--initial-memory=67108864 -Wl,-z,stack-size=1048576 \
    -o "$OUT/evi.wasm" "${COMMON[@]}" "$SRC/platform_wasm.c"
  echo "built $OUT/evi.wasm"
else
  "$ZIG" cc -O3 -flto -fno-builtin -std=c11 -Wall -Wextra -mno-stack-arg-probe -target x86_64-windows-gnu -nostdlib \
    -Wl,--entry=mainCRTStartup \
    -o "$OUT/evi" "${COMMON[@]}" "$SRC/platform_native.c" "$SRC/main.c" -lkernel32
  echo "built $OUT/evi"
fi

