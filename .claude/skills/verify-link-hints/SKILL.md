---
name: verify-link-hints
description: Proves the Link Hints Chrome extension works by loading the working tree into Chrome for Testing with Puppeteer, pressing f/F and hint labels on served fixture pages, and checking what was clicked, focused or opened. Use after changing content.js, hints.js, background.js or manifest.json, before committing or opening a pull request, or whenever asked to verify the extension in a real browser.
---

# Verify Link Hints

The surface is a Manifest V3 content script that reacts to keys on any web page, plus a service worker that opens tabs for `F`. There is no app server and no build: a drive loads the repository folder as an unpacked extension into a fresh Chrome for Testing, serves fixture pages from `fixtures/` over HTTP, and types keys as a user would. `npm test` covers `hints.js` on its own; this skill covers everything that needs a browser.

All paths below are relative to the repository root. Requires `npm install` (Puppeteer is a dev dependency); Puppeteer's Chrome for Testing lives in `~/.cache/puppeteer`, and if it is missing, `npx puppeteer browsers install chrome` fetches it.

## Launch

There is nothing to start by hand. Every drive launches its own instance through `scripts/harness.mjs`:

- Chrome for Testing, headless, with `enableExtensions: [<repo root>]`, so it runs the working tree as it is on disk. Set `HEADFUL=1` to watch.
- A throwaway profile Puppeteer creates under `/tmp/puppeteer_dev_chrome_profile-*`.
- An HTTP server on `127.0.0.1` with a random port serving `fixtures/`. `file://` pages are not used because content scripts don't run there unless the user allows file access.

Ready means two things, both checked by the harness: the extension's service worker target exists (`launch` waits for it), and on each page `content.js` has registered its `keydown` listener (`goto` and `reload` wait for it, by script URL, in the extension's isolated world, first in the main frame and then in every child frame). They return whether the main frame got ready. A child frame that never gets ready is added to `h.unreadyFrames` and logged as `frame-not-ready`, and the runner fails the drive with one `content script got ready in every frame` check per entry, so checks such as "no hints in that frame" can't pass because the script never ran there. A drive that deliberately loads a frame where content scripts can't run checks `h.unreadyFrames` itself and empties it. Teardown is `close()` at the end of every drive, which closes Chrome and the server and writes `log.json`.

Failure modes. The extension calls no network service; its one cross-process dependency is its own service worker. Each condition is caused from inside the drive, so there is no separate launch command:

| Condition | How it is caused |
| --- | --- |
| Worker gone (refuse): extension reloaded or updated while tabs are open | `h.browser.installExtension(REPO)` reinstalls from the same folder, as Chrome does on update or the Reload button. Same extension ID. |
| Worker stopped (idle) | `h.stopWorker()` uses DevTools `ServiceWorker.stopWorker`, the same as Stop in `chrome://serviceworker-internals`. |
| Page that never finishes loading (hang) | Fixture `/slow.html` loads an image from `/hang`, which accepts the connection and never answers. |
| Page served with HTTP 500 | `/status500` serves `basic.html` with status 500. |
| Page where content scripts can't run | `chrome://version`. |

A worker that answers with an error doesn't apply: `content.js` never waits for a reply. `F` sends `openInNewTab` and moves on. On pages with frames, the frame where `f` was pressed relays through the worker, so a stopped worker is woken by the first message: it waits up to 2 s for the top frame's report, then 200 ms more for frames that haven't reported. The `worker-stopped` drive presses `f` on such a page with the worker stopped; `session.test.js` covers the waits with a fake clock.

## Doctor

```sh
node .claude/skills/verify-link-hints/scripts/doctor.mjs
```

It launches one instance, reads the manifest through the service worker, loads `basic.html` and waits for the content script's listener. It prints JSON with `"ok": true` and exits 0 when the instance is worth driving. A failure here means the checkout or Chrome is broken, not a feature.

## Drive

