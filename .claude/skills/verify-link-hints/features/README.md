# Link Hints feature map

One file per user-facing feature or failure condition of the Link Hints extension, each naming the drives in `../scripts/drive.mjs` that prove it.

## Baseline preconditions

- `npm install` has run, and `node .claude/skills/verify-link-hints/scripts/doctor.mjs` prints `"ok": true`.
- Every drive starts its own Chrome for Testing, with a throwaway profile, the extension loaded from the working tree, and its own fixture server on a random port. No state is shared between drives.

## Driving conventions

- Run drives with `node .claude/skills/verify-link-hints/scripts/drive.mjs <drive>...`.
- Use keys only, sent through `h.type()`, as a user would. Never call extension internals.
- Find a target's hint with `h.labelFor(<fixture selector>)`. Read all hints with `h.readHints()`.
- Prove side effects: URL hash, `data-clicks`, the focused element, field values, `chrome.tabs` rows, and the page's own keydown count in `body[data-page-keys]`.
- Cleanup never deletes `.verify-evidence/`.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing the user-visible behavior, then exactly four H2 sections in this order: `Sub-features`, `How to reach it (user POV)`, `Driving it with drive.mjs`, and `Gotchas`.

## Features

- [Follow a hint](./follow-hint.md): `f` clicks links and buttons and focuses fields. Drives: `smoke`, `click-button`, `focus-field`. Covers: `content.js`, `hints.js`, `manifest.json`.
- [Open in a new tab](./open-in-new-tab.md): `F` opens a link in a background tab next to the current one. Only `http` and `https` links; others get the page's own Ctrl-click. Drives: `new-tab`, `new-tab-schemes`. Unit tests: `web-url.test.js`. Covers: `background.js`, `content.js`, `web-url.js`, `manifest.json`.
- [Typing hints](./hint-typing.md): filtering, Backspace, Esc, closing on scroll, click or resize, and keys kept from the page. Drives: `hint-typing`, `dismiss`. Unit tests: `session.test.js`. Covers: `content.js`, `session.js`, `hints.js`.
- [Typing in text fields](./typing-in-text-fields.md): `f` and `F` type normally while a field has focus. Drive: `text-fields`. Covers: `content.js`.
- [Which elements get hints](./which-elements-get-hints.md): visible, enabled, uncovered clickables, including inside shadow roots and iframes. Drive: `which-elements`. Covers: `content.js`, `manifest.json`, `background.js`.
- [Hints across frames](./frames.md): one set of labels for the top page and its iframes, typed from whichever frame has focus and closed from any frame. Drives: `frames`, `frames-dismiss`, `frames-controller-gone`. Unit tests: `session.test.js`. Covers: `session.js`, `content.js`, `background.js`, `hints.js`, `manifest.json`.

## Failure conditions

- [Extension reloaded while tabs are open](./extension-reloaded.md): refuse, and restart mid-job. Drive: `extension-reload`. Covers: `content.js`, `background.js`, `hints.js`, `manifest.json`.
- [Service worker stopped](./service-worker-stopped.md): idle worker woken by `F`, and by `f` on a page with frames. Drive: `worker-stopped`. Covers: `background.js`, `content.js`, `session.js`.
- [Slow and failing pages](./slow-and-failing-pages.md): page hangs while loading, or is served with HTTP 500. Drives: `slow-page`, `error-page`. Covers: `manifest.json`, `content.js`.
- [Restricted pages](./restricted-pages.md): `chrome://` pages, where content scripts can't run. Drive: `restricted-page`. Covers: `manifest.json`.
- [Narrow viewport](./narrow-viewport.md): 360 px wide. Drive: `narrow-viewport`. Covers: `content.js`.
- [Keyboard-only use](./keyboard-only.md): no mouse at any step. Drive: `keyboard-only`. Covers: `content.js`.
- [Events forged by page scripts](./untrusted-events.md): synthetic keys and mousedowns from the page or any frame open, type, follow and dismiss nothing. Drive: `untrusted-events`. Unit tests: `session.test.js`. Covers: `content.js`, `session.js`, `background.js`.
- [Repeated use and many hints](./repeated-use-and-many-hints.md): 200 links, a page with 100,000 elements, opening and closing repeatedly, the same link twice, a target removed while hints are up. Drives: `many-links`, `repeated-use`, and the performance drive `large-page`. Covers: `hints.js`, `content.js`, `session.js`.

## Conditions that don't apply

- **External services refusing, hanging or answering 5xx:** the extension calls none. Its one cross-process dependency is its own service worker, covered by the reload and stopped-worker conditions. A worker that hangs or answers with an error doesn't apply: `content.js` never waits for a reply, and on pages with frames it stops waiting for frames after 200 ms. Hang and 5xx are applied to the page the extension runs on instead.
- **Restart in the middle of a job:** the jobs that cross processes are `F` and hinting a page with frames. Restarting the extension while hints are open is part of [Extension reloaded](./extension-reloaded.md).
