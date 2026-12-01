import { scanPage } from './lib/page.js';
import { identify, pickBestId } from './lib/ids.js';
import { scrapePage, recordToCsl, looksScholarly } from './lib/scrape.js';
import { fetchPdfBytes, readPdf, findPdfIds, titleOnPage, pdfSearchMeta, pdfToCsl } from './lib/pdf.js';
import { pageContext, pdfContext } from './lib/ai-verify.js';
import { splitName, titleSimilarity } from './lib/sources.js';

const $ = (sel) => document.querySelector(sel);

let target = null;   // { url, title, note, tabId, linkOnly }
let lookup = null;   // current item being prepared: { item, itemType, creatorTypes, csl, opts, from, duplicates, … }
let pageRecord = null; // scrapePage() result for this page (if we could read it)
let collectionsLoaded = false;
let aiReady = false;

// Sources that are only a guess (shown orange): the AI may replace these.
const WEAK_SOURCE = /page text|web address|tab title|first heading|biggest text|author page links|site logo|copyright/;

const ID_NAMES = { doi: 'DOI', arxiv: 'arXiv ID', pmid: 'PubMed ID', pmcid: 'PMCID', isbn: 'ISBN' };

const ITEM_TYPES = [
  ['webpage', 'Web Page'], ['blogPost', 'Blog Post'], ['newspaperArticle', 'Newspaper Article'],
  ['magazineArticle', 'Magazine Article'], ['journalArticle', 'Journal Article'], ['preprint', 'Preprint'],
  ['book', 'Book'], ['bookSection', 'Book Section'], ['report', 'Report'], ['thesis', 'Thesis'],
  ['conferencePaper', 'Conference Paper'], ['artwork', 'Artwork'], ['videoRecording', 'Video Recording'],
  ['film', 'Film'], ['tvBroadcast', 'TV Broadcast'], ['radioBroadcast', 'Radio Broadcast'], ['podcast', 'Podcast'],
  ['audioRecording', 'Audio Recording'], ['forumPost', 'Forum / Social Post'], ['encyclopediaArticle', 'Encyclopedia Article'],
  ['dictionaryEntry', 'Dictionary Entry'], ['presentation', 'Presentation'], ['interview', 'Interview'],
  ['letter', 'Letter'], ['manuscript', 'Manuscript'], ['map', 'Map'], ['dataset', 'Dataset'],
  ['computerProgram', 'Software'], ['standard', 'Standard'], ['document', 'Document']
];

// Where the "site / publication" box writes, in order of preference, with its label.
const CONTAINER_FIELDS = [
  ['publicationTitle', 'Publication'], ['bookTitle', 'Book title'], ['proceedingsTitle', 'Proceedings'],
  ['blogTitle', 'Blog'], ['websiteTitle', 'Website'], ['encyclopediaTitle', 'Encyclopedia'],
  ['dictionaryTitle', 'Dictionary'], ['forumTitle', 'Forum / site'], ['programTitle', 'Program'],
  ['repository', 'Repository'], ['archive', 'Museum / archive'], ['studio', 'Studio / channel'],
  ['institution', 'Institution'], ['university', 'University'], ['publisher', 'Publisher']
];

