# Gestures from the phone, and the bookshelf

The extension can take commands from the SharpAxe phone page
(`https://jakeseegers.github.io/SharpAxeMethod/phone/`). The phone recognizes the gesture.
Only the gesture name goes through the relay (Supabase Realtime).

## Set up

1. Open the extension settings (⚙ in the popup).
2. Under **Gestures from your phone**, select **Use gestures from the phone**.
   Chrome asks for permission to read pages. The extension needs it to read the open page
   without a click. It reads a page only when you do a gesture.
3. Scan the QR code with the phone, then select **Start** on the phone.
4. Both pills must show "Relay connected" and "Phone connected".
5. Select a command for each gesture.

The phone can be in one room at a time. To use the SharpAxe display page again, scan its QR code.

## Commands

| Command | What it does |
|---|---|
| Save this page to Zotero | Runs the popup's steps by itself (see below). |
| Add this page to the reading shelf | Puts the page on the **To read** shelf of the bookshelf page. |
| Open the bookshelf | Opens the bookshelf page, or goes to it if it is open. |
| Open the Zotero web library | Opens your library on zotero.org. |

The default map: Circle = save to Zotero, Flick right = reading shelf, Flick left = bookshelf.
Custom gestures from the phone appear in the settings after you use them once.

"This page" is the active tab of the Chrome window that you used last.

### Save to Zotero

1. Find an ID on the page (or in the PDF) and get its official record.
2. With no ID, build the item from the page's own data.
3. If the AI helper is on, it fills empty or doubtful fields. Only answers whose quote is on the page are used.
4. Look for an official record with what is now known. It is used only if it is a strong match
   (title, year and author agree, and the title is at least 90% the same).
5. If the item is already in your library, it is not saved.
6. Save to the collection you used last in the popup, with the tags from the settings.
   The page link is attached when the item came from an official record.

The toolbar badge shows the result on the tab (… working, ✓ saved, = already in Zotero, ! not saved),
and a notification gives the details. Select a "Saved" notification to open the item on zotero.org.

## The bookshelf page

Open it from the popup (📚), from the settings, or with a gesture.

- **To read**: pages you saved for reading. A yellow ribbon marks pages added in the last 7 days.
- **Read**: pages you marked as read.
- **Zotero library**: the items you added last. The search box searches the shelf and your Zotero library.

Select a book to open it, mark it as read, or remove it. You can also add a page with ★ in the popup,
or right-click a page and select **Add this page to the reading shelf**.
The shelf is kept in this browser. **Export settings** in the settings includes it.

## How it works

- `offscreen.html` / `offscreen.js`: a hidden page that keeps the connection (a service worker stops when it is idle).
  It also reads PDFs with pdf.js for the automatic save.
- `lib/gesture/relay.js`, `delivery.js`, `relay-status.js`: copied from SharpAxeMethod `shared/`. Reconnect, delivery confirmation, resend.
- `lib/gesture/background-gestures.js`: runs the commands in the service worker.
- `lib/auto-save.js`: the automatic save steps (no browser code; tested in `tests/`).
- `lib/shelf.js`, `bookshelf.html`: the reading shelf.
- `lib/vendor/supabase.js`: the Supabase library (MIT). An extension cannot load code from the internet.

Run the tests with `npm test`.
