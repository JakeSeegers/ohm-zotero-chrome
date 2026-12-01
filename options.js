async function load() {
  const cfg = await chrome.storage.sync.get(['apiKey', 'libraryType', 'libraryId']);
  document.getElementById('apiKey').value = cfg.apiKey || '';
  document.getElementById('libraryType').value = cfg.libraryType || 'user';
  document.getElementById('libraryId').value = cfg.libraryId || '';
  showSaved(cfg);
}

/** Show what the popup will use, so a passing test is never mistaken for saved settings. */
function showSaved(cfg) {
  const el = document.getElementById('saved-info');
  if (cfg.apiKey && cfg.libraryId) {
    el.textContent = `Saved in this copy of the extension: key ending …${cfg.apiKey.slice(-4)}, ${cfg.libraryType === 'group' ? 'group' : 'user'} library ${cfg.libraryId}.`;
  } else {
    el.textContent = 'Nothing is saved yet in this copy of the extension. (A copy loaded from a new folder starts with empty settings.)';
  }
}

async function storeConfig(cfg) {
  await chrome.storage.sync.set(cfg);
  showSaved(cfg);
}

function setStatus(text, kind) {
  const el = document.getElementById('status');
  el.textContent = text;
  el.className = 'status ' + (kind || '');
}

function readForm() {
  return {
    apiKey: document.getElementById('apiKey').value.trim(),
    libraryType: document.getElementById('libraryType').value,
    libraryId: document.getElementById('libraryId').value.trim()
  };
}

async function save() {
  let cfg = readForm();
  if (!cfg.apiKey) {
    setStatus('Paste your Zotero API key first.', 'error');
    return;
  }
  let found = false;
  if (!/^\d+$/.test(cfg.libraryId)) {
    // No library ID yet: ask Zotero for it instead of making you look it up.
    found = await findLibraries();
    if (!found) return; // findLibraries already shows what went wrong
    cfg = readForm();
  }
  await storeConfig(cfg);
  if (found === 'read') {
    setStatus('Saved, but this key is read only: you can search and attach links, but saving new items will fail. Edit the key on zotero.org and tick "Allow write access".', 'error');
    return;
  }
  setStatus(found
    ? `Saved. Your library was found from the key (${cfg.libraryType === 'group' ? 'group' : 'user'} ${cfg.libraryId}). To use another library, choose it above and click Save again.`
    : 'Saved.', 'success');
}

async function test() {
  const cfg = readForm();
  if (!cfg.apiKey || !cfg.libraryId) {
    setStatus('Fill in API key and library ID first.', 'error');
    return;
  }
  setStatus('Testing…');
  try {
    const url = `https://api.zotero.org/${cfg.libraryType}s/${cfg.libraryId}/items/top?limit=1&format=json`;
    const res = await fetch(url, {
      headers: {
        'Zotero-API-Key': cfg.apiKey,
        'Zotero-API-Version': '3'
      }
    });
    if (!res.ok) {
      setStatus(`Failed: ${res.status} ${res.statusText}`, 'error');
      return;
    }
    const total = res.headers.get('Total-Results');
    await storeConfig(cfg);
    setStatus(`Connection OK${total ? ` (library has ${total} top-level item${total === '1' ? '' : 's'})` : ''}. Settings saved.`, 'success');
  } catch (e) {
    setStatus('Failed: ' + (e?.message || e), 'error');
  }
}

// Ask Zotero which libraries this key can reach, and fill in the type and ID.
async function findLibraries() {
  const apiKey = document.getElementById('apiKey').value.trim();
  if (!apiKey) {
    setStatus('Paste your Zotero API key first.', 'error');
    return false;
  }
  setStatus('Asking Zotero about this key…');
  const headers = { 'Zotero-API-Key': apiKey, 'Zotero-API-Version': '3' };
  let key;
  try {
    const res = await fetch('https://api.zotero.org/keys/current', { headers });
    if (res.status === 403 || res.status === 404) {
      setStatus('Zotero did not accept this key. Check that you copied all of it (it is 24 letters and numbers).', 'error');
      return false;
    }
    if (!res.ok) throw new Error(`Zotero API ${res.status}`);
    key = await res.json();
  } catch (e) {
    setStatus('Could not reach Zotero: ' + (e?.message || e), 'error');
    return false;
  }
  const access = key.access || {};
  const libs = [];
  if (access.user?.library) {
    libs.push({ type: 'user', id: String(key.userID), name: `My library (${key.username || key.userID})`, write: Boolean(access.user.write) });
  }
  if (access.groups) {
    try {
      const res = await fetch(`https://api.zotero.org/users/${key.userID}/groups?format=json&limit=100`, { headers });
      if (res.ok) {
        for (const g of await res.json()) {
          const rights = access.groups[g.id] || access.groups.all || {};
          if (rights.library) libs.push({ type: 'group', id: String(g.id), name: `Group: ${g.data?.name || g.id}`, write: Boolean(rights.write) });
        }
      }
    } catch { /* groups are optional */ }
  }
  if (!libs.length) {
    setStatus('This key has no library access. Edit the key on zotero.org and tick "Allow library access".', 'error');
    return false;
  }
  const pick = document.getElementById('lib-pick');
  pick.replaceChildren();
  for (const l of libs) pick.add(new Option(`${l.name}${l.write ? '' : ' — read only, cannot save'}`, `${l.type}:${l.id}`));
  const current = `${document.getElementById('libraryType').value}:${document.getElementById('libraryId').value}`;
  const best = libs.find((l) => `${l.type}:${l.id}` === current) || libs.find((l) => l.write) || libs[0];
  pick.value = `${best.type}:${best.id}`;
  document.getElementById('lib-pick-label').hidden = false;
  applyPick();
  const writable = libs.filter((l) => l.write).length;
  setStatus(writable
    ? `Found ${libs.length} librar${libs.length === 1 ? 'y' : 'ies'}. Choose one, then click Save.`
    : 'This key is read only, so the extension cannot save items. Edit the key on zotero.org and tick "Allow write access".',
  writable ? 'success' : 'error');
  return writable > 0 ? 'write' : 'read';
}