const FIELD_LABELS = {
  artworkMedium: 'Medium', artworkSize: 'Size', archiveLocation: 'Loc. in archive', archive: 'Archive',
  runningTime: 'Running time', abstractNote: 'Abstract', reportNumber: 'Report no.', websiteType: 'Type',
  publicationTitle: 'Publication', journalAbbreviation: 'Journal abbr.', numPages: '# of pages',
  episodeNumber: 'Episode', libraryCatalog: 'Catalog', DOI: 'DOI', ISBN: 'ISBN', ISSN: 'ISSN'
};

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

  const typeSelect = $('#item-type');
  for (const [value, label] of ITEM_TYPES) typeSelect.add(new Option(label, value));
  typeSelect.addEventListener('change', () => changeType(typeSelect.value));

  $('#open-options').addEventListener('click', () => chrome.runtime.openOptionsPage());
  $('#doi-form').addEventListener('submit', (e) => {
    e.preventDefault();
    doLookup({ query: $('#doi').value }, 'you typed it');
  });
  $('#doi-save').addEventListener('click', saveNewItem);
  $('#use-page-data').addEventListener('click', () => showPageItem('You chose the page data.'));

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

  $('#ai-fill').addEventListener('click', fillWithAi);
  chrome.runtime.sendMessage({ type: 'aiStatus' }).then((r) => {
    aiReady = !!r?.data?.ready;
    if (lookup) $('#ai-row').hidden = $('#ai-peek').hidden = !(aiReady && lookup.aiContext);
  }).catch(() => {});

  // Keep unsaved work: save a draft whenever you change something in the form.
  $('#doi-preview').addEventListener('input', markDirty);
  $('#doi-preview').addEventListener('change', markDirty);
  $('#start-over').addEventListener('click', startOver);
  $('#record-link').addEventListener('click', (e) => {
    e.preventDefault();
    openRecord($('#record-link').href);
  });
  // A field you type in is labelled as yours.
  for (const k of ['title', 'creators', 'date', 'container']) {
    $(`#f-${k}`).addEventListener('input', () => {
      const el = $(`#src-${k}`);
      el.textContent = '· edited by you';
      el.className = 'src';
      el.title = '';
    });
  }

  doSearch('');
  cleanOldDrafts();
  const draft = await loadDraft();
  if (draft) restoreDraft(draft);
  else autoDetect();
}

// ---------- Reading the page ----------

function hint(text) {
  $('#doi-source').textContent = text;
}

async function runInPage(func) {
  if (target?.tabId == null || target.linkOnly) return null;
  try {
    const [res] = await chrome.scripting.executeScript({ target: { tabId: target.tabId }, func });
    return res?.result ?? null;
  } catch {
    return null; // chrome:// pages, the PDF viewer, the Web Store … cannot be read
  }
}

/** Find the best identifier on the page, and the page's own title/authors/year. */
async function scanTarget() {
  if (!target) return {};
  const fromUrl = () => {
    const id = identify(target.url);
    return id && id.kind !== 'title' ? { ...id, source: target.linkOnly ? 'the link' : 'page URL' } : null;
  };
  const [scan, record] = await Promise.all([runInPage(scanPage), runInPage(scrapePage)]);
  pageRecord = record;
  return { id: pickBestId(scan?.ids) || fromUrl(), meta: scan?.meta };
}

async function autoDetect() {
  const { id, meta } = await scanTarget();
  if (id) {
    $('#doi').value = id.value;
    doLookup({ id }, `${ID_NAMES[id.kind]} found in ${id.source}`);
    return;
  }
  // A PDF open in Chrome's viewer, a tab we cannot read (it may be a PDF), or a PDF embedded in the page.
  const isPdfTab = pageRecord?.contentType === 'application/pdf';
  const pdfUrl = isPdfTab || (!pageRecord && target?.url && !target.linkOnly) ? target.url : pageRecord?.embeddedPdf;
  if (pdfUrl && /^(https?|file):/i.test(pdfUrl)) {
    if (isPdfTab) pageRecord = null;
    const done = await handlePdf(pdfUrl, pageRecord ? 'This page shows a PDF.' : '');
    if (done) return;
  }
  if (!pageRecord) {
    hint('No ID found, and this page cannot be read. Type a DOI, ISBN, PubMed ID, arXiv ID or a title above.');
    $('#doi').focus();
    return;
  }
  // No identifier: build the item from the page itself. If the page looks like a published
  // scholarly work, also look for its official record by title.
  await showPageItem('No ID on this page.');
  if (looksScholarly(pageRecord) && meta?.title) {
    const resp = await chrome.runtime.sendMessage({ type: 'titleSearch', meta });
    if (resp?.ok && resp.data.length) renderMatches(resp.data, 'This may be a published work.', true);
  }
}

let pdfjsPromise = null;
function loadPdfjs() {
  pdfjsPromise ||= import('./lib/vendor/pdf.min.mjs').then((m) => {
    m.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('lib/vendor/pdf.worker.min.mjs');
    return m;
  });
  return pdfjsPromise;
}

/**
 * Read a PDF: use an ID from it when we can confirm it belongs to this PDF; otherwise build a
 * basic item from the PDF and search for its title. Returns false if it is not a readable PDF.
 */
