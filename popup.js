import { detectDoisInPage, doiFromUrl, pickDoi } from './lib/doi.js';

const $ = (sel) => document.querySelector(sel);

let target = null;   // { url, title, note, tabId, linkOnly }
let lookup = null;   // result of the last DOI lookup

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
    doLookup($('#doi').value, 'typed by you');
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
  const found = await detectDoi();
  if (found) {
    $('#doi').value = found.doi;
    doLookup(found.doi, found.source);
  } else {
    $('#doi-source').textContent = 'No DOI found on this page. You can paste one above.';
    $('#doi').focus();
  }
}

// ---------- DOI: find, look up, save ----------

async function detectDoi() {
  if (!target) return null;
  if (target.linkOnly) {
    const doi = doiFromUrl(target.url);
    return doi ? { doi, source: 'the link' } : null;
  }
  if (target.tabId != null) {
    try {
      const [res] = await chrome.scripting.executeScript({
        target: { tabId: target.tabId },
        func: detectDoisInPage
      });
      const picked = pickDoi(res?.result);
      if (picked) return picked;
    } catch {
      // Pages like chrome:// or the PDF viewer cannot be scripted. Fall back to the URL.
    }
  }
  const doi = doiFromUrl(target.url);
  return doi ? { doi, source: 'page URL' } : null;
}

async function doLookup(rawDoi, source) {
  $('#doi-preview').hidden = true;
  lookup = null;
  if (!rawDoi.trim()) return;
  $('#doi-source').textContent = `Looking up DOI (found in ${source})…`;
  const resp = await chrome.runtime.sendMessage({ type: 'lookupDoi', doi: rawDoi, pageUrl: target?.url });
  if (!resp?.ok) {
    $('#doi-source').textContent = resp?.error || 'DOI lookup failed';
    return;
  }
  lookup = resp.data;
  $('#doi').value = lookup.doi;
  $('#doi-source').textContent = `DOI found in ${source}. Data from the official DOI record.`;
  renderPreview(lookup);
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
}

async function saveNewItem() {
  if (!lookup) return;
  const save = $('#doi-save');
  save.disabled = true;
  setStatus('Saving new item…');
  const attachBox = $('#attach-page');
  const wantAttach = attachBox.checked && !attachBox.closest('label').hidden;
  const resp = await chrome.runtime.sendMessage({
    type: 'saveItem',
    item: lookup.item,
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
