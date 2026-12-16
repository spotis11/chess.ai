# Evi M1 build
# Requires zig 0.14+ on PATH, in tools/zig, or via the ZIG env var.
# No other build deps: zig bundles the compiler, linker and Windows libc stubs.
param(
  [switch]$Wasm,
  [switch]$Release
)
$ErrorActionPreference = "Stop"
$root = $PSScriptRoot
$src = Join-Path $root "src"
$build = Join-Path $root "build"
New-Item -ItemType Directory -Force -Path $build | Out-Null

# resolve zig: ZIG env var > tools/zig > PATH
$zig = $env:ZIG
if (-not $zig) {
  $local = Join-Path $root "..\tools\zig\zig-x86_64-windows-0.17.1\zig.exe"
  if (Test-Path $local) { $zig = (Resolve-Path $local).Path }
}
if (-not $zig) {
  $cmd = Get-Command zig -ErrorAction SilentlyContinue
  if ($cmd) { $zig = $cmd.Source }
}
if (-not $zig) { throw "zig not found; set ZIG, drop it in tools/zig, or install it" }

$common = @(
  (Join-Path $src "board.c"),
  (Join-Path $src "bitboard.c"),
  (Join-Path $src "eval.c"),
  (Join-Path $src "movegen.c"),
  (Join-Path $src "nnue.c"),
  (Join-Path $src "search.c"),
  (Join-Path $src "uci.c"),
  (Join-Path $src "util.c")
)

if ($Wasm) {
  $out = Join-Path $build "evi.wasm"
  $argsList = @(
    "cc", "-target", "wasm32-freestanding", "-O2", "-fno-builtin", "-DEVI_WASM", "-nostdlib",
    "-Wl,--no-entry",
    "-Wl,--export=evi_init", "-Wl,--export=evi_uci_command", "-Wl,--export=evi_alloc",
    "-Wl,--export=evi_set_stop", "-Wl,--export=evi_next_line", "-Wl,--export-memory",
    "-Wl,--initial-memory=67108864", "-Wl,-z,stack-size=1048576",
    "-o", $out
  ) + $common + @((Join-Path $src "platform_wasm.c"))
  & $zig @argsList
  if ($LASTEXITCODE -ne 0) { throw "wasm build failed" }
  Write-Host "built $out"
} else {
  $out = Join-Path $build "evi.exe"
  $opt = if ($Release) { @("-O3", "-flto") } else { @("-O2") }
  $argsList = @("cc") + $opt + @(
    "-fno-builtin", "-std=c11", "-Wall", "-Wextra", "-mno-stack-arg-probe",
    "-target", "x86_64-windows-gnu", "-nostdlib",
    "-Wl,--entry=mainCRTStartup",
    "-o", $out
  ) + $common + @(
    (Join-Path $src "platform_native.c"),
    (Join-Path $src "main.c"),
    "-lkernel32"
  )
  & $zig @argsList
  if ($LASTEXITCODE -ne 0) { throw "native build failed" }
  Write-Host "built $out"
}

