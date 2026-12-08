// Item field helpers shared by the popup and the automatic (gesture) save.

/** Fields that say where a work appeared, with a label for the form. */
export const CONTAINER_FIELDS = [
  ['publicationTitle', 'Publication'], ['bookTitle', 'Book title'], ['proceedingsTitle', 'Proceedings'],
  ['blogTitle', 'Blog'], ['websiteTitle', 'Website'], ['encyclopediaTitle', 'Encyclopedia'],
  ['dictionaryTitle', 'Dictionary'], ['forumTitle', 'Forum / site'], ['programTitle', 'Program'],
  ['repository', 'Repository'], ['archive', 'Museum / archive'], ['studio', 'Studio / channel'],
  ['institution', 'Institution'], ['university', 'University'], ['publisher', 'Publisher']
];

/** The "where" field of an item: [fieldName, label], or null. */
export function containerField(item) {
  // Every type has an "archive" field, so only artworks use it as their "where".
  if (item.itemType === 'artwork') return ['archive', 'Museum / archive'];
  return CONTAINER_FIELDS.find(([f]) => f !== 'archive' && Object.prototype.hasOwnProperty.call(item, f)) || null;
}

// Sources that are only a guess: the AI may replace these.
export const WEAK_SOURCE = /page text|web address|tab title|first heading|biggest text|author page links|site logo|copyright/;

// Types that Crossref and Open Library do not hold.
export const NO_OFFICIAL_SEARCH = new Set(['artwork', 'videoRecording', 'film', 'tvBroadcast', 'radioBroadcast', 'podcast', 'audioRecording', 'forumPost', 'interview', 'letter', 'map', 'computerProgram']);
export const BOOK_TYPES = new Set(['book', 'bookSection']);