```sh
node .claude/skills/verify-link-hints/scripts/drive.mjs --list        # names of all drives
node .claude/skills/verify-link-hints/scripts/drive.mjs smoke new-tab  # chosen drives
node .claude/skills/verify-link-hints/scripts/drive.mjs all            # every drive except performance drives, about 7 s on four cores
node .claude/skills/verify-link-hints/scripts/drive.mjs --serial all   # one drive at a time
node .claude/skills/verify-link-hints/scripts/drive.mjs perf           # performance drives only (large-page), about 25 s
```

Each drive gets a fresh instance, prints `PASS` or `FAIL` with each failed check and its detail, and the command exits 1 if any check failed. Drives run side by side, one per CPU core and at most eight at once; `--jobs N` or `VERIFY_JOBS=N` changes the limit and `--serial` is `--jobs 1`. Run serially to rule out load, such as when a frame drive fails only alongside others. Results print in the order the drives were named whatever the limit, and `summary.json` keeps that order.

**Smoke drive** (`smoke`): open `/basic.html`, press `f`, find the hint drawn over `#link-3`, type its label, and expect `location.hash` to become `#target-3` with the hints gone.

Handles the drives rely on:

- Keys go through `page.keyboard.press`, which sends trusted key events: `f`, `F`, the hint letters `sadfjklewcmpgh`, `Backspace`, `Escape`.
- Each frame draws its hints in a closed shadow root on `[data-link-hints]`. `h.readHints()` reaches them in every frame through DevTools (`DOM.getDocument` with `pierce: true`, plus a session of its own for each cross-origin frame). It returns each hint's `label`, `typed`, `hidden`, position and Puppeteer `frame`.
- Hints carry no link to their element. `h.labelFor(selector, frame)` matches by position within that frame (the main frame by default): a hint sits at the top-left of the element's first visible rect, clamped to the frame's viewport. Use `pierce/` selectors for open shadow roots.
- On pages with frames, hints appear and disappear a moment after the key press, because the frames coordinate through the worker. Wait with `h.waitForHints()` and `h.hintsGone()` rather than reading once. `h.type()` returns once the page has handled the keys, which on a page without frames includes everything the content script does; on a page with frames it adds only a short fixed pause. Prefer a wait on the side effect (`waitFor`, `waitForTarget`) to `sleep`, and keep `sleep` for bounded waits behind absence checks.
- Fixture ids (`#link-1`…`#link-12`, `#edge-link`, `#landing-link`, `#counter-button` with `data-clicks`, `#name-input`, `#notes`, `#editable`, the shadow hosts) and `body[data-page-keys]`, which counts keydowns the page itself received.
- `h.tabs()` asks the service worker for `chrome.tabs.query`, which gives `active`, `index` and `openerTabId` for new-tab checks.

Each failure mode has a drive: `extension-reload`, `worker-stopped`, `slow-page`, `error-page` and `restricted-page`. Each ends by checking what the user sees and whether there is a way out, such as reloading the page.

To add a drive, add an entry to `DRIVES` in `scripts/drive.mjs`, add or extend a fixture, and record it in the feature map.

## Which drives to run

Changed files are matched against the `Covers:` paths in `features/README.md`; run those features' drives plus `smoke`.

- Logic that needs no browser is unit-tested with `npm test`: labels (`hints.js`), sessions across frames (`session.js`) and which URLs `F` opens (`web-url.js`). Prefer a unit test there over a drive; drives are for what needs Chrome.
- `content.js`, `session.js`, `hints.js`, `web-url.js`, `manifest.json` and `background.js` are the broad paths: every feature goes through them, and `background.js` relays every message between frames. A change to any of them, to `scripts/harness.mjs` or to a fixture runs `npm test` and `all`. A change to how the page is scanned (`roots`, `collectTargets`, `countFrames` in `content.js`) also runs `perf`.
- A change to `README.md` or a `*.test.js` file only needs `npm test`.
- Before merging or opening a pull request, apply the same rule to the whole branch diff (`git diff --name-only main...HEAD`).

Every report states which drives ran and which changed paths made them necessary.

## Evidence

Each run writes `.verify-evidence/<timestamp>-<runner pid>/` (gitignored), with one folder per drive:

- `result.json`: every check with pass/fail and detail.
- `log.json`: console output and uncaught exceptions, tagged with the world they came from (`page` or `Link Hints`).
- `instance.json`: Chrome PID, profile folder, runner PID, port, extension ID and Chrome version.
- `NN-<step>.png`: screenshots before and after key actions, including screenshots of failures.

`summary.json` sits at the run root. Doctor runs write `.verify-evidence/<timestamp>-doctor/`.

What counts as proof is the side effect, not just the screen: the URL hash after following a link, the button's `data-clicks`, the focused element and a field's value, the new tab's `active`, `index` and `openerTabId` from `chrome.tabs`, and the page's own keydown count. Quote the failed check lines and point at the run folder when reporting.

## Cleanup

Drives clean up after themselves, including after a thrown error. If a run was interrupted (killed, timed out), its Chrome survives. Run:

```sh
node .claude/skills/verify-link-hints/scripts/cleanup.mjs .verify-evidence/<run>
```

Chrome runs over a pipe, so it exits with the runner; cleanup is for whatever survives anyway, such as a Chrome whose runner hangs. It works on Linux only, since it reads command lines from `/proc`, and exits with an error elsewhere. It reads every `instance.json` in that run and kills a PID only while that process's command line still names the recorded profile folder, so a reused PID is never touched. Then it deletes that throwaway profile. It skips, and says so, every instance whose runner (`runnerPid`: the `drive.mjs` or `doctor.mjs` Node process) is still alive, because that run is still in progress; if a runner hangs, stop that PID first. Without an argument it covers every run, which is safe while other runs are going for the same reason. It never deletes evidence; remove old `.verify-evidence/` folders by hand when they are no longer needed. Never kill Chrome by name: the user's own Chrome may be running.

Isolation: every instance has its own profile, port and evidence folder, so drives and doctor can run side by side and never touch the user's own Chrome.

## Helpers

All under `.claude/skills/verify-link-hints/`; the scripts are executable.

- `scripts/harness.mjs`: `launch({ evidenceDir, width, height })` returns the instance used in drives (`goto`, `reload`, `type`, `readHints`, `waitForHints`, `hintsGone`, `hintsShown`, `labelFor`, `tabs`, `worker`, `stopWorker`, `extensionEval`, `shot`, `close`), plus `startServer`, `waitFor` and `sleep`. `goto`, `reload` and `waitForContentScript(page, { timeout })` wait for the content script in the main frame and then in every child frame, recording child frames that never get ready in `unreadyFrames`.
- `scripts/drive.mjs`: the drives, described above.
- `scripts/doctor.mjs`: the read-only health check.
- `scripts/cleanup.mjs`: teardown after an interrupted run.
- `fixtures/basic.html`, `visibility.html`, `slow.html`, `frame.html`, `frames-session.html`, `frames-outer.html`, `frames-empty.html`, `schemes-links.html`. `visibility.html` embeds `frame.html` three times: same-origin, cross-origin (served from `localhost` instead of `127.0.0.1`, so Chrome runs it in its own process) and below the fold. It also has a `srcdoc` iframe. `frames-session.html` and `frames-outer.html` combine a top page with and without links, a cross-origin frame without clickables (`frames-empty.html`) and a same-origin frame with links. `schemes-links.html` links to `chrome://`, `file://`, `data:`, `view-source:`, `chrome-extension://` and `javascript:` targets plus one `http` link. The server also generates `/many?n=N`, `/landing`, `/status500` and `/hang`.

Harness traps, each found the hard way:

- Don't evaluate in the service worker before stopping it or reinstalling the extension. Once Puppeteer has, a restarted worker stays stuck in `starting`, and `chrome.runtime.reload()` called that way leaves pages with no working content script. Users can't cause either.
- After a reinstall, a frame can hold an empty "Link Hints" world from the old install next to the live one. That's why readiness checks every world of the extension in that frame.
- `DOMDebugger.getEventListeners` lists only the listeners of the world the object came from, so `window` must be evaluated in the extension's world.