async function handlePdf(url, lead) {
  hint(`${lead} Reading the PDF…`.trim());
  const bytes = await fetchPdfBytes(url);
  if (!bytes) return false;
  let pdf;
  try {
    pdf = await readPdf(await loadPdfjs(), bytes);
  } catch {
    hint('This PDF could not be read.');
    return false;
  }
  const ids = findPdfIds(pdf);
  let skipped = 0;
  for (const id of ids.slice(0, 3)) {
    hint(`Checking the ${ID_NAMES[id.kind]} found in ${id.source}…`);
    const resp = await chrome.runtime.sendMessage({ type: 'lookup', id, pageUrl: url });
    if (!resp?.ok || resp.data.kind !== 'item') continue;
    // An ID from the text could belong to a work the PDF only cites: check the title is on page 1.
    if (id.check && !titleOnPage(resp.data.item.title, pdf)) {
      skipped++;
      continue;
    }
    lookup = resp.data;
    $('#doi').value = lookup.id.value;
    hint(`${ID_NAMES[id.kind]} found in ${id.source}${id.check ? ' (its title matches page 1)' : ''}. Data from ${lookup.from}.`);
    renderPreview(lookup);
    return true;
  }
  const { csl, itemType, why, sources } = pdfToCsl(pdf, url);
  const resp = await chrome.runtime.sendMessage({ type: 'pageItem', csl, itemType, pageUrl: url });
  if (resp?.ok) {
    lookup = { ...resp.data, why, sources, aiContext: pdfContext(pdf, url) };
    renderPreview(lookup);
  }
  hint(skipped
    ? 'The PDF mentions a DOI, but it belongs to another work, so it was not used. Basic item built from the PDF: check it.'
    : 'No ID found in the PDF. Basic item built from the PDF: check it.');
  const meta = pdfSearchMeta(pdf);
  if (meta.title) {
    const found = await chrome.runtime.sendMessage({ type: 'titleSearch', meta });
    if (found?.ok && found.data.length) renderMatches(found.data, 'This may be a published work.', true);
  }
  return true;
}

async function showPageItem(lead) {
  if (!pageRecord) return;
  $('#matches').hidden = true;
  const { csl, itemType, why, sources } = recordToCsl(pageRecord);
  hint(`${lead} Building the citation from the page's own data…`);
  const resp = await chrome.runtime.sendMessage({ type: 'pageItem', csl, itemType, pageUrl: target?.url });
  if (!resp?.ok) {
    hint(resp?.error || 'Could not build an item from this page.');
    return;
  }
  lookup = { ...resp.data, why, sources, aiContext: pageContext(pageRecord) };
  hint(`${lead} Citation built from the page's own data. Check it and fix anything wrong before saving.`);
  renderPreview(lookup);
}

// ---------- Identifier lookups and title matches ----------

/** Web page of an official record, to check it yourself. */
function recordUrl(id) {
  if (!id?.value) return '';
  const v = encodeURIComponent(id.value).replace(/%2F/g, '/');
  switch (id.kind) {
    case 'doi': return `https://doi.org/${v}`;
    case 'isbn': return `https://openlibrary.org/isbn/${v}`;
    case 'arxiv': return `https://arxiv.org/abs/${v}`;
    case 'pmid': return `https://pubmed.ncbi.nlm.nih.gov/${v}/`;
    case 'pmcid': return `https://pmc.ncbi.nlm.nih.gov/articles/${v}/`;
    default: return '';
  }
}

/** Open a record in a new tab. The popup closes, so keep a draft first (matches included). */
function openRecord(url) {
  if (!url) return;
  if (lookup) {
    dirty = true;
    saveDraft();
  }
  chrome.tabs.create({ url, active: true });
}

let currentMatches = null; // { matches, lead, heading } shown in the list, kept in drafts

