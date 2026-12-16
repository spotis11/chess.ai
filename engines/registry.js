// engines/registry.js - the engine roster for Chess AI Helper.
//
// one source of truth for the popup, the content script and the bridge.
// plain global, no modules: MV3 content scripts and popup.html both load it
// before their own code.
//
// transport:
//   'worker'  - engine runs in this tab from engines/<id>/ as a Web Worker.
//               needs a js loader + wasm (and weights for lc0 nets).
//   'bridge'  - engine runs as a native binary on 127.0.0.1 behind
//               bridge/uci-bridge.js (websocket UCI). used for engines with no
//               browser build at all (Komodo Dragon, Rodent IV, native lc0).
//   'audio'   - reserved.
//
// every engine speaks UCI. that is the whole contract: the manager sends
// "uci", waits for "uciok", applies options, then "position fen ..." +
// "go depth N". nothing else in the codebase needs to know which engine it is.
//
// binaries are NOT shipped in the zip. drop the builds into engines/<id>/
// (worker) or install them and start the bridge (native). the manager falls
// back to the bundled stockfish 19 lite when a binary is missing.

(() => {
  'use strict';

  const ENGINES = {
    // ------------------------------------------------------------------
    // EVI M1 - our flagship. independent alpha-beta/LMR/null-move search
    // with an incrementally updated NNUE-style value net distilled from
    // Stockfish-labelled positions (evi/ in this repo). no Stockfish code
    // is included; see evi/LICENSE-NOTES.md for the split. native binary
    // behind the bridge; the manager falls back to the bundled wasm when
    // the binary or the bridge is missing.
    // ------------------------------------------------------------------
    evim1: {
      id: 'evim1',
      name: 'Evi M1',
      role: 'power',
      blurb: 'Evi M1. Our flagship NNUE engine, trained on Stockfish-labelled data. Default pick when the bridge is running.',
      accent: '#f59e0b',
      transport: 'bridge',
      engine: 'evi',
      protocol: 'uci',
      requiresBridge: true,
      bridge: {
        bin: 'evi',
        args: []
      },
      elo: { min: 600, max: 3500, default: 3500, step: 25 },
      maxMultiPV: 32,
      supportsNodeLimit: true,
      defaultOptions: {
        Threads: 1,
        Hash: 256,
        MultiPV: 3,
        'Skill Level': 20,
        UCI_LimitStrength: false,
        UCI_Elo: 3500,
        'Move Overhead': 10,
        Ponder: false,
        UCI_ShowWDL: false
      },
      options: [
        { key: 'Threads', label: 'Threads', type: 'int', min: 1, max: 1 },
        { key: 'Hash', label: 'Hash (MB)', type: 'int', min: 1, max: 4096 },
        { key: 'MultiPV', label: 'Lines', type: 'int', min: 1, max: 32 },
        { key: 'Skill Level', label: 'Skill level', type: 'int', min: 0, max: 20 },
        { key: 'UCI_LimitStrength', label: 'Cap Elo', type: 'bool' },
        { key: 'UCI_Elo', label: 'Elo cap', type: 'int', min: 600, max: 3500, step: 25 },
        { key: 'Move Overhead', label: 'Move overhead (ms)', type: 'int', min: 0, max: 5000 },
        { key: 'Ponder', label: 'Ponder', type: 'bool' },
        { key: 'UCI_ShowWDL', label: 'Show WDL', type: 'bool' }
      ]
    },

    // ------------------------------------------------------------------
    // EVI M1 LITE - distilled, quantized sibling of Evi M1. smaller net,
    // single-threaded wasm worker, tuned for low latency in-page. same
    // UCI contract, no bridge needed.
    // ------------------------------------------------------------------
    evim1lite: {
      id: 'evim1lite',
      name: 'Evi M1 Lite',
      role: 'power',
      blurb: 'Evi M1 Lite. Small quantized wasm net, fast in-page search, no bridge needed.',
      accent: '#38bdf8',
      transport: 'worker',
      engine: 'evi',
      protocol: 'uci',
      requiresBridge: false,
      files: {
        js: 'engines/evim1lite/evi.js',
        wasm: 'engines/evim1lite/evi.wasm',
        weights: 'engines/evim1lite/evi-lite.nnue'
      },
      bridge: {
        bin: 'evi',
        args: []
      },
      elo: { min: 600, max: 3500, default: 3500, step: 25 },
      maxMultiPV: 32,
      supportsNodeLimit: true,
      defaultOptions: {
        Threads: 1,
        Hash: 16,
        MultiPV: 3,
        'Skill Level': 20,
        UCI_LimitStrength: false,
        UCI_Elo: 3500,
        'Move Overhead': 10,
        Ponder: false,
        UCI_ShowWDL: false
      },
      options: [
        { key: 'Threads', label: 'Threads', type: 'int', min: 1, max: 1 },
        { key: 'Hash', label: 'Hash (MB)', type: 'int', min: 1, max: 256 },
        { key: 'MultiPV', label: 'Lines', type: 'int', min: 1, max: 32 },
        { key: 'Skill Level', label: 'Skill level', type: 'int', min: 0, max: 20 },
        { key: 'UCI_LimitStrength', label: 'Cap Elo', type: 'bool' },
        { key: 'UCI_Elo', label: 'Elo cap', type: 'int', min: 600, max: 3500, step: 25 },
        { key: 'Move Overhead', label: 'Move overhead (ms)', type: 'int', min: 0, max: 5000 },
        { key: 'Ponder', label: 'Ponder', type: 'bool' },
        { key: 'UCI_ShowWDL', label: 'Show WDL', type: 'bool' }
      ]
    },

    // ------------------------------------------------------------------
    // MAIA 3 - the human-move network.
    // trained on millions of real lichess games to predict the move a player
    // of a given rating actually plays, blunders included. one forward pass,
    // no deep search tree, so the move distribution looks like a person's.
    // ships as an lc0-format net, so the engine process is lc0.
    // ------------------------------------------------------------------
    maia3: {
      id: 'maia3',
      name: 'Maia 3',
      role: 'stealth',
      blurb: 'Human-move network. Plays the move a 1500 plays, mistakes included.',
      accent: '#8b5cf6',
      transport: 'worker',
      engine: 'lc0',
      protocol: 'uci',
      requiresBridge: false,
      files: {
        js: 'engines/maia3/lc0.js',
        wasm: 'engines/maia3/lc0.wasm',
        weights: 'engines/maia3/maia3-79m.pb.gz'
      },
      bridge: {
        bin: 'lc0',
        args: ['--weights={weights}', '--backend=blas', '--threads={Threads}']
      },
      elo: { min: 600, max: 2600, default: 1500, step: 50 },
      maxMultiPV: 8,
      supportsNodeLimit: true,
      defaultOptions: {
        Threads: 1,
        MultiPV: 3,
        NNCacheSize: 200000,
        UCI_ShowWDL: true,
        Ponder: false
      },
      options: [
        { key: 'Threads', label: 'Threads', type: 'int', min: 1, max: 8 },
        { key: 'MultiPV', label: 'Lines', type: 'int', min: 1, max: 8 },
        { key: 'NNCacheSize', label: 'Net cache', type: 'int', min: 10000, max: 2000000, step: 10000 },
        { key: 'UCI_ShowWDL', label: 'Show WDL', type: 'bool' },
        { key: 'Ponder', label: 'Ponder', type: 'bool' }
      ]
    },

    // ------------------------------------------------------------------
    // STOCKFISH 18 - the wall.
    // SFNNv10 net, correction history, hundreds of millions of nodes/sec on a
    // desktop. max strength when looking natural is not the point.
    // browser build: single-threaded wasm (chess.com sends no COOP/COEP
    // headers, so SharedArrayBuffer multithreading is unavailable in-page).
    // ------------------------------------------------------------------
    stockfish18: {
      id: 'stockfish18',
      name: 'Stockfish 18',
      role: 'power',
      blurb: 'Maximum strength. SFNNv10, correction history, full depth search.',
      accent: '#22d3ee',
      transport: 'worker',
      engine: 'stockfish',
      protocol: 'uci',
      requiresBridge: false,
      files: {
        js: 'engines/stockfish18/stockfish.js',
        wasm: 'engines/stockfish18/stockfish.wasm'
      },
      bridge: {
        bin: 'stockfish',
        args: ['--threads={Threads}', '--hash={Hash}']
      },
      elo: { min: 1320, max: 3500, default: 3500, step: 10 },
      maxMultiPV: 256,
      supportsNodeLimit: true,
      defaultOptions: {
        Threads: 1,
        Hash: 128,
        MultiPV: 3,
        'Skill Level': 20,
        UCI_LimitStrength: false,
        UCI_Elo: 3500,
        'Move Overhead': 10,
        Ponder: false,
        UCI_ShowWDL: true
      },
      options: [
        { key: 'Threads', label: 'Threads', type: 'int', min: 1, max: 8 },
        { key: 'Hash', label: 'Hash (MB)', type: 'int', min: 16, max: 4096 },
        { key: 'MultiPV', label: 'Lines', type: 'int', min: 1, max: 256 },
        { key: 'Skill Level', label: 'Skill level', type: 'int', min: 0, max: 20 },
        { key: 'UCI_LimitStrength', label: 'Cap Elo', type: 'bool' },
        { key: 'UCI_Elo', label: 'Elo cap', type: 'int', min: 1320, max: 3500, step: 10 },
        { key: 'Move Overhead', label: 'Move overhead (ms)', type: 'int', min: 0, max: 5000 },
        { key: 'Ponder', label: 'Ponder', type: 'bool' },
        { key: 'UCI_ShowWDL', label: 'Show WDL', type: 'bool' }
      ]
    },

    // ------------------------------------------------------------------
    // KOMODO DRAGON - the other top tier.
    // NNUE, plus an MCTS mode that hunts the move that gives the opponent the
    // most chances to go wrong instead of the objectively best one.
    // no browser build exists. native binary behind the bridge.
    // ------------------------------------------------------------------
    komododragon: {
      id: 'komododragon',
      name: 'Komodo Dragon',
      role: 'power',
      blurb: 'NNUE monster with MCTS. Picks the move you are most likely to lose to.',
      accent: '#f97316',
      transport: 'bridge',
      engine: 'komodo',
      protocol: 'uci',
      requiresBridge: true,
      bridge: {
        bin: 'komodo',
        args: ['--threads={Threads}', '--hash={Hash}']
      },
      elo: { min: 1320, max: 3500, default: 3500, step: 10 },
      maxMultiPV: 64,
      supportsNodeLimit: true,
      defaultOptions: {
        Threads: 1,
        Hash: 256,
        MultiPV: 3,
        MCTS: false,
        MCTSExplore: 1.0,
        Contempt: 0,
        'Skill Level': 20,
        UCI_LimitStrength: false,
        UCI_Elo: 3500,
        Ponder: false
      },
      options: [
        { key: 'Threads', label: 'Threads', type: 'int', min: 1, max: 8 },
        { key: 'Hash', label: 'Hash (MB)', type: 'int', min: 16, max: 4096 },
        { key: 'MultiPV', label: 'Lines', type: 'int', min: 1, max: 64 },
        { key: 'MCTS', label: 'MCTS mode', type: 'bool' },
        { key: 'MCTSExplore', label: 'MCTS explore', type: 'float', min: 0.1, max: 10, step: 0.1 },
        { key: 'Contempt', label: 'Contempt', type: 'int', min: -100, max: 100 },
        { key: 'Skill Level', label: 'Skill level', type: 'int', min: 0, max: 20 },
        { key: 'UCI_LimitStrength', label: 'Cap Elo', type: 'bool' },
        { key: 'UCI_Elo', label: 'Elo cap', type: 'int', min: 1320, max: 3500, step: 10 },
        { key: 'Ponder', label: 'Ponder', type: 'bool' }
      ]
    },

    // ------------------------------------------------------------------
    // LEELA CHESS ZERO - the neural net searcher.
    // policy + value net guided MCTS. at low nodes it plays human-ish,
    // at high nodes it is superhuman. native binary behind the bridge.
    // ------------------------------------------------------------------
    lc0: {
      id: 'lc0',
      name: 'Leela Chess Zero',
      role: 'power',
      blurb: 'Neural net MCTS. Human-shaped at low nodes, superhuman when it cranks.',
      accent: '#a78bfa',
      transport: 'bridge',
      engine: 'lc0',
      protocol: 'uci',
      requiresBridge: true,
      bridge: {
        bin: 'lc0',
        args: []
      },
      elo: { min: 600, max: 3500, default: 3500, step: 25 },
      maxMultiPV: 8,
      supportsNodeLimit: true,
      defaultOptions: {
        Threads: 1,
        MultiPV: 3,
        Ponder: false
      },
      options: [
        { key: 'Threads', label: 'Threads', type: 'int', min: 1, max: 8 },
        { key: 'MultiPV', label: 'Lines', type: 'int', min: 1, max: 8 },
        { key: 'Ponder', label: 'Ponder', type: 'bool' }
      ]
    },

    // ------------------------------------------------------------------
    // BERSERK - open-source NNUE powerhouse.
    // ------------------------------------------------------------------
    berserk: {
      id: 'berserk',
      name: 'Berserk',
      role: 'power',
      blurb: 'Open-source NNUE brute. Sharp, fast, no mercy.',
      accent: '#fb7185',
      transport: 'bridge',
      engine: 'berserk',
      protocol: 'uci',
      requiresBridge: true,
      bridge: { bin: 'berserk', args: [] },
      elo: { min: 600, max: 3500, default: 3500, step: 25 },
      maxMultiPV: 32,
      supportsNodeLimit: true,
      defaultOptions: { Threads: 1, Hash: 128, MultiPV: 3, Ponder: false },
      options: [
        { key: 'Threads', label: 'Threads', type: 'int', min: 1, max: 8 },
        { key: 'Hash', label: 'Hash (MB)', type: 'int', min: 16, max: 4096 },
        { key: 'MultiPV', label: 'Lines', type: 'int', min: 1, max: 32 },
        { key: 'Ponder', label: 'Ponder', type: 'bool' }
      ]
    },

    // ------------------------------------------------------------------
    // ETHEREAL - the classic open-source swiss army knife.
    // ------------------------------------------------------------------
    ethereal: {
      id: 'ethereal',
      name: 'Ethereal',
      role: 'power',
      blurb: 'Classic open-source searcher. Clean, stable, strong.',
      accent: '#34d399',
      transport: 'bridge',
      engine: 'ethereal',
      protocol: 'uci',
      requiresBridge: true,
      bridge: { bin: 'ethereal', args: [] },
      elo: { min: 600, max: 3500, default: 3500, step: 25 },
      maxMultiPV: 32,
      supportsNodeLimit: true,
      defaultOptions: { Threads: 1, Hash: 128, MultiPV: 3, Ponder: false },
      options: [
        { key: 'Threads', label: 'Threads', type: 'int', min: 1, max: 8 },
        { key: 'Hash', label: 'Hash (MB)', type: 'int', min: 16, max: 4096 },
        { key: 'MultiPV', label: 'Lines', type: 'int', min: 1, max: 32 },
        { key: 'Ponder', label: 'Ponder', type: 'bool' }
      ]
    },

    // ------------------------------------------------------------------
    // KOIVISTO - Finnish open-source NNUE engine.
    // ------------------------------------------------------------------
    koivisto: {
      id: 'koivisto',
      name: 'Koivisto',
      role: 'power',
      blurb: 'Finnish NNUE engine. Quiet positional sting.',
      accent: '#60a5fa',
      transport: 'bridge',
      engine: 'koivisto',
      protocol: 'uci',
      requiresBridge: true,
      bridge: { bin: 'koivisto', args: [] },
      elo: { min: 600, max: 3500, default: 3500, step: 25 },
      maxMultiPV: 32,
      supportsNodeLimit: true,
      defaultOptions: { Threads: 1, Hash: 128, MultiPV: 3, Ponder: false },
      options: [
        { key: 'Threads', label: 'Threads', type: 'int', min: 1, max: 8 },
        { key: 'Hash', label: 'Hash (MB)', type: 'int', min: 16, max: 4096 },
        { key: 'MultiPV', label: 'Lines', type: 'int', min: 1, max: 32 },
        { key: 'Ponder', label: 'Ponder', type: 'bool' }
      ]
    },

    // ------------------------------------------------------------------
    // RUBICHESS - open-source NNUE engine from Switzerland.
    // ------------------------------------------------------------------
    rubichess: {
      id: 'rubichess',
      name: 'RubiChess',
      role: 'power',
      blurb: 'Swiss NNUE engine. Solid, aggressive, fast.',
      accent: '#f472b6',
      transport: 'bridge',
      engine: 'rubichess',
      protocol: 'uci',
      requiresBridge: true,
      bridge: { bin: 'rubichess', args: [] },
      elo: { min: 600, max: 3500, default: 3500, step: 25 },
      maxMultiPV: 32,
      supportsNodeLimit: true,
      defaultOptions: { Threads: 1, Hash: 128, MultiPV: 3, Ponder: false },
      options: [
        { key: 'Threads', label: 'Threads', type: 'int', min: 1, max: 8 },
        { key: 'Hash', label: 'Hash (MB)', type: 'int', min: 16, max: 4096 },
        { key: 'MultiPV', label: 'Lines', type: 'int', min: 1, max: 32 },
        { key: 'Ponder', label: 'Ponder', type: 'bool' }
      ]
    },

    // ------------------------------------------------------------------
    // CLOVER - modern open-source NNUE engine.
    // ------------------------------------------------------------------
    clover: {
      id: 'clover',
      name: 'Clover',
      role: 'power',
      blurb: 'Modern NNUE engine. Sharp tactics, quick mate sense.',
      accent: '#fbbf24',
      transport: 'bridge',
      engine: 'clover',
      protocol: 'uci',
      requiresBridge: true,
      bridge: { bin: 'clover', args: [] },
      elo: { min: 600, max: 3500, default: 3500, step: 25 },
      maxMultiPV: 32,
      supportsNodeLimit: true,
      defaultOptions: { Threads: 1, Hash: 128, MultiPV: 3, Ponder: false },
      options: [
        { key: 'Threads', label: 'Threads', type: 'int', min: 1, max: 8 },
        { key: 'Hash', label: 'Hash (MB)', type: 'int', min: 16, max: 4096 },
        { key: 'MultiPV', label: 'Lines', type: 'int', min: 1, max: 32 },
        { key: 'Ponder', label: 'Ponder', type: 'bool' }
      ]
    },

    // ------------------------------------------------------------------
    // RODENT IV - the personality engine.
    // strength is decoupled from style: pick an Elo, then dial 100+ weights
    // until the move distribution is nobody else's.
    // native binary behind the bridge.
    // ------------------------------------------------------------------
    rodent4: {
      id: 'rodent4',
      name: 'Rodent IV',
      role: 'custom',
      blurb: 'Personality engine. Decouple Elo from style and tune every weight.',
      accent: '#facc15',
      transport: 'bridge',
      engine: 'rodent',
      protocol: 'uci',
      requiresBridge: true,
      bridge: {
        bin: 'rodent',
        args: ['--personality={Personality}']
      },
      elo: { min: 600, max: 3500, default: 1600, step: 25 },
      maxMultiPV: 32,
      supportsNodeLimit: true,
      defaultOptions: {
        Threads: 1,
        Hash: 128,
        MultiPV: 3,
        Personality: 'default',
        UCI_LimitStrength: true,
        UCI_Elo: 1600,
        Contempt: 0,
        Ponder: false
      },
      options: [
        { key: 'Threads', label: 'Threads', type: 'int', min: 1, max: 8 },
        { key: 'Hash', label: 'Hash (MB)', type: 'int', min: 16, max: 4096 },
        { key: 'MultiPV', label: 'Lines', type: 'int', min: 1, max: 32 },
        { key: 'Personality', label: 'Personality', type: 'select',
          choices: ['default', 'aggressive', 'positional', 'sacrificer', 'solid', 'chaotic'] },
        { key: 'UCI_LimitStrength', label: 'Cap Elo', type: 'bool' },
        { key: 'UCI_Elo', label: 'Elo cap', type: 'int', min: 600, max: 3500, step: 25 },
        { key: 'Contempt', label: 'Contempt', type: 'int', min: -100, max: 100 },
        { key: 'Ponder', label: 'Ponder', type: 'bool' }
      ]
    },

    // ------------------------------------------------------------------
    // LINER R2 - our own engine entry.
    // bundled Stockfish 19 Lite NNUE core under a fixed think budget:
    // every search runs `go depth <depth> movetime <thinkMs>` with a hard
    // floor of 2000 ms (content.js linerMovetimeMs). opponent prediction
    // comes from the PV line itself. move selection on top is trained
    // from recorded own moves (see docs/liner-r2.md). ships on the bundled
    // wasm, so it works out of the box and is the default pick.
    // ------------------------------------------------------------------
    linerR2: {
      id: 'linerR2',
      name: 'Liner R2',
      role: 'power',
      blurb: 'Liner R2. 2.5s budget thinker on the bundled NNUE core. Predicts the opponent reply, picks the best move inside the budget.',
      accent: '#00f5d4',
      transport: 'worker',
      engine: 'stockfish',
      protocol: 'uci',
      requiresBridge: false,
      thinkMs: 1200,
      supportsMovetime: true,
      files: {
        js: 'stockfish.js',
        wasm: 'stockfish.wasm'
      },
      bridge: {
        bin: 'stockfish',
        args: []
      },
      elo: { min: 1320, max: 3190, default: 3190, step: 10 },
      maxMultiPV: 8,
      supportsNodeLimit: true,
      defaultOptions: {
        Threads: 1,
        Hash: 128,
        MultiPV: 5,
        'Skill Level': 20,
        UCI_LimitStrength: false,
        UCI_Elo: 3190,
        'Move Overhead': 10,
        Ponder: false
      },
      options: [
        { key: 'Threads', label: 'Threads', type: 'int', min: 1, max: 1 },
        { key: 'Hash', label: 'Hash (MB)', type: 'int', min: 16, max: 1024 },
        { key: 'MultiPV', label: 'Lines', type: 'int', min: 1, max: 8 },
        { key: 'Skill Level', label: 'Skill level', type: 'int', min: 0, max: 20 },
        { key: 'UCI_LimitStrength', label: 'Cap Elo', type: 'bool' },
        { key: 'UCI_Elo', label: 'Elo cap', type: 'int', min: 1320, max: 3190, step: 10 }
      ]
    },

    // ------------------------------------------------------------------
    // STOCKFISH 19 LITE - the bundled fallback.
    // already in the zip, no download, always available. this is what the
    // manager boots when a selected engine has no binary on disk yet.
    // ------------------------------------------------------------------
    stockfish19lite: {
      id: 'stockfish19lite',
      name: 'Stockfish 19 Lite',
      role: 'bundled',
      blurb: 'Bundled fallback. Small wasm, instant boot, always present.',
      accent: '#94a3b8',
      transport: 'worker',
      engine: 'stockfish',
      protocol: 'uci',
      requiresBridge: false,
      files: {
        js: 'stockfish.js',
        wasm: 'stockfish.wasm'
      },
      bridge: {
        bin: 'stockfish',
        args: []
      },
      elo: { min: 1320, max: 3190, default: 3190, step: 10 },
      maxMultiPV: 256,
      supportsNodeLimit: true,
      defaultOptions: {
        Threads: 1,
        Hash: 16,
        MultiPV: 3,
        'Skill Level': 20,
        UCI_LimitStrength: false,
        UCI_Elo: 3190,
        'Move Overhead': 10,
        Ponder: false
      },
      options: [
        { key: 'Threads', label: 'Threads', type: 'int', min: 1, max: 1 },
        { key: 'Hash', label: 'Hash (MB)', type: 'int', min: 16, max: 1024 },
        { key: 'MultiPV', label: 'Lines', type: 'int', min: 1, max: 256 },
        { key: 'Skill Level', label: 'Skill level', type: 'int', min: 0, max: 20 },
        { key: 'UCI_LimitStrength', label: 'Cap Elo', type: 'bool' },
        { key: 'UCI_Elo', label: 'Elo cap', type: 'int', min: 1320, max: 3190, step: 10 }
      ]
    }
  };

  // display order: Evi first, then stealth, power, custom, bundled last.
  const ORDER = ['evim1', 'evim1lite', 'linerR2', 'maia3', 'stockfish18', 'komododragon', 'lc0', 'berserk',
    'ethereal', 'koivisto', 'rubichess', 'clover', 'rodent4', 'stockfish19lite'];

  // boot target. Evi M1 is the flagship default; when its bridge/binary is
  // unavailable the manager falls back to the bundled Stockfish 19 Lite wasm,
  // so a fresh install still always has a working engine. the popup writes
  // the user's pick into storage.
  const DEFAULT_ENGINE = 'evim1';

  const STORAGE_KEY = 'engineId';
  const OPTIONS_KEY = 'engineOptions'; // { [engineId]: { [uciOption]: value } }

  function list() {
    return ORDER.map(id => ENGINES[id]).filter(Boolean);
  }

  function get(id) {
    return ENGINES[id] || ENGINES[DEFAULT_ENGINE];
  }

  function defaultOptionsFor(id) {
    const e = get(id);
    return Object.assign({}, e.defaultOptions);
  }

  // merge saved options over defaults, drop keys the engine does not declare,
  // and clamp every numeric to its declared range. a saved value from a build
  // with different limits must never reach a "setoption" line raw.
  function resolveOptions(id, saved) {
    const e = get(id);
    const out = Object.assign({}, e.defaultOptions);
    if (!saved || typeof saved !== 'object') return out;
    const byKey = {};
    for (const o of e.options) byKey[o.key] = o;
    for (const key of Object.keys(saved)) {
      const spec = byKey[key];
      if (!spec) continue;
      let v = saved[key];
      if (spec.type === 'int' || spec.type === 'float') {
        const n = Number(v);
        if (!isFinite(n)) continue;
        const min = spec.min !== undefined ? spec.min : -Infinity;
        const max = spec.max !== undefined ? spec.max : Infinity;
        v = Math.min(max, Math.max(min, n));
        if (spec.type === 'int') v = Math.round(v);
      } else if (spec.type === 'bool') {
        v = !!v;
      } else if (spec.type === 'select') {
        if (spec.choices.indexOf(v) === -1) continue;
      }
      out[key] = v;
    }
    return out;
  }

  // "option name Threads type spin default 1 min 1 max 1" is UCI's own shape.
  // emit exactly that so any UCI engine can consume the registry.
  function toUciOptions(id, options) {
    const e = get(id);
    const byKey = {};
    for (const o of e.options) byKey[o.key] = o;
    const lines = [];
    for (const key of Object.keys(options || {})) {
      const spec = byKey[key];
      if (!spec) continue;
      const v = options[key];
      if (spec.type === 'bool') {
        lines.push('setoption name ' + key + ' value ' + (v ? 'true' : 'false'));
      } else if (spec.type === 'int' || spec.type === 'float' || spec.type === 'select' || spec.type === 'text') {
        lines.push('setoption name ' + key + ' value ' + v);
      }
    }
    return lines;
  }

  // human-readable strength line for the popup / status pill.
  function strengthLabel(id, options) {
    const e = get(id);
    const o = options || e.defaultOptions;
    if (o.UCI_LimitStrength && o.UCI_Elo) return 'Elo cap ' + o.UCI_Elo;
    if (id === 'maia3') return 'Human net @ ' + (e.elo.default || 1500);
    return 'Max (' + e.elo.max + ')';
  }

  const api = {
    ENGINES,
    ORDER,
    DEFAULT_ENGINE,
    STORAGE_KEY,
    OPTIONS_KEY,
    list,
    get,
    defaultOptionsFor,
    resolveOptions,
    toUciOptions,
    strengthLabel
  };

  if (typeof window !== 'undefined') window.ChessAIEngines = api;
  if (typeof globalThis !== 'undefined') globalThis.ChessAIEngines = api;
})();
