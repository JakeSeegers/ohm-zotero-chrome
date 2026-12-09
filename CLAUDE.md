# Zotero extension: notes for Claude

This extension is one part of the Sharp Axe app (`JakeSeegers/SharpAxeMethod`). It keeps the reading shelf and the Zotero key, saves pages to Zotero, and runs the Zotero commands of the one gesture list.

Read `CLAUDE.md` in SharpAxeMethod for the user journeys and the rule: walk through the journeys before you call work done, test end to end (the real relay, the extension loaded in Playwright), and hand over one short list and one install.

## How it connects

- `offscreen.js` holds the relay connection (role "display", name "Zotero extension"). It sends gestures and the phone's app messages (`gesture:app`) to the service worker.
- `lib/gesture/background-gestures.js`:
  - Takes the gesture map from the info of "Sharp Axe" or "Display page" (`gesture:displayMap`). The options page only shows the map.
  - Answers the phone: `shelf_get` and `shelf_action` (read, unread, remove, open_computer, save_zotero) → an app message `{ type: "shelf", ... }`. A save adds `message` and `ok`.
  - Answers Sharp Axe pages (`onMessageExternal`, origin `https://jakeseegers.github.io`): `sharpaxe:link`, `sharpaxe:shelf`, `sharpaxe:shelfAction`.
  - Never saves a Sharp Axe page: it uses the last web tab instead (`isGesturePage`).
- `lib/assist.js`: the Claude helpers for Sharp Axe (steps, summary, parse_task). They use the AI settings and key of the extension (`lib/ai.js`). Sharp Axe never gets the key.
- `lib/gesture/relay.js` is a copy of SharpAxeMethod `shared/relay.js`. Keep the two copies the same.
- The extension id is fixed by the `key` in `manifest.json`. Sharp Axe uses this id (`shared/config.js`).

## Rules

- Never put a secret in the repository. The Zotero key stays in `chrome.storage`.
- Raise the version in `manifest.json` for each release. Build the zip with `npm run build`.
- Run `npm test` before a commit.
- Write user-facing text in simple English (ASD-STE100).
