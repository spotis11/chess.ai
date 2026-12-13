// share-watch.js - runs in the meeting page's MAIN world.
// Hooks getDisplayMedia before the meeting app grabs it, then announces
// share start/end with plain DOM events. share-state.js (isolated world)
// hears those and writes the state where the chess.com content script
// can read it. no chrome APIs here - MAIN world has none.
(() => {
  const md = navigator.mediaDevices;
  if (!md || typeof md.getDisplayMedia !== 'function') return;

  const fire = (name) => {
    try { document.dispatchEvent(new CustomEvent(name)); } catch (_) {}
  };

  const orig = md.getDisplayMedia.bind(md);
  md.getDisplayMedia = function (...args) {
    return orig(...args).then((stream) => {
      fire('unc-share-start');
      for (const t of stream.getVideoTracks()) {
        t.addEventListener('ended', () => fire('unc-share-end'));
      }
      return stream;
    });
  };
})();
