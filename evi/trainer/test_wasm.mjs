import fs from 'node:fs';

const wasmPath = process.argv[2] || 'build/evi.wasm';
const weightsPath = process.argv[3] || '';
const bytes = fs.readFileSync(wasmPath);
let memory, api, scratch = 0;
const lines = [];
function cstr(ptr) {
  const b = new Uint8Array(memory.buffer);
  let e = ptr; while (e < b.length && b[e] !== 0) e++;
  return new TextDecoder().decode(b.subarray(ptr, e));
}
const { instance } = await WebAssembly.instantiate(bytes, {
  env: {
    evi_js_emit: (ptr) => { const s = cstr(ptr); lines.push(s); console.log(s); },
    evi_js_now_ms: () => Date.now() >>> 0,
  },
});
api = instance.exports; memory = api.memory;
console.log('exports:', Object.keys(api).join(','));
let wptr = 0, wlen = 0;
if (weightsPath && fs.existsSync(weightsPath)) {
  const w = fs.readFileSync(weightsPath);
  wlen = w.length; wptr = api.evi_alloc(wlen);
  new Uint8Array(memory.buffer, wptr, wlen).set(w);
  console.log(`weights ${wlen} bytes at ${wptr}`);
}
const rc = api.evi_init(wptr, wlen);
console.log('evi_init rc =', rc);
scratch = api.evi_alloc(4096);
const enc = new TextEncoder();
function cmd(line) {
  const b = enc.encode(line);
  const m = new Uint8Array(memory.buffer, scratch, 4096); m.fill(0); m.set(b);
  api.evi_uci_command(scratch);
}
cmd('uci');
cmd('isready');
cmd('position startpos');
cmd('go depth 6');
cmd('position fen r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1');
cmd('go depth 5');
const best = lines.filter(l => l.startsWith('bestmove'));
console.log(best.length >= 2 ? 'WASM OK: two bestmoves' : 'WASM FAIL: missing bestmove');
process.exit(best.length >= 2 ? 0 : 1);
