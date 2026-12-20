# Open in a new tab

Pressing `F` shows the same hints, but typing a link's label opens it in a new background tab right after the current tab. The current tab doesn't move. Only `http` and `https` links open this way: the worker opens tabs with extension privilege, which reaches `chrome://`, `file://`, `data:`, `view-source:` and other extensions' pages that a web page can't open.

## Sub-features

- `new-tab-link` opens a link's URL in a new tab that is not active.
- `new-tab-placement` places the tab right of the current one and records the current tab as its opener.
- `new-tab-schemes` sends any link that isn't `http` or `https` a Ctrl-click (Cmd-click on macOS) instead, so it opens only what the page itself could. The worker also refuses any non-web URL a frame sends it.

## How to reach it (user POV)

- On any web page, press `Shift+F`, then type the label on a link.
- For `new-tab-schemes`, type the label on a link to `chrome://version/` or `file:///etc/hostname`.

## Driving it with drive.mjs

Preconditions:

- `/basic.html` is loaded; `#landing-link` points at `/landing?from=hint`.
- For `new-tab-schemes`, `/schemes-links.html` is loaded. It links to `chrome://version/`, `file:///etc/hostname`, `data:text/html,hi`, a `view-source:` URL, a `chrome-extension://` page and `javascript:void 0`, plus `#http-link` to `/landing?from=schemes`. The drive points the `view-source:` link at the fixture server and the `chrome-extension://` link at this extension's `manifest.json`, so a tab opened with extension privilege would load them.

- **Open** (`new-tab`). Record `h.tabs()`, press `F`, and type the label for `#landing-link`. A page target with `/landing?from=hint` appears.
- **Check placement.** In a second `h.tabs()`, the new row has `active: false`, `index` equal to the current tab's index + 1, and `openerTabId` equal to the current tab's id.
- **Check the current tab.** Its URL is still `/basic.html` with no hash, and it is still active.
- **Refuse other schemes** (`new-tab-schemes`). Which schemes pass is unit-tested in `web-url.test.js`; the drive shows `F` goes through that check. For `#chrome-link`, `#extension-link` and `#javascript-link`, press `F` and type its label. After 500 ms, no new page target shows anything other than `chrome-error://`, and the current tab is still on the fixture.
- **Refuse in the worker.** With `h.extensionEval(h.page.mainFrame(), …)`, send `openInNewTab` for `chrome://version/` and this extension's `manifest.json` straight to the worker. No new page target appears.
- **Still open web links.** Press `F` and type the label for `#http-link`. A background tab opens on `/landing?from=schemes`.

## Gotchas

- `chrome.tabs` is read through the service worker. In the drives that stop or reinstall the worker, use page targets instead (see SKILL.md, Helpers).
- `F` on something that isn't a link sends a Ctrl-click (Cmd-click on macOS) to the element. What the page does with that is up to the page.
- The Ctrl-click on a `chrome-extension://` link opens a tab that Chrome fills with its blocked-page error, `chrome-error://chromewebdata/`. A page can do the same, so the drive allows it.
- Without the `tabs` permission, `h.tabs()` rows have no `url`. Read URLs from page targets (`h.browser.pages()`).
