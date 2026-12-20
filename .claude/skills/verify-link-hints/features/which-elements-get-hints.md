# Which elements get hints

Hints label every visible link, button and other clickable element on the page, and nothing the user can't see or use. The README promises that much.

## Sub-features

- `clickables` covers links, buttons, `role=button`, `onclick` elements and focusable `tabindex` elements.
- `excluded` covers what gets no hint: elements with `visibility: hidden` or `opacity: 0`, disabled controls, anything under `aria-hidden="true"`, elements covered by another element, and anything outside the viewport.
- `no-stacking` gives a clickable nested inside another at the same spot a single hint.
- `shadow-roots` covers clickables inside open and closed shadow roots, in HTML and in XHTML documents.
- `frames` covers clickables inside same-origin, cross-origin and `srcdoc` iframes that are on screen, and none inside an iframe scrolled out of view.

## How to reach it (user POV)

- Press `f` on any page, including one with embedded iframes or web components, and look at which elements are labeled.

## Driving it with drive.mjs

Preconditions:

- `/visibility.html` is loaded. It has one row per case; `#overlay` covers `#covered-link`; `#below-fold` is 3000 px down; `#shadow-host` holds `#shadow-button` in an open shadow root; `#closed-shadow-host` holds a button in a closed one, which the fixture exposes as `window.__closedShadowButton`. Three iframes load `frame.html`, which has `#frame-link` and 12 numbered links: `#frame` (same origin), `#cross-frame` (`localhost`, so cross-origin) and `#offscreen-frame` (below the fold). `#srcdoc-frame` holds `#srcdoc-link` in inline `srcdoc` content.

- **Included** (`which-elements`). Press `f` and wait with `h.waitForHints()`. `h.labelFor()` returns a label for `#visible-link`, `#role-button`, `#onclick-div`, `#tabindex-div`, `#outer-link` and `pierce/#shadow-button`. Screenshot: hints shown.
- **Closed shadow root.** A hint sits at the top-left of `window.__closedShadowButton`. `labelFor` can't reach it by selector, so the drive compares positions directly.
- **XHTML shadow roots** (`xhtml-shadow-roots`). `/shadow-roots.xhtml` is served as `application/xhtml+xml`, where element names are lowercase in `tagName` too. Press `f`: `#xhtml-link`, `pierce/#open-button` and `window.__closedShadowButton` (by position) have hints, and typing the link's label makes the hash `#xhtml-target`. Screenshot: hints shown.
- **Excluded.** `h.labelFor()` returns null for `#hidden-link`, `#transparent-link`, `#disabled-button`, `#aria-hidden-link`, `#covered-link` and `#below-fold`.
- **No stacking.** Exactly one hint sits at `#outer-link`'s top-left, although `#inner-button` inside it is also clickable.
- **Frames.** `h.readHints()` has hints whose `frame` is the same-origin frame and hints whose `frame` is the cross-origin frame, a hint on `#srcdoc-link` in the `about:srcdoc` frame, none for the offscreen frame, and no label twice. Typing the label of `#frame-link` in the cross-origin frame (`h.labelFor("#frame-link", frame)`) makes that frame's hash `#frame-target`, closes hints in every frame (`h.hintsGone()`) and leaves the top page's hash empty.

## Gotchas

- "Covered" is judged at the element's center point, so an overlay over only part of an element doesn't hide its hint.
- `labelFor` matches by position, so two different targets starting at the same pixel can't be told apart.
- Each frame draws its hints inside itself, so a hint in a frame is positioned in that frame's coordinates.
- Closed shadow roots are looked up only on custom elements and the HTML elements `attachShadow` accepts (`div`, `span`, `section` and the like), since no other element can host one. A closed root on a `div`, and in XHTML one on a `span`, are the cases the fixtures cover.
