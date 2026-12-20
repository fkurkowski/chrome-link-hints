// Shared driving code: launches Chrome for Testing with the extension loaded from the working tree, serves the fixtures over HTTP, reads hints out of the extension's closed shadow root through the DevTools protocol, and stores evidence under .verify-evidence/.
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer";

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(here, "../../../..");
export const EVIDENCE_ROOT = path.join(REPO, ".verify-evidence");
const FIXTURES = path.resolve(here, "../fixtures");

const READY_TIMEOUT_MS = 5000;
const HINTS_SETTLE_MS = 100;
const FRAMES_SETTLE_MS = 30;

export function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function manyLinksPage(count) {
  const links = Array.from(
    { length: count },
    (_, i) => `<a id="many-${i}" href="#many-${i}">L${i}</a>`
  ).join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Link Hints fixture: ${count} links</title>
<style>body{margin:8px;font:12px sans-serif}main{display:grid;grid-template-columns:repeat(20,60px);grid-auto-rows:30px}</style>
</head><body><main>${links}</main></body></html>`;
}

// Routes: fixture files by name (`.xhtml` ones as XHTML), /many?n=N (N links in a grid that fits the default viewport), /landing (target for new-tab drives), /status500 (basic.html served with HTTP 500), /hang (accepts and never answers), and each path in `pages`, which maps a path to a function returning the page's HTML.
export function startServer(pages = {}) {
  const sockets = new Set();
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const html = (status, body, type = "text/html") => {
      res.writeHead(status, { "content-type": `${type}; charset=utf-8` });
      res.end(body);
    };
    if (url.pathname === "/hang") return;
    if (Object.hasOwn(pages, url.pathname)) return html(200, pages[url.pathname](url.searchParams));
    if (url.pathname === "/many") return html(200, manyLinksPage(Number(url.searchParams.get("n") ?? 200)));
    if (url.pathname === "/landing") {
      return html(200, `<!doctype html><title>Landing</title><p id="landing">Landed${url.search}</p>`);
    }
    const status = url.pathname === "/status500" ? 500 : 200;
    const name = url.pathname === "/status500" || url.pathname === "/" ? "basic.html" : path.basename(url.pathname);
    try {
      html(status, await fs.readFile(path.join(FIXTURES, name)), name.endsWith(".xhtml") ? "application/xhtml+xml" : "text/html");
    } catch {
      html(404, "not found");
    }
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        close: () => {
          for (const socket of sockets) socket.destroy();
          return new Promise((done) => server.close(done));
        },
      });
    });
  });
}

// One isolated instance: its own HTTP port, its own throwaway Chrome profile, its own evidence folder. `extension` is the folder loaded as the unpacked extension, the working tree by default; `pages` adds server routes (see startServer).
export async function launch({ evidenceDir, width = 1280, height = 800, extension = REPO, pages }) {
  await fs.mkdir(evidenceDir, { recursive: true });
  const server = await startServer(pages);
  let browser;
  let workerTarget;
  let firstPage;
  let chromeVersion;
  // A launch that fails halfway leaves no instance for the caller to close, so it closes what it started.
  try {
    browser = await puppeteer.launch({
      headless: !process.env.HEADFUL,
      enableExtensions: [extension],
      defaultViewport: { width, height },
      // Fail a stuck protocol call in seconds; Puppeteer's 180 s default makes a hung drive look like a hung harness.
      protocolTimeout: 15000,
      // Over a pipe, Chrome exits when this process dies, so a killed run can't leave browsers behind.
      pipe: true,
    });
    workerTarget = await browser.waitForTarget(
      (t) => t.type() === "service_worker" && t.url().startsWith("chrome-extension://"),
      { timeout: READY_TIMEOUT_MS }
    );
    firstPage = (await browser.pages())[0] ?? (await browser.newPage());
    chromeVersion = await browser.version();
  } catch (error) {
    await browser?.close().catch(() => {});
    await server.close();
    throw error;
  }
  const pid = browser.process()?.pid;
  // Puppeteer's throwaway profile; cleanup.mjs uses it to confirm a recorded PID is still this run's Chrome.
  const userDataDir = browser.process()?.spawnargs.find((a) => a.startsWith("--user-data-dir="))?.slice("--user-data-dir=".length);
  const log = [];
  const sessions = new Map();
  let shotCount = 0;
  const extensionId = new URL(workerTarget.url()).host;

  async function openSession(cdp) {
    const state = { cdp, contexts: new Map(), scripts: new Map() };
    cdp.on("Debugger.scriptParsed", ({ scriptId, url }) => state.scripts.set(scriptId, url));
    cdp.on("Runtime.executionContextCreated", ({ context }) => state.contexts.set(context.id, context));
    cdp.on("Runtime.executionContextDestroyed", ({ executionContextId }) => state.contexts.delete(executionContextId));
    cdp.on("Runtime.executionContextsCleared", () => state.contexts.clear());
    cdp.on("Runtime.exceptionThrown", ({ exceptionDetails }) => {
      const world = state.contexts.get(exceptionDetails.executionContextId)?.name || "page";
      log.push({ kind: "exception", world, text: exceptionDetails.exception?.description ?? exceptionDetails.text });
    });
    cdp.on("Runtime.consoleAPICalled", ({ type, args, executionContextId }) => {
      const world = state.contexts.get(executionContextId)?.name || "page";
      log.push({ kind: `console.${type}`, world, text: args.map((a) => a.value ?? a.description).join(" ") });
    });
    await cdp.send("Runtime.enable");
    await cdp.send("Debugger.enable");
    return state;
  }

  async function session(page) {
    if (!sessions.has(page)) sessions.set(page, await openSession(await page.createCDPSession()));
    return sessions.get(page);
  }

  // Whether the frame's document is the root of its session: the main frame, or a cross-origin frame that Chrome runs in its own process.
  function ownsSession(frame) {
    const main = frame.page().mainFrame();
    return frame === main || frame.client !== main.client;
  }

  // Same-origin frames share their page's session. A cross-origin frame needs a session on its own target, whose id is the frame id.
  async function frameSession(frame) {
    if (frame === frame.page().mainFrame() || !ownsSession(frame)) return session(frame.page());
    if (!sessions.has(frame)) {
      const target = browser.targets().find((t) => t._targetId === frame._id);
      if (!target) throw new Error(`no target for frame ${frame.url()}`);
      sessions.set(frame, await openSession(await target.createCDPSession()));
    }
    return sessions.get(frame);
  }

  // Ready means content.js has registered its keydown listener. The isolated world appears earlier, when hints.js is injected, so waiting for the world alone races the listener. After a reinstall a frame can hold an empty world from the old install next to the live one, so every world of the extension is checked.
  async function contentScriptListening(state, frameId) {
    const contentScript = `chrome-extension://${extensionId}/content.js`;
    const worlds = [...state.contexts.values()].filter(
      (c) => c.auxData?.type === "isolated" && c.auxData.frameId === frameId && c.origin?.includes(extensionId)
    );
    for (const world of worlds) {
      // Listeners are listed per world, so `window` has to come from the extension's own world.
      const { result } = await state.cdp.send("Runtime.evaluate", { expression: "window", contextId: world.id });
      try {
        const { listeners } = await state.cdp.send("DOMDebugger.getEventListeners", { objectId: result.objectId });
        if (listeners.some((l) => l.type === "keydown" && state.scripts.get(l.scriptId) === contentScript)) return true;
      } finally {
        await state.cdp.send("Runtime.releaseObject", { objectId: result.objectId });
      }
    }
    return false;
  }

  // A frame removed while it is waited on has nothing left to be ready, so it counts as ready.
  async function waitForFrame(frame, timeout) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (frame.detached) return true;
      const state = await frameSession(frame).catch(() => null);
      if (state && (await contentScriptListening(state, frame._id).catch(() => false))) return true;
      await sleep(50);
    }
    return frame.detached;
  }

  // Waits for the main frame, then for every child frame, so hints cover frames too. Returns whether the main frame is ready. A child frame that never gets ready is added to `unreadyFrames` and logged, because a drive that ignores it would pass "no hints in that frame" checks vacuously; the runner fails the drive for every entry left there.
  async function waitForContentScript(page, { timeout = READY_TIMEOUT_MS } = {}) {
    const ready = await waitForFrame(page.mainFrame(), timeout);
    if (!ready) return false;
    const children = page.frames().slice(1);
    const childReady = await Promise.all(children.map((frame) => waitForFrame(frame, timeout)));
    children.forEach((frame, i) => {
      if (childReady[i]) return;
      instance.unreadyFrames.push(frame.url());
      log.push({ kind: "frame-not-ready", world: "harness", text: frame.url() });
    });
    return true;
  }

  const instance = {
    browser,
    pid,
    extensionId,
    baseUrl: server.baseUrl,
    evidenceDir,
    log,
    page: firstPage,
    session,
    waitForContentScript,
    // URLs of child frames whose content script never started listening. A drive that loads a frame where content scripts can't run checks this itself and empties it.
    unreadyFrames: [],

    // Navigates without waiting for `load`, since some fixtures never finish loading.
    async goto(route, page = instance.page) {
      (await session(page)).contexts.clear();
      await page.goto(route.startsWith("http") || route.includes("://") ? route : server.baseUrl + route, {
        waitUntil: "domcontentloaded",
      });
      return waitForContentScript(page);
    },

    async reload(page = instance.page) {
      (await session(page)).contexts.clear();
      await page.reload({ waitUntil: "domcontentloaded" });
      return waitForContentScript(page);
    },

    async worker() {
      const target = await browser.waitForTarget(
        (t) => t.type() === "service_worker" && t.url().startsWith(`chrome-extension://${extensionId}/`),
        { timeout: READY_TIMEOUT_MS }
      );
      return target.worker();
    },

    // Wakes the worker if it was stopped: tabs.query needs a live worker to answer.
    async tabs() {
      return (await instance.worker()).evaluate(() =>
        chrome.tabs.query({}).then((tabs) =>
          tabs.map(({ id, index, active, openerTabId, url, pendingUrl }) => ({ id, index, active, openerTabId, url: url || pendingUrl }))
        )
      );
    },

    // Stops the worker the way Chrome does when it goes idle (the Stop button in chrome://serviceworker-internals). Closing the worker's DevTools target instead deletes the worker for good once Puppeteer has evaluated in it, which no user can cause.
    async stopWorker(page = instance.page) {
      const cdp = await page.createCDPSession();
      const versions = new Map();
      cdp.on("ServiceWorker.workerVersionUpdated", (e) => {
        for (const v of e.versions) versions.set(v.versionId, v);
      });
      await cdp.send("ServiceWorker.enable");
      const ours = () => [...versions.values()].find((v) => v.scriptURL.startsWith(`chrome-extension://${extensionId}/`));
      const running = await waitFor(() => ours()?.runningStatus === "running" && ours());
      if (!running) return false;
      await cdp.send("ServiceWorker.stopWorker", { versionId: running.versionId });
      const stopped = await waitFor(() => ours()?.runningStatus === "stopped");
      await cdp.detach();
      return Boolean(stopped);
    },

    // Evaluates an expression in this extension's isolated world in `frame`, acting as its content script the way a compromised renderer process could.
    async extensionEval(frame, expression) {
      const state = await frameSession(frame);
      const world = [...state.contexts.values()].find(
        (c) => c.auxData?.type === "isolated" && c.auxData.frameId === frame._id && c.origin?.includes(extensionId)
      );
      if (!world) throw new Error(`no extension world in ${frame.url()}`);
      const { result, exceptionDetails } = await state.cdp.send("Runtime.evaluate", {
        expression,
        contextId: world.id,
        awaitPromise: true,
        returnByValue: true,
      });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    },

    async shot(name, page = instance.page) {
      shotCount += 1;
      const file = path.join(evidenceDir, `${String(shotCount).padStart(2, "0")}-${name}.png`);
      await page.screenshot({ path: file });
      return path.relative(REPO, file);
    },

    readHints: (page = instance.page) => readHints(page, frameSession, ownsSession),
    // On pages with frames, each frame draws its hints when its own message arrives, so wait until the count stops changing.
    async waitForHints(page = instance.page) {
      const read = () => readHints(page, frameSession, ownsSession);
      let hints = await waitFor(async () => {
        const h = await read();
        return h?.length > 0 && h;
      });
      for (;;) {
        await sleep(HINTS_SETTLE_MS);
        const again = await read();
        if (!again || again.length === hints.length) return again;
        hints = again;
      }
    },
    // Closing hints in frames also goes through the worker, so give it a moment.
    hintsGone: async (page = instance.page) =>
      (await waitFor(async () => (await readHints(page, frameSession, ownsSession)) === null, { timeout: 1000 })) === true,
    hintsShown: async (page = instance.page) => (await readHints(page, frameSession, ownsSession)) !== null,
    labelFor: (selector, frame = instance.page.mainFrame()) =>
      labelFor(frame.page(), selector, frame, frameSession, ownsSession),

    async type(keys, page = instance.page) {
      if (keys == null) throw new Error("nothing to type: the target has no hint label");
      for (const key of keys) await page.keyboard.press(key);
      // DevTools acknowledges a key only after the page's handlers ran, and on a page without frames the content script does all its work inside the keydown handler. On a page with frames the effect travels through the service worker, which no page state marks as done, so give it a moment.
      if (page.frames().length > 1) await sleep(FRAMES_SETTLE_MS);
    },

    async close() {
      try {
        await Promise.race([browser.close(), sleep(5000).then(() => { throw new Error("close timed out"); })]);
      } catch {
        if (pid) {
          try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
        }
      }
      await server.close();
      await fs.writeFile(path.join(evidenceDir, "log.json"), JSON.stringify(log, null, 2));
    },
  };

  // runnerPid is this Node process: while it is alive the run is in progress, and cleanup.mjs leaves its Chrome alone.
  try {
    await fs.writeFile(
      path.join(evidenceDir, "instance.json"),
      JSON.stringify({ pid, userDataDir, runnerPid: process.pid, port: new URL(server.baseUrl).port, extensionId, chrome: chromeVersion }, null, 2)
    );
  } catch (error) {
    await instance.close().catch(() => {});
    throw error;
  }
  return instance;
}

