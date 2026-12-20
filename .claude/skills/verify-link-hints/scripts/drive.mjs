#!/usr/bin/env node
// Runs named drives against the extension in a fresh Chrome per drive and writes evidence to .verify-evidence/<run>/<drive>/.
// Usage: drive.mjs [--serial | --jobs N] <drive>... | all | --list. VERIFY_JOBS=N sets the default for --jobs. Exits 1 when any check fails.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { launch, timestamp, waitFor, sleep, EVIDENCE_ROOT, REPO } from "./harness.mjs";


const pageKeys = (h) => h.page.$eval("body", (b) => +b.dataset.pageKeys);
const hash = (h, page = h.page) => page.evaluate(() => location.hash);
const activeId = (h) => h.page.evaluate(() => document.activeElement?.id ?? null);

const DRIVES = {
  async smoke(h, check) {
    await check("content script injected", await h.goto("/basic.html"));
    await h.shot("before");
    await h.type("f");
    const hints = await h.readHints();
    await check("f shows hints", hints?.length > 0, `${hints?.length} hints`);
    await h.shot("hints-shown");
    const label = await h.labelFor("#link-3");
    await check("#link-3 has a hint", Boolean(label), label);
    await h.type(label);
    await check("typing the label follows the link", (await waitFor(async () => (await hash(h)) === "#target-3")) === true, await hash(h));
    await check("hints close after following", !(await h.hintsShown()));
    await h.shot("after-follow");
  },

  async "large-page"(h, check) {
    const ELEMENTS = 100000;
    const PRESSES = 5;
    // The budget is relative to the page visiting every element itself, measured right before each press, so a busy machine slows both sides alike. Hinting measures 10 to 15 walks; walking the page twice with an extension API call per element measures 21 to 27.
    const MAX_WALKS = 18;
    await h.goto("/basic.html");
    await h.page.evaluate((n) => {
      const box = document.createElement("div");
      box.id = "large-box";
      for (let i = 0; i < n; i++) box.append(document.createElement("span"));
      document.body.append(box);
    }, ELEMENTS);
    // The first press after the page grows also pays for style and layout of the new elements, which the extension doesn't cause.
    await h.page.keyboard.press("f");
    await h.type(["Escape"]);
    const ratios = [];
    const details = [];
    for (let i = 0; i < PRESSES; i++) {
      const walkMs = await h.page.evaluate(() => {
        const start = performance.now();
        document.querySelectorAll("*").forEach((el) => el.shadowRoot);
        return performance.now() - start;
      });
      // The key press returns once the page has handled the keydown, and hints on a page without frames are drawn inside that handler.
      const start = Date.now();
      await h.page.keyboard.press("f");
      const pressMs = Date.now() - start;
      ratios.push(pressMs / walkMs);
      details.push(`${pressMs} ms / ${walkMs.toFixed(0)} ms`);
      await check(`press ${i + 1} shows hints`, await h.hintsShown());
      await h.type(["Escape"]);
    }
    const median = ratios.toSorted((a, b) => a - b)[Math.floor(PRESSES / 2)];
    await check(
      `hints with ${ELEMENTS} extra elements take at most ${MAX_WALKS} plain page walks`,
      median <= MAX_WALKS,
      `median ${median.toFixed(1)} walks; press / walk: ${details.join(", ")}`
    );
    await h.type("f");
    await h.shot("hints-shown");
    await h.type(await h.labelFor("#link-3"));
    await check("hints still follow links", (await waitFor(async () => (await hash(h)) === "#target-3")) === true, await hash(h));
  },

  async "click-button"(h, check) {
    await h.goto("/basic.html");
    await h.type("f");
    const label = await h.labelFor("#counter-button");
    await check("button has a hint", Boolean(label), label);
    await h.type(label);
    const clicks = await h.page.$eval("#counter-button", (b) => b.dataset.clicks);
    await check("button received exactly one click", clicks === "1", `clicks=${clicks}`);
    await check("focus moves to the button", (await activeId(h)) === "counter-button", await activeId(h));
  },

  async "focus-field"(h, check) {
    await h.goto("/basic.html");
    await h.type("f");
    const label = await h.labelFor("#name-input");
    await check("text field has a hint", Boolean(label), label);
    await h.type(label);
    await check("text field is focused", (await activeId(h)) === "name-input", await activeId(h));
    const value = await h.page.$eval("#name-input", (i) => i.value);
    await check("label keys are not typed into the field", value === "", JSON.stringify(value));
    await h.type("x");
    await check("next key types into the field", (await h.page.$eval("#name-input", (i) => i.value)) === "x");
  },

  async "new-tab"(h, check) {
    await h.goto("/basic.html");
    const before = await h.tabs();
    const opener = before.find((t) => t.active);
    await h.type("F");
    await h.shot("hints-shown");
    const label = await h.labelFor("#landing-link");
    await check("link has a hint", Boolean(label), label);
    await h.type(label);
    const target = await h.browser
      .waitForTarget((t) => t.type() === "page" && t.url().includes("/landing?from=hint"), { timeout: 3000 })
      .catch(() => null);
    await check("a new tab opens on the link", Boolean(target));
    const after = await h.tabs();
    const opened = after.find((t) => !before.some((b) => b.id === t.id));
    await check("new tab is in the background", opened && !opened.active, JSON.stringify(opened));
    await check("new tab sits right of the current tab", opened?.index === opener.index + 1, `index ${opened?.index}, opener ${opener.index}`);
    await check("new tab records its opener", opened?.openerTabId === opener.id);
    await check("current tab stays put", h.page.url().endsWith("/basic.html") && (await hash(h)) === "", h.page.url());
    await check("current tab stays active", after.find((t) => t.id === opener.id)?.active === true);
  },

  async "new-tab-schemes"(h, check) {
    const blocked = ["#chrome-link", "#file-link", "#data-link", "#view-source-link", "#extension-link", "#javascript-link"];
    await h.goto("/schemes-links.html");
    const fixtureUrl = h.page.url();
    // Targets that would load if opened with extension privilege: a page on this server, and a file of this extension that isn't web-accessible.
    await h.page.evaluate((base, id) => {
      document.getElementById("view-source-link").href = `view-source:${base}/landing?from=view-source`;
      document.getElementById("extension-link").href = `chrome-extension://${id}/manifest.json`;
    }, h.baseUrl, h.extensionId);
    // Tab URLs need the `tabs` permission, which the extension lacks, so page targets tell what opened. The Ctrl-click fallback may open a tab that Chrome fills with its blocked-page error; that is all the page itself could do.
    const newPageUrls = async (pagesBefore) =>
      (await h.browser.pages()).filter((p) => !pagesBefore.includes(p)).map((p) => p.url());
    const loadsNothing = (urls) => urls.every((u) => u.startsWith("chrome-error://"));
    for (const sel of blocked) {
      const pagesBefore = await h.browser.pages();
      await h.type("F");
      const label = await h.labelFor(sel);
      await check(`${sel} has a hint`, Boolean(label), label);
      await h.type(label);
      // In the new-tab drive a tab appears well within this time.
      await sleep(500);
      const opened = await newPageUrls(pagesBefore);
      await check(`F on ${sel} opens no tab showing its target`, loadsNothing(opened), JSON.stringify(opened));
      await check(`F on ${sel} leaves the current tab on the page`, h.page.url() === fixtureUrl, h.page.url());
    }
    await h.shot("after-blocked");

    // content.js is the first filter; the worker must also refuse on its own, whatever a frame sends it.
    const state = await h.session(h.page);
    const world = [...state.contexts.values()].find(
      (c) => c.auxData?.type === "isolated" && c.auxData.frameId === h.page.mainFrame()._id && c.origin?.includes(h.extensionId)
    );
    await check("extension world found in the page", Boolean(world));
    const pagesBeforeDirect = await h.browser.pages();
    const urls = [
      "chrome://version/",
      "file:///etc/hostname",
      "data:text/html,hi",
      `view-source:${h.baseUrl}/landing?from=view-source`,
      `chrome-extension://${h.extensionId}/manifest.json`,
      "javascript:void 0",
      "not a url",
    ];
    for (const url of urls) {
      await state.cdp.send("Runtime.evaluate", {
        expression: `chrome.runtime.sendMessage(${JSON.stringify({ type: "openInNewTab", url })})`,
        contextId: world.id,
      });
    }
    await sleep(500);
    const openedDirect = await newPageUrls(pagesBeforeDirect);
    await check("worker opens no tab for non-http(s) URLs sent to it", openedDirect.length === 0, JSON.stringify(openedDirect));

    const before = await h.tabs();
    await h.type("F");
    const label = await h.labelFor("#http-link");
    await h.type(label);
    const target = await h.browser
      .waitForTarget((t) => t.type() === "page" && t.url().includes("/landing?from=schemes"), { timeout: 3000 })
      .catch(() => null);
    await check("F on an http link still opens a new tab", Boolean(target));
    const opened = (await h.tabs()).find((t) => !before.some((b) => b.id === t.id));
    await check("http tab opens in the background", opened && !opened.active, JSON.stringify(opened));
  },

  async "hint-typing"(h, check) {
    await h.goto("/basic.html");
    const keysBefore = await pageKeys(h);
    await h.type("f");
    const all = await h.readHints();
    const twoChar = all.find((x) => x.label.length === 2);
    await check("page has enough targets for two-character labels", Boolean(twoChar), `${all.length} hints`);
    const prefix = twoChar.label[0];
    await h.type(prefix);
    const filtered = await h.readHints();
    const shown = filtered.filter((x) => !x.hidden);
    await check("typing a character hides non-matching hints", shown.length === all.filter((x) => x.label.startsWith(prefix)).length && shown.every((x) => x.label.startsWith(prefix)), `${shown.length} shown`);
    await check("typed character is marked on matching hints", shown.every((x) => x.typed === prefix));
    await h.shot("filtered");
    await h.type(["Backspace"]);
    await check("Backspace shows every hint again", (await h.readHints()).every((x) => !x.hidden));
    await h.type("z");
    await check("a key outside the hint alphabet changes nothing", (await h.readHints())?.every((x) => !x.hidden));
    await h.type(["Escape"]);
    await check("Esc closes hints", !(await h.hintsShown()));
    await check("page saw none of these keys", (await pageKeys(h)) === keysBefore, `${(await pageKeys(h)) - keysBefore} keys leaked`);
    await check("hash unchanged (nothing followed)", (await hash(h)) === "");
  },

  async dismiss(h, check) {
    await h.goto("/basic.html");
    await h.type("f");
    await h.page.evaluate(() => window.scrollBy(0, 40));
    await check("scrolling closes hints", (await waitFor(async () => !(await h.hintsShown()), { timeout: 1000 })) === true);
    await h.type("f");
    await h.page.mouse.click(5, 790);
    await check("clicking closes hints", !(await h.hintsShown()));
    await h.type("f");
    await h.page.setViewport({ width: 1000, height: 700 });
    await check("resizing closes hints", (await waitFor(async () => !(await h.hintsShown()), { timeout: 1000 })) === true);
    await h.type("f");
    await check("hints open again after each dismissal", await h.hintsShown());
  },

  async "text-fields"(h, check) {
    await h.goto("/basic.html");
    // Each entry is an expression the page evaluates to get the field.
    const fields = [
      ["text input", `document.getElementById("name-input")`],
      ["textarea", `document.getElementById("notes")`],
      ["contenteditable", `document.getElementById("editable")`],
      ["input in open shadow root", `document.getElementById("open-shadow-host").shadowRoot.querySelector("input")`],
      ["input in closed shadow root", `window.__closedShadowInput`],
    ];
    const field = (expr, action) =>
      h.page.evaluate(`(() => { const el = ${expr}; ${action} })()`);
    for (const [name, expr] of fields) {
      // One key at a time: if `f` opens hints, a following `F` would be read as a hint label and follow something.
      for (const key of ["f", "F"]) {
        await field(expr, `el.value !== undefined ? (el.value = "") : (el.textContent = ""); el.focus();`);
        await h.type(key);
        const value = await field(expr, `return el.value ?? el.textContent;`);
        const shown = await h.hintsShown();
        if (shown) await h.shot(`hints-over-${name.replace(/\W+/g, "-")}-${key}`);
        await check(`${name}: ${key} types text, no hints`, value === key && !shown, `value=${JSON.stringify(value)} hints=${shown}`);
        if (shown) await h.type(["Escape"]);
      }
    }
  },

  async "untrusted-events"(h, check) {
    // Keys dispatched by script in the page's own world arrive with isTrusted false, as a hostile page or embed would send them.
    const forgeKeys = (frame, keys) =>
      frame.evaluate((keys) => {
        for (const key of keys) {
          for (const type of ["keydown", "keypress", "keyup"]) {
            window.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true }));
          }
        }
      }, keys);
    // Frames coordinate through the worker, so forged hints would appear only after a round trip.
    const settle = () => sleep(400);

    await h.goto("/basic.html");
    await forgeKeys(h.page.mainFrame(), ["f"]);
    await settle();
    const forgedOpen = await h.hintsShown();
    await check("forged f opens no hints", !forgedOpen);
    // Otherwise the real f below would be read as a label key.
    if (forgedOpen) await h.type(["Escape"]);

    await h.type("f");
    const label = await h.labelFor("#counter-button");
    await check("button has a hint", Boolean(label), label);
    await forgeKeys(h.page.mainFrame(), [...label]);
    await settle();
    const clicks = await h.page.$eval("#counter-button", (b) => b.dataset.clicks);
    await check("forged label keys click nothing", clicks === "0", `clicks=${clicks}`);
    await check("forged label keys leave the hints unfiltered", (await h.readHints())?.every((x) => !x.hidden && x.typed === ""));
    await h.page.evaluate(() => window.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    await settle();
    await check("forged mousedown leaves the hints up", await h.hintsShown());
    await h.type(label);
    const realClicks = await h.page.$eval("#counter-button", (b) => b.dataset.clicks);
    await check("the user's own label keys still click", realClicks === "1", `clicks=${realClicks}`);

    await h.goto("/visibility.html");
    const cross = h.page.frames().find((f) => f.url().endsWith("/frame.html?cross"));
    await h.type("f");
    await h.waitForHints();
    // Labels depend only on the targets, so the label the user sees now is the one a forged session would hand out.
    const topLabel = await h.labelFor("#visible-link");
    await check("top-page link has a hint", Boolean(topLabel), topLabel);
    if (!topLabel) return;
    await h.type(["Escape"]);
    await check("Esc closes hints", await h.hintsGone());

    await forgeKeys(h.page.mainFrame(), ["f"]);
    await settle();
    const forgedTopOpen = await h.hintsShown();
    await check("forged f in the top page opens no hints in any frame", !forgedTopOpen);
    if (forgedTopOpen) {
      await h.type(["Escape"]);
      await h.hintsGone();
    }
    await forgeKeys(cross, ["f"]);
    await settle();
    const shownInAnyFrame = await h.hintsShown();
    if (shownInAnyFrame) await h.shot("forged-hints-from-cross-origin-frame");
    await check("forged f in a cross-origin frame opens no hints in any frame", !shownInAnyFrame);
    await forgeKeys(cross, [...topLabel]);
    await settle();
    await check("forged keys in a cross-origin frame follow nothing in the top page", (await hash(h)) === "", await hash(h));

    // An embed that could close hints with forged scroll or resize events could keep them from ever showing.
    await h.type("f");
    await check("hints are up before the forged scroll and resize", (await h.waitForHints())?.length > 0);
    for (const frame of [cross, h.page.mainFrame()]) {
      await frame.evaluate(() => {
        window.dispatchEvent(new Event("scroll"));
        window.dispatchEvent(new Event("resize"));
      });
    }
    await settle();
    await check("forged scroll and resize events leave the hints up", await h.hintsShown());
    await h.type(["Escape"]);
    await check("Esc still closes them", await h.hintsGone());

    // Every frame learns the session id from `collect`, so a frame that didn't start the session must still be unable to steer it. Evaluating in the extension's world stands in for a compromised renderer.
    await h.goto("/frames-session.html");
    const empty = h.page.frames().find((f) => f.url().endsWith("/frames-empty.html"));
    await h.extensionEval(empty, `chrome.runtime.onMessage.addListener((m) => { if (m?.type === "collect") globalThis.__session = m.session; }); true`);
    await h.type("f");
    await h.waitForHints();
    const stolen = await h.labelFor("#top-link");
    const session = await h.extensionEval(empty, "globalThis.__session ?? null");
    await check("the other frame learned the session id and the label", Boolean(session && stolen), `${session} ${stolen}`);
    if (!session || !stolen) return;
    const follow = { type: "follow", session, label: stolen, newTab: false };
    await h.extensionEval(empty, `chrome.runtime.sendMessage(${JSON.stringify({ type: "broadcast", payload: follow })}); true`);
    await settle();
    await check("a follow from a frame that didn't start the session follows nothing", (await hash(h)) === "", await hash(h));
    await check("and leaves the hints up", await h.hintsShown());
  },

  async "which-elements"(h, check) {
    await h.goto("/visibility.html");
    await h.type("f");
    await h.waitForHints();
    await h.shot("hints-shown");
    const expectHint = ["#visible-link", "#role-button", "#onclick-div", "#tabindex-div", "#outer-link"];
    const expectNone = ["#hidden-link", "#transparent-link", "#disabled-button", "#aria-hidden-link", "#covered-link", "#below-fold"];
    for (const sel of expectHint) await check(`${sel} gets a hint`, Boolean(await h.labelFor(sel)));
    for (const sel of expectNone) await check(`${sel} gets no hint`, !(await h.labelFor(sel)));
    const hints = await h.readHints();
    if (!hints) return;
    const outer = await h.page.$eval("#outer-link", (a) => a.getClientRects()[0].toJSON());
    const stacked = hints.filter((x) => Math.abs(x.left - outer.left) < 0.5 && Math.abs(x.top - outer.top) < 0.5);
    await check("nested link and role=button share one hint", stacked.length === 1, `${stacked.length} hints`);
    await check("button inside an open shadow root gets a hint", Boolean(await h.labelFor("pierce/#shadow-button")));
    const closedPos = await h.page.evaluate(() => {
      const r = window.__closedShadowButton.getClientRects()[0];
      return { left: r.left, top: r.top };
    });
    await check("button inside a closed shadow root gets a hint", hints.some((x) => x.frame === h.page.mainFrame() && Math.abs(x.left - closedPos.left) < 0.5 && Math.abs(x.top - closedPos.top) < 0.5));
    const frameNamed = (query) => h.page.frames().find((f) => f.url().endsWith(query));
    const sameOrigin = frameNamed("/frame.html");
    const crossOrigin = frameNamed("/frame.html?cross");
    const offscreen = frameNamed("/frame.html?offscreen");
    await check("hints in the same-origin frame", hints.some((x) => x.frame === sameOrigin), `${hints.filter((x) => x.frame === sameOrigin).length} hints`);
    await check("hints in the cross-origin frame", hints.some((x) => x.frame === crossOrigin), `${hints.filter((x) => x.frame === crossOrigin).length} hints`);
    await check("no hints in the frame scrolled out of view", !hints.some((x) => x.frame === offscreen));
    const srcdoc = h.page.frames().find((f) => f.url() === "about:srcdoc");
    await check("hints in a srcdoc frame", Boolean(await h.labelFor("#srcdoc-link", srcdoc)));
    await check("labels are unique across frames", new Set(hints.map((x) => x.label)).size === hints.length);
    const crossLabel = await h.labelFor("#frame-link", crossOrigin);
    await h.type(crossLabel);
    const crossHash = () => crossOrigin.evaluate(() => location.hash);
    await check("typing a cross-origin frame's label follows its link", (await waitFor(async () => (await crossHash()) === "#frame-target")) === true, await crossHash());
    await check("hints close in every frame", await h.hintsGone());
    await check("top page did not navigate", (await hash(h)) === "");
  },

  async frames(h, check) {
    await h.goto("/visibility.html");
    const cross = h.page.frames().find((f) => f.url().endsWith("/frame.html?cross"));
    const visibleShown = (hints, frame) => hints.filter((x) => x.frame === frame && !x.hidden);

    await h.type("f");
    const all = await h.waitForHints();
    // A two-letter label, so typing its first letter filters instead of following.
    const crossLabel = all.find((x) => x.frame === cross && x.label.length === 2)?.label;
    await check("cross-origin frame has a two-letter label", Boolean(crossLabel), `${all?.length} hints`);
    if (!crossLabel) return;
    await h.type(crossLabel[0]);
    const expected = all.filter((x) => x.label.startsWith(crossLabel[0])).length;
    // The filter reaches other frames through the worker, so wait for it rather than read once.
    const filtered = (await waitFor(async () => {
      const now = await h.readHints();
      return now?.filter((x) => !x.hidden).length === expected && now;
    })) || (await h.readHints());
    await check("typing filters hints in every frame", filtered.filter((x) => !x.hidden).length === expected, `${filtered.filter((x) => !x.hidden).length} shown, expected ${expected}`);
    await check("typed letter is marked inside the cross-origin frame", visibleShown(filtered, cross).every((x) => x.typed === crossLabel[0]));
    await h.shot("filtered-across-frames");
    await h.type(["Escape"]);
    await check("Esc closes hints in every frame", await h.hintsGone());

    await h.type("f");
    await h.waitForHints();
    await h.page.mouse.click(600, 700);
    await check("a click closes hints in every frame", await h.hintsGone());

    await h.type("F");
    await h.waitForHints();
    await h.type(await h.labelFor("#frame-link", cross));
    const tab = await h.browser
      .waitForTarget((t) => t.type() === "page" && t.url().includes("/frame.html?cross#frame-target"), { timeout: 3000 })
      .catch(() => null);
    await check("F on a cross-origin frame's link opens it in a new tab", Boolean(tab));

    // Starting inside a frame makes that frame the controller; the top page's targets still get labels.
    await cross.focus("#frame-link");
    await h.type("f");
    const fromFrame = await h.waitForHints();
    await check("f pressed inside a frame shows hints in the top page too", fromFrame?.some((x) => x.frame === h.page.mainFrame()));
    if (!fromFrame?.some((x) => x.frame === h.page.mainFrame())) return;
    await h.type(await h.labelFor("#visible-link"));
    await check("a top-page label typed inside the frame follows the top-page link", (await waitFor(async () => (await hash(h)) === "#visible")) === true, await hash(h));
  },

  async "frames-dismiss"(h, check) {
    await h.goto("/frames-session.html");
    const empty = h.page.frames().find((f) => f.url().endsWith("/frames-empty.html"));

    await h.type("f");
    const hints = await h.waitForHints();
    await check("the frame without clickables draws no hints", hints?.length > 0 && !hints.some((x) => x.frame === empty), `${hints?.length} hints`);
    // Focusing the <iframe> moves keyboard focus into it without a mousedown.
    await h.page.focus("#empty-frame");
    await check("focus is inside the frame without hints", await empty.evaluate(() => document.hasFocus()));
    await h.type(["Escape"]);
    await check("Esc inside a frame without hints closes hints everywhere", await h.hintsGone());

    // A fresh page, so hints left up by a failed check above can't make this one pass.
    await h.goto("/frames-session.html");
    await h.type("f");
    await check("hints are up before the click", (await h.waitForHints())?.length > 0);
    const box = await (await h.page.$("#empty-frame")).boundingBox();
    await h.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await check("a click inside a frame without hints closes hints everywhere", await h.hintsGone());

    await h.goto("/frames-outer.html");
    const cross = h.page.frames().find((f) => f.url().endsWith("/frame.html?cross"));
    await cross.focus("#frame-link");
    await h.type("f");
    const inFrame = await h.waitForHints();
    await check("only the frame has hints", inFrame?.length > 0 && inFrame.every((x) => x.frame === cross), `${inFrame?.length} hints`);
    await h.page.evaluate(() => window.scrollBy(0, 40));
    await check("scrolling a top page without hints closes the frame's hints", await h.hintsGone());
  },

  async "frames-sessions"(h, check) {
    await h.goto("/frames-session.html");
    const inner = h.page.frames().find((f) => f.url().endsWith("/frame.html"));

    await h.type("f");
    await h.waitForHints();
    // Moving focus without a mousedown leaves the first session open while the frame starts a second one.
    await inner.focus("#frame-link");
    await h.type("f");
    await sleep(400);
    // In the second session the frame steers, so its first letter of a two-letter label filters; a second f that did nothing would leave the frame's keys unhandled.
    const twoLetter = (await h.readHints())?.find((x) => x.label.length === 2)?.label;
    await check("the frame's f opened a second session", Boolean(twoLetter));
    if (!twoLetter) return;
    await h.type(twoLetter[0]);
    await check("keys typed in the frame filter the second session's hints", Boolean(await waitFor(async () => (await h.readHints())?.some((x) => x.hidden))));
    await h.type(["Escape"]);
    await check("Esc in the frame that started the second session closes hints", await h.hintsGone());
    await h.page.focus("#top-link");
    const keysBefore = await pageKeys(h);
    await h.type("x");
    await check("keys reach the top page once the second session is closed", (await pageKeys(h)) === keysBefore + 1, `${(await pageKeys(h)) - keysBefore} of 1 keys reached the page`);
  },

  async "frames-controller-gone"(h, check) {
    const startInFrame = async () => {
      const inner = h.page.frames().find((f) => f.url().endsWith("/frame.html"));
      await inner.focus("#frame-link");
      await h.type("f");
      return h.waitForHints();
    };

    await h.goto("/frames-session.html");
    const hints = await startInFrame();
    await check("f pressed in the same-origin frame shows hints in the top page", hints?.some((x) => x.frame === h.page.mainFrame()));
    await h.page.evaluate(() => document.getElementById("link-frame").remove());
    await check("removing the frame where f was pressed closes hints everywhere", await h.hintsGone());

    await h.goto("/frames-session.html");
    await startInFrame();
    await h.page.evaluate(() => (document.getElementById("link-frame").src = "/frames-empty.html"));
    await check("navigating the frame where f was pressed closes hints everywhere", await h.hintsGone());
  },

  async "frames-scroll-before-show"(h, check) {
    await h.goto("/frames-session.html");
    // A frame that never loads never reports, so the top page waits out the collect timeout before drawing hints.
    await h.page.evaluate(() => {
      const frame = document.createElement("iframe");
      frame.src = "/hang";
      document.body.append(frame);
    });
    // Without the scroll, hints appear once the wait for the silent frame ends; otherwise "no hints" below would pass for a page that never draws any.
    await h.type("f");
    await check("without a scroll, hints appear on this page", (await h.waitForHints())?.length > 0);
    await h.type(["Escape"]);
    await check("Esc closes them", await h.hintsGone());
    await h.type("f");
    await sleep(60);
    await h.page.evaluate(() => window.scrollBy(0, 100));
    await sleep(500);
    const hints = await h.readHints();
    // Either the scroll closed the hints, or it came before the page collected its targets and the hints match the scrolled page.
    const lowerLabel = hints && (await h.labelFor("#lower-link"));
    await check("hints are not left at positions from before the scroll", hints === null || Boolean(lowerLabel), hints ? `${hints.length} hints, #lower-link label ${lowerLabel}` : "hints closed");
  },

  async "frames-races"(h, check) {
    const top = h.page.mainFrame();
    const appendFrame = (attrs) =>
      h.page.evaluate((attrs) => {
        const el = document.createElement(attrs.tag);
        for (const [k, v] of Object.entries(attrs)) if (k !== "tag") el.setAttribute(k, v);
        document.body.prepend(el);
      }, attrs);

    // Chrome stops an idle worker after about 30 s; the next f wakes it, and that wake must not eat the wait for frames to report.
    for (let i = 1; i <= 3; i++) {
      await h.goto("/frames-session.html");
      await h.stopWorker();
      await h.type("f");
      const hints = await h.waitForHints();
      const inTop = hints?.filter((x) => x.frame === top).length ?? 0;
      await check(`f with the worker stopped shows hints in the top page and the frame (${i} of 3)`, inTop > 0 && hints.some((x) => x.frame !== top), `${hints?.length ?? 0} hints, ${inTop} in the top page`);
    }

    // Walking a large top page takes longer than the wait for frames; the top page still gets its hints.
    await h.goto("/frames-session.html");
    await h.page.evaluate(() => {
      const box = document.createElement("div");
      for (let i = 0; i < 100000; i++) box.append(document.createElement("span"));
      document.body.append(box);
    });
    await h.type("f");
    await h.waitForHints();
    await check("a page with 100,000 elements and a frame still gets hints in the top page", Boolean(await h.labelFor("#top-link")));
    await h.type(["Escape"]);
    await h.hintsGone();

    // Keys pressed back to back leave before the previous session's messages come back through the worker.
    await h.goto("/frames-session.html");
    await h.type("f");
    await h.waitForHints();
    await h.page.keyboard.press("Escape");
    await h.page.keyboard.press("f");
    await check("f pressed right after Esc opens hints again", (await h.waitForHints())?.length > 0);
    const label = await h.labelFor("#top-link");
    for (const key of label ?? "") await h.page.keyboard.press(key);
    await h.page.keyboard.press("f");
    await check("f pressed right after a label follows it", (await waitFor(async () => (await hash(h)) === "#top")) === true, await hash(h));
    await check("and opens hints again", (await h.waitForHints())?.length > 0);
    await h.type(["Escape"]);
    await check("Esc then closes them", await h.hintsGone());
    const keysBefore = await pageKeys(h);
    await h.type("x");
    await check("keys reach the page afterwards", (await pageKeys(h)) === keysBefore + 1, `${(await pageKeys(h)) - keysBefore} of 1 keys reached the page`);

    // A frame that never reports holds labels back; a label typed in that time is applied once labels exist, not dropped.
    await h.goto("/frames-session.html");
    await appendFrame({ tag: "iframe", src: "/hang" });
    await h.type("f");
    await h.waitForHints();
    const lower = await h.labelFor("#lower-link");
    await h.type(["Escape"]);
    await h.hintsGone();
    for (const key of ["f", ...(lower ?? "")]) await h.page.keyboard.press(key);
    await check("a label typed before labels are assigned still follows", (await waitFor(async () => (await hash(h)) === "#lower")) === true, `${lower} → ${await hash(h)}`);

    // An HTML document in <object> runs content scripts like a frame, so the top page has to expect its report.
    await h.goto("/frames-outer.html");
    await appendFrame({ tag: "object", data: "/frame.html?object", type: "text/html", width: "300", height: "60" });
    const objectFrame = await waitFor(() => h.page.frames().find((f) => f.url().endsWith("?object")));
    await h.waitForContentScript(h.page);
    for (let i = 1; i <= 3; i++) {
      await h.type("f");
      const hints = await h.waitForHints();
      const frames = new Set(hints?.map((x) => x.frame));
      await check(`both the <iframe> and the <object> draw hints (${i} of 3)`, objectFrame && frames.has(objectFrame) && frames.size === 2, `${frames.size} frames with hints`);
      await h.type(["Escape"]);
      await h.hintsGone();
    }
  },

  async "many-links"(h, check) {
    await h.goto("/many?n=200");
    const start = Date.now();
    await h.type("f");
    const hints = await waitFor(() => h.readHints());
    const ms = Date.now() - start;
    await h.shot("hints-shown");
    const labels = hints.map((x) => x.label);
    const lengths = labels.reduce((acc, l) => ({ ...acc, [l.length]: (acc[l.length] ?? 0) + 1 }), {});
    await check("all 200 on-screen links get a hint", labels.length === 200, `${labels.length} hints`);
    await check("labels are unique", new Set(labels).size === labels.length);
    await check("195 two-character and 5 three-character labels", lengths[2] === 195 && lengths[3] === 5, JSON.stringify(lengths));
    await check("hints appear within 500 ms", ms < 500, `${ms} ms including key round trip`);
    const label = await h.labelFor("#many-199");
    await h.type(label);
    await check("the last link can be followed", (await waitFor(async () => (await hash(h)) === "#many-199")) === true, label);
  },

  async "repeated-use"(h, check) {
    await h.goto("/basic.html");
    for (let i = 0; i < 5; i++) {
      await h.type("f");
      await h.type(["Escape"]);
    }
    const overlays = await h.page.$$eval("[data-link-hints]", (n) => n.length);
    await check("opening and closing five times leaves no overlay behind", overlays === 0, `${overlays} overlays`);
    for (const n of [1, 2, 1]) {
      await h.type("f");
      await h.type(await h.labelFor(`#link-${n}`));
      await check(`following #link-${n} again works`, (await waitFor(async () => (await hash(h)) === `#target-${n}`)) === true, await hash(h));
    }
    await h.page.evaluate(() => (location.hash = ""));
    await h.type("f");
    const label = await h.labelFor("#link-4");
    await h.page.$eval("#link-4", (a) => a.remove());
    await h.type(label);
    await sleep(300);
    await check("stale hint: hints close and nothing throws", !(await h.hintsShown()) && !h.log.some((l) => l.kind === "exception"));
    await check("stale hint: the removed link is not followed", (await hash(h)) === "", await hash(h));
  },

  async "narrow-viewport"(h, check) {
    await h.goto("/basic.html");
    await h.type("f");
    await h.shot("hints-shown");
    const hints = await h.readHints();
    const vw = 360;
    const outside = hints.filter((x) => x.left < 0 || x.top < 0 || x.right > vw);
    await check("hints appear at 360 px wide", hints.length > 0, `${hints.length} hints`);
    await check("every hint fits inside the viewport", outside.length === 0, JSON.stringify(outside));
    const label = await h.labelFor("#edge-link");
    await check("right-edge link has a hint", Boolean(label));
    await h.type(label);
    await check("right-edge link can be followed", (await waitFor(async () => (await hash(h)) === "#target-edge")) === true);
  },

  async "keyboard-only"(h, check) {
    await h.goto("/basic.html");
    await h.type(["Tab", "Tab"]);
    await check("Tab moved focus to a link", (await activeId(h))?.startsWith("link-"), await activeId(h));
    await h.type("f");
    await check("f works while a link has keyboard focus", await h.hintsShown());
    await h.type(await h.labelFor("#counter-button"));
    await check("button clicked without the mouse", (await h.page.$eval("#counter-button", (b) => b.dataset.clicks)) === "1");
    await h.type(["Enter"]);
    await check("focus landed on the button, so Enter clicks it again", (await h.page.$eval("#counter-button", (b) => b.dataset.clicks)) === "2");
  },

  async "extension-reload"(h, check) {
    await h.goto("/basic.html");
    await h.type("f");
    await check("hints shown before reload", await h.hintsShown());
    // Reinstall from the same folder, as Chrome does for an update or the Reload button. Calling chrome.runtime.reload() through Puppeteer instead leaves the restarted extension without working content scripts, which no user can cause.
    const oldWorker = h.browser.targets().find((t) => t.type() === "service_worker");
    await h.browser.installExtension(REPO);
    // The reinstalled worker's target is new, and by the time it exists the old content script has been cut off.
    await h.browser.waitForTarget((t) => t.type() === "service_worker" && t !== oldWorker, { timeout: 5000 });
    // Count page targets, not chrome.tabs: evaluating in the reloaded worker races its startup.
    const pages = () => h.browser.targets().filter((t) => t.type() === "page").length;
    await h.type(["Escape"]);
    await check("Esc still closes hints opened before the reload", !(await h.hintsShown()));
    // Tabs open before the reload need a page reload (README); until then the old copy must step aside quietly.
    const before = pages();
    await h.type("F");
    await sleep(300);
    await check("F on a tab opened before the reload shows no hints", !(await h.hintsShown()));
    await h.shot("after-F-on-stale-tab");
    const errors = h.log.filter((l) => l.kind === "exception").map((l) => l.text.split("\n")[0]);
    await check("the old copy throws nothing", errors.length === 0, errors.join(" | "));
    await check("content script injected after page reload", await h.reload());
    await h.type("F");
    await h.type(await h.labelFor("#landing-link"));
    await waitFor(() => pages() > before);
    await check("after reloading the page, F opens a tab", pages() > before, `${pages()} pages`);
  },

  async "worker-stopped"(h, check) {
    // Don't evaluate in the worker before stopping it: once Puppeteer has, a restarted worker stays stuck in `starting`.
    await h.goto("/basic.html");
    await check("service worker stopped", await h.stopWorker());
    await waitFor(() => !h.browser.targets().some((t) => t.type() === "service_worker"));
    await h.type("F");
    await h.type(await h.labelFor("#landing-link"));
    const target = await h.browser
      .waitForTarget((t) => t.type() === "page" && t.url().includes("/landing?from=hint"), { timeout: 3000 })
      .catch(() => null);
    await check("F wakes the worker and opens the tab", Boolean(target));
  },

  async "slow-page"(h, check) {
    await check("content script runs while a subresource hangs", await h.goto("/slow.html"));
    const loaded = await h.page.evaluate(() => document.readyState);
    await check("page is still loading", loaded !== "complete", loaded);
    await h.type("f");
    const label = await h.labelFor("#slow-link");
    await check("link on the loading page has a hint", Boolean(label));
    await h.shot("hints-shown");
    await h.type(label);
    await check("link can be followed before load finishes", (await waitFor(async () => (await hash(h)) === "#slow-target")) === true);
  },

  async "error-page"(h, check) {
    const response = await h.page.goto(`${h.baseUrl}/status500`, { waitUntil: "domcontentloaded" });
    await check("server answered 500", response.status() === 500, String(response.status()));
    await check("content script runs on a 500 page", await h.waitForContentScript(h.page));
    await h.type("f");
    await h.type(await h.labelFor("#link-2"));
    await check("links on a 500 page can be followed", (await waitFor(async () => (await hash(h)) === "#target-2")) === true);
  },

  async "restricted-page"(h, check) {
    await h.page.goto("chrome://version");
    // goto waited for `load`, and Chrome injects document_idle scripts no later than just after it, so a short bound shows the script never comes without waiting out the full readiness timeout.
    await check("content script does not run on chrome:// pages", !(await h.waitForContentScript(h.page, { timeout: 1000 }).catch(() => false)));
    await h.type("f");
    await check("f does nothing there", !(await h.page.evaluate(() => Boolean(document.querySelector("[data-link-hints]")))));
    await check("no errors", !h.log.some((l) => l.kind === "exception"));
  },
};

