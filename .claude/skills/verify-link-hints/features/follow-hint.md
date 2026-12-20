# Follow a hint

Pressing `f` draws a label over every visible clickable element. Typing a label clicks that element, or focuses it if it is a text field, then hides the hints.

## Sub-features

- `follow-link` follows a link.
- `click-button` clicks a button exactly once and moves focus to it.
- `focus-field` focuses a text field without typing the label into it.

## How to reach it (user POV)

- On any web page, with no text field focused, press `f`, then type the letters shown on the target.

## Driving it with drive.mjs

Preconditions:

- `/basic.html` is loaded and the content script is ready (`h.goto` returns true).
- `/basic.html` also has an inline `<svg id="svg-icon">` and a `<math id="math-formula">` element, so every drive on that page checks that non-HTML elements don't stop hints.

- **Follow a link** (`smoke`). Press `f`, take `h.labelFor("#link-3")`, and type it. `location.hash` becomes `#target-3`, and `h.hintsShown()` is false. Screenshots: before, with hints shown, and after following.
- **Click a button** (`click-button`). Press `f` and type the label for `#counter-button`. Its `data-clicks` is `"1"`, and `document.activeElement` is the button.
- **Focus a field** (`focus-field`). Press `f` and type the label for `#name-input`. The field is focused, its value is still `""`, and the next key typed lands in it.

## Gotchas

- `f` is a hint letter. Once hints are open, another `f` is read as a label, and with 14 or fewer hints it follows something at once.
- A link's hint can sit over the start of its text in screenshots; that is where hints are drawn.
- `chrome.dom.openOrClosedShadowRoot` throws for SVG and MathML elements. If one reaches it, `f` draws nothing and the key is still swallowed, so `smoke` fails at "f shows hints".
- Proof is the hash, the `data-clicks` count or the focused element, not the hints closing: they also close on Esc.