async function doLookup(params, sourceText) {
  $('#doi-preview').hidden = true;
  $('#matches').hidden = true;
  currentMatches = null;
  lookup = null;
  if (params.query !== undefined && !params.query.trim()) return;
  hint(`Looking up… (${sourceText})`);
  const resp = await chrome.runtime.sendMessage({ type: 'lookup', ...params, pageUrl: target?.url });
  if (!resp?.ok) {
    hint(resp?.error || 'Lookup failed');
    if (pageRecord) $('#use-page-data').hidden = false;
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
  if (dirty) saveDraft(); // you were working on this page: keep the record you chose
}

function capitalize(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function renderMatches(matches, lead, keepHint = false, heading = 'Official records found by title. Click one to use it instead:') {
  const ul = $('#matches');
  ul.innerHTML = '';
  currentMatches = matches?.length ? { matches, lead, heading } : null;
  if (!matches?.length) {
    ul.hidden = true;
    if (!keepHint) hint(`${lead} No good match was found in Crossref. Try a DOI, an ISBN, or a shorter title.`);
    return;
  }
  const head = document.createElement('li');
  head.className = 'matches-head';
  head.textContent = `${lead} ${heading}`;
  ul.appendChild(head);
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
    const matchId = m.id || (m.isbn ? { kind: 'isbn', value: m.isbn } : { kind: 'doi', value: m.doi });
    const view = document.createElement('a');
    view.className = 'view-link';
    view.href = recordUrl(matchId);
    view.textContent = 'Open ↗';
    view.title = 'Open this record in a new tab to check it (your work here is kept)';
    view.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation(); // only look, do not choose it
      openRecord(view.href);
    });
    top.append(view, badge, title);
    const meta = document.createElement('div');
    meta.className = 'match-meta';
    const authors = m.authors.length > 3 ? `${m.authors.slice(0, 3).join(', ')} et al.` : m.authors.join(', ');
    meta.textContent = [authors, m.year, m.container, m.cited ? `cited ${m.cited}×` : '', m.reasons.join(', ')].filter(Boolean).join(' · ');
    li.append(top, meta);
    li.addEventListener('click', () => {
      $('#doi').value = matchId.value;
      doLookup({ id: matchId }, m.source || 'Crossref title match');
    });
    ul.appendChild(li);
  }
  ul.hidden = false;
}

// ---------- The editable preview ----------

function containerField(item) {
  // Every type has an "archive" field, so only artworks use it as their "where".
  if (item.itemType === 'artwork') return ['archive', 'Museum / archive'];
  return CONTAINER_FIELDS.find(([f]) => f !== 'archive' && Object.prototype.hasOwnProperty.call(item, f)) || null;
}

function creatorsToText(creators) {
  return (creators || []).map((c) => (c.name != null && !c.lastName ? c.name : [c.lastName, c.firstName].filter(Boolean).join(', '))).join('\n');
}

function textToCreators(text, previous, creatorTypes) {
  const valid = new Set(creatorTypes || []);
  const primary = (creatorTypes || [])[0] || 'author';
  return text.split('\n').map((l) => l.trim()).filter(Boolean).map((line, i) => {
    const prevType = previous?.[i]?.creatorType;
    const creatorType = prevType && valid.has(prevType) ? prevType : primary;
    if (line.includes(',')) {
      const [lastName, ...rest] = line.split(',');
      return { creatorType, lastName: lastName.trim(), firstName: rest.join(',').trim() };
    }
    return { creatorType, name: line };
  });
}

/** Copy what the user typed in the form into an item. */
function applyForm(item, creatorTypes) {
  const out = JSON.parse(JSON.stringify(item));
  if ('title' in out) out.title = $('#f-title').value.trim();
  if ('date' in out) out.date = $('#f-date').value.trim();
  const cf = containerField(out);
  if (cf) out[cf[0]] = $('#f-container').value.trim();
  out.creators = textToCreators($('#f-creators').value, item.creators, creatorTypes);
  return out;
}

function fillForm(item) {
  $('#f-title').value = (item.title || '').replace(/<[^>]+>/g, '');
  $('#f-date').value = item.date || '';
  $('#f-creators').value = creatorsToText(item.creators);
  $('#f-creators').rows = Math.min(5, Math.max(2, (item.creators || []).length));
  const cf = containerField(item);
  $('#f-container-wrap').hidden = !cf;
  if (cf) {
    $('#f-container-name').textContent = cf[1];
    $('#f-container').value = item[cf[0]] || '';
  }
}