const VIEWPORTS = { "narrow-viewport": { width: 360, height: 640 } };

async function runDrive(name, runDir) {
  const evidenceDir = path.join(runDir, name);
  const checks = [];
  const check = (what, pass, detail) => {
    checks.push({ check: what, pass: Boolean(pass), ...(detail !== undefined && { detail: String(detail) }) });
  };
  let h;
  try {
    h = await launch({ evidenceDir, ...VIEWPORTS[name] });
    await DRIVES[name](h, check);
  } catch (error) {
    checks.push({ check: h ? "drive finished without throwing" : "instance launched", pass: false, detail: error.stack });
    await h?.shot("error").catch(() => {});
  } finally {
    for (const url of h?.unreadyFrames ?? []) checks.push({ check: "content script got ready in every frame", pass: false, detail: url });
    await h?.close().catch((error) => checks.push({ check: "instance closed", pass: false, detail: error.stack }));
  }
  const result = { drive: name, pass: checks.every((c) => c.pass), checks };
  await fs.mkdir(evidenceDir, { recursive: true });
  await fs.writeFile(path.join(evidenceDir, "result.json"), JSON.stringify(result, null, 2));
  return result;
}

// Each drive has its own Chrome, port and evidence folder, so drives run side by side. Each Chrome runs several processes, so one drive per core keeps the machine usable for other work; more makes the run little faster while checks that depend on timing lose margin: the many-links time limit, large-page, and the extension's own frame-collection timeouts.
const DEFAULT_JOBS = Math.min(8, os.availableParallelism());

