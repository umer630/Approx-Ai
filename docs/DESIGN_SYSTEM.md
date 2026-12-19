# Approx AI design system

The one design system for Approx AI on the web and on Android. Every new feature follows it. It takes its structure
from the clean, chat-first layout of modern AI assistants (one calm home screen, a quiet sidebar, settings that hold
the advanced options), with Approx's own identity: the Approx name and mark, green and white, and the Approx
character. No other product's logo, mascot, wordmark or artwork is used.

Owner decision (19 Dec 2026): the layout below is permanent. A new feature fits into an existing place. A new
navigation section, a new permanent card or banner, or a change to spacing, type or buttons needs the owner's
approval first, with the reason written down.

## 1. Colour (tokens in `web/styles.css` and `MainActivity.java`)

| Token | Light | Use |
|---|---|---|
| `--bg`, `--surface` | #ffffff | Page and cards |
| `--surface-2` | #f5f8f6 | Sidebar, grouped settings background |
| `--surface-3` | #ecf2ee | Pressed rows, chips, code background |
| `--line` / `--line-strong` | #e3e9e5 / #cfd9d3 | Hairlines and field borders |
| `--text` / `--muted` | #13201a / #5d6d66 | Body text and secondary text |
| `--green` | #0e9f55 | The one accent: primary button, focus ring, active state, toggles |
| `--green-2` | #0b8547 | Green text and links on white (AA contrast) |
| `--green-soft` | #e9f7ef | Tints: user bubble, selected row, badges |
| `--danger` | #c62f3e | Destructive actions only (Sign out, Delete) |

Rules: green and white only. No dark decorative bands, no gradients behind content, no second accent colour.
Dark mode uses the dark token set already in the stylesheet, never hand-picked colours.

## 2. Type

- Font: Inter (system fallback). Urdu and Arabic fall back to Noto.
- Sizes: page title 28, section title 20, body 15–16, secondary 13–14, caption 12.
- Weights: 400 body, 500 rows and buttons, 600–700 titles only.
- Sentence case everywhere. No all-caps headings (small tags like "COMING SOON" are the one exception).

## 3. Spacing, shape and depth

- 4-point grid: 4, 8, 12, 16, 24, 32.
- Corner radius: 12 for rows and inputs, 16 for cards, 24 for popups and sheets, full round for pills and icon buttons.
- Shadows only on floating things (composer, popup, menu). Cards on the page use a hairline, not a shadow.
- Touch targets at least 44 × 44.

## 4. Layout (the same on web and Android)

1. **Home**: the Approx mark, the greeting "Peace be upon you, <name>", and the composer. Nothing else on the
   page. Top bar: menu on the left; search and temporary (incognito) chat on the right.
2. **Composer**: + (files, link, tools), the message field, model chip, mic, send. It floats at the bottom with
   a soft shadow.
3. **Sidebar**: Approx name; Pinned; Recents with a small status mark (working, needs input, has code) and
   "Show more"; More (Projects, Scheduled, Connectors, Approx Bot); bottom row: Settings, Search, New chat.
4. **Projects**: list with Pinned first and a "New project" button; a project opens to Overview with the tabs
   Threads, Library, Scheduled.
5. **Settings**: grouped rounded lists: profile and usage; Account, Usage; Appearance, Your Approx (instructions
   and memory); Capabilities, Notifications, Privacy; Connectors, Code; App, Voice and dictation; Sign out.
   Advanced and secondary features (Helpers, Plugins, Character, Developer keys, Admin links) live inside these
   groups, not in the sidebar or on the home screen.

## 5. Popups, banners and announcements

- A feature announcement is one animated popup (fade and rise in, 320 ms; fade out, 160 ms), shown once per
  announcement id per account, never on top of another dialog or while an answer is streaming, and always with a
  close button. Never a permanent card on the home screen.
- A banner is for state the person should act on (for example, a usage limit almost reached). It sits above the
  composer, is dismissible, and returns only when the state changes.
- Animations respect "reduce motion" (no movement, instant show and hide).
- No animation pretends that work is happening when it is not.

## 6. Controls

- Every icon, pin, tab and menu item does something real. A control that cannot work yet is hidden, not shown as
  a decoration.
- Pin means "keep at the top": chats, projects, threads and scheduled items all pin the same way.
- Destructive actions ask once and say what will be removed.

## 7. Checklist for every new feature

- Which existing place does it belong in? (Home, sidebar More, project tab, Settings group.)
- Does it add a permanent visual element? If yes, get the owner's approval first.
- Same tokens, same radius, same type sizes, same popup style.
- Built and checked on the web (phone, tablet, desktop widths) and on Android.