function applyPick() {
  const [type, id] = document.getElementById('lib-pick').value.split(':');
  document.getElementById('libraryType').value = type;
  document.getElementById('libraryId').value = id;
}

document.getElementById('find-libs').addEventListener('click', findLibraries);
document.getElementById('lib-pick').addEventListener('change', applyPick);
document.getElementById('save').addEventListener('click', save);
document.getElementById('test').addEventListener('click', test);
load();

// ---------- AI helper settings (stored in chrome.storage.local: this computer only) ----------

import { KNOWN_CLAUDE_MODELS, estimateClickCost, DEFAULTS } from './lib/ai.js';

let claudeCaps = {}; // per-model options from "Load models from my account"

function costLabel(perClick) {
  if (perClick == null) return 'price unknown';
  if (perClick < 0.001) return 'under $0.001 per click';
  if (perClick < 0.01) return `about $${perClick.toFixed(3)} per click`;
  return `about $${perClick.toFixed(2)} per click`;
}

function fillClaudeModels(models, selected) {
  const select = document.getElementById('claudeModel');
  select.replaceChildren();
  models.forEach((m, i) => {
    const perClick = m.perClick !== undefined ? m.perClick : estimateClickCost(m.id);
    const tag = i === 0 && perClick != null ? ' (cheapest)' : '';
    select.add(new Option(`${m.name}: ${costLabel(perClick)}${tag}`, m.id));
  });
  if (selected && ![...select.options].some((o) => o.value === selected)) select.add(new Option(`${selected} (saved)`, selected));
  select.value = selected || models[0]?.id || '';
}

const $id = (x) => document.getElementById(x);

function aiStatus(text, kind) {
  const el = $id('ai-status');
  el.textContent = text;
  el.className = 'status ' + (kind || '');
}

function showAiBoxes() {
  const p = $id('aiProvider').value;
  $id('claude-box').hidden = p !== 'claude';
  $id('ollama-box').hidden = p !== 'ollama';
}

async function loadAi() {
  const s = await chrome.storage.local.get(['aiProvider', 'claudeApiKey', 'claudeModel', 'claudeModelList', 'claudeModelCaps', 'ollamaUrl', 'ollamaModel']);
  $id('aiProvider').value = s.aiProvider || 'off';
  $id('claudeApiKey').value = s.claudeApiKey || '';
  claudeCaps = s.claudeModelCaps || {};
  fillClaudeModels(s.claudeModelList?.length ? s.claudeModelList : KNOWN_CLAUDE_MODELS, s.claudeModel || DEFAULTS.claudeModel);
  $id('ollamaUrl').value = s.ollamaUrl || 'http://localhost:11434';
  if (s.ollamaModel) $id('ollamaModel').add(new Option(s.ollamaModel, s.ollamaModel, true, true));
  showAiBoxes();
}

async function saveAi() {
  await chrome.storage.local.set({
    aiProvider: $id('aiProvider').value,
    claudeApiKey: $id('claudeApiKey').value.trim(),
    claudeModel: $id('claudeModel').value || DEFAULTS.claudeModel,
    claudeModelCaps: claudeCaps,
    ollamaUrl: $id('ollamaUrl').value.trim() || 'http://localhost:11434',
    ollamaModel: $id('ollamaModel').value
  });
  aiStatus('AI settings saved.', 'success');
}

