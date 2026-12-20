# Typing hints

While hints are shown, each typed letter hides the hints that no longer match and marks the typed part on the rest. Backspace undoes a letter and Esc closes the hints. Scrolling, resizing or clicking closes them too. The page doesn't see these keys, except through a capture listener it registered before the extension loaded, which runs first.

## Sub-features

- `filter` hides non-matching hints and marks the typed prefix.
- `backspace` removes the last typed letter.
- `ignore-other-keys` ignores keys outside the hint letters (`HINT_CHARS` in `hints.js`).
- `escape` closes hints without following anything.
- `dismiss` closes hints on scroll, click or window resize.
- `keys-hidden` stops key events from reaching the page while hints are shown.

## How to reach it (user POV)

- Press `f` on a page with more than 14 targets, so some labels have two letters, then type, Backspace or Esc. Or scroll, click or resize the window.

## Driving it with drive.mjs

Preconditions:

- `/basic.html` is loaded. It has 20+ targets, and it is taller than the viewport so it can scroll.

- **Filter** (`hint-typing`). Press `f`, pick a two-letter label, and type its first letter. Shown hints are exactly the labels with that prefix, each with `typed` equal to the letter. Screenshot: filtered.
- **Backspace.** Press `Backspace`. Every hint is shown again.
- **Other keys.** Press `z`. Nothing changes.
- **Esc.** Press `Escape`. `h.hintsShown()` is false, the hash is unchanged, and `body[data-page-keys]` didn't move during the whole drive.
- **Dismiss** (`dismiss`). Open hints, then in turn `window.scrollBy`, a mouse click on empty space, and `page.setViewport` to a new size. Each closes the hints, and `f` opens them again afterwards.

## Gotchas

- The keyup of the last label letter reaches the page, because the hints are already closed by then. Count keydowns, not keyups.
- Hints don't follow layout changes: they close on scroll and resize instead.
