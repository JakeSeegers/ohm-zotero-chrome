const $ = (sel) => document.querySelector(sel);

let target = null;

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
    if (tab) target = { url: tab.url, title: tab.title };
  }
  if (target) {
    $('#target-title').textContent = target.title || target.url || '—';
    $('#target-url').textContent = target.url || '';
  } else {
    $('#target-title').textContent = 'No URL available';
  }

  $('#open-options').addEventListener('click', () => chrome.runtime.openOptionsPage());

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
}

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