async function loadClaudeModels() {
  aiStatus('Asking Anthropic which models your key can use…');
  const resp = await chrome.runtime.sendMessage({ type: 'claudeModels', apiKey: $id('claudeApiKey').value.trim() });
  if (!resp?.ok) {
    aiStatus(resp?.error || 'Could not load the models.', 'error');
    return;
  }
  const usable = resp.data.filter((m) => m.structuredOutputs);
  claudeCaps = Object.fromEntries(resp.data.map((m) => [m.id, { effortLow: m.effortLow, structuredOutputs: m.structuredOutputs }]));
  const current = $id('claudeModel').value;
  fillClaudeModels(usable, usable.some((m) => m.id === current) ? current : usable[0]?.id);
  await chrome.storage.local.set({ claudeModelList: usable, claudeModelCaps: claudeCaps });
  aiStatus(`Your key can use ${usable.length} model(s) that work here. The cheapest is selected unless you chose another. Click Save AI settings.`, 'success');
}

async function findOllamaModels() {
  aiStatus('Asking Ollama for its models…');
  const resp = await chrome.runtime.sendMessage({ type: 'ollamaModels', url: $id('ollamaUrl').value.trim() });
  if (!resp?.ok) {
    aiStatus(resp?.error || 'Could not list models.', 'error');
    return;
  }
  const select = $id('ollamaModel');
  const current = select.value;
  select.innerHTML = '';
  if (!resp.data.length) select.add(new Option('(no models: run "ollama pull llama3.1")', ''));
  for (const name of resp.data) select.add(new Option(name, name, false, name === current));
  aiStatus(`Found ${resp.data.length} model(s). Choose one, then click Save AI settings.`, 'success');
}

const SAMPLE = `Page address: https://example.org/2024/03/03/garden
Tab title: Garden opens on Main Street - Example News
Main heading: Garden opens on Main Street
Start of the visible text:
Garden opens on Main Street
By Jane Doe
Published March 3, 2024
The new garden opened on Saturday.`;

async function testAi() {
  await saveAi();
  aiStatus('Sending a small test excerpt…');
  const resp = await chrome.runtime.sendMessage({ type: 'aiFill', context: SAMPLE });
  if (!resp?.ok) {
    aiStatus(resp.error || 'Test failed.', 'error');
    return;
  }
  const a = resp.data.accepted;
  const got = [a.title && `title "${a.title.value}"`, a.creators && `author ${a.creators.map((c) => c.name).join(', ')}`, a.date && `date ${a.date.value}`].filter(Boolean);
  aiStatus(`It works (${resp.data.provider}, ${resp.data.model}). Found: ${got.join('; ') || 'nothing'}.` +
    (resp.data.rejected.length ? ` ${resp.data.rejected.length} answer(s) failed the quote check.` : ''), got.length ? 'success' : 'error');
}

$id('aiProvider').addEventListener('change', showAiBoxes);
$id('ai-save').addEventListener('click', saveAi);
$id('ai-test').addEventListener('click', testAi);
$id('ollama-models').addEventListener('click', findOllamaModels);
$id('claude-models').addEventListener('click', loadClaudeModels);
loadAi();

// ---------- Back up / move settings (password-encrypted file) ----------

import { encryptSettings, decryptSettings, SYNC_KEYS, LOCAL_KEYS } from './lib/backup.js';

function backupStatus(text, kind) {
  const el = document.getElementById('backup-status');
  el.textContent = text;
  el.className = 'status ' + (kind || '');
}

async function exportSettings() {
  const password = document.getElementById('backup-password').value;
  const sync = await chrome.storage.sync.get(SYNC_KEYS);
  const local = await chrome.storage.local.get(LOCAL_KEYS);
  if (!sync.apiKey && !local.claudeApiKey) {
    backupStatus('Nothing to export yet: save your Zotero settings first.', 'error');
    return;
  }
  let text;
  try {
    text = await encryptSettings({ sync, local }, password);
  } catch (e) {
    backupStatus(e.message, 'error');
    return;
  }
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'zotero-attacher-settings.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  backupStatus('Exported: zotero-attacher-settings.json is in your Downloads folder. Remember the password.', 'success');
}

async function importSettings(file) {
  const password = document.getElementById('backup-password').value;
  if (!password) {
    backupStatus('Type the backup file\'s password first, then choose the file.', 'error');
    return;
  }
  let settings;
  try {
    settings = await decryptSettings(await file.text(), password);
  } catch (e) {
    backupStatus(e.message, 'error');
    return;
  }
  const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => obj?.[k] !== undefined).map((k) => [k, obj[k]]));
  await chrome.storage.sync.set(pick(settings.sync, SYNC_KEYS));
  await chrome.storage.local.set(pick(settings.local, LOCAL_KEYS));
  await load();
  await loadAi();
  backupStatus('Imported. Your Zotero and AI settings are saved in this copy of the extension.', 'success');
}

document.getElementById('export-settings').addEventListener('click', exportSettings);
document.getElementById('import-settings').addEventListener('click', () => {
  if (!document.getElementById('backup-password').value) {
    backupStatus('Type the backup file\'s password first, then choose the file.', 'error');
    return;
  }
  document.getElementById('import-file').click();
});
document.getElementById('import-file').addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (file) importSettings(file);
});
