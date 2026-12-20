# Typing in text fields

While the user is typing in a text field, `f` and `F` are ordinary letters: they go into the field and no hints appear. The README states this.

## Sub-features

- `plain-fields` covers text inputs, textareas and contenteditable elements.
- `shadow-fields` covers text inputs inside open and closed shadow roots.

## How to reach it (user POV)

- Click into any text field and type a word containing `f` or `F`.

## Driving it with drive.mjs

Preconditions:

- `/basic.html` is loaded. It has `#name-input`, `#notes`, `#editable`, an input in the open shadow root of `#open-shadow-host`, and an input in a closed shadow root that the fixture exposes as `window.__closedShadowInput`.

- **Each field, each key** (`text-fields`). Clear the field, focus it, and press `f`. The field's value or text is `"f"`, and `h.hintsShown()` is false. Repeat with `F`. When hints wrongly appear, the drive saves a screenshot named `hints-over-<field>-<key>` and presses Esc.

## Gotchas

- Press one key at a time. If `f` opens hints, a following `F` is read as a label and follows a random target, which hides the real failure.
- Focus the closed-shadow input through `window.__closedShadowInput`. Code outside the shadow root can't reach it any other way.
