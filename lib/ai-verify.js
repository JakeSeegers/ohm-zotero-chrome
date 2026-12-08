// Checks for AI answers, and the small page excerpt we send to the AI.
// Rule: an AI answer is used only if its quote is really in the excerpt AND the value is
// really in that quote. Anything else is dropped.

import { parseDate, knownLabelPairs } from './scrape.js';
import { normalizeId } from './ids.js';

export function norm(s) {
  return String(s ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[‘’ʼ`´]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

const quoteInText = (quote, text) => {
  const q = norm(quote);
  return q.length >= 2 && norm(text).includes(q);
};

const valueInQuote = (value, quote) => {
  const v = norm(value).replace(/[.,;:]+$/, '');
  return v.length >= 1 && norm(quote).includes(v);
};

/** "2024-03-05" from the quote matches the value "2024-03-05" (or "2024-03" / "2024")? */
function dateMatchesQuote(value, quote) {
  const v = String(value || '').trim();
  const iso = v.match(/^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/);
  if (!iso) return valueInQuote(v, quote); // free text such as "late 19th century"
  if (!norm(quote).includes(iso[1])) return false;
  const parsed = parseDate(quote.replace(/^.*?(?=\b(?:\d|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))/i, ''));
  const parts = parsed?.['date-parts']?.[0];
  if (!parts) {
    if (!iso[2]) return true; // only a year: the year is in the quote, that is enough
    // Numeric dates like "3/2/2024": the month and day numbers must both be in the quote.
    const nums = (quote.match(/\d+/g) || []).map(Number);
    return [iso[2], iso[3]].filter(Boolean).every((n) => nums.includes(Number(n)));
  }
  const want = [iso[1], iso[2], iso[3]].filter(Boolean).map(Number);
  return want.every((n, i) => parts[i] === undefined || parts[i] === n) && parts[0] === want[0];
}

/**
 * Check an AI answer against the excerpt.
 * Returns { accepted: { title, date, container, publisher, creators, itemType }, rejected: [{ field, why }] }.
 */
export function verifyExtraction(ex, context) {
  const accepted = {};
  const rejected = [];
  const check = (field, f, valueCheck = valueInQuote) => {
    if (!f || f.value == null || !String(f.value).trim()) return;
    if (!f.quote || !quoteInText(f.quote, context)) rejected.push({ field, why: 'its quote is not on the page' });
    else if (!valueCheck(f.value, f.quote)) rejected.push({ field, why: 'the value is not in its quote' });
    else accepted[field] = { value: String(f.value).trim(), quote: f.quote };
  };
  check('title', ex.title);
  check('container', ex.container);
  check('publisher', ex.publisher);
  check('date', ex.date, dateMatchesQuote);

  const creators = [];
  for (const c of ex.creators || []) {
    const words = norm(c.name).split(/[\s,]+/).filter((w) => w.length > 1);
    if (!c.quote || !quoteInText(c.quote, context)) rejected.push({ field: `creator "${c.name}"`, why: 'its quote is not on the page' });
    else if (!words.length || !words.every((w) => norm(c.quote).includes(w))) rejected.push({ field: `creator "${c.name}"`, why: 'the name is not in its quote' });
    else creators.push({ name: c.name.trim(), role: c.role });
  }
  if (creators.length) accepted.creators = creators;
  if (ex.item_type?.value && ex.item_type.value !== 'unknown') accepted.itemType = { value: ex.item_type.value, reason: ex.item_type.reason };

  // Identifiers: the quote must be on the page and contain the ID (ignoring spaces and dashes for ISBNs).
  const ids = [];
  for (const id of ex.identifiers || []) {
    const bare = (s) => norm(s).replace(id.kind === 'isbn' ? /[\s-]/g : /\s/g, '');
    const n = normalizeId(id.kind, id.value);
    if (!id.quote || !quoteInText(id.quote, context)) rejected.push({ field: `${id.kind} ${id.value}`, why: 'its quote is not on the page' });
    else if (!bare(id.quote).includes(bare(id.value).replace(/^(doi:|pmid:|arxiv:)/, ''))) rejected.push({ field: `${id.kind} ${id.value}`, why: 'the ID is not in its quote' });
    else if (!n) rejected.push({ field: `${id.kind} ${id.value}`, why: 'it is not a valid ID' });
    else if (!ids.some((x) => x.kind === n.kind && x.value === n.value)) ids.push(n);
  }
  if (ids.length) accepted.ids = ids;
  return { accepted, rejected };
}

const cut = (s, n) => (s && s.length > n ? s.slice(0, n) + '…' : s || '');

/** A small excerpt of a page (from scrapePage) to send to the AI: head data, headline, labels, start of the text. */
export function pageContext(raw) {
  const keep = /^(title|description|author|og:(title|site_name|type|description)|article:(published_time|author|section)|citation_\w+|dc\.\w+|dcterms\.\w+|twitter:(title|creator)|date|application-name)$/;
  const metaLines = Object.entries(raw.meta || {})
    .filter(([k]) => keep.test(k))
    .slice(0, 30)
    .map(([k, v]) => `${k}: ${cut(v[0], 200)}`);
  const labelLines = knownLabelPairs(raw.labels).slice(0, 25).map(([l, v]) => `${l}: ${cut(v, 150)}`);
  return [
    `Page address: ${raw.url}`,
    `Tab title: ${raw.docTitle}`,
    metaLines.length ? `Meta tags:\n${metaLines.join('\n')}` : '',
    raw.h1 ? `Main heading: ${raw.h1}` : '',
    raw.byline ? `Byline area: ${raw.byline}` : '',
    labelLines.length ? `Label/value pairs:\n${labelLines.join('\n')}` : '',
    `Main text of the page (menus, footers and sidebars removed):\n${cut(raw.excerpt || '', 4000)}`
  ].filter(Boolean).join('\n\n');
}

/** A small excerpt of a PDF (from readPdf) to send to the AI. */
export function pdfContext(pdf, url) {
  const info = ['Title', 'Author', 'Subject', 'Keywords'].filter((k) => pdf.info?.[k]).map((k) => `${k}: ${cut(String(pdf.info[k]), 200)}`);
  return [
    `PDF address: ${url}`,
    info.length ? `PDF built-in data:\n${info.join('\n')}` : '',
    `Start of page 1:\n${cut((pdf.pageTexts?.[0] || '').replace(/[ \t]+/g, ' '), 4000)}`
  ].filter(Boolean).join('\n\n');
}
