# Evi M1 build
# Requires zig 0.14+ on PATH or ZIG env var. No other build deps.
param(
  [switch]$Wasm,
  [switch]$Release
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$src = Join-Path $root "src"
$build = Join-Path $root "build"
New-Item -ItemType Directory -Force -Path $build | Out-Null

$zig = $env:ZIG
if (-not $zig) {
  $candidates = @(
    (Join-Path $root "..\tools\zig\zig-x86_64-windows-0.17.1\zig.exe"),
    "zig"
  )
  foreach ($c in $candidates) {
    if (Get-Command $c -ErrorAction SilentlyContinue) { $zig = $c; break }
  }
}
if (-not $zig) { throw "zig not found; set ZIG or install zig" }

$common = @(
  (Join-Path $src "board.c"), (Join-Path $src "bitboard.c"), (Join-Path $src "eval.c"),
  (Join-Path $src "movegen.c"), (Join-Path $src "nnue.c"), (Join-Path $src "search.c"),
  (Join-Path $src "uci.c"), (Join-Path $src "util.c")
)

if ($Wasm) {
  & $zig cc -target wasm32-freestanding -O2 -fno-builtin -DEVI_WASM -nostdlib `
    "-Wl,--no-entry" `
    "-Wl,--export=evi_init" "-Wl,--export=evi_uci_command" "-Wl,--export=evi_alloc" `
    "-Wl,--export=evi_set_stop" "-Wl,--export=evi_next_line" "-Wl,--export-memory" `
    "-Wl,--initial-memory=33554432" "-Wl,-z,stack-size=1048576" `
    -o (Join-Path $build "evi.wasm") @common (Join-Path $src "platform_wasm.c")
  if ($LASTEXITCODE -ne 0) { throw "wasm build failed" }
  Write-Host "built $build\evi.wasm"
} else {
  $flags = if ($Release) { @("-O3", "-flto") } else { @("-O2") }
  & $zig cc @flags -fno-builtin -std=c11 -Wall -Wextra -mno-stack-arg-probe -target x86_64-windows-gnu -nostdlib `
    "-Wl,--entry=mainCRTStartup" `
    -o (Join-Path $build "evi.exe") @common (Join-Path $src "platform_native.c") (Join-Path $src "main.c") -lkernel32
  if ($LASTEXITCODE -ne 0) { throw "native build failed" }
  Write-Host "built $build\evi.exe"
}