function renderOtherFields(item) {
  const skip = new Set(['itemType', 'title', 'creators', 'date', 'url', 'accessDate', 'tags', 'collections', 'relations', 'shortTitle', 'language']);
  const cf = containerField(item);
  if (cf) skip.add(cf[0]);
  const box = $('#other-fields');
  box.innerHTML = '';
  for (const [k, v] of Object.entries(item)) {
    if (skip.has(k) || typeof v !== 'string' || !v.trim()) continue;
    const label = FIELD_LABELS[k] || k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
    const value = v.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');
    const row = document.createElement('div');
    const b = document.createElement('b');
    b.textContent = `${label}: `;
    row.append(b, value.length > 110 ? value.slice(0, 110) + '…' : value);
    box.appendChild(row);
  }
}

function renderPreview(data, { keepForm = false } = {}) {
  const { item, itemType, duplicates, why } = data;
  const select = $('#item-type');
  if (![...select.options].some((o) => o.value === itemType)) select.add(new Option(itemType, itemType));
  select.value = itemType;
  $('#type-why').textContent = why ? `(${why})` : '';
  // Where each value came from (only for items built from the page itself).
  const src = data.sources || {};
  for (const k of ['title', 'creators', 'date', 'container']) {
    const el = $(`#src-${k}`);
    const v = data.id ? '' : src[k];
    el.textContent = v ? `· from ${v}` : (data.id ? '' : '· not found');
    el.className = `src${v ? '' : ' missing'}${WEAK_SOURCE.test(v || '') ? ' weak' : ''}`;
  }
  if (!keepForm) fillForm(item);
  else {
    // Keep what the user typed, but show the container box for the new type.
    const cf = containerField(item);
    $('#f-container-wrap').hidden = !cf;
    if (cf) $('#f-container-name').textContent = cf[1];
  }
  renderOtherFields(item);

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

  $('#use-page-data').hidden = !(pageRecord && data.id);
  const recLink = $('#record-link');
  recLink.hidden = !data.id;
  if (data.id) {
    recLink.href = recordUrl(data.id);
    recLink.title = `Open the ${ID_NAMES[data.id.kind] || 'record'} page in a new tab to check it`;
  }
  $('#ai-row').hidden = !(aiReady && data.aiContext);
  $('#ai-peek').hidden = !(aiReady && data.aiContext);
  if (data.aiContext) {
    $('#ai-excerpt').textContent = data.aiContext;
    const full = pageRecord?.rawTextLength;
    $('#ai-peek-summary').textContent = `What the AI sees: ${data.aiContext.length.toLocaleString()} characters` +
      (full ? ` (the page has ${full.toLocaleString()} characters of text)` : '');
  }
  if (!keepForm) {
    $('#ai-note').textContent = '';
    $('#ai-type').hidden = true;
  }

  // Only offer to attach the page link if it is not just the DOI link itself.
  const pageIsDoiLink = /^https?:\/\/(dx\.)?doi\.org\//i.test(target?.url || '');
  $('#attach-page').closest('label').hidden = !target?.url || pageIsDoiLink || target?.linkOnly || !data.id;
  $('#doi-preview').hidden = false;
  loadCollections();
}

// ---------- AI helper ----------

function markAi(key, quote) {
  const el = $(`#src-${key}`);
  el.textContent = '· AI suggestion, check it';
  el.className = 'src ai';
  el.title = `The AI quoted the page: "${quote}"`;
}

