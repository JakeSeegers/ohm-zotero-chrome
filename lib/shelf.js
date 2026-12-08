// The reading shelf: pages saved "for reading", shown on the bookshelf page.
// Stored in chrome.storage.local (this computer). Pure helpers first, so the tests can run them.

export const SHELF_KEY = 'shelf';
export const MAX_SHELF = 500;

/** Same page? Ignore http/https, "www.", a trailing slash and the #fragment. */
export function sameUrl(a, b) {
  const norm = (u) => String(u || '').replace(/^https?:\/\/(www\.)?/i, '').replace(/#.*$/, '').replace(/\/$/, '').toLowerCase();
  return norm(a) === norm(b);
}

/** Add a page to the front of the list. A page that is already there moves to the front and is unread again. */
export function addTo(list, page, now = Date.now()) {
  const old = list.find((b) => sameUrl(b.url, page.url));
  const book = {
    url: page.url,
    title: String(page.title || page.url).slice(0, 300),
    site: siteName(page.url),
    favIconUrl: /^https:/i.test(page.favIconUrl || '') ? page.favIconUrl : '',
    addedAt: old?.addedAt || now,
    read: false,
    readAt: null
  };
  return { list: [book, ...list.filter((b) => b !== old)].slice(0, MAX_SHELF), existed: !!old };
}

export function siteName(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

export async function getShelf() {
  const { [SHELF_KEY]: list } = await chrome.storage.local.get(SHELF_KEY);
  return Array.isArray(list) ? list : [];
}

export async function addToShelf(page) {
  const { list, existed } = addTo(await getShelf(), page);
  await chrome.storage.local.set({ [SHELF_KEY]: list });
  return { existed, book: list[0] };
}

export async function updateBook(url, change) {
  const list = (await getShelf()).map((b) => (sameUrl(b.url, url) ? { ...b, ...change } : b));
  await chrome.storage.local.set({ [SHELF_KEY]: list });
}

export async function removeBook(url) {
  const list = (await getShelf()).filter((b) => !sameUrl(b.url, url));
  await chrome.storage.local.set({ [SHELF_KEY]: list });
}
