// Gestures from the phone, in the service worker.
//
// - Keeps the hidden (offscreen) page open while gestures are on. That page holds the connection.
// - Runs the command that the options page maps to each gesture.
// - Shows the result with the toolbar badge and a notification.
//
// Saved in chrome.storage.local: gestureEnabled, gestureRoom, gestureMap, gestureSeen, gestureTags.
// Saved in chrome.storage.session: gestureStatus (connection), gestureLast (last command).

import { commandFor, DEFAULT_GESTURES, SHORT_LABELS, COMMAND_IDS } from './commands.js';
import { autoSave } from '../auto-save.js';
import { addToShelf, getShelf, updateBook, removeBook, sameUrl } from '../shelf.js';
import { scanPage } from '../page.js';
import { identify, pickBestId } from '../ids.js';
import { scrapePage, recordToCsl } from '../scrape.js';
import { findPdfIds, titleOnPage, pdfToCsl } from '../pdf.js';
import { pageContext, pdfContext } from '../ai-verify.js';
import { searchCrossrefByTitle, searchOpenLibraryByTitle } from '../sources.js';
import { findDuplicates, libraryWebUrl, recentItems, searchItems } from '../zotero.js';
import { getAiSettings } from '../ai.js';
import { assist, aiStatus, htmlToText } from '../assist.js';

const OFFSCREEN_URL = 'offscreen.html';
const SHELF_URL = 'bookshelf.html';
const ICON = 'icons/icon128.png';

let api = null; // { lookup, pageItem, saveItem, aiFill } from background.js
const running = new Set(); // tab ids with an automatic save in progress
const notificationLinks = new Map(); // notification id -> URL to open on click

// The same rule as isValidRoom() in relay.js (the service worker does not load the relay).
const isValidRoom = (room) => typeof room === 'string' && /^[A-Za-z0-9]{8,32}$/.test(room);

export async function gestureSettings() {
  const s = await chrome.storage.local.get(['gestureEnabled', 'gestureRoom', 'gestureMap', 'gestureSeen', 'gestureTags', 'gestureMapFrom']);
  s.gestureEnabled = s.gestureEnabled !== false; // on unless turned off in the settings
  return s;
}

// ---------- the offscreen page ----------

let creating = null;

async function hasOffscreen() {
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)] });
  return contexts.length > 0;
}

/** Open the offscreen page if it is not open. It is also used to read PDFs. */
async function openOffscreen() {
  if (await hasOffscreen()) return;
  creating ||= chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ['WORKERS'],
    justification: 'Keeps the connection to the phone for gesture commands, and reads PDFs with pdf.js.'
  }).catch((e) => {
    if (!/single offscreen|already/i.test(e.message)) throw e;
  }).finally(() => {
    creating = null;
  });
  await creating;
}

/** Make the connection match the settings: open and connect, or close. */
export async function syncConnection() {
  const s = await gestureSettings();
  if (s.gestureEnabled && s.gestureRoom) {
    await openOffscreen();
    await chrome.runtime.sendMessage({ target: 'offscreen', type: 'connect', room: s.gestureRoom, info: await receiverInfo() }).catch(() => {});
  } else {
    await chrome.storage.session.set({ gestureStatus: { status: 'off', peers: [], at: Date.now() } });
    if (await hasOffscreen()) await chrome.offscreen.closeDocument().catch(() => {});
  }
}

async function setStatus(change) {
  const { gestureStatus } = await chrome.storage.session.get('gestureStatus');
  await chrome.storage.session.set({ gestureStatus: { ...(gestureStatus || {}), ...change, at: Date.now() } });
}

// ---------- feedback ----------

async function badge(tabId, text, color) {
  try {
    await chrome.action.setBadgeBackgroundColor({ tabId, color });
    await chrome.action.setBadgeText({ tabId, text });
  } catch { /* the tab is gone */ }
}

