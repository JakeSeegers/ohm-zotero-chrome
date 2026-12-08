// Options page: gestures from the phone (pairing, connection status, gesture -> command map).

import qrcode from './lib/vendor/qrcode.mjs';
import { COMMANDS, DEFAULT_GESTURES, DEFAULT_MAP, PHONE_PAGE, commandFor } from './lib/gesture/commands.js';
import { statusText } from './lib/gesture/relay-status.js';
import { isValidRoom } from './lib/gesture/relay.js';

const $ = (id) => document.getElementById(id);
const ALL_SITES = { origins: ['<all_urls>'] };
$('g-version').textContent = `(extension version ${chrome.runtime.getManifest().version})`;

function status(text, kind) {
  const el = $('g-status');
  el.textContent = text;
  el.className = text ? 'status ' + (kind || '') : '';
}

const phoneUrl = (room) => `${PHONE_PAGE}?room=${encodeURIComponent(room)}`;

function makeRoomCode(length = 10) {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  let out = '';
  while (out.length < length) {
    const b = crypto.getRandomValues(new Uint8Array(1))[0];
    if (b < 256 - (256 % alphabet.length)) out += alphabet[b % alphabet.length];
  }
  return out;
}

async function settings() {
  const s = await chrome.storage.local.get(['gestureEnabled', 'gestureRoom', 'gestureMap', 'gestureSeen', 'gestureTags', 'gestureMapFrom']);
  if (!s.gestureRoom) {
    s.gestureRoom = makeRoomCode();
    await chrome.storage.local.set({ gestureRoom: s.gestureRoom });
  }
  return s;
}

function renderPairing(room) {
  $('g-room').textContent = room;
  const qr = qrcode(0, 'M');
  qr.addData(phoneUrl(room));
  qr.make();
  $('g-qr').innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
}

function renderMap(s) {
  const map = { ...DEFAULT_MAP, ...(s.gestureMap || {}) };
  const gestures = { ...DEFAULT_GESTURES, ...(s.gestureSeen || {}) };
  const body = $('g-map');
  body.replaceChildren();
  for (const [id, label] of Object.entries(gestures)) {
    const tr = document.createElement('tr');
    const name = document.createElement('td');
    name.textContent = label;
    const pick = document.createElement('td');
    const select = document.createElement('select');
    for (const c of COMMANDS) select.add(new Option(c.label, c.id));
    select.value = commandFor(id, map);
    select.disabled = s.gestureMapFrom === 'display'; // chosen on the display page
    select.addEventListener('change', async () => {
      const cur = (await chrome.storage.local.get('gestureMap')).gestureMap || {};
      await chrome.storage.local.set({ gestureMap: { ...DEFAULT_MAP, ...cur, [id]: select.value } });
      status(`${label}: ${COMMANDS.find((c) => c.id === select.value).label}.`, 'success');
    });
    const tryBtn = document.createElement('button');
    tryBtn.type = 'button';
    tryBtn.className = 'secondary';
    tryBtn.textContent = 'Try';
    tryBtn.title = 'Run this command now';
    // Page commands act on the tab in front, which is this options page while you click here.
    const showTry = () => (tryBtn.hidden = ['none', 'save_zotero', 'read_later'].includes(select.value));
    select.addEventListener('change', showTry);
    showTry();
    tryBtn.addEventListener('click', async () => {
      const r = await chrome.runtime.sendMessage({ type: 'gesture:try', command: select.value });
      status(r?.ok ? (r.data?.text || 'Done.') : r?.error || 'Failed.', r?.ok && r.data?.ok !== false ? 'success' : 'error');
    });
    pick.append(select);
    const btnCell = document.createElement('td');
    btnCell.append(tryBtn);
    tr.append(name, pick, btnCell);
    body.append(tr);
  }
}

function setPill(el, state, text, title = '') {
  el.dataset.state = state;
  el.textContent = text;
  el.title = title;
}

function renderStatus(st, enabled) {
  if (!enabled) {
    setPill($('g-relay'), 'idle', 'Off');
    setPill($('g-phone'), 'idle', 'Phone: —');
    return;
  }
  const t = statusText(st?.status || 'connecting', st?.detail || {}, 'supabase');
  setPill($('g-relay'), t.state, t.text, t.title);
  const phones = (st?.peers || []).filter((r) => r === 'phone').length;
  setPill($('g-phone'), phones ? 'ok' : 'warn', phones ? 'Phone connected' : 'Phone: not connected');
  $('g-last').textContent = st?.working ? `Working: ${st.working}` : '';
}

