// Reading citation data from a PDF (the same idea as Zotero's "Retrieve Metadata for PDF"):
// 1. look for a DOI / arXiv ID in the PDF's built-in data and in the text of the first pages;
// 2. otherwise guess the title (built-in title, or the biggest text on page 1) for a title search;
// 3. otherwise build a basic item from what the PDF says about itself.
//
// pdf.js is passed in (pdfjs), so the same code runs in the extension and in tests.

import { cleanDoi } from './doi.js';
import { cleanArxiv } from './ids.js';
import { splitName } from './sources.js';

const MAX_BYTES = 60 * 1024 * 1024;

/** Download a PDF (the extension may read the open tab's site after you click it). Returns bytes or null. */
export async function fetchPdfBytes(url) {
  let res;
  try {
    res = await fetch(url, { credentials: 'include' });
  } catch {
    return null;
  }
  if (!res.ok) return null;
  const type = res.headers.get('content-type') || '';
  if (type && !/pdf|octet-stream|binary/i.test(type)) return null;
  const len = Number(res.headers.get('content-length') || 0);
  if (len > MAX_BYTES) return null;
  const buf = new Uint8Array(await res.arrayBuffer());
  // Every PDF starts with "%PDF" (some servers add a few bytes before it).
  const head = new TextDecoder('latin1').decode(buf.slice(0, 1024));
  return head.includes('%PDF') ? buf : null;
}

/** Text of a page, with line breaks, from pdf.js text items. */
function itemsToText(items) {
  let t = '';
  for (const it of items) {
    t += it.str;
    if (it.hasEOL) t += '\n';
    else if (it.str && !/\s$/.test(it.str)) t += ' ';
  }
  return t.replace(/[ \t]+/g, ' ');
}

/** The biggest text near the top of page 1: usually the title of a paper or report. */
export function biggestText(items) {
  const sized = items
    .filter((it) => it.str && it.str.trim())
    .map((it) => ({ str: it.str, size: Math.round(Math.hypot(it.transform[2], it.transform[3]) * 10) / 10 || it.height || 0 }));
  const letters = sized.filter((it) => /\p{L}{2,}/u.test(it.str));
  if (!letters.length) return '';
  const sizes = [...new Set(letters.map((it) => it.size))].sort((a, b) => b - a);
  for (const size of sizes.slice(0, 3)) {
    // Join the run of items with this size (a title often spans several lines).
    let run = [];
    let best = '';
    for (const it of sized) {
      if (Math.abs(it.size - size) <= size * 0.08) run.push(it.str);
      else if (run.length) {
        const s = run.join(' ').replace(/\s+/g, ' ').trim();
        if (s.length > best.length) best = s;
        run = [];
      }
    }
    if (run.length) {
      const s = run.join(' ').replace(/\s+/g, ' ').trim();
      if (s.length > best.length) best = s;
    }
    // A real title has a few words; skip page numbers, single words and journal logos.
    if (best.length >= 12 && best.length <= 300 && best.split(' ').length >= 3) return best;
  }
  return '';
}

/** Read the built-in data and the first pages' text. */
export async function readPdf(pdfjs, bytes, { pages = 2 } = {}) {
  const doc = await pdfjs.getDocument({
    data: bytes,
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    stopAtErrors: false
  }).promise;
  let info = {};
  const xmp = {};
  try {
    const md = await doc.getMetadata();
    info = md.info || {};
    if (md.metadata) {
      for (const [k, v] of Object.entries(md.metadata.getAll())) xmp[k.toLowerCase()] = v;
    }
  } catch { /* no built-in data */ }
  const pageTexts = [];
  let titleGuess = '';
  for (let n = 1; n <= Math.min(pages, doc.numPages); n++) {
    const page = await doc.getPage(n);
    const tc = await page.getTextContent();
    pageTexts.push(itemsToText(tc.items));
    if (n === 1) titleGuess = biggestText(tc.items);
  }
  const numPages = doc.numPages;
  await doc.destroy();
  return { numPages, info, xmp, pageTexts, titleGuess };
}

const JUNK_TITLE = /^(microsoft (word|powerpoint)|untitled|document\d*|title|slide \d+|pdf|print)\b|\.(docx?|pdf|tex|indd|rtf|odt|pptx?)$|^[\w-]+_[\w-]+$|^\d+$|^[A-Z0-9_-]{6,}$/i;

/** The PDF's built-in title, if it looks like a real title. */
export function pdfBuiltInTitle(pdf) {
  const t = String(pdf.xmp['dc:title'] || pdf.info.Title || '').replace(/\s+/g, ' ').trim();
  return t.length >= 6 && !JUNK_TITLE.test(t) ? t : '';
}

