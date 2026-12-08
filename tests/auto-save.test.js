// Tests for the automatic (gesture) save. Run: npm test

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoSave, applyAi } from '../lib/auto-save.js';

const target = { url: 'https://example.org/2024/garden', title: 'Garden opens - Example News' };

// A fake world: every network step is a function we control and record.
function world(over = {}) {
  const calls = [];
  const log = (name, v) => (calls.push(name), v);
  const pageItemData = () => ({
    kind: 'item', id: null, from: "this page's own data", itemType: 'webpage', creatorTypes: ['author', 'contributor'],
    item: { itemType: 'webpage', title: 'Garden opens', creators: [], date: '', websiteTitle: '', url: target.url },
    duplicates: []
  });
  const officialData = (title = 'The Garden Study') => ({
    kind: 'item', id: { kind: 'doi', value: '10.1/abc' }, from: 'DOI record (Crossref)', itemType: 'journalArticle',
    item: { itemType: 'journalArticle', title, creators: [{ creatorType: 'author', lastName: 'Doe', firstName: 'Jane' }], DOI: '10.1/abc' },
    duplicates: []
  });
  const deps = {
    scan: async () => log('scan', { record: { url: target.url } }),
    lookup: async ({ id }) => log(`lookup:${id.value}`, officialData()),
    pageItem: async () => log('pageItem', pageItemData()),
    recordToCsl: () => ({ csl: {}, itemType: 'webpage', sources: { title: 'tab title', date: '' } }),
    pageContext: () => 'Page address: https://example.org/2024/garden',
    aiReady: async () => true,
    aiFill: async () => log('aiFill', {
      provider: 'Claude',
      accepted: { title: { value: 'Garden opens on Main Street', quote: 'Garden opens on Main Street' }, creators: [{ name: 'Jane Doe', role: 'author' }], date: { value: '2024-03-03' }, publisher: { value: 'Example News' } },
      rejected: [{ field: 'x' }]
    }),
    titleSearch: async () => log('titleSearch', []),
    bookSearch: async () => log('bookSearch', []),
    findDuplicates: async () => log('findDuplicates', []),
    save: async (args) => log('save', ((world.saved = args), { key: 'NEWKEY1' })),
    settings: { collectionKey: 'COLL1', tags: ['gesture'] },
    ...over
  };
  return { deps, calls, officialData };
}

test('an ID on the page: official record, no AI, saved with the page link attached', async () => {
  const { deps, calls } = world({ scan: async () => ({ id: { kind: 'doi', value: '10.1/abc', source: 'meta tag' } }) });
  const r = await autoSave(target, deps);
  assert.equal(r.status, 'saved');
  assert.equal(r.title, 'The Garden Study');
  assert.ok(!calls.includes('aiFill'));
  assert.deepEqual(world.saved.attach, { url: target.url, title: target.title });
  assert.equal(world.saved.collectionKey, 'COLL1');
  assert.deepEqual(world.saved.tags, ['gesture']);
});

test('no ID: page data, then the AI fills weak fields, then save (no page link: the item is the page)', async () => {
  const { deps, calls } = world();
  const r = await autoSave(target, deps);
  assert.equal(r.status, 'saved');
  assert.deepEqual(calls.slice(0, 3), ['scan', 'pageItem', 'aiFill']);
  const it = world.saved.item;
  assert.equal(it.title, 'Garden opens on Main Street'); // the title came from the tab title: weak, so replaced
  assert.equal(it.date, '2024-03-03');
  assert.equal(it.websiteTitle, 'Example News');
  assert.deepEqual(it.creators, [{ creatorType: 'author', lastName: 'Doe', firstName: 'Jane' }]);
  assert.equal(world.saved.attach, null);
  assert.ok(r.notes.some((n) => /Claude filled title, creators, date, website/.test(n)));
  assert.ok(r.notes.some((n) => /1 AI answer/.test(n)));
});

