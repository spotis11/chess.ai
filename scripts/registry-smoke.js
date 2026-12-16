// registry smoke test - loads engines/registry.js like popup.html does and
// exercises every engine through the public api.
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'engines', 'registry.js'), 'utf8');
new Function(src)();

const R = globalThis.ChessAIEngines;
const required = ['id', 'name', 'role', 'blurb', 'accent', 'transport', 'engine', 'protocol', 'elo', 'maxMultiPV', 'defaultOptions', 'options'];

let bad = 0;
for (const e of R.list()) {
  for (const k of required) {
    if (e[k] === undefined) { console.log('MISSING', e.id, k); bad++; }
  }
  const opts = R.resolveOptions(e.id, { Threads: 9999, Hash: 1, MultiPV: 0, 'Skill Level': 99 });
  const uci = R.toUciOptions(e.id, opts);
  if (!uci.length) { console.log('NO UCI OPTIONS', e.id); bad++; }
  if (opts.Threads > 8 || opts.MultiPV < 1) { console.log('CLAMP FAIL', e.id, opts); bad++; }
  console.log(e.id.padEnd(16), e.transport.padEnd(7), 'elo', e.elo.min + '-' + e.elo.max, 'opts', e.options.length, 'uci', uci.length);
}
console.log('engines:', R.list().length, '| default:', R.DEFAULT_ENGINE, '| problems:', bad);
process.exit(bad ? 1 : 0);
