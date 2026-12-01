// Recognise and normalise identifiers: DOI, arXiv, PMID, PMCID, ISBN.
import { cleanDoi } from './doi.js';

export function isbnValid(isbn) {
  const s = String(isbn).replace(/[\s-]/g, '').toUpperCase();
  if (/^\d{9}[\dX]$/.test(s)) {
    let sum = 0;
    for (let i = 0; i < 10; i++) sum += (s[i] === 'X' ? 10 : Number(s[i])) * (10 - i);
    return sum % 11 === 0;
  }
  if (/^97[89]\d{10}$/.test(s)) {
    let sum = 0;
    for (let i = 0; i < 13; i++) sum += Number(s[i]) * (i % 2 ? 3 : 1);
    return sum % 10 === 0;
  }
  return false;
}

export function isbn10to13(isbn10) {
  const core = '978' + isbn10.slice(0, 9);
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(core[i]) * (i % 2 ? 3 : 1);
  return core + ((10 - (sum % 10)) % 10);
}

/** Bare ISBN-13 (converted from ISBN-10 when needed), or '' if not valid. */
export function cleanIsbn(raw) {
  const s = String(raw || '').replace(/^isbn(?:-1[03])?:?\s*/i, '').replace(/[\s-]/g, '').toUpperCase();
  if (!isbnValid(s)) return '';
  return s.length === 10 ? isbn10to13(s) : s;
}

export function cleanArxiv(raw) {
  const s = String(raw || '').trim().replace(/^arxiv:\s*/i, '').replace(/v\d+$/i, '');
  if (/^\d{4}\.\d{4,5}$/.test(s) || /^[a-z-]+(\.[A-Z]{2})?\/\d{7}$/i.test(s)) return s;
  return '';
}

/** A normalised identifier object, or null. */
export function normalizeId(kind, value) {
  switch (kind) {
    case 'doi': {
      const d = cleanDoi(value);
      const ax = d.match(/^10\.48550\/arxiv\.(.+)$/i);
      if (ax && cleanArxiv(ax[1])) return { kind: 'arxiv', value: cleanArxiv(ax[1]) };
      return d ? { kind: 'doi', value: d } : null;
    }
    case 'arxiv': {
      const a = cleanArxiv(value);
      return a ? { kind: 'arxiv', value: a } : null;
    }
    case 'pmid': {
      const m = String(value).trim().match(/^(?:pmid:?\s*)?(\d{1,9})$/i);
      return m ? { kind: 'pmid', value: m[1] } : null;
    }
    case 'pmcid': {
      const m = String(value).trim().match(/^(?:pmcid:?\s*)?(?:PMC)?(\d{1,9})$/i);
      return m ? { kind: 'pmcid', value: 'PMC' + m[1] } : null;
    }
    case 'isbn': {
      const i = cleanIsbn(value);
      return i ? { kind: 'isbn', value: i } : null;
    }
    default:
      return null;
  }
}

/** Work out what the user typed. Anything that is not an ID is treated as a title search. */
export function identify(input) {
  const s = String(input || '').trim();
  if (!s) return null;
  if (/^(?:doi:|https?:\/\/(?:dx\.)?doi\.org\/)?\s*10\.\d{4,9}\//i.test(s) || /^https?:\/\/.*10\.\d{4,9}\//i.test(s)) {
    return normalizeId('doi', s);
  }
  if (/^https?:\/\/(?:www\.)?arxiv\.org\//i.test(s)) {
    const m = s.match(/arxiv\.org\/(?:abs|pdf|html)\/([^?#\s]+?)(?:v\d+)?(?:\.pdf)?\/?(?:[?#]|$)/i);
    return m ? normalizeId('arxiv', m[1]) : null;
  }
  if (/^https?:\/\/pubmed\.ncbi\.nlm\.nih\.gov\/(\d+)/i.test(s)) return normalizeId('pmid', s.match(/(\d+)/)[1]);
  if (/^arxiv:/i.test(s) || /^\d{4}\.\d{4,5}(v\d+)?$/.test(s)) return normalizeId('arxiv', s);
  if (/^pmcid?:?\s*\d+$/i.test(s) || /^PMC\d+$/i.test(s)) return normalizeId('pmcid', s);
  if (/^isbn/i.test(s)) return normalizeId('isbn', s);
  const isbn = normalizeId('isbn', s);
  if (isbn) return isbn;
  if (/^(?:pmid:?\s*)?\d{1,9}$/i.test(s)) return normalizeId('pmid', s);
  return { kind: 'title', value: s };
}

const PRIORITY = { doi: 0, arxiv: 1, pmid: 2, pmcid: 3, isbn: 4 };

/** Best identifier from scanPage() ids (keeps the page's order within the same kind). */
export function pickBestId(ids) {
  const good = [];
  (ids || []).forEach((c, i) => {
    const n = normalizeId(c.kind, c.value);
    if (n) good.push({ ...n, source: c.source, i });
  });
  good.sort((a, b) => PRIORITY[a.kind] - PRIORITY[b.kind] || a.i - b.i);
  return good[0] || null;
}

/** Turn an identifier into the DOI we look up, when there is one. */
export function idToDoi(id) {
  if (id.kind === 'doi') return id.value;
  if (id.kind === 'arxiv') return `10.48550/arXiv.${id.value}`;
  return '';
}
