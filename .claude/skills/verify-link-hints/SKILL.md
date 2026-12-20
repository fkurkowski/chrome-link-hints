---
name: verify-link-hints
description: Proves the Link Hints Chrome extension works by loading the working tree into Chrome for Testing with Puppeteer, pressing f/F and hint labels on served fixture pages, and checking what was clicked, focused or opened. Use after changing content.js, session.js, hints.js, web-url.js, background.js or manifest.json, before committing or opening a pull request, or whenever asked to verify the extension in a real browser.
---

# Verify Link Hints

The surface is a Manifest V3 content script that reacts to keys on any web page, plus a service worker that opens tabs for `F`. There is no app server and no build: a drive loads the repository folder as an unpacked extension into a fresh Chrome for Testing, serves fixture pages from `fixtures/` over HTTP, and types keys as a user would. `npm test` covers the logic that needs no browser; this skill covers what does.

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
node .claude/skills/verify-link-hints/scripts/drive.mjs all            # every drive, about 13 s on four cores
node .claude/skills/verify-link-hints/scripts/drive.mjs --serial all   # one drive at a time
```

Each drive gets a fresh instance, prints `PASS` or `FAIL` with each failed check and its detail, and the command exits 1 if any check failed. Drives run side by side (`DEFAULT_JOBS` in `drive.mjs`); `--jobs N` or `VERIFY_JOBS=N` changes the limit and `--serial` is `--jobs 1`. Run serially to rule out load, such as when a frame drive fails only alongside others. Results print in the order the drives were named whatever the limit, and `summary.json` keeps that order.

**Smoke drive** (`smoke`): open `/basic.html`, press `f`, find the hint drawn over `#link-3`, type its label, and expect `location.hash` to become `#target-3` with the hints gone.

Handles the drives rely on:

- Keys go through `page.keyboard.press`, which sends trusted key events: `f`, `F`, the hint letters (`HINT_CHARS` in `hints.js`), `Backspace`, `Escape`.
- Each frame draws its hints in a closed shadow root on `[data-link-hints]`. `h.readHints()` reaches them in every frame through DevTools (`DOM.getDocument` with `pierce: true`, plus a session of its own for each cross-origin frame). It returns each hint's `label`, `typed`, `hidden`, position and Puppeteer `frame`.
- Hints carry no link to their element. `h.labelFor(selector, frame)` matches by position within that frame (the main frame by default): a hint sits at the top-left of the element's first visible rect, clamped to the frame's viewport. Use `pierce/` selectors for open shadow roots.
- On pages with frames, hints appear and disappear a moment after the key press, because the frames coordinate through the worker. Wait with `h.waitForHints()` and `h.hintsGone()` rather than reading once. `h.type()` returns once the page has handled the keys, which on a page without frames includes everything the content script does; on a page with frames it adds only a short fixed pause. Prefer a wait on the side effect (`waitFor`, `waitForTarget`) to `sleep`, and keep `sleep` for bounded waits behind absence checks.
- Fixture ids (`#link-1`…`#link-12`, `#edge-link`, `#landing-link`, `#counter-button` with `data-clicks`, `#name-input`, `#notes`, `#editable`, the shadow hosts) and `body[data-page-keys]`, which counts keydowns the page itself received.
- `h.tabs()` asks the service worker for `chrome.tabs.query`, which gives `active`, `index` and `openerTabId` for new-tab checks.

Each failure-mode drive ends by checking what the user sees and whether there is a way out, such as reloading the page.

To add a drive, add an entry to `DRIVES` in `scripts/drive.mjs`, add or extend a fixture, and record it in the feature map.

## Which drives to run

Changed files are matched against the `Covers:` paths in `features/README.md`; run those features' drives plus `smoke`.

- Logic that needs no browser is unit-tested with `npm test`: labels (`hints.js`), sessions across frames (`session.js`) and which URLs `F` opens (`web-url.js`). Prefer a unit test there over a drive; drives are for what needs Chrome.
- `content.js`, `session.js`, `hints.js`, `web-url.js`, `manifest.json` and `background.js` are the broad paths: every feature goes through them, and `background.js` relays every message between frames. A change to any of them, to `scripts/harness.mjs` or to a fixture runs `npm test` and `all`. A change to how the page is scanned or hints are drawn (`roots`, `collectTargets`, `visibleRect`, `countFrames`, `draw` in `content.js`) also runs the performance run with `--compare main` (see Performance).
- A change to `README.md` or a `*.test.js` file only needs `npm test`.
- Before merging or opening a pull request, apply the same rule to the whole branch diff (`git diff --name-only main...HEAD`).

Every report states which drives ran and which changed paths made them necessary.

## Performance

```sh
npm run test:perf                              # every page, 10 presses each, about a minute
npm run test:perf -- --compare main            # also main's extension, presses taking turns
npm run test:perf -- --samples 20 long-list    # chosen pages, more presses
```

