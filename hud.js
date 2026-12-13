// hud.js - companion window shown while the screen is being shared.
// The in-page overlay is hidden from the capture; this window stays on your
// display. Content script pushes state through background (HUD_UPDATE).

const FIELDS = ['engine', 'eval', 'best', 'pred', 'depth', 'src', 'status'];

function render(data) {
  if (!data) return;
  for (const f of FIELDS) {
    const el = document.querySelector('.h-' + f);
    if (el && data[f] !== undefined) el.textContent = data[f];
  }
  const st = document.querySelector('.h-status');
  if (st && data.statusColor) st.style.color = data.statusColor;
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === 'HUD_UPDATE') render(msg.data);
});

// ask background for the last known state once this window is up
chrome.runtime.sendMessage({ type: 'HUD_READY' });
