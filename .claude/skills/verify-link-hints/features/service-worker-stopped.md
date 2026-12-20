# Service worker stopped

Chrome stops an extension's service worker after about 30 seconds idle. Pressing `F` and picking a link must wake it and open the tab.

## Sub-features

- `wake-on-F` opens the tab with a stopped worker.

## How to reach it (user POV)

- Leave a page idle for a minute, then press `F` and pick a link.

## Driving it with drive.mjs

Preconditions:

- `/basic.html` is loaded, and nothing has evaluated in the worker yet.

- **Stop** (`worker-stopped`). `h.stopWorker()` returns true once DevTools reports the worker `stopped`; then wait until its service worker target is gone.
- **Wake.** Press `F` and type the label for `#landing-link`. A page target with `/landing?from=hint` appears within 3 s.

## Gotchas

- Don't call `h.tabs()` or `h.worker().evaluate()` before stopping. Once Puppeteer has evaluated in the worker, a restarted worker stays stuck in `starting` and the tab never opens. That is a harness artifact, not a product failure.
- Chrome's own idle stop also happens under Puppeteer (stopped by about 30 s when nothing has evaluated in the worker), so `h.stopWorker()` reaches the same state without the wait.
