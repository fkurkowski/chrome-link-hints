// Link hints: `f` clicks the chosen element, `F` opens it in a new tab.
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

  let state = null; // { host, hints: [{ label, element, node }], typed, newTab }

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

  function activate(newTab) {
    const targets = collectTargets();
    if (targets.length === 0) return;

    const host = document.createElement("div");
    host.setAttribute("data-link-hints", "");
    const root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = STYLE;
    root.append(style);

    const labels = generateHintLabels(targets.length);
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
    state = { host, hints, typed: "", newTab };
    window.addEventListener("scroll", deactivate, { capture: true, once: true });
    window.addEventListener("resize", deactivate, { once: true });
  }

  function deactivate() {
    if (!state) return;
    state.host.remove();
    state = null;
    window.removeEventListener("scroll", deactivate, { capture: true });
    window.removeEventListener("resize", deactivate);
  }

  function render() {
    for (const hint of state.hints) {
      const matches = hint.label.startsWith(state.typed);
      hint.node.classList.toggle("hidden", !matches);
      if (!matches) continue;
      const typed = document.createElement("span");
      typed.className = "typed";
      typed.textContent = state.typed;
      hint.node.replaceChildren(typed, hint.label.slice(state.typed.length));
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

    const link = element.closest("a[href]");
    if (newTab && link && !link.href.startsWith("javascript:")) {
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

  function onKeyDownActive(event) {
    event.preventDefault();
    event.stopImmediatePropagation();

    if (event.key === "Escape") {
      deactivate();
      return;
    }
    if (event.key === "Backspace") {
      state.typed = state.typed.slice(0, -1);
      render();
      return;
    }

    const key = event.key.toLowerCase();
    if (key.length !== 1 || !HINT_CHARS.includes(key)) return;

    const typed = state.typed + key;
    const matching = state.hints.filter((h) => h.label.startsWith(typed));
    if (matching.length === 0) return; // ignore keys that match no hint

    if (matching.length === 1 && matching[0].label === typed) {
      const { element } = matching[0];
      const { newTab } = state;
      deactivate();
      follow(element, newTab);
      return;
    }

    state.typed = typed;
    render();
  }

  function onKeyDown(event) {
    if (orphaned()) return;
    if (state) {
      onKeyDownActive(event);
      return;
    }
    if (event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
    if (event.key !== "f" && event.key !== "F") return;
    if (isEditable(deepActiveElement())) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    activate(event.key === "F");
  }

  // Swallow keyup/keypress while hints are shown so the page doesn't react.
  function swallow(event) {
    if (orphaned() || !state) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  function teardown() {
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("keypress", swallow, true);
    window.removeEventListener("keyup", swallow, true);
    window.removeEventListener("mousedown", deactivate, true);
    deactivate();
  }

  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("keypress", swallow, true);
  window.addEventListener("keyup", swallow, true);
  window.addEventListener("mousedown", deactivate, true);
})();
