# Evi M1 / Evi M1 Lite benchmarks

Measured on the maintainer machine (Windows, x86-64). Every number here is
from a real run in this repo - nothing is projected. Match logs live in
`evi/data/arena-*.json` (gitignored, regenerate with `trainer/arena.py`).

## Correctness

| Check | Result |
| --- | --- |
| `perft 5` from startpos | 4,865,609 (exact, matches reference) |
| UCI handshake (`uci`/`isready`/`go depth N`/`bestmove`) | native + wasm pass |
| wasm smoke test (`trainer/test_wasm.mjs`) | two bestmoves, pass |
| NNUE int16 vs float parity | mean 0.014 pawns, max 0.07 (4096 positions) |

## Speed

| Build | Metric | Value |
| --- | --- | --- |
| native, HCE | `bench` depth-12 suite | 29,254,958 nodes |
| native, HCE | search | ~220k-300k nps |
| native, NNUE h=256 | search | ~45k-160k nps (position dependent) |
| wasm32 (node JIT), NNUE h=128 | search | ~100k-215k nps |
| native | `perft 5` | 1.2 s (HCE) |

The NNUE delta between M1 (`h=256`) and Lite (`h=128`) is the whole point of
the split: Lite evaluates in roughly half the accumulator work, which shows
up directly as wasm nps.

## Match results (UCI arena, alternate colors, random openings)

| Match | Games | Time | Score | Elo diff |
| --- | --- | --- | --- | --- |
| Evi M1 vs Stockfish, `Skill Level=0` | 16 | 100 ms | 15.6% (2W 13L 1D) | -293 +/- 1140 |
| ... after doubling training data to 60k | 16 | 100 ms | 12.5% (2W 14L 0D) | -338 +/- 1121 |
| Evi M1 vs Stockfish, `Skill Level=0` | 10 | 500 ms | 15.0% (1W 8L 1D) | -301 +/- 1154 |
| Evi 64 king buckets vs Evi 16 buckets (same data, 25 MB net) | 12 | 100 ms | 50.0% (5W 5L 2D) | 0 +/- 223 |
| Evi M1 vs Stockfish, `Skill Level=0` - after 100k positions | 12 | 100 ms | 25.0% (3W 9L 0D) | -191 +/- 458 |
| Evi M1 vs Stockfish, `Skill Level=0` - after 130k positions, 40 games | 40 | 100 ms | 35.0% (13W 25L 2D) | -108 +/- 119 |

Kept 16 king buckets: the 64-bucket net is four times the size and bought
nothing measurable.

Stockfish at `Skill Level=0` is the weakest Stockfish setting (roughly 1300
Elo). The 95% CIs are wide because 10-16 game matches are noisy - the three
rows are statistically the same result. Longer time controls did not move
the needle, so the limit is understanding, not speed.

## Honest strength statement

Evi M1 is a from-scratch engine trained on 60k Stockfish-labelled positions.
That lands it around club-player strength, far from Stockfish, Lc0, Maia or
Komodo. It is not a 3500 Elo engine and this repo will not claim that
without rated games to back it. The pipeline is the knob: more labelled
positions, deeper labels, bigger nets and search tuning all move the number
up, and `trainer/` is set up to iterate exactly that loop.

Evi M1 Lite is the same code and net format at `h=128`, meant for the
in-page wasm worker: half the accumulator work, a 3.15 MB net, and it still
answers full-depth UCI searches in the smoke test.
