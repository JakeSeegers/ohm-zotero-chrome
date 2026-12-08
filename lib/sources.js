// Non-DOI lookups. Each one returns CSL-JSON, so lib/doi.js cslToZotero() can map it.
import { cleanTitle } from './doi.js';

const NCBI = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils';
const NCBI_TOOL = 'tool=zotero-link-attacher';

async function getJson(url, what) {
  let res;
  try {
    res = await fetch(url);
  } catch {
    throw new Error(`Could not reach ${what}.`);
  }
  if (res.status === 429) throw new Error(`${what} is busy (too many requests). Try again in a minute.`);
  if (!res.ok) throw new Error(`${what} lookup failed (${res.status}).`);
  return res.json();
}

// ---------- PubMed ----------

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

/** "2019 Aug 26" / "2019 Aug" / "2019 Spring" / "2019" -> CSL date-parts */
export function pubmedDate(s) {
  const m = String(s || '').match(/(\d{4})(?:\s+([A-Za-z]{3})[a-z]*)?(?:\s+(\d{1,2}))?/);
  if (!m) return undefined;
  const parts = [Number(m[1])];
  const mon = m[2] && MONTHS[m[2].toLowerCase()];
  if (mon) {
    parts.push(mon);
    if (m[3]) parts.push(Number(m[3]));
  }
  return { 'date-parts': [parts] };
}

/** "Smith JA" -> { family: "Smith", given: "J. A." } */
function pubmedName(name) {
  const m = String(name).match(/^(.+?)\s+([A-Z]{1,4})$/);
  if (!m) return { literal: name };
  return { family: m[1], given: m[2].split('').join('. ') + '.' };
}

const LANG = { eng: 'en', fre: 'fr', ger: 'de', spa: 'es', ita: 'it', jpn: 'ja', chi: 'zh', rus: 'ru', por: 'pt', dut: 'nl' };

export function pubmedSummaryToCsl(r) {
  const ids = Object.fromEntries((r.articleids || []).map((a) => [a.idtype, a.value]));
  return {
    type: 'article-journal',
    source: 'PubMed',
    title: String(r.title || '').replace(/\.$/, ''),
    author: (r.authors || []).filter((a) => a.authtype === 'Author').map((a) => pubmedName(a.name)),
    'container-title': r.fulljournalname,
    'container-title-short': r.source,
    volume: r.volume,
    issue: r.issue,
    page: r.pages,
    ISSN: [r.issn, r.essn].filter(Boolean),
    issued: pubmedDate(r.pubdate) || pubmedDate(r.epubdate),
    language: LANG[(r.lang || [])[0]] || (r.lang || [])[0],
    DOI: ids.doi,
    URL: `https://pubmed.ncbi.nlm.nih.gov/${r.uid}/`,
    _pmid: r.uid,
    _pmcid: ids.pmc
  };
}

/** PubMed summary as CSL, plus the DOI / PMCID it lists. */
export async function fetchPubmed(pmid) {
  const data = await getJson(`${NCBI}/esummary.fcgi?db=pubmed&retmode=json&${NCBI_TOOL}&id=${encodeURIComponent(pmid)}`, 'PubMed');
  const r = data?.result?.[pmid];
  if (!r || r.error) throw new Error(`PubMed ID ${pmid} was not found.`);
  return pubmedSummaryToCsl(r);
}

/** PMCID -> PMID, using PubMed search. */
export async function pmidForPmcid(pmcid) {
  const data = await getJson(`${NCBI}/esearch.fcgi?db=pubmed&retmode=json&${NCBI_TOOL}&term=${encodeURIComponent(`${pmcid}[pmcid]`)}`, 'PubMed');
  const ids = data?.esearchresult?.idlist || [];
  if (ids.length !== 1) throw new Error(`${pmcid} was not found in PubMed.`);
  return ids[0];
}

/** DOI -> PMID, used as a backup when the DOI record has no data. */
export async function pmidForDoi(doi) {
  const data = await getJson(`${NCBI}/esearch.fcgi?db=pubmed&retmode=json&${NCBI_TOOL}&term=${encodeURIComponent(`"${doi}"[doi]`)}`, 'PubMed');
  const ids = data?.esearchresult?.idlist || [];
  return ids.length === 1 ? ids[0] : '';
}

// ---------- ISBN ----------

const PARTICLES = new Set(['van', 'von', 'der', 'den', 'de', 'del', 'della', 'di', 'da', 'du', 'des', 'la', 'le', 'dos', 'das', 'ter', 'ten', 'bin', 'ibn', 'al', 'el', 'st.', 'mac']);

/**
 * "Thomas H. Cormen" -> { family: "Cormen", given: "Thomas H." }; "Cormen, Thomas H." also works.
 * Keeps particles with the last name: "Vincent van Gogh" -> { family: "van Gogh", given: "Vincent" }.
 */