async function notify(title, message, link) {
  const id = `g${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
  if (link) notificationLinks.set(id, link);
  try {
    await chrome.notifications.create(id, { type: 'basic', iconUrl: ICON, title, message: message.slice(0, 400), priority: 1 });
  } catch (e) {
    console.warn('Notification failed', e);
  }
}

async function remember(gesture, command, result) {
  await chrome.storage.session.set({ gestureLast: { gesture, command, result, at: Date.now() } });
}

// Chrome stops an idle service worker after about 30 seconds. An extension API call resets
// the timer, so call one while a long save (AI, several lookups) runs.
async function keepAlive(work) {
  const timer = setInterval(() => chrome.runtime.getPlatformInfo(() => {}), 20000);
  try {
    return await work();
  } finally {
    clearInterval(timer);
  }
}

// ---------- commands ----------

/** The tab in front: the active tab of the last focused normal browser window. */
// The SharpAxe gesture pages (display, phone, help). A gesture never saves one of these.
const isGesturePage = (url) => /^https:\/\/jakeseegers\.github\.io\/SharpAxeMethod\//i.test(url || '');

async function frontTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true, windowType: 'normal' });
  if (tab) return tab;
  // The last focused window was not a normal one (a popup or an app window): use the last normal one.
  try {
    const win = await chrome.windows.getLastFocused({ windowTypes: ['normal'], populate: true });
    return win?.tabs?.find((t) => t.active) || null;
  } catch {
    return null;
  }
}

/** The page a gesture is for: the tab in front, or, if that is a SharpAxe page, the web page used last. */
async function activeTab() {
  const tab = await frontTab();
  if (!tab || !isGesturePage(tab.url)) return tab;
  const tabs = await chrome.tabs.query({ windowType: 'normal' });
  const pages = tabs.filter((t) => isWebPage(t.url) && !isGesturePage(t.url)).sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  return pages[0] || tab;
}

const isWebPage = (url) => /^(https?|file):/i.test(url || '');

async function readPdfInOffscreen(url) {
  await openOffscreen();
  const r = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'readPdf', url }).catch(() => null);
  return r?.ok ? r.data : null;
}

function scanDeps(tab) {
  const run = (func) => chrome.scripting.executeScript({ target: { tabId: tab.id }, func }).then((r) => r?.[0]?.result ?? null).catch(() => null);
  let pdfRead = null;
  return {
    async scan() {
      const [found, record] = await Promise.all([run(scanPage), run(scrapePage)]);
      const fromUrl = identify(tab.url);
      const id = pickBestId(found?.ids) || (fromUrl && fromUrl.kind !== 'title' ? { ...fromUrl, source: 'page URL' } : null);
      if (id) return { id, record };
      // A PDF tab (Chrome's viewer cannot be read, so record is null) or a PDF in the page.
      const isPdfTab = record?.contentType === 'application/pdf' || !record;
      const pdfUrl = isPdfTab ? tab.url : record?.embeddedPdf;
      if (pdfUrl && isWebPage(pdfUrl)) {
        const pdf = await readPdfInOffscreen(pdfUrl);
        if (pdf) {
          pdfRead = pdf;
          return { record: isPdfTab ? null : record, pdf: { ids: findPdfIds(pdf), ...pdfToCsl(pdf, pdfUrl), context: pdfContext(pdf, pdfUrl) } };
        }
      }
      return { record };
    },
    titleOnPage: (title) => (pdfRead ? titleOnPage(title, pdfRead) : true)
  };
}

async function aiReady() {
  const s = await getAiSettings();
  return s.aiProvider === 'claude' ? !!s.claudeApiKey : s.aiProvider === 'ollama' ? !!s.ollamaModel : false;
}

async function saveToZotero(tab, gesture) {
  if (running.has(tab.id)) {
    await notify('Already saving', 'A save of this page is still running.');
    return { ok: false, text: 'A save of this page is still running.' };
  }
  running.add(tab.id);
  await badge(tab.id, '…', '#2563eb');
  try {
    const { lastCollection, gestureTags } = await chrome.storage.local.get(['lastCollection', 'gestureTags']);
    const tags = String(gestureTags || '').split(',').map((t) => t.trim()).filter(Boolean);
    const result = await keepAlive(() => autoSave({ url: tab.url, title: tab.title }, {
      ...scanDeps(tab),
      lookup: api.lookup,
      pageItem: api.pageItem,
      recordToCsl,
      pageContext,
      aiReady,
      aiFill: api.aiFill,
      titleSearch: searchCrossrefByTitle,
      bookSearch: searchOpenLibraryByTitle,
      findDuplicates,
      save: api.saveItem,
      settings: { collectionKey: lastCollection || '', tags },
      progress: (text) => setStatus({ working: text })
    }));
    await setStatus({ working: null });
    const how = result.notes.length ? ` (${result.notes.join('; ')})` : '';
    if (result.status === 'saved') {
      await badge(tab.id, '✓', '#16a34a');
      let link = null;
      try {
        const lib = await libraryWebUrl();
        if (result.key && /\/library$/.test(lib)) link = lib.replace(/\/library$/, `/items/${result.key}`);
        else if (result.key && /\/items$/.test(lib)) link = `${lib}/${result.key}`;
        else link = lib;
      } catch { /* no link */ }
      await notify('Saved to Zotero', `"${result.title}"${how}`, link);
    } else if (result.status === 'duplicate') {
      await badge(tab.id, '=', '#ca8a04');
      await notify('Already in Zotero: not saved', `"${result.title}" seems to be in the library already: ${result.duplicates.slice(0, 2).join('; ')}`);
    } else {
      await badge(tab.id, '!', '#b00020');
      await notify('Not saved to Zotero', result.error + how);
    }
    await remember(gesture, 'save_zotero', result.status === 'failed' ? `failed: ${result.error}` : `${result.status}: ${result.title}`);
    setTimeout(() => badge(tab.id, '', '#2563eb'), 8000);
    if (result.status === 'saved') return { ok: true, text: `Saved to Zotero: "${result.title}"` };
    if (result.status === 'duplicate') return { ok: false, text: `Already in Zotero, not saved: "${result.title}"` };
    return { ok: false, text: `Not saved to Zotero: ${result.error}` };
  } finally {
    running.delete(tab.id);
  }
}

async function openOrFocus(url) {
  const base = url.split('#')[0];
  const tab = (await chrome.tabs.query({})).find((t) => (t.url || t.pendingUrl || '').startsWith(base));
  if (tab) {
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
    return tab;
  }
  return chrome.tabs.create({ url, active: true });
}

/** Run a command for a gesture. Also used by the "Try" buttons on the options page. */
export async function runCommand(command, gesture = '') {
  if (command === 'none') return { ok: true, text: '' };
  if (command === 'open_shelf') {
    await openOrFocus(chrome.runtime.getURL(SHELF_URL));
    await remember(gesture, command, 'opened the bookshelf');
    return { ok: true, text: 'Opened the bookshelf' };
  }
  if (command === 'open_zotero') {
    let url = 'https://www.zotero.org/mylibrary';
    try {
      url = await libraryWebUrl();
    } catch { /* not set up: the general address asks you to sign in */ }
    await openOrFocus(url);
    await remember(gesture, command, 'opened the Zotero web library');
    return { ok: true, text: 'Opened the Zotero web library' };
  }
  const tab = await activeTab();
  if (!tab || !isWebPage(tab.url)) {
    await notify('No web page', 'Open the web page in the front Chrome window, then do the gesture again.');
    await remember(gesture, command, 'failed: no web page in front');
    return { ok: false, text: 'No web page is in front in Chrome.' };
  }
  if (command === 'read_later') {
    const { existed, book } = await addToShelf(tab);
    await badge(tab.id, '★', '#7c3aed');
    setTimeout(() => badge(tab.id, '', '#2563eb'), 5000);
    await notify(existed ? 'Moved to the front of the shelf' : 'Added to the reading shelf', `"${book.title}"`, chrome.runtime.getURL(SHELF_URL));
    await remember(gesture, command, `added: ${book.title}`);
    return { ok: true, text: `${existed ? 'Moved to the front of the reading shelf' : 'Added to the reading shelf'}: "${book.title}"` };
  }
  if (command === 'mark_read') {
    const onShelf = (await getShelf()).some((b) => sameUrl(b.url, tab.url));
    if (!onShelf) await addToShelf(tab);
    await updateBook(tab.url, { read: true, readAt: Date.now() });
    await badge(tab.id, '✓', '#7c3aed');
    setTimeout(() => badge(tab.id, '', '#2563eb'), 5000);
    await remember(gesture, command, `read: ${tab.title}`);
    return { ok: true, text: `${onShelf ? 'Marked as read' : 'Added to the shelf as read'}: "${tab.title}"` };
  }
  if (command === 'save_zotero') return saveToZotero(tab, gesture);
  return { ok: true, text: '' };
}

// ---------- the bookshelf for the Sharp Axe page and the phone ----------

const strip = (s) => String(s || '').replace(/<[^>]*>/g, '').trim();

/** One Zotero item in the short form that the Sharp Axe pages show. */
function shortItem(it) {
  const d = it.data || {};
  const names = (d.creators || []).map((c) => c.lastName || c.name).filter(Boolean);
  return {
    key: it.key,
    title: strip(d.title) || strip(d.caseName) || strip(d.nameOfAct) || strip(d.subject) || '(no title)',
    authors: names.length > 2 ? `${names[0]} et al.` : names.join(' & '),
    year: (d.date || '').match(/\d{4}/)?.[0] || '',
    url: d.url || (d.DOI ? `https://doi.org/${d.DOI}` : ''),
    web: it.links?.alternate?.href || '',
    type: d.itemType || ''
  };
}

