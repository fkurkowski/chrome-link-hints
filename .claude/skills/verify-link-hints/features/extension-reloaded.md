# Extension reloaded while tabs are open

Chrome reloads an extension when it updates, or when a developer presses Reload in `chrome://extensions`. Tabs that were already open keep their old content script, but its connection to the extension is gone. The README tells users to reload such tabs. Until they do, the old copy must step aside quietly instead of throwing errors, and after the reload hints must work again.

## Sub-features

- `reload-mid-job` reloads the extension while hints are on screen.
- `stale-tab` presses `F` on a tab that was open before the reload: no hints, no errors.
- `after-page-reload` reloads the page and checks `F` works again.

## How to reach it (user POV)

- Have a page open, then reload or update the extension, then press `F` on that page and pick a link.

## Driving it with drive.mjs

Preconditions:

- `/basic.html` is loaded. The reload is caused with `h.browser.installExtension(REPO)`, which keeps the extension ID.

- **Reload mid-job** (`extension-reload`). Press `f` so hints show, reinstall the extension, wait for the new service worker target, and press `Escape`. The hints close.
- **F on the already-open tab.** Press `F` and wait 300 ms. No hints appear, and there are no uncaught errors (any from the `Link Hints` world are in `log.json` and in the check's detail). Screenshot: after `F`.
- **After a page reload.** `h.reload()` the page (the check requires the new content script to be listening), then press `F` and type the label for `#landing-link`. One more page target appears within 3 s.

## Gotchas

- Cause the reload by reinstalling, never by evaluating `chrome.runtime.reload()` through Puppeteer. That path leaves the restarted extension with no working content script, which a user can't cause.
- Count page targets rather than calling `h.tabs()` after the reload: that evaluates in the old worker, which fails with "Target closed".