`scripts/perf.mjs` loads each page in `scripts/perf-pages.mjs`, presses `f` twice to warm up, then presses it `--samples` times and closes the hints after each. A page script installed before any other records each press on the page's own clock: when the trusted keydown happened, when the last frame's hint overlay joined its document (drawn), and when the main thread produced the next frame after that (on screen; raster and display come later and aren't counted). The DevTools round trip of the key press isn't counted. While it runs it prints a line per page with a dot per press and the page's median. An `x` marks a round where a press missed: the page never saw the key, no hints showed, a frame never produced its next frame, or the press hinted fewer elements or frames than the warm-up press. The results table gives, for each page, what it tests, its element count, the hints shown, and the median and fastest–slowest time until hints are on screen, against the page's budget (`SCENARIOS` in `perf.mjs`). A page is over budget when its median is, or its slowest press is over twice the budget. A missed press, or a frame where the content script never got ready, fails the run. `--help` lists the pages.

Budgets only catch a page becoming slow enough for a user to notice, and they have to hold on a busy machine: a 5× slowdown of the article still passes them. To see whether a change made hinting slower, use `--compare <ref>`: it unpacks the ref's extension with `git archive`, runs it in a second Chrome, and alternates presses between the two, so load that comes and goes during the run hits both. Each base press is paired with the change press next to it, and both the time until drawn and until on screen are compared; on pages with frames the second varies more between presses than the extension's own work takes. A page is slower or faster when either median moves past both margins in `perf-stats.mjs` and the pairs agree beyond chance (a sign test: 9 of 10 pairs). Past the margins without that agreement it is "maybe slower" or "maybe faster", which never fails the run. Fewer than 5 presses can't confirm any difference, so a short comparison only suggests one and says so. If the two variants hint different numbers of elements or frames, the run lists it under "Worth a look", since their times then measure different work.

One Chrome can run slower than the other for a whole run, and the machine can get busier, so a page that comes out slower or over budget is measured again in two fresh instances, and fails the run only if it does again. In an A/A run, with the same code on both sides, every page came out `same`.

The run uses one Chrome, two with `--compare`, one press at a time, so run it alone rather than next to `drive.mjs all`. `perf.json` in the run folder holds every sample. To find where a slow page spends its time, profile it: DevTools `Profiler.start` on `(await h.session(h.page)).cdp` covers the content script too.

## Evidence

Each run writes `.verify-evidence/<timestamp>-<runner pid>/` (gitignored), with one folder per drive:

- `result.json`: every check with pass/fail and detail.
- `log.json`: console output and uncaught exceptions, tagged with the world they came from (`page` or `Link Hints`).
- `instance.json`: Chrome PID, profile folder, runner PID, port, extension ID and Chrome version.
- `NN-<step>.png`: screenshots before and after key actions, including screenshots of failures.

`summary.json` sits at the run root. Doctor runs write `.verify-evidence/<timestamp>-doctor/`, and performance runs `.verify-evidence/<timestamp>-<pid>-perf/` with `perf.json`, each Chrome's evidence under `run/` and, for pages measured again, `rerun/`, and with `--compare` the ref's extension in `base-extension/`.

What counts as proof is the side effect, not just the screen: the URL hash after following a link, the button's `data-clicks`, the focused element and a field's value, the new tab's `active`, `index` and `openerTabId` from `chrome.tabs`, and the page's own keydown count. Quote the failed check lines and point at the run folder when reporting.

## Cleanup

Drives clean up after themselves, including after a thrown error. If a run was interrupted (killed, timed out), its Chrome survives. Run:

```sh
node .claude/skills/verify-link-hints/scripts/cleanup.mjs .verify-evidence/<run>
```

Chrome runs over a pipe, so it exits with the runner; cleanup is for whatever survives anyway, such as a Chrome whose runner hangs (stop that runner's PID first). How it picks what to kill is in the header of `cleanup.mjs`. It never deletes evidence; remove old `.verify-evidence/` folders by hand. Never kill Chrome by name: the user's own Chrome may be running.

Isolation: every instance has its own profile, port and evidence folder, so drives and doctor can run side by side and never touch the user's own Chrome.

## Helpers

All under `.claude/skills/verify-link-hints/`; the scripts are executable.

- `scripts/harness.mjs`: `launch()` returns the instance `h` the drives use; its methods are defined there.
- `scripts/drive.mjs`: the drives, described above.
- `scripts/perf.mjs`, `scripts/perf-pages.mjs`, `scripts/perf-stats.mjs`: the performance run, its pages, and its numbers (unit-tested by `npm test`).
- `scripts/doctor.mjs`: the read-only health check.
- `scripts/cleanup.mjs`: teardown after an interrupted run.
- `fixtures/`: the pages drives load. The server's routes are listed above `startServer` in `harness.mjs`. Cross-origin frames are served from `localhost` instead of `127.0.0.1`, so Chrome runs them in their own process.

Harness traps, each found the hard way:

- Don't evaluate in the service worker before stopping it or reinstalling the extension. Once Puppeteer has, a restarted worker stays stuck in `starting`, and `chrome.runtime.reload()` called that way leaves pages with no working content script. Users can't cause either.
- After a reinstall, a frame can hold an empty "Link Hints" world from the old install next to the live one. That's why readiness checks every world of the extension in that frame.
- `DOMDebugger.getEventListeners` lists only the listeners of the world the object came from, so `window` must be evaluated in the extension's world.