/** The reading shelf and the Zotero library (recent items, or a search). */
export async function shelfData(query = '') {
  query = String(query || '').slice(0, 200);
  const shelf = (await getShelf()).slice(0, 200).map(({ url, title, site, read, addedAt, readAt }) => ({ url, title, site, read: !!read, addedAt, readAt }));
  let items = [];
  let itemsError = '';
  try {
    const raw = query ? await searchItems(query) : await recentItems(30);
    items = raw.filter((it) => !['note', 'attachment', 'annotation'].includes(it.data?.itemType)).slice(0, 30).map(shortItem);
  } catch (e) {
    itemsError = e?.message || String(e);
  }
  // ai: the pages show the ✨ Claude buttons when an AI is set up in the settings.
  return { shelf, items, query, itemsError, at: Date.now(), ai: (await aiStatus()).ready };
}

/** Wait until a tab has loaded (or the time is up). */
function tabLoaded(tabId, ms = 30000) {
  return new Promise((resolve) => {
    const done = () => {
      chrome.tabs.onUpdated.removeListener(listen);
      clearTimeout(timeout);
      resolve();
    };
    const listen = (id, change) => id === tabId && change.status === 'complete' && done();
    const timeout = setTimeout(done, ms);
    chrome.tabs.onUpdated.addListener(listen);
    chrome.tabs.get(tabId).then((t) => t.status === 'complete' && done(), done);
  });
}

