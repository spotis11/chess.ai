// content.js - chess.com board assist, v4.0.0
// rebuilt against real chess.com DOM (researched from jameslinimk/chess-com-cheater,
// ferdianhafid/chesscheat-pro, psyyke/A.C.A.S).
//
// engine: stockfish 19 lite single-threaded (no COOP/COEP needed, chess.com doesn't
// send those headers so multi-thread is impossible).
// openings: lichess cloud-eval API (instant 40+ depth in book lines).
// strength: UCI Skill Level + UCI_Elo cap so moves look human.
// multiPV: top 3 moves drawn with opacity by relative quality.
// autoplay: programmatic board API (board.move / __chessboard__ / React fiber)
//           probed first, falling back to a MAIN-world PointerEvent sequence
//           dispatched via chrome.scripting.executeScript. no chrome.debugger,
//           no CDP, no yellow banner, no debugger permission.
//
// v4.0.0 fixes:
//  - turn detection rebuilt. the .node parity count lies on the new React board
//    (variation nodes get counted, opponent rows mismatch). primary signal is
//    now the running clock (clock-player-turn on clock-bottom/clock-top), with
//    ply parity demoted to fallback. this was the autoplay line-killer.
//  - en passant square is now written into the FEN (was always '-'). an engine
//    that cannot see an ep capture misreads the position and can return an
//    illegal move, which then fails every injector tier.
//  - engine stop-drain is real now: when a search is running we poll for the
//    stale bestmove instead of firing blind after 50ms ("did not respond to
//    stop, forcing new search" is gone).
//  - opponent-turn analysis is movetime-capped at 4000ms. previously the depth
//    22 search ran 10-20+ seconds, the opponent moved, the result was discarded,
//    and the CPU fought itself.
//  - autoplayMinDelay / autoplayMaxDelay are wired in (they existed in the
//    popup and did nothing).
//  - deep-think spikes: 6% of moves take 6-15s like a real player going into
//    the tank on a complex position.
//
// v4.0.4 fixes (autoplay moved a piece but the site kept the turn):
//  - a move is no longer credited on "the from-square is empty". chess.com's
//    board.game.move()/makeMove()/__chessboard__ paths mutate the LOCAL game
//    model: the piece slides on screen, the server never sees it, and the site
//    still shows your turn. every api path now reads the site's own receipt
//    back (the mover's clock must stop). a local-only move is undone and the
//    injector falls through to a real pointer drag, which the site processes.
//  - the move must also LAND: from-square empty AND destination occupied, polled
//    for 500ms so an in-flight animation is not mistaken for a rejected move.
//  - one autoplay move per settled position (signature latch, 20s expiry).
//    a rejected move that still slid a piece used to read as "our turn again"
//    and fire a second time for the same ply.
//  - auto side is read from the page (bottom/top player vs signed-in username)
//    before falling back to the flip flag, so a manually flipped board no longer
//    makes autoplay play the opponent's moves.
//  - scheduling is vetoed when the site clock disagrees with the inferred turn.
//
// v4.0.5 fix (castling never landed):
//  - stockfish reports castling in UCI form (e1h1 / e1a1 - king square to rook
//    square). chess.com's board wants the king's real destination (g1 / c1).
//    the drag was dropping the king on its own rook, getting rejected, and
//    snapping back, so e1h1 burned both drag attempts, fell through to the
//    local-only api, and the ply died. every move is now rewritten to the UI
//    form before it is measured, injected, or marked as played.
//
// v4.0.3 fixes (autoplay stalled after the first move):
//  - turn is now inferred from the board delta: the side that was to move is
//    the side that moved, so the next turn is the other side. one ply, one
//    flip, no clock, no parity, no move-list lag. this is the primary signal.
//  - the justPlayed marker is one-shot and expires. it used to stay live for
//    as long as the moved piece sat on its destination square, which forced
//    "turn = opponent" forever and stopped autoplay on the next turn.
//  - last-move highlight now outranks the clock (the clock classes leak a
//    stale side in bot games; the repeated turn-truth log lines were it).
//  - autoplay execution is single-flight, the scheduled position signature is
//    checked at fire time, and a miss retries twice with backoff. the next
//    settled pass owns the post-move position, so it cannot double-fire.

const BOARD_ASSIST_VERSION = '4.7.1';
console.log('%c[Chess AI Helper] v' + BOARD_ASSIST_VERSION + ' LOADED', 'background:linear-gradient(135deg,#0f2027,#203a43,#2c5364);color:#00f5d4;font-weight:bold;padding:3px 8px;border-radius:4px;font-size:13px;');