/** Fill empty or doubtful fields with AI answers that passed the quote check. */
async function fillWithAi() {
  if (!lookup?.aiContext) return;
  const btn = $('#ai-fill');
  const note = $('#ai-note');
  btn.disabled = true;
  note.className = 'hint';
  note.textContent = 'Asking the AI… (only a short excerpt of the page is sent)';
  const resp = await chrome.runtime.sendMessage({ type: 'aiFill', context: lookup.aiContext });
  btn.disabled = false;
  if (!resp?.ok) {
    note.className = 'hint error';
    note.textContent = resp?.error || 'The AI request failed.';
    return;
  }
  const { accepted, rejected, provider } = resp.data;
  const src = lookup.sources || {};
  const canFill = (key, inputSel) => !$(inputSel).value.trim() || !src[key] || WEAK_SOURCE.test(src[key]);
  const filled = [];
  if (accepted.title && canFill('title', '#f-title')) {
    $('#f-title').value = accepted.title.value;
    markAi('title', accepted.title.quote);
    filled.push('title');
  }
  if (accepted.creators && canFill('creators', '#f-creators')) {
    $('#f-creators').value = accepted.creators.map((c) => {
      if (c.role === 'organization') return c.name;
      const n = splitName(c.name);
      return n?.family ? `${n.family}, ${n.given}` : c.name;
    }).join('\n');
    $('#f-creators').rows = Math.min(5, Math.max(2, accepted.creators.length));
    markAi('creators', accepted.creators.map((c) => c.name).join(', '));
    filled.push('creators');
  }
  if (accepted.date && canFill('date', '#f-date')) {
    $('#f-date').value = accepted.date.value;
    markAi('date', accepted.date.quote);
    filled.push('date');
  }
  const where = accepted.container || accepted.publisher;
  if (where && !$('#f-container-wrap').hidden && canFill('container', '#f-container')) {
    $('#f-container').value = where.value;
    markAi('container', where.quote);
    filled.push($('#f-container-name').textContent.toLowerCase());
  }
  // A different item type is only suggested, never applied by itself.
  lookup.aiTypeSuggestion = accepted.itemType && accepted.itemType.value !== lookup.itemType ? accepted.itemType : null;
  renderTypeSuggestion(lookup.aiTypeSuggestion);
  const dropped = rejected.length ? ` ${rejected.length} answer(s) were dropped because their quote was not on the page.` : '';
  note.className = 'hint';
  note.textContent = filled.length
    ? `${provider} filled: ${filled.join(', ')}. Hover a purple label to see the quote.${dropped}`
    : `${provider} found nothing new for the empty or doubtful fields.${dropped}`;
  markDirty();
  await findOfficialRecord(accepted);
}

// Types that Crossref and Open Library do not hold.
const NO_OFFICIAL_SEARCH = new Set(['artwork', 'videoRecording', 'film', 'tvBroadcast', 'radioBroadcast', 'podcast', 'audioRecording', 'forumPost', 'interview', 'letter', 'map', 'computerProgram']);
const BOOK_TYPES = new Set(['book', 'bookSection']);

/**
 * After the AI step, use what we now know to look for an official record:
 * 1. IDs the AI found on the page (only if the record's title matches the form);
 * 2. otherwise a title search (Crossref; Open Library for books).
 * Results are offered as matches; nothing changes until you click one.
 */
async function findOfficialRecord(accepted) {
  if (!lookup || lookup.id) return; // already an official record
  const note = $('#ai-note');
  const base = note.textContent;
  const formTitle = $('#f-title').value.trim();
  const found = [];
  for (const id of (accepted.ids || []).slice(0, 2)) {
    note.textContent = `${base} Checking the ${ID_NAMES[id.kind]} the AI found…`;
    const resp = await chrome.runtime.sendMessage({ type: 'lookup', id, pageUrl: target?.url });
    if (!resp?.ok || resp.data.kind !== 'item') continue;
    const it = resp.data.item;
    const sim = titleSimilarity(it.title, formTitle);
    if (formTitle && sim < 0.75) continue; // an ID for another work (for example one the page cites)
    found.push({
      id, source: `${ID_NAMES[id.kind]} found by the AI on the page`,
      title: it.title || '', authors: (it.creators || []).map((c) => c.lastName || c.name).filter(Boolean),
      year: (it.date || '').slice(0, 4), container: it.publicationTitle || it.bookTitle || it.publisher || '',
      level: 'strong', sim, reasons: [`${ID_NAMES[id.kind]} on the page`, `title ${Math.round(sim * 100)}% same`]
    });
  }
  const type = $('#item-type').value;
  const suggested = lookup.aiTypeSuggestion?.value;
  if (!found.length && formTitle && !NO_OFFICIAL_SEARCH.has(type) && !NO_OFFICIAL_SEARCH.has(suggested)) {
    const authors = $('#f-creators').value.split('\n').map((l) => l.trim()).filter(Boolean);
    const meta = { title: formTitle, authors, year: ($('#f-date').value.match(/\b(1[5-9]\d\d|20\d\d)\b/) || [])[1] || '' };
    note.textContent = `${base} Looking for an official record…`;
    const searches = [chrome.runtime.sendMessage({ type: 'titleSearch', meta })];
    if (BOOK_TYPES.has(type) || BOOK_TYPES.has(suggested)) searches.push(chrome.runtime.sendMessage({ type: 'bookSearch', meta }));
    for (const r of await Promise.all(searches)) if (r?.ok) found.push(...r.data);
  }
  note.textContent = found.length
    ? `${base} Found ${found.length} possible official record${found.length === 1 ? '' : 's'}: see the list above the form.`
    : `${base} No official record was found, so the citation stays as built from the page.`;
  if (found.length) {
    renderMatches(found.slice(0, 5), 'Using the AI\'s details:', true, 'official records that may be this work. Click one to use its data instead:');
  }
  markDirty();
}

