# Hints across frames

A page with iframes is hinted as one page: the top page and every visible iframe, cross-origin ones included, share one set of labels. Typing filters, follows and closes hints in every frame at once, whichever frame had focus when `f` was pressed. Esc, a click, a scroll or a resize in any frame closes them, including a frame that drew no hints, and so does removing or navigating the frame where `f` was pressed.

## Sub-features

- `filter-across-frames` hides non-matching hints in every frame and marks the typed letter in each.
- `close-across-frames` closes hints in every frame on Esc or a click.
- `close-from-any-frame` closes hints on Esc or a click inside a frame without hints, and on a scroll of a top page without hints.
- `new-session-replaces-old` lets `f` pressed in another frame replace the open session, so no frame keeps swallowing keys for the old one. Unit-tested in `session.test.js`.
- `controller-frame-gone` closes hints everywhere when the frame where `f` was pressed is removed or navigates.
- `scroll-before-draw` closes hints on a scroll that comes after the frames collected their targets but before they drew them. Unit-tested in `session.test.js`.
- `new-tab-from-frame` makes `F` on a link inside a cross-origin frame open it in a new tab.
- `start-in-frame` lets `f` pressed while focus is inside a frame label the top page too, and lets a top-page label typed there follow the top-page link.
- `worker-asleep` shows hints in every frame when `f` has to wake a stopped worker (driven in `worker-stopped`).
- `large-top-page` keeps the top page's hints when walking it takes longer than the wait for frames (driven in `large-page`).
- `back-to-back` opens hints for an `f` pressed right after Esc or right after a label, before the previous session's messages come back. Unit-tested in `session.test.js`.
- `early-keys` applies a label typed before labels are handed out, once they are. Unit-tested in `session.test.js`.
- `foreign-frames` takes labels and keys only from the frame that started the session. Unit-tested in `session.test.js`.
- `object-frames` hints HTML documents in `<object>` and `<embed>` like iframes, while an image in either doesn't count as a frame, so it doesn't hold hints back.
- `shadow-frames` hints frames inside shadow roots, closed ones included.

## How to reach it (user POV)

- On a page with an embedded widget or video, press `f` and pick a link inside the embed or on the page around it. Or click into the embed first and then press `f`.

## Driving it with drive.mjs

Preconditions:

- `/visibility.html` is loaded, with the cross-origin frame (`frame.html?cross` from `localhost`) ready. `h.goto` waits for every frame.

- **Filter** (`frames`). Press `f` and `h.waitForHints()`. Pick any two-letter label from the cross-origin frame and type its first letter. The hints shown across all frames are exactly the labels with that prefix, and those in the cross-origin frame have `typed` equal to the letter. Screenshot: filtered across frames.
- **Esc and click.** `Escape` closes hints everywhere (`h.hintsGone()`). Press `f` again, then click empty space in the top page: hints close everywhere.
- **F from a frame link.** Press `F`, wait for hints, and type the label of `#frame-link` in the cross-origin frame. A page target with `frame.html?cross#frame-target` appears.
- **Start in a frame.** Focus `#frame-link` inside the cross-origin frame and press `f`. The top page has hints too. Typing the label of `#visible-link` makes the top page's hash `#visible`.
- **Object frames.** On `/frames-outer.html`, prepend `<object data="/frame.html?object">` and wait for its content script. Press `f`: both the `<iframe>` and the `<object>` draw hints.
- **Image objects.** On `/basic.html`, prepend an `<object>` and an `<embed>` showing a PNG and wait for the `<object>` to load. Press `f`: hints are up as soon as the key press is handled, with no wait for frames.
- **Shadow frames.** Then prepend a host whose closed shadow root holds `<iframe src="/frame.html?shadow">` and wait for its content script. Press `f`: that frame draws hints.

`/frames-session.html` has links in the top page, a cross-origin frame without clickables (`frames-empty.html`, `#empty-frame`) and a same-origin `frame.html` (`#link-frame`). Its body counts the keydowns it receives in `data-page-keys`. `/frames-outer.html` has no clickables of its own and a cross-origin `frame.html`.

- **Close from any frame** (`frames-dismiss`). On `/frames-session.html`, press `f`, focus `#empty-frame` with `page.focus` (no mousedown) and press `Escape`: hints close everywhere. Reload, press `f`, click inside `#empty-frame`: hints close everywhere. On `/frames-outer.html`, focus `#frame-link`, press `f` (only the frame has hints) and `window.scrollBy` the top page: hints close.
- **Controller frame gone** (`frames-controller-gone`). Focus `#frame-link` in `#link-frame` and press `f`; the top page has hints. Remove `#link-frame`: hints close everywhere. Reload, repeat, and set `#link-frame`'s `src` to another page instead: hints close everywhere.

Which session a message belongs to, which frame may send it, and what arrives in what order is logic in `session.js`, covered by `session.test.js` with a fake worker that delivers messages in an order each test chooses. The drives cover what needs Chrome: real frames in separate processes, focus moving between them, and the worker relaying.

## Gotchas

- Labels are sorted alphabetically before frames get their share, so one- and two-letter labels are mixed in every frame (`a sa c d sd …`). Pick labels from `h.readHints()` by length rather than assuming which element gets a one-letter label: typing a one-letter label follows it at once.
- Every frame of the page joins a session when it is asked for its targets, so a scroll, resize or click anywhere on the page closes hints, including scrolls the page makes by itself (a carousel or a script scrolling an iframe).
- Esc pressed in a frame that didn't start the session is kept from the page; other keys typed there still reach it.
- The frame where `f` was pressed holds a port to the background worker while hints are up. Chrome closes it when that frame goes away; a frame being removed can't send a message itself.
- Frames that can't run content scripts (other extensions' pages, `chrome://` frames) never report, so hints on such pages appear 150 ms after the top frame reports. Keys typed in that time are queued.
- An `<embed>` showing an image inside a shadow root counts as a frame, since `<embed>` has no `contentWindow` to tell, so it costs the same 150 ms. In the document itself `window.length` tells them apart.
- The port that closes hints when the starting frame goes away lives only as long as the worker. Chrome stops an idle worker after about 30 s, so after that, removing that frame leaves hints up until Esc, a click or a scroll.
- Whether a cross-origin frame is visible comes from IntersectionObserver, which ignores the `<iframe>`'s opacity and anything the embedding page draws over it. A hostile embed can draw its own fake hint, or a hostile page can hide a frame under one, and the user's label then clicks something they didn't see. Hints are as safe as the page's visible content, no safer.