export function pdfAuthors(pdf) {
  const x = pdf.xmp['dc:creator'];
  if (Array.isArray(x) && x.length) return x.map(String);
  const a = String(x || pdf.info.Author || '').trim();
  if (!a || a.length > 300 || /^(user|admin|owner|author|unknown|\w+\d+)$/i.test(a)) return [];
  return a.split(/\s*(?:;|\band\b|&|,(?=\s*\p{Lu}\p{Ll}+\s+\p{Lu}))\s*/u).map((s) => s.trim()).filter(Boolean);
}

/**
 * Identifiers in the PDF, best first: [{ kind, value, source, check }].
 * check = true when it came from the text (it could be a reference to another work).
 */
export function findPdfIds(pdf) {
  const out = [];
  const addDoi = (v, source, check) => {
    const d = cleanDoi(v);
    if (d && !out.some((o) => o.value.toLowerCase() === d.toLowerCase())) out.push({ kind: 'doi', value: d, source, check });
  };
  for (const k of ['prism:doi', 'pdfx:doi', 'crossmark:doi', 'dc:identifier', 'prism:url', 'pdfx:crossmarkdomains']) {
    const v = pdf.xmp[k];
    if (v) [].concat(v).forEach((x) => addDoi(x, 'the PDF\'s built-in data', false));
  }
  const custom = pdf.info.Custom || {};
  for (const v of [pdf.info.doi, pdf.info.DOI, custom.doi, custom.DOI, pdf.info.Subject, pdf.info.Keywords]) {
    if (v && /10\.\d{4,9}\//.test(String(v))) addDoi(v, 'the PDF\'s built-in data', false);
  }
  for (let i = 0; i < pdf.pageTexts.length; i++) {
    // Stop at the reference list: DOIs there belong to other works.
    const text = pdf.pageTexts[i].split(/\n\s*(references|bibliography|works cited|literature cited)\s*\n/i)[0];
    const where = `the PDF text (page ${i + 1})`;
    const ax = text.match(/arXiv:\s*(\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})(v\d+)?/i);
    if (ax && cleanArxiv(ax[1]) && !out.some((o) => o.kind === 'arxiv')) out.push({ kind: 'arxiv', value: cleanArxiv(ax[1]), source: where, check: true });
    // A DOI written as a DOI ("doi:", "doi.org/", "DOI ") first, then any DOI-shaped text.
    const labeled = text.match(/(?:doi\.org\/|\bdoi\s*[:=]?\s*)(10\.\d{4,9}\/[^\s"<>]+)/i);
    if (labeled) addDoi(labeled[1], where, true);
    const any = text.match(/\b10\.\d{4,9}\/[^\s"<>]+/);
    if (any) addDoi(any[0], where, true);
  }
  return out;
}

/** Does the official title appear on page 1? (Confirms a DOI found in the text belongs to this PDF.) */
export function titleOnPage(title, pdf) {
  const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '');
  const t = norm(String(title).replace(/<[^>]+>/g, ''));
  if (t.length < 10) return false;
  const page = norm(pdf.pageTexts[0]) + norm(pdf.titleGuess);
  return page.includes(t.slice(0, 60));
}

/** Title / authors / year to use for a title search. */
export function pdfSearchMeta(pdf) {
  const title = pdfBuiltInTitle(pdf) || pdf.titleGuess;
  const year = (String(pdf.xmp['prism:coverdate'] || pdf.xmp['prism:publicationdate'] || '').match(/\b(19|20)\d{2}\b/) || [])[0] || '';
  return { title, authors: pdfAuthors(pdf), year };
}

/** A basic item from what the PDF says about itself (when no official record is found). */
export function pdfToCsl(pdf, url) {
  const builtIn = pdfBuiltInTitle(pdf);
  const title = builtIn || pdf.titleGuess;
  const authors = pdfAuthors(pdf);
  const dateStr = String(pdf.xmp['prism:coverdate'] || pdf.xmp['prism:publicationdate'] || '');
  const m = dateStr.match(/^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/);
  const csl = {
    title,
    author: authors.map((a) => splitName(a)).filter(Boolean),
    issued: m ? { 'date-parts': [m.slice(1).filter(Boolean).map(Number)] } : undefined,
    publisher: String(pdf.xmp['dc:publisher'] || '') || undefined,
    URL: url,
    abstract: String(pdf.xmp['dc:description'] || pdf.info.Subject || '').slice(0, 2000) || undefined,
    number: undefined
  };
  const sources = {
    title: title ? (builtIn ? "PDF's built-in title" : 'biggest text on page 1') : '',
    creators: authors.length ? "PDF's built-in data" : '',
    date: m ? "PDF's built-in data" : '',
    container: ''
  };
  return { csl, itemType: 'document', why: 'PDF with no ID found (check the type)', sources };
}
