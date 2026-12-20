import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { extensionFiles, releaseNotes } from "./release.mjs";

test("the zip holds the manifest, the worker, what the worker imports, and every content script", () => {
  const manifest = {
    background: { service_worker: "bg.js" },
    content_scripts: [{ js: ["a.js", "b.js"], css: ["style.css"] }, { js: ["a.js", "c.js"] }],
    icons: { 48: "icon48.png" },
  };
  const sources = { "bg.js": 'importScripts("one.js", \'two.js\');\nimportScripts("three.js");' };
  assert.deepEqual(extensionFiles(manifest, (name) => sources[name]).toSorted(), ["a.js", "b.js", "bg.js", "c.js", "icon48.png", "manifest.json", "one.js", "style.css", "three.js", "two.js"]);
});

test("the real manifest's files all exist and include every script the extension loads", () => {
  const read = (name) => fs.readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
  const files = extensionFiles(JSON.parse(read("manifest.json")), read);
  for (const name of files) assert.ok(fs.existsSync(new URL(`../${name}`, import.meta.url)), `${name} is missing`);
  for (const name of ["background.js", "web-url.js", "content.js", "session.js", "hints.js"]) assert.ok(files.includes(name), `${name} is left out`);
  assert.ok(!files.some((name) => name.endsWith(".test.js")), "a test file would ship");
});

test("release notes group commits by type and leave out release commits", () => {
  const notes = releaseNotes(["chore: release 0.3.0", "perf: walk less", "fix(content): skip svg", "feat!: new keys", "docs: trim", "feat: frames", "not conventional"]);
  assert.equal(notes, "## Features\n\n- feat!: new keys\n- feat: frames\n\n## Fixes\n\n- fix(content): skip svg\n\n## Performance\n\n- perf: walk less\n\n## Other\n\n- docs: trim\n- not conventional");
});

test("release notes are empty when only a release commit is in range", () => {
  assert.equal(releaseNotes(["chore: release 0.3.1"]), "");
});
