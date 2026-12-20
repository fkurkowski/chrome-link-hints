# Slow and failing pages

Hints work on a page that is still loading because a resource hangs. They also work on a page served with an HTTP error status, such as a site's own 500 page with navigation links.

## Sub-features

- `hanging-subresource` covers a page whose load event never fires.
- `error-status` covers a page served with HTTP 500.

## How to reach it (user POV)

- Press `f` on a page whose spinner never stops, or on a server error page.

## Driving it with drive.mjs

Preconditions:

- The fixture server's `/hang` accepts the connection and never answers. `/slow.html` loads an image from it, and `/status500` serves `basic.html` with status 500.

- **Hang** (`slow-page`). `h.goto("/slow.html")` returns true, and `document.readyState` is not `complete`. Press `f` and type the label for `#slow-link`. The hash becomes `#slow-target`. Screenshot: hints shown.
- **500** (`error-page`). Go to `/status500`. The response status is 500 and the content script is listening. Press `f` and type the label for `#link-2`. The hash becomes `#target-2`.

## Gotchas

- Navigate with `waitUntil: "domcontentloaded"` (as `h.goto` does). Waiting for `load` on `/slow.html` never returns.
- The harness destroys open `/hang` sockets on close. Without that, the server would never shut down.
