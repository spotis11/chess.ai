// share-state.js - isolated-world bridge for share-watch.js.
// Turns the MAIN-world share events into storage.local state that the
// chess.com content script watches. cleared on pagehide so a closed or
// reloaded meeting tab never leaves the overlay stuck hidden.
(() => {
  const write = (active) => {
    try {
      chrome.storage.local.set({ shareActive: { active, ts: Date.now() } });
    } catch (_) {}
  };

  document.addEventListener('unc-share-start', () => write(true));
  document.addEventListener('unc-share-end', () => write(false));
  window.addEventListener('pagehide', () => write(false));
})();
