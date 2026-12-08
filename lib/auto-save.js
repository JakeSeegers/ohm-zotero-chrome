// Automatic save: the popup's steps without the popup, for a gesture from the phone.
//
//   1. Find an identifier on the page (or in the PDF) and look up its official record.
//   2. With no identifier, build the item from the page's own data.
//   3. Ask the AI to fill empty or doubtful fields (only answers whose quote is on the page).
//   4. Look for an official record with what is now known. Use it only if it is a strong match.
//   5. If the item is already in the library, do not save it.
//   6. Save, with the page link attached when the item came from an official record.
//
// All network and browser work is passed in as `deps`, so the tests can run this in Node.

import { containerField, WEAK_SOURCE, NO_OFFICIAL_SEARCH, BOOK_TYPES } from './fields.js';
import { splitName, titleSimilarity } from './sources.js';

const ID_NAMES = { doi: 'DOI', arxiv: 'arXiv ID', pmid: 'PubMed ID', pmcid: 'PMCID', isbn: 'ISBN' };
const STRONG_TITLE = 0.9; // an ID or match must have a title at least this close to be used without a check

const strip = (s) => String(s || '').replace(/<[^>]+>/g, '').trim();

/** Zotero creators from the AI's creators ([{ name, role }]). */
export function aiCreators(list, creatorTypes) {
  const primary = (creatorTypes || [])[0] || 'author';
  return list.map((c) => {
    if (c.role === 'organization') return { creatorType: primary, name: c.name };
    const n = splitName(c.name);
    return n?.family ? { creatorType: primary, lastName: n.family, firstName: n.given || '' } : { creatorType: primary, name: c.name };
  });
}

/**
 * Put the AI's accepted answers into an item, like "Fill gaps with AI" in the popup:
 * only into fields that are empty, have no known source, or have a weak source.
 * Returns the names of the fields it filled.
 */
export function applyAi(item, accepted, sources = {}, creatorTypes = []) {
  const filled = [];
  const canFill = (key, value) => !String(value || '').trim() || !sources[key] || WEAK_SOURCE.test(sources[key]);
  if (accepted.title && 'title' in item && canFill('title', item.title)) {
    item.title = accepted.title.value;
    filled.push('title');
  }
  if (accepted.creators?.length && canFill('creators', (item.creators || []).length ? 'x' : '')) {
    item.creators = aiCreators(accepted.creators, creatorTypes);
    filled.push('creators');
  }
  if (accepted.date && 'date' in item && canFill('date', item.date)) {
    item.date = accepted.date.value;
    filled.push('date');
  }
  const where = accepted.container || accepted.publisher;
  const cf = containerField(item);
  if (where && cf && canFill('container', item[cf[0]])) {
    item[cf[0]] = where.value;
    filled.push(cf[1].toLowerCase());
  }
  return filled;
}

/**
 * @param {object} target  { url, title }
 * @param {object} deps
 *   scan(): Promise<{ id?, record?, pdf? }>   what the page has (pdf: { ids, csl, itemType, why, sources, context })
 *   titleOnPage?(title): boolean   for a PDF: is this title on page 1 (an ID in the text can belong to a cited work)
 *   lookup({ id, pageUrl }), pageItem({ csl, itemType, pageUrl }), recordToCsl(record), pageContext(record)
 *   aiReady(): Promise<boolean>, aiFill({ context }): Promise<{ accepted, rejected, provider }>
 *   titleSearch(meta), bookSearch(meta), findDuplicates(item), save({ item, attach, collectionKey, tags })
 *   settings: { collectionKey?, tags? }, progress?(text)
 * @returns {Promise<{ status: 'saved'|'duplicate'|'failed', title?, from?, key?, notes: string[], error? }>}
 */
