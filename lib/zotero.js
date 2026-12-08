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
    const missing = !cfg.apiKey && !cfg.libraryId ? 'no API key or library ID' : !cfg.apiKey ? 'no API key' : 'no library ID';
    throw new Error(`Zotero is not set up (${missing} saved). Open the settings (⚙), then click Test connection: it saves the settings when the test passes.`);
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

async function searchTop(cfg, q) {
  const params = new URLSearchParams({ q, qmode: 'everything', limit: '25', format: 'json', include: 'data' });
  const res = await fetch(`${API_BASE}/${cfg.libraryType}s/${cfg.libraryId}/items/top?${params}`, { headers: headers(cfg) });
  if (!res.ok) throw new Error(`Zotero API ${res.status}: ${await res.text()}`);
  return res.json();
}

/**
 * Items already in the library that are the same work as `item`:
 * same DOI, same ISBN, or same PMID (in Extra).
 */
export async function findDuplicates(item) {
  const cfg = await getConfig();
  ensureConfigured(cfg);
  const extra = item.extra || '';
  const doi = (item.DOI || (extra.match(/^DOI:\s*(\S+)/im) || [])[1] || '').toLowerCase();
  const pmid = (extra.match(/^PMID:\s*(\d+)/im) || [])[1] || '';
  const isbns = (item.ISBN || '').split(/[\s,]+/).map((x) => x.replace(/-/g, '')).filter(Boolean);
  const searches = [doi, pmid, isbns[0]].filter(Boolean);
  const found = new Map();
  // No identifier: look for an item with the same URL (search by title, then compare URLs).
  if (!searches.length && item.url && item.title) {
    const norm = (u) => String(u || '').replace(/^https?:\/\/(www\.)?/, '').replace(/[?#].*$/, '').replace(/\/$/, '').toLowerCase();
    const params = new URLSearchParams({ q: item.title.slice(0, 100), limit: '25', format: 'json', include: 'data' });
    const res = await fetch(`${API_BASE}/${cfg.libraryType}s/${cfg.libraryId}/items/top?${params}`, { headers: headers(cfg) });
    if (res.ok) {
      for (const it of await res.json()) if (norm(it.data?.url) === norm(item.url)) found.set(it.key, it);
    }
  }
  for (const q of searches) {
    for (const it of await searchTop(cfg, q)) {
      const d = it.data || {};
      const dExtra = (d.extra || '').toLowerCase();
      const same =
        (doi && ((d.DOI || '').toLowerCase() === doi || dExtra.includes(`doi: ${doi}`))) ||
        (pmid && new RegExp(`^pmid:\\s*${pmid}\\b`, 'im').test(d.extra || '')) ||
        (isbns.length && (d.ISBN || '').replace(/-/g, '').split(/[\s,]+/).some((x) => isbns.includes(x)));
      if (same) found.set(it.key, it);
    }
  }
  return [...found.values()];
}

/** All collections, as [{ key, name, path }] sorted by path ("Parent / Child"). */
export async function listCollections() {
  const cfg = await getConfig();
  ensureConfigured(cfg);
  const all = [];
  for (let start = 0; start < 2000; start += 100) {
    const res = await fetch(`${API_BASE}/${cfg.libraryType}s/${cfg.libraryId}/collections?limit=100&start=${start}&format=json`, { headers: headers(cfg) });
    if (!res.ok) throw new Error(`Zotero API ${res.status}: ${await res.text()}`);
    const page = await res.json();
    all.push(...page);
    if (page.length < 100) break;
  }
  const byKey = new Map(all.map((c) => [c.key, c.data]));
  const pathOf = (d, depth = 0) => {
    const parent = d.parentCollection && byKey.get(d.parentCollection);
    return parent && depth < 20 ? `${pathOf(parent, depth + 1)} / ${d.name}` : d.name;
  };
  return all
    .map((c) => ({ key: c.key, name: c.data.name, path: pathOf(c.data) }))
    .sort((a, b) => a.path.localeCompare(b.path));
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

/** The most recently added top-level items (no standalone attachments), for the bookshelf. */
export async function recentItems(limit = 60) {
  const cfg = await getConfig();
  ensureConfigured(cfg);
  const params = new URLSearchParams({
    sort: 'dateAdded',
    direction: 'desc',
    limit: String(Math.min(100, limit)),
    format: 'json',
    include: 'data',
    itemType: '-attachment'
  });
  const res = await fetch(`${API_BASE}/${cfg.libraryType}s/${cfg.libraryId}/items/top?${params}`, { headers: headers(cfg) });
  if (!res.ok) throw new Error(`Zotero API ${res.status}: ${await res.text()}`);
  return res.json();
}

let libraryUrlCache = null;

/** The web address of the library on zotero.org (from the API's own links when it can). */
export async function libraryWebUrl() {
  const cfg = await getConfig();
  ensureConfigured(cfg);
  const key = `${cfg.libraryType}:${cfg.libraryId}`;
  if (libraryUrlCache?.key === key) return libraryUrlCache.url;
  let url = cfg.libraryType === 'group' ? `https://www.zotero.org/groups/${cfg.libraryId}/items` : 'https://www.zotero.org/mylibrary';
  try {
    const res = await fetch(`${API_BASE}/${cfg.libraryType}s/${cfg.libraryId}/items/top?limit=1&format=json`, { headers: headers(cfg) });
    if (res.ok) {
      const [first] = await res.json();
      const href = first?.library?.links?.alternate?.href;
      if (href && /^https:\/\/www\.zotero\.org\//.test(href)) url = cfg.libraryType === 'group' ? `${href}/items` : `${href}/library`;
    }
  } catch { /* use the general address */ }
  libraryUrlCache = { key, url };
  return url;
}
