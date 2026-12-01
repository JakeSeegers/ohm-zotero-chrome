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
  const addLabel = (l, v) => {
    l = (l || '').replace(/\s*[:：]\s*$/, '').trim();
    v = (v || '').trim();
    if (l && v && l.length <= 40 && v.length <= 400 && l.toLowerCase() !== v.toLowerCase()) labels.push([l, v]);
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

  return {
    url: location.href,
    host: location.hostname.replace(/^www\./, ''),
    lang: document.documentElement.getAttribute('lang') || '',
    docTitle: document.title || '',
    h1: text(document.querySelector('h1')),
    canonical,
    byline: cap(text(bylineEl), 300),
    time: timeEl?.getAttribute('datetime') || '',
    meta,
    jsonld: jsonld.slice(0, 40),
    micro,
    labels: labels.slice(0, 200)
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

export function labelFields(pairs) {
  const out = {};
  for (const [l, v] of pairs || []) {
    const key = l.toLowerCase().replace(/\s+/g, ' ').trim();
    for (const [re, field] of LABELS) {
      if (re.test(key)) {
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

/** CSL date from ISO, "2013/07/31", "July 31, 2013", … ; keeps free text like "ca. 1890" as raw. */
export function parseDate(s) {
  const str = String(s || '').trim();
  if (!str) return undefined;
  let m = str.match(/^(\d{4})(?:[-/.](\d{1,2})(?:[-/.](\d{1,2}))?)?(?:[T\s]|$)/);
  if (m) return { 'date-parts': [[m[1], m[2], m[3]].filter(Boolean).map(Number)] };
  const d = new Date(str);
  if (/[a-z]/i.test(str) && /\b\d{4}\b/.test(str) && !Number.isNaN(d.getTime()) && /\b\d{1,2}\b.*\b\d{4}\b|\b\d{4}\b.*\b\d{1,2}\b/.test(str) && !/\b(c|ca|circa)\.?\s/i.test(str)) {
    return { 'date-parts': [[d.getFullYear(), d.getMonth() + 1, d.getDate()]] };
  }
  return { raw: str, literal: str };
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

  let site = first(m('og:site_name'), ldName(ld.publisher), m('application-name'), m('citation_publisher'));
  if (!site) {
    // "Article title — Site Name": use the part of the tab title that is not the article title.
    const heading = (raw.h1 || '').toLowerCase();
    const parts = (raw.docTitle || '').split(/\s+[|\u2013\u2014\-·•]\s+/).map((x) => x.trim()).filter(Boolean);
    const other = parts.length === 2 && heading ? parts.find((x) => x.toLowerCase() !== heading) : '';
    site = other && other.length <= 50 && parts.some((x) => x.toLowerCase() === heading) ? other : raw.host;
  }
  const guess = guessItemType(raw, mainLdNode(raw.jsonld), lab);

  // Title
  let title = first(m('citation_title'), ld.headline, ld.name, m('dc.title'), m('dcterms.title'), m('og:title'),
    m('twitter:title'), m('name'), mi('name'), mi('headline'), raw.h1, raw.docTitle);
  title = stripSiteName(title, site);

  // Creators: the first source that has any wins.
  let people = [];
  const cit = m('citation_author');
  if (cit.length) people = cit.map((n) => toCslName(n));
  if (!people.length) {
    const lp = ldPeople(ld.author || ld.creator);
    people = lp.map((p) => toCslName(p.name, p.org));
  }
  if (!people.length) people = [...m('dc.creator'), ...m('dcterms.creator')].map((n) => toCslName(n));
  if (!people.length && lab.creator) {
    people = lab.creator.flatMap((v) => v.split(/\s*(?:;|\band\b|&)\s*/)).map(cleanMakerName).filter(Boolean).map((n) => toCslName(n));
  }
  if (!people.length) people = [...mi('author'), ...mi('creator')].flatMap(splitByline).map((n) => toCslName(n));
  if (!people.length) {
    const metaAuthor = [...m('author'), ...m('article:author'), ...m('parsely-author'), ...m('sailthru.author')]
      .filter((a) => !/^https?:\/\//.test(a));
    people = metaAuthor.flatMap(splitByline).map((n) => toCslName(n));
  }
  if (!people.length && raw.byline) people = splitByline(raw.byline).map((n) => toCslName(n));
  if (['videoRecording', 'podcast', 'forumPost'].includes(guess.itemType)) {
    people = people.filter(Boolean).map((p) => (p.literal ? p : { literal: [p.given, p.family].filter(Boolean).join(' ') }));
  }
  people = dedupeNames(people.filter(Boolean))
    .filter((p) => !(p.literal && site && p.literal.toLowerCase() === site.toLowerCase()));

  const directors = (lab.director || []).flatMap(splitByline).map((n) => toCslName(n)).filter(Boolean);
  const performers = (lab.performer || []).flatMap(splitByline).map((n) => toCslName(n)).filter(Boolean);

  // Date
  const dateStr = first(m('citation_publication_date'), m('citation_date'), ld.datePublished, ld.dateCreated,
    m('dc.date'), m('dcterms.issued'), m('dcterms.created'), m('article:published_time'), m('datepublished'),
    m('uploaddate'), mi('datepublished'), mi('uploaddate'), lab.date, m('date'), raw.time);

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
  return { csl, itemType: guess.itemType, why: guess.why };
}