export function splitName(name) {
  const s = String(name || '').trim();
  if (!s) return null;
  if (s.includes(',')) {
    const [family, given] = s.split(/,\s*/, 2);
    return given ? { family, given } : { literal: family };
  }
  const parts = s.split(/\s+/);
  if (parts.length === 1) return { literal: s };
  const family = [parts.pop()];
  while (parts.length > 1 && PARTICLES.has(parts[parts.length - 1].toLowerCase())) family.unshift(parts.pop());
  return { family: family.join(' '), given: parts.join(' ') };
}

export function openLibraryToCsl(d, isbn) {
  if (!d) return null;
  return {
    type: 'book',
    source: 'Open Library',
    title: d.subtitle ? `${d.title}: ${d.subtitle}` : d.title,
    author: (d.authors || []).map((a) => splitName(a.name)).filter(Boolean),
    publisher: d.publishers?.[0]?.name,
    'publisher-place': d.publish_places?.[0]?.name,
    issued: d.publish_date ? { raw: d.publish_date, 'date-parts': [[Number((d.publish_date.match(/\d{4}/) || [])[0])]].filter((p) => p[0]) } : undefined,
    'number-of-pages': d.number_of_pages,
    ISBN: [isbn],
    URL: d.url
  };
}

export function googleBooksToCsl(v, isbn) {
  if (!v) return null;
  const year = (v.publishedDate || '').match(/^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/);
  return {
    type: 'book',
    source: 'Google Books',
    title: v.subtitle ? `${v.title}: ${v.subtitle}` : v.title,
    author: (v.authors || []).map(splitName).filter(Boolean),
    publisher: v.publisher,
    issued: year ? { 'date-parts': [year.slice(1).filter(Boolean).map(Number)] } : undefined,
    'number-of-pages': v.pageCount,
    language: v.language,
    abstract: v.description,
    ISBN: [isbn]
  };
}

/** Book data from Open Library, with gaps filled from Google Books. */
export async function fetchIsbn(isbn) {
  const [ol, gb] = await Promise.allSettled([
    getJson(`https://openlibrary.org/api/books?format=json&jscmd=data&bibkeys=ISBN:${isbn}`, 'Open Library')
      .then((d) => openLibraryToCsl(d[`ISBN:${isbn}`], isbn)),
    getJson(`https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn}`, 'Google Books')
      .then((d) => googleBooksToCsl(d.items?.[0]?.volumeInfo, isbn))
  ]);
  const a = ol.status === 'fulfilled' ? ol.value : null;
  const b = gb.status === 'fulfilled' ? gb.value : null;
  if (!a && !b) throw new Error(`No book was found for ISBN ${isbn}.`);
  if (!a) return b;
  if (!b) return a;
  const merged = { ...a };
  for (const [k, v] of Object.entries(b)) {
    const empty = merged[k] == null || merged[k] === '' || (Array.isArray(merged[k]) && !merged[k].length);
    if (empty && v != null) merged[k] = v;
  }
  merged.source = 'Open Library + Google Books';
  return merged;
}

// ---------- Crossref title search ----------

export function normalizeTitle(s) {
  return String(s || '')
    .replace(/<[^>]+>/g, ' ')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&amp;/g, '&')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function bigrams(s) {
  const t = s.replace(/ /g, '');
  const out = new Map();
  for (let i = 0; i < t.length - 1; i++) {
    const g = t.slice(i, i + 2);
    out.set(g, (out.get(g) || 0) + 1);
  }
  return out;
}

