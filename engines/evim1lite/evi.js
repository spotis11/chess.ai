// engines/evim1lite/evi.js - worker loader for the Evi M1 Lite wasm build.
//
// The engine-manager hands us a blob URL with a hash. Two shapes are accepted:
//   #<wasm-url>                       (no weights shipped, uses built-in HCE)
//   #%7B%22wasm%22%3A...%7D           (JSON { wasm, weights } blob urls)
//
// The wasm module exports a tiny C ABI:
//   evi_init(weightsPtr, weightsLen)
//   evi_uci_command(cstrPtr)
//   evi_alloc(len) -> ptr
//   evi_set_stop(int)
// and imports evi_js_emit(linePtr), evi_js_now_ms().
'use strict';

const hashRaw = (self.location.hash || '').replace(/^#/, '');
let wasmUrl = '';
let weightsUrl = '';
if (hashRaw) {
  const decoded = decodeURIComponent(hashRaw);
  try {
    const cfg = JSON.parse(decoded);
    wasmUrl = cfg.wasm || '';
    weightsUrl = cfg.weights || '';
  } catch (_) {
    wasmUrl = decoded;
  }
}

const pending = [];
let ready = false;
let api = null;
let memory = null;
let scratch = 0;
let sendCommand = null;
const enc = new TextEncoder();

function text(ptr) {
  const bytes = new Uint8Array(memory.buffer);
  let end = ptr;
  while (end < bytes.length && bytes[end] !== 0) end++;
  return new TextDecoder().decode(bytes.subarray(ptr, end));
}

function emit(line) {
  self.postMessage(line);
}

async function boot() {
  if (!wasmUrl) throw new Error('evi: no wasm url in worker hash');
  const wasmResp = await fetch(wasmUrl);
  if (!wasmResp.ok) throw new Error('evi: wasm fetch ' + wasmResp.status);
  const wasmBytes = await wasmResp.arrayBuffer();
  let weightsBytes = null;
  if (weightsUrl) {
    const wResp = await fetch(weightsUrl);
    if (wResp.ok) weightsBytes = await wResp.arrayBuffer();
  }

  const { instance } = await WebAssembly.instantiate(wasmBytes, {
    env: {
      evi_js_emit: (ptr) => emit(text(ptr)),
      evi_js_now_ms: () => Date.now() >>> 0
    }
  });
  api = instance.exports;
  memory = api.memory;

  let wptr = 0;
  let wlen = 0;
  if (weightsBytes && weightsBytes.byteLength > 0) {
    wlen = weightsBytes.byteLength;
    wptr = api.evi_alloc(wlen);
    new Uint8Array(memory.buffer, wptr, wlen).set(new Uint8Array(weightsBytes));
  }
  const rc = api.evi_init(wptr, wlen);
  if (rc !== 0) emit('info string evi weights not loaded (rc ' + rc + '), handcrafted eval active');

  scratch = api.evi_alloc(4096);
  sendCommand = (line) => {
    const bytes = enc.encode(String(line));
    if (bytes.length >= 4096) return;
    const mem = new Uint8Array(memory.buffer, scratch, 4096);
    mem.fill(0);
    mem.set(bytes);
    api.evi_uci_command(scratch);
  };
  ready = true;
  while (pending.length) sendCommand(pending.shift());
}

self.onmessage = (e) => {
  const line = typeof e.data === 'string' ? e.data : (e.data && e.data.data);
  if (typeof line !== 'string') return;
  if (line === 'stop') {
    if (api) { try { api.evi_set_stop(1); } catch (_) {} }
    return;
  }
  if (!ready) { pending.push(line); return; }
  sendCommand(line);
};

boot().then(() => {
  self.postMessage('wrapper_ready');
}).catch((err) => {
  self.postMessage('engineerror ' + ((err && err.message) || err));
});
