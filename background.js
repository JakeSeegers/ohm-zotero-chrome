import { searchItems, attachLink, getItemSchema, findItemsByDoi, createItem } from './lib/zotero.js';
import { cleanDoi, fetchCsl, enrichFromCrossref, zoteroTypeFor, cslToZotero } from './lib/doi.js';

async function lookupDoi(rawDoi, pageUrl) {
  const doi = cleanDoi(rawDoi);
  if (!doi) throw new Error('That does not look like a DOI (it should start with "10.").');
  const { doi: foundDoi, csl: rawCsl } = await fetchCsl(doi);
  const csl = await enrichFromCrossref(foundDoi, rawCsl);
  let itemType = zoteroTypeFor(csl);
  let schema;
  try {
    schema = await getItemSchema(itemType);
  } catch {
    itemType = 'document';
    schema = await getItemSchema(itemType);
  }
  const item = cslToZotero(csl, schema.template, schema.creatorTypes, { doi: foundDoi, pageUrl });
  let duplicates = [];
  try {
    duplicates = await findItemsByDoi(foundDoi);
  } catch { /* duplicate check is best effort */ }
  return { doi: foundDoi, itemType, item, duplicates };
}

async function saveItem(item, attach) {
  const key = await createItem(item);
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
      } else if (msg?.type === 'lookupDoi') {
        const data = await lookupDoi(msg.doi, msg.pageUrl);
        sendResponse({ ok: true, data });
      } else if (msg?.type === 'saveItem') {
        const data = await saveItem(msg.item, msg.attach);
        sendResponse({ ok: true, data });
      } else {
        sendResponse({ ok: false, error: 'Unknown message type' });
      }
    } catch (e) {
      sendResponse({ ok: false, error: e?.message || String(e) });
    }
  })();
  return true;
});
