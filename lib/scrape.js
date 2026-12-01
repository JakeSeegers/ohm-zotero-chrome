// "Save from page data": read a page's own metadata and build a citation from it.
// Used for non-scholarly sources (museums, news, blogs, video, podcasts, …) and as a
// fallback for any page without a DOI / ISBN / PubMed ID.

import { splitName } from './sources.js';

/**
 * Runs INSIDE the web page (via chrome.scripting.executeScript).
 * It must not use anything from outside its own body.
 * Collects raw data only; all decisions are made by recordToCsl() below.
 */
export function scrapePage() {
  const text = (el) => (el ? (el.textContent || '').replace(/\s+/g, ' ').trim() : '');
  const cap = (s, n = 1500) => (s.length > n ? s.slice(0, n) : s);

  // <meta> tags, keyed by name / property / itemprop (lower case). Skip metas inside nested itemscopes.
  const meta = {};
  for (const m of document.querySelectorAll('meta[content]')) {
    const k = (m.getAttribute('name') || m.getAttribute('property') || m.getAttribute('itemprop') || '').toLowerCase().trim();
    const v = (m.getAttribute('content') || '').trim();
    if (!k || !v) continue;
    if (m.hasAttribute('itemprop') && m.parentElement?.closest('[itemscope][itemprop]')) continue;
    (meta[k] ||= []).push(cap(v));
  }

  // JSON-LD nodes (flattened, @graph expanded).
  const jsonld = [];
  const walk = (n) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (n && typeof n === 'object') {
      if (n['@graph']) walk(n['@graph']);
      else jsonld.push(n);
    }
  };
  for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
    try { walk(JSON.parse(s.textContent || '')); } catch { /* bad JSON-LD */ }
  }

  // Microdata: itemprop values (nested author/publisher scopes give their name).
  const micro = {};
  for (const el of document.querySelectorAll('[itemprop]')) {
    if (el.tagName === 'META') continue; // already in meta
    const k = el.getAttribute('itemprop').toLowerCase();
    let v = '';
    if (el.hasAttribute('itemscope')) {
      const nameEl = el.querySelector('[itemprop="name"]');
      v = nameEl ? (nameEl.getAttribute('content') || text(nameEl)) : '';
    } else {
      v = el.getAttribute('content') || el.getAttribute('datetime') ||
        (el.tagName === 'LINK' ? '' : (el.tagName === 'A' && k === 'url' ? el.href : text(el)));
    }
    if (v && v.length <= 500) (micro[k] ||= []).push(v);
  }

  // Label / value pairs: <dt>/<dd>, two-cell table rows, and "Label:" elements.
  const labels = [];
  const addLabel = (l, v, kind = 'markup') => {
    l = (l || '').replace(/\s*[:：]\s*$/, '').trim();
    v = (v || '').trim();
    if (l && v && l.length <= 40 && v.length <= 400 && l.toLowerCase() !== v.toLowerCase()) labels.push([l, v, kind]);
  };
  for (const dt of document.querySelectorAll('dt')) {
    const dd = dt.nextElementSibling;
    if (dd?.tagName === 'DD') addLabel(text(dt), text(dd));
  }
  for (const tr of document.querySelectorAll('tr')) {
    if (tr.children.length === 2) addLabel(text(tr.children[0]), text(tr.children[1]));
  }
  const labelEls = document.querySelectorAll('strong, b, label, h3, h4, h5, h6, [class*="label" i], [class*="field-name" i], [class*="term" i]');
  for (const el of [...labelEls].slice(0, 600)) {
    const l = text(el);
    if (!l || l.length > 40) continue;
    let v = '';
    const sib = el.nextElementSibling;
    if (sib && text(sib).length <= 400) v = text(sib);
    if (!v && /[:：]$/.test(l) && el.parentElement) {
      const whole = text(el.parentElement);
      if (whole.startsWith(l) && whole.length <= 440) v = whole.slice(l.length);
    }
    addLabel(l, v);
  }

  // Bylines and dates in the page body.
  const bylineEl = document.querySelector('[rel="author"], .byline, [class*="byline" i], [data-testid*="byline" i], .author-name, [class*="author-name" i], .author, [class*="ArticleAuthor" i]');
  const timeEl = document.querySelector('article time[datetime], main time[datetime], time[datetime]');
  const canonical = document.querySelector('link[rel="canonical"]')?.href || '';

  // ---- Clues in the visible text (ideas from trafilatura / htmldate) ----
  const root = document.querySelector('article') || document.querySelector('main') || document.querySelector('[role="main"]') || document.body;
  const lines = (root?.innerText || root?.textContent || '').slice(0, 5000).split(/\n+/).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const MON = 'Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?';
  const dateRe = new RegExp(`\\b(?:(?:${MON})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:${MON})\\.?,?\\s+\\d{4}|\\d{4}-\\d{2}-\\d{2}|(?:${MON})\\.?\\s+\\d{4})\\b`, 'i');
  // Label / value pairs in the visible text: "Date: 1861", "Date:" + next line, or "Date" + next line.
  const allLines = (root?.innerText || root?.textContent || '').slice(0, 30000).split(/\n+/).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  for (let i = 0; i < allLines.length && i < 1500; i++) {
    const l = allLines[i];
    const next = allLines[i + 1] || '';
    const colon = l.match(/^([^:：]{2,40})[:：]\s*(.*)$/);
    if (colon && !/^https?$/i.test(colon[1])) {
      if (colon[2]) addLabel(colon[1], colon[2], 'text');
      else if (next && !/[:：]$/.test(next)) addLabel(colon[1], next, 'text');
    } else if (next && l.length <= 30 && l.split(' ').length <= 4 && /^[\p{L}][\p{L} /&().'-]*$/u.test(l) && !/[:：]$/.test(next)) {
      addLabel(l, next, 'nocolon');
    }
  }
  const textDates = [];
  let chars = 0;
  for (const line of lines) {
    chars += line.length;
    if (chars > 3000) break;
    if (line.length > 160) continue;
    const d = line.match(dateRe);
    if (!d) continue;
    const label = /\b(updated|modified|last edited|revised)\b/i.test(line) ? 'updated'
      : /\b(published|posted|first published|originally published|released|issued|dated?)\b/i.test(line) ? 'published' : '';
    if (label || line.length <= 60) textDates.push({ text: d[0], label, line: line.slice(0, 160) });
    if (textDates.length >= 6) break;
  }
  const textBylines = [];
  for (const line of lines.slice(0, 60)) {
    const b = line.match(/^(?:by|story by|written by|words by|reporting by|text by|author|authors|posted by)\s*:?\s+(.{3,150})$/i);
    if (b) textBylines.push(b[1]);
    if (textBylines.length >= 3) break;
  }
  const authorLinks = [];
  for (const a of (root || document).querySelectorAll('a[href*="/author/"], a[href*="/authors/"], a[href*="/people/"], a[href*="/staff/"], a[href*="/profile/"], a[href*="/contributors/"], a[href*="/contributor/"], a[href*="/by/"], a[href*="/writers/"]')) {
    const t = text(a);
    if (t && t.length <= 50 && /^[\p{L}.'’ -]+$/u.test(t) && t.split(' ').length >= 2 && t.split(' ').length <= 5 && !authorLinks.includes(t)) authorLinks.push(t);
    if (authorLinks.length >= 6) break;
  }
  const logo = document.querySelector('header a[href="/"] img[alt], a[rel="home"] img[alt], [class*="logo" i] img[alt], img[class*="logo" i][alt]');
  const logoAlt = (logo?.getAttribute('alt') || '').replace(/\b(logo|home( page)?|homepage)\b/gi, '').replace(/\s+/g, ' ').replace(/^[\s|:-]+|[\s|:-]+$/g, '').trim();
  const footerText = text(document.querySelector('footer') || document.querySelector('[class*="footer" i]')).slice(-1500);
  const copyright = ((footerText.match(/(?:©|&copy;|\(c\)|copyright)\s*(?:\d{4}(?:\s*[-–]\s*\d{4})?)?\s*,?\s*([^.|•·\n]{3,60}?)(?:\.|\s+all rights|\s*\||\s*•|$)/i) || [])[1] || '').trim();

  // ---- Condensed text for the AI: main content only, starting at the title ----
  const NOISE = 'nav, footer, aside, form, button, select, script, style, noscript, svg, iframe, template, dialog, ' +
    'header:not(article header):not(main header), [role="navigation"], [role="banner"], [role="contentinfo"], [role="search"], ' +
    '[role="complementary"], [role="dialog"], [aria-hidden="true"], [hidden], [class*="cookie" i], [class*="consent" i], ' +
    '[class*="newsletter" i], [class*="subscribe" i], [class*="share" i], [class*="social" i], [class*="related" i], ' +
    '[class*="recommend" i], [class*="comment" i], [class*="advert" i], [class*="sponsor" i], [class*="promo" i], ' +
    '[class*="breadcrumb" i], [class*="sidebar" i], [class*="skip-link" i], [id*="cookie" i], [id*="newsletter" i]';
  const cleanText = (el, depth = 0) => {
    if (el.nodeType === 3) return el.textContent;
    if (el.nodeType !== 1 || el.matches(NOISE)) return '';
    // No noise inside: use the browser's own text layout (keeps line breaks).
    if (!el.querySelector(NOISE) || depth > 40) return el.innerText || el.textContent || '';
    const block = /^(DIV|P|SECTION|ARTICLE|MAIN|LI|UL|OL|DL|DT|DD|TABLE|TR|H\d|FIGURE|FIGCAPTION|BLOCKQUOTE|HEADER)$/.test(el.tagName);
    const inner = [...el.childNodes].map((c) => cleanText(c, depth + 1)).join(block ? '\n' : '');
    return block ? `\n${inner}\n` : inner;
  };
  const cleanLines = cleanText(root).split(/\n+/).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  // Drop short lines that repeat ("Read more", "Share") and start near the main heading.
  const seenShort = new Set();
  const kept = cleanLines.filter((l) => {
    if (l.length > 40) return true;
    const k = l.toLowerCase();
    if (seenShort.has(k)) return false;
    seenShort.add(k);
    return true;
  });
  const headingText = text(document.querySelector('h1')) || text(root?.querySelector('h1, h2'));
  const startAt = headingText ? kept.findIndex((l) => l === headingText || (headingText.length > 15 && l.includes(headingText))) : -1;
  const condensed = (startAt > 0 ? kept.slice(Math.max(0, startAt - 2)) : kept).join('\n');

  const pdfEl = document.querySelector('embed[type="application/pdf" i], object[type="application/pdf" i], embed[src*=".pdf" i], iframe[src*=".pdf" i], object[data*=".pdf" i]');
  const embeddedPdf = pdfEl ? (pdfEl.src || pdfEl.data || pdfEl.getAttribute('src') || '') : '';

  return {
    contentType: document.contentType || '',
    excerpt: condensed.slice(0, 6000),
    rawTextLength: allLines.join('\n').length,
    embeddedPdf: /^https?:/i.test(embeddedPdf) ? embeddedPdf : '',
    textDates,
    textBylines,
    authorLinks,
    logoAlt: logoAlt.length <= 60 ? logoAlt : '',
    copyright,
    url: location.href,
    host: location.hostname.replace(/^www\./, ''),
    lang: document.documentElement.getAttribute('lang') || '',
    docTitle: document.title || '',
    h1: text(document.querySelector('h1')),
    heading: text(root?.querySelector('h1, h2, h3')),
    canonical,
    byline: cap(text(bylineEl), 300),
    time: timeEl?.getAttribute('datetime') || '',
    meta,
    jsonld: jsonld.slice(0, 40),
    micro,
    labels: labels.slice(0, 400)
  };
}

// ---------------------------------------------------------------------------
// Everything below runs in the extension, not in the page.

const first = (...vals) => {
  for (const v of vals) {
    if (Array.isArray(v)) {
      const f = v.find((x) => x != null && String(x).trim());
      if (f != null) return String(f).trim();
    } else if (v != null && String(v).trim()) {
      return String(v).trim();
    }
  }
  return '';
};

const types = (node) => [].concat(node?.['@type'] || []).map(String);

/** First non-empty candidate: [[value, 'where it came from'], …] -> [value, source] */
const pick = (...cands) => {
  for (const [v, src] of cands) {
    const val = first(v);
    if (val) return [val, src];
  }
  return ['', ''];
};

const CONTENT_TYPES = [
  'ScholarlyArticle', 'MedicalScholarlyArticle', 'NewsArticle', 'ReportageNewsArticle', 'AnalysisNewsArticle',
  'OpinionNewsArticle', 'ReviewNewsArticle', 'BackgroundNewsArticle', 'BlogPosting', 'LiveBlogPosting',
  'SocialMediaPosting', 'DiscussionForumPosting', 'Article', 'TechArticle', 'Report', 'Book', 'Chapter', 'Thesis',
  'VisualArtwork', 'Painting', 'Sculpture', 'Photograph', 'Drawing', 'Poster', 'VideoObject', 'Movie', 'TVEpisode',
  'Episode', 'RadioEpisode', 'PodcastEpisode', 'MusicRecording', 'AudioObject', 'Dataset', 'SoftwareApplication',
  'SoftwareSourceCode', 'Legislation', 'Map', 'Recipe', 'CreativeWork', 'WebPage', 'Product'
];

/** The JSON-LD node that describes the main work on the page. */
export function mainLdNode(nodes) {
  let best = null;
  let bestRank = Infinity;
  for (const n of nodes || []) {
    for (const t of types(n)) {
      const r = CONTENT_TYPES.indexOf(t);
      if (r >= 0 && r < bestRank && (n.headline || n.name)) {
        best = n;
        bestRank = r;
      }
    }
  }
  return best;
}

const ldName = (v) => {
  if (!v) return '';
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return ldName(v[0]);
  return v.name || v['@value'] || '';
};

/** People / organisations from a JSON-LD author/creator value. */
function ldPeople(v) {
  return [].concat(v || []).map((p) => {
    if (typeof p === 'string') return { name: p };
    const org = types(p).some((t) => /Organization|Corporation|Museum|NewsMediaOrganization|GovernmentOrganization/.test(t));
    return { name: p?.name || [p?.givenName, p?.familyName].filter(Boolean).join(' '), org };
  }).filter((p) => p.name);
}

// Label words -> what they mean. Labels are compared in lower case, without trailing ":".
const LABELS = [
  [/^(artist|maker|creator|author|authors|photographer|designer|architect|illustrator|painter|sculptor|by|written by)s?$/, 'creator'],
  [/^(director|directed by)$/, 'director'],
  [/^(composer|performer|artist\(s\)|performers?)$/, 'performer'],
  [/^(date|dated|date made|date created|creation date|year|date of creation|published|publication date|date published|date issued|issued)$/, 'date'],
  [/^(medium|media|materials?|medium\/materials?|material and technique|technique|medium and support)$/, 'medium'],
  [/^(dimensions?|size|measurements?|overall)$/, 'dimensions'],
  [/^(accession( number| no\.?)?|object number|inventory( number| no\.?)?|catalog(ue)? (number|no\.?)|object id|id number|call number|reference( code)?)$/, 'archiveLocation'],
  [/^(credit( line)?|provenance|gift of)$/, 'credit'],
  [/^(culture|period|dynasty|movement|style|nationality)$/, 'culture'],
  [/^(place( made| of origin)?|origin|geography|country|location made)$/, 'place'],
  [/^(object type|type|classification|genre|format|object name|work type)$/, 'genre'],
  [/^(publisher|published by|label|record label|network|studio)$/, 'publisher'],
  [/^(runtime|running time|duration|length)$/, 'runningTime'],
  [/^(language)$/, 'language'],
  [/^(repository|collection|department|holding institution|archive)$/, 'collection']
];

// Labels without a colon ("Date" on one line, the value on the next) are a weaker signal,
// so they only count for fields where the label word is clear.
const NOCOLON_OK = new Set(['creator', 'date', 'medium', 'dimensions', 'archiveLocation', 'credit']);

/** Only the label/value pairs that are citation fields (Artist, Date, Medium, …), without repeats. */
export function knownLabelPairs(pairs) {
  const out = [];
  const seen = new Set();
  for (const [l, v, kind] of pairs || []) {
    const key = l.toLowerCase().replace(/\s+/g, ' ').trim();
    const hit = LABELS.find(([re]) => re.test(key));
    if (!hit || (kind === 'nocolon' && !NOCOLON_OK.has(hit[1]))) continue;
    const k = `${key}|${v.toLowerCase()}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push([l, v]);
  }
  return out;
}

export function labelFields(pairs) {
  const out = {};
  // Labels from page markup first, then "Label: value" text, then labels without a colon.
  const order = { markup: 0, text: 1, nocolon: 2 };
  const sorted = [...(pairs || [])].sort((a, b) => (order[a[2]] ?? 0) - (order[b[2]] ?? 0));
  for (const [l, v, kind] of sorted) {
    const key = l.toLowerCase().replace(/\s+/g, ' ').trim();
    for (const [re, field] of LABELS) {
      if (re.test(key)) {
        if (kind === 'nocolon' && !NOCOLON_OK.has(field)) break;
        if (field === 'creator' || field === 'director' || field === 'performer') (out[field] ||= []).push(v);
        else if (!out[field]) out[field] = v;
        break;
      }
    }
  }
  return out;
}

const ORG_WORDS = /\b(inc|llc|ltd|museum|news|staff|team|press|university|college|department|ministry|agency|council|association|society|foundation|institute|editors?|newsroom|desk|reporters?|wire|associated|group|company|corp|bureau|office|library|gallery|archives?|board|commission|committee|authority|service|administration|center|centre|government|city|county|state|federal|national|international|organi[sz]ation|program|programme|project|initiative|coalition|network|trust|fund|channel|studios?|productions?|media|records|podcast|radio|tv|television|official)\b/i;

/**
 * Museum-style maker lines: "Frederic Edwin Church, American, 1826–1900" or
 * "Frederic Edwin Church (American, 1826–1900)" -> "Frederic Edwin Church".
 * An inverted name "Church, Frederic Edwin, 1826–1900" stays "Church, Frederic Edwin".
 */
export function cleanMakerName(s) {
  let v = String(s || '').replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
  const parts = v.split(/\s*,\s*/);
  if (parts.length > 1 && parts.slice(1).some((p) => /\d{3,4}/.test(p))) {
    const firstIsOneWord = !/\s/.test(parts[0]);
    v = firstIsOneWord && parts[1] && !/\d/.test(parts[1]) && !/^[A-Z][a-z]+(an|ian|ese|ish|ch|i)$/.test(parts[1])
      ? `${parts[0]}, ${parts[1]}` : parts[0];
  }
  return v.replace(/^(attributed to|workshop of|circle of|follower of)\s+/i, '').trim();
}

/** Split a byline like "By Jane Doe and John Smith" into names. */
export function splitByline(s) {
  const clean = String(s || '').replace(/\s+/g, ' ').replace(/^(by|from|words by|written by)\s+/i, '')
    .replace(/\s*[|•·].*$/, '').replace(/\s+(updated|published|posted)\b.*$/i, '').trim();
  if (!clean || clean.length > 150) return [];
  return clean.split(/\s*(?:,\s*and\s+|\band\b|&|,|;)\s*/i).map((x) => x.trim()).filter((x) => x && x.length <= 60);
}

function toCslName(name, org) {
  const n = String(name).replace(/\s+/g, ' ').trim();
  if (!n) return null;
  if (org || ORG_WORDS.test(n) || (!n.includes(',') && n.split(' ').length > 4)) return { literal: n };
  return splitName(n);
}

function dedupeNames(list) {
  const seen = new Set();
  return list.filter((p) => {
    const k = (p.literal || `${p.family}|${p.given}`).toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

const MONTH_NUM = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const monthNum = (w) => MONTH_NUM[String(w || '').toLowerCase().slice(0, 4)] || MONTH_NUM[String(w || '').toLowerCase().slice(0, 3)];

/** CSL date from ISO, "2013/07/31", "July 31, 2013", "31 July 2013", "March 2024"; keeps "ca. 1890" as raw text. */
export function parseDate(s) {
  const str = String(s || '').trim();
  if (!str) return undefined;
  const parts = (y, mo, d) => ({ 'date-parts': [[y, mo, d].filter(Boolean).map(Number)] });
  let m = str.match(/^(\d{4})(?:[-/.](\d{1,2})(?:[-/.](\d{1,2}))?)?(?:[T\s]|$)/);
  if (m) return parts(m[1], m[2], m[3]);
  if (/\b(c|ca|circa|about|before|after)\.?\s/i.test(str) || /\d{4}\s*[-–]\s*\d{2,4}/.test(str)) return { raw: str, literal: str };
  m = str.match(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/);
  if (m && monthNum(m[1])) return parts(m[3], monthNum(m[1]), m[2]);
  m = str.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})\b/);
  if (m && monthNum(m[2])) return parts(m[3], monthNum(m[2]), m[1]);
  m = str.match(/^([A-Za-z]{3,9})\.?\s+(\d{4})$/);
  if (m && monthNum(m[1])) return parts(m[2], monthNum(m[1]));
  return { raw: str, literal: str };
}

/** A date in the URL path: /2024/09/18/ or /2024/09/ */
export function urlDate(url) {
  const m = String(url || '').match(/\/((?:19|20)\d{2})[/-](0?[1-9]|1[0-2])(?:[/-](0?[1-9]|[12]\d|3[01]))?(?:[/-]|$)/);
  return m ? [m[1], m[2].padStart(2, '0'), m[3] && m[3].padStart(2, '0')].filter(Boolean).join('-') : '';
}

/** Best date from the visible text: "published" lines first, then unlabeled short lines, never "updated". */
export function bestTextDate(textDates) {
  const list = textDates || [];
  return (list.find((d) => d.label === 'published') || list.find((d) => !d.label) || null);
}

/** "PT1H4M13S" -> "1:04:13" */
export function isoDuration(s) {
  const m = String(s || '').match(/^P(?:\d+D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/i);
  if (!m || (!m[1] && !m[2] && !m[3])) return String(s || '');
  const h = Number(m[1] || 0);
  const min = Number(m[2] || 0);
  const sec = Math.round(Number(m[3] || 0));
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(min)}:${pad(sec)}` : `${min}:${pad(sec)}`;
}

/** Remove " | Site name" / " - Site name" from a title. */
export function stripSiteName(title, site) {
  let t = String(title || '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  const seps = /\s+[|–—\-:·•]\s+/;
  if (site) {
    const parts = t.split(seps);
    const s = site.toLowerCase();
    if (parts.length > 1) {
      const keep = parts.filter((p) => p.toLowerCase() !== s && !s.includes(p.toLowerCase()) && !p.toLowerCase().includes(s));
      if (keep.length && keep.length < parts.length) t = keep.join(' - ');
    }
  }
  return t;
}

const NEWS_HOST = /(^|\.)(nytimes|washingtonpost|theguardian|bbc|cnn|reuters|apnews|npr|wsj|latimes|usatoday|nbcnews|cbsnews|abcnews|foxnews|aljazeera|bloomberg|politico|axios|theatlantic|newyorker|time|economist|ft|independent|telegraph|vox|propublica|dallasnews|chicagotribune|bostonglobe|sfchronicle|texastribune)\.|(news|times|post|herald|tribune|gazette|chronicle|journal|observer|courier|daily)/i;
const BLOG_HOST = /(^|\.)(medium\.com|substack\.com|wordpress\.com|blogspot\.com|tumblr\.com|ghost\.io|blogger\.com)$|blog/i;

/**
 * Guess the Zotero item type from what the page says about itself.
 * Returns { itemType, why }.
 */
export function guessItemType(raw, ld, lab) {
  const host = raw.host || '';
  const m = (k) => (raw.meta?.[k] || [])[0] || '';
  const t = types(ld);
  const has = (...names) => t.some((x) => names.includes(x));

  if (/(^|\.)(youtube\.com|youtu\.be|vimeo\.com|dailymotion\.com|tiktok\.com)$/.test(host)) return { itemType: 'videoRecording', why: 'video website' };
  if (/(^|\.)wikipedia\.org$/.test(host)) return { itemType: 'encyclopediaArticle', why: 'Wikipedia' };
  if (/(^|\.)(reddit\.com|x\.com|twitter\.com|bsky\.app|threads\.net|mastodon\.social|news\.ycombinator\.com)$/.test(host)) return { itemType: 'forumPost', why: 'social or forum website' };
  if (/(^|\.)github\.com$|(^|\.)gitlab\.com$/.test(host)) return { itemType: 'computerProgram', why: 'code website' };
  if (/podcasts\.apple\.com|open\.spotify\.com\/episode|(^|\.)podbean\.com$|(^|\.)buzzsprout\.com$/.test(host + (raw.url || '').replace(/^https?:\/\/[^/]+/, ''))) return { itemType: 'podcast', why: 'podcast website' };

  if (m('citation_journal_title')) return { itemType: 'journalArticle', why: 'journal citation tags' };
  if (m('citation_conference_title')) return { itemType: 'conferencePaper', why: 'conference citation tags' };
  if (m('citation_dissertation_institution')) return { itemType: 'thesis', why: 'thesis citation tags' };
  if (m('citation_technical_report_institution')) return { itemType: 'report', why: 'report citation tags' };
  if (m('citation_book_title') && m('citation_title')) return { itemType: 'bookSection', why: 'book chapter citation tags' };

  if (has('ScholarlyArticle', 'MedicalScholarlyArticle')) return { itemType: 'journalArticle', why: 'page says it is a scholarly article' };
  if (has('NewsArticle', 'ReportageNewsArticle', 'AnalysisNewsArticle', 'OpinionNewsArticle', 'ReviewNewsArticle', 'BackgroundNewsArticle')) return { itemType: 'newspaperArticle', why: 'page says it is a news article' };
  if (has('BlogPosting', 'LiveBlogPosting')) return { itemType: 'blogPost', why: 'page says it is a blog post' };
  if (has('SocialMediaPosting', 'DiscussionForumPosting')) return { itemType: 'forumPost', why: 'page says it is a post' };
  if (has('VisualArtwork', 'Painting', 'Sculpture', 'Photograph', 'Drawing', 'Poster')) return { itemType: 'artwork', why: 'page says it is an artwork' };
  if (has('Movie')) return { itemType: 'film', why: 'page says it is a film' };
  if (has('TVEpisode')) return { itemType: 'tvBroadcast', why: 'page says it is a TV episode' };
  if (has('RadioEpisode')) return { itemType: 'radioBroadcast', why: 'page says it is a radio episode' };
  if (has('PodcastEpisode')) return { itemType: 'podcast', why: 'page says it is a podcast episode' };
  if (has('VideoObject')) return { itemType: 'videoRecording', why: 'page says it is a video' };
  if (has('MusicRecording', 'AudioObject')) return { itemType: 'audioRecording', why: 'page says it is a recording' };
  if (has('Book')) return { itemType: 'book', why: 'page says it is a book' };
  if (has('Chapter')) return { itemType: 'bookSection', why: 'page says it is a chapter' };
  if (has('Report')) return { itemType: 'report', why: 'page says it is a report' };
  if (has('Thesis')) return { itemType: 'thesis', why: 'page says it is a thesis' };
  if (has('Dataset')) return { itemType: 'dataset', why: 'page says it is a dataset' };
  if (has('SoftwareApplication', 'SoftwareSourceCode')) return { itemType: 'computerProgram', why: 'page says it is software' };
  if (has('Legislation')) return { itemType: 'statute', why: 'page says it is legislation' };
  if (has('Map')) return { itemType: 'map', why: 'page says it is a map' };

  if ((lab.medium && (lab.dimensions || lab.archiveLocation)) || (lab.archiveLocation && (lab.creator || lab.culture))) {
    return { itemType: 'artwork', why: 'museum object details on the page' };
  }

  const og = m('og:type');
  if (/^video\./.test(og)) return { itemType: 'videoRecording', why: 'page says it is a video' };
  if (/^music\./.test(og)) return { itemType: 'audioRecording', why: 'page says it is music' };
  if (og === 'book') return { itemType: 'book', why: 'page says it is a book' };
  if (og === 'article' || has('Article') || m('article:published_time')) {
    if (BLOG_HOST.test(host)) return { itemType: 'blogPost', why: 'article on a blog website' };
    if (NEWS_HOST.test(host)) return { itemType: 'newspaperArticle', why: 'article on a news website' };
    return { itemType: 'webpage', why: 'article on a website (check the type)' };
  }
  return { itemType: 'webpage', why: 'no specific type found' };
}

/** Does the page look like a published scholarly work (worth a Crossref title search)? */
export function looksScholarly(raw) {
  const m = raw.meta || {};
  const ld = mainLdNode(raw.jsonld);
  return Boolean(m.citation_title || m['dc.title'] || m['prism.publicationname'] ||
    types(ld).some((t) => /ScholarlyArticle|Book|Chapter|Thesis|Report/.test(t)));
}

/**
 * Build CSL-JSON (plus extra hints) from scrapePage() output.
 * Returns { csl, itemType, why }.
 */
export function recordToCsl(raw) {
  const meta = raw.meta || {};
  const m = (k) => meta[k] || [];
  const mi = (k) => raw.micro?.[k] || [];
  const ld = mainLdNode(raw.jsonld) || {};
  const lab = labelFields(raw.labels);

  const sources = {};
  let [site, siteSrc] = pick([m('og:site_name'), 'Open Graph'], [ldName(ld.publisher), 'schema.org data'],
    [m('application-name'), 'app name tag'], [m('apple-mobile-web-app-title'), 'app name tag'],
    [m('citation_publisher'), 'citation tags'], [raw.logoAlt, 'site logo'], [raw.copyright, 'copyright line']);
  if (!site) {
    // "Article title — Site Name": use the part of the tab title that is not the article title.
    const heading = (raw.h1 || '').toLowerCase();
    const parts = (raw.docTitle || '').split(/\s+[|\u2013\u2014\-·•]\s+/).map((x) => x.trim()).filter(Boolean);
    const other = parts.length === 2 && heading ? parts.find((x) => x.toLowerCase() !== heading) : '';
    const ok = other && other.length <= 50 && parts.some((x) => x.toLowerCase() === heading);
    site = ok ? other : raw.host;
    siteSrc = ok ? 'tab title' : 'web address';
  }
  sources.site = siteSrc;
  const guess = guessItemType(raw, mainLdNode(raw.jsonld), lab);

  // Title
  let [title, titleSrc] = pick([m('citation_title'), 'citation tags'], [ld.headline, 'schema.org data'], [ld.name, 'schema.org data'],
    [m('dc.title'), 'Dublin Core'], [m('dcterms.title'), 'Dublin Core'], [m('og:title'), 'Open Graph'],
    [m('twitter:title'), 'Twitter card'], [m('name'), 'microdata'], [mi('name'), 'microdata'], [mi('headline'), 'microdata'],
    [raw.h1, 'page heading'],
    [stripSiteName(raw.docTitle, site).toLowerCase() === String(site).toLowerCase() ? '' : raw.docTitle, 'tab title'],
    [raw.heading, 'first heading']);
  title = stripSiteName(title, site);
  sources.title = titleSrc;

  // Creators: the first source that has any wins.
  let people = [];
  let peopleSrc = '';
  const tryPeople = (list, src) => {
    if (people.length) return;
    const got = list.filter(Boolean);
    if (got.length) {
      people = got;
      peopleSrc = src;
    }
  };
  tryPeople(m('citation_author').map((n) => toCslName(n)), 'citation tags');
  tryPeople(ldPeople(ld.author || ld.creator).map((p) => toCslName(p.name, p.org)), 'schema.org data');
  tryPeople([...m('dc.creator'), ...m('dcterms.creator')].map((n) => toCslName(n)), 'Dublin Core');
  tryPeople((lab.creator || []).flatMap((v) => v.split(/\s*(?:;|\band\b|&)\s*/)).map(cleanMakerName).filter(Boolean).map((n) => toCslName(n)), 'labels on the page');
  tryPeople([...mi('author'), ...mi('creator')].flatMap(splitByline).map((n) => toCslName(n)), 'microdata');
  tryPeople([...m('author'), ...m('article:author'), ...m('parsely-author'), ...m('sailthru.author')]
    .filter((a) => !/^https?:\/\//.test(a)).flatMap(splitByline).map((n) => toCslName(n)), 'author meta tag');
  tryPeople(splitByline(raw.byline).map((n) => toCslName(n)), 'byline');
  tryPeople((raw.textBylines || []).slice(0, 1).flatMap(splitByline).map((n) => toCslName(n)), 'page text ("By …")');
  tryPeople((raw.authorLinks || []).slice(0, 4).map((n) => toCslName(n)), 'author page links');
  sources.creators = peopleSrc;
  if (['videoRecording', 'podcast', 'forumPost'].includes(guess.itemType)) {
    people = people.filter(Boolean).map((p) => (p.literal ? p : { literal: [p.given, p.family].filter(Boolean).join(' ') }));
  }
  people = dedupeNames(people.filter(Boolean))
    .filter((p) => !(p.literal && site && p.literal.toLowerCase() === site.toLowerCase()));

  const directors = (lab.director || []).flatMap(splitByline).map((n) => toCslName(n)).filter(Boolean);
  const performers = (lab.performer || []).flatMap(splitByline).map((n) => toCslName(n)).filter(Boolean);

  // Date
  const textDate = bestTextDate(raw.textDates);
  const [dateStr, dateSrc] = pick([m('citation_publication_date'), 'citation tags'], [m('citation_date'), 'citation tags'],
    [ld.datePublished, 'schema.org data'], [ld.dateCreated, 'schema.org data'], [m('dc.date'), 'Dublin Core'],
    [m('dcterms.issued'), 'Dublin Core'], [m('dcterms.created'), 'Dublin Core'], [m('article:published_time'), 'Open Graph'],
    [m('datepublished'), 'microdata'], [m('uploaddate'), 'microdata'], [mi('datepublished'), 'microdata'], [mi('uploaddate'), 'microdata'],
    [lab.date, 'labels on the page'], [m('date'), 'date meta tag'], [raw.time, 'time tag'],
    [textDate?.text, textDate?.label === 'published' ? 'page text ("Published …")' : 'page text'],
    [urlDate(raw.url), 'web address']);
  sources.date = dateSrc;

  // Container (journal / book / website / channel …)
  const pages = [first(m('citation_firstpage')), first(m('citation_lastpage'))].filter(Boolean).join('-');
  let container = first(m('citation_journal_title'), m('citation_conference_title'), m('citation_book_title'),
    m('prism.publicationname'), ldName(ld.isPartOf), ldName(ld.partOfSeries));
  const websiteish = ['webpage', 'blogPost', 'newspaperArticle', 'magazineArticle', 'forumPost', 'encyclopediaArticle', 'videoRecording', 'podcast', 'audioRecording'];
  if (!container && guess.itemType === 'newspaperArticle') container = first(ldName(ld.publisher), site);
  if (!container && websiteish.includes(guess.itemType)) container = site;
  if (guess.itemType === 'encyclopediaArticle' && /wikipedia/i.test(raw.host)) container = 'Wikipedia';
  if (guess.itemType === 'videoRecording' && /youtube|youtu\.be/.test(raw.host)) container = 'YouTube';

  const language = first(m('citation_language'), ld.inLanguage && ldName(ld.inLanguage), m('dc.language'),
    lab.language, raw.lang, first(m('og:locale')).replace('_', '-'));

  const extra = [];
  if (lab.credit) extra.push(`Credit line: ${lab.credit}`);
  if (lab.culture) extra.push(`Culture/period: ${lab.culture}`);
  if (lab.collection && guess.itemType === 'artwork') extra.push(`Collection: ${lab.collection}`);
  if (lab.genre && guess.itemType === 'artwork') extra.push(`Object type: ${lab.genre}`);

  const csl = {
    title,
    author: people,
    director: directors.length ? directors : undefined,
    performer: performers.length ? performers : undefined,
    issued: parseDate(dateStr),
    'container-title': container,
    publisher: first(m('citation_publisher'), m('citation_technical_report_institution'), m('citation_dissertation_institution'),
      m('dc.publisher'), lab.publisher, ldName(ld.publisher), guess.itemType === 'webpage' || site === raw.host ? '' : site),
    'publisher-place': lab.place,
    volume: first(m('citation_volume'), m('prism.volume')),
    issue: first(m('citation_issue'), m('prism.number')),
    page: pages,
    ISSN: m('citation_issn'),
    ISBN: m('citation_isbn'),
    DOI: undefined,
    abstract: first(m('citation_abstract'), m('dc.description'), ld.description, m('description'), m('og:description'), m('twitter:description')),
    language,
    URL: first(raw.canonical, m('og:url'), raw.url),
    genre: first(lab.genre, typeof ld.artform === 'string' ? ld.artform : '', typeof ld.genre === 'string' ? ld.genre : ''),
    section: first(m('article:section'), typeof ld.articleSection === 'string' ? ld.articleSection : ''),
    medium: first(lab.medium, ld.artMedium, ld.material && ldName(ld.material)),
    dimensions: lab.dimensions || [ldName(ld.height), ldName(ld.width)].filter(Boolean).join(' × '),
    archive: guess.itemType === 'artwork' ? first(lab.collection, site) : '',
    archive_location: lab.archiveLocation || '',
    number: first(m('citation_technical_report_number'), ld.episodeNumber ? String(ld.episodeNumber) : ''),
    _runningTime: isoDuration(first(ld.duration, m('duration'), mi('duration'), lab.runningTime)),
    _extra: extra,
    _site: site
  };
  const where = container || csl.archive;
  sources.container = where ? (where === site ? siteSrc : (csl.archive && lab.collection ? 'labels on the page' : 'page data')) : '';
  return { csl, itemType: guess.itemType, why: guess.why, sources };
}
