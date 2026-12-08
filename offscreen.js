// The hidden (offscreen) page. It keeps the connection to the phone, because the service worker
// stops when it is idle. It sends each gesture to the service worker, which runs the command.
// It also reads PDFs with pdf.js for the automatic save.
//
// An offscreen page can use only chrome.runtime, so the service worker gives it the room code.

import { connectRelay } from './lib/gesture/relay.js';
import { fetchPdfBytes, readPdf } from './lib/pdf.js';

let relay = null;
let room = null;
let info = null; // the gesture list for the phone (from the service worker)
let phones = 0;

const announce = () => info && relay?.sendInfo(info);

const toWorker = (msg) => chrome.runtime.sendMessage(msg).catch(() => {});

async function connect(newRoom, newInfo) {
  if (newInfo) info = newInfo;
  if (relay && room === newRoom) return announce();
  relay?.close();
  relay = null;
  room = newRoom;
  if (!room) return;
  try {
    relay = await connectRelay({
      room,
      role: 'display', // the phone looks for a "display" in the room
      name: 'Zotero extension', // the phone shows "Connected to Zotero extension"
      onGesture: (event) => toWorker({ type: 'gesture:event', event }),
      // Requests from the phone: the bookshelf (the worker answers with relay.sendApp).
      onApp: (message) => toWorker({ type: 'gesture:app', message }),
      // The display page's gesture map: it chooses the Zotero commands for the whole system.
      onInfo: (i) => ['Sharp Axe', 'Display page'].includes(i.name) && toWorker({ type: 'gesture:displayMap', zotero: i.zotero || {}, commands: i.commands }),
      onStatus: (status, detail) => {
        toWorker({ type: 'gesture:status', status, detail: detail || null });
        if (status === 'connected') announce();
      },
      onPeers: (roles) => {
        toWorker({ type: 'gesture:peers', roles });
        const n = roles.filter((r) => r === 'phone').length;
        if (n > phones) announce(); // a phone joined: send it the gesture list
        phones = n;
      }
    });
  } catch (e) {
    toWorker({ type: 'gesture:status', status: 'reconnecting', detail: { attempt: 1, waitMs: 0, message: e.message } });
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

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== 'offscreen') return false;
  if (msg.type === 'connect') {
    connect(msg.room, msg.info).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg.type === 'info') {
    info = msg.info;
    announce();
    sendResponse({ ok: true });
    return false;
  }
  if (msg.type === 'result') {
    relay?.sendResult(msg.result);
    sendResponse({ ok: true });
    return false;
  }
  if (msg.type === 'app') {
    relay?.sendApp(msg.message);
    sendResponse({ ok: true });
    return false;
  }
  if (msg.type === 'reconnect') {
    relay?.reconnect();
    sendResponse({ ok: true });
    return false;
  }
  if (msg.type === 'readPdf') {
    (async () => {
      try {
        const bytes = await fetchPdfBytes(msg.url);
        if (!bytes) return sendResponse({ ok: true, data: null });
        const pdf = await readPdf(await loadPdfjs(), bytes);
        sendResponse({ ok: true, data: JSON.parse(JSON.stringify(pdf)) });
      } catch (e) {
        sendResponse({ ok: false, error: e?.message || String(e) });
      }
    })();
    return true;
  }
  return false;
});

// Ask the service worker for the room when this page starts.
toWorker({ type: 'gesture:hello' }).then((r) => r?.room && connect(r.room, r.info));
