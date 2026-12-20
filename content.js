// Link hints: `f` clicks the chosen element, `F` opens it in a new tab.
//
// The page side: finding clickable elements, drawing hints and reading the user's keys and clicks. session.js decides what a key does and coordinates the frames of a page. Hints start and change only on trusted user input, so key, mouse, scroll and resize events dispatched by page script are ignored. A frame whose renderer process is compromised can still start a session of its own, as if the user had pressed `f` there.
(() => {
  const CLICKABLE_ROLES = ["button", "link", "checkbox", "radio", "tab", "menuitem", "option", "switch", "treeitem"];
  // One :is() list is matched against each element in a single pass, and the role values sit behind [role], so the many elements without a role skip them. On a large document this halves the query.
  const CLICKABLE_SELECTOR = `:is(${[
    "a[href]",
    "button",
    "input:not([type=hidden])",
    "select",
    "textarea",
    "summary",
    "[contenteditable]:not([contenteditable=false])",
    "[onclick]",
    "[tabindex]:not([tabindex='-1'])",
    `[role]:is(${CLICKABLE_ROLES.map((role) => `[role=${role}]`).join(",")})`,
  ].join(",")})`;

  // Rendering in an offscreen cross-origin frame can be throttled, which delays IntersectionObserver indefinitely; no answer by then means not visible.
  const VISIBILITY_TIMEOUT_MS = 100;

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

  /** The hint overlay drawn in this frame: { host, hints: [{ label, node }] }. */
  let overlay = null;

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

  const openOrClosedShadowRoot = chrome.dom?.openOrClosedShadowRoot?.bind(chrome.dom);
  // The only elements attachShadow accepts, open or closed, besides custom elements. Every other element is ruled out by its tag before any costlier check, and a large page has tens of thousands.
  const SHADOW_HOST_TAGS = new Set([
    "article", "aside", "blockquote", "body", "div", "footer", "h1", "h2", "h3", "h4", "h5", "h6",
    "header", "main", "nav", "p", "section", "span",
  ]);

  // Only HTML elements can host a shadow root, and chrome.dom.openOrClosedShadowRoot throws for any other element, such as SVG or MathML.
  function shadowRootOf(el) {
    // localName, unlike tagName, is lowercase in XHTML documents too.
    const name = el.localName;
    if (!SHADOW_HOST_TAGS.has(name) && !name.includes("-")) return null;
    if (!(el instanceof HTMLElement)) return null;
    return el.shadowRoot ?? openOrClosedShadowRoot?.(el) ?? null;
  }

  // The document and every shadow root inside it, open or closed, in document order. It visits every element of the page, so it keeps to an indexed loop, which costs less per element than a generator or an iterator.
  function roots(root = document, list = []) {
    list.push(root);
    const all = root.querySelectorAll("*");
    for (let i = 0; i < all.length; i++) {
      const shadow = shadowRootOf(all[i]);
      if (shadow) roots(shadow, list);
    }
    return list;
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

  // Whether any part of the element's box is inside this frame's viewport, `vw` by `vh`. One layout query with no style; on a long page it rules out most candidates before the costlier checks.
  function inViewport(el, vw, vh) {
    const box = el.getBoundingClientRect();
    return Math.min(box.right, vw) - Math.max(box.left, 0) >= 1 && Math.min(box.bottom, vh) - Math.max(box.top, 0) >= 1;
  }

  // Visible part of the element's first rect that is inside this frame's viewport, `vw` by `vh`, and not covered by another element, or null.
  function visibleRect(el, vw, vh) {
    const style = getComputedStyle(el);
    if (style.visibility === "hidden" || style.opacity === "0") return null;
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
    // Read once: on a long page the viewport checks run for thousands of candidates, and each read of the window's size goes through a getter.
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    for (const root of rootList) {
      for (const el of root.querySelectorAll(CLICKABLE_SELECTOR)) {
        if (el.disabled || !inViewport(el, vw, vh) || insideAriaHidden(el)) continue;
        const rect = visibleRect(el, vw, vh);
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
    // window.length counts the frames in the document without a query over it. That includes an HTML document in <object> or <embed>, which runs content scripts and reports like a frame, and leaves out one showing an image, which never reports and would hold every hint back until the wait for frames runs out.
    let count = window.length;
    // window.length leaves out frames inside shadow roots. An <object> without a document has a null contentWindow; an <embed> has no contentWindow at all, so one showing an image there still counts and costs that wait.
    for (const root of rootList) {
      if (root === document) continue;
      for (const el of root.querySelectorAll("iframe, frame, object, embed")) if (el.contentWindow !== null) count += 1;
    }
    return count;
  }

  function draw(targets, labels) {
    erase();
    const host = document.createElement("div");
    host.setAttribute("data-link-hints", "");
    const root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = STYLE;
    root.append(style);

    const hints = targets.map(({ rect }, i) => {
      const node = document.createElement("div");
      node.className = "hint";
      node.style.left = `${rect.left}px`;
      node.style.top = `${rect.top}px`;
      node.textContent = labels[i];
      root.append(node);
      return { label: labels[i], node };
    });

    document.documentElement.append(host);
    overlay = { host, hints };
  }

  function erase() {
    overlay?.host.remove();
    overlay = null;
  }

  function filter(typed) {
    for (const hint of overlay?.hints ?? []) {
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
    if (newTab && link && webUrl(link.href)) {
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

  function watch(on) {
    const method = on ? "addEventListener" : "removeEventListener";
    window[method]("scroll", onScrollOrResize, true);
    window[method]("resize", onScrollOrResize);
  }

  function onScrollOrResize(event) {
    if (event.isTrusted) dismiss();
  }

  // A frame can't report its own removal, so the controller's frame holds a port that the background closes the session on when Chrome disconnects it.
  function connect() {
    try {
      return chrome.runtime.connect({ name: "session" });
    } catch {
      orphaned();
      return null;
    }
  }

  const sessions = createHintSessions({
    isTop: window === window.top,
    // One walk serves both questions; walking a large document is the slowest part of a key press.
    scan() {
      const rootList = roots();
      return { targets: collectTargets(rootList), childFrames: countFrames(rootList) };
    },
    visible: visibleOnScreen,
    draw,
    filter,
    erase,
    follow,
    send,
    connect,
    watch,
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
    labels: generateHintLabels,
    hintChars: HINT_CHARS,
    newId: () => crypto.randomUUID(),
  });

  function dismiss() {
    if (orphaned()) return;
    sessions.dismiss();
  }

  function onKeyDown(event) {
    if (!event.isTrusted || orphaned()) return;
    if (sessions.handleKey(event.key)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
    if (event.key !== "f" && event.key !== "F") return;
    if (isEditable(deepActiveElement())) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    sessions.start(event.key === "F");
  }

  // Swallow keyup/keypress while this frame steers hints so the page doesn't react.
  function swallow(event) {
    if (!event.isTrusted || orphaned() || !sessions.steering()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  function onMousedown(event) {
    if (!event.isTrusted) return;
    if (sessions.inSession()) dismiss();
  }

  function teardown() {
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("keypress", swallow, true);
    window.removeEventListener("keyup", swallow, true);
    window.removeEventListener("mousedown", onMousedown, true);
    sessions.leave();
    erase();
  }

  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("keypress", swallow, true);
  window.addEventListener("keyup", swallow, true);
  window.addEventListener("mousedown", onMousedown, true);
  chrome.runtime.onMessage.addListener((message) => {
    sessions.onMessage(message);
  });
})();
