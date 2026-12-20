# Narrow viewport

On a narrow window, such as a phone-sized side panel, hints appear only for what is on screen, stay inside the window, and can be followed, including links at the right edge.

## Sub-features

- `fit` keeps every hint inside the viewport.
- `edge-follow` follows a link pinned to the right edge.

## How to reach it (user POV)

- Make the browser window about 360 px wide and press `f`.

## Driving it with drive.mjs

Preconditions:

- The instance is launched at 360×640 (`drive.mjs` sets this for `narrow-viewport`), with `/basic.html` loaded. `#edge-link` floats right.

- **Fit** (`narrow-viewport`). Press `f`. There is at least one hint, and every hint's box (`left`, `top`, `right`) is within 0–360 px. Screenshot: hints shown.
- **Edge.** Type the label for `#edge-link`. The hash becomes `#target-edge`.

## Gotchas

- Hint positions are clamped to the viewport only on the top and left. A hint can overflow on the right if its element starts within a hint's width of the edge, so check `right`, not just `left`.
