// What a gesture from the phone can do. The options page maps each gesture to one command.

export const COMMANDS = [
  { id: 'none', label: '(nothing)' },
  { id: 'save_zotero', label: 'Save this page to Zotero (automatic: look up, AI, save)' },
  { id: 'read_later', label: 'Add this page to the reading shelf' },
  { id: 'mark_read', label: 'Mark this page as read (reading shelf)' },
  { id: 'open_shelf', label: 'Open the bookshelf' },
  { id: 'open_zotero', label: 'Open the Zotero web library' }
];
/** Short labels for the phone's gesture list. */
export const SHORT_LABELS = {
  none: '',
  save_zotero: 'Save this page to Zotero',
  read_later: 'Add this page to the reading shelf',
  mark_read: 'Mark this page as read',
  open_shelf: 'Open the bookshelf',
  open_zotero: 'Open the Zotero web library'
};
export const COMMAND_IDS = new Set(COMMANDS.map((c) => c.id));

/** The phone's built-in gestures. Custom gestures are added when they first arrive. */
export const DEFAULT_GESTURES = { circle: 'Circle', flick_right: 'Flick right', flick_left: 'Flick left', twist: 'Twist' };

export const DEFAULT_MAP = { circle: 'save_zotero', flick_right: 'read_later', flick_left: 'open_shelf', twist: 'none' };

/** The command for a gesture, from a saved map (or the default map). */
export function commandFor(gesture, map) {
  const m = map && typeof map === 'object' ? map : DEFAULT_MAP;
  const c = gesture in m ? m[gesture] : DEFAULT_MAP[gesture];
  return COMMAND_IDS.has(c) ? c : 'none';
}

export const PHONE_PAGE = 'https://jakeseegers.github.io/SharpAxeMethod/phone/';