(() => {
  const STATE = {
    enabled: true,
    depth: 22,               // MAX depth for analysis - smartest possible
    multiPV: 3,
    skillLevel: 20,          // 0-20, 20 = max strength (always)
    useEloLimit: false,
    elo: 1500,
    useCloudEval: true,
    showArrow: true,
    showEval: true,
    showPrediction: true,    // show opponent's predicted next move
    arrowsOnlyMyTurn: true,
    autoplay: false,
    autoplayMinDelay: 0,     // INSTANT - 0ms
    autoplayMaxDelay: 0,     // INSTANT - 0ms
    autoplaySide: 'auto',
    autoplayDepth: 8,        // fast depth for instant autoplay moves
    engine: null,
    engineReady: false,
    engineId: 'evim1',   // registry id currently selected (Evi M1 flagship; falls back to bundled wasm)
    engineName: 'Evi M1',
    engineOptions: {},             // { [engineId]: { [uciOption]: value } }
    tunedWeights: null,            // liner-r2 trained selector weights (engines/liner-r2/tuned-weights.json)
    bridgePort: 8765,              // native bridge (Komodo / Rodent / lc0)
    thinking: false,
    lastFen: null,
    panel: null,
    pendingAutoMove: null,
    autoInFlight: false,       // one execution at a time
    boardSignature: null,      // 64-cell piece map of the last settled position
    knownTurn: null,           // verified side to move for boardSignature
    lastKnownTurn: null,     // last turn detection that survived verification
    lastPrediction: null,    // {move, side, at} most recent HUD prediction
    keepArrowOnOpponentTurn: true, // keep the arrow visible through their move
    stealth: false,          // manual stealth: hide HUD + arrows
    stealthOnShare: true,    // auto-stealth while a screen capture is live
    lastArrow: null,         // {pvs, flipped, at} last drawn viewer arrow
    lockedAutoSide: null,    // resolved player side, locked per game
    authoritativeSide: null, // colour from chess.com's own game object (MAIN-world probe)
    sideProbeAt: 0,          // last PROBE_SIDE attempt
    sideProbeBusy: false,
    alwaysBestMove: true,    // strength-first: never detour off rank 1
    justPlayed: null,        // {from,to,char,moverSide,at} of our last landed move
    autoDoneSig: null,       // position autoplay already fired on - one shot per ply
    autoDoneAt: 0,           // when that one shot was taken (latch expiry)
    turnConfidence: null,    // how the current turn was derived: delta | marker | check | guess
    clockVetoSig: null,      // position where the site clock disagreed with a verified turn
    clockVetoAt: 0,          // when that disagreement was first seen (grace window)
    forceDrag: false,        // api path moved the piece locally, site never took it
    tryApiFirst: false,      // real pointer input is the default; api only if opted in
    debug: true
  };

  const FILES = 'abcdefgh';
  const log = (...a) => { if (STATE.debug) console.log('[board-assist]', ...a); };

  // ============================================================
  // board reading
  // ============================================================
  function getBoardEl() {
    return document.querySelector('wc-chess-board')
        || document.querySelector('chess-board')
        || document.querySelector('.board-board');
  }

  // chess.com/analysis (and the game-review board) is a sandbox: no clocks,
  // no opponent, both sides playable. every "is it my turn" gate must stay
  // open there or arrows blink on half the positions. detection is by board
  // id or path only - never by "no clock present", which is also true while a
  // live game is still loading.
  function isAnalysisBoard() {
    try {
      const boardEl = getBoardEl();
      if (boardEl && boardEl.id === 'board-analysis-board') return true;
      if (typeof location !== 'undefined' && /^\/analysis(\/|$)/.test(location.pathname)) return true;
      if (typeof location !== 'undefined' && /^\/games\/analysis(\/|$)/.test(location.pathname)) return true;
    } catch (_) {}
    return false;
  }

  function isFlipped(boardEl) {
    if (!boardEl) return false;
    try {
      if (boardEl.classList &&
          (boardEl.classList.contains('flipped') || boardEl.classList.contains('orientation-black'))) {
        return true;
      }
      // chess.com has shipped the marker as an attribute as well as a class
      // ("flipped", "flipped=true", orientation/board-orientation="black").
      // only checking the class made black-at-bottom look unflipped: arrows
      // went to the opponent's side, autoSide inverted, clock mapping inverted.
      const attrs = ['flipped', 'orientation', 'data-orientation', 'board-orientation'];
      for (const a of attrs) {
        const v = boardEl.getAttribute && boardEl.getAttribute(a);
        if (v === null || v === undefined) continue;
        const s = String(v).toLowerCase();
        if (a === 'flipped') {
          if (s !== 'false' && s !== '0' && s !== 'no') return true;
        } else if (s === 'black' || s === 'b' || s === 'true') {
          return true;
        }
      }
      // geometry probe: compare a piece's rendered position against its
      // algebraic square class (square-FR). survives any marker rename.
      const pieces = boardEl.querySelectorAll('.piece[class*="square-"]');
      const limit = Math.min(pieces.length, 4);
      for (let i = 0; i < limit; i++) {
        const piece = pieces[i];
        const m = (piece.className || '').match(/square-(\d)(\d)/);
        if (!m) continue;
        const file = parseInt(m[1], 10) - 1; // 0..7 from file a
        const rank = parseInt(m[2], 10) - 1; // 0..7 from rank 1
        const br = boardEl.getBoundingClientRect();
        const pr = piece.getBoundingClientRect();
        if (br.width <= 0 || br.height <= 0 || pr.width <= 0 || pr.height <= 0) continue;
        const sq = Math.min(br.width, br.height) / 8;
        if (sq <= 0) continue;
        const col = Math.floor((pr.left + pr.width / 2 - br.left) / sq);
        const row = Math.floor((pr.top + pr.height / 2 - br.top) / sq);
        if (col < 0 || col > 7 || row < 0 || row > 7) continue;
        const normalCol = file, normalRow = 7 - rank;
        const flipCol = 7 - file, flipRow = rank;
        const isNormal = (col === normalCol && row === normalRow);
        const isFlip = (col === flipCol && row === flipRow);
        if (isFlip && !isNormal) return true;
        if (isNormal && !isFlip) return false;
      }
    } catch (_) {}
    return false;
  }

  function readPieces(boardEl) {
    const out = [];
    const els = boardEl.querySelectorAll('.piece');
    const rect = boardEl.getBoundingClientRect();
    const sq = Math.min(rect.width, rect.height) / 8;
    const flipped = isFlipped(boardEl);
    els.forEach(el => {
      const cls = el.className || '';
      // chess.com: class="piece wp square-11" or "piece bn square-67"
      const sm = cls.match(/square-(\d)(\d)/);
      let coord = null;
      if (sm) {
        coord = { file: parseInt(sm[1]) - 1, rank: parseInt(sm[2]) - 1 };
      } else {
        // fallback: parse transform: translate(Xpx, Ypx)
        const style = el.getAttribute('style') || '';
        const tm = /translate\(\s*([\d.-]+)px\s*,\s*([\d.-]+)px\s*\)/.exec(style)
                || /translate3d\(\s*([\d.-]+)px\s*,\s*([\d.-]+)px/.exec(style);
        if (tm && sq > 0) {
          const x = parseFloat(tm[1]), y = parseFloat(tm[2]);
          let file, rank;
          if (!flipped) { file = Math.round(x / sq); rank = 7 - Math.round(y / sq); }
          else { file = 7 - Math.round(x / sq); rank = Math.round(y / sq); }
          coord = { file, rank };
        }
      }
      if (!coord) return;
      const ch = pieceChar(el, cls);
      if (!ch) return;
      if (coord.file < 0 || coord.file > 7 || coord.rank < 0 || coord.rank > 7) return;
      out.push({ file: coord.file, rank: coord.rank, char: ch });
    });
    return out;
  }

  function pieceChar(el, cls) {
    // chess.com uses classes like "wp", "bn", "bq", "wk"
    const m = cls.match(/\b([wb])([pnbrqk])\b/);
    if (m) {
      const c = m[2];
      return m[1] === 'w' ? c.toUpperCase() : c.toLowerCase();
    }
    // fallback: piece-type / piece-color attrs (older chess.com)
    const type = (el.getAttribute && (el.getAttribute('piece-type') || el.getAttribute('data-piece'))) || '';
    const color = (el.getAttribute && (el.getAttribute('piece-color') || el.getAttribute('data-color'))) || '';
    if (type && color) {
      const map = {p:'p',n:'n',b:'b',r:'r',q:'q',k:'k'};
      const t = map[(type||'').toLowerCase()[0]];
      if (!t) return null;
      return color.toLowerCase().startsWith('w') ? t.toUpperCase() : t.toLowerCase();
    }
    return null;
  }

  function boardToFEN(pieces, turn, epSquare) {
    const grid = Array.from({length: 8}, () => Array(8).fill(null));
    for (const p of pieces) {
      if (p.file >= 0 && p.file < 8 && p.rank >= 0 && p.rank < 8) grid[7 - p.rank][p.file] = p.char;
    }
    let fen = '';
    for (let r = 0; r < 8; r++) {
      let empty = 0;
      for (let f = 0; f < 8; f++) {
        if (!grid[r][f]) { empty++; continue; }
        if (empty) { fen += empty; empty = 0; }
        fen += grid[r][f];
      }
      if (empty) fen += empty;
      if (r < 7) fen += '/';
    }
    let castle = '';
    const find = (ch, f, r) => pieces.some(p => p.char === ch && p.file === f && p.rank === r);
    if (find('K', 4, 0) && find('R', 7, 0)) castle += 'K';
    if (find('K', 4, 0) && find('R', 0, 0)) castle += 'Q';
    if (find('k', 4, 7) && find('r', 7, 7)) castle += 'k';
    if (find('k', 4, 7) && find('r', 0, 7)) castle += 'q';
    if (!castle) castle = '-';
    return `${fen} ${turn} ${castle} ${epSquare || '-'} 0 1`;
  }

  // true if `color`'s king is attacked. used to catch a wrong side-to-move
  // before the FEN reaches the engine: chess.com's clock occasionally lags
  // one ply, and a FEN with the OPPONENT's king in check is illegal
  // ("King can be captured") and kills the wasm worker.
  function kingAttacked(pieces, color) {
    const king = pieces.find(p => p.char === (color === 'w' ? 'K' : 'k'));
    if (!king) return false;
    const at = {};
    for (const p of pieces) at[p.file + ',' + p.rank] = p.char;
    const own = (f, r) => {
      const c = at[f + ',' + r];
      return c && (color === 'w' ? c === c.toUpperCase() : c === c.toLowerCase());
    };
    const enemy = (f, r) => {
      const c = at[f + ',' + r];
      return c && (color === 'w' ? c === c.toLowerCase() : c === c.toUpperCase());
    };
    const kf = king.file, kr = king.rank;
    for (const p of pieces) {
      if (own(p.file, p.rank)) continue;
      const type = p.char.toLowerCase();
      const df = kf - p.file, dr = kr - p.rank;
      if (type === 'p') {
        const dir = p.char === 'P' ? 1 : -1;
        if (dr === dir && Math.abs(df) === 1) return true;
      } else if (type === 'n') {
        if ((Math.abs(df) === 1 && Math.abs(dr) === 2) ||
            (Math.abs(df) === 2 && Math.abs(dr) === 1)) return true;
      } else if (type === 'k') {
        if (Math.abs(df) <= 1 && Math.abs(dr) <= 1) return true;
      } else {
        const dirs = [];
        if (type === 'b' || type === 'q') {
          dirs.push([1,1],[1,-1],[-1,1],[-1,-1]);
        }
        if (type === 'r' || type === 'q') {
          dirs.push([1,0],[-1,0],[0,1],[0,-1]);
        }
        for (const [sf, sr] of dirs) {
          let f = p.file + sf, r = p.rank + sr;
          while (f >= 0 && f < 8 && r >= 0 && r < 8) {
            if (f === kf && r === kr) return true;
            if (at[f + ',' + r]) break;
            f += sf; r += sr;
          }
        }
      }
    }
    return false;
  }

  // a legal position can never leave the side NOT to move in check. if it is,
  // the inferred side-to-move is a ply behind the board and must be flipped.
  function turnWrongByCheck(pieces, turn) {
    return kingAttacked(pieces, turn === 'w' ? 'b' : 'w');
  }

  // reject FENs the engine aborts on. during a promotion render the board can
  // briefly show a pawn on rank 8 (or a king already captured), and stockfish
  // answers by exiting the whole wasm worker:
  //   "Unsupported position. King can be captured."
  //   "Unsupported position. Pawns on the first or eighth rank."
  // returning {ok,why} lets callers skip the pass instead of killing the engine.
  function validateFen(fen) {
    if (!fen || typeof fen !== 'string') return { ok: false, why: 'empty' };
    const parts = fen.trim().split(/\s+/);
    if (parts.length < 4) return { ok: false, why: 'shape' };
    const rows = parts[0].split('/');
    if (rows.length !== 8) return { ok: false, why: 'ranks' };
    let wk = 0, bk = 0;
    for (let r = 0; r < 8; r++) {
      let width = 0;
      for (const ch of rows[r]) {
        if (ch >= '1' && ch <= '8') { width += ch.charCodeAt(0) - 48; continue; }
        width++;
        if (ch === 'K') wk++;
        else if (ch === 'k') bk++;
        else if ((ch === 'P' || ch === 'p') && (r === 0 || r === 7)) {
          return { ok: false, why: 'pawn on back rank' };
        }
      }
      if (width !== 8) return { ok: false, why: 'rank width' };
    }
    if (wk !== 1 || bk !== 1) return { ok: false, why: 'kings ' + wk + '/' + bk };
    if (parts[1] !== 'w' && parts[1] !== 'b') return { ok: false, why: 'side' };
    return { ok: true };
  }

  // en passant square for the FEN. detectable from chess.com's last-move
  // highlight pair: the opponent just double-pushed a pawn iff one highlighted
  // square is empty and the other holds a pawn, same file, two ranks apart,
  // pawn color opposite to the side now to move.
  function detectEpSquare(pieces, turn, boardEl) {
    if (!boardEl) return null;
    const squares = boardEl.querySelectorAll('.highlight, .last-move-highlight, [class*="last-move"]');
    if (!squares || squares.length < 2) return null;
    const parsed = [];
    for (const sq of squares) {
      const m = (sq.className || '').match(/square-(\d)(\d)/);
      if (!m) parsed.push(null);
      else {
        const file = parseInt(m[1]) - 1;
        const rank = parseInt(m[2]) - 1;
        parsed.push({ file, rank, piece: pieces.find(p => p.file === file && p.rank === rank) || null });
      }
    }
    // castling paints 3+ squares and some builds append stale highlights, so
    // find the empty-from / pawn-to pair anywhere in the set instead of assuming
    // the first two squares are the last move.
    const empties = parsed.filter(p => p && !p.piece);
    const pawns = parsed.filter(p => p && p.piece && p.piece.char.toLowerCase() === 'p');
    for (const from of empties) {
      for (const to of pawns) {
        if (from.file !== to.file || Math.abs(to.rank - from.rank) !== 2) continue;
        // the double-push must have been by the side NOT to move
        const moverIsWhite = to.piece.char === to.piece.char.toUpperCase();
        if (moverIsWhite && turn !== 'b') continue;
        if (!moverIsWhite && turn !== 'w') continue;
        const epRank = (from.rank + to.rank) / 2; // 0-based behind the pawn
        return FILES[from.file] + (epRank + 1);
      }
    }
    return null;
  }

  function detectTurn(flipped, pieces, boardEl) {
    // PRIMARY: the running clock. chess.com marks the clock of the side to move
    // with clock-player-turn. the bottom clock belongs to the player we play as
    // (bottom = me). this survives SPA staleness, variation nodes, everything a
    // raw .node count chokes on.
    const bottomClock = document.querySelector('.clock-bottom')
                     || document.querySelector('.player-bottom clock')
                     || document.querySelector('clock-component.clock-bottom');
    const topClock = document.querySelector('.clock-top')
                  || document.querySelector('.player-top clock')
                  || document.querySelector('clock-component.clock-top');
    let clockTurn = null;
    if (bottomClock && topClock) {
      const bActive = bottomClock.classList.contains('clock-player-turn');
      const tActive = topClock.classList.contains('clock-player-turn');
      if (bActive && !tActive) clockTurn = flipped ? 'b' : 'w';
      else if (tActive && !bActive) clockTurn = flipped ? 'w' : 'b';
      // both flagged = class leak (clock class lingers a beat after a move) or
      // neither has the class — no signal either way, fall through.
    }

    // SECONDARY: the board itself. chess.com paints two last-move highlights:
    // an empty from-square and a to-square holding the piece that moved. the
    // mover is that piece's color; the side to move is the other one. this
    // shows even in bot/computer games where clocks and move-list parity lie,
    // and it is why the v3 logs saw 'w' right after our own move (parity was
    // counting a not-yet-rendered move list).
    let highlightTurn = null;
    if (boardEl && pieces) {
      const squares = boardEl.querySelectorAll('.highlight, .last-move-highlight, [class*="last-move"]');
      if (squares && squares.length >= 2) {
        let fromSq = null, toSq = null;
        for (const sq of squares) {
          const m = (sq.className || '').match(/square-(\d)(\d)/);
          if (!m) continue;
          const file = parseInt(m[1]) - 1, rank = parseInt(m[2]) - 1;
          const piece = pieces.find(p => p.file === file && p.rank === rank);
          if (!piece && !fromSq) fromSq = { file, rank };
          else if (piece && !toSq) toSq = piece;
        }
        if (fromSq && toSq) {
          const moverIsWhite = toSq.char === toSq.char.toUpperCase();
          highlightTurn = moverIsWhite ? 'b' : 'w';
        }
      }
    }

    // TERTIARY: ply parity from the move list main line. each visible .node is
    // one ply. even count = white to move. can be stale for a beat right after
    // a move lands, which is exactly when it must not be trusted.
    let pliesByMoveList = null;
    const sels = [
      'wc-vertical-move-list .node',
      '.move-list-wrapper-component .node',
      '.main-line-container .node',
      '.main-line-row .node',
      '.vertical-move-list .node',
      '.move-list .node'
    ];
    for (const s of sels) {
      const nodes = document.querySelectorAll(s);
      if (nodes.length) {
        pliesByMoveList = nodes.length;
        break;
      }
    }
    const parityTurn = (pliesByMoveList === null) ? null
                     : ((pliesByMoveList % 2 === 0) ? 'w' : 'b');

    // consensus: board highlights (live DOM, no SPA lag) > clock (classes can
    // leak a stale side for many seconds in bot games) > ply parity
    // (stale-prone) > remembered turn > start position.
    if (highlightTurn) return highlightTurn;
    if (clockTurn) return clockTurn;
    if (parityTurn) return parityTurn;
    if (STATE.lastKnownTurn) return STATE.lastKnownTurn;
    // absolute fallback
    return 'w';
  }

  // ---- board state tracking ------------------------------------------------
  // a 64-cell map of the current pieces, index = (7 - rank) * 8 + file, so it
  // compares row-major exactly like the FEN body. two snapshots that differ
  // somewhere mean exactly one move was made between them.
  function piecesSignature(pieces) {
    const sig = new Array(64).fill(null);
    for (const p of pieces) {
      if (p.file >= 0 && p.file < 8 && p.rank >= 0 && p.rank < 8) {
        sig[(7 - p.rank) * 8 + p.file] = p.char;
      }
    }
    return sig;
  }

  function signatureDiff(a, b) {
    let n = 0;
    for (let i = 0; i < 64; i++) if (a[i] !== b[i]) n++;
    return n;
  }

  function sigKey(sig) {
    return sig.join(',');
  }

  // ---- ply tracking + self-training log (session-local, nothing leaves the page)
  let totalPlies = 0; // unique plies seen this game; feeds timing fatigue + training data
  let gameBaseSig = null; // start-of-game signature, so resets can clear the log
  const trainingLog = []; // in-memory record of our own moves for later export
  const TRAINING_LOG_MAX = 4096;

  // per-engine self-tuning. every persisted own move lands in a bucket keyed
  // by engine + phase; we track mean centipawn loss and use the worst bucket
  // to nudge which engine gets used by default. persists in chrome.storage
  // .local so the picker remembers what has been working across sessions.
  const TRAINING_KEY = 'aiTraining.v1';
  let trainingState = { engines: {}, pickedEngine: null };
  try { chrome.storage.local.get(TRAINING_KEY, (s) => { if (s && s[TRAINING_KEY]) trainingState = s[TRAINING_KEY]; }); } catch (_) {}

  function gamePhase(totalMoves) {
    if (totalMoves < 20) return 'opening';
    if (totalMoves < 60) return 'middlegame';
    return 'endgame';
  }

  function phaseOf(boardEl) {
    let pieces = 0;
    try { pieces = readPieces(boardEl).length; } catch (_) {}
    return pieces > 24 ? 'opening' : (pieces > 14 ? 'middlegame' : 'endgame');
  }

  function saveTrainingState() {
    try { chrome.storage.local.set({ [TRAINING_KEY]: trainingState }); } catch (_) {}
  }

  // fresh game / reload: every one-shot latch from the previous match must
  // die here or the first moves of the new game get eaten by old state
  // (autoDoneSig blocks the first position, justPlayed flips a turn that
  // never happened, a pending autoplay timer fires on the old board).
  function resetGameState() {
    totalPlies = 0;
    trainingLog.length = 0;
    STATE.justPlayed = null;
    STATE.autoDoneSig = null;
    STATE.autoDoneAt = 0;
    STATE._bulletInstantSig = null;
    STATE._bulletBest = null;
    STATE.autoRetry = 0;
    STATE.lastPrediction = null;
    STATE.lastArrow = null;
    STATE.humanMoveCounter = 0;
    STATE.nextHumanMoveAt = 8 + Math.floor(Math.random() * 8);
    STATE.lastAutoMoveFrom = null;
    STATE._crashedFen = null;
    STATE._lastPlies = null;
    STATE.lockedAutoSide = null;
    STATE.clockVetoSig = null;
    STATE.clockVetoAt = 0;
    STATE.turnConfidence = null;
    STATE._sideProbe = { key: '', at: 0, side: null };
    STATE.authoritativeSide = null; // re-ask chess.com on a new game (colour may change)
    probeAuthoritativeSide(true);
    if (STATE.pendingAutoMove) {
      clearTimeout(STATE.pendingAutoMove);
      STATE.pendingAutoMove = null;
    }
    log('new game detected - per-game state reset');
  }

  // ---- opponent-move prediction: confidence + measured hit rate ----
  // accuracy lives in the same persistent training state: hits/misses are
  // only counted when the side we predicted for actually made the move.
  function predictionConfidence(pvs) {
    if (!pvs || pvs.length < 2) return 'sure';
    const a = pvs[0].cp, b = pvs[1].cp;
    if (a === null || a === undefined || b === null || b === undefined) return '--';
    const gap = Math.abs(a - b);
    if (gap >= 150) return 'high';
    if (gap >= 60) return 'med';
    return 'low';
  }

  function predictionAccuracyLabel() {
    const p = trainingState.pred;
    const n = p ? (p.hits + p.misses) : 0;
    if (n < 5) return '';
    return Math.round((p.hits / n) * 100) + '%';
  }

  // score the last prediction against the move that actually landed.
  // only counts when the mover is the side the prediction was for; otherwise
  // the position changed because of our own move and the prediction is moot.
  function recordPredictionOutcome(boardEl, turnNow) {
    const lp = STATE.lastPrediction;
    if (!lp || !lp.move || lp.move.length < 4) return;
    if (Date.now() - (lp.at || 0) > 120000) { STATE.lastPrediction = null; return; }
    const key = lastMoveHighlightKey(boardEl);
    if (!key) return; // no verifiable last move: do not invent a miss
    const mover = turnNow === 'w' ? 'b' : 'w';
    // not the side we predicted for yet (e.g. our own move landed) - keep the
    // prediction alive until they actually move, it was about their next move.
    if (lp.side && lp.side !== mover) return;
    STATE.lastPrediction = null;
    const predKey = [lp.move.slice(0, 2), lp.move.slice(2, 4)].sort().join('');
    const p = trainingState.pred || (trainingState.pred = { hits: 0, misses: 0 });
    if (predKey === key) p.hits++; else p.misses++;
    saveTrainingState();
    log('prediction', predKey === key ? 'HIT' : 'MISS', 'pred', lp.move, 'actual', key,
      'rate', predictionAccuracyLabel() || '(n<5)');
  }

  // softmax over the top PVs: rank order gives the engine's best move, but
  // the opponent's real choice spreads across the top few. temperature
  // 120 cp approximates a strong-but-human spread (Maia-style, cheap).
  function predictFromPvs(pvs) {
    if (!pvs || !pvs.length) return null;
    const T = 120;
    const scored = [];
    pvs.slice(0, 6).forEach((pv) => {
      const mv = pv.moves && pv.moves[0];
      if (!mv || mv.length < 4) return;
      const cp = pv.mate !== null && pv.mate !== undefined
        ? (pv.mate > 0 ? 100000 - pv.mate * 100 : -100000 - pv.mate * 100)
        : (pv.cp || 0);
      scored.push({ move: mv, cp });
    });
    if (!scored.length) return null;
    const max = Math.max.apply(null, scored.map(s => s.cp));
    const ex = scored.map(s => ({ move: s.move, w: Math.exp((s.cp - max) / T) }));
    const sum = ex.reduce((n, s) => n + s.w, 0) || 1;
    const ranked = ex.map(s => ({ move: s.move, prob: s.w / sum })).sort((a, b) => b.prob - a.prob);
    return { best: ranked[0].move, prob: ranked[0].prob, top: ranked.slice(0, 3) };
  }

  // write the Predict row: move · probability · confidence · measured accuracy.
  function updatePredictionField(pvs, ourTurn, turn) {
    if (!STATE.showPrediction) { setField('pred', '--'); return; }
    let predictedMove = null;
    let prob = null;
    if (!ourTurn) {
      const p = predictFromPvs(pvs);
      if (p) { predictedMove = p.best; prob = p.prob; }
    } else if (pvs && pvs[0] && pvs[0].moves && pvs[0].moves[1]) {
      predictedMove = pvs[0].moves[1]; // their likely reply to our best move
    }
    if (!predictedMove || predictedMove.length < 4) { setField('pred', '--'); return; }
    const conf = predictionConfidence(pvs);
    const acc = predictionAccuracyLabel();
    const probTxt = prob !== null ? ' ' + Math.round(prob * 100) + '%' : '';
    setField('pred', predictedMove.slice(0, 2) + '-' + predictedMove.slice(2, 4) + probTxt + ' · ' + conf + (acc ? ' · ' + acc : ''));
    // attribute to the side the prediction is about: on our turn it is their
    // reply, on theirs it is their move. storing `turn` mis-scored our own
    // moves as prediction misses and dragged the measured rate down.
    const forSide = ourTurn ? (turn === 'w' ? 'b' : 'w') : turn;
    STATE.lastPrediction = { move: predictedMove, side: forSide, at: Date.now() };
  }

  // called with a {fen, chosenUci, rank, cpChosen, cpBest, evalGiven, phase, engineId} record.
  function recordOwnMoveTraining(rec) {
    trainingLog.push(rec);
    if (trainingLog.length > TRAINING_LOG_MAX) trainingLog.shift();
    const eng = rec.engineId || 'unknown';
    const e = trainingState.engines[eng] || (trainingState.engines[eng] = {});
    const bucket = e[rec.phase] || (e[rec.phase] = { n: 0, cpLossSum: 0, matchesBest: 0 });
    const loss = Math.max(0, (rec.cpBest || 0) - (rec.cpChosen || 0));
    bucket.n++; bucket.cpLossSum += loss;
    if (rec.rank === 1 || rec.chosenUci === rec.bestUci) bucket.matchesBest++;
    // every 10 own moves, re-evaluate which engine is proving cleanest.
    if (trainingLog.length % 10 === 0) {
      const best = pickBestEngine();
      if (best && best !== trainingState.pickedEngine) {
        trainingState.pickedEngine = best;
        log('training: engine preference now', best);
      }
    }
    saveTrainingState();
  }

  // mean cp loss per move across phases; lower is cleaner. only engines with
  // at least 5 recorded moves count. returns engine id or null.
  function pickBestEngine() {
    let best = null; let bestScore = Infinity;
    for (const [id, e] of Object.entries(trainingState.engines)) {
      let n = 0; let loss = 0;
      for (const b of Object.values(e)) { n += b.n; loss += b.cpLossSum; }
      if (n < 5) continue;
      const score = loss / n;
      if (score < bestScore) { bestScore = score; best = id; }
    }
    return best;
  }

  // Liner R2 trained selector weights, loaded once at boot. Produced by
  // scripts/train-liner-r2.mjs from exported game logs. Absent or invalid
  // file leaves the baseline 25/60/15 weights untouched below.
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getURL && typeof fetch === 'function') {
      fetch(chrome.runtime.getURL('engines/liner-r2/tuned-weights.json'))
        .then(r => (r.ok ? r.json() : null))
        .then(w => {
          if (w && w.phases) {
            STATE.tunedWeights = w;
            log('liner-r2: tuned weights loaded', JSON.stringify(w.phases));
          }
        })
        .catch(() => {});
    }
  } catch (_) {}

  // expose for debugging + manual reset from the page console.
  window.__chessAiTraining = {
    log: trainingLog,
    state: trainingState,
    pickBestEngine,
    clear() { trainingLog.length = 0; trainingState.engines = {}; trainingState.pickedEngine = null; saveTrainingState(); }
  };

  function isStartPosition(pieces) {
    if (!pieces || pieces.length !== 32) return false;
    return boardToFEN(pieces, 'w', '-').split(' ')[0]
      === 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';
  }

  function syncBoardState(pieces, turn) {
    // compare by VALUE, not array identity: piecesSignature() allocates a new
    // array every call. the old reference check was always true, so every pass
    // bumped totalPlies and the start-position branch reset the whole game.
    const sig = sigKey(piecesSignature(pieces));
    if (sig !== STATE.boardSignature) totalPlies++; // count each new settled ply once
    STATE.boardSignature = sig;
    STATE.knownTurn = turn;
    STATE.lastKnownTurn = turn;
  }

  // the real turn arbiter. chess alternates: the side that was to move is the
  // side that moved, so any settled board change flips the turn exactly once.
  // a legal move touches 2-4 cells (quiet, capture, en passant, castling,
  // promotion). more than that is a new game / board reload, so the DOM
  // heuristic takes over there.
  function inferTurn(pieces, heuristic) {
    const sigCells = piecesSignature(pieces);
    const sig = sigKey(sigCells);
    const prev = STATE.boardSignature;
    // both sides must use the same empty-cell representation: sigKey writes
    // empty cells as "", while sigCells holds null. mixing them counted every
    // empty square as a change and disabled the delta arbiter entirely.
    const diff = prev ? signatureDiff(prev.split(','), sig.split(',')) : -1;
    // a fresh game always wins over the delta. the start array can be reached
    // by "unmoving" one ply (2-4 cells), which the delta branch below would
    // otherwise read as a legal move - exactly what happened when a bot game
    // reloaded flipped: turn stayed wrong, autoplay moved the wrong side, and
    // the "already played this position" latch ate the new game's first move.
    if (isStartPosition(pieces)) {
      // never reset while our own move is in flight/scheduled: the board
      // still shows the pre-move position for a beat, which used to look
      // like "new game" and wipe the pending autoplay every move.
      const _busy = STATE.autoInFlight || STATE.pendingAutoMove || STATE.justPlayed;
      if (!_busy && (sig !== STATE.boardSignature || STATE.knownTurn !== 'w')) {
        resetGameState();
      }
      syncBoardState(pieces, 'w');
      STATE.turnConfidence = 'start';
      return 'w';
    }
    if (diff === 0) {
      if (!STATE.knownTurn) STATE.turnConfidence = 'guess';
      return STATE.knownTurn || heuristic;
    }
    if (diff > 0 && diff <= 4 && STATE.knownTurn) {
      const next = STATE.knownTurn === 'w' ? 'b' : 'w';
      STATE.boardSignature = sig;
      STATE.knownTurn = next;
      STATE.lastKnownTurn = next;
      STATE.turnConfidence = 'delta';
      totalPlies++; // a legal ply just landed
      return next;
    }
    STATE.boardSignature = sig;
    STATE.knownTurn = heuristic;
    STATE.lastKnownTurn = heuristic;
    STATE.turnConfidence = 'guess';
    return heuristic;
  }

  // TURN TRUTH: one-shot correction for the move autoplay just played. if the
  // piece is on its destination and the inferred turn still points at the
  // mover, flip once. the marker is then retired — it must never outlive the
  // single ply it describes, or every later turn gets overridden too.
  function reconcileJustPlayed(pieces, turn) {
    const jp = STATE.justPlayed;
    if (!jp) return turn;
    if (Date.now() - (jp.at || 0) > 6000) { STATE.justPlayed = null; return turn; }
    const fromFile = FILES.indexOf(jp.from[0]);
    const fromRank = parseInt(jp.from[1]) - 1;
    const toFile = FILES.indexOf(jp.to[0]);
    const toRank = parseInt(jp.to[1]) - 1;
    const stillOnFrom = pieces.some(p => p.file === fromFile && p.rank === fromRank && p.char === jp.char);
    const landedOnTo = pieces.some(p => p.file === toFile && p.rank === toRank && p.char === jp.char);
    if (landedOnTo && !stillOnFrom && turn === jp.moverSide) {
      log('turn-truth: our', jp.from, jp.to, 'landed, turn', turn, '->', (jp.moverSide === 'w' ? 'b' : 'w'));
      STATE.justPlayed = null;
      const next = jp.moverSide === 'w' ? 'b' : 'w';
      STATE.knownTurn = next;
      STATE.lastKnownTurn = next;
      STATE.turnConfidence = 'marker';
      return next;
    }
    STATE.justPlayed = null;
    return turn;
  }

  // one read for every caller: delta first, heuristic only when there is no
  // snapshot yet, one-shot marker correction last.
  function resolveTurn(pieces, flipped, boardEl) {
    const heuristic = detectTurn(flipped, pieces, boardEl);
    return reconcileJustPlayed(pieces, inferTurn(pieces, heuristic));
  }

  // ============================================================
  // site truth - what chess.com itself says, not what we infer
  // ============================================================
  // the delta arbiter can be off by one ply for a single settle window, and
  // the flip heuristic guesses the player's colour from board orientation.
  // both are fine for arrows and fatal for autoplay: a wrong turn means the
  // engine hands back a move for the side that is NOT on the clock, the
  // injector slides the piece anyway, and the site never accepts it.
  // these read the site's own receipts instead.

  function clockSideRaw() {
    const bottomClock = document.querySelector('.clock-bottom')
                     || document.querySelector('.player-bottom clock')
                     || document.querySelector('clock-component.clock-bottom');
    const topClock = document.querySelector('.clock-top')
                  || document.querySelector('.player-top clock')
                  || document.querySelector('clock-component.clock-top');
    if (!bottomClock || !topClock) return null;
    const b = bottomClock.classList.contains('clock-player-turn');
    const t = topClock.classList.contains('clock-player-turn');
    if (b && !t) return 'bottom';
    if (t && !b) return 'top';
    return null;
  }

  // side to move according to the clock, or null when the page gives no
  // clean signal (both classes, neither, analysis board, puzzle, clipped UI).
  function siteTurnFromClock(flipped) {
    const side = clockSideRaw();
    if (!side) return null;
    return side === 'bottom' ? (flipped ? 'b' : 'w') : (flipped ? 'w' : 'b');
  }

  // the clock's active class flips a beat AFTER the board settles, and freezes
  // entirely when the game ends. a clean disagreement is only fatal when the
  // turn was guessed (no board delta yet). when the delta / marker / check
  // produced the turn, the board is right and the clock is late: hold a short
  // grace window so the clock can catch up, then trust the board instead of
  // dropping the ply. returns 'ok' | 'wait' (retry shortly) | 'blocked'.
  function clockVetoesTurn(turn, flipped, pieces) {
    const siteTurn = siteTurnFromClock(flipped);
    if (!siteTurn || siteTurn === turn) {
      STATE.clockVetoSig = null;
      return 'ok';
    }
    const strong = STATE.turnConfidence === 'delta'
                || STATE.turnConfidence === 'marker'
                || STATE.turnConfidence === 'check';
    if (!strong) {
      log('autoplay: blocked - inferred turn', turn, 'but site clock says', siteTurn, '(unverified turn)');
      return 'blocked';
    }
    // 1-minute bullet: the clock class often stays on the opponent for a beat
    // after their move, but waiting 900ms here loses the whole game against an
    // instant opponent. a board-verified turn beats the stale clock outright.
    if (fastTimeControl()) {
      log('autoplay: bullet — clock says', siteTurn, 'but board turn', turn, 'is verified; moving now');
      STATE.clockVetoSig = null;
      return 'ok';
    }
    const sig = sigKey(piecesSignature(pieces)) + ':' + turn;
    if (STATE.clockVetoSig === sig) {
      if (Date.now() - STATE.clockVetoAt < 900) {
        log('autoplay: clock lag (' + siteTurn + ' vs board ' + turn + '), waiting for clock to catch up');
        return 'wait';
      }
      log('autoplay: clock stuck on', siteTurn, 'but board turn', turn, 'is verified — trusting board');
      return 'ok';
    }
    STATE.clockVetoSig = sig;
    STATE.clockVetoAt = Date.now();
    log('autoplay: clock lag (' + siteTurn + ' vs board ' + turn + '), waiting for clock to catch up');
    return 'wait';
  }

  // seconds left on OUR clock, or null when there is no readable clock.
  function bottomClockSeconds() {
    try {
      const el = document.querySelector('.clock-bottom')
              || document.querySelector('.player-bottom clock')
              || document.querySelector('clock-component.clock-bottom');
      if (!el) return null;
      const m = (el.textContent || '').match(/(\d+):(\d{2})(?:\.(\d))?/);
      if (!m) return null;
      return Number(m[1]) * 60 + Number(m[2]) + (m[3] ? Number(m[3]) / 10 : 0);
    } catch (_) {
      return null;
    }
  }

  // bullet / low-time: cap the search so a result arrives before the board
  // moves again instead of being discarded as stale 1.2s later.
  function fastTimeControl() {
    const s = bottomClockSeconds();
    return s !== null && s <= 60;
  }

  function moveListPlies() {
    const sels = [
      'wc-vertical-move-list .node',
      '.move-list-wrapper-component .node',
      '.main-line-container .node',
      '.main-line-row .node',
      '.vertical-move-list .node',
      '.move-list .node'
    ];
    for (const s of sels) {
      const n = document.querySelectorAll(s).length;
      if (n) return n;
    }
    return null;
  }

  // the two squares chess.com paints for the last move, normalised so the pair
  // compares order-independently ("a2e4" === "e4a2").
  function lastMoveHighlightKey(boardEl) {
    if (!boardEl) return null;
    const squares = boardEl.querySelectorAll('.highlight, .last-move-highlight, [class*="last-move"]');
    if (!squares || squares.length < 2) return null;
    const names = [];
    for (const sq of squares) {
      const m = (sq.className || '').match(/square-(\d)(\d)/);
      if (m) names.push(FILES[parseInt(m[1]) - 1] + m[2]);
    }
    // castling paints 3+ squares; the prediction key is always one move (two
    // squares), so extra highlights must not corrupt the comparison.
    return names.length >= 2 ? names.slice(0, 2).sort().join('') : null;
  }

  function cleanName(v) {
    return String(v || '').trim().toLowerCase().split(/\s+/)[0] || '';
  }

  // The signed-in account. chess.com 2026.12 puts generic .user-username classes
  // on the PLAYER ROWS too, so querySelector('.user-username') often returns the
  // opponent's name (first in DOM = top row). That made us play White while the
  // user was Black. Prefer nav/body data attributes and nav links instead.
  function signedInUser() {
    try {
      const byData = document.querySelector('[data-username]');
      if (byData) {
        const v = byData.getAttribute('data-username');
        if (v) return cleanName(v);
      }
      for (const s of ['.home-username-link', '.nav-profile-username', '#navbar-username', '[data-testid="navbar-username"]']) {
        const el = document.querySelector(s);
        const v = cleanName(el && el.textContent);
        if (v) return v;
      }
      for (const a of document.querySelectorAll('a[href*="/member/"]')) {
        if (!a.closest('header, nav, #navigation, [class*="navbar"], [class*="nav-"]')) continue;
        const m = (a.getAttribute('href') || '').match(/\/member\/([^/?#]+)/);
        if (m) return m[1].toLowerCase();
      }
    } catch (_) {}
    return '';
  }

  // player-row username components, sorted by screen position (top row first).
  // class names change between chess.com builds, so several are listed; the
  // geometry (near the board) keeps nav/sidebar names out of the pair.
  function playerNameNodes() {
    const sel = [
      '.user-username-component', 'cc-user-username-component',
      '[data-test-element="user-tagline-username"]', '[data-testid*="user-tagline-username"]',
      '.player-tagline-username', '.player-component .username',
      '.player-bottom .player-username', '.player-top .player-username',
      '.board-player-default--bottom .username', '.board-player-default--top .username',
      '[class*="playerName"]'
    ].join(', ');
    const boardEl = getBoardEl();
    const br = boardEl ? boardEl.getBoundingClientRect() : null;
    const out = [];
    try {
      document.querySelectorAll(sel).forEach(el => {
        const name = cleanName(el && el.textContent);
        if (!name) return;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return;
        if (br && br.width > 0 && (r.right < br.left - 80 || r.left > br.right + 80)) return;
        if (br && br.height > 0 && (r.bottom < br.top - 220 || r.top > br.bottom + 220)) return;
        out.push({ name, top: r.top, bottom: r.bottom });
      });
    } catch (_) {}
    out.sort((a, b) => a.top - b.top);
    return out;
  }

  // which colour is the user? bottom player if the username matches the
  // signed-in account, else top. null when the header/name pair cannot be
  // resolved (logged out, bot game without a name node, etc.).
  function detectUserSide(flipped) {
    try {
      const mine = signedInUser();
      if (!mine) return null;
      const key = (typeof location !== 'undefined' ? location.pathname : '') + '|' + flipped + '|' + mine;
      const probe = STATE._sideProbe || (STATE._sideProbe = { key: '', at: 0, side: null });
      if (probe.key === key) {
        if (probe.side && Date.now() - probe.at < 5000) return probe.side;
        if (!probe.side && Date.now() - probe.at < 800) return null;
      }
      const remember = (side) => {
        STATE._sideProbe = { key, at: Date.now(), side };
        return side;
      };
      const bottomColor = flipped ? 'b' : 'w';
      const players = playerNameNodes();
      if (players.length >= 2) {
        const topName = players[0].name;
        const bottomName = players[players.length - 1].name;
        let side = null;
        if (bottomName === mine) side = bottomColor;
        else if (topName === mine) side = (bottomColor === 'w' ? 'b' : 'w');
        if (side) {
          log('side detect: me=' + mine, 'top=' + topName, 'bottom=' + bottomName, 'flipped=' + flipped, '-> ' + side);
          return remember(side);
        }
      }

      // geometric fallback: a leaf element directly above/below the board whose
      // text is the signed-in username. player rows sit next to the board; nav
      // headers are excluded so the account menu never counts as "top player".
      const boardEl = getBoardEl();
      if (boardEl) {
        const br = boardEl.getBoundingClientRect();
        if (br.width > 0 && br.height > 0) {
          let above = false, below = false;
          const nodes = document.querySelectorAll('a, span, div, p');
          for (const el of nodes) {
            if (el.children.length > 0) continue;
            if (cleanName(el) !== mine) continue;
            if (el.closest && el.closest('header, nav, #navigation, .navigation, [class*="navbar"], [class*="top-nav"]')) continue;
            const r = el.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) continue;
            if (r.right < br.left - 40 || r.left > br.right + 40) continue;
            if (r.top >= br.bottom - 4 && r.top - br.bottom < 180) below = true;
            else if (r.bottom <= br.top + 4 && br.top - r.bottom < 180) above = true;
          }
          if (below && !above) return remember(bottomColor);
          if (above && !below) return remember(bottomColor === 'w' ? 'b' : 'w');
        }
      }
      STATE._sideProbe = { key, at: Date.now(), side: null };
    } catch (_) {}
    return null;
  }

  // Ask chess.com itself (MAIN world) which colour the account is playing.
  // wc-chess-board.game.getPlayingAs() is authoritative; username matching is
  // only a fallback. the probe is throttled and overrides any earlier lock.
  function probeAuthoritativeSide(force) {
    if (STATE.sideProbeBusy) return;
    if (!force && STATE.authoritativeSide) return;
    if (!force && Date.now() - (STATE.sideProbeAt || 0) < 2500) return;
    STATE.sideProbeAt = Date.now();
    STATE.sideProbeBusy = true;
    try {
      chrome.runtime.sendMessage({ type: 'PROBE_SIDE' }, (resp) => {
        STATE.sideProbeBusy = false;
        if (chrome.runtime.lastError) return;
        if (!resp || !resp.ok) return;
        let side = null;
        const pa = resp.playingAs;
        const paText = String(pa === null || pa === undefined ? '' : pa).toLowerCase();
        if (pa === 'b' || pa === 2 || paText === 'b' || paText === 'black'
            || paText === '2' || pa === true) side = 'b';
        else if (pa === 'w' || pa === 1 || paText === 'w' || paText === 'white'
                 || paText === '1' || pa === false) side = 'w';
        let fromNames = null;
        const me = cleanName(resp.user || resp.navUser);
        if (me && resp.players && resp.players.length >= 2) {
          const players = resp.players.slice().sort((a, b) => a.top - b.top);
          const bottomColor = resp.flipped ? 'b' : 'w';
          const topName = cleanName(players[0].name);
          const bottomName = cleanName(players[players.length - 1].name);
          if (bottomName === me) fromNames = bottomColor;
          else if (topName === me) fromNames = bottomColor === 'w' ? 'b' : 'w';
        }
        const found = side || fromNames;
        if (!found) return;
        STATE.authoritativeSide = found;
        if (STATE.lockedAutoSide !== found) {
          log('autoplay: page says we play', found, '(playingAs=' + pa + ', user=' + me + ')');
          STATE.lockedAutoSide = found;
          STATE._sideProbe = { key: '', at: 0, side: null };
          // never let a move scheduled for the old side fire after the probe
          // tells us we actually play the other colour.
          if (STATE.pendingAutoMove) {
            clearTimeout(STATE.pendingAutoMove);
            STATE.pendingAutoMove = null;
          }
          STATE._bulletInstantSig = null;
    STATE._bulletBest = null;
          STATE.lastFen = null;
          schedule();
        }
      });
    } catch (_) {
      STATE.sideProbeBusy = false;
    }
  }

  // verify a move is legal for the side to move, given the pieces on the board.
  // this catches the case where detectTurn() returns the wrong side and the engine
  // returns a move for the opposite color.
  function verifyMoveForSide(move, pieces, turn) {
    if (!move || move.length < 4) return false;
    const fromAlg = move.slice(0, 2);
    const fromFile = FILES.indexOf(fromAlg[0]);
    const fromRank = parseInt(fromAlg[1]) - 1;
    const piece = pieces.find(p => p.file === fromFile && p.rank === fromRank);
    if (!piece) return false;
    if (turn === 'w' && piece.char !== piece.char.toUpperCase()) return false; // white move but piece is black
    if (turn === 'b' && piece.char !== piece.char.toLowerCase()) return false; // black move but piece is white
    return true;
  }

  // ============================================================
  // lichess cloud-eval (opening book, instant)
  // ============================================================
  async function cloudEval(fen) {
    try {
      // prefer the service worker: page CORS blocks lichess on chess.com,
      // the worker is covered by the extension's host permissions.
      if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
        const resp = await new Promise((resolve) => {
          try {
            chrome.runtime.sendMessage({ type: 'CLOUD_EVAL', fen }, (r) => {
              if (chrome.runtime.lastError) resolve(null);
              else resolve(r || null);
            });
          } catch (_) { resolve(null); }
        });
        const d = resp && resp.ok ? resp.data : null;
        return d && d.pvs && d.pvs.length ? d : null;
      }
      const url = 'https://lichess.org/api/cloud-eval?fen=' + encodeURIComponent(fen);
      const r = await fetch(url);
      if (!r.ok) return null;
      const d = await r.json();
      if (!d || !d.pvs || !d.pvs.length) return null;
      return d;
    } catch (e) { return null; }
  }

  // ============================================================
  // engine
  // ============================================================
  // MV3 content scripts can't spawn a Worker from a chrome-extension:// URL
  // (SecurityError). engines/engine-manager.js solves that by fetching every
  // engine file as a Blob and booting a blob: worker - and it also owns the
  // native bridge transport (ws://127.0.0.1) used by Komodo Dragon / Rodent IV.
  // both transports expose the Worker shape below, so the rest of this file
  // does not care which engine is running.
  let _engineManager = null;
  function getEngineManager() {
    if (!_engineManager) {
      if (!window.ChessAIEngineManager) throw new Error('engine-manager.js not loaded');
      _engineManager = new window.ChessAIEngineManager(log);
    }
    return _engineManager;
  }

  async function loadEngine(cb) {
    if (STATE.engine) {
      if (STATE.engineReady) { if (cb) cb(STATE.engine); }
      else { STATE._readyCb = cb || null; }
      return;
    }
    if (STATE._loadingEngine) { STATE._readyCb = cb || null; return; }
    STATE._loadingEngine = true;

    const reg = window.ChessAIEngines;
    const wanted = reg && reg.ENGINES[STATE.engineId] ? STATE.engineId : (reg ? reg.DEFAULT_ENGINE : 'stockfish19lite');
    if (reg && STATE.engineId !== wanted) {
      log('engine: saved pick ' + STATE.engineId + ' is not in this build - using ' + wanted);
    }
    const saved = (STATE.engineOptions && STATE.engineOptions[wanted]) || null;

    try {
      const adapter = await getEngineManager().boot(wanted, saved, { port: STATE.bridgePort || 8765 });
      STATE.engine = adapter;
      STATE.engineId = adapter.engineId;
      STATE.engineName = adapter.engineName || adapter.engineId;
      if (adapter.fellBackFrom) {
        STATE.engineName = STATE.engineName + ' (fallback from ' + adapter.fellBackFrom + ')';
        log('engine: ' + adapter.fellBackFrom + ' not available (' + (adapter.fellBackReason || 'missing build') + ') - using bundled ' + STATE.engineName);
      }
      log('engine: selected ' + STATE.engineName + ' [' + adapter.transport + ']');
      adapter.onmessage = (e) => {
        const line = (e && typeof e.data === 'string') ? e.data : (e && e.data && e.data.data) || '';
        handleEngineLine(line);
      };
      adapter.onerror = (err) => {
        const why = err && err.message || err;
        log('engine error', why);
        setStatus('engine crashed, restarting', '#ff5555');
        // a stockfish abort (illegal position, wasm exit) kills the whole
        // worker. drop it and re-arm so the next pass boots a fresh one
        // instead of posting into a dead worker forever. de-dupe: the worker
        // error and the engineerror line both fire for one crash.
        if (Date.now() - (STATE._engineRestartAt || 0) < 2000) return;
        STATE._engineRestartAt = Date.now();
        // remember what crashed: re-searching the same FEN would boot and kill
        // the worker in a loop. thinkWithDepth skips a recently crashed FEN.
        STATE._crashedFen = { fen: activeSearchFen, at: Date.now() };
        setTimeout(() => {
          restartEngine();
          STATE.lastFen = null;
          schedule();
        }, 300);
      };
      adapter.start();
    } catch (e) {
      log('engine boot failed', e && e.message || e);
      setStatus('no engine', '#ff5555');
    } finally {
      STATE._loadingEngine = false;
    }
  }

  // drop the live engine so the next loadEngine() boots whatever the popup
  // just selected. used when engineId / engineOptions / bridgePort change.
  function restartEngine() {
    if (STATE.engine && typeof STATE.engine.terminate === 'function') {
      try { STATE.engine.terminate(); } catch (_) {}
    }
    STATE.engine = null;
    STATE.engineReady = false;
    STATE.thinking = false;
    STATE._loadingEngine = false;
    STATE._readyCb = null;
    STATE._blobUrls = null;
    bestMoveResolve = null;
    forcedReplyPending = false;
    staleBestMoveUntil = 0;
    isThinking = false;
    currentSearchId++;
    activeSearchFen = null;
    pvAccum = [];
    log('engine: restart requested (' + STATE.engineId + ')');
  }


  let bestMoveResolve = null;
  let pvAccum = [];          // collected PV lines from current search
  let lastInfo = null;
  let currentSearchId = 0;   // increments on every search; discard stale bestmoves
  let activeSearchFen = null; // the FEN the current search is for
  let isThinking = false;     // is the engine currently searching?
  let liveUpdateCallback = null; // called with PV info as it arrives (for instant arrows)
  let forcedReplyPending = false; // engine just reported a depth-0 forced reply (no PV)
  let staleBestMoveUntil = 0;     // discard a late bestmove after a drain timeout

  function handleEngineLine(line) {
    if (!line) return;
    log('engine:', line);
    // Track Evi's forced one-move receipt. Only a bare bestmove directly after
    // `info depth 0` (no pv) may synthesise a PV; a stale bestmove from an old
    // search must never be labelled as the current search's result.
    if (line.startsWith('info ')) forcedReplyPending = /^info depth 0\b/.test(line) && !line.includes(' pv ');
    else if (!line.startsWith('bestmove ')) forcedReplyPending = false;
    if (line === 'wrapper_ready') return;
    if (line.startsWith('uciok')) {
      STATE.engineReady = true;
      applyStrengthOptions();
      setStatus('ready', '#6cf36c');
      setField('engine', STATE.engineName || STATE.engineId || 'engine');
      log('engine ready: ' + (STATE.engineName || STATE.engineId));
      if (STATE._readyCb) { STATE._readyCb(STATE.engine); STATE._readyCb = null; }
      return;
    }
    if (line.startsWith('info ') && line.includes(' pv ')) {
      const dm = /depth (\d+)/.exec(line);
      const sm = /score cp (-?\d+)/.exec(line);
      const mm = /score mate (-?\d+)/.exec(line);
      const pvM = / pv (.+)$/.exec(line);
      const mpvM = / multipv (\d+)/.exec(line);
      if (dm || sm || mm) {
        lastInfo = lastInfo || {};
        if (dm) lastInfo.depth = +dm[1];
        if (sm) lastInfo.cp = +sm[1];
        if (mm) lastInfo.mate = +mm[1];
        if (pvM) {
          const idx = mpvM ? +mpvM[1] - 1 : 0;
          pvAccum[idx] = {
            moves: pvM[1].trim().split(/\s+/),
            cp: sm ? +sm[1] : null,
            mate: mm ? +mm[1] : null,
            depth: dm ? +dm[1] : null
          };
          if (idx === 0 && STATE.showEval) {
            let ev = '--';
            if (lastInfo.mate !== undefined) ev = `M${lastInfo.mate}`;
            else if (lastInfo.cp !== undefined) {
              const p = (lastInfo.cp / 100).toFixed(2);
              ev = (lastInfo.cp > 0 ? '+' : '') + p;
            }
            setField('eval', ev);
            setField('depth', lastInfo.depth || '--');
          }
          // LIVE UPDATE: call the callback with current PVs so arrows can render
          // instantly as info arrives (sub-100ms), not waiting for bestmove.
          if (liveUpdateCallback && idx === 0) {
            liveUpdateCallback({
              pvs: pvAccum.slice(),
              depth: dm ? +dm[1] : null,
              cp: sm ? +sm[1] : null,
              mate: mm ? +mm[1] : null
            });
          }
        }
      }
      return;
    }
    if (line.startsWith('bestmove ')) {
      const m = /bestmove (\w+)/.exec(line);
      const move = m ? m[1] : null;
      isThinking = false;
      setStatus('idle', '#6cf36c');
      const mySearchId = currentSearchId;
      const fenForThisSearch = activeSearchFen;
      const ownedForcedReply = forcedReplyPending;
      forcedReplyPending = false;
      if (staleBestMoveUntil && Date.now() < staleBestMoveUntil) {
        // the previous search did not acknowledge `stop` before the drain cap;
        // this bestmove belongs to it, not to the search now waiting.
        log('stale bestmove discarded after drain timeout:', move);
        staleBestMoveUntil = 0;
        pvAccum = [];
        liveUpdateCallback = null;
        return;
      }
      staleBestMoveUntil = 0;
      if (bestMoveResolve && mySearchId === currentSearchId) {
        log('bestmove accepted for search', mySearchId, 'fen', fenForThisSearch, 'move', move);
        // Evi answers forced one-move positions with `info depth 0` (no pv)
        // then a bare bestmove. synthesise a PV only with that receipt — a bare
        // result without it cannot be proven to belong to this search.
        const pvs = pvAccum.slice();
        if (!pvs.length && ownedForcedReply && move && move !== '0000') {
          pvs.push({ moves: [move], cp: lastInfo && lastInfo.cp !== undefined ? lastInfo.cp : null,
                     mate: lastInfo && lastInfo.mate !== undefined ? lastInfo.mate : null,
                     depth: lastInfo && lastInfo.depth || 0 });
        }
        bestMoveResolve({ best: move, pvs, searchFen: fenForThisSearch });
        bestMoveResolve = null;
      } else {
        log('STALE bestmove discarded: move', move, 'searchId', mySearchId, 'current', currentSearchId);
      }
      pvAccum = [];
      liveUpdateCallback = null;
    }
  }

  function applyStrengthOptions() {
    const e = STATE.engine; if (!e || !STATE.engineReady) return;
    const reg = window.ChessAIEngines;
    if (reg) {
      const saved = (STATE.engineOptions && STATE.engineOptions[STATE.engineId]) || null;
      const opts = reg.resolveOptions(STATE.engineId, saved);
      if (typeof opts.MultiPV === 'number') STATE.multiPV = opts.MultiPV;
      for (const line of reg.toUciOptions(STATE.engineId, opts)) e.postMessage(line);
      // global quick cap: whatever engine is selected, never exceed the
      // rating typed into the popup. your current Elo, your ceiling.
      if (STATE.useEloLimit) {
        e.postMessage('setoption name UCI_LimitStrength value true');
        e.postMessage('setoption name UCI_Elo value ' + STATE.elo);
      }
      return;
    }
    // legacy path: registry failed to load, fall back to stockfish options
    e.postMessage('setoption name Skill Level value ' + STATE.skillLevel);
    if (STATE.useEloLimit) {
      e.postMessage('setoption name UCI_LimitStrength value true');
      e.postMessage('setoption name UCI_Elo value ' + STATE.elo);
    } else {
      e.postMessage('setoption name UCI_LimitStrength value false');
    }
    e.postMessage('setoption name MultiPV value ' + STATE.multiPV);
  }

  function think(fen) {
    return new Promise((resolve) => {
      if (!STATE.engine || !STATE.engineReady) return resolve(null);
      bestMoveResolve = resolve;
      STATE.thinking = true;
      pvAccum = [];
      setStatus('thinking', '#ffd166');
      applyStrengthOptions();
      STATE.engine.postMessage('stop');
      STATE.engine.postMessage('position fen ' + fen);
      STATE.engine.postMessage('go depth ' + STATE.depth);
    });
  }

  // ============================================================
  // overlay
  // ============================================================
  function ensurePanel() {
    if (STATE.panel && document.body.contains(STATE.panel)) return STATE.panel;
    const panel = document.createElement('div');
    panel.id = 'unc-board-panel';
    panel.innerHTML = `
      <div class="ub-title">CHESS AI <span class="ub-ver">v4.7.1</span></div>
      <div class="ub-body">
        <div class="ub-row"><span>Engine</span><b class="ub-engine">--</b></div>
        <div class="ub-row"><span>Eval</span><b class="ub-eval">--</b></div>
        <div class="ub-row"><span>Best</span><b class="ub-best">--</b></div>
        <div class="ub-row"><span>Predict</span><b class="ub-pred">--</b></div>
        <div class="ub-row"><span>Depth</span><b class="ub-depth">--</b></div>
        <div class="ub-divider"></div>
        <div class="ub-row"><span>Source</span><b class="ub-src">--</b></div>
        <div class="ub-row"><span>Status</span><b class="ub-state">init</b></div>
      </div>`;
    document.body.appendChild(panel);
    STATE.panel = panel;
    let dragging = false, dx = 0, dy = 0;
    panel.addEventListener('mousedown', (e) => {
      dragging = true;
      dx = e.clientX - panel.offsetLeft;
      dy = e.clientY - panel.offsetTop;
      e.preventDefault();
    });
    document.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      panel.style.left = (e.clientX - dx) + 'px';
      panel.style.top = (e.clientY - dy) + 'px';
      panel.style.right = 'auto';
    });
    document.addEventListener('mouseup', () => { dragging = false; });
    return panel;
  }

  function setField(field, text) {
    const el = STATE.panel && STATE.panel.querySelector('.ub-' + field);
    if (el) el.textContent = text;
  }
  function setStatus(text, color) {
    const el = STATE.panel && STATE.panel.querySelector('.ub-state');
    if (el) { el.textContent = text; el.style.color = color || '#ffd166'; }
  }
  function engineTag() {
    return STATE.engineName || STATE.engineId || 'engine';
  }

  // the arrow layer lives on document.body as a fixed overlay anchored to the
  // board's rect. appending the SVG inside the board breaks when chess.com's
  // board is a plain wrapper DIV (not position:relative): the layer positions
  // against another ancestor and disappears under the pieces.
  // the element that is actually the 8x8 playing surface. getBoardEl() can
  // return a wrapper div (board-layout-chessboard) before the inner board
  // renders; arrows must measure the surface, not the wrapper.
  function boardSurfaceEl(boardEl) {
    const el = boardEl || getBoardEl();
    if (!el) return null;
    return el.querySelector('wc-chess-board, chess-board') || el;
  }

  let _arrowBoardEl = null;
  function repositionArrowLayer() {
    const layer = document.getElementById('unc-arrow-layer');
    const boardEl = boardSurfaceEl(_arrowBoardEl);
    if (!layer || !boardEl) return;
    const r = boardEl.getBoundingClientRect();
    layer.style.left = r.left + 'px';
    layer.style.top = r.top + 'px';
    layer.style.width = r.width + 'px';
    layer.style.height = r.height + 'px';
  }
  window.addEventListener('scroll', repositionArrowLayer, { passive: true });
  window.addEventListener('resize', repositionArrowLayer, { passive: true });

  function ensureArrowLayer(boardEl) {
    _arrowBoardEl = boardEl || _arrowBoardEl;
    let layer = document.getElementById('unc-arrow-layer');
    if (!layer) {
      // drop a legacy in-board layer if an older build left one
      const old = boardEl && boardEl.querySelector(':scope > .unc-arrow-layer');
      if (old) old.remove();
      layer = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      layer.setAttribute('id', 'unc-arrow-layer');
      layer.setAttribute('class', 'unc-arrow-layer');
      // VIEWER-ONLY overlay: inert, aria-hidden, pointer-events none. it never
      // touches the page's own nodes, styles or listeners.
      layer.setAttribute('aria-hidden', 'true');
      layer.setAttribute('inert', '');
      layer.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483647;overflow:visible;';
      document.body.appendChild(layer);
    }
    repositionArrowLayer();
    return layer;
  }
  function clearArrows(boardEl) {
    const layer = document.getElementById('unc-arrow-layer');
    if (layer) layer.innerHTML = '';
    if (boardEl) {
      const legacy = boardEl.querySelector(':scope > .unc-arrow-layer');
      if (legacy) legacy.innerHTML = '';
    }
  }
  function drawArrow(boardEl, fromCoord, toCoord, flipped, opacity, color) {
    const layer = ensureArrowLayer(boardEl);
    const surface = boardSurfaceEl(boardEl) || boardEl;
    const rect = surface.getBoundingClientRect();
    const sq = Math.min(rect.width, rect.height) / 8;
    function center(c) {
      const f = flipped ? 7 - c.file : c.file;
      const r = flipped ? 7 - c.rank : c.rank;
      return { x: f * sq + sq / 2, y: (7 - r) * sq + sq / 2 };
    }
    const a = center(fromCoord), b = center(toCoord);
    const ns = 'http://www.w3.org/2000/svg';
    const col = color || 'rgba(20,200,60,1)';
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    // arrowhead: a proper triangle whose base sits on the shaft, so the line
    // ends under the head instead of poking out past the tip.
    const headLen = Math.min(sq * 0.5, Math.max(10, sq * 0.38));
    const headHalf = Math.max(7, sq * 0.24);
    const base = { x: b.x - headLen * Math.cos(ang), y: b.y - headLen * Math.sin(ang) };
    const p1 = { x: base.x - headHalf * Math.sin(ang), y: base.y + headHalf * Math.cos(ang) };
    const p2 = { x: base.x + headHalf * Math.sin(ang), y: base.y - headHalf * Math.cos(ang) };
    const shaftW = Math.max(5, sq * 0.15);

    const addLine = (x2, y2, stroke, width, extraOpacity) => {
      const line = document.createElementNS(ns, 'line');
      line.setAttribute('x1', a.x); line.setAttribute('y1', a.y);
      line.setAttribute('x2', x2); line.setAttribute('y2', y2);
      line.setAttribute('stroke', stroke);
      line.setAttribute('stroke-width', width);
      line.setAttribute('stroke-linecap', 'round');
      line.setAttribute('opacity', Math.max(0, opacity * (extraOpacity === undefined ? 1 : extraOpacity)));
      layer.appendChild(line);
    };
    // dark halo first: keeps the arrow readable on light board themes.
    addLine(base.x, base.y, 'rgba(0,0,0,0.55)', shaftW + Math.max(3, sq * 0.06));
    addLine(base.x, base.y, col, shaftW);
    // thin bright core down the shaft - reads sharper at a glance.
    addLine(base.x, base.y, 'rgba(255,255,255,0.35)', Math.max(1.5, shaftW * 0.3));

    const poly = document.createElementNS(ns, 'polygon');
    poly.setAttribute('points', `${b.x},${b.y} ${p1.x},${p1.y} ${p2.x},${p2.y}`);
    poly.setAttribute('fill', col);
    poly.setAttribute('stroke', 'rgba(0,0,0,0.45)');
    poly.setAttribute('stroke-width', Math.max(1, sq * 0.02));
    poly.setAttribute('stroke-linejoin', 'round');
    poly.setAttribute('opacity', opacity);
    layer.appendChild(poly);
  }

  function renderArrows(boardEl, pvs, flipped, dim) {
    if (!STATE.showArrow) { clearArrows(boardEl); return; }
    clearArrows(boardEl);
    if (!pvs || !pvs.length) return;
    if (!dim) STATE.lastArrow = { pvs: pvs.slice(0, 3), flipped, at: Date.now() };
    // dim = replay while the opponent is to move (kept on screen, softened)
    const mul = dim ? 0.45 : 1;
    // normalize scores to white-relative cp for comparison; mates rank by
    // distance so a mate in 2 outranks a mate in 5.
    const toCp = (pv) => pv.mate !== null && pv.mate !== undefined
      ? (pv.mate > 0 ? 100000 - pv.mate * 100 : -100000 - pv.mate * 100)
      : (pv.cp || 0);
    const best = toCp(pvs[0]);
    const seen = new Set();
    pvs.slice(0, 3).forEach((pv, i) => {
      const mv = pv.moves && pv.moves[0];
      if (!mv || mv.length < 4) return;
      if (seen.has(mv)) return; // one arrow per move
      seen.add(mv);
      const from = mv.slice(0, 2), to = mv.slice(2, 4);
      const fc = { file: FILES.indexOf(from[0]), rank: parseInt(from[1]) - 1 };
      const tc = { file: FILES.indexOf(to[0]), rank: parseInt(to[1]) - 1 };
      if (fc.file < 0 || tc.file < 0) return;
      // opacity by relative quality (jameslinimk scheme)
      const diff = best - toCp(pv);
      // centipawns: old thresholds (0.5/1/3/5) were thousandths of a pawn,
      // so every real alternative collapsed to the same 0.30 opacity.
      let op;
      if (diff > 250) op = 0.30;
      else if (diff > 120) op = 0.40;
      else if (diff > 50) op = 0.55;
      else if (diff > 15) op = 0.70;
      else op = 0.85;
      const color = i === 0 ? 'rgba(20,200,60,1)' : 'rgba(80,160,255,1)';
      drawArrow(boardEl, fc, tc, flipped, op * mul, color);
    });
  }

  // bot games: chess.com's own bot opponents, where the arrow should stay at
  // full strength through their turn. detected by path or bot markers.
  function isBotGame() {
    try {
      if (typeof location !== 'undefined' && /\/play\/(computer|bot)|\/computer\//.test(location.pathname)) return true;
      return !!document.querySelector('.computer-icon, .bot-avatar, [class*="bot-icon"], .player-bot');
    } catch (_) { return false; }
  }

  // keep the last viewer arrow on screen while the opponent thinks instead of
  // blinking it off the moment the turn flips. bot games keep it bright; real
  // games dim it. expires so a stale arrow never haunts the board.
  function renderCachedArrow(boardEl) {
    const la = STATE.lastArrow;
    if (!boardEl || !STATE.keepArrowOnOpponentTurn || !la || Date.now() - la.at > 45000) {
      clearArrows(boardEl);
      return;
    }
    renderArrows(boardEl, la.pvs, isFlipped(boardEl), !isBotGame());
  }

  // ============================================================
  // main loop
  // ============================================================
  // ============================================================
  // autoplay - move execution on chess.com
  // ============================================================
  function determineAutoSide(flipped) {
    if (STATE.autoplaySide === 'white') return 'w';
    if (STATE.autoplaySide === 'black') return 'b';
    // chess.com's own game object is the ground truth for the player's colour.
    // kick off the (throttled) MAIN-world probe on the first auto call.
    if (STATE.authoritativeSide) {
      STATE.lockedAutoSide = STATE.authoritativeSide;
      return STATE.authoritativeSide;
    }
    probeAuthoritativeSide();
    // auto: ask the page who the user is before trusting the flip. a manually
    // flipped board puts black at the bottom while the user is still white;
    // playing "the bottom colour" then plays the opponent's moves.
    const detected = detectUserSide(flipped) || detectUserSideFromBot(flipped);
    if (detected) {
      if (STATE.lockedAutoSide !== detected) {
        log('autoplay: user side', detected, '(detected; flipped=' + flipped + ')');
      }
      STATE.lockedAutoSide = detected;
      return detected;
    }
    // no confident signal: lock the flip-based guess for the game. chess.com
    // flips the board mid-game (seen in the logs), and re-deriving let
    // autoplay switch sides and move both colours. but before any real move
    // exists, an orientation change means the guess was simply wrong (e.g.
    // the game started before the flipped class landed) - re-lock there.
    if (STATE.lockedAutoSide) {
      const bottom = flipped ? 'b' : 'w';
      if (bottom !== STATE.lockedAutoSide && totalPlies <= 2) {
        log('autoplay: re-locking side to', bottom, '(orientation changed before moves)');
        STATE.lockedAutoSide = bottom;
      }
      return STATE.lockedAutoSide;
    }
    const side = flipped ? 'b' : 'w';
    STATE.lockedAutoSide = side;
    log('autoplay: side locked to', side, '(no user signal)');
    return side;
  }

  // bot games: locate the bot's element in a player row next to the board and
  // decide whether it sits above or below the board - no chess.com row class
  // names needed (they change between builds). the user is the opposite side.
  // the search stays inside player rows: scanning the whole page used to match
  // sidebar/nav text like "Play Bots" and invert the player's colour.
  function detectUserSideFromBot(flipped) {
    try {
      const boardEl = getBoardEl();
      if (!boardEl) return null;
      const br = boardEl.getBoundingClientRect();
      if (br.width <= 0 || br.height <= 0) return null;
      const inPlayerRow = (el) => !!(el.closest && el.closest(
        '.player-top, .player-bottom, .board-player-default--top, .board-player-default--bottom, ' +
        '.clock-top, .clock-bottom, [class*="player-row"], [class*="player-component"], ' +
        '[class*="player-tagline"], [class*="user-tagline"]'
      ));
      const nearBoard = (el) => {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        if (r.right < br.left - 60 || r.left > br.right + 60) return false;
        const cy = r.top + r.height / 2;
        return cy > br.top - 220 && cy < br.bottom + 220;
      };
      let botEl = null;
      const marked = document.querySelectorAll('.computer-icon, .bot-avatar, [class*="bot-icon"], .player-bot, [class*="computer-avatar"]');
      for (const el of marked) {
        if (!inPlayerRow(el) || !nearBoard(el)) continue;
        botEl = el; break;
      }
      if (!botEl) {
        // text fallback: a short leaf element naming a bot ("Hikaru-bot")
        const all = document.querySelectorAll('a, span, div');
        for (const el of all) {
          if (el.children.length > 0) continue;
          const t = (el.textContent || '').trim();
          if (!t || t.length > 40) continue;
          if (!/\bbot\b|computer/i.test(t)) continue;
          if (!inPlayerRow(el) || !nearBoard(el)) continue;
          botEl = el; break;
        }
      }
      if (!botEl) return null;
      const er = botEl.getBoundingClientRect();
      const botAbove = (er.top + er.height / 2) < br.top + br.height / 2;
      // visual top is white on a normal board, black when flipped.
      if (botAbove) return flipped ? 'b' : 'w'; // bot on top, user at bottom
      return flipped ? 'w' : 'b';               // bot at bottom, user on top
    } catch (_) { return null; }
  }

  function algebraicToCoord(sq) {
    return { file: FILES.indexOf(sq[0]), rank: parseInt(sq[1]) - 1 };
  }

  function coordToSquareName(coord) {
    return FILES[coord.file] + (coord.rank + 1);
  }

  function coordToPixel(boardEl, coord, flipped) {
    const rect = boardEl.getBoundingClientRect();
    const sq = Math.min(rect.width, rect.height) / 8;
    const f = flipped ? 7 - coord.file : coord.file;
    const r = flipped ? 7 - coord.rank : coord.rank;
    return {
      x: rect.left + f * sq + sq / 2,
      y: rect.top + (7 - r) * sq + sq / 2
    };
  }

  // isolated-world synthetic events - kept only as a last-ditch in-page
  // fallback. the real autoplay path now routes through background, which
  // injects into the page's MAIN world (see background.js INJECT_MOVE_FN).
  function fireEvents(target, type, x, y) {
    const mouseEv = new MouseEvent(type, {
      bubbles: true, cancelable: true, view: window,
      clientX: x, clientY: y, button: 0,
      buttons: type === 'mousedown' ? 1 : 0
    });
    target.dispatchEvent(mouseEv);
    try {
      const ptrEv = new PointerEvent('pointer' + type, {
        bubbles: true, cancelable: true, view: window,
        clientX: x, clientY: y, button: 0,
        buttons: type === 'mousedown' ? 1 : 0,
        pointerType: 'mouse', pointerId: 1, isPrimary: true
      });
      target.dispatchEvent(ptrEv);
    } catch(_) {}
  }

  function findSquareEl(boardEl, coord, flipped) {
    // chess.com squares have class "square-XY" where X=file(1-8), Y=rank(1-8)
    const fileNum = coord.file + 1;
    const rankNum = coord.rank + 1;
    let el = boardEl.querySelector('.square-' + fileNum + rankNum);
    if (el) return el;
    const p = coordToPixel(boardEl, coord, flipped);
    return document.elementFromPoint(p.x, p.y) || boardEl;
  }

  // route a click-to-move through background. background injects a function
  // into the page's MAIN world that tries board.move / board.game.move /
  // __chessboard__ / React fiber first (using the algebraic move directly),
  // then a full pointer drag sequence on the pixels as fallback.
  // resolves to { ok, path, diag }.
  function bgPointerMove(boardEl, fromCoord, toCoord, flipped, moverSide, dragOnly) {
    const p1 = coordToPixel(boardEl, fromCoord, flipped);
    const p2 = coordToPixel(boardEl, toCoord, flipped);
    const fromAlg = coordToSquareName(fromCoord);
    const toAlg = coordToSquareName(toCoord);
    return new Promise(resolve => {
      chrome.runtime.sendMessage(
        {
          type: 'CLICK_MOVE',
          fromX: p1.x, fromY: p1.y, toX: p2.x, toY: p2.y,
          fromAlg, toAlg, moverSide, dragOnly: !!dragOnly
        },
        (resp) => resolve(resp || { ok: false, err: 'no response' })
      );
    });
  }

  // undo a move that only touched chess.com's local game model. the api
  // candidates call board.game.move()/undo() on the same object, so undo is
  // the exact counterpart and costs nothing when the move never applied.
  function bgRevertMove() {
    return new Promise(resolve => {
      chrome.runtime.sendMessage({ type: 'REVERT_MOVE' }, (resp) => {
        resolve(resp || { ok: false, err: 'no response' });
      });
    });
  }

  // route a single tap through background (used for the promotion chooser).
  function bgTap(x, y) {
    return new Promise(resolve => {
      chrome.runtime.sendMessage(
        { type: 'CLICK_TAP', x, y },
        (resp) => resolve(resp || { ok: false, err: 'no response' })
      );
    });
  }

  // try to use chess.com's own board API as a fallback.
  // the wc-chess-board element sometimes exposes a move() or game object.
  function tryBoardAPI(boardEl, fromAlg, toAlg, promotion) {
    try {
      // method 1: boardEl.move({from, to, promotion})
      if (typeof boardEl.move === 'function') {
        boardEl.move({ from: fromAlg, to: toAlg, promotion: promotion || 'q' });
        log('autoplay: boardEl.move() succeeded');
        return true;
      }
      // method 2: boardEl.game.move()
      if (boardEl.game && typeof boardEl.game.move === 'function') {
        boardEl.game.move({ from: fromAlg, to: toAlg, promotion: promotion || 'q' });
        log('autoplay: game.move() succeeded');
        return true;
      }
      // method 3: chess.com's global chess board instance
      if (window.chessBoard && typeof window.chessBoard.move === 'function') {
        window.chessBoard.move({ from: fromAlg, to: toAlg, promotion: promotion || 'q' });
        log('autoplay: global board move succeeded');
        return true;
      }
    } catch (e) {
      log('autoplay: board API failed', e);
    }
    return false;
  }

  // record the marker that reconcileJustPlayed reads back.
  function markJustPlayed(fromAlg, toAlg, char) {
    const moverSide = char === char.toUpperCase() ? 'w' : 'b';
    STATE.justPlayed = { from: fromAlg, to: toAlg, char, moverSide, at: Date.now() };
    STATE.lastKnownTurn = moverSide === 'w' ? 'b' : 'w';
  }

  // the piece has to leave its square AND arrive somewhere. a cancelled drag
  // or a rejected api call can leave the from-square empty for a frame while
  // the board re-renders, and "from empty" alone used to count as a win.
  function moveLanded(boardEl, fromAlg, toAlg) {
    const pieces = readPieces(boardEl);
    const fromCoord = algebraicToCoord(fromAlg);
    const toCoord = algebraicToCoord(toAlg);
    const stillOnFrom = pieces.some(p => p.file === fromCoord.file && p.rank === fromCoord.rank);
    const onTo = pieces.some(p => p.file === toCoord.file && p.rank === toCoord.rank);
    return !stillOnFrom && onTo;
  }

  async function moveLandedSettled(boardEl, fromAlg, toAlg, budgetMs) {
    const deadline = Date.now() + (budgetMs || 500);
    do {
      if (moveLanded(boardEl, fromAlg, toAlg)) return true;
      await new Promise(r => setTimeout(r, 60));
    } while (Date.now() < deadline);
    return false;
  }

  // chess.com's receipt for a move: the mover's clock stops, or the move list
  // grows one ply. true = accepted, false = still the mover's turn, null = the
  // page exposes neither (analysis board / puzzle / clipped UI) so we cannot
  // verify and must not block.
  async function waitForSiteAccept(boardEl, moverSide, pliesBefore, budgetMs, fromAlg, toAlg) {
    const deadline = Date.now() + (budgetMs || 1200);
    let clockObserved = false;
    const wantHl = (fromAlg && toAlg) ? [fromAlg, toAlg].sort().join('') : null;
    while (Date.now() < deadline) {
      if (wantHl && lastMoveHighlightKey(boardEl) === wantHl) return true;
      const ct = siteTurnFromClock(isFlipped(boardEl));
      if (ct) {
        clockObserved = true;
        if (ct !== moverSide) return true;
      }
      if (!clockObserved && pliesBefore !== null) {
        const plies = moveListPlies();
        if (plies !== null && plies > pliesBefore) return true;
      }
      await new Promise(r => setTimeout(r, 70));
    }
    return clockObserved ? false : null;
  }

  // undo a local-only slide, but ONLY when the board still shows exactly that
  // slide (from empty, our piece on to). if anything else moved meanwhile -
  // the user's own move - undoing would eat their move instead.
  async function revertLocalMove(reason, boardEl, fromAlg, toAlg, char) {
    if (boardEl && fromAlg && toAlg && char) {
      const pieces = readPieces(boardEl);
      const fromC = algebraicToCoord(fromAlg);
      const toC = algebraicToCoord(toAlg);
      const stillFrom = pieces.some(p => p.file === fromC.file && p.rank === fromC.rank);
      const onTo = pieces.some(p => p.file === toC.file && p.rank === toC.rank && p.char === char);
      if (stillFrom || !onTo) {
        log('autoplay: skip revert - board no longer shows our local slide (' + reason + ')');
        return;
      }
    }
    try {
      const r = await bgRevertMove();
      log('autoplay: reverted local-only move (' + reason + ')', r && r.path || r);
    } catch (e) {
      log('autoplay: revert failed', e && e.message || e);
    }
    await new Promise(r => setTimeout(r, 140));
  }

  // UCI castling is written as the king's square to the ROOK's square
  // (e1h1 / e1a1). chess.com's board wants the king's DESTINATION (g1 / c1)
  // for both the drag drop and the api object. feeding it e1h1 makes the drag
  // land on the rook, get rejected, and the piece snap back - which is exactly
  // the "move did not register ... piece still on e1" line.
  function toUiMove(uci, pieces) {
    if (!uci || uci.length < 4) return uci;
    const from = uci.slice(0, 2);
    const to = uci.slice(2, 4);
    const fromCoord = algebraicToCoord(from);
    const piece = pieces.find(p => p.file === fromCoord.file && p.rank === fromCoord.rank);
    if (piece && piece.char.toLowerCase() === 'k') {
      const df = FILES.indexOf(to[0]) - FILES.indexOf(from[0]);
      if (Math.abs(df) >= 2) {
        const kingTo = (df > 0 ? 'g' : 'c') + from[1];
        return from + kingTo + uci.slice(4);
      }
    }
    return uci;
  }

  async function executeMove(boardEl, fromAlg, toAlg, flipped, expectedSide) {
    log('autoplay executing', fromAlg, '->', toAlg);

    // SAFETY: verify the from-square actually has a piece of our color.
    const pieces = readPieces(boardEl);
    // castling rewrite before anything is measured or injected
    const uiMove = toUiMove(fromAlg + toAlg, pieces);
    if (uiMove !== fromAlg + toAlg) {
      log('autoplay: castling rewritten for the board', fromAlg + toAlg, '->', uiMove);
      fromAlg = uiMove.slice(0, 2);
      toAlg = uiMove.slice(2, 4);
    }
    const fromCoord = algebraicToCoord(fromAlg);
    const toCoord = algebraicToCoord(toAlg);
    const piece = pieces.find(p => p.file === fromCoord.file && p.rank === fromCoord.rank);
    if (!piece) {
      log('autoplay: ABORTED - no piece on', fromAlg, '(stale move, position changed)');
      setStatus('stale move aborted', '#ff5555');
      return false;
    }
    // use the side captured when the move was scheduled - never re-derive it
    // here. the board flip or the player-row DOM can change during the delay,
    // and re-deriving made autoplay own the wrong colour's piece.
    const autoSide = expectedSide || determineAutoSide(flipped);
    const isOurPiece = (autoSide === 'w' && piece.char === piece.char.toUpperCase())
                    || (autoSide === 'b' && piece.char === piece.char.toLowerCase());
    if (!isOurPiece) {
      log('autoplay: ABORTED - piece on', fromAlg, 'is', piece.char, '(not ours)');
      setStatus('wrong piece aborted', '#ff5555');
      return false;
    }
    const moverSide = piece.char === piece.char.toUpperCase() ? 'w' : 'b';
    // and the board must actually be waiting for that side. a stale PV or a
    // mid-delay board change otherwise injects a move for the other colour.
    const turnNow = resolveTurn(pieces, flipped, boardEl);
    if (turnNow !== moverSide) {
      log('autoplay: ABORTED - board says', turnNow, 'to move, move is for', moverSide);
      setStatus('stale side aborted', '#ff5555');
      return false;
    }
    const plies0 = moveListPlies();
    log('autoplay: verified', piece.char, 'on', fromAlg, 'mover', moverSide, 'plies', plies0);

    // ---- tier 1: isolated-world board API (cheap, no round-trip) ----------
    // boardEl.move() if it exists is callable from the isolated world since
    // the method lives on the element itself. some of these mutate only the
    // local game model, so the site receipt decides whether it counts.
    if (STATE.tryApiFirst && !STATE.forceDrag && tryBoardAPI(boardEl, fromAlg, toAlg)) {
      await handlePromotion(fromAlg, toAlg);
      await new Promise(r => setTimeout(r, 100));
      if (await moveLandedSettled(boardEl, fromAlg, toAlg)) {
        const ack = await waitForSiteAccept(boardEl, moverSide, plies0, 1200, fromAlg, toAlg);
        if (ack !== false) {
          log('autoplay: move confirmed via isolated board API (site ack=' + ack + ')');
          markJustPlayed(fromAlg, toAlg, piece.char);
          return true;
        }
        log('autoplay: board API slid the piece locally, chess.com still has', moverSide, 'to move - undoing, using real input');
        await revertLocalMove('api not accepted', boardEl, fromAlg, toAlg, piece.char);
        STATE.forceDrag = true;
      } else {
        log('autoplay: isolated board API returned but the piece did not land, escalating');
      }
    }

    // ---- tier 2: MAIN-world injector via background ----------------------
    // real pointer drag first: chess.com's own handler validates and submits
    // it, so a piece only moves when the site actually took the move. the api
    // ladder is only reached on the last attempt (or when drag is known bad).
    for (let attempt = 1; attempt <= 3; attempt++) {
      const dragOnly = attempt < 3 || STATE.forceDrag;
      log('autoplay: MAIN-world injector attempt', attempt, dragOnly ? '(drag only)' : '(api fallback)');
      const resp = await bgPointerMove(boardEl, fromCoord, toCoord, flipped, moverSide, dragOnly);
      // log path + diag explicitly (not collapsed Object) so the console
      // shows exactly which injector path fired and what it found.
      const path = resp && resp.path || '?';
      const diag = resp && resp.diag || {};
      log('autoplay: injector attempt', attempt, 'path=' + path,
          'board=' + (diag.boardTag || '?') + '.' + (diag.boardClass || '?'),
          'reactFiber=' + (diag.reactFiber || 'none'),
          'tried=' + JSON.stringify(diag.triedPaths || []));
      // brief settle for the board to apply the move / open promotion chooser
      await new Promise(r => setTimeout(r, 180));
      await handlePromotion(fromAlg, toAlg);
      await new Promise(r => setTimeout(r, 100));

      if (await moveLandedSettled(boardEl, fromAlg, toAlg)) {
        const ack = await waitForSiteAccept(boardEl, moverSide, plies0, 1600, fromAlg, toAlg);
        if (ack !== false) {
          log('autoplay: move confirmed via MAIN-world injector on attempt', attempt, '(' + path + ', site ack=' + ack + ')');
          markJustPlayed(fromAlg, toAlg, piece.char);
          return true;
        }
        log('autoplay: piece moved via', path, 'but chess.com still has', moverSide, 'to move - not a real move');
        await revertLocalMove('injector not accepted', boardEl, fromAlg, toAlg, piece.char);
        // any api path that slid without submitting is dead on this build.
        // stop crediting api paths entirely and only use real input.
        if (path && path !== 'drag') STATE.forceDrag = true;
        continue;
      }
      log('autoplay: move did not register on attempt', attempt, '- piece still on', fromAlg, '(path=' + path + ')');
    }

    // ---- tier 3: isolated-world synthetic events (last ditch) ------------
    // same pixels, no background round-trip. weakest path, kept as a fallback
    // for the case where the background service worker has gone to sleep and
    // a restart would take too long.
    log('autoplay: last-ditch isolated-world synthetic events');
    const p1 = coordToPixel(boardEl, fromCoord, flipped);
    const p2 = coordToPixel(boardEl, toCoord, flipped);
    const fromEl = findSquareEl(boardEl, fromCoord, flipped);
    const toEl   = findSquareEl(boardEl, toCoord, flipped);
    fireEvents(fromEl, 'mousedown', p1.x, p1.y);
    fireEvents(boardEl, 'mousedown', p1.x, p1.y);
    fireEvents(fromEl, 'mouseup', p1.x, p1.y);
    fireEvents(boardEl, 'mouseup', p1.x, p1.y);
    fireEvents(fromEl, 'click', p1.x, p1.y);
    fireEvents(boardEl, 'click', p1.x, p1.y);
    await new Promise(r => setTimeout(r, 80));
    fireEvents(toEl, 'mousedown', p2.x, p2.y);
    fireEvents(boardEl, 'mousedown', p2.x, p2.y);
    fireEvents(toEl, 'mouseup', p2.x, p2.y);
    fireEvents(boardEl, 'mouseup', p2.x, p2.y);
    fireEvents(toEl, 'click', p2.x, p2.y);
    fireEvents(boardEl, 'click', p2.x, p2.y);
    await new Promise(r => setTimeout(r, 140));
    await handlePromotion(fromAlg, toAlg);
    await new Promise(r => setTimeout(r, 80));
    if (await moveLandedSettled(boardEl, fromAlg, toAlg)) {
      const ack = await waitForSiteAccept(boardEl, moverSide, plies0, 1200, fromAlg, toAlg);
      if (ack !== false) {
        log('autoplay: move confirmed via isolated-world synthetic events (site ack=' + ack + ')');
        markJustPlayed(fromAlg, toAlg, piece.char);
        return true;
      }
      log('autoplay: synthetic events slid the piece but the site still has', moverSide, 'to move');
      await revertLocalMove('synthetic not accepted', boardEl, fromAlg, toAlg, piece.char);
    }

    log('autoplay: FAILED after all tiers');
    setStatus('autoplay failed', '#ff5555');
    return false;
  }

  async function handlePromotion(fromAlg, toAlg) {
    const fr = fromAlg[1], tr = toAlg[1];
    if (!((fr === '7' && tr === '8') || (fr === '2' && tr === '1'))) return;
    await new Promise(r => setTimeout(r, 250));
    const sels = [
      '.promotion-piece-q', '.promotion-queen',
      '[data-piece="q"]', '.promotion-piece:first-child',
      '.promotion-context piece-q', '.piece-promotion-q',
      'piece-q', '.promotion piece[q]'
    ];
    let qBtn = null;
    for (const s of sels) {
      qBtn = document.querySelector(s);
      if (qBtn) break;
    }
    if (!qBtn) {
      log('autoplay: promotion dialog not found');
      return;
    }
    const r = qBtn.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    // route through background so the tap fires from the page's MAIN world.
    const resp = await bgTap(cx, cy);
    log('autoplay: promoted to queen via MAIN-world tap', resp);
    // fallback: isolated-world synthetic events if the background tap missed
    await new Promise(res => setTimeout(res, 60));
    const stillOpen = document.querySelector('.promotion-piece-q, .promotion-queen, .promotion-context');
    if (stillOpen) {
      fireEvents(qBtn, 'mousedown', cx, cy);
      fireEvents(qBtn, 'mouseup', cx, cy);
      fireEvents(qBtn, 'click', cx, cy);
      log('autoplay: promotion fallback isolated-world tap');
    }
  }

  // ============================================================
  // evasion layer — timing, move selection, tab-focus gating
  // ============================================================

  // Box-Muller gaussian. mean in ms, std in ms.
  function gaussianRandom(mean, std) {
    let u = 0, v = 0;
    while (u === 0) u = Math.random();
    while (v === 0) v = Math.random();
    const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    return mean + z * std;
  }

  // detect the from-square of chess.com's last-move highlight.
  // chess.com paints two squares with .highlight / [class*="last-move"] and
  // tags each with .square-XY. the from-square is whichever of the two does
  // NOT currently hold a piece. returns null if not found.
  function getLastMoveFromSquare() {
    const boardEl = getBoardEl();
    if (!boardEl) return null;
    const squares = boardEl.querySelectorAll('.highlight, .last-move-highlight, [class*="last-move"]');
    if (!squares || squares.length < 2) return null;
    for (const sq of squares) {
      const cls = sq.className || '';
      const m = cls.match(/square-(\d)(\d)/);
      if (!m) continue;
      const file = parseInt(m[1]) - 1;
      const rank = parseInt(m[2]) - 1;
      const piece = sq.querySelector('.piece') || (sq.classList && sq.classList.contains('piece') ? sq : null);
      if (!piece) {
        return FILES[file] + (rank + 1);
      }
    }
    // fallback: assume the first square is the from
    const cls0 = squares[0].className || '';
    const m0 = cls0.match(/square-(\d)(\d)/);
    if (m0) return FILES[parseInt(m0[1]) - 1] + parseInt(m0[2]);
    return null;
  }

  // detect a forced / recapture shape from the PV list. a single legal move or
  // an obvious recapture manifests as a huge eval gap between rank 1 and rank 2:
  // every alternative loses material, so the gap blows past 1.5 pawns.
  function detectForcedMove(pvs) {
    if (!pvs || pvs.length < 2) return true; // only one line => effectively forced
    const cp0 = pvs[0].cp;
    const cp1 = pvs[1].cp;
    if (cp0 === null || cp0 === undefined || cp1 === null || cp1 === undefined) return false;
    const gap = Math.abs(cp0 - cp1);
    return gap >= 150; // 1.5 pawns gap => alternatives are clearly worse
  }

  // compute human-like delay.
  // 1. popup min/max override: when both are set (>0), a uniform draw on that
  //    range is the schedule. absolute floor 350ms.
  // 2. deep-think spike: 6% of moves take 6-15s — the tank pause on a complex
  //    position. a player who never goes long is as machine-shaped as one who
  //    never goes short.
  // 3. otherwise: base gaussian 2800±900 clamped 800-7000. difficult positions
  //    (eval gap < 0.4 pawns between rank 1 and 2) multiply 1.6-2.2x. forced
  //    positions (huge eval gap) collapse to 500-1000ms — no capture-recapture
  //    below that ever looks like preloading.
  // 4. fatigue drift: on long games the baseline slowly creeps up with total
  //    plies played (up to +25%). machine timing that stays statistically
  //    flat across 60 moves reads machine-shaped; humans slow down. this is
  //    on top of, not instead of, the per-move jitter above.
  // 5. move-time noise: never quantise to a stable value — every draw is
  //    jittered with a +/-8% uniform spread, so no two delays are identical
  //    and no bucket ever repeats.
  // totalPlies lives at module scope; fed by syncBoardState.
  function fatigueMultiplier() {
    return Math.min(1.25, 1 + totalPlies * 0.0015);
  }
  // jitter a scheduled delay by +/-8%, never landing on the same value twice.
  function jitterMs(ms, pct) {
    const p = pct === undefined ? 0.08 : pct;
    return Math.round(ms * (1 + (Math.random() * 2 - 1) * p));
  }
  function computeDelay(pvs, fen) {
    const mn = STATE.autoplayMinDelay | 0;
    const mx = STATE.autoplayMaxDelay | 0;
    // explicit range wins - including 0/0, which means instant. no floor, no
    // spike, no fatigue, no jitter: the numbers in the popup are the schedule.
    // (auto timing only applies when the range is invalid, max < min)
    if (mx >= mn && mx >= 0) {
      const span = mx - mn;
      return span > 0 ? Math.round(mn + Math.random() * span) : mn;
    }
    const fatigue = fatigueMultiplier();
    if (Math.random() < 0.06) {
      const tank = Math.round(6000 + Math.random() * 9000);
      log('timing: deep-think spike', tank, 'ms');
      return tank;
    }
    if (!pvs || !pvs.length) {
      return jitterMs(Math.max(800, Math.min(7000, Math.round(gaussianRandom(2800, 900) * fatigue))));
    }
    const cp0 = pvs[0].cp;
    const cp1 = pvs.length > 1 ? pvs[1].cp : null;
    if (detectForcedMove(pvs)) {
      return jitterMs(Math.round((500 + Math.random() * 500) * fatigue)); // 500-1000 * fatigue
    }
    let base = gaussianRandom(2800, 900);
    base = Math.max(800, Math.min(7000, base));
    if (cp0 !== null && cp0 !== undefined && cp1 !== null && cp1 !== undefined) {
      const gap = Math.abs(cp0 - cp1);
      if (gap < 40) {
        const mult = 1.6 + Math.random() * 0.6; // 1.6-2.2
        base = Math.min(7000, Math.round(base * mult));
      }
    }
    return jitterMs(Math.round(base * fatigue));
  }

  // weighted move selector. pvs is an array of {moves, cp, mate, depth}.
  // returns the chosen UCI move string (e.g. 'e2e4').
  // distribution when not in a blunder trigger:
  //   25% rank 1, 60% rank 2, 15% rank 3
  // when our advantage is >= 3.0 pawns, with ~30% probability, play a move
  // that drops 0.3-0.8 pawns instead (a human coasting while ahead).
  // every nextHumanMoveAt moves, skip the weighted path and play a plan-like
  // move (last-moved piece again if available, else rank 3).
  function selectMoveFromPVs(pvs, pieces, turn, flipped) {
    if (!pvs || !pvs.length) return null;
    const rank = (i) => pvs[i] && pvs[i].moves && pvs[i].moves[0] ? pvs[i].moves[0] : null;

    // mate discipline: a forced mate for us is finished, never detoured.
    // the fastest mate is rank 1 - no human-move trigger, no coasting blunder.
    const mateTop = pvs[0].mate;
    if (mateTop !== null && mateTop !== undefined && mateTop > 0) {
      log('evasion: mate in', mateTop, '- finishing at rank 1');
      return rank(0);
    }
    // strength-first: play the engine's best move, every move. the old
    // rank-2/rank-3 spread exists only for disguise and is off by default now.
    if (STATE.alwaysBestMove) {
      log('selector: always-best on -> rank 1', rank(0));
      return rank(0);
    }
    // never step into a forced mate against us when rank 1 avoids it.
    const losing = (i) => {
      const m = pvs[i] && pvs[i].mate;
      return m !== null && m !== undefined && m < 0;
    };
    const mateSafe = !losing(0);

    // --- occasional human move (every 8-15 moves) ---------------------
    STATE.humanMoveCounter = (STATE.humanMoveCounter || 0) + 1;
    if (STATE.humanMoveCounter >= STATE.nextHumanMoveAt) {
      STATE.humanMoveCounter = 0;
      STATE.nextHumanMoveAt = 8 + Math.floor(Math.random() * 8);
      log('evasion: human-move trigger, next at +' + STATE.nextHumanMoveAt);
      // preference 1: move the piece that just moved again, if it's in the PVs
      const lastFrom = getLastMoveFromSquare() || STATE.lastAutoMoveFrom;
      if (lastFrom) {
        for (let i = 1; i < pvs.length && i < 6; i++) {
          const mv = rank(i);
          if (!mv) continue;
          if (mateSafe && losing(i)) continue;
          if (mv.slice(0, 2) === lastFrom) {
            log('evasion: human move = continue plan with', mv, '(rank', i + 1 + ')');
            return mv;
          }
        }
      }
      // preference 2: a central pawn push from the PV list (rank 2-5)
      for (let i = 1; i < pvs.length && i < 6; i++) {
        const mv = rank(i);
        if (!mv) continue;
        if (mateSafe && losing(i)) continue;
        const f = mv.slice(0, 2);
        const file = FILES.indexOf(f[0]);
        if (file >= 2 && file <= 5) {
          log('evasion: human move = central pawn push', mv, '(rank', i + 1 + ')');
          return mv;
        }
      }
      // preference 3: rank 3 if available, else rank 2 (never a mate line)
      const fallback = (mateSafe && losing(2)) ? (rank(1) || rank(0)) : (rank(2) || rank(1) || rank(0));
      log('evasion: human move fallback', fallback);
      return fallback;
    }

    const cp0 = pvs[0].cp;
    const mate0 = pvs[0].mate;
    // --- blunder-while-ahead trigger ----------------------------------
    const winning = (cp0 !== null && cp0 !== undefined && cp0 >= 300)
                 || (mate0 !== null && mate0 !== undefined && mate0 > 0 && mate0 <= 5);
    if (winning && Math.random() < 0.30) {
      const target0 = (cp0 === null || cp0 === undefined) ? null : cp0 - 30;
      const target1 = (cp0 === null || cp0 === undefined) ? null : cp0 - 80;
      for (let i = 1; i < pvs.length; i++) {
        const cpI = pvs[i].cp;
        if (cpI === null || cpI === undefined) continue;
        if (cpI <= target0 && cpI >= target1) {
          const mv = rank(i);
          if (mv) {
            log('evasion: coasting blunder', mv, 'cp', cpI, '(drops', ((cp0 - cpI) / 100).toFixed(2), 'pawns)');
            return mv;
          }
        }
      }
      // no PV in the drop window — fall through to weighted selector
    }

    // --- weighted selector: trained per-phase weights when loaded,
    // otherwise baseline 25% rank1 / 60% rank2 / 15% rank3 --------------
    let cut1 = 0.25, cut2 = 0.85;
    try {
      const ph = !pieces ? null : (pieces.length > 24 ? 'opening' : (pieces.length > 14 ? 'middlegame' : 'endgame'));
      const w = STATE.tunedWeights && STATE.tunedWeights.phases && ph ? STATE.tunedWeights.phases[ph] : null;
      if (w && isFinite(w.rank1) && isFinite(w.rank2)) {
        cut1 = Math.min(0.9, Math.max(0.01, Number(w.rank1)));
        cut2 = Math.min(0.99, Math.max(cut1 + 0.01, cut1 + Number(w.rank2)));
      }
    } catch (_) {}
    const r = Math.random();
    let chosen, chosenRank;
    if (r < cut1) { chosen = rank(0); chosenRank = 1; }
    else if (r < cut2) { chosen = rank(1) || rank(0); chosenRank = 2; }
    else { chosen = rank(2) || rank(1) || rank(0); chosenRank = 3; }
    if (!chosen) chosen = rank(0); chosenRank = chosen === rank(0) ? 1 : chosenRank;
    // mate guard: if the pick walks into a forced mate rank 1 avoids, use rank 1.
    if (mateSafe && chosen !== rank(0)) {
      const pickedIdx = pvs.findIndex(p => p && p.moves && p.moves[0] === chosen);
      if (pickedIdx > 0 && losing(pickedIdx)) {
        log('evasion: mate guard - rejecting', chosen, 'for rank 1', rank(0));
        chosen = rank(0); chosenRank = 1;
      }
    }
    log('evasion: weighted pick rank', chosenRank, '=', chosen, '(r=' + r.toFixed(2) + ')');
    return chosen;
  }

  // find the PV rank (1-based) that produced `move`, or 0 if unknown.
  function pvRankOf(pvs, move) {
    if (!pvs || !move) return 0;
    for (let i = 0; i < pvs.length; i++) {
      if (pvs[i] && pvs[i].moves && pvs[i].moves[0] === move) return i + 1;
    }
    return 0;
  }

  function maybeAutoplay(pvs, boardEl, flipped, turn, fen) {
    log('autoplay check: enabled=' + STATE.autoplay, 'turn=' + turn, 'flipped=' + flipped);
    if (!STATE.autoplay) return;
    if (STATE.autoInFlight) return;
    if (!pvs || !pvs.length || !pvs[0].moves || !pvs[0].moves[0]) return;
    const autoSide = determineAutoSide(flipped);
    if (turn !== autoSide) {
      log('autoplay: not our turn (turn=' + turn + ' autoSide=' + autoSide + ')');
      return;
    }
    // CROSS-CHECK: the site clock is the second opinion, not the judge. a clock
    // that lags a settled board must not drop the move; clockVetoesTurn gives
    // it a grace window and trusts a verified board turn after that.
    if (STATE.tabHidden) {
      log('autoplay: tab hidden, deferring');
      return;
    }
    // the user is mid-move (piece lifted or selected): never take the turn
    // from them. this is the "autoplay moved and I couldn't" guard.
    try {
      if (boardEl.querySelector('.piece.dragging, .dragging, .square-selected, .piece.selected, .selected')) {
        log('autoplay: user is interacting with the board, deferring');
        return;
      }
    } catch (_) {}

    const pieces = readPieces(boardEl);
    const clockVeto = clockVetoesTurn(turn, flipped, pieces);
    if (clockVeto !== 'ok') {
      // retry once the clock has had time to flip instead of losing the ply.
      // analyze() clears this timer if the board changes under it.
      if (clockVeto === 'wait' && !STATE.pendingAutoMove) {
        const retryBoard = boardEl, retryFlipped = flipped, retryTurn = turn, retryFen = fen, retryPvs = pvs;
        STATE.pendingAutoMove = setTimeout(() => {
          STATE.pendingAutoMove = null;
          if (!STATE.autoplay || !STATE.enabled || STATE.tabHidden) return;
          if (STATE.autoInFlight) return;
          const b = getBoardEl() || retryBoard;
          maybeAutoplay(retryPvs, b, retryFlipped, retryTurn, retryFen);
        }, 300);
      }
      return;
    }
    // one move per position. without this a rejected move that still slid the
    // piece re-reads as "our turn again" and autoplay fires twice for the same
    // ply, which is exactly how a double move sneaks through.
    const posSig = sigKey(piecesSignature(pieces)) + ':' + turn;
    if (STATE.autoDoneSig && Date.now() - (STATE.autoDoneAt || 0) > 20000) {
      STATE.autoDoneSig = null;
    }
    if (STATE.autoDoneSig === posSig) {
      log('autoplay: already played this position, waiting for the board to change');
      return;
    }

    // pick the actual move via the evasion selector (NOT necessarily rank 1)
    // first: if rank 1 is not legal for the side to move, the whole PV list is
    // stale (board changed under the search) - abort, do not guess.
    const pv0 = pvs[0] && pvs[0].moves && pvs[0].moves[0];
    if (!pv0 || !verifyMoveForSide(pv0, pieces, turn)) {
      log('autoplay: stale pvs for side', turn, '(rank 1', pv0, 'does not fit) - skipping');
      return;
    }
    let chosenUci = selectMoveFromPVs(pvs, pieces, turn, flipped);
    if (!chosenUci || chosenUci.length < 4) {
      log('autoplay: selector returned no move');
      return;
    }
    // verify the chosen move is for the correct side before scheduling
    if (!verifyMoveForSide(chosenUci, pieces, turn)) {
      log('autoplay: selector move', chosenUci, 'failed side-verify, falling back to rank 1');
      const fallback = pvs[0].moves[0];
      if (!fallback || !verifyMoveForSide(fallback, pieces, turn)) return;
      chosenUci = fallback;
    }
    const fromAlg = chosenUci.slice(0, 2);
    const toAlg = chosenUci.slice(2, 4);
    const chosenUciFull = chosenUci; // full uci incl. promotion suffix, captured before reuse

    if (STATE.pendingAutoMove) clearTimeout(STATE.pendingAutoMove);

    const delay = computeDelay(pvs, fen);
    const scheduledSig = sigKey(piecesSignature(pieces));
    STATE.lastAutoMoveFrom = fromAlg;
    setStatus('move in ' + Math.round(delay) + 'ms', '#ffd166');
    log('autoplay scheduled in', Math.round(delay), 'ms:', fromAlg, '->', toAlg, '(selector-chosen)');

    const fireScheduledAuto = () => {
      STATE.pendingAutoMove = null;
      if (!STATE.autoplay) {
        log('autoplay: aborted, toggle turned off during wait');
        return;
      }
      if (STATE.tabHidden) {
        log('autoplay: aborted, tab hidden during wait');
        return;
      }
      const boardEl2 = getBoardEl();
      if (!boardEl2) return;
      // board-disabled = chess.com locked input (opponent thinking / game over
      // / bot turn). retry briefly instead of dropping the move: bullet games
      // lock the board for a beat after every move and an aborted autoplay
      // move is a lost tempo.
      if (boardEl2.classList.contains('board-disabled')) {
        const tries = (STATE._autoDisabledTries = (STATE._autoDisabledTries || 0) + 1);
        if (tries <= 8) {
          log('autoplay: board disabled (input locked), retry', tries);
          STATE.pendingAutoMove = setTimeout(fireScheduledAuto, 250);
          return;
        }
        STATE._autoDisabledTries = 0;
        log('autoplay: board disabled (input locked), aborting');
        return;
      }
      STATE._autoDisabledTries = 0;
      const currentPieces = readPieces(boardEl2);
      if (currentPieces.length < 4 || currentPieces.length > 32) {
        log('autoplay: aborted, board mid-render');
        return;
      }
      // exact position check: any change at all invalidates the scheduled move
      // (the old FEN compare could let a half-applied move through).
      if (sigKey(piecesSignature(currentPieces)) !== scheduledSig) {
        log('autoplay: aborted, position changed during wait');
        return;
      }
      const currentTurn = resolveTurn(currentPieces, isFlipped(boardEl2), boardEl2);
      if (currentTurn !== autoSide) {
        log('autoplay: aborted, turn changed during wait');
        return;
      }
      // re-read the clock at fire time: the board can be visually settled while
      // chess.com has already handed the move to the other side. same veto
      // rules as the schedule gate — a verified board turn beats a lagging clock.
      const vetoNow = clockVetoesTurn(currentTurn, isFlipped(boardEl2), currentPieces);
      if (vetoNow === 'blocked') {
        log('autoplay: aborted at fire time — site clock disagrees with unverified turn', currentTurn);
        return;
      }
      if (vetoNow === 'wait') {
        log('autoplay: deferred at fire time — waiting for clock to catch up');
        STATE.lastFen = null;
        schedule();
        return;
      }
      STATE.autoDoneSig = posSig;
      STATE.autoDoneAt = Date.now();
      STATE.autoInFlight = true;
      executeMove(boardEl2, fromAlg, toAlg, isFlipped(boardEl2), autoSide).then(ok => {
        STATE.autoInFlight = false;
        if (!ok) {
          // injector missed: retry twice with light backoff. the board may have
          // been mid-animation or the service worker asleep. no infinite loop.
          STATE.autoRetry = (STATE.autoRetry || 0) + 1;
          if (STATE.autoRetry <= 2) {
            STATE.autoDoneSig = null;
            setTimeout(() => { STATE.lastFen = null; schedule(); }, 400 * STATE.autoRetry);
          }
          return;
        }
        STATE.autoRetry = 0;
        // record own-move training data: rank, cp loss vs rank-1, phase.
        // nothing leaves the page; stored in-memory + chrome.storage.local.
        try {
          const chosenUci = chosenUciFull;
          const pvsForRec = pvs || [];
          const bestPv = pvsForRec[0] || {};
          const chosenPv = pvsForRec.find(p => p.moves && p.moves[0] === chosenUci) || null;
          recordOwnMoveTraining({
            fen,
            chosenUci,
            bestUci: bestPv.moves ? bestPv.moves[0] : null,
            rank: pvRankOf(pvsForRec, chosenUci),
            cpChosen: chosenPv ? (chosenPv.cp || 0) : (bestPv.cp || 0),
            cpBest: bestPv.cp || 0,
            evalGiven: bestPv.cp !== undefined ? bestPv.cp : null,
            phase: phaseOf(boardEl2),
            engineId: STATE.engineId,
            totalPlies,
            ts: Date.now()
          });
        } catch (_) {}
        // do not snapshot here: executeMove only proves the piece left its
        // from-square, not that it landed. the next settled pass owns the new
        // position via the delta (pre-move snapshot -> opponent's turn).
        schedule();
      }).catch(err => {
        STATE.autoInFlight = false;
        STATE.autoDoneSig = null;
        log('autoplay: execution error', err && err.message || err);
      });
    };
    STATE.pendingAutoMove = setTimeout(fireScheduledAuto, delay);
  }

  let debounce = null;
  function schedule() {
    clearTimeout(debounce);
    // bullet: a 250ms debounce is a tempo. react in one frame instead.
    debounce = setTimeout(analyze, fastTimeControl() ? 15 : 250);
  }

  async function analyze() {
    if (!STATE.enabled) return;
    let boardEl = getBoardEl();
    if (!boardEl) { setStatus('no board', '#ff5555'); return; }
    let pieces = readPieces(boardEl);
    if (pieces.length < 4) { setStatus('reading...', '#ffd166'); return; }
    // double-render guard: during game load the board element can briefly hold
    // two piece sets (32 -> 64). any FEN built from that is garbage, so skip
    // this pass; the next mutation re-triggers cleanly.
    if (pieces.length > 32) { setStatus('reading...', '#ffd166'); return; }
    // settle gate: move animations flip square classes in stages. two reads
    // 90ms apart must agree before the delta arbiter is allowed to flip a turn,
    // otherwise a lifted piece counts as a move and the turn flips twice.
    if (STATE.boardSignature) {
      const firstSig = sigKey(piecesSignature(pieces));
      // a pending move scheduled for a position that is already gone must die
      // before anything else. its own signature check would also catch it, but
      // stop it here so it cannot fire inside the settle window.
      if (firstSig !== STATE.boardSignature && STATE.pendingAutoMove) {
        clearTimeout(STATE.pendingAutoMove);
        STATE.pendingAutoMove = null;
        log('autoplay: cancelled stale timer (board moved)');
      }
      await new Promise(r => setTimeout(r, fastTimeControl() ? 20 : 90));
      if (!STATE.enabled) return;
      const settledEl = getBoardEl();
      if (!settledEl) return;
      const settledPieces = readPieces(settledEl);
      if (sigKey(piecesSignature(settledPieces)) !== firstSig) {
        log('board still settling, deferring');
        schedule();
        return;
      }
      boardEl = settledEl;
      pieces = settledPieces;
    }
    // a shrinking move list means a new game loaded under the same tab -
    // reset latches even when the first position we see is already mid-game.
    // (skipped on the analysis board, where rewinding is normal)
    if (!isAnalysisBoard()) {
      const pliesNow = moveListPlies();
      if (pliesNow !== null) {
        // only a collapse to the beginning is a new game. a one-ply drop is
        // the injector undoing its own local slide, not a new match - treating
        // it as one re-locked the side mid-game.
        if (STATE._lastPlies != null && pliesNow < STATE._lastPlies && pliesNow <= 1) resetGameState();
        STATE._lastPlies = pliesNow;
      }
    }
    const flipped = isFlipped(boardEl);
    // orientation flip: the FEN body does not change when the board rotates,
    // so the cached lastFen would skip the redraw and arrows would stay drawn
    // for the old orientation (looking like they point at the wrong side).
    if ((STATE._lastFlipped === 'w' || STATE._lastFlipped === 'b') && STATE._lastFlipped !== flipped) {
      log('orientation changed', STATE._lastFlipped, '->', flipped, '— redrawing for the new view');
      STATE.lastFen = null;
      if (STATE.lastArrow) STATE.lastArrow.flipped = flipped;
      clearArrows(boardEl);
      STATE._lastFlipped = flipped;
      schedule();
      return;
    }
    STATE._lastFlipped = flipped;
    // analysis sandbox: both sides are "ours" for display; no autoplay.
    const analysisMode = isAnalysisBoard();
    // TURN: settled board delta is the arbiter (one move = one flip), the DOM
    // heuristics only seed the first pass, and the marker is a one-shot.
    let turn = resolveTurn(pieces, flipped, boardEl);
    let fen = boardToFEN(pieces, turn, detectEpSquare(pieces, turn, boardEl));
    // the clock can lag one ply. if the opponent's king is in check while we
    // think it's our move, the turn is stale: flip it or the engine aborts on
    // an illegal FEN and the whole wasm worker dies.
    if (turnWrongByCheck(pieces, turn)) {
      const corrected = turn === 'w' ? 'b' : 'w';
      log('turn corrected by check: ', turn, '->', corrected);
      turn = corrected;
      // keep the arbiter in sync too. otherwise the next resolveTurn() diffs
      // against the OLD side and flips straight back on an early return.
      STATE.knownTurn = corrected;
      STATE.lastKnownTurn = corrected;
      STATE.turnConfidence = 'check';
      fen = boardToFEN(pieces, turn, detectEpSquare(pieces, turn, boardEl));
    }
    // SAFETY: if the FEN turn is wrong, the engine returns a move for the wrong side.
    // Cross-check: if there's a king in check or the position looks like the opposite
    // side should move, flip. But the most reliable signal: if we already have a lastFen
    // and the position changed by ONE piece, the side that JUST moved is NOT the side to move.
    // Simplest robust check: the engine will return a move; we verify it matches the turn.
    // If not, flip the turn and rebuild the FEN. This is done after engine returns.
    if (fen === STATE.lastFen) return;
    // mid-render positions (promotion pawn on rank 8, king briefly missing)
    // would kill the wasm worker - skip the pass and let the next mutation
    // re-trigger once the board settles.
    const fenCheck = validateFen(fen);
    if (!fenCheck.ok) {
      log('fen rejected (' + fenCheck.why + '), waiting for a settled board:', fen);
      setStatus('invalid position', '#ffd166');
      return;
    }
    // a new position means the previous prediction can be scored now.
    recordPredictionOutcome(boardEl, turn);
    STATE.lastFen = fen;
    // CRITICAL: cancel any pending autoplay whenever position changes.
    // the old timer was for the OLD position and is now stale.
    if (STATE.pendingAutoMove) {
      clearTimeout(STATE.pendingAutoMove);
      STATE.pendingAutoMove = null;
      log('autoplay: cancelled stale timer (position changed)');
    }
    // arrows are replaced by the render paths below; the cached viewer arrow
    // survives the turn flip (renderCachedArrow) instead of blinking off.
    log('fen', fen, 'pieces', pieces.length, 'turn', turn, 'flipped', flipped, 'autoplay', STATE.autoplay);
    ensurePanel();
    setStatus('loading', '#ffd166');

    // 1. try lichess cloud-eval first (instant for book positions).
    // skipped in bullet: even a fast HTTP round-trip is an eternity when the
    // opponent replies instantly, and the local engine is already warm.
    if (STATE.useCloudEval && !fastTimeControl()) {
      const cloud = await cloudEval(fen);
      if (cloud && cloud.pvs && cloud.pvs.length) {
        const pvs = cloud.pvs.map(p => ({
          moves: p.moves.split(/\s+/),
          cp: p.cp !== undefined ? p.cp : null,
          mate: p.mate !== undefined ? p.mate : null,
          depth: cloud.depth
        }));
        setField('best', pvs[0].moves[0] ? (pvs[0].moves[0].slice(0,2) + '-' + pvs[0].moves[0].slice(2,4)) : '--');
        setField('depth', cloud.depth + ' (cloud)');
        setField('src', 'lichess');
        if (STATE.showEval) {
          let ev = '--';
          if (pvs[0].mate !== null) ev = `M${pvs[0].mate}`;
          else if (pvs[0].cp !== null) {
            const v = (pvs[0].cp / 100).toFixed(2);
            ev = (pvs[0].cp > 0 ? '+' : '') + v;
          }
          setField('eval', ev);
        }
        const autoSide = determineAutoSide(flipped);
        const isOurTurn = analysisMode || (turn === autoSide);
        const shouldShowArrows = STATE.showArrow && (!STATE.arrowsOnlyMyTurn || isOurTurn);
        if (shouldShowArrows) {
          renderArrows(boardEl, pvs, flipped);
        } else {
          renderCachedArrow(boardEl);
        }
        setStatus('idle', '#6cf36c');
        if (!analysisMode && isOurTurn && pvs[0].moves && pvs[0].moves[0]) {
          maybeAutoplay(pvs, boardEl, flipped, turn, fen);
        }
        loadEngine(() => {});
        return;
      }
    }

    // 2. local engine
    // analysis always runs at full depth + multiPV for analysis quality.
    // autoplay no longer downshifts depth on our turn: shallower thinking on
    // our own moves was a machine tell, and full-strength move choice is also
    // what made the AI strong. the move-time evasion layer still applies.
    const autoSide = determineAutoSide(flipped);
    const isOurTurn = analysisMode || (turn === autoSide);
    const useFastPath = !analysisMode && STATE.autoplay && isOurTurn;
    // full depth for both turns.
    const thinkDepth = STATE.depth;
    const shouldShowArrows = STATE.showArrow && (!STATE.arrowsOnlyMyTurn || isOurTurn);
    log('arrow decision: showArrow=' + STATE.showArrow, 'arrowsOnlyMyTurn=' + STATE.arrowsOnlyMyTurn, 'isOurTurn=' + isOurTurn, 'autoSide=' + autoSide, 'turn=' + turn, '-> shouldShow=' + shouldShowArrows, 'depth=' + thinkDepth);
    if (!shouldShowArrows) {
      renderCachedArrow(boardEl);
    }
    setStatus(useFastPath ? 'analyzing (instant)' : 'analyzing (max)', '#ffd166');
    loadEngine(async () => {
      // analysis sandbox: tell stockfish-family cores this is analysis
      // (contempt off, best play) so the eval is honest, not game-tempered.
      if (analysisMode && (STATE.engineId === 'linerR2' || String(STATE.engineId).indexOf('stockfish') === 0)) {
        STATE.engine.postMessage('setoption name UCI_AnalyseMode value true');
      }
      // autoplay path: MultiPV 5 so the evasion selector has ranks 1-5 to
      // pick from (the selector plays rank 2 60% of the time, so we need at
      // least 3 PVs, plus a couple more for the blunder-while-ahead picker).
      // opponent turn: MultiPV 3 = smartest, predicts their moves.
      if (useFastPath) {
        STATE.engine.postMessage('setoption name MultiPV value 5');
      } else {
        // wider spread when the opponent may move next: more candidates feed
        // the softmax predictor. analysis board predicts both sides, so 5 too.
        const mpv = (analysisMode || !isOurTurn) ? Math.max(STATE.multiPV, 5) : STATE.multiPV;
        STATE.engine.postMessage('setoption name MultiPV value ' + mpv);
      }
      const linerMs = linerMovetimeMs();
      // low on time: shallow + short beats deep + stale. a bullet move that
      // arrives after the position changed is discarded and costs the turn.
      const _fastClock = !analysisMode && fastTimeControl();
      const _movetime = _fastClock
        ? 90
        : (linerMs !== null ? linerMs : (useFastPath ? 800 : 4000));
      const _depth = _fastClock ? Math.min(thinkDepth, 12) : thinkDepth;
      if (_fastClock) log('fast time control: depth', _depth, 'movetime', _movetime);
      // LIVE UPDATE callback: render arrows as info arrives, not just at bestmove.
      // this gives sub-100ms arrow appearance instead of waiting for depth 14.
      const onLiveUpdate = (info) => {
        // the callback is invoked on EVERY live info line: the board can move
        // between lines, so never draw or fire from the captured snapshots.
        const liveBoard = getBoardEl();
        if (!liveBoard) return;
        const livePieces = readPieces(liveBoard);
        const startSig = sigKey(piecesSignature(pieces));
        if (sigKey(piecesSignature(livePieces)) !== startSig) {
          log('live update: board changed mid-search, ignoring info line');
          return;
        }
        const liveFlipped = isFlipped(liveBoard);
        // only show live arrows if shouldShowArrows is true (our turn)
        const liveAutoSide = determineAutoSide(liveFlipped);
        const liveIsOurTurn = analysisMode || (turn === liveAutoSide);
        const liveShouldShow = STATE.showArrow && (!STATE.arrowsOnlyMyTurn || liveIsOurTurn);
        // keep the Predict row live too - it is text, never an arrow
        if (info.pvs && info.pvs.length) updatePredictionField(info.pvs, liveIsOurTurn, turn);
        if (liveShouldShow && info.pvs && info.pvs.length && info.pvs[0].moves && info.pvs[0].moves[0]) {
          // verify the live move is for the correct side before drawing
          if (verifyMoveForSide(info.pvs[0].moves[0], livePieces, turn)) {
            renderArrows(liveBoard, info.pvs, liveFlipped);
            setField('best', info.pvs[0].moves[0].slice(0,2) + '-' + info.pvs[0].moves[0].slice(2,4));
            setField('src', engineTag() + ' (live d' + (info.depth || '?') + ')');
          }
        }
        // 1-minute bullet: an instant opponent means waiting for bestmove loses
        // the game. fire from the first usable PV (depth 4 sees simple tactics)
        // instead. one attempt per position: later info lines must not clear
        // and re-arm the 0ms timer, and the fire-time checks still guard it.
        if (_fastClock && !analysisMode && liveIsOurTurn && !STATE.autoInFlight
            && !STATE.pendingAutoMove && (info.depth || 0) >= 5 && info.pvs && info.pvs.length) {
          const fireSig = startSig + ':' + turn;
          if (STATE._bulletInstantSig === fireSig) return;
          const pv0 = info.pvs[0] && info.pvs[0].moves && info.pvs[0].moves[0];
          if (!pv0 || !verifyMoveForSide(pv0, livePieces, turn)) return;
          // best move must hold across two consecutive deeper info lines;
          // a depth-4 blunder that flips at depth 5 must not be fired.
          const prev = STATE._bulletBest;
          if (prev && prev.sig === fireSig && prev.move === pv0 && (info.depth || 0) > prev.depth) {
            STATE._bulletInstantSig = fireSig;
            STATE._bulletBest = null;
            log('bullet: instant autoplay from stable live depth', info.depth, 'move', pv0);
            maybeAutoplay(info.pvs, liveBoard, liveFlipped, turn, fen);
          } else {
            STATE._bulletBest = { sig: fireSig, move: pv0, depth: info.depth || 0 };
          }
        }
      };
      const result = await thinkWithDepth(fen, _depth, onLiveUpdate, _movetime);
      // restore multiPV
      STATE.engine.postMessage('setoption name MultiPV value ' + STATE.multiPV);
      if (!result || !result.best || result.best === '(none)') {
        setField('best', '--');
        setStatus('idle', '#6cf36c');
        return;
      }
      // CRITICAL: verify the search result is for THIS position, not a stale one.
      if (result.searchFen && result.searchFen !== fen) {
        log('STALE search result discarded: result fen', result.searchFen, '!= current', fen);
        setField('best', '-- (stale)');
        setStatus('stale result', '#ff5555');
        return;
      }
      // also verify the board hasn't changed since we started searching
      const currentPieces = readPieces(boardEl);
      let currentTurn = resolveTurn(currentPieces, flipped, boardEl);
      if (turnWrongByCheck(currentPieces, currentTurn)) {
        currentTurn = currentTurn === 'w' ? 'b' : 'w';
      }
      const currentFen = boardToFEN(currentPieces, currentTurn, detectEpSquare(currentPieces, currentTurn, boardEl));
      if (currentFen !== fen) {
        log('board changed during search, discarding result. was:', fen, 'now:', currentFen);
        setField('best', '-- (board changed)');
        setStatus('board changed', '#ff5555');
        return;
      }
      let best = result.best;
      // CRITICAL TURN VERIFICATION: if the engine's move is for the WRONG side,
      // our detectTurn() was wrong. Flip the turn and re-search with the correct FEN.
      if (!verifyMoveForSide(best, currentPieces, turn)) {
        log('TURN MISMATCH: engine move', best, 'is not for side', turn, '. flipping turn and re-searching');
        const correctedTurn = (turn === 'w') ? 'b' : 'w';
        const correctedFen = boardToFEN(currentPieces, correctedTurn, detectEpSquare(currentPieces, correctedTurn, boardEl));
        log('re-searching with corrected turn', correctedTurn, 'fen', correctedFen);
        // autoplay path: keep MultiPV 5 + fast depth so several candidate
        // moves arrive fast for the evasion selector
        if (useFastPath) {
          STATE.engine.postMessage('setoption name MultiPV value 5');
        }
        const correctedResult = await thinkWithDepth(correctedFen, thinkDepth, null, linerMs !== null ? linerMs : (useFastPath ? 0 : 4000));
        STATE.engine.postMessage('setoption name MultiPV value ' + STATE.multiPV);
        if (!correctedResult || !correctedResult.best || correctedResult.best === '(none)') {
          setField('best', '--');
          setStatus('idle', '#6cf36c');
          return;
        }
        // update turn and fen to corrected values
        turn = correctedTurn;
        fen = correctedFen;
        best = correctedResult.best;
        syncBoardState(currentPieces, correctedTurn);
        STATE.lastFen = correctedFen;
        // re-verify
        if (!verifyMoveForSide(best, currentPieces, turn)) {
          log('TURN STILL WRONG after correction. giving up on this position.');
          setField('best', '-- (turn error)');
          setStatus('turn error', '#ff5555');
          return;
        }
        log('turn corrected successfully. best move is now', best);
        // re-evaluate isOurTurn with corrected turn
        const correctedAutoSide = determineAutoSide(flipped);
        const correctedIsOurTurn = analysisMode || (turn === correctedAutoSide);
        const correctedShouldShowArrows = STATE.showArrow && (!STATE.arrowsOnlyMyTurn || correctedIsOurTurn);
        log('corrected arrow decision: shouldShow=' + correctedShouldShowArrows, 'isOurTurn=' + correctedIsOurTurn);
        if (!correctedShouldShowArrows) {
          renderCachedArrow(boardEl);
          setField('best', best.slice(0,2) + '-' + best.slice(2,4));
          setField('src', engineTag() + ' (corrected)');
          setStatus('idle', '#6cf36c');
          return;
        }
        if (correctedResult.pvs && correctedResult.pvs.length) {
          renderArrows(boardEl, correctedResult.pvs, flipped);
        }
        if (!analysisMode && correctedIsOurTurn) {
          maybeAutoplay(correctedResult.pvs || [{ moves: [best], cp: null, mate: null }], boardEl, flipped, turn, fen);
        }
        return;
      }
      setField('best', best.slice(0,2) + '-' + best.slice(2,4));
      setField('src', engineTag() + (linerMs !== null ? ' (' + (linerMs / 1000).toFixed(1) + 's budget)' : (useFastPath ? ' (instant)' : ' (max)')));
      // engine accepted a move for this turn: detection side is verified truth
      syncBoardState(currentPieces, turn);
      // OPPONENT PREDICTION (HUD text only, never drawn as an arrow): ply 2
      // of the best line is their most likely reply to our best move; on
      // their turn PV[0] is their best move. Confidence from the PV1-PV2
      // eval gap, plus the measured hit rate once 5+ predictions scored.
      updatePredictionField(result.pvs, isOurTurn, turn);
      // RE-CHECK shouldShowArrows here, in case setting changed during search
      const stillShowArrows = STATE.showArrow && (!STATE.arrowsOnlyMyTurn || analysisMode || (turn === determineAutoSide(flipped)));
      if (stillShowArrows) {
        if (result.pvs && result.pvs.length) {
          renderArrows(boardEl, result.pvs, flipped);
        } else {
          const fc = { file: FILES.indexOf(best[0]), rank: parseInt(best[1]) - 1 };
          const tc = { file: FILES.indexOf(best[2]), rank: parseInt(best[3]) - 1 };
          drawArrow(boardEl, fc, tc, flipped, 0.85, 'rgba(20,200,60,1)');
        }
      } else {
        // keep the last viewer arrow through the opponent's turn
        renderCachedArrow(boardEl);
      }
      // only autoplay on our turn, never in the analysis sandbox
      if (!analysisMode && isOurTurn) {
        maybeAutoplay(result.pvs, boardEl, flipped, turn, fen);
      }
    });
  }

  // Liner R2 think budget. null for other engines (their legacy caps apply).
  // reads thinkMs from the registry spec; hard floor 600 ms - Liner R2 always
  // thinks briefly, never answers on the same tick as the board update.
  function linerMovetimeMs() {
    if (STATE.engineId !== 'linerR2') return null;
    let ms = 1200;
    try {
      const reg = (typeof window !== 'undefined' && window.ChessAIEngines) || globalThis.ChessAIEngines;
      const spec = reg && reg.get ? reg.get('linerR2') : null;
      if (spec && Number(spec.thinkMs) > 0) ms = Number(spec.thinkMs);
    } catch (_) {}
    return Math.max(600, Math.round(ms));
  }

  // think with a specific depth (for fast autoplay path)
  // onLiveUpdate: optional callback called with {pvs, depth, cp, mate} as info arrives
  // movetimeMs: optional hard cap. opponent-turn analysis passes 4000 so a
  // depth-20+ search can never run 10-20s while the board keeps changing; every
  // deep result past that was being discarded anyway.
  async function thinkWithDepth(fen, depth, onLiveUpdate, movetimeMs) {
    return new Promise((resolve) => {
      const v = validateFen(fen);
      if (!v.ok) { log('search skipped: invalid fen (' + v.why + ')', fen); resolve(null); return; }
      const cf = STATE._crashedFen;
      if (cf && cf.fen === fen && Date.now() - cf.at < 10000) {
        log('search skipped: this fen crashed the engine recently', fen);
        resolve(null); return;
      }
      if (!STATE.engine || !STATE.engineReady) { resolve(null); return; }
      // CRITICAL: if the engine is still thinking from a previous search, we MUST
      // drain the stale bestmove before starting a new one. stop, then POLL for
      // the stale bestmove. the old 50ms blind shot raced the engine ("did not
      // respond to stop, forcing new search" in the logs).
      const startNewSearch = () => {
        currentSearchId++;
        activeSearchFen = fen;
        bestMoveResolve = resolve;
        liveUpdateCallback = onLiveUpdate || null;
        isThinking = true;
        pvAccum = [];
        setStatus('thinking', '#ffd166');
        log('starting search', currentSearchId, 'fen', fen, 'depth', depth, movetimeMs ? ('movetime ' + movetimeMs) : '');
        STATE.engine.postMessage('position fen ' + fen);
        STATE.engine.postMessage('go depth ' + depth + (movetimeMs ? ' movetime ' + movetimeMs : ''));
      };
      if (isThinking) {
        log('engine still thinking, sending stop and waiting for stale bestmove');
        STATE.engine.postMessage('stop');
        const _drainFast = fastTimeControl();
        const _pollMs = _drainFast ? 15 : 50;
        const _drainCap = _drainFast ? 180 : 600;
        let waited = 0;
        const poll = () => {
          if (!isThinking) {
            // stale bestmove arrived and was discarded; safe to start now
            startNewSearch();
            return;
          }
          waited += _pollMs;
          if (waited < _drainCap) { setTimeout(poll, _pollMs); return; }
          // engine wedged (rare) — force through. the stale search id ensures
          // any late bestmove from the dead search is discarded.
          log('stop not acknowledged in ' + _drainCap + 'ms, forcing new search (dropping its late bestmove)');
          // the old search may still answer after we start the new one; mark a
          // bounded window so that answer is discarded, never mislabelled.
          staleBestMoveUntil = Date.now() + 2000;
          startNewSearch();
        };
        setTimeout(poll, _pollMs);
      } else {
        startNewSearch();
      }
    });
  }

  // ============================================================
  // stealth - hide every visible trace of the helper
  // ============================================================
  // body class hides the HUD + arrow layer (styles.css). the engine keeps
  // running underneath, so dropping stealth redraws on the next pass.
  // detection: share-watch.js hooks getDisplayMedia on the meeting pages
  // (Meet, Zoom web, Teams web, Discord web) and share-state.js writes the
  // result to storage.local. this page listens and hides itself while a
  // capture is live. desktop apps capture outside the browser, so the
  // hotkey stays: ctrl+shift+h flips stealth instantly.
  let shareActive = false;
  function shareIsLive(v) {
    return !!(v && v.active && Date.now() - (v.ts || 0) < 6 * 60 * 60 * 1000);
  }
  function applyStealth(on) {
    document.body.classList.toggle('unc-stealth', !!on);
  }
  function refreshStealth() {
    applyStealth(STATE.stealth || (STATE.stealthOnShare && shareActive));
  }
  function setStealthPersist(on) {
    STATE.stealth = !!on;
    refreshStealth();
    try { chrome.storage.sync.set({ stealth: STATE.stealth }); } catch (_) {}
  }
  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.shiftKey && (e.key === 'H' || e.key === 'h')) {
      e.preventDefault();
      setStealthPersist(!STATE.stealth);
    }
  }, true);
  try {
    chrome.storage.local.get({ shareActive: null }, (s) => {
      if (shareIsLive(s && s.shareActive)) { shareActive = true; refreshStealth(); }
    });
    chrome.storage.onChanged.addListener((chg, area) => {
      if (area !== 'local' || !chg.shareActive) return;
      shareActive = shareIsLive(chg.shareActive.newValue);
      refreshStealth();
    });
  } catch (_) {}

  // ============================================================
  // observers
  // ============================================================
  let attached = false;
  let boardProbed = false;
  function attach() {
    if (attached) return;
    const boardEl = getBoardEl();
    if (!boardEl) { setTimeout(attach, 800); return; }
    attached = true;
    ensurePanel();
    const mo = new MutationObserver(schedule);
    mo.observe(boardEl, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
    const mo2 = new MutationObserver(schedule);
    mo2.observe(document.body, { childList: true, subtree: true });
    setInterval(() => {
      if (!getBoardEl()) { attached = false; clearArrows(null); attach(); }
    }, 2000);
    // retry the MAIN-world colour probe if the page loaded its game object
    // after the first pass (bullet games start before all components settle).
    setInterval(() => { if (!STATE.authoritativeSide) probeAuthoritativeSide(true); }, 5000);
    probeAuthoritativeSide(true);
    schedule();
    log('attached to', boardEl.tagName, boardEl.className);
    // one-time board probe: ask background to run a MAIN-world diagnostic
    // that logs the board element's tag, class, methods, React fiber props.
    // the result lands in the page console (via the injector's log) AND here.
    if (!boardProbed) {
      boardProbed = true;
      chrome.runtime.sendMessage({ type: 'PROBE_BOARD' }, (resp) => {
        if (chrome.runtime.lastError) { log('probe lastError:', chrome.runtime.lastError.message); return; }
        log('board probe:', JSON.stringify(resp).slice(0, 800));
      });
    }
  }

  // ============================================================
  // settings
  // ============================================================
  const DEFAULTS = {
    enabled: true, depth: 22, multiPV: 3,
    skillLevel: 20, useEloLimit: false, elo: 1500,
    useCloudEval: true, showArrow: true, showEval: true,
    showPrediction: true, arrowsOnlyMyTurn: true,
    autoplay: false, autoplayMinDelay: 0, autoplayMaxDelay: 0,
    autoplaySide: 'auto', autoplayDepth: 8,
    engineId: 'evim1', engineOptions: {}, bridgePort: 8765,
    // evasion state — human-move cadence and tab-focus gating.
    // nextHumanMoveAt counts down from a random 8-15; when it hits 0 the
    // selector skips the engine-weighted path and plays a plan-like move.
    humanMoveCounter: 0,
    nextHumanMoveAt: 8 + Math.floor(Math.random() * 8),
    tabHidden: false,
    tabResumeAt: 0,
    lastAutoMoveFrom: null,
    lastPrediction: null,
    keepArrowOnOpponentTurn: true,
    alwaysBestMove: true,
    stealth: false, stealthOnShare: true,
    lastArrow: null
  };
  chrome.storage.sync.get(DEFAULTS, (s) => {
    Object.assign(STATE, s);
    attach();
  });
  chrome.storage.onChanged.addListener((chg, area) => {
    if (area !== 'sync') return;
    // log every storage change so we can see what's flipping autoplay
    for (const k in chg) {
      log('storage change:', k, 'old=', chg[k].oldValue, 'new=', chg[k].newValue);
    }
    let needReanalyze = false;
    let engineChanged = false;
    for (const k in chg) {
      STATE[k] = chg[k].newValue;
      if (k === 'autoplaySide') STATE.lockedAutoSide = null; // re-resolve with the new setting
      if (['enabled','depth','multiPV','skillLevel','useEloLimit','elo','useCloudEval','autoplaySide','arrowsOnlyMyTurn','showPrediction','autoplayDepth'].includes(k)) needReanalyze = true;
      if (['engineId','engineOptions','bridgePort'].includes(k)) engineChanged = true;
    }
    if (chg.showArrow !== undefined && !chg.showArrow.newValue) clearArrows(getBoardEl());
    if (chg.stealth !== undefined || chg.stealthOnShare !== undefined) refreshStealth();
    if (chg.autoplay !== undefined && !chg.autoplay.newValue && STATE.pendingAutoMove) {
      clearTimeout(STATE.pendingAutoMove);
      STATE.pendingAutoMove = null;
      log('autoplay: cancelled via toggle');
    }
    if (engineChanged) { restartEngine(); STATE.lastFen = null; schedule(); return; }
    if (STATE.engineReady && (chg.skillLevel || chg.useEloLimit || chg.elo || chg.multiPV)) applyStrengthOptions();
    if (needReanalyze) { STATE.lastFen = null; schedule(); }
  });

  // ============================================================
  // tab-focus gating — suppress the second-device signal
  // ============================================================
  // chess.com's anti-cheat tracks visibilitychange, blur, and focus events
  // to infer second-device usage. when the tab is hidden we pause analysis
  // and clear any pending autoplay timer so no move fires while the user is
  // "away". when focus returns we hold for a 1200-3000ms human-looked-back
  // delay before re-triggering analysis, so the resume looks like a human
  // glancing at the board and then thinking, not an instant engine query.
  function handleVisibilityChange() {
    if (document.hidden) {
      if (STATE.tabHidden) return;
      STATE.tabHidden = true;
      log('tab hidden — pausing analysis and clearing pending autoplay');
      if (STATE.pendingAutoMove) {
        clearTimeout(STATE.pendingAutoMove);
        STATE.pendingAutoMove = null;
      }
      if (debounce) {
        clearTimeout(debounce);
        debounce = null;
      }
      setStatus('paused (tab hidden)', '#ffd166');
    } else {
      if (!STATE.tabHidden) {
        // focus returned but we never marked hidden — still re-run with a
        // small think delay to blur the focus-event fingerprint.
        const delay = 1200 + Math.random() * 1800;
        log('focus returned (was not marked hidden) — resuming in', Math.round(delay), 'ms');
        STATE.tabResumeAt = Date.now() + delay;
        setTimeout(() => { if (!STATE.tabHidden) { STATE.lastFen = null; STATE.boardSignature = null; schedule(); } }, delay);
        return;
      }
      STATE.tabHidden = false;
      const delay = 1200 + Math.random() * 1800; // 1200-3000ms think delay
      STATE.tabResumeAt = Date.now() + delay;
      log('tab visible — resuming analysis in', Math.round(delay), 'ms (human look-back delay)');
      setStatus('resuming in ' + Math.round(delay) + 'ms', '#ffd166');
      setTimeout(() => {
        if (STATE.tabHidden) return;
        // force a fresh analysis pass on resume, and drop the delta snapshot:
        // several plies may have passed while hidden, so parity is unknown.
        STATE.lastFen = null;
        STATE.boardSignature = null;
        schedule();
      }, delay);
    }
  }
  document.addEventListener('visibilitychange', handleVisibilityChange);
  // window blur is NOT a pause. when screen-sharing a meeting, clicking the
  // meeting window blurs the chess tab while the board stays fully visible;
  // cancelling the pending autoplay here dropped a move on every glance at
  // chat. visibilitychange above already covers a genuinely hidden tab.
  window.addEventListener('blur', () => {
    if (!STATE.tabHidden) log('window blurred (board still visible) — autoplay keeps running');
  });
  // focus return: nothing to reset. wiping boardSignature here used to throw
  // away the delta snapshot and force a heuristic turn guess on every click
  // back to the tab; the board state is untouched, so leave it alone.
  window.addEventListener('focus', () => {
    if (!STATE.tabHidden && document.visibilityState === 'visible') {
      log('window focused — board state kept');
    }
  });
})();
