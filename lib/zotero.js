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

function headers(cfg, extra = {}) {
  return { 'Zotero-API-Key': cfg.apiKey, 'Zotero-API-Version': '3', ...extra };
}

const schemaCache = new Map();

/** Empty item for a type (GET /items/new) plus its valid creator types (primary first). */
export async function getItemSchema(itemType) {
  if (schemaCache.has(itemType)) return schemaCache.get(itemType);
  const [tRes, cRes] = await Promise.all([
    fetch(`${API_BASE}/items/new?itemType=${encodeURIComponent(itemType)}`, { headers: { 'Zotero-API-Version': '3' } }),
    fetch(`${API_BASE}/itemTypeCreatorTypes?itemType=${encodeURIComponent(itemType)}`, { headers: { 'Zotero-API-Version': '3' } })
  ]);
  if (!tRes.ok || !cRes.ok) throw new Error(`Zotero does not know item type "${itemType}"`);
  const schema = {
    template: await tRes.json(),
    creatorTypes: (await cRes.json()).map((c) => c.creatorType)
  };
  schemaCache.set(itemType, schema);
  return schema;
}

/** Items in the library that already have this DOI (in the DOI field or in Extra). */
export async function findItemsByDoi(doi) {
  const cfg = await getConfig();
  ensureConfigured(cfg);
  const params = new URLSearchParams({ q: doi, qmode: 'everything', limit: '10', format: 'json', include: 'data' });
  const res = await fetch(`${API_BASE}/${cfg.libraryType}s/${cfg.libraryId}/items/top?${params}`, { headers: headers(cfg) });
  if (!res.ok) throw new Error(`Zotero API ${res.status}: ${await res.text()}`);
  const want = doi.toLowerCase();
  return (await res.json()).filter((it) => {
    const d = it.data || {};
    return (d.DOI || '').toLowerCase() === want || (d.extra || '').toLowerCase().includes(`doi: ${want}`);
  });
}

/** Create one top-level item. Returns the new item key. */
export async function createItem(item) {
  const cfg = await getConfig();
  ensureConfigured(cfg);
  const res = await fetch(`${API_BASE}/${cfg.libraryType}s/${cfg.libraryId}/items`, {
    method: 'POST',
    headers: headers(cfg, { 'Content-Type': 'application/json' }),
    body: JSON.stringify([item])
  });
  if (!res.ok) throw new Error(`Zotero API ${res.status}: ${await res.text()}`);
  const result = await res.json();
  if (result.failed && Object.keys(result.failed).length) {
    const f = Object.values(result.failed)[0];
    throw new Error(`Zotero rejected the item: ${f.message || JSON.stringify(f)}`);
  }
  return result.success?.['0'] || result.successful?.['0']?.key;
}
