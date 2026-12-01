import { searchItems, attachLink, getItemSchema, findDuplicates, createItem, listCollections } from './lib/zotero.js';
import { fetchCsl, enrichFromCrossref, zoteroTypeFor, cslToZotero } from './lib/doi.js';
import { identify, normalizeId, idToDoi } from './lib/ids.js';
import { fetchPubmed, convertPmcid, pmidForDoi, fetchIsbn, searchCrossrefByTitle } from './lib/sources.js';

const ID_NAMES = { doi: 'DOI', arxiv: 'arXiv ID', pmid: 'PubMed ID', pmcid: 'PMCID', isbn: 'ISBN' };

async function cslFromDoi(doi) {
  const { doi: found, csl } = await fetchCsl(doi);
  return { csl: await enrichFromCrossref(found, csl), doi: found };
}

/** PubMed record; if it lists a DOI with a good record, use that record and keep the PubMed IDs. */
async function cslFromPmid(pmid, pmcid) {
  const pm = await fetchPubmed(pmid);
  if (pmcid && !pm._pmcid) pm._pmcid = pmcid;
  if (pm.DOI) {
    try {
      const { csl } = await cslFromDoi(pm.DOI);
      return { csl: { ...csl, _pmid: pm._pmid, _pmcid: pm._pmcid }, from: 'DOI record + PubMed IDs' };
    } catch { /* use the PubMed record */ }
  }
  return { csl: pm, from: 'PubMed' };
}

/** Get CSL-JSON for any identifier, with backups. */
async function resolve(id) {
  switch (id.kind) {
    case 'doi':
    case 'arxiv': {
      const doi = idToDoi(id);
      try {
        const { csl } = await cslFromDoi(doi);
        return { csl, from: `DOI record (${csl.source || 'DataCite'})` };
      } catch (e) {
        if (id.kind !== 'doi') throw e;
        // Backup: the same DOI in PubMed.
        const pmid = await pmidForDoi(doi).catch(() => '');
        if (!pmid) throw e;
        const pm = await fetchPubmed(pmid);
        return { csl: pm, from: 'PubMed (the DOI record had no data)' };
      }
    }
    case 'pmid':
      return cslFromPmid(id.value);
    case 'pmcid': {
      const { pmid, doi } = await convertPmcid(id.value);
      if (pmid) return cslFromPmid(pmid, id.value);
      const { csl } = await cslFromDoi(doi);
      return { csl: { ...csl, _pmcid: id.value }, from: `DOI record (${csl.source || 'DataCite'})` };
    }
    case 'isbn': {
      const csl = await fetchIsbn(id.value);
      return { csl, from: csl.source };
    }
    default:
      throw new Error('Unknown identifier type');
  }
}

/**
 * Look up what the user typed (query) or what the page had (id).
 * Returns either { kind: 'item', … } or { kind: 'matches', matches } for a title search.
 */
async function lookup({ query, id, pageUrl }) {
  const ident = id ? normalizeId(id.kind, id.value) : identify(query);
  if (!ident) throw new Error('That does not look like a valid DOI, ISBN, PubMed ID, PMCID or arXiv ID.');
  if (ident.kind === 'title') {
    return { kind: 'matches', matches: await searchCrossrefByTitle({ title: ident.value }) };
  }
  const { csl, from } = await resolve(ident);
  let itemType = zoteroTypeFor(csl);
  let schema;
  try {
    schema = await getItemSchema(itemType);
  } catch {
    itemType = 'document';
    schema = await getItemSchema(itemType);
  }
  const item = cslToZotero(csl, schema.template, schema.creatorTypes, {
    doi: idToDoi(ident) || undefined,
    pageUrl
  });
  if (ident.kind === 'arxiv') {
    if ('archiveID' in item) item.archiveID = item.archiveID || `arXiv:${ident.value}`;
    else item.extra = [item.extra, `arXiv: ${ident.value}`].filter(Boolean).join('\n');
  }
  let duplicates = [];
  try {
    duplicates = await findDuplicates(item);
  } catch { /* duplicate check is best effort */ }
  return { kind: 'item', id: ident, idName: ID_NAMES[ident.kind], from, itemType, item, duplicates };
}

async function saveItem({ item, attach, collectionKey, tags }) {
  const toSave = { ...item };
  if (collectionKey) toSave.collections = [collectionKey];
  if (tags?.length) toSave.tags = [...(toSave.tags || []), ...tags.map((tag) => ({ tag }))];
  const key = await createItem(toSave);
  let attachError = null;
  if (attach?.url && key) {
    try {
      await attachLink(key, attach);
    } catch (e) {
      attachError = e?.message || String(e);
    }
  }
  return { key, attachError };
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: 'attach-link',
    title: 'Attach link to Zotero item…',
    contexts: ['link']
  });
  chrome.contextMenus.create({
    id: 'attach-page',
    title: 'Attach this page to Zotero item…',
    contexts: ['page']
  });
  chrome.contextMenus.create({
    id: 'attach-selection',
    title: 'Attach selection link to Zotero item…',
    contexts: ['selection']
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  let url, title, note, linkOnly = false;
  if (info.menuItemId === 'attach-link') {
    url = info.linkUrl;
    linkOnly = true;
    title = info.selectionText || info.linkUrl;
  } else if (info.menuItemId === 'attach-page') {
    url = info.pageUrl || tab?.url;
    title = tab?.title || url;
  } else if (info.menuItemId === 'attach-selection') {
    url = info.pageUrl || tab?.url;
    title = (info.selectionText || '').slice(0, 120) || tab?.title || url;
    note = info.selectionText || '';
  } else {
    return;
  }
  if (!url) return;
  await chrome.storage.session.set({ pendingLink: { url, title, note, tabId: tab?.id, linkOnly } });
  await chrome.windows.create({
    url: chrome.runtime.getURL('popup.html?mode=picker'),
    type: 'popup',
    width: 480,
    height: 600
  });
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    try {
      if (msg?.type === 'searchItems') {
        const data = await searchItems(msg.query || '');
        sendResponse({ ok: true, data });
      } else if (msg?.type === 'attachLink') {
        const data = await attachLink(msg.parentKey, msg.payload);
        sendResponse({ ok: true, data });
      } else if (msg?.type === 'lookup') {
        sendResponse({ ok: true, data: await lookup(msg) });
      } else if (msg?.type === 'titleSearch') {
        sendResponse({ ok: true, data: await searchCrossrefByTitle(msg.meta) });
      } else if (msg?.type === 'listCollections') {
        sendResponse({ ok: true, data: await listCollections() });
      } else if (msg?.type === 'saveItem') {
        sendResponse({ ok: true, data: await saveItem(msg) });
      } else {
        sendResponse({ ok: false, error: 'Unknown message type' });
      }
    } catch (e) {
      sendResponse({ ok: false, error: e?.message || String(e) });
    }
  })();
  return true;
});
