# Link Hints

A small Chrome extension that copies Vimium's `f` and `F` link hints. It labels every visible link, button and other clickable element on the page, and you type a label to use that element.

## Keys

| Key | What it does |
| --- | --- |
| `f` | Show hints. Typing a label clicks that element; on a text field, it focuses the field. |
| `F` | Show hints. Typing a label opens that link in a new background tab. |
| `Backspace` | Delete the last typed character. |
| `Esc` | Hide the hints. Scrolling, resizing or clicking also hides them. |

Hints don't open while you are typing in a text field.

## Install

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose this folder.

Content scripts can't run on Chrome's own pages (`chrome://`, the Web Store), so hints don't work there.

## Files

- `manifest.json`: the extension manifest (Manifest V3).
- `content.js`: finds clickable elements, draws the hints and handles keys.
- `hints.js`: generates the hint labels. It has no DOM code, so you can test it in Node.
- `background.js`: opens new tabs for `F`.
