import { test } from 'node:test';
import assert from 'node:assert/strict';
import { htmlToText, Steps, Summary, ParsedTask } from '../lib/assist.js';

test('htmlToText keeps the text and drops scripts, styles and tags', () => {
  const html = '<html><head><style>p{color:red}</style><script>alert(1)</script></head><body><nav>Menu</nav><h1>Title</h1><p>One &amp; two.</p><p>Three<br>four</p></body></html>';
  assert.equal(htmlToText(html), 'Title\nOne & two.\nThree\nfour');
});

test('the AI answer shapes accept good data and refuse bad data', () => {
  assert.ok(Steps.safeParse({ steps: [{ text: 'Open the file', minutes: 5 }] }).success);
  assert.ok(!Steps.safeParse({ steps: [{ text: 'Open the file' }] }).success);
  assert.ok(Summary.safeParse({ summary: 'S', points: ['a'], tasks: [] }).success);
  assert.ok(ParsedTask.safeParse({ text: 'Dentist', due_date: '2026-12-15', due_time: null, importance: 6, minutes: null, tags: [] }).success);
});
