async function load() {
  const cfg = await chrome.storage.sync.get(['apiKey', 'libraryType', 'libraryId']);
  document.getElementById('apiKey').value = cfg.apiKey || '';
  document.getElementById('libraryType').value = cfg.libraryType || 'user';
  document.getElementById('libraryId').value = cfg.libraryId || '';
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
  const cfg = readForm();
  if (!/^\d+$/.test(cfg.libraryId)) {
    setStatus('Library ID must be numeric.', 'error');
    return;
  }
  await chrome.storage.sync.set(cfg);
  setStatus('Saved.', 'success');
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
    setStatus(`Connection OK${total ? ` (library has ${total} top-level item${total === '1' ? '' : 's'})` : ''}.`, 'success');
  } catch (e) {
    setStatus('Failed: ' + (e?.message || e), 'error');
  }
}

document.getElementById('save').addEventListener('click', save);
document.getElementById('test').addEventListener('click', test);
load();

// ---------- AI helper settings (stored in chrome.storage.local: this computer only) ----------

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
  const s = await chrome.storage.local.get(['aiProvider', 'claudeApiKey', 'claudeModel', 'ollamaUrl', 'ollamaModel']);
  $id('aiProvider').value = s.aiProvider || 'off';
  $id('claudeApiKey').value = s.claudeApiKey || '';
  $id('claudeModel').value = s.claudeModel || 'claude-opus-5-5';
  $id('ollamaUrl').value = s.ollamaUrl || 'http://localhost:11434';
  if (s.ollamaModel) $id('ollamaModel').add(new Option(s.ollamaModel, s.ollamaModel, true, true));
  showAiBoxes();
}

async function saveAi() {
  await chrome.storage.local.set({
    aiProvider: $id('aiProvider').value,
    claudeApiKey: $id('claudeApiKey').value.trim(),
    claudeModel: $id('claudeModel').value.trim() || 'claude-opus-5-5',
    ollamaUrl: $id('ollamaUrl').value.trim() || 'http://localhost:11434',
    ollamaModel: $id('ollamaModel').value
  });
  aiStatus('AI settings saved.', 'success');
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
loadAi();
