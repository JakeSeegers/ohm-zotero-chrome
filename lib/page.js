// Reading identifiers and basic citation data from the open page.

/**
 * Runs INSIDE the web page (via chrome.scripting.executeScript).
 * It must not use anything from outside its own body.
 * Returns { ids: [{ kind, value, source }], meta: { title, authors, year } }.
 * ids are in priority order. kind is 'doi' | 'arxiv' | 'pmid' | 'pmcid' | 'isbn'.
 */
export function scanPage() {
  const ids = [];
  const doiRe = /10\.\d{4,9}\/[^\s"'<>]+/i;
  const add = (kind, value, source) => {
    if (value == null) return;
    value = String(value).trim();
    if (!value) return;
    if (kind === 'doi' && !doiRe.test(value)) return;
    ids.push({ kind, value, source });
  };
  const metas = [...document.querySelectorAll('meta')].map((m) => ({
    key: (m.getAttribute('name') || m.getAttribute('property') || m.getAttribute('itemprop') || '').toLowerCase(),
    content: m.getAttribute('content') || ''
  }));
  const metaAll = (...keys) => metas.filter((m) => keys.includes(m.key) && m.content.trim()).map((m) => m.content.trim());
  const meta1 = (...keys) => {
    for (const k of keys) {
      const v = metaAll(k)[0];
      if (v) return v;
    }
    return '';
  };

  // ---- DOI: meta tags used by publishers, repositories and Google Scholar ----
  const doiKeys = /^(citation_doi|dc\.identifier(\.doi)?|dcterms\.identifier|prism\.doi|bepress_citation_doi|eprints\.id_number|wkhealth_doi|doi|og:doi|citation_identifier|rft_id)$/;
  for (const m of metas) if (doiKeys.test(m.key)) add('doi', m.content, `meta tag "${m.key}"`);

  // ---- Other IDs in meta tags ----
  add('arxiv', meta1('citation_arxiv_id'), 'arXiv ID meta tag');
  add('pmid', meta1('citation_pmid', 'ncbi_uid', 'pmid'), 'PubMed ID meta tag');
  add('pmcid', meta1('citation_pmcid'), 'PMCID meta tag');
  for (const v of metaAll('citation_isbn', 'book:isbn', 'books:isbn', 'isbn')) add('isbn', v, 'ISBN meta tag');

  // ---- JSON-LD (schema.org). Only the top-level work, not cited works. ----
  const ld = { title: '', authors: [], date: '' };
  const takeLd = (o) => {
    if (!o || typeof o !== 'object') return;
    for (const key of ['doi', 'identifier', 'sameAs', '@id', 'url']) {
      for (const v of [].concat(o[key] ?? [])) {
        const s = typeof v === 'string' ? v : (v && (v.value || v['@value'] || v['@id']));
        if (s && doiRe.test(s)) add('doi', s, 'JSON-LD');
      }
    }
    for (const v of [].concat(o.isbn ?? [])) add('isbn', v, 'JSON-LD');
    const types = [].concat(o['@type'] || []).join(' ');
    if (/Article|Book|Chapter|Report|Thesis|ScholarlyArticle|CreativeWork|BlogPosting|NewsArticle/i.test(types)) {
      ld.title = ld.title || o.headline || o.name || '';
      ld.date = ld.date || o.datePublished || '';
      if (!ld.authors.length) {
        ld.authors = [].concat(o.author || []).map((a) => (typeof a === 'string' ? a : a?.name)).filter(Boolean);
      }
    }
  };
  for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      for (const node of [].concat(JSON.parse(s.textContent || ''))) {
        takeLd(node);
        for (const g of [].concat(node?.['@graph'] ?? [])) takeLd(g);
      }
    } catch { /* bad JSON-LD */ }
  }

  // ---- COinS (library catalogs, blogs) ----
  for (const span of document.querySelectorAll('span.Z3988')) {
    let t = span.getAttribute('title') || '';
    try { t = decodeURIComponent(t); } catch { /* keep raw */ }
    const d = t.match(/info:doi\/(10\.[^&]+)/);
    if (d) add('doi', d[1], 'COinS');
    const p = t.match(/info:pmid\/(\d+)/);
    if (p) add('pmid', p[1], 'COinS');
    const i = t.match(/rft\.isbn=([\dXx-]+)/);
    if (i) add('isbn', i[1], 'COinS');
  }

  // ---- The page URL ----
  let href = location.href;
  try { href = decodeURIComponent(href); } catch { /* keep raw */ }
  const urlDoi = href.match(doiRe);
  if (urlDoi) add('doi', urlDoi[0], 'page URL');
  const arxivUrl = href.match(/arxiv\.org\/(?:abs|pdf|html)\/([^?#\s]+?)(?:v\d+)?(?:\.pdf)?\/?(?:[?#]|$)/i);
  if (arxivUrl) add('arxiv', arxivUrl[1], 'arXiv URL');
  const pmidUrl = href.match(/(?:pubmed\.ncbi\.nlm\.nih\.gov\/|ncbi\.nlm\.nih\.gov\/pubmed\/)(\d+)/i);
  if (pmidUrl) add('pmid', pmidUrl[1], 'PubMed URL');
  const pmcUrl = href.match(/\/(PMC\d+)/i);
  if (pmcUrl && /ncbi\.nlm\.nih\.gov|europepmc\.org/i.test(location.hostname)) add('pmcid', pmcUrl[1], 'PMC URL');
  const amazon = href.match(/amazon\.[a-z.]+\/(?:.*\/)?(?:dp|gp\/product)\/(\d{9}[\dX])/i);
  if (amazon) add('isbn', amazon[1], 'Amazon book URL');
  const isbnUrl = href.match(/[/=:](97[89]\d{10}|\d{9}[\dX])(?:[/?#&.]|$)/i);
  if (isbnUrl && /book|isbn|catalog|openlibrary|worldcat|goodreads/i.test(href)) add('isbn', isbnUrl[1], 'page URL');

  // ---- Last try: exactly one distinct DOI link (more = probably a reference list) ----
  const linkDois = new Map();
  for (const a of document.querySelectorAll('a[href*="doi.org/10."]')) {
    const m = a.href.match(doiRe);
    if (m) linkDois.set(m[0].toLowerCase(), m[0]);
  }
  if (linkDois.size === 1) add('doi', [...linkDois.values()][0], 'only DOI link on the page');

  // ---- Basic citation data, used for title search when there is no ID ----
  const cleanTabTitle = (t) => {
    const parts = t.split(/\s+[|–—-]\s+|\s+::\s+/).map((s) => s.trim()).filter(Boolean);
    return parts.sort((a, b) => b.length - a.length)[0] || t;
  };
  const title = meta1('citation_title', 'dc.title', 'dcterms.title', 'prism.title', 'eprints.title') ||
    ld.title || meta1('og:title', 'twitter:title') || cleanTabTitle(document.title || '');
  let authors = metaAll('citation_author', 'dc.creator', 'dcterms.creator', 'eprints.creators_name');
  if (!authors.length) authors = ld.authors;
  if (!authors.length) authors = metaAll('author', 'article:author').filter((a) => !/^https?:/.test(a));
  const dateStr = meta1('citation_publication_date', 'citation_date', 'citation_online_date', 'dc.date',
    'dcterms.issued', 'prism.publicationdate', 'article:published_time') || ld.date;
  const year = (String(dateStr).match(/\b(1[5-9]\d\d|20\d\d)\b/) || [])[1] || '';

  return { ids, meta: { title: title.replace(/\s+/g, ' ').trim(), authors: authors.slice(0, 10), year } };
}
