import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addTo, sameUrl, siteName } from '../lib/shelf.js';
import { commandFor, DEFAULT_MAP, COMMAND_IDS } from '../lib/gesture/commands.js';

test('shelf: a new page goes to the front, unread', () => {
  const { list, existed } = addTo([], { url: 'https://www.example.org/a', title: 'A', favIconUrl: 'https://example.org/f.ico' }, 1000);
  assert.equal(existed, false);
  assert.deepEqual(list[0], { url: 'https://www.example.org/a', title: 'A', site: 'example.org', favIconUrl: 'https://example.org/f.ico', addedAt: 1000, read: false, readAt: null });
});

test('shelf: the same page again moves to the front, keeps its date, and is unread again', () => {
  let list = addTo([], { url: 'https://example.org/a', title: 'A' }, 1000).list;
  list = addTo(list, { url: 'https://example.org/b', title: 'B' }, 2000).list;
  list[1] = { ...list[1], read: true, readAt: 2500 };
  const r = addTo(list, { url: 'http://www.example.org/a/#top', title: 'A again' }, 3000);
  assert.equal(r.existed, true);
  assert.equal(r.list.length, 2);
  assert.equal(r.list[0].title, 'A again');
  assert.equal(r.list[0].addedAt, 1000);
  assert.equal(r.list[0].read, false);
});

test('shelf: a favicon that is not https is dropped', () => {
  const { list } = addTo([], { url: 'https://x.org', title: 'X', favIconUrl: 'data:image/png;base64,AAAA' });
  assert.equal(list[0].favIconUrl, '');
});

test('shelf: sameUrl and siteName', () => {
  assert.ok(sameUrl('https://www.a.org/x/', 'http://a.org/x#y'));
  assert.ok(!sameUrl('https://a.org/x', 'https://a.org/y'));
  assert.equal(siteName('not a url'), '');
});

test('commands: the default map, a saved map, and an unknown command', () => {
  assert.equal(commandFor('circle', null), DEFAULT_MAP.circle);
  assert.equal(commandFor('circle', { circle: 'open_shelf' }), 'open_shelf');
  assert.equal(commandFor('zigzag', {}), 'none');
  assert.equal(commandFor('circle', { circle: 'format_disk' }), 'none');
  for (const c of Object.values(DEFAULT_MAP)) assert.ok(COMMAND_IDS.has(c));
});