// Returns the hints currently drawn in every frame (including ones hidden by filtering), each tagged with its Puppeteer frame, or null when no frame has a hint overlay.
async function readHints(page, frameSession, ownsSession) {
  const all = [];
  let overlays = 0;
  for (const frame of page.frames()) {
    const { cdp } = await frameSession(frame);
    const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
    // A frame sharing its parent's session hangs off its <iframe> node there.
    const doc = ownsSession(frame) ? root : findNode(root, (n) => n.frameId === frame._id && n.contentDocument)?.contentDocument;
    if (!doc) continue;
    for (const host of findAll(doc, (n) => n.attributes?.some((a, i) => i % 2 === 0 && a === "data-link-hints"))) {
      if (!host.shadowRoots?.[0]) continue;
      overlays += 1;
      const { object } = await cdp.send("DOM.resolveNode", { backendNodeId: host.shadowRoots[0].backendNodeId });
      const { result } = await cdp.send("Runtime.callFunctionOn", {
        objectId: object.objectId,
        returnByValue: true,
        functionDeclaration: `function () {
          return [...this.querySelectorAll(".hint")].map((n) => {
            const r = n.getBoundingClientRect();
            return {
              label: n.textContent,
              typed: n.querySelector(".typed")?.textContent ?? "",
              hidden: n.classList.contains("hidden"),
              left: parseFloat(n.style.left),
              top: parseFloat(n.style.top),
              right: r.right,
              bottom: r.bottom,
            };
          });
        }`,
      });
      await cdp.send("Runtime.releaseObject", { objectId: object.objectId });
      all.push(...result.value.map((hint) => ({ ...hint, frame })));
    }
  }
  return overlays ? all : null;
}

