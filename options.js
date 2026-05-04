async function load() {
  const cfg = await chrome.storage.sync.get(['apiKey', 'libraryType', 'libraryId']);
  document.getElementById('apiKey').value = cfg.apiKey || '';
  document.getElementById('libraryType').value = cfg.libraryType || 'user';
  document.getElementById('libraryId').value = cfg.libraryId || '';
}

function setStatus(text, kind) {
  const el = document.getElementById('status');
  el.textContent = text;
  el.className = 'status ' + (kind || '');
}

function readForm() {
  return {
    apiKey: document.getElementById('apiKey').value.trim(),
    libraryType: document.getElementById('libraryType').value,
    libraryId: document.getElementById('libraryId').value.trim()
  };
}

async function save() {
  const cfg = readForm();
  if (!/^\d+$/.test(cfg.libraryId)) {
    setStatus('Library ID must be numeric.', 'error');
    return;
  }
  await chrome.storage.sync.set(cfg);
  setStatus('Saved.', 'success');
}

async function test() {
  const cfg = readForm();
  if (!cfg.apiKey || !cfg.libraryId) {
    setStatus('Fill in API key and library ID first.', 'error');
    return;
  }
  setStatus('Testing…');
  try {
    const url = `https://api.zotero.org/${cfg.libraryType}s/${cfg.libraryId}/items/top?limit=1&format=json`;
    const res = await fetch(url, {
      headers: {
        'Zotero-API-Key': cfg.apiKey,
        'Zotero-API-Version': '3'
      }
    });
    if (!res.ok) {
      setStatus(`Failed: ${res.status} ${res.statusText}`, 'error');
      return;
    }
    const total = res.headers.get('Total-Results');
    setStatus(`Connection OK${total ? ` (library has ${total} top-level item${total === '1' ? '' : 's'})` : ''}.`, 'success');
  } catch (e) {
    setStatus('Failed: ' + (e?.message || e), 'error');
  }
}

document.getElementById('save').addEventListener('click', save);
document.getElementById('test').addEventListener('click', test);
load();