/** Save a shelf page to Zotero. The page opens in a background tab (it is closed after the save). */
async function saveUrlToZotero(url) {
  const open = (await chrome.tabs.query({})).find((t) => sameUrl(t.url, url));
  const tab = open || await chrome.tabs.create({ url, active: false });
  try {
    await tabLoaded(tab.id);
    return await saveToZotero(await chrome.tabs.get(tab.id), 'shelf');
  } finally {
    if (!open) chrome.tabs.remove(tab.id).catch(() => {});
  }
}

/** A change to the reading shelf from Sharp Axe or the phone. */
export async function shelfAction(url, op) {
  if (typeof url !== 'string' || !/^https?:\/\//.test(url)) return { ok: false, error: 'Not a web address' };
  if (op === 'read') await updateBook(url, { read: true, readAt: Date.now() });
  else if (op === 'unread') await updateBook(url, { read: false, readAt: null });
  else if (op === 'remove') await removeBook(url);
  else if (op === 'open_computer') await openOrFocus(url);
  else if (op === 'save_zotero') return saveUrlToZotero(url);
  else return { ok: false, error: 'Unknown action' };
  return { ok: true };
}

// ---------- AI helpers for Sharp Axe (Claude or Ollama, from the extension settings) ----------

const MAX_PAGE_TEXT = 15000;

/** The readable text of a page: from an open tab, a PDF, or the HTML. */
async function pageText(url) {
  const tab = (await chrome.tabs.query({})).find((t) => sameUrl(t.url, url));
  if (tab) {
    const r = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => document.body?.innerText || '' }).catch(() => null);
    const text = r?.[0]?.result;
    if (text && text.trim().length > 200) return text.slice(0, MAX_PAGE_TEXT);
  }
  const res = await fetch(url, { credentials: 'include' });
  if (!res.ok) throw new Error(`Could not read the page (error ${res.status}).`);
  if (/pdf/i.test(res.headers.get('content-type') || '') || /\.pdf($|\?)/i.test(url)) {
    const pdf = await readPdfInOffscreen(url);
    return (pdf?.pageTexts || []).join('\n').slice(0, MAX_PAGE_TEXT);
  }
  return htmlToText(await res.text()).slice(0, MAX_PAGE_TEXT);
}

