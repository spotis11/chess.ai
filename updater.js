// updater.js - in-extension updater (Windows-updater shape).
//
// Checks the latest GitHub release of this repo against the running
// manifest version, and when a newer one exists downloads its release zip
// with chrome.downloads. An unpacked extension cannot replace its own files
// while running, so the last step is the user reloading it from
// chrome://extensions - the same "install then reboot" shape as a desktop
// updater. Zero dependencies; runs in the popup.
//
// API: window.LinerUpdater.check(), .download(), .lastCheck()

(() => {
  'use strict';

  const REPO = 'spotis11/chess.ai';
  const API = 'https://api.github.com/repos/' + REPO + '/releases/latest';
  const CHECK_KEY = 'updater.lastCheck';
  const DL_KEY = 'updater.lastDownload';
  const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // don't hammer the API

  const $ = (id) => document.getElementById(id);
  const currentVersion = () => chrome.runtime.getManifest().version;

  function parseVersion(v) {
    return String(v || '').replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
  }

  // semver-ish compare: returns 1 when a > b, -1 when a < b, 0 equal.
  function compareVersions(a, b) {
    const pa = parseVersion(a);
    const pb = parseVersion(b);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const d = (pa[i] || 0) - (pb[i] || 0);
      if (d) return d > 0 ? 1 : -1;
    }
    return 0;
  }

  function zipAsset(release) {
    const assets = (release && release.assets) || [];
    return assets.find(a => /chess-ai-helper-v.*\.zip$/i.test(a.name || '')) || null;
  }

  async function check() {
    setStatus('checking...');
    const res = await fetch(API, { headers: { Accept: 'application/vnd.github+json' } });
    if (!res.ok) throw new Error('GitHub API HTTP ' + res.status);
    const rel = await res.json();
    const latest = rel.tag_name || rel.name || '';
    const zip = zipAsset(rel);
    const out = {
      checkedAt: Date.now(),
      current: currentVersion(),
      latest,
      updateAvailable: compareVersions(latest, currentVersion()) > 0,
      zip: zip ? { name: zip.name, url: zip.browser_download_url, size: zip.size } : null,
      releaseUrl: rel.html_url || '',
      notes: rel.body || ''
    };
    try { chrome.storage.local.set({ [CHECK_KEY]: out }); } catch (_) {}
    render(out);
    return out;
  }

  function lastCheck() {
    return new Promise((resolve) => {
      try { chrome.storage.local.get(CHECK_KEY, (s) => resolve((s && s[CHECK_KEY]) || null)); }
      catch (_) { resolve(null); }
    });
  }

  async function download() {
    const cached = await lastCheck();
    if (!cached || !cached.zip) { setStatus('nothing to download'); return null; }
    setStatus('downloading ' + cached.zip.name + '...');
    try {
      const id = await new Promise((resolve, reject) => {
        chrome.downloads.download(
          { url: cached.zip.url, filename: 'chess.ai-updates/' + cached.zip.name, conflictAction: 'overwrite' },
          (downloadId) => {
            if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
            else resolve(downloadId);
          }
        );
      });
      setStatus('downloaded ' + cached.zip.name);
      try { chrome.storage.local.set({ [DL_KEY]: { id, name: cached.zip.name, at: Date.now() } }); } catch (_) {}
      renderApply({ id, name: cached.zip.name });
      const note = $('updaterNote');
      if (note) {
        note.style.display = 'block';
        note.innerHTML = 'Saved to <b>Downloads/chess.ai-updates/</b>. Unzip it <b>over the folder you loaded</b> in chrome://extensions, ' +
          'then hit <b>Reload</b> below (or the reload icon on the extension card). The new version boots on reload.';
      }
      return id;
    } catch (e) {
      setStatus('download failed: ' + ((e && e.message) || e));
      return null;
    }
  }

  function setStatus(text) {
    const el = $('updaterStatus');
    if (el) el.textContent = text;
  }

  function render(state) {
    const cur = $('updaterCurrent');
    if (cur) cur.textContent = 'v' + currentVersion();
    if (!state) return;
    const row = $('updaterDownloadRow');
    if (state.updateAvailable) {
      setStatus('v' + String(state.latest).replace(/^v/i, '') + ' available');
      if (row) row.style.display = 'flex';
      const note = $('updaterNote');
      if (note) {
        note.style.display = 'block';
        note.innerHTML = state.zip
          ? 'Latest: <b>' + state.zip.name + '</b> · <a href="' + state.releaseUrl + '" target="_blank" rel="noopener" style="color:#00f5d4">release notes</a>'
          : 'Latest release has no zip asset. <a href="' + state.releaseUrl + '" target="_blank" rel="noopener" style="color:#00f5d4">Open release</a>';
      }
    } else {
      setStatus('up to date');
      if (row) row.style.display = 'none';
      const note = $('updaterNote');
      if (note) {
        note.style.display = 'none';
        note.textContent = '';
      }
    }
  }

  function renderApply(dl) {
    const row = $('updaterApplyRow');
    if (!row || !dl || !dl.id) return;
    row.style.display = 'flex';
    const show = $('updaterShow');
    if (show) show.onclick = () => { try { chrome.downloads.show(dl.id); } catch (_) {} };
    const reload = $('updaterReload');
    if (reload) reload.onclick = () => { try { chrome.runtime.reload(); } catch (_) {} };
  }

  function wire() {
    const checkBtn = $('updaterCheck');
    if (checkBtn) {
      checkBtn.addEventListener('click', () => {
        check().catch(e => setStatus('check failed: ' + ((e && e.message) || e)));
      });
    }
    const dlBtn = $('updaterDownload');
    if (dlBtn) dlBtn.addEventListener('click', () => { download(); });
    // a download from this session stays applicable: show it + offer reload
    try {
      chrome.storage.local.get(DL_KEY, (s) => {
        const dl = s && s[DL_KEY];
        if (dl && Date.now() - (dl.at || 0) < 60 * 60 * 1000) renderApply(dl);
      });
    } catch (_) {}
    // auto-check on open when the cache is stale
    lastCheck().then((cached) => {
      if (cached && Date.now() - (cached.checkedAt || 0) < CHECK_INTERVAL_MS) {
        render(cached);
      } else {
        check().catch(() => setStatus('offline or GitHub unreachable'));
      }
    });
    const cur = $('updaterCurrent');
    if (cur) cur.textContent = 'v' + currentVersion();
  }

  const api = { check, download, lastCheck, compareVersions };
  if (typeof window !== 'undefined') window.LinerUpdater = api;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();
})();