function children(node) {
  return [...(node.children ?? []), ...(node.shadowRoots ?? [])];
}

function findNode(node, predicate) {
  if (predicate(node)) return node;
  for (const child of [...children(node), ...(node.contentDocument ? [node.contentDocument] : [])]) {
    const found = findNode(child, predicate);
    if (found) return found;
  }
  return null;
}

// Stays inside one document: child frames are read on their own.
function findAll(node, predicate, found = []) {
  if (predicate(node)) found.push(node);
  for (const child of children(node)) findAll(child, predicate, found);
  return found;
}

// Hints carry no reference to their element, so match by position within the element's frame: the extension places each hint at the top-left of the element's first visible rect, clamped to the frame's viewport.
async function labelFor(page, selector, frame, frameSession, ownsSession) {
  const pos = await frame.$eval(selector, (el) => {
    const r = [...el.getClientRects()].find((rect) => rect.width >= 1 && rect.height >= 1);
    return r ? { left: Math.max(r.left, 0), top: Math.max(r.top, 0) } : null;
  });
  if (!pos) return null;
  const hints = await readHints(page, frameSession, ownsSession);
  const hit = hints?.find(
    (h) => h.frame === frame && !h.hidden && Math.abs(h.left - pos.left) < 0.5 && Math.abs(h.top - pos.top) < 0.5
  );
  return hit?.label ?? null;
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitFor(fn, { timeout = 3000, interval = 50 } = {}) {
  const deadline = Date.now() + timeout;
  let value;
  while (Date.now() < deadline) {
    value = await fn();
    if (value) return value;
    await sleep(interval);
  }
  return value;
}