/** Run an AI helper. Returns { ok, data, model, provider } or { ok: false, error }. */
export async function aiHelp(kind, input = {}) {
  try {
    return await keepAlive(async () => {
      let job = input;
      if (kind === 'summary') {
        if (typeof input.url !== 'string' || !/^https?:\/\//.test(input.url)) return { ok: false, error: 'This item has no web address to read.' };
        const text = await pageText(input.url);
        if (!text || text.trim().length < 100) return { ok: false, error: 'Could not read enough text on this page.' };
        job = { title: input.title || '', text };
      }
      const r = await assist(kind, job);
      return { ok: true, data: r.data, model: r.model, provider: r.provider };
    });
  } catch (e) {
    return { ok: false, error: e?.message || String(e) };
  }
}

/** A request from the phone (through the relay). The answer goes back the same way. */
async function onPhoneApp(m) {
  if (m?.type === 'ai' && m.kind === 'summary') {
    const r = await aiHelp('summary', m.input || {});
    await chrome.runtime.sendMessage({ target: 'offscreen', type: 'app', message: { type: 'ai_result', id: String(m.id || ''), ...r } }).catch(() => {});
    return;
  }
  let done = null;
  if (m?.type === 'shelf_action') done = await shelfAction(m.url, m.op);
  else if (m?.type !== 'shelf_get') return;
  const data = await shelfData(m.query);
  // A save to Zotero has a result to show on the phone.
  const extra = m.op === 'save_zotero' && done ? { message: done.text || done.error || '', ok: !!done.ok } : {};
  await chrome.runtime.sendMessage({ target: 'offscreen', type: 'app', message: { type: 'shelf', ...data, ...extra } }).catch(() => {});
}

/** Send the phone what happened with one gesture (it shows this under "Delivered"). */
async function tellPhone(event, result) {
  if (!event.id || !result?.text) return;
  await chrome.runtime.sendMessage({ target: 'offscreen', type: 'result', result: { id: event.id, ok: result.ok, text: result.text, name: RECEIVER_NAME } }).catch(() => {});
}

async function onGesture(event) {
  const s = await gestureSettings();
  if (!s.gestureEnabled) return;
  const seen = s.gestureSeen || {};
  if (!DEFAULT_GESTURES[event.gesture] && seen[event.gesture] !== (event.label || event.gesture)) {
    seen[event.gesture] = event.label || event.gesture;
    await chrome.storage.local.set({ gestureSeen: seen });
  }
  const command = commandFor(event.gesture, s.gestureMap);
  if (command === 'none') {
    await remember(event.gesture, command, 'no command for this gesture');
    // With the display page in the same room, the gesture is for the display page: say nothing.
    const { gestureStatus } = await chrome.storage.session.get('gestureStatus');
    if (!(gestureStatus?.peers || []).includes('display')) {
      await tellPhone(event, { ok: false, text: 'No command for this gesture. Choose one in the extension settings.' });
    }
    return;
  }
  if (command === 'save_zotero') await tellPhone(event, { ok: true, text: 'Saving this page to Zotero…' });
  const result = await runCommand(command, event.gesture);
  await tellPhone(event, result);
}

// ---------- what the phone sees ----------

export const RECEIVER_NAME = 'Zotero extension';

/** The extension's gesture list for the phone: { name, commands: [{ gesture, label, action }] }. */
export async function receiverInfo() {
  const s = await gestureSettings();
  // The display page lists every gesture (its own and the Zotero ones): one list on the phone.
  // Only the Zotero commands: the Sharp Axe page lists the whole list (the phone prefers its list).
  if (s.gestureMapFrom === 'display') {
    return { name: RECEIVER_NAME, commands: Object.entries(s.gestureMap || {}).filter(([, c]) => c !== 'none').map(([gesture, c]) => ({ gesture, label: (s.gestureSeen || {})[gesture] || DEFAULT_GESTURES[gesture] || gesture, action: 'Zotero: ' + (SHORT_LABELS[c] || c) })) };
  }
  const gestures = { ...DEFAULT_GESTURES, ...(s.gestureSeen || {}) };
  return {
    name: RECEIVER_NAME,
    commands: Object.entries(gestures).map(([gesture, label]) => ({ gesture, label, action: SHORT_LABELS[commandFor(gesture, s.gestureMap)] || '' }))
  };
}

async function sendInfo() {
  const s = await gestureSettings();
  if (!s.gestureEnabled) return;
  await chrome.runtime.sendMessage({ target: 'offscreen', type: 'info', info: await receiverInfo() }).catch(() => {});
}

/**
 * Handle a gesture message. Returns true if the message was a gesture message.
 * Messages: from the offscreen page (gesture:hello, gesture:event, gesture:status, gesture:peers)
 * and from the options page (gesture:try, gesture:reconnect).
 */
export function handleGestureMessage(msg, sendResponse) {
  if (!msg?.type?.startsWith('gesture:')) return false;
  (async () => {
    try {
      switch (msg.type) {
        case 'gesture:hello': {
          const s = await gestureSettings();
          sendResponse({ room: s.gestureEnabled && s.gestureRoom ? s.gestureRoom : null, info: await receiverInfo() });
          break;
        }
        case 'gesture:displayMap': {
          // Use the display page's choices: a gesture without a Zotero command there does nothing here.
          const s = await gestureSettings();
          const gestureMap = {};
          const seen = { ...(s.gestureSeen || {}) };
          for (const c of msg.commands || []) {
            gestureMap[c.gesture] = 'none';
            if (!DEFAULT_GESTURES[c.gesture]) seen[c.gesture] = c.label || c.gesture;
          }
          for (const [g, c] of Object.entries(msg.zotero || {})) gestureMap[g] = COMMAND_IDS.has(c) ? c : 'none';
          for (const g of Object.keys(DEFAULT_GESTURES)) gestureMap[g] ||= 'none';
          const same = s.gestureMapFrom === 'display' && JSON.stringify(s.gestureMap) === JSON.stringify(gestureMap);
          if (!same) await chrome.storage.local.set({ gestureMap, gestureSeen: seen, gestureMapFrom: 'display' });
          sendResponse({ ok: true });
          break;
        }
        case 'gesture:app':
          sendResponse({ ok: true });
          await onPhoneApp(msg.message);
          break;
        case 'gesture:event':
          sendResponse({ ok: true }); // answer at once; the command can take a while
          await onGesture(msg.event);
          break;
        case 'gesture:status':
          await setStatus({ status: msg.status, detail: msg.detail });
          sendResponse({ ok: true });
          break;
        case 'gesture:peers':
          await setStatus({ peers: msg.roles });
          sendResponse({ ok: true });
          break;
        case 'gesture:try':
          sendResponse({ ok: true, data: await runCommand(msg.command, 'test') });
          break;
        case 'gesture:reconnect':
          await syncConnection();
          await chrome.runtime.sendMessage({ target: 'offscreen', type: 'reconnect' }).catch(() => {});
          sendResponse({ ok: true });
          break;
        default:
          sendResponse({ ok: false, error: 'Unknown gesture message' });
      }
    } catch (e) {
      sendResponse({ ok: false, error: e?.message || String(e) });
    }
  })();
  return true;
}

// Sharp Axe pages (main page, display page) send the room, so the extension links by itself.
const SHARPAXE_ORIGIN = 'https://jakeseegers.github.io';

export async function onSharpAxeMessage(msg, sender) {
  if (sender?.origin !== SHARPAXE_ORIGIN && !String(sender?.url || '').startsWith(SHARPAXE_ORIGIN + '/')) return { ok: false, error: 'Not a Sharp Axe page' };
  if (msg?.type === 'sharpaxe:ai') return aiHelp(msg.kind, msg.input);
  if (msg?.type === 'sharpaxe:shelf') return { ok: true, data: await shelfData(msg.query) };
  if (msg?.type === 'sharpaxe:shelfAction') return shelfAction(msg.url, msg.op);
  if (msg?.type !== 'sharpaxe:link') return { ok: false, error: 'Unknown message' };
  if (!isValidRoom(msg.room)) return { ok: false, error: 'Not a room code' };
  const s = await gestureSettings();
  if (s.gestureRoom !== msg.room) await chrome.storage.local.set({ gestureRoom: msg.room, gestureLinkedAt: Date.now() });
  return { ok: true, version: chrome.runtime.getManifest().version, enabled: s.gestureEnabled, ai: await aiStatus() };
}

export function initGestures(backgroundApi) {
  api = backgroundApi;
  chrome.runtime.onMessageExternal.addListener((msg, sender, sendResponse) => {
    onSharpAxeMessage(msg, sender).then(sendResponse, (e) => sendResponse({ ok: false, error: e?.message || String(e) }));
    return true;
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.gestureEnabled || changes.gestureRoom)) syncConnection();
    else if (area === 'local' && (changes.gestureMap || changes.gestureSeen)) sendInfo();
  });
  chrome.notifications?.onClicked.addListener((id) => {
    const url = notificationLinks.get(id);
    if (url) openOrFocus(url);
    chrome.notifications.clear(id);
  });
  // A check every minute: the offscreen page should be open while gestures are on.
  chrome.alarms.create('gesture-check', { periodInMinutes: 1 });
  chrome.alarms.onAlarm.addListener((a) => a.name === 'gesture-check' && syncConnection());
  chrome.runtime.onStartup.addListener(syncConnection);
  syncConnection(); // each time the service worker starts
}
