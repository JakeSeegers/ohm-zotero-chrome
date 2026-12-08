// Options page: gestures from the phone. The extension is part of Sharp Axe: it links by itself
// when Sharp Axe is open in this Chrome, and Sharp Axe chooses what each gesture does.

import { COMMANDS, DEFAULT_GESTURES, commandFor } from './lib/gesture/commands.js';
import { statusText } from './lib/gesture/relay-status.js';

const $ = (id) => document.getElementById(id);
$('g-version').textContent = `(extension version ${chrome.runtime.getManifest().version})`;

function status(text, kind) {
  const el = $('g-status');
  el.textContent = text;
  el.className = text ? 'status ' + (kind || '') : '';
}

function setPill(el, state, text, title = '') {
  el.dataset.state = state;
  el.textContent = text;
  el.title = title;
}

async function settings() {
  const s = await chrome.storage.local.get(['gestureEnabled', 'gestureRoom', 'gestureMap', 'gestureSeen', 'gestureTags', 'gestureMapFrom']);
  s.gestureEnabled = s.gestureEnabled !== false;
  return s;
}

function renderMap(s) {
  const map = s.gestureMap || {};
  const gestures = { ...DEFAULT_GESTURES, ...(s.gestureSeen || {}) };
  const rows = Object.entries(gestures).map(([id, label]) => {
    const tr = document.createElement('tr');
    const name = document.createElement('td');
    name.textContent = label;
    const what = document.createElement('td');
    const c = s.gestureMapFrom === 'display' ? commandFor(id, map) : 'none';
    what.textContent = c === 'none' ? '—' : COMMANDS.find((x) => x.id === c)?.label || c;
    tr.append(name, what);
    return tr;
  });
  $('g-map').replaceChildren(...rows);
}

function renderStatus(s, st) {
  const linked = !!s.gestureRoom;
  setPill($('g-link'), linked ? 'ok' : 'warn', linked ? 'Linked with Sharp Axe' : 'Not linked yet', linked ? `Room ${s.gestureRoom}` : '');
  $('g-link-help').textContent = linked ? '' : 'Open Sharp Axe in this Chrome once. The extension then links by itself.';
  if (!s.gestureEnabled || !linked) {
    setPill($('g-relay'), 'idle', s.gestureEnabled ? 'Not connected' : 'Off');
    setPill($('g-phone'), 'idle', 'Phone: —');
    return;
  }
  const t = statusText(st?.status || 'connecting', st?.detail || {}, 'supabase');
  setPill($('g-relay'), t.state, t.text, t.title);
  const phones = (st?.peers || []).filter((r) => r === 'phone').length;
  setPill($('g-phone'), phones ? 'ok' : 'warn', phones ? 'Phone ✓' : 'Phone: not connected');
  $('g-last').textContent = st?.working ? `Working: ${st.working}` : '';
}

function renderLast(last) {
  if (!last || $('g-last').textContent.startsWith('Working')) return;
  $('g-last').textContent = `Last gesture (${new Date(last.at).toLocaleTimeString()}): ${last.gesture} → ${last.result}`;
}

async function render() {
  const s = await settings();
  $('g-enabled').checked = s.gestureEnabled;
  $('g-box').hidden = !s.gestureEnabled;
  $('g-tags').value = s.gestureTags || '';
  renderMap(s);
  const { gestureStatus, gestureLast } = await chrome.storage.session.get(['gestureStatus', 'gestureLast']);
  renderStatus(s, gestureStatus);
  renderLast(gestureLast);
}

$('g-enabled').addEventListener('change', async (e) => {
  await chrome.storage.local.set({ gestureEnabled: e.target.checked });
  status(e.target.checked ? 'Gestures are on.' : 'Gestures are off.', e.target.checked ? 'success' : '');
  render();
});

$('g-reconnect').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'gesture:reconnect' });
  status('Connecting again…', '');
});

$('g-tags').addEventListener('change', async () => {
  await chrome.storage.local.set({ gestureTags: $('g-tags').value.trim() });
  status('Tags saved.', 'success');
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && (changes.gestureStatus || changes.gestureLast)) render();
  if (area === 'local' && (changes.gestureSeen || changes.gestureRoom || changes.gestureMap || changes.gestureMapFrom || changes.gestureEnabled)) render();
});

render();