function renderLast(last) {
  if (!last || $('g-last').textContent.startsWith('Working')) return;
  $('g-last').textContent = `Last gesture (${new Date(last.at).toLocaleTimeString()}): ${last.gesture} → ${last.result}`;
}

async function render() {
  const s = await settings();
  $('g-enabled').checked = !!s.gestureEnabled;
  $('g-box').hidden = !s.gestureEnabled;
  $('g-tags').value = s.gestureTags || '';
  renderPairing(s.gestureRoom);
  renderMap(s);
  $('g-map-from').hidden = s.gestureMapFrom !== 'display';
  const { gestureStatus, gestureLast } = await chrome.storage.session.get(['gestureStatus', 'gestureLast']);
  renderStatus(gestureStatus, s.gestureEnabled);
  renderLast(gestureLast);
}

$('g-enabled').addEventListener('change', async (e) => {
  if (e.target.checked) {
    // Must run in the click: Chrome shows its permission question.
    const granted = await chrome.permissions.request(ALL_SITES).catch(() => false);
    if (!granted) {
      e.target.checked = false;
      status('Gestures need permission to read the open page without a click. Chrome did not give it.', 'error');
      return;
    }
    await chrome.storage.local.set({ gestureEnabled: true });
    status('Gestures are on. Scan the QR code with your phone.', 'success');
  } else {
    await chrome.storage.local.set({ gestureEnabled: false });
    status('Gestures are off.', '');
  }
  render();
});

$('g-new-room').addEventListener('click', async () => {
  if (!confirm('Make a new room code? The phone must then scan the new QR code.')) return;
  await chrome.storage.local.set({ gestureRoom: makeRoomCode(), gestureMapFrom: '' }); // own room: own choices again
  render();
});

$('g-join').addEventListener('click', async () => {
  // Accept the code, or a whole phone link that has ?room=CODE in it.
  const raw = $('g-join-code').value.trim();
  const code = (raw.match(/[?&]room=([^&#\s]+)/) || [])[1] ? decodeURIComponent(raw.match(/[?&]room=([^&#\s]+)/)[1]) : raw;
  if (!isValidRoom(code)) {
    status('That is not a room code. Copy the code that the display page shows under its QR code.', 'error');
    return;
  }
  await chrome.storage.local.set({ gestureRoom: code });
  $('g-join-code').value = '';
  status('Joined the room ' + code + '. The phone now reaches the display page and this extension together.', 'success');
});

$('g-copy').addEventListener('click', async () => {
  const { gestureRoom } = await chrome.storage.local.get('gestureRoom');
  await navigator.clipboard.writeText(phoneUrl(gestureRoom));
  status('Phone link copied.', 'success');
});

$('g-reconnect').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'gesture:reconnect' });
  status('Connecting again…', '');
});

$('g-tags').addEventListener('change', async () => {
  await chrome.storage.local.set({ gestureTags: $('g-tags').value.trim() });
  status('Tags saved.', 'success');
});

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area === 'session' && (changes.gestureStatus || changes.gestureLast)) {
    const { gestureStatus, gestureLast } = await chrome.storage.session.get(['gestureStatus', 'gestureLast']);
    const { gestureEnabled } = await chrome.storage.local.get('gestureEnabled');
    renderStatus(gestureStatus, gestureEnabled);
    renderLast(gestureLast);
  }
  if (area === 'local' && (changes.gestureSeen || changes.gestureRoom || changes.gestureMap || changes.gestureMapFrom)) render();
});

// If the permission was removed in Chrome's settings, turn gestures off.
chrome.permissions.contains(ALL_SITES).then(async (has) => {
  const { gestureEnabled } = await chrome.storage.local.get('gestureEnabled');
  if (gestureEnabled && !has) {
    await chrome.storage.local.set({ gestureEnabled: false });
    status('Gestures were turned off: the permission to read pages was removed. Turn them on again to give it.', 'error');
  }
  render();
});
