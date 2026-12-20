# Keyboard-only use

The whole extension is meant for people who don't want to reach for the mouse. Every step works from the keyboard: opening hints while focus is on a link, clicking with a label, and carrying on from where focus lands.

## Sub-features

- `focus-on-link` lets `f` work while a link has keyboard focus.
- `focus-follows` leaves focus on the clicked element, so Enter or Space can act on it next.

## How to reach it (user POV)

- Tab to any link, press `f`, type a button's label, then press Enter.

## Driving it with drive.mjs

Preconditions:

- `/basic.html` is loaded, and no mouse events are sent at any point.

- **Tab, then hints** (`keyboard-only`). Press `Tab` twice. `document.activeElement` is a `#link-*`. Press `f`: hints show.
- **Click by label.** Type the label for `#counter-button`. `data-clicks` is `"1"`.
- **Carry on.** Press `Enter`. `data-clicks` is `"2"`, which shows focus stayed on the button.

## Gotchas

- Hints also close on `mousedown`, so a stray mouse event during a keyboard drive closes them. Don't mix input types in this drive.
