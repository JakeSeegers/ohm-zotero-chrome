// The bookshelf page: the reading shelf (pages saved "for reading") and the Zotero library as books.

import { getShelf, updateBook, removeBook } from './lib/shelf.js';

const $ = (id) => document.getElementById(id);

// Spine colours. Reading-shelf books get a colour from their title; Zotero items one from their type.
const PALETTE = ['#7b2d26', '#1f4e5f', '#3d5a3b', '#6b4c8a', '#8a5a1f', '#2f3e6e', '#7a3b57', '#44624a', '#9a3d2b', '#35575c'];
const TYPE_COLORS = {
  journalArticle: '#1f3f6e', book: '#7b2d26', bookSection: '#8e3b2f', webpage: '#3d5a3b', blogPost: '#44624a',
  newspaperArticle: '#4a4a4a', magazineArticle: '#5c3d6e', report: '#6e5a1f', thesis: '#2f5d62', conferencePaper: '#24506b',
  videoRecording: '#6b2d4f', artwork: '#8a5a1f', preprint: '#355c7d', document: '#5a5148'
};
const TYPE_NAMES = {
  journalArticle: 'Journal article', book: 'Book', bookSection: 'Book chapter', webpage: 'Web page', blogPost: 'Blog post',
  newspaperArticle: 'Newspaper article', magazineArticle: 'Magazine article', report: 'Report', thesis: 'Thesis',
  conferencePaper: 'Conference paper', videoRecording: 'Video', artwork: 'Artwork', preprint: 'Preprint', document: 'Document'
};

let shelf = [];
let zoteroItems = [];
let selected = null; // the button of the open card
let query = '';

function hash(s) {
  let h = 2166136261;
  for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}

function shade(hex, amount) {
  const n = parseInt(hex.slice(1), 16);
  const f = (v) => Math.max(0, Math.min(255, Math.round(v + amount)));
  return `rgb(${f(n >> 16)}, ${f((n >> 8) & 255)}, ${f(n & 255)})`;
}