function renderTypeSuggestion(sugg) {
  const typeBox = $('#ai-type');
  typeBox.hidden = true;
  typeBox.replaceChildren();
  if (!sugg) return;
  const label = [...$('#item-type').options].find((o) => o.value === sugg.value)?.textContent || sugg.value;
  typeBox.append(`AI suggests the type "${label}" (${sugg.reason}). `);
  const use = document.createElement('button');
  use.type = 'button';
  use.className = 'linkish';
  use.textContent = 'Use it';
  use.addEventListener('click', () => {
    typeBox.hidden = true;
    if (lookup) lookup.aiTypeSuggestion = null;
    $('#item-type').value = sugg.value;
    changeType(sugg.value);
  });
  typeBox.append(use);
  typeBox.hidden = false;
}

// ---------- Drafts: keep unsaved work when the popup closes ----------
// Stored in chrome.storage.local (this computer only), one per page address.
// Deleted when you save, or after 3 days.

const DRAFT_DAYS = 3;
const MAX_DRAFTS = 40;
let dirty = false;

const draftKey = () => (target?.url ? `draft:${target.url}` : null);

function markDirty() {
  if (!lookup) return;
  dirty = true;
  saveDraft();
}

function saveDraft() {
  const key = draftKey();
  if (!key || !lookup || !dirty) return;
  const marks = {};
  for (const k of ['title', 'creators', 'date', 'container']) {
    const el = $(`#src-${k}`);
    marks[k] = { text: el.textContent, cls: el.className, tip: el.title };
  }
  const draft = {
    savedAt: Date.now(),
    lookup: { ...lookup, duplicates: (lookup.duplicates || []).map((d) => ({ key: d.key, data: { title: d.data?.title } })) },
    form: {
      title: $('#f-title').value, creators: $('#f-creators').value, date: $('#f-date').value,
      container: $('#f-container').value, tags: $('#tags').value, collection: $('#collection').value,
      attach: $('#attach-page').checked, query: $('#doi').value
    },
    marks,
    aiNote: { text: $('#ai-note').textContent, cls: $('#ai-note').className },
    hint: $('#doi-source').textContent,
    matches: currentMatches
  };
  chrome.storage.local.set({ [key]: draft }).catch(() => {});
}

async function loadDraft() {
  const key = draftKey();
  if (!key) return null;
  try {
    const draft = (await chrome.storage.local.get(key))[key];
    if (!draft?.lookup) return null;
    if (Date.now() - draft.savedAt > DRAFT_DAYS * 864e5) {
      await chrome.storage.local.remove(key);
      return null;
    }
    return draft;
  } catch {
    return null;
  }
}

async function clearDraft() {
  dirty = false;
  const key = draftKey();
  if (key) await chrome.storage.local.remove(key).catch(() => {});
}

/** Remove drafts older than 3 days, and the oldest ones if there are too many. */
async function cleanOldDrafts() {
  try {
    const all = await chrome.storage.local.get(null);
    const drafts = Object.entries(all).filter(([k]) => k.startsWith('draft:')).sort((a, b) => b[1].savedAt - a[1].savedAt);
    const old = drafts.filter(([, d], i) => i >= MAX_DRAFTS || Date.now() - d.savedAt > DRAFT_DAYS * 864e5).map(([k]) => k);
    if (old.length) await chrome.storage.local.remove(old);
  } catch { /* not important */ }
}

