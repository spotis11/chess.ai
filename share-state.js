// share-state.js - isolated-world bridge for share-watch.js.
// Turns the MAIN-world share events into storage.local state that the
// chess.com content script watches. cleared on pagehide so a closed or
// reloaded meeting tab never leaves the overlay stuck hidden.
// Also polls the meeting page's own <video> elements: if a display-capture
// track is attached (share started before this script loaded, or the app
// captured through another path), the hook may have missed it but the live
// stream is still visible in the DOM.
(() => {
  const write = (active) => {
    try {
      chrome.storage.local.set({ shareActive: { active, ts: Date.now() } });
    } catch (_) {}
  };

  let active = false;
  const set = (v) => { if (v !== active) { active = v; write(v); } };

  document.addEventListener('unc-share-start', () => set(true));
  document.addEventListener('unc-share-end', () => set(false));
  window.addEventListener('pagehide', () => write(false));

  const hasDisplayCapture = () => {
    try {
      for (const v of document.querySelectorAll('video')) {
        const s = v.srcObject;
        if (!s || !s.getVideoTracks) continue;
        for (const t of s.getVideoTracks()) {
          if (t.readyState !== 'live') continue;
          const st = t.getSettings ? t.getSettings() : null;
          if (st && st.displaySurface) return true;
        }
      }
    } catch (_) {}
    return false;
  };
  setInterval(() => set(hasDisplayCapture()), 3000);
})();
