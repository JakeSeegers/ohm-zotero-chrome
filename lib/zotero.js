const API_BASE = 'https://api.zotero.org';

export async function getConfig() {
  const cfg = await chrome.storage.sync.get(['apiKey', 'libraryType', 'libraryId']);
  return {
    apiKey: cfg.apiKey || '',
    libraryType: cfg.libraryType || 'user',
    libraryId: cfg.libraryId || ''
  };
}

function ensureConfigured(cfg) {
  if (!cfg.apiKey || !cfg.libraryId) {
    throw new Error('Zotero is not configured. Open the extension options.');
  }
}

export async function searchItems(query) {
  const cfg = await getConfig();
  ensureConfigured(cfg);
  const params = new URLSearchParams({
    qmode: 'titleCreatorYear',
    limit: '25',
    sort: 'dateModified',
    direction: 'desc',
    format: 'json',
    include: 'data'
  });
  if (query) params.set('q', query);
  const url = `${API_BASE}/${cfg.libraryType}s/${cfg.libraryId}/items/top?${params}`;
  const res = await fetch(url, {
    headers: {
      'Zotero-API-Key': cfg.apiKey,
      'Zotero-API-Version': '3'
    }
  });
  if (!res.ok) throw new Error(`Zotero API ${res.status}: ${await res.text()}`);
  return res.json();
}

export async function attachLink(parentKey, { url, title, note }) {
  const cfg = await getConfig();
  ensureConfigured(cfg);
  const accessDate = new Date().toISOString();
  const payload = [{
    itemType: 'attachment',
    parentItem: parentKey,
    linkMode: 'linked_url',
    title: title || url,
    url,
    accessDate,
    note: note || '',
    tags: [],
    contentType: '',
    charset: ''
  }];
  const endpoint = `${API_BASE}/${cfg.libraryType}s/${cfg.libraryId}/items`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Zotero-API-Key': cfg.apiKey,
      'Zotero-API-Version': '3',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload)
  });
  if (!res.ok) throw new Error(`Zotero API ${res.status}: ${await res.text()}`);
  const result = await res.json();
  if (result.failed && Object.keys(result.failed).length) {
    const first = Object.values(result.failed)[0];
    throw new Error(`Zotero rejected attachment: ${first.message || JSON.stringify(first)}`);
  }
  return result;
}