function timeAgo(ms) {
  const min = Math.round((Date.now() - ms) / 60000);
  if (min < 1) return 'less than a minute ago';
  if (min < 60) return `${min} minute${min === 1 ? '' : 's'} ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}

function restoreDraft(draft) {
  lookup = draft.lookup;
  dirty = true;
  renderPreview(lookup);
  const f = draft.form;
  $('#f-title').value = f.title;
  $('#f-creators').value = f.creators;
  $('#f-creators').rows = Math.min(5, Math.max(2, f.creators.split('\n').length));
  $('#f-date').value = f.date;
  $('#f-container').value = f.container;
  $('#tags').value = f.tags;
  $('#attach-page').checked = f.attach;
  $('#doi').value = f.query || '';
  for (const [k, m] of Object.entries(draft.marks || {})) {
    const el = $(`#src-${k}`);
    el.textContent = m.text;
    el.className = m.cls;
    el.title = m.tip || '';
  }
  $('#ai-note').textContent = draft.aiNote?.text || '';
  $('#ai-note').className = draft.aiNote?.cls || 'hint';
  renderTypeSuggestion(lookup.aiTypeSuggestion);
  if (draft.matches) renderMatches(draft.matches.matches, draft.matches.lead, true, draft.matches.heading);
  loadCollections().then(() => {
    if (f.collection !== undefined && [...$('#collection').options].some((o) => o.value === f.collection)) $('#collection').value = f.collection;
  });
  hint(`Restored your unsaved work from ${timeAgo(draft.savedAt)}.`);
  $('#start-over').hidden = false;
  // Read the page again quietly, so "Use this page's own data" and the AI excerpt size still work.
  scanTarget().then(() => {
    $('#use-page-data').hidden = !(pageRecord && lookup?.id);
  });
}

async function startOver() {
  await clearDraft();
  lookup = null;
  currentMatches = null;
  $('#record-link').hidden = true;
  $('#start-over').hidden = true;
  $('#doi-preview').hidden = true;
  $('#matches').hidden = true;
  $('#doi').value = '';
  $('#tags').value = '';
  renderTypeSuggestion(null);
  hint('Starting over…');
  autoDetect();
}

async function changeType(itemType) {
  if (!lookup) return;
  const typed = applyForm(lookup.item, lookup.creatorTypes);
  const resp = await chrome.runtime.sendMessage({ type: 'buildItem', csl: lookup.csl, itemType, opts: lookup.opts });
  if (!resp?.ok) {
    setStatus(resp?.error || 'Could not change the type', 'error');
    $('#item-type').value = lookup.itemType;
    return;
  }
  const { item, creatorTypes } = resp.data;
  // Keep the user's edits; map creators to the new type's main role.
  if ('title' in item) item.title = typed.title;
  if ('date' in item) item.date = typed.date;
  const oldCf = containerField(lookup.item);
  const newCf = containerField(item);
  if (newCf && oldCf) item[newCf[0]] = typed[oldCf[0]] || item[newCf[0]];
  item.creators = textToCreators($('#f-creators').value, [], creatorTypes);
  lookup = { ...lookup, item, itemType: resp.data.itemType, creatorTypes, why: 'you chose it' };
  renderPreview(lookup, { keepForm: true });
  if (newCf) $('#f-container').value = item[newCf[0]] || '';
  markDirty();
}

let collectionsPromise = null;
function loadCollections() {
  collectionsPromise ||= fetchCollections();
  return collectionsPromise;
}

async function fetchCollections() {
  collectionsLoaded = true;
  const resp = await chrome.runtime.sendMessage({ type: 'listCollections' });
  if (!resp?.ok) return;
  const select = $('#collection');
  for (const c of resp.data) select.add(new Option(c.path, c.key));
  try {
    const { lastCollection } = await chrome.storage.local.get('lastCollection');
    if (lastCollection && resp.data.some((c) => c.key === lastCollection)) select.value = lastCollection;
  } catch { /* no saved choice */ }
}

async function saveNewItem() {
  if (!lookup) return;
  const item = applyForm(lookup.item, lookup.creatorTypes);
  if ('title' in item && !item.title) {
    setStatus('Please enter a title.', 'error');
    $('#f-title').focus();
    return;
  }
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
    item,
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
    await clearDraft();
    setStatus(`Item saved, but the page link was not attached: ${resp.data.attachError}`, 'error');
    return;
  }
  await clearDraft();
  setStatus(`Saved "${(item.title || '').replace(/<[^>]+>/g, '')}"`, 'success');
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
  await clearDraft();
  setStatus(`Attached to "${item.data?.title || item.key}"`, 'success');
  setTimeout(() => window.close(), 1200);
}

init();