export async function autoSave(target, deps) {
  const notes = [];
  const progress = (t) => deps.progress?.(t);
  try {
    if (!target?.url || !/^(https?|file):/i.test(target.url)) throw new Error('This tab has no web page to save.');
    progress('Reading the page…');
    const scan = (await deps.scan()) || {};

    // 1. An identifier on the page or in the PDF.
    let data = null;
    const ids = scan.id ? [scan.id] : (scan.pdf?.ids || []).slice(0, 3);
    for (const id of ids) {
      progress(`Looking up the ${ID_NAMES[id.kind] || 'ID'}…`);
      const r = await deps.lookup({ id, pageUrl: target.url }).catch(() => null);
      if (r?.kind !== 'item') continue;
      // An ID from PDF text can belong to a work the PDF only cites.
      if (id.check && deps.titleOnPage && !deps.titleOnPage(r.item.title)) continue;
      data = r;
      notes.push(`${ID_NAMES[id.kind]} found in ${id.source || 'the page'}`);
      break;
    }

    // 2. The page's (or the PDF's) own data.
    if (!data) {
      let built = null;
      if (scan.pdf?.csl) built = { csl: scan.pdf.csl, itemType: scan.pdf.itemType, why: scan.pdf.why, sources: scan.pdf.sources, context: scan.pdf.context };
      else if (scan.record) {
        const c = deps.recordToCsl(scan.record);
        built = { ...c, context: deps.pageContext(scan.record) };
      }
      if (!built) throw new Error('This page cannot be read and has no ID. Open the popup on it to save it by hand.');
      progress("Building the citation from the page's own data…");
      const r = await deps.pageItem({ csl: built.csl, itemType: built.itemType, pageUrl: target.url });
      data = { ...r, sources: built.sources || {}, aiContext: built.context };
      notes.push("built from the page's own data");

      // 3. The AI fills gaps.
      let accepted = {};
      if (data.aiContext && (await deps.aiReady())) {
        progress('Asking the AI to fill gaps…');
        try {
          const ai = await deps.aiFill({ context: data.aiContext });
          accepted = ai.accepted || {};
          const filled = applyAi(data.item, accepted, data.sources, data.creatorTypes);
          notes.push(filled.length ? `${ai.provider} filled ${filled.join(', ')}` : `${ai.provider} found nothing new`);
          if (ai.rejected?.length) notes.push(`${ai.rejected.length} AI answer(s) dropped (quote not on the page)`);
        } catch (e) {
          notes.push(`AI step failed: ${e.message || e}`);
        }
      }

      // 4. An official record, only if it is clearly the same work.
      const official = await findStrongRecord(data, accepted, scan, target, deps, progress);
      if (official) {
        data = official.data;
        notes.push(official.note);
      }
    }

    // 5. Already in the library?
    const item = data.item;
    if ('title' in item && !strip(item.title)) throw new Error('No title was found. Open the popup on this page to save it by hand.');
    progress('Checking the library for a copy…');
    let dups = [];
    try {
      dups = await deps.findDuplicates(item);
    } catch {
      dups = data.duplicates || [];
    }
    if (dups.length) {
      return { status: 'duplicate', title: strip(item.title), from: data.from, notes, duplicates: dups.map((d) => strip(d.data?.title) || d.key) };
    }

    // 6. Save.
    progress('Saving to Zotero…');
    const pageIsDoiLink = /^https?:\/\/(dx\.)?doi\.org\//i.test(target.url);
    const attach = data.id && !pageIsDoiLink ? { url: target.url, title: target.title || target.url } : null;
    const { collectionKey, tags } = deps.settings || {};
    const res = await deps.save({ item, attach, collectionKey: collectionKey || '', tags: tags || [] });
    if (res.attachError) notes.push(`the page link was not attached: ${res.attachError}`);
    return { status: 'saved', title: strip(item.title), from: data.from, key: res.key, notes };
  } catch (e) {
    return { status: 'failed', error: e?.message || String(e), notes };
  }
}


async function findStrongRecord(data, accepted, scan, target, deps, progress) {
  const title = strip(data.item.title);
  if (!title) return null;
  // IDs that the AI found on the page.
  for (const id of (accepted.ids || []).slice(0, 2)) {
    progress(`Checking the ${ID_NAMES[id.kind]} the AI found…`);
    const r = await deps.lookup({ id, pageUrl: target.url }).catch(() => null);
    if (r?.kind === 'item' && titleSimilarity(r.item.title, title) >= STRONG_TITLE) {
      return { data: r, note: `official record from the ${ID_NAMES[id.kind]} the AI found` };
    }
  }
  const type = data.itemType;
  const suggested = accepted.itemType?.value;
  if (NO_OFFICIAL_SEARCH.has(type) || NO_OFFICIAL_SEARCH.has(suggested)) return null;
  const authors = (data.item.creators || []).map((c) => c.lastName || c.name).filter(Boolean);
  const meta = { title, authors, year: (String(data.item.date || '').match(/\b(1[5-9]\d\d|20\d\d)\b/) || [])[1] || '' };
  progress('Looking for an official record…');
  const searches = [deps.titleSearch(meta).catch(() => [])];
  if (BOOK_TYPES.has(type) || BOOK_TYPES.has(suggested)) searches.push(deps.bookSearch(meta).catch(() => []));
  const found = (await Promise.all(searches)).flat().filter((m) => m.level === 'strong');
  for (const m of found.slice(0, 2)) {
    const id = m.id || (m.isbn ? { kind: 'isbn', value: m.isbn } : { kind: 'doi', value: m.doi });
    const r = await deps.lookup({ id, pageUrl: target.url }).catch(() => null);
    if (r?.kind === 'item' && titleSimilarity(r.item.title, title) >= STRONG_TITLE) {
      return { data: r, note: `strong ${m.isbn ? 'Open Library' : 'Crossref'} match (${m.reasons?.join(', ') || 'title, year and author agree'})` };
    }
  }
  return null;
}
