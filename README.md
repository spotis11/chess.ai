# chess.ai — Chess.com Helper

> Free, open-source Chrome extension that brings a **14-engine chess roster** — Evi M1 (default), Evi M1 Lite, Liner R2, Maia 3, Stockfish 18/19, Komodo Dragon, Leela Chess Zero, Berserk, Ethereal, Koivisto, RubiChess, Clover and Rodent IV — directly into [chess.com](https://chess.com). Best-move arrows, live evaluation, opponent prediction, and human-shaped strength control — all running locally in your browser.

<p align="center">
  <img src=".github/banner.png" alt="chess.ai banner" width="100%" />
</p>

<p align="center">
  <img src=".github/logo.png" alt="chess.ai logo" width="120" />
</p>

[![License: MIT](https://img.shields.io/badge/wrapper-MIT-blue.svg)](https://opensource.org/licenses/MIT)
[![Stockfish: GPL-3.0](https://img.shields.io/badge/stockfish-GPL--3.0-green.svg)](https://www.gnu.org/licenses/gpl-3.0.html)
[![Manifest V3](https://img.shields.io/badge/manifest-v3-purple.svg)](https://developer.chrome.com/docs/extensions/mv3/intro/)
[![Version](https://img.shields.io/badge/version-4.6.0-fuchsia.svg)](#releases)

---

## What it does

chess.ai is a content script + engine transport layer that injects real UCI chess engines into any chess.com board. No cloud, no API keys, no telemetry — the engines run entirely on your machine.

| Feature | Description |
|---|---|
| **14-engine roster** | Bundled Stockfish 19 Lite works out of the box; lc0, Komodo Dragon, Berserk, Ethereal, Koivisto, RubiChess, Clover and Rodent IV attach via the local UCI bridge. Evi M1 is the default (native via bridge, falls back to bundled wasm); Evi M1 Lite runs in-page as a wasm worker. |
| **Real engines, no wrappers** | Actual WASM engines and native UCI binaries — no fake "AI" layers. |
| **Best-move arrows** | Green = best move, blue = alternatives. Arrow brightness is weighted by relative move quality. |
| **Live evaluation** | Floating HUD with centipawn eval, depth, best line, and source (engine or opening book). |
| **Opponent prediction** | Searches the opponent's most likely replies (movetime-capped at 4s) so you see the next 2-3 plies. |
| **Lichess opening book** | Known book lines resolve instantly via the Lichess cloud-eval API — often 40+ depth before your engine finishes its first ply. |
| **Strength control** | UCI Skill Level (0–20) + per-engine UCI_Elo caps (1320–3190) so the engine plays like a real human at your target rating. |
| **MultiPV** | Top 3 principal variations shown side-by-side, ranked by quality. |
| **Stealth mode** | Hides the HUD and arrows the moment a screen share starts in Meet, Zoom web, Teams web, Discord web or Webex (getDisplayMedia hook on the meeting page), or instantly with `Ctrl+Shift+H`. Viewers see a plain chess.com board. |
| **Configurable depth** | Push depth to 22 for tournament analysis, or drop to 8 for instant feedback during live games. |

## Install (7 steps, ~90 seconds)

> Works in any Chromium browser: Chrome, Edge, Brave, Arc.

1. **Download** the latest `chess-ai-helper-v4.5.0.zip` from [Releases](../../releases/latest), or `git clone` this repo.
2. **Unzip** to a stable folder (you can't delete it later — Chrome loads from this path on every launch).
3. Open `chrome://extensions` in your address bar.
4. Flip **Developer mode** on (top-right toggle).
5. Click **Load unpacked** and select the unzipped folder (the one containing `manifest.json`).
6. Click the puzzle-piece icon in Chrome's toolbar and **pin** "Chess AI Helper".
7. Open any game or analysis board on chess.com — the HUD panel and best-move arrows appear automatically.

### Required chess.com settings

Go to **chess.com → Settings → Game** and set:

| Setting | Value |
|---|---|
| Move animation | **None** |
| Notation | **Figurine** |

Without these, board detection breaks.

## How it works

```
chess.com  →  content.js  →  engines/engine-manager.js  →  engine  →  HUD + arrows
   DOM         FEN builder      transport adapter          UCI/WASM     SVG overlay
```

1. The content script reads chess.com's React board, builds a 64-cell piece map, and infers side-to-move from the active clock.
2. The map + castling/en-passant rights are compiled into a standard FEN string.
3. The FEN is shipped through the engine manager, which boots a Web Worker (bundled WASM) or a bridge adapter (native UCI over WebSocket).
4. The engine returns best move, eval, and 3 principal variations.
5. Best lines render as SVG arrows + a draggable HUD panel.

**100% local · 0 server round-trips · 0 telemetry.**

## Repository structure

```
chess-ai-helper/
├── manifest.json              # Manifest V3 (4.5.0) — loads registry + manager before content.js
├── background.js              # Service worker (lifecycle, message routing, UCI bridge relay)
├── content.js                 # chess.com DOM probe, FEN builder, arrow renderer, EngineManager boot
├── engine.js                  # Legacy Web Worker bootstrap (bundled Stockfish loader)
├── stockfish.js               # Stockfish 19 lite (single-threaded, no COOP/COEP)
├── stockfish.wasm             # Stockfish WASM binary
├── popup.html                 # Settings UI (engine picker + per-engine options)
├── popup.js                   # Settings persistence + dynamic engine option controls
├── share-watch.js             # MAIN-world getDisplayMedia hook on meeting pages (Meet/Zoom/Teams/Discord/Webex)
├── share-state.js             # Isolated-world bridge: share events → storage.local
├── styles.css                 # HUD panel + arrow layer styles
├── engines/
│   ├── registry.js            # Engine metadata: IDs, transports, setoption defaults, Elo ranges
│   ├── engine-manager.js      # Transport layer — boots worker or bridge adapter, handles fallback
│   └── README.md              # Where to drop lc0, maia, stockfish18, komodo, rodent binaries
└── bridge/
    └── uci-bridge.js          # Zero-dep Node TCP→WebSocket relay for native UCI engines
```

## Privacy

- **No accounts.** No login, no sign-up, no API keys.
- **No telemetry.** No analytics, no tracking, no error reporting.
- **No network.** The only outbound request is to `lichess.org/api/cloud-eval` (optional, toggleable in settings) for opening book lookups. Everything else runs locally.
- **No data collection.** Your settings sync via Chrome's built-in `chrome.storage.sync` — that's it.

## Fair play warning

⚠️ **Autoplay (auto-making moves on chess.com) violates chess.com's Fair Play policy and will get your account banned.**

- Use autoplay only on a burner account.
- Raise delays to 1500–4000 ms.
- Enable the ELO cap.

A
