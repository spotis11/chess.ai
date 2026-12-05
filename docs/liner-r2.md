# Liner R2 — board study + engine design

Liner R2 is this extension's own engine entry: a fixed-budget thinker built
on the bundled Stockfish 19 Lite NNUE core, with a minimum 2-second think
budget, opponent-move prediction from the principal variation, and a
move selector whose weights are trained from your own recorded games.

## Chess.com board study (live probe, 2026-12-05)

Probed `https://www.chess.com/analysis` in a real browser tab:

| Fact | Value |
|---|---|
| Board element | `<wc-chess-board class="board" id="board-analysis-board">` |
| Size at probe | 544×544 px |
| Flipped | `false` (white at bottom) |
| Input locked | `board-disabled` class absent |
| Shadow DOM | none (light DOM, fully queryable) |
| Pieces | 32 × `<div class="piece …">` |
| Piece class shape | `piece br square-88`, `piece wp square-12` — `[wb][pnbrqk]` + `square-<file><rank>`, file/rank 1–8 |
| DOM order | h8 → a8, h7 → a7 … h1 → a1 (descending) |
| Coordinates | `svg.coordinates` with `text.coordinate-light/dark`, ranks 8→1 top-down, files a→h left-right, `viewBox="0 0 100 100"` |
| Extras | 3 × `.element-pool`, 1 × `.hover-square` |

This matches what `content.js` was built against (`readPieces()` parses
`square-(\d)(\d)` + piece-type classes), so no parser changes were needed.
One timing note: pieces render a beat after the board element appears
(first probe: 0 pieces; seconds later: 32). The existing settle gate
(two agreeing reads 90 ms apart) already absorbs that.

## How Liner R2 thinks

1. **Core** — bundled Stockfish 19 Lite WASM (NNUE), single-threaded
   (chess.com sends no COOP/COEP, so `SharedArrayBuffer` threads are
   unavailable in-page). Same core as the fallback engine; Liner R2 is the
   *configure-and-budget layer* on top, not a rebranded binary.
2. **Budget** — every search runs `go depth <STATE.depth> movetime 2500`
   (registry `thinkMs: 2500`, hard floor 2000 ms enforced in
   `linerMovetimeMs()`). Depth 22 is the ceiling; the 2.5 s movetime is
   the binding cap on most positions, so a think is never instant and
   never runs away for 10–20 s on a changing board. MultiPV 5 on our
   turn (selector material), 3 on the opponent's turn.
3. **Best move** — rank 1 of the PV list, verified against the side to
   move (`verifyMoveForSide`) and re-checked at fire time (exact position
   signature + site clock cross-check) before any move is played.
4. **Opponent prediction** — from the same PV, shown in the HUD `Predict`
   row only (never drawn as an arrow): on our turn it's ply 2 of the best
   line (their most likely reply to our best move); on their turn it's
   PV[0] (their best move). Gated by the existing `showPrediction`
   setting.
5. **Arrows stay viewer-only** — green/blue arrows render only for the
   local player's moves (`arrowsOnlyMyTurn`), on an inert,
   `pointer-events:none` SVG overlay that never mutates the page.

## Training loop

Liner R2 improves from your games, not from a magic offline corpus:

1. Every confirmed own move is recorded (`recordOwnMoveTraining`):
   chosen UCI, PV rank, centipawn loss vs rank 1, phase, engine, ply.
   Stored in-memory + `chrome.storage.local` (`aiTraining.v1`); inspect
   or clear via `window.__chessAiTraining` in the page console.
2. Export the log: `copy(JSON.stringify(window.__chessAiTraining.log))`
   in the console, save it as `training-log.json`.
3. Train: `node scripts/train-liner-r2.mjs training-log.json` writes
   `engines/liner-r2/tuned-weights.json` — per-phase (opening /
   middlegame / endgame) selector weights derived from measured
   centipawn loss per rank.
4. The content script loads those weights at boot and uses them in the
   weighted move selector. No data yet → baseline weights
   (25% rank 1 / 60% rank 2 / 15% rank 3), identical to before.

Honest limit: nobody trains a from-scratch network that beats Stockfish
in a browser extension session. Liner R2's strength is Stockfish NNUE
search inside a disciplined 2.5 s budget; the trained part is the move
*selection* layer on top of it, tuned on real recorded games.

## Files

- `engines/registry.js` — `linerR2` spec (`thinkMs`, options, Elo range)
- `content.js` — `linerMovetimeMs()`, prediction restore, weights loader
- `scripts/train-liner-r2.mjs` — offline trainer (zero dependencies)
- `engines/liner-r2/tuned-weights.json` — trained selector weights
- `assets/liner-logo-512.png` — Liner logo (tryliner.tech/icons/icon-512.png)