test('a strong title match replaces the page data with the official record', async () => {
  const { deps } = world({
    aiFill: async () => ({ provider: 'Claude', accepted: { title: { value: 'The Garden Study' } }, rejected: [] }),
    titleSearch: async () => [{ doi: '10.1/abc', level: 'strong', reasons: ['title 100% same'] }]
  });
  const r = await autoSave(target, deps);
  assert.equal(r.status, 'saved');
  assert.equal(world.saved.item.itemType, 'journalArticle');
  assert.ok(world.saved.attach); // official record: attach the page
  assert.ok(r.notes.some((n) => /strong Crossref match/.test(n)));
});

test('a possible match is not used', async () => {
  const { deps } = world({ titleSearch: async () => [{ doi: '10.1/abc', level: 'possible', reasons: [] }] });
  await autoSave(target, deps);
  assert.equal(world.saved.item.itemType, 'webpage');
});

test('a strong match with another title is not used', async () => {
  const { deps } = world({
    aiFill: async () => ({ provider: 'Claude', accepted: {}, rejected: [] }),
    titleSearch: async () => [{ doi: '10.1/abc', level: 'strong', reasons: [] }]
  });
  await autoSave(target, deps); // the page title "Garden opens" is not "The Garden Study"
  assert.equal(world.saved.item.itemType, 'webpage');
});

test('an item that is already in the library is not saved', async () => {
  const { deps, calls } = world({ findDuplicates: async () => [{ key: 'OLD1', data: { title: 'Garden opens on Main Street' } }] });
  const r = await autoSave(target, deps);
  assert.equal(r.status, 'duplicate');
  assert.deepEqual(r.duplicates, ['Garden opens on Main Street']);
  assert.ok(!calls.includes('save'));
});

test('with the AI off, the page data is saved as it is', async () => {
  const { deps, calls } = world({ aiReady: async () => false });
  const r = await autoSave(target, deps);
  assert.equal(r.status, 'saved');
  assert.ok(!calls.includes('aiFill'));
  assert.equal(world.saved.item.title, 'Garden opens');
});

test('an AI error does not stop the save', async () => {
  const { deps } = world({ aiFill: async () => { throw new Error('no credit'); } });
  const r = await autoSave(target, deps);
  assert.equal(r.status, 'saved');
  assert.ok(r.notes.some((n) => /AI step failed: no credit/.test(n)));
});

test('a page that cannot be read and has no ID fails with a clear message', async () => {
  const { deps } = world({ scan: async () => ({ record: null }) });
  const r = await autoSave(target, deps);
  assert.equal(r.status, 'failed');
  assert.match(r.error, /cannot be read/);
});

test('a chrome:// page is refused', async () => {
  const { deps } = world();
  const r = await autoSave({ url: 'chrome://extensions/' }, deps);
  assert.equal(r.status, 'failed');
});

test('a PDF: an ID from the text is used only if its title is on page 1', async () => {
  const pdf = { ids: [{ kind: 'doi', value: '10.9/cited', source: 'the PDF text', check: true }], csl: {}, itemType: 'report', sources: {}, context: 'PDF address: x' };
  const { deps, calls } = world({
    scan: async () => ({ pdf }),
    titleOnPage: () => false,
    aiReady: async () => false
  });
  const r = await autoSave(target, deps);
  assert.equal(r.status, 'saved');
  assert.ok(calls.includes('lookup:10.9/cited'));
  assert.equal(world.saved.item.itemType, 'webpage'); // built from the PDF, not the cited work
});

test('applyAi keeps a field that came from a good source', () => {
  const item = { itemType: 'webpage', title: 'Real title', date: '2020', creators: [], websiteTitle: '' };
  const filled = applyAi(item, { title: { value: 'AI title' }, date: { value: '2021' } }, { title: 'meta tag "citation_title"', date: 'JSON-LD' }, ['author']);
  assert.deepEqual(filled, []);
  assert.equal(item.title, 'Real title');
  assert.equal(item.date, '2020');
});

test('applyAi: an organization stays one name', () => {
  const item = { itemType: 'report', title: 'x', creators: [] };
  applyAi(item, { creators: [{ name: 'World Health Organization', role: 'organization' }] }, {}, ['author']);
  assert.deepEqual(item.creators, [{ creatorType: 'author', name: 'World Health Organization' }]);
});