const strip = (s) => String(s || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
const matches = (text) => !query || text.toLowerCase().includes(query);

/** One book spine. */
function spine({ title, sub, color, seed, favIconUrl, read, fresh, onOpen }) {
  const h = hash(seed || title);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `book${read ? ' read' : ''}${fresh ? ' new' : ''}`;
  btn.style.height = `${150 + (h % 60)}px`;
  btn.style.width = `${Math.max(30, Math.min(54, 26 + Math.round(title.length / 3)))}px`;
  const base = color || PALETTE[h % PALETTE.length];
  btn.style.background = `linear-gradient(90deg, ${shade(base, -18)}, ${base} 30%, ${shade(base, 12)} 60%, ${shade(base, -22)})`;
  btn.title = title;
  btn.setAttribute('aria-label', title);
  btn.setAttribute('aria-pressed', 'false');
  const band = document.createElement('span');
  band.className = 'band';
  const t = document.createElement('span');
  t.className = 'spine-title';
  t.textContent = title;
  btn.append(band, t);
  if (sub) {
    const s = document.createElement('span');
    s.className = 'spine-sub';
    s.textContent = sub;
    btn.append(s);
  }
  if (favIconUrl) {
    const img = document.createElement('img');
    img.src = favIconUrl;
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    img.onerror = () => img.remove();
    btn.append(img);
  }
  const low = document.createElement('span');
  low.className = 'band low';
  btn.append(low);
  btn.addEventListener('click', () => {
    if (selected === btn) return closeCard();
    selectBook(btn);
    onOpen();
  });
  return btn;
}

function fill(el, books, emptyText) {
  el.replaceChildren(...books);
  if (!books.length) {
    const p = document.createElement('p');
    p.className = 'empty';
    p.textContent = emptyText;
    el.append(p);
  }
}

function renderShelf() {
  const visible = shelf.filter((b) => matches(`${b.title} ${b.site} ${b.url}`));
  const toRead = visible.filter((b) => !b.read);
  const read = visible.filter((b) => b.read).sort((a, b) => (b.readAt || 0) - (a.readAt || 0));
  const week = Date.now() - 7 * 864e5;
  const make = (b) => spine({
    title: b.title, sub: b.site, seed: b.url, favIconUrl: b.favIconUrl, read: b.read, fresh: !b.read && b.addedAt > week,
    onOpen: () => openShelfCard(b)
  });
  fill($('toread'), toRead.map(make), query ? 'No match on this shelf.' : 'The shelf is empty. Add a page with a gesture or the right-click menu.');
  fill($('read'), read.map(make), query ? 'No match.' : 'Books you mark as read go here.');
  $('n-toread').textContent = toRead.length ? `(${toRead.length})` : '';
  $('n-read').textContent = read.length ? `(${read.length})` : '';
}

function itemTitle(it) {
  const d = it.data || {};
  return strip(d.title) || strip(d.caseName) || strip(d.nameOfAct) || strip(d.subject) || '(no title)';
}

function itemAuthors(it) {
  const cs = (it.data?.creators || []).map((c) => c.lastName || c.name).filter(Boolean);
  return cs.length > 2 ? `${cs[0]} et al.` : cs.join(' & ');
}

function renderZotero() {
  const items = zoteroItems.filter((it) => it.data?.itemType !== 'note');
  fill($('zotero'), items.map((it) => {
    const d = it.data || {};
    const year = (d.date || '').match(/\d{4}/)?.[0] || '';
    return spine({
      title: itemTitle(it), sub: [itemAuthors(it), year].filter(Boolean).join(', '), seed: it.key,
      color: TYPE_COLORS[d.itemType] || PALETTE[hash(d.itemType || '') % PALETTE.length],
      onOpen: () => openZoteroCard(it)
    });
  }), query ? 'No match in your Zotero library.' : 'No items yet, or Zotero is not set up.');
  $('n-zotero').textContent = items.length ? `(${items.length})` : '';
}

// ---------- the card ----------

function selectBook(btn) {
  selected?.setAttribute('aria-pressed', 'false');
  selected = btn;
  btn.setAttribute('aria-pressed', 'true');
}

function closeCard() {
  selected?.setAttribute('aria-pressed', 'false');
  selected = null;
  $('card').hidden = true;
}

function button(label, onClick, cls = '') {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = label;
  if (cls) b.className = cls;
  b.addEventListener('click', onClick);
  return b;
}

function openUrl(url) {
  if (url) chrome.tabs.create({ url, active: true });
}

function showCard(kind, title, meta, buttons) {
  $('card-kind').textContent = kind;
  $('card-title').textContent = title;
  $('card-meta').textContent = meta;
  $('card-buttons').replaceChildren(...buttons);
  $('card').hidden = false;
}

function openShelfCard(b) {
  const added = new Date(b.addedAt).toLocaleDateString();
  const meta = [b.site, `added ${added}`, b.read && b.readAt ? `read ${new Date(b.readAt).toLocaleDateString()}` : ''].filter(Boolean).join(' · ');
  showCard(b.read ? 'Read' : 'To read', b.title, `${meta}\n${b.url}`, [
    button('Open', () => openUrl(b.url), 'primary'),
    button(b.read ? 'Mark as not read' : 'Mark as read', async () => {
      await updateBook(b.url, b.read ? { read: false, readAt: null } : { read: true, readAt: Date.now() });
      closeCard();
    }),
    button('Remove from the shelf', async () => {
      await removeBook(b.url);
      closeCard();
    }, 'danger')
  ]);
}

function openZoteroCard(it) {
  const d = it.data || {};
  const where = d.publicationTitle || d.bookTitle || d.websiteTitle || d.blogTitle || d.publisher || '';
  const meta = [itemAuthors(it), (d.date || '').trim(), where].filter(Boolean).join(' · ');
  const doiUrl = d.DOI ? `https://doi.org/${d.DOI}` : '';
  const pageUrl = d.url || doiUrl;
  const webItem = it.links?.alternate?.href;
  showCard(TYPE_NAMES[d.itemType] || d.itemType || 'Item', itemTitle(it), meta, [
    pageUrl ? button(d.url ? 'Open the page' : 'Open the DOI', () => openUrl(pageUrl), 'primary') : null,
    webItem ? button('Open in the Zotero web library', () => openUrl(webItem)) : null
  ].filter(Boolean));
}

// ---------- data ----------

async function loadShelf() {
  shelf = await getShelf();
  renderShelf();
}

async function loadZotero() {
  $('zotero-note').textContent = 'Loading your Zotero library…';
  const resp = query
    ? await chrome.runtime.sendMessage({ type: 'searchItems', query })
    : await chrome.runtime.sendMessage({ type: 'recentItems', limit: 60 });
  $('h-zotero').firstChild.textContent = query ? 'Zotero library: search results ' : 'Zotero library: recently added ';
  if (!resp?.ok) {
    zoteroItems = [];
    $('zotero-note').textContent = resp?.error || 'Could not load the Zotero library.';
  } else {
    zoteroItems = resp.data;
    $('zotero-note').textContent = '';
  }
  renderZotero();
}

let searchTimer = null;
$('search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    query = $('search').value.trim().toLowerCase();
    closeCard();
    renderShelf();
    loadZotero();
  }, 300);
});

$('card-close').addEventListener('click', closeCard);
document.addEventListener('keydown', (e) => e.key === 'Escape' && closeCard());
$('refresh').addEventListener('click', () => {
  loadShelf();
  loadZotero();
});
$('settings').addEventListener('click', () => chrome.runtime.openOptionsPage());
$('zotero-web').addEventListener('click', async () => {
  const r = await chrome.runtime.sendMessage({ type: 'libraryWebUrl' });
  openUrl(r?.ok ? r.data : 'https://www.zotero.org/mylibrary');
});

// The shelf changes when a gesture adds a page: show it at once.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.shelf) loadShelf();
});

loadShelf();
loadZotero();
