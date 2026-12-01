import { scanPage } from './lib/page.js';
import { identify, pickBestId } from './lib/ids.js';

const $ = (sel) => document.querySelector(sel);

let target = null;   // { url, title, note, tabId, linkOnly }
let lookup = null;   // result of the last identifier lookup
let collectionsLoaded = false;

async function init() {
  const params = new URLSearchParams(location.search);
  const mode = params.get('mode') || 'tab';

  if (mode === 'picker') {
    const { pendingLink } = await chrome.storage.session.get('pendingLink');
    if (pendingLink) {
      target = pendingLink;
      await chrome.storage.session.remove('pendingLink');
    }
  }
  if (!target) {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab) target = { url: tab.url, title: tab.title, tabId: tab.id };
  }
  if (target) {
    $('#target-title').textContent = target.title || target.url || '—';
    $('#target-url').textContent = target.url || '';
  } else {
    $('#target-title').textContent = 'No URL available';
  }

  $('#open-options').addEventListener('click', () => chrome.runtime.openOptionsPage());
  $('#doi-form').addEventListener('submit', (e) => {
    e.preventDefault();
    doLookup({ query: $('#doi').value }, 'you typed it');
  });
  $('#doi-save').addEventListener('click', saveNewItem);

  const search = $('#search');
  let timer;
  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => doSearch(search.value), 200);
  });
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const first = $('#results li[data-key]');
      if (first) first.click();
    }
  });

  doSearch('');
  autoDetect();
}

// ---------- Identifiers: find, look up, save ----------

const ID_NAMES = { doi: 'DOI', arxiv: 'arXiv ID', pmid: 'PubMed ID', pmcid: 'PMCID', isbn: 'ISBN' };

function hint(text) {
  $('#doi-source').textContent = text;
}

/** Find the best identifier on the page, and the page's own title/authors/year. */
async function scanTarget() {
  if (!target) return {};
  const fromUrl = () => {
    const id = identify(target.url);
    return id && id.kind !== 'title' ? { ...id, source: target.linkOnly ? 'the link' : 'page URL' } : null;
  };
  if (target.linkOnly) return { id: fromUrl() };
  if (target.tabId != null) {
    try {
      const [res] = await chrome.scripting.executeScript({ target: { tabId: target.tabId }, func: scanPage });
      const scan = res?.result || {};
      return { id: pickBestId(scan.ids) || fromUrl(), meta: scan.meta };
    } catch {
      // Pages like chrome:// or the PDF viewer cannot be scripted. Use the URL only.
    }
  }
  return { id: fromUrl() };
}

async function autoDetect() {
  const { id, meta } = await scanTarget();
  if (id) {
    $('#doi').value = id.value;
    doLookup({ id }, `${ID_NAMES[id.kind]} found in ${id.source}`);
    return;
  }
  if (meta?.title) {
    hint('No ID on this page. Searching Crossref by the page title…');
    const resp = await chrome.runtime.sendMessage({ type: 'titleSearch', meta });
    if (!resp?.ok) {
      hint(resp?.error || 'Title search failed.');
      return;
    }
    renderMatches(resp.data, 'No ID on this page.');
    return;
  }
  hint('No ID found on this page. Type a DOI, ISBN, PubMed ID, arXiv ID or a title above.');
  $('#doi').focus();
}

async function doLookup(params, sourceText) {
  $('#doi-preview').hidden = true;
  $('#matches').hidden = true;
  lookup = null;
  if (params.query !== undefined && !params.query.trim()) return;
  hint(`Looking up… (${sourceText})`);
  const resp = await chrome.runtime.sendMessage({ type: 'lookup', ...params, pageUrl: target?.url });
  if (!resp?.ok) {
    hint(resp?.error || 'Lookup failed');
    return;
  }
  if (resp.data.kind === 'matches') {
    renderMatches(resp.data.matches, 'Title search.');
    return;
  }
  lookup = resp.data;
  $('#doi').value = lookup.id.value;
  hint(`${capitalize(sourceText)}. Data from ${lookup.from}.`);
  renderPreview(lookup);
}

