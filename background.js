import { searchItems, attachLink } from './lib/zotero.js';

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
  let url, title, note;
  if (info.menuItemId === 'attach-link') {
    url = info.linkUrl;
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
  await chrome.storage.session.set({ pendingLink: { url, title, note } });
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
      } else {
        sendResponse({ ok: false, error: 'Unknown message type' });
      }
    } catch (e) {
      sendResponse({ ok: false, error: e?.message || String(e) });
    }
  })();
  return true;
});
