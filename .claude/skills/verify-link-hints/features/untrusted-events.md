# Events forged by page scripts

Only the user's own keys and clicks drive hints. A script in the page, or in any frame embedded in it, can dispatch `keydown`, `keypress`, `keyup`, `mousedown`, `scroll` and `resize` events, but those arrive with `isTrusted` false and the extension ignores them: they open no hints, type no labels, follow nothing and don't close the user's hints. A frame also takes labels and keys only from the frame that started the session, so a frame that learns the session id can't steer it. The README says the user presses `f` and types a label.

## Sub-features

- `forged-open` covers a forged `f` in the top page and in a cross-origin frame: no frame draws hints.
- `forged-labels` covers forged label keys while the user's hints are up: nothing is followed and the hints stay unfiltered.
- `forged-dismiss` covers a forged `mousedown`, `scroll` or `resize`, in the top page or a cross-origin frame, while hints are up: the hints stay.
- `foreign-steering` covers a frame that read the session id sending `follow` for the top page's label through the worker: nothing is followed.
- `cross-frame` covers a cross-origin frame forging `f` plus a label that belongs to the top page: the top page doesn't navigate.

## How to reach it (user POV)

- Open a page whose own script, or an embedded third-party frame's script, calls `dispatchEvent(new KeyboardEvent("keydown", { key: "f" }))` followed by label letters. Nothing happens. Pressing `f` yourself still works.

## Driving it with drive.mjs

Preconditions:

- `/basic.html` and `/visibility.html` are loaded in turn. `visibility.html` embeds `frame.html` from `localhost`, which Chrome treats as a cross-origin frame.

- **Forged keys and clicks** (`untrusted-events`). `frame.evaluate` runs in the page's own world, so events it dispatches on `window` are untrusted, as a hostile page's would be. On `/basic.html`: a forged `f` shows no hints; after a real `f`, forging the label of `#counter-button` leaves `data-clicks="0"` and every hint unfiltered; a forged `mousedown` leaves the hints up; typing the label for real still clicks. On `/visibility.html`: the drive reads the label of the top page's `#visible-link` from a real `f` and closes hints, then forges `f` in the top page and in the cross-origin frame (no hints in any frame), and forges that label in the cross-origin frame (top page hash stays empty). With hints up again, both frames dispatch `scroll` and `resize`: the hints stay, and Esc still closes them.
- **Foreign steering.** On `/frames-session.html`, `h.extensionEval(frame, expression)` runs in the extension's world of the empty cross-origin frame, as a compromised renderer could. It records the session id from `collect`; after a real `f`, it broadcasts `follow` with the label of `#top-link`. The top page's hash stays empty and the hints stay up.

## Gotchas

- Wait a moment after forging keys before reading hints. Forged hints on a page with frames would appear only after a round trip through the worker, so reading at once can pass on a broken build.
- Close any hints a forged `f` opened before pressing a real `f`. Otherwise the real `f` is read as a label key, and the drive cascades into failures that hide the real one.
- A frame whose renderer is compromised can still start a session of its own, as if the user had pressed `f` there; nothing in the extension can tell that apart. The drive checks only that it can't steer someone else's session.
- Labels depend only on the set of targets, so a label read from a real session is the one a forged session would hand out. That's what makes the cross-frame attack deterministic.
