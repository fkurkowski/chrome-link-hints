// Link hints: `f` clicks the chosen element, `F` opens it in a new tab.
//
// A page without frames is hinted entirely here. A page with frames is hinted as a whole: the frame where `f` was pressed is the controller, every frame (top page included) collects and draws its own hints, and the controller hands out labels and decides what each key does. Frames talk only through the background worker, which carries messages only from this extension's own content scripts. Those start and steer hints only on trusted user input, so key, mouse, scroll and resize events dispatched by page script are ignored, and a frame accepts labels and keys only from the frame that started its session. A frame whose renderer process is compromised can still start a session of its own, as if the user had pressed `f` there.
(() => {
  const CLICKABLE_SELECTOR = [
    "a[href]",
    "button",
    "input:not([type=hidden])",
    "select",
    "textarea",
    "summary",
    "[contenteditable]:not([contenteditable=false])",
    "[onclick]",
    "[tabindex]:not([tabindex='-1'])",
    "[role=button]",
    "[role=link]",
    "[role=checkbox]",
    "[role=radio]",
    "[role=tab]",
    "[role=menuitem]",
    "[role=option]",
    "[role=switch]",
    "[role=treeitem]",
  ].join(",");

  // How long the controller waits for the other frames once the top frame has reported. Frames where content scripts can't run (other extensions' pages, chrome:// frames) never answer. The wait starts at the top frame's report, not at the key press, so waking a stopped worker and walking a large top page don't use it up.
  const COLLECT_TIMEOUT_MS = 200;
  // Bounds the wait for the top frame's own report, which needs only the worker; without it a dead worker would leave keys swallowed.
  const TOP_REPORT_TIMEOUT_MS = 2000;
  // Rendering in an offscreen cross-origin frame can be throttled, which delays IntersectionObserver indefinitely; no answer by then means not visible.
  const VISIBILITY_TIMEOUT_MS = 100;
  // Chrome's frame id for a tab's top frame.
  const TOP_FRAME_ID = 0;

  const STYLE = `
    :host { all: initial; }
    .hint {
      position: fixed;
      z-index: 2147483647;
      padding: 1px 3px;
      font: bold 12px/1.2 Helvetica, Arial, sans-serif;
      text-transform: uppercase;
      color: #302505;
      background: linear-gradient(to bottom, #fff785, #ffc542);
      border: 1px solid #c38a22;
      border-radius: 3px;
      box-shadow: 0 3px 7px rgba(0, 0, 0, 0.3);
      white-space: nowrap;
      pointer-events: none;
    }
    .typed { color: #d4ac3a; }
    .hidden { display: none; }
  `;

  /** Hints drawn in this frame: { session, host, hints: [{ label, element, node }] }. */
  let shown = null;
  /** Targets this frame collected for a session, waiting for their labels: { session, targets }. */
  let pending = null;
  /**
   * Set only in the frame where `f` was pressed: { session, newTab, typed, local, labels, queued, reports, expected, timer }.
   * `labels` is null while frames are still reporting, and keys typed meanwhile wait in `queued`; `local` means no frames are involved.
   */
  let controller = null;
  /**
   * The session this frame takes part in, from its `collect` (or its hints, without frames) until the session closes: { session, from, port }.
   * Every frame of the page joins, hints or not, so input anywhere on the page can close the session. `from` is the frame that started it; `port` is open only in that frame.
   */
  let active = null;

  // After the extension reloads or updates, this script keeps running in pages that were already open but can no longer reach the extension. It steps aside instead of failing; reloading the page loads the new copy.
  function orphaned() {
    if (chrome.runtime?.id) return false;
    teardown();
    return true;
  }

  function send(message) {
    try {
      chrome.runtime.sendMessage(message).catch(() => {});
    } catch {
      orphaned();
    }
  }

  const broadcast = (payload) => send({ type: "broadcast", payload });
  const sendTo = (frameId, payload) => send({ type: "sendTo", frameId, payload });

  const openOrClosedShadowRoot = chrome.dom?.openOrClosedShadowRoot?.bind(chrome.dom);
  // The only elements attachShadow accepts, besides custom elements. Asking the extension API about every other element is wasted time, and a large page has tens of thousands.
  const SHADOW_HOST_TAGS = new Set([
    "ARTICLE", "ASIDE", "BLOCKQUOTE", "BODY", "DIV", "FOOTER", "H1", "H2", "H3", "H4", "H5", "H6",
    "HEADER", "MAIN", "NAV", "P", "SECTION", "SPAN",
  ]);

  // Only HTML elements can host a shadow root, and chrome.dom.openOrClosedShadowRoot throws for any other element, such as SVG or MathML.
  function shadowRootOf(el) {
    if (!(el instanceof HTMLElement)) return null;
    if (el.shadowRoot) return el.shadowRoot;
    if (!SHADOW_HOST_TAGS.has(el.tagName) && !el.localName.includes("-")) return null;
    return openOrClosedShadowRoot?.(el) ?? null;
  }

  // The document and every shadow root inside it, open or closed.
  function* roots(root = document) {
    yield root;
    for (const el of root.querySelectorAll("*")) {
      const shadow = shadowRootOf(el);
      if (shadow) yield* roots(shadow);
    }
  }

  function composedParent(node) {
    return node instanceof ShadowRoot ? node.host : node.parentNode;
  }

  function composedContains(ancestor, node) {
    for (let n = node; n; n = composedParent(n)) if (n === ancestor) return true;
    return false;
  }

  function insideAriaHidden(el) {
    for (let n = el; n; n = composedParent(n)) {
      if (n.nodeType === Node.ELEMENT_NODE && n.getAttribute("aria-hidden") === "true") return true;
    }
    return false;
  }

  function isEditable(el) {
    if (!el) return false;
    if (el.isContentEditable) return true;
    if (el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
    if (el.tagName === "INPUT") {
      const nonText = ["button", "checkbox", "color", "file", "image", "radio", "range", "reset", "submit"];
      return !nonText.includes(el.type);
    }
    return false;
  }

  function deepActiveElement() {
    let el = document.activeElement;
    for (let inner = el && shadowRootOf(el)?.activeElement; inner; inner = shadowRootOf(el)?.activeElement) {
      el = inner;
    }
    return el;
  }

  // Visible part of the element's first rect that is inside this frame's viewport and not covered by another element, or null.
  function visibleRect(el) {
    const style = getComputedStyle(el);
    if (style.visibility === "hidden" || style.opacity === "0") return null;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    for (const rect of el.getClientRects()) {
      if (rect.width < 1 || rect.height < 1) continue;
      const left = Math.max(rect.left, 0);
      const top = Math.max(rect.top, 0);
      const right = Math.min(rect.right, vw);
      const bottom = Math.min(rect.bottom, vh);
      if (right - left < 1 || bottom - top < 1) continue;
      // Ask the element's own tree, so elements inside shadow roots aren't mistaken for covered by their host.
      const hit = el.getRootNode().elementFromPoint((left + right) / 2, (top + bottom) / 2);
      if (hit && (composedContains(el, hit) || composedContains(hit, el))) return { left, top, right, bottom };
    }
    return null;
  }

  function collectTargets(rootList = roots()) {
    const targets = [];
    const seen = new Set();
    for (const root of rootList) {
      for (const el of root.querySelectorAll(CLICKABLE_SELECTOR)) {
        if (el.disabled || insideAriaHidden(el)) continue;
        const rect = visibleRect(el);
        if (!rect) continue;
        // One hint per spot, so a clickable nested in another (e.g. <a><span role=button>) doesn't stack hints.
        const key = `${Math.round(rect.left)},${Math.round(rect.top)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        targets.push({ element: el, rect });
      }
    }
    return targets;
  }

  // The part of this frame's viewport that shows on screen, in this frame's coordinates, worked out from the <iframe> boxes up to the top page. Undefined when an ancestor is cross-origin, since its layout can't be read.
  function sameOriginClip() {
    let clip = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
    let offsetX = 0;
    let offsetY = 0;
    for (let win = window; win !== win.top; win = win.parent) {
      let owner;
      try {
        owner = win.frameElement;
      } catch {
        return undefined;
      }
      if (!owner) return undefined;
      const box = owner.getBoundingClientRect();
      const style = owner.ownerDocument.defaultView.getComputedStyle(owner);
      const x = box.left + owner.clientLeft + parseFloat(style.paddingLeft);
      const y = box.top + owner.clientTop + parseFloat(style.paddingTop);
      offsetX += x;
      offsetY += y;
      clip = {
        left: Math.max(clip.left + x, 0),
        top: Math.max(clip.top + y, 0),
        right: Math.min(clip.right + x, win.parent.innerWidth),
        bottom: Math.min(clip.bottom + y, win.parent.innerHeight),
      };
    }
    return { left: clip.left - offsetX, top: clip.top - offsetY, right: clip.right - offsetX, bottom: clip.bottom - offsetY };
  }

  // Inside a frame, being in the frame's own viewport isn't enough: the frame itself may be scrolled out of view or clipped by its parent.
  function visibleOnScreen(targets) {
    if (window === window.top || targets.length === 0) return Promise.resolve(targets);
    const clip = sameOriginClip();
    if (clip) {
      return Promise.resolve(
        targets.filter(({ rect }) => rect.right > clip.left && rect.left < clip.right && rect.bottom > clip.top && rect.top < clip.bottom)
      );
    }
    // Across origins, IntersectionObserver with no root measures against the top-level viewport.
    return new Promise((resolve) => {
      const visible = new Set();
      const finish = () => {
        observer.disconnect();
        clearTimeout(timer);
        resolve(targets.filter((t) => visible.has(t.element)));
      };
      const observer = new IntersectionObserver((entries) => {
        for (const entry of entries) if (entry.isIntersecting) visible.add(entry.target);
        finish();
      });
      const timer = setTimeout(finish, VISIBILITY_TIMEOUT_MS);
      for (const { element } of targets) observer.observe(element);
    });
  }

  function countFrames(rootList = roots()) {
    let count = 0;
    // An HTML document in <object> or <embed> runs content scripts and reports like a frame. One showing an image never reports, which costs only the collect timeout.
    for (const root of rootList) count += root.querySelectorAll("iframe, frame, object, embed").length;
    return count;
  }

  function showHints(session, targets, labels) {
    hideHints();
    const host = document.createElement("div");
    host.setAttribute("data-link-hints", "");
    const root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = STYLE;
    root.append(style);

    const hints = targets.map(({ element, rect }, i) => {
      const node = document.createElement("div");
      node.className = "hint";
      node.style.left = `${rect.left}px`;
      node.style.top = `${rect.top}px`;
      node.textContent = labels[i];
      root.append(node);
      return { label: labels[i], element, node };
    });

    document.documentElement.append(host);
    shown = { session, host, hints };
    join(session);
  }

  function hideHints() {
    if (!shown) return;
    shown.host.remove();
    shown = null;
  }

  // Listening from the moment the frame joins, not from when it draws, also catches a scroll between collecting targets and drawing them, which would leave hints at stale positions.
  // `from` is the frame that started the session; only it may hand out labels and send keys.
  function join(session, from) {
    leave(session);
    if (active) return;
    active = { session, from, port: null };
    window.addEventListener("scroll", onScrollOrResize, true);
    window.addEventListener("resize", onScrollOrResize);
  }

  // Drops what this frame holds for the sessions `match` accepts: its controller, its hints and the targets waiting for labels.
  function drop(match) {
    if (controller && match(controller.session)) {
      clearTimeout(controller.timer);
      controller = null;
    }
    if (pending && match(pending.session)) pending = null;
    if (shown && match(shown.session)) hideHints();
    if (active && match(active.session)) {
      active.port?.disconnect();
      active = null;
      window.removeEventListener("scroll", onScrollOrResize, true);
      window.removeEventListener("resize", onScrollOrResize);
    }
  }

  // Drops every session other than `session`, or all of them when it is omitted.
  const leave = (session) => drop((s) => s !== session);
  // Drops only `session`: its messages come back through the worker, after the user may already have started the next one.
  const close = (session) => drop((s) => s === session);

  function onScrollOrResize(event) {
    if (event.isTrusted) dismiss();
  }

  // A frame can't report its own removal, so the controller's frame holds a port that the background closes the session on when Chrome disconnects it.
  function watchController(session) {
    try {
      active.port = chrome.runtime.connect({ name: "session" });
      active.port.postMessage({ session });
    } catch {
      orphaned();
    }
  }

  function renderTyped(typed) {
    for (const hint of shown?.hints ?? []) {
      const matches = hint.label.startsWith(typed);
      hint.node.classList.toggle("hidden", !matches);
      if (!matches) continue;
      const typedPart = document.createElement("span");
      typedPart.className = "typed";
      typedPart.textContent = typed;
      hint.node.replaceChildren(typedPart, hint.label.slice(typed.length));
    }
  }

  function dispatchMouse(el, type, modifiers = {}) {
    el.dispatchEvent(
      new MouseEvent(type, { bubbles: true, cancelable: true, composed: true, view: window, ...modifiers })
    );
  }

  function follow(element, newTab) {
    // The page removed the element while its hint was up; following it now would act on something the user can no longer see.
    if (!element.isConnected) return;

    if (isEditable(element)) {
      element.focus();
      return;
    }

    // The worker opens only web URLs. Any other link gets the modifier-click below, which can open only what the page itself could.
    const link = element.closest("a[href]");
    const protocol = link && URL.parse(link.href)?.protocol;
    if (newTab && (protocol === "http:" || protocol === "https:")) {
      send({ type: "openInNewTab", url: link.href });
      return;
    }

    const isMac = navigator.platform.startsWith("Mac");
    const modifiers = newTab ? (isMac ? { metaKey: true } : { ctrlKey: true }) : {};
    dispatchMouse(element, "mouseover");
    dispatchMouse(element, "mousedown", modifiers);
    if (typeof element.focus === "function") element.focus({ preventScroll: true });
    dispatchMouse(element, "mouseup", modifiers);
    dispatchMouse(element, "click", modifiers);
  }

  function followLabel(session, label, newTab) {
    const hint = shown?.session === session ? shown.hints.find((h) => h.label === label) : undefined;
    close(session);
    if (hint) follow(hint.element, newTab);
  }

  function start(newTab) {
    const session = crypto.randomUUID();
    // One walk serves both questions; walking a large document is the slowest part of a key press.
    const rootList = window === window.top ? [...roots()] : null;
    if (rootList && countFrames(rootList) === 0) {
      const targets = collectTargets(rootList);
      if (targets.length === 0) return;
      const labels = generateHintLabels(targets.length);
      controller = { session, newTab, typed: "", local: true, labels: labels.map((label) => ({ label })) };
      showHints(session, targets, labels);
      return;
    }
    // Every frame reports, and the top frame always exists, so expect one report plus one per frame each report says it contains.
    controller = { session, newTab, typed: "", local: false, labels: null, queued: [], reports: new Map(), expected: 1 };
    controller.timer = setTimeout(assignLabels, TOP_REPORT_TIMEOUT_MS);
    broadcast({ type: "collect", session });
  }

  function assignLabels() {
    if (!controller || controller.labels) return;
    clearTimeout(controller.timer);
    const frames = [...controller.reports].filter(([, count]) => count > 0).sort(([a], [b]) => a - b);
    const total = frames.reduce((sum, [, count]) => sum + count, 0);
    if (total === 0) {
      end();
      return;
    }
    const labels = generateHintLabels(total);
    controller.labels = [];
    let offset = 0;
    for (const [frameId, count] of frames) {
      const slice = labels.slice(offset, offset + count);
      offset += count;
      controller.labels.push(...slice.map((label) => ({ label, frameId })));
      sendTo(frameId, { type: "show", session: controller.session, labels: slice });
    }
    // Keys typed while frames were reporting; a label can complete and end the session partway.
    for (const key of controller.queued.splice(0)) {
      if (!controller) break;
      typeKey(key);
    }
  }

  // Closes hints everywhere; the controller's own frame hears the broadcast too.
  function end() {
    if (!controller) return;
    const { session, local, timer } = controller;
    clearTimeout(timer);
    controller = null;
    if (local) close(session);
    else broadcast({ type: "hide", session });
  }

  function choose(label) {
    const { session, newTab, local } = controller;
    controller = null;
    // Only the frame that drew this label has it, so every frame can get the same message.
    if (local) followLabel(session, label, newTab);
    else broadcast({ type: "follow", session, label, newTab });
  }

  function setTyped(typed) {
    controller.typed = typed;
    if (controller.local) renderTyped(typed);
    else broadcast({ type: "filter", session: controller.session, typed });
  }

  // Scroll, resize, clicks and Esc close hints, wherever they happen, including frames that drew none.
  function dismiss() {
    if (orphaned()) return;
    if (controller) end();
    else if (active) broadcast({ type: "hide", session: active.session });
  }

  function onKeyDownActive(event) {
    event.preventDefault();
    event.stopImmediatePropagation();

    if (event.key === "Escape") {
      end();
      return;
    }
    // Keys typed before the frames have reported have no labels to match yet, so they wait for them.
    if (!controller.labels) {
      controller.queued.push(event.key);
      return;
    }
    typeKey(event.key);
  }

  function typeKey(eventKey) {
    if (eventKey === "Backspace") {
      setTyped(controller.typed.slice(0, -1));
      return;
    }

    const key = eventKey.toLowerCase();
    if (key.length !== 1 || !HINT_CHARS.includes(key)) return;

    const typed = controller.typed + key;
    const matching = controller.labels.filter((h) => h.label.startsWith(typed));
    if (matching.length === 0) return;
    if (matching.length === 1 && matching[0].label === typed) {
      choose(typed);
      return;
    }
    setTyped(typed);
  }

  function onKeyDown(event) {
    if (!event.isTrusted) return;
    if (orphaned()) return;
    if (controller) {
      onKeyDownActive(event);
      return;
    }
    if (active && event.key === "Escape") {
      event.preventDefault();
      event.stopImmediatePropagation();
      dismiss();
      return;
    }
    if (event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
    if (event.key !== "f" && event.key !== "F") return;
    if (isEditable(deepActiveElement())) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    start(event.key === "F");
  }

  // Swallow keyup/keypress while this frame controls hints so the page doesn't react.
  function swallow(event) {
    if (!event.isTrusted) return;
    if (orphaned() || !controller) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  function onMousedown(event) {
    if (!event.isTrusted) return;
    if (controller || shown || active) dismiss();
  }

  async function onMessage(message) {
    switch (message?.type) {
      case "collect": {
        // A new session replaces whatever this frame still holds from an older one.
        if (active?.session !== message.session) {
          join(message.session, message.from);
          if (controller?.session === message.session) watchController(message.session);
        }
        const rootList = [...roots()];
        const childFrames = countFrames(rootList);
        const targets = await visibleOnScreen(collectTargets(rootList));
        // The session closed while visibility was being measured.
        if (active?.session !== message.session) break;
        if (targets.length > 0) pending = { session: message.session, targets };
        sendTo(message.from, { type: "targets", session: message.session, count: targets.length, childFrames });
        break;
      }
      case "targets":
        if (controller?.session !== message.session || controller.labels) break;
        controller.reports.set(message.from, message.count);
        controller.expected += message.childFrames;
        if (message.from === TOP_FRAME_ID) {
          clearTimeout(controller.timer);
          controller.timer = setTimeout(assignLabels, COLLECT_TIMEOUT_MS);
        }
        // Until the top frame reports, frames it contains are missing from `expected`.
        if (controller.reports.has(TOP_FRAME_ID) && controller.reports.size >= controller.expected) assignLabels();
        break;
      case "show":
        if (pending?.session === message.session && active?.from === message.from) showHints(message.session, pending.targets, message.labels);
        pending = null;
        break;
      case "filter":
        if (shown?.session === message.session && active?.from === message.from) renderTyped(message.typed);
        break;
      case "follow":
        // Every frame of the session leaves it, including frames that drew no hints.
        if (active?.session === message.session && active.from === message.from) followLabel(message.session, message.label, message.newTab);
        break;
      // Any frame of the session may close it: a click, scroll or Esc anywhere hides hints everywhere.
      case "hide":
        close(message.session);
        break;
    }
  }

  function teardown() {
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("keypress", swallow, true);
    window.removeEventListener("keyup", swallow, true);
    window.removeEventListener("mousedown", onMousedown, true);
    leave();
  }

  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("keypress", swallow, true);
  window.addEventListener("keyup", swallow, true);
  window.addEventListener("mousedown", onMousedown, true);
  chrome.runtime.onMessage.addListener((message) => {
    onMessage(message);
  });
})();