// Runs up to `jobs` drives at a time and reports each result in the order the drives were named, as soon as every earlier one has finished.
async function runAll(names, runDir, jobs, report) {
  const results = new Array(names.length);
  let next = 0;
  let reported = 0;
  async function worker() {
    while (next < names.length) {
      const i = next++;
      results[i] = await runDrive(names[i], runDir);
      while (reported < names.length && results[reported]) report(results[reported++]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(jobs, names.length) }, worker));
  return results;
}

function printResult(result) {
  console.log(`${result.pass ? "PASS" : "FAIL"} ${result.drive}`);
  for (const c of result.checks) if (!c.pass) console.log(`     ✗ ${c.check}${c.detail ? ` — ${c.detail}` : ""}`);
}

const args = process.argv.slice(2);
if (args.length === 0 || args.includes("--list")) {
  console.log(Object.keys(DRIVES).join("\n"));
  process.exit(args.length === 0 ? 1 : 0);
}
const jobsFlag = args.findIndex((a) => a === "--jobs");
const jobsArg = args.includes("--serial") ? "1" : jobsFlag >= 0 ? args[jobsFlag + 1] : process.env.VERIFY_JOBS;
const jobs = jobsArg === undefined ? DEFAULT_JOBS : Number(jobsArg);
if (!Number.isInteger(jobs) || jobs < 1) {
  console.error(`--jobs and VERIFY_JOBS take a whole number of at least 1, got ${JSON.stringify(jobsArg)}.`);
  process.exit(2);
}
const driveArgs = args.filter((a, i) => a !== "--serial" && a !== "--jobs" && !(jobsFlag >= 0 && i === jobsFlag + 1));
const names = driveArgs.includes("all") ? Object.keys(DRIVES) : driveArgs;
const unknown = names.filter((n) => !DRIVES[n]);
if (unknown.length) {
  console.error(`Unknown drive(s): ${unknown.join(", ")}. Run with --list.`);
  process.exit(2);
}

// The PID keeps two runs started in the same millisecond apart.
const runDir = path.join(EVIDENCE_ROOT, `${timestamp()}-${process.pid}`);
await fs.mkdir(runDir, { recursive: true });
const results = await runAll(names, runDir, jobs, printResult);
await fs.writeFile(path.join(runDir, "summary.json"), JSON.stringify(results, null, 2));
console.log(`\nEvidence: ${path.relative(REPO, runDir)}/`);
process.exit(results.every((r) => r.pass) ? 0 : 1);
