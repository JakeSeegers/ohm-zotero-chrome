// DOI detection, lookup (doi.org content negotiation) and CSL-JSON -> Zotero mapping.

const DOI_RE = /10\.\d{4,9}\/[^\s"'<>]+/i;

// Suffixes that publishers add to DOI-based URLs but that are not part of the DOI.
const URL_SUFFIX_RE = /(?:\/(?:full|abstract|pdf|epdf|pdfft|html|fulltext|epub|summary|references|figures|meta|citedby|suppl_file|download))+\/?$|\.pdf$/i;

/** Normalise any DOI-like string ("doi:…", "https://doi.org/…", URL, …) to a bare DOI, or ''. */
export function cleanDoi(raw) {
  if (!raw) return '';
  let s = String(raw).trim();
  try { s = decodeURIComponent(s); } catch { /* keep raw */ }
  s = s.replace(/^(?:doi:\s*|https?:\/\/(?:dx\.)?doi\.org\/)/i, '');
  const m = s.match(DOI_RE);
  if (!m) return '';
  let d = m[0].replace(/[?#].*$/, '');
  // Remove trailing punctuation. Keep a ")" only if it closes a "(" in the DOI.
  for (;;) {
    const before = d;
    d = d.replace(/[.,;:\]}>'"]+$/, '');
    if (d.endsWith(')') && (d.match(/\(/g) || []).length < (d.match(/\)/g) || []).length) d = d.slice(0, -1);
    if (d === before) break;
  }
  return d;
}

/** Variants to try when the first DOI is not found (URL-derived DOIs often carry extra path parts). */
export function doiVariants(doi) {
  const out = [doi];
  const noSuffix = doi.replace(URL_SUFFIX_RE, '');
  if (noSuffix !== doi) out.push(noSuffix);
  let d = noSuffix;
  for (let i = 0; i < 2; i++) {
    const slash = d.lastIndexOf('/');
    if (slash <= d.indexOf('/')) break;
    d = d.slice(0, slash);
    out.push(d);
  }
  return [...new Set(out)];
}

/** Ask doi.org for CSL-JSON. Works for Crossref, DataCite and mEDRA DOIs. */
export async function fetchCsl(doi) {
  let lastErr = new Error(`DOI not found: ${doi}`);
  for (const d of doiVariants(doi)) {
    let res;
    try {
      res = await fetch('https://doi.org/' + d.split('/').map(encodeURIComponent).join('/'), {
        headers: { Accept: 'application/vnd.citationstyles.csl+json' }
      });
    } catch (e) {
      lastErr = new Error(`Could not reach the DOI service for ${d}. The DOI may be registered with an agency that gives no citation data.`);
      continue;
    }
    if (res.status === 404) { lastErr = new Error(`DOI not found: ${d}`); continue; }
    if (!res.ok) throw new Error(`DOI lookup failed (${res.status}) for ${d}`);
    const text = await res.text();
    try {
      const csl = JSON.parse(text);
      if (csl && typeof csl === 'object' && (csl.title || csl.type)) {
        // Keep the DOI as written (DataCite returns it in capitals; DOIs ignore case).
        if (!csl.DOI || csl.DOI.toLowerCase() === d.toLowerCase()) csl.DOI = d;
        return { doi: csl.DOI, csl };
      }
    } catch { /* not JSON: doi.org sent us to the landing page */ }
    lastErr = new Error(`No citation data is available for DOI ${d}.`);
  }
  throw lastErr;
}

/**
 * doi.org gives only the first container title. For Crossref book chapters and
 * conference papers that is often the SERIES (e.g. "Lecture Notes in Computer Science"),
 * not the book. Get the full list from the Crossref API and fix it.
 */
export async function enrichFromCrossref(doi, csl) {
  const types = ['chapter', 'book-chapter', 'book-section', 'book-part', 'paper-conference', 'proceedings-article'];
  if (csl.source !== 'Crossref' || !types.includes(csl.type)) return csl;
  try {
    const res = await fetch(`https://api.crossref.org/works/${encodeURIComponent(doi)}`);
    if (!res.ok) return csl;
    const msg = (await res.json()).message || {};
    const titles = [].concat(msg['container-title'] || []);
    if (titles.length > 1) {
      return { ...csl, 'container-title': titles[titles.length - 1], 'collection-title': csl['collection-title'] || titles[0] };
    }
  } catch { /* keep what we have */ }
  return csl;
}

// ---------- CSL-JSON -> Zotero ----------

const TYPE_MAP = {
  'article-journal': 'journalArticle', 'journal-article': 'journalArticle',
  'article-magazine': 'magazineArticle',
  'article-newspaper': 'newspaperArticle',
  'article': 'preprint', 'posted-content': 'preprint',
  'book': 'book', 'monograph': 'book', 'edited-book': 'book', 'reference-book': 'book',
  'chapter': 'bookSection', 'book-chapter': 'bookSection', 'book-section': 'bookSection', 'book-part': 'bookSection',
  'paper-conference': 'conferencePaper', 'proceedings-article': 'conferencePaper',
  'report': 'report',
  'thesis': 'thesis', 'dissertation': 'thesis',
  'dataset': 'dataset',
  'webpage': 'webpage',
  'post-weblog': 'blogPost', 'post': 'forumPost',
  'entry-encyclopedia': 'encyclopediaArticle', 'reference-entry': 'encyclopediaArticle',
  'entry-dictionary': 'dictionaryEntry',
  'manuscript': 'manuscript',
  'patent': 'patent',
  'motion_picture': 'film',
  'standard': 'standard',
  'software': 'computerProgram',
  'legislation': 'statute', 'bill': 'bill', 'legal_case': 'case',
  'map': 'map', 'graphic': 'artwork', 'song': 'audioRecording', 'broadcast': 'tvBroadcast',
  'interview': 'interview', 'personal_communication': 'letter', 'speech': 'presentation'
};

export function zoteroTypeFor(csl) {
  return TYPE_MAP[csl?.type] || 'document';
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e) => {
    if (e[0] === '#') {
      const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : all;
    }
    return ENTITIES[e.toLowerCase()] ?? all;
  });
}

/** Keep only the rich-text tags Zotero understands in titles (<i>, <b>, <sub>, <sup>). */
export function cleanTitle(s) {
  if (!s) return '';
  const t = String(Array.isArray(s) ? s[0] : s)
    .replace(/<(\/?)(i|b|sub|sup)(\s[^>]*)?>/gi, '\u0000$1$2\u0001')
    .replace(/<[^>]+>/g, '')
    .replace(/\u0000(\/?)(\w+)\u0001/g, '<$1$2>');
  return decodeEntities(t).replace(/\s+/g, ' ').trim();
}

export function cleanText(s) {
  if (!s) return '';
  return decodeEntities(String(s)
    .replace(/<(jats:)?title[^>]*>\s*abstract\s*<\/(jats:)?title>/i, ' ')
    .replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
    // Remove a leading heading: "ABSTRACT …" or "Abstract: …"
    .replace(/^(?:ABSTRACT\b[:.]?|abstract\s*[:.])\s*/i, (m) => (/^ABSTRACT|[:.]/.test(m) ? '' : m));
}

function first(v) {
  return Array.isArray(v) ? v[0] : v;
}

export function cslDate(d) {
  if (!d) return '';
  const parts = d['date-parts']?.[0];
  if (parts && parts[0]) {
    const [y, m, day] = parts.map(Number);
    let out = String(y);
    if (m) out += '-' + String(m).padStart(2, '0');
    if (m && day) out += '-' + String(day).padStart(2, '0');
    return out;
  }
  return d.raw || d.literal || '';
}

function cslName(p) {
  if (p.family) {
    const last = [p['non-dropping-particle'], p.family].filter(Boolean).join(' ');
    const firstName = [p.given, p['dropping-particle']].filter(Boolean).join(' ');
    return firstName ? { lastName: last, firstName } : { name: last };
  }
  const literal = p.literal || p.name || p.given;
  return literal ? { name: literal } : null;
}

/**
 * Turn CSL-JSON into a Zotero item.
 * @param csl           CSL-JSON from doi.org
 * @param template      result of GET /items/new?itemType=… (decides which fields are valid)
 * @param creatorTypes  valid creator types for this item type, primary type first
 * @param opts          { doi, pageUrl, catalog, extra: ['PMID: 123', …] }
 */
export function cslToZotero(csl, template, creatorTypes, opts = {}) {
  const item = JSON.parse(JSON.stringify(template));
  const extra = [];
  const has = (f) => Object.prototype.hasOwnProperty.call(item, f) && f !== 'creators' && f !== 'tags';
  const set = (field, value) => {
    if (value == null || value === '' || !has(field)) return false;
    item[field] = String(value);
    return true;
  };
  const setFirst = (fields, value) => fields.some((f) => set(f, value));

  set('title', cleanTitle(csl.title));
  set('shortTitle', cleanTitle(first(csl['title-short'])));

  const container = cleanTitle(first(csl['container-title']));
  setFirst(['publicationTitle', 'bookTitle', 'proceedingsTitle', 'blogTitle', 'websiteTitle',
    'encyclopediaTitle', 'dictionaryTitle', 'forumTitle', 'programTitle'], container);
  set('journalAbbreviation', first(csl['container-title-short']) || csl.journalAbbreviation);
  set('conferenceName', csl['event-title'] || (typeof csl.event === 'string' ? csl.event : csl.event?.name));

  // Publisher-like fields. Preprints use "repository" (e.g. bioRxiv, arXiv).
  if (has('repository')) set('repository', container || csl.publisher);
  else setFirst(['publisher', 'institution', 'university', 'label', 'company', 'studio', 'distributor', 'network'], csl.publisher);
  setFirst(['place'], csl['publisher-place'] || csl['event-place']);

  set('volume', csl.volume);
  set('issue', csl.issue);
  set('pages', csl.page || csl['article-number']);
  set('numPages', csl['number-of-pages']);
  set('edition', csl.edition);
  set('series', cleanTitle(first(csl['collection-title'])));
  set('seriesNumber', csl['collection-number']);
  setFirst(['reportNumber', 'patentNumber', 'billNumber', 'episodeNumber', 'number', 'archiveID'], csl.number);
  set('versionNumber', csl.version);
  // "Type"-like fields have a different name in each item type.
  setFirst(['genre', 'websiteType', 'postType', 'reportType', 'thesisType', 'manuscriptType', 'mapType',
    'presentationType', 'letterType'], csl.genre);
  setFirst(['artworkMedium', 'medium', 'videoRecordingFormat', 'audioRecordingFormat', 'interviewMedium'], csl.medium);
  set('artworkSize', csl.dimensions);
  set('archive', csl.archive);
  set('archiveLocation', csl.archive_location);
  set('section', csl.section);
  set('runningTime', csl._runningTime);
  set('language', csl.language);
  set('ISSN', [].concat(csl.ISSN || []).join(', '));
  set('ISBN', [].concat(csl.ISBN || []).join(' '));
  set('abstractNote', cleanText(csl.abstract));

  const date = cslDate(csl.issued) || cslDate(csl['published-print']) || cslDate(csl['published-online']);
  set('date', date);

  const doi = csl.DOI || opts.doi;
  if (doi && !set('DOI', doi)) extra.push(`DOI: ${doi}`);

  const url = csl.URL || opts.pageUrl || (doi ? `https://doi.org/${doi}` : '');
  if (set('url', url)) set('accessDate', new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'));
  const catalogs = { Crossref: 'DOI.org (Crossref)', DataCite: 'DOI.org (Datacite)', PubMed: 'NCBI PubMed' };
  if (!opts.noCatalog) set('libraryCatalog', opts.catalog || catalogs[csl.source] || csl.source || 'DOI.org (CSL JSON)');
  for (const line of csl._extra || []) extra.push(line);
  if (csl._pmid) extra.push(`PMID: ${csl._pmid}`);
  if (csl._pmcid) extra.push(`PMCID: ${csl._pmcid}`);
  for (const line of opts.extra || []) if (!extra.includes(line)) extra.push(line);

  // Creators
  const valid = new Set(creatorTypes);
  const primary = creatorTypes[0] || 'author';
  const roleMap = [
    ['author', primary], ['editor', 'editor'], ['collection-editor', 'seriesEditor'],
    ['container-author', 'bookAuthor'], ['translator', 'translator'], ['reviewed-author', 'reviewedAuthor'],
    ['director', 'director'], ['composer', 'composer'], ['performer', 'performer'], ['interviewer', 'interviewer'],
    ['recipient', 'recipient'], ['contributor', 'contributor']
  ];
  item.creators = [];
  for (const [role, zType] of roleMap) {
    for (const p of [].concat(csl[role] || [])) {
      const name = cslName(p);
      if (!name) continue;
      const creatorType = valid.has(zType) ? zType : (valid.has('contributor') ? 'contributor' : primary);
      item.creators.push({ creatorType, ...name });
    }
  }

  if (extra.length) item.extra = [item.extra, ...extra].filter(Boolean).join('\n');
  return item;
}