function capitalize(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function renderMatches(matches, lead) {
  const ul = $('#matches');
  ul.innerHTML = '';
  if (!matches?.length) {
    ul.hidden = true;
    hint(`${lead} No good match was found in Crossref. Try a DOI, an ISBN, or a shorter title.`);
    return;
  }
  hint(`${lead} Matches from Crossref by title. Check that it is the right work, then click it:`);
  for (const m of matches) {
    const li = document.createElement('li');
    li.title = m.reasons.join(', ');
    const top = document.createElement('div');
    const badge = document.createElement('span');
    badge.className = `match-level ${m.level}`;
    badge.textContent = m.level === 'strong' ? 'Strong match' : 'Possible match';
    const title = document.createElement('span');
    title.className = 'match-title';
    title.textContent = m.title.replace(/<[^>]+>/g, '');
    top.append(badge, title);
    const meta = document.createElement('div');
    meta.className = 'match-meta';
    const authors = m.authors.length > 3 ? `${m.authors.slice(0, 3).join(', ')} et al.` : m.authors.join(', ');
    meta.textContent = [authors, m.year, m.container, m.cited ? `cited ${m.cited}×` : '', m.reasons.join(', ')].filter(Boolean).join(' · ');
    li.append(top, meta);
    li.addEventListener('click', () => {
      $('#doi').value = m.doi;
      doLookup({ id: { kind: 'doi', value: m.doi } }, 'Crossref title match');
    });
    ul.appendChild(li);
  }
  ul.hidden = false;
}

function formatCreators(creators) {
  const names = (creators || []).map((c) => c.lastName || c.name).filter(Boolean);
  if (names.length > 3) return `${names.slice(0, 3).join(', ')} et al.`;
  return names.join(', ');
}

function renderPreview({ item, itemType, duplicates }) {
  $('#preview-type').textContent = itemType.replace(/([A-Z])/g, ' $1');
  $('#preview-title').textContent = (item.title || '(no title)').replace(/<[^>]+>/g, '');
  const container = item.publicationTitle || item.bookTitle || item.proceedingsTitle || item.repository ||
    item.websiteTitle || item.publisher || '';
  let volIssue = item.volume || '';
  if (item.issue) volIssue += `(${item.issue})`;
  const parts = [
    formatCreators(item.creators),
    (item.date || '').slice(0, 4),
    container,
    volIssue,
    item.pages ? `pp. ${item.pages}` : ''
  ].filter(Boolean);
  $('#preview-meta').textContent = parts.join(' · ');

  const dupList = $('#dup-list');
  dupList.innerHTML = '';
  $('#dup').hidden = !duplicates?.length;
  for (const it of duplicates || []) {
    const li = document.createElement('li');
    li.textContent = it.data?.title || it.key;
    li.addEventListener('click', () => attach(it));
    dupList.appendChild(li);
  }
  const save = $('#doi-save');
  save.disabled = false;
  save.textContent = duplicates?.length ? 'Save anyway (duplicate)' : 'Save to Zotero';

  // Only offer to attach the page link if it is not just the DOI link itself.
  const pageIsDoiLink = /^https?:\/\/(dx\.)?doi\.org\//i.test(target?.url || '');
  $('#attach-page').closest('label').hidden = !target?.url || pageIsDoiLink || target?.linkOnly;
  $('#doi-preview').hidden = false;
  loadCollections();
}

async function loadCollections() {
  if (collectionsLoaded) return;
  collectionsLoaded = true;
  const resp = await chrome.runtime.sendMessage({ type: 'listCollections' });
  if (!resp?.ok) return;
  const select = $('#collection');
  for (const c of resp.data) {
    const opt = document.createElement('option');
    opt.value = c.key;
    opt.textContent = c.path;
    select.appendChild(opt);
  }
  try {
    const { lastCollection } = await chrome.storage.local.get('lastCollection');
    if (lastCollection && resp.data.some((c) => c.key === lastCollection)) select.value = lastCollection;
  } catch { /* no saved choice */ }
}

async function saveNewItem() {
  if (!lookup) return;
  const save = $('#doi-save');
  save.disabled = true;
  setStatus('Saving new item…');
  const attachBox = $('#attach-page');
  const wantAttach = attachBox.checked && !attachBox.closest('label').hidden;
  const collectionKey = $('#collection').value;
  const tags = $('#tags').value.split(',').map((t) => t.trim()).filter(Boolean);
  try {
    await chrome.storage.local.set({ lastCollection: collectionKey });
  } catch { /* not important */ }
  const resp = await chrome.runtime.sendMessage({
    type: 'saveItem',
    item: lookup.item,
    collectionKey,
    tags,
    attach: wantAttach ? { url: target.url, title: target.title || target.url } : null
  });
  if (!resp?.ok) {
    save.disabled = false;
    setStatus(resp?.error || 'Save failed', 'error');
    return;
  }
  if (resp.data.attachError) {
    setStatus(`Item saved, but the page link was not attached: ${resp.data.attachError}`, 'error');
    return;
  }
  setStatus(`Saved "${(lookup.item.title || '').replace(/<[^>]+>/g, '')}"`, 'success');
  setTimeout(() => window.close(), 1500);
}

// ---------- Attach to an existing item ----------

function setStatus(text, kind = '') {
  const el = $('#status');
  el.textContent = text;
  el.className = 'status ' + kind;
}

async function doSearch(q) {
  setStatus('Searching…');
  const resp = await chrome.runtime.sendMessage({ type: 'searchItems', query: q });
  if (!resp?.ok) {
    setStatus(resp?.error || 'Search failed', 'error');
    $('#results').innerHTML = '';
    return;
  }
  const items = resp.data || [];
  setStatus(items.length ? `${items.length} item(s)` : 'No matches');
  renderResults(items);
}

function renderResults(items) {
  const ul = $('#results');
  ul.innerHTML = '';
  if (!items.length) {
    const li = document.createElement('li');
    li.className = 'empty disabled';
    li.textContent = 'No items';
    ul.appendChild(li);
    return;
  }
  for (const it of items) {
    const li = document.createElement('li');
    li.dataset.key = it.key;
    const data = it.data || {};
    const meta = it.meta || {};
    const creators = (data.creators || [])
      .map(c => c.lastName || c.name)
      .filter(Boolean)
      .slice(0, 3)
      .join(', ');
    const year = (data.date || '').match(/\d{4}/)?.[0] || '';
    const subParts = [meta.creatorSummary || creators, year, data.itemType].filter(Boolean);
    const title = document.createElement('div');
    title.className = 'item-title';
    title.textContent = data.title || '(untitled)';
    const metaEl = document.createElement('div');
    metaEl.className = 'item-meta';
    metaEl.textContent = subParts.join(' · ');
    li.append(title, metaEl);
    li.addEventListener('click', () => attach(it));
    ul.appendChild(li);
  }
}

async function attach(item) {
  if (!target?.url) {
    setStatus('No URL to attach', 'error');
    return;
  }
  setStatus('Attaching…');
  const resp = await chrome.runtime.sendMessage({
    type: 'attachLink',
    parentKey: item.key,
    payload: { url: target.url, title: target.title, note: target.note }
  });
  if (!resp?.ok) {
    setStatus(resp?.error || 'Failed', 'error');
    return;
  }
  setStatus(`Attached to "${item.data?.title || item.key}"`, 'success');
  setTimeout(() => window.close(), 1200);
}

init();
