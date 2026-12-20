# Restricted pages

Chrome doesn't run content scripts on its own pages (`chrome://`, the Web Store), so `f` does nothing there. The README says so. The extension must stay quiet there rather than fail.

## Sub-features

- `chrome-pages` covers `f` on a `chrome://` page.

## How to reach it (user POV)

- Open `chrome://version` or `chrome://settings` and press `f`.

## Driving it with drive.mjs

Preconditions:

- None beyond a launched instance.

- **No-op** (`restricted-page`). Go to `chrome://version`, waiting for `load`. The content script never starts listening (the readiness wait, bounded to 1 s, returns false). Press `f`: no `[data-link-hints]` element appears, and `log.json` has no exceptions.

## Gotchas

- The readiness wait runs out here, because it waits for something that never comes, so the drive bounds it to 1 s instead of the usual 5 s. That is honest because Chrome injects `document_idle` scripts no later than just after `load`: on fixture pages the script is listening within a few tens of milliseconds of `load`.
