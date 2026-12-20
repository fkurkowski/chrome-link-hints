# Link Hints

A small Chrome extension that copies Vimium's `f` and `F` link hints. It labels every visible link, button and other clickable element on the page, including those inside iframes and web components, and you type a label to use that element.

## Keys

| Key | What it does |
| --- | --- |
| `f` | Show hints. Typing a label clicks that element; on a text field, it focuses the field. |
| `F` | Show hints. Typing a label opens that link in a new background tab. Only `http` and `https` links open this way; for any other link, such as `chrome://`, `file://` or `data:`, `F` sends the page a Ctrl-click (Cmd-click on macOS), so it opens only what the page itself could open. |
| `Backspace` | Delete the last typed character. |
| `Esc` | Hide the hints. Scrolling, resizing or clicking also hides them. |

Hints don't open while you are typing in a text field. If the page removes an element while its hint is shown, typing that label only hides the hints.

## Install

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose this folder. It needs Chrome 126 or later.

After installing, reloading or updating the extension, reload any tab that was already open before using hints there.

Content scripts can't run on Chrome's own pages (`chrome://`, the Web Store), so hints don't work there.

## Tests

Run `npm install` once, with Node 22.12 or later.

- `npm test` runs the unit tests: hint labels, how frames share a hint session, and which links `F` may open in a new tab. They need no browser.
- `npm run verify` loads the extension into a headless Chrome for Testing through Puppeteer and drives it with real key presses on local fixture pages. It covers following links, opening new tabs, typing in text fields, which elements get hints, and failure cases such as a reloaded extension or a page that never finishes loading. Evidence (screenshots, logs, check results) goes to `.verify-evidence/`. To run single drives, see `.claude/skills/verify-link-hints/SKILL.md`.
- `npm run test:perf` measures how long `f` takes to put hints on screen on six generated pages, from a long article to one with 100,000 elements, and prints a table of the times against each page's budget. The budgets only catch a page getting slow enough for a user to notice. To catch a change that made hinting slower, run `npm run test:perf -- --compare main`: it also runs `main`'s extension side by side and reports which pages got slower or faster. It takes about a minute and its times depend on how busy the machine is, so neither `npm test` nor `npm run verify` runs it; run it when changing how the page is scanned or how hints are drawn.

## Releases

Releases are cut from `main` with `npm version patch`, `npm version minor` or `npm version major`. Pick by the commits since the last release: any `feat:` means minor, only fixes and performance work means patch. The command:

1. refuses to start unless `main` is up to date with `origin` and has nothing uncommitted, then runs `npm test` and `npm run verify`;
2. bumps the version in `package.json` and `manifest.json`, commits `chore: release <version>` and tags it `v<version>`;
3. builds `dist/link-hints-<version>.zip` with only the files the extension loads, pushes `main` and the tag, and creates a GitHub release with the zip attached. Its notes list the commit titles since the previous release, grouped into features, fixes, performance work and everything else.

`npm run package` builds the zip on its own, from the files committed at `HEAD`.
