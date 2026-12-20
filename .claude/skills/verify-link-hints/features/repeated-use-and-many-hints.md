# Repeated use and many hints

Hints keep working when used over and over on one page, when the screen is full of links, and on very large pages. Each label stays unique and none is the start of another, so every target can still be reached.

## Sub-features

- `many` gives 200 on-screen links their own labels quickly.
- `open-close` opens and closes hints repeatedly without leaving overlays behind.
- `same-link-twice` follows the same link again after following another.
- `stale-target` covers a target removed from the page while hints are up.
- `large-page` keeps `f` fast on a page with 100,000 elements, and keeps the top page's hints when such a page also has a frame. It is a performance drive: `all` leaves it out and `perf` runs it.

## How to reach it (user POV)

- Press `f` on a page dense with links, such as a large index or table. Open and close hints many times on one page. Follow links that only change the URL fragment, without leaving the page.

## Driving it with drive.mjs

Preconditions:

- The fixture server's `/many?n=200` renders 200 links in a grid that fits the default 1280×800 viewport.

- **Many** (`many-links`). Go to `/many?n=200` and press `f`. There are 200 hints, all unique: 195 with two letters and 5 with three. They appear within 500 ms of the key press. The label for `#many-199` follows that link. Screenshot: hints shown.
- **Open and close** (`repeated-use`). On `/basic.html`, press `f` then `Escape` five times. No `[data-link-hints]` element is left.
- **Same link twice.** Follow `#link-1`, then `#link-2`, then `#link-1` again. The hash matches each time.
- **Stale target.** Press `f`, remove `#link-4` from the page, and type its label. The hints close, nothing throws, and the hash stays empty: as the README says, a removed element's label only hides the hints.
- **Large page** (`large-page`, run with `drive.mjs perf`). On `/frames-session.html`, append 100,000 empty `<span>`s and press `f`: `#top-link` has a hint, because the wait for frames starts only once the top frame has reported. Then on `/basic.html`, append 100,000 empty `<span>`s with `page.evaluate`, then press `f` once to absorb the new elements' first style and layout. Over five presses, compare each press's round trip with the time the page takes to visit every element itself (`querySelectorAll("*")` reading `shadowRoot`), measured just before it. The median ratio is at most 18, every press shows hints, and `#link-3` can still be followed. Screenshot: hints shown.

## Gotchas

- The 500 ms limit includes the DevTools round trip for the key press. Treat a failure near the limit as noise, and one well above it as a real slowdown.
- The large-page budget is a ratio, not milliseconds, so it holds on a loaded machine: press times there range from about 330 ms to 700 ms while the ratio stays between 10 and 15. Walking the page twice, or calling `chrome.dom.openOrClosedShadowRoot` for every element, measures 21 to 27.
- `page.keyboard.press` returns once the page has handled the keydown. On a page without frames the hints are drawn inside that handler, so the round trip covers all of the work.
- Hints are made once when `f` is pressed and are not updated if the page changes while they are open.