/** 0..1 similarity of two titles (Dice coefficient on letter pairs). */
export function titleSimilarity(a, b) {
  const x = normalizeTitle(a);
  const y = normalizeTitle(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const bx = bigrams(x);
  const by = bigrams(y);
  let both = 0;
  let total = 0;
  for (const [g, n] of bx) {
    both += Math.min(n, by.get(g) || 0);
    total += n;
  }
  for (const n of by.values()) total += n;
  let score = total ? (2 * both) / total : 0;
  // A tab title often adds the site name: "Real title | Journal name". Allow that.
  return score;
}

/**
 * Like titleSimilarity, but allows the PAGE title to have extra words around the real
 * title (a tab title is often "Real title | Journal name"). The found title may not
 * have extra words: a longer found title is a different work.
 */
export function pageTitleSimilarity(pageTitle, foundTitle) {
  let score = titleSimilarity(pageTitle, foundTitle);
  const page = normalizeTitle(pageTitle);
  const found = normalizeTitle(foundTitle);
  if (found.length >= 25 && found.length < page.length && (` ${page} `).includes(` ${found} `)) {
    score = Math.max(score, 0.95);
  }
  return score;
}

/** Last name from "Smith, John", "John Smith" or "J. Smith". */
export function lastName(name) {
  const s = String(name || '').trim();
  if (!s) return '';
  if (s.includes(',')) return normalizeTitle(s.split(',')[0]);
  const parts = normalizeTitle(s).split(' ');
  return parts[parts.length - 1] || '';
}

/**
 * Score one Crossref result against what the page says.
 * level: 'strong' (title + year + author agree), 'possible', or '' (not shown).
 */
export function scoreMatch(meta, cand) {
  const candTitle = [].concat(cand.title || [])[0] || '';
  const sim = pageTitleSimilarity(meta.title, candTitle);
  const candYear = cand.issued?.['date-parts']?.[0]?.[0];
  const yearKnown = Boolean(meta.year && candYear);
  const yearOk = !yearKnown || Math.abs(Number(meta.year) - Number(candYear)) <= 1;
  const pageLast = (meta.authors || []).map(lastName).filter(Boolean);
  const candLast = (cand.author || []).map((a) => normalizeTitle(a.family || a.name || '')).filter(Boolean);
  const authorKnown = pageLast.length > 0 && candLast.length > 0;
  const authorOk = !authorKnown || candLast.some((c) => pageLast.includes(c));
  let level = '';
  if (sim >= 0.93 && yearOk && authorOk && (yearKnown || authorKnown)) level = 'strong';
  else if (sim >= 0.8 && yearOk && authorOk) level = 'possible';
  else if (sim >= 0.9) level = 'possible';
  const reasons = [`title ${Math.round(sim * 100)}% same`];
  if (yearKnown) reasons.push(yearOk ? 'year matches' : 'year differs');
  if (authorKnown) reasons.push(authorOk ? 'author matches' : 'author differs');
  return { level, sim, reasons };
}

/** Search Open Library for a book by title (and first author). Returns scored matches with an ISBN. */
export async function searchOpenLibraryByTitle(meta) {
  if (!meta?.title || normalizeTitle(meta.title).length < 4) return [];
  const params = new URLSearchParams({ title: meta.title, limit: '10', fields: 'title,subtitle,author_name,first_publish_year,isbn,publisher' });
  const first = (meta.authors || [])[0];
  if (first) params.set('author', lastName(first));
  const data = await getJson(`https://openlibrary.org/search.json?${params}`, 'Open Library');
  const out = [];
  for (const d of data?.docs || []) {
    const isbn = (d.isbn || []).find((x) => /^97[89]\d{10}$/.test(x)) || (d.isbn || [])[0];
    if (!isbn) continue;
    const title = d.subtitle ? `${d.title}: ${d.subtitle}` : d.title;
    const cand = {
      title: [title],
      issued: d.first_publish_year ? { 'date-parts': [[d.first_publish_year]] } : undefined,
      author: (d.author_name || []).map((n) => ({ family: String(n).trim().split(/\s+/).pop() }))
    };
    // Compare with and without the subtitle: pages often show only the main title.
    const a = scoreMatch(meta, cand);
    const b = scoreMatch(meta, { ...cand, title: [d.title] });
    const s = b.sim > a.sim ? b : a;
    if (!s.level) continue;
    out.push({ isbn, title, authors: d.author_name || [], year: d.first_publish_year || '', container: (d.publisher || [])[0] || '', ...s });
  }
  return rankMatches(out).slice(0, 4);
}

/** Search Crossref by title (and first author). Returns scored matches, best first. */
export async function searchCrossrefByTitle(meta) {
  if (!meta?.title || normalizeTitle(meta.title).length < 10) return [];
  const params = new URLSearchParams({
    'query.bibliographic': meta.title,
    rows: '20',
    select: 'DOI,title,author,issued,container-title,type,publisher,is-referenced-by-count'
  });
  const first = (meta.authors || [])[0];
  if (first) params.set('query.author', lastName(first));
  const data = await getJson(`https://api.crossref.org/works?${params}`, 'Crossref');
  const out = [];
  for (const cand of data?.message?.items || []) {
    const s = scoreMatch(meta, cand);
    if (!s.level) continue;
    out.push({
      doi: cand.DOI,
      title: cleanTitle([].concat(cand.title || [])[0] || '').replace(/<[^>]+>/g, ''),
      authors: (cand.author || []).map((a) => a.family || a.name).filter(Boolean),
      year: cand.issued?.['date-parts']?.[0]?.[0] || '',
      cited: cand['is-referenced-by-count'] || 0,
      container: cleanTitle([].concat(cand['container-title'] || []).pop() || cand.publisher || ''),
      ...s
    });
  }
  return rankMatches(out).slice(0, 5);
}

/** Strong before possible; then closer title; same title -> most cited first (copies are rarely cited). */
export function rankMatches(list) {
  const rank = { strong: 0, possible: 1 };
  return [...list].sort((a, b) =>
    rank[a.level] - rank[b.level] ||
    Math.round((b.sim - a.sim) * 50) ||
    (b.cited || 0) - (a.cited || 0));
}
