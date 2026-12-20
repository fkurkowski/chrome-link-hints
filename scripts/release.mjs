#!/usr/bin/env node
// Release steps run by `npm version <patch|minor|major>` through the preversion, version and postversion scripts in package.json.
//   check     refuses to release unless on an up-to-date main with nothing uncommitted
//   sync      copies package.json's version into manifest.json, which is the version Chrome shows
//   package   zips the files the extension loads, as committed at HEAD, into dist/
//   publish   packages, pushes main with the new tag, and creates the GitHub release with the zip and its notes
//   notes     prints the notes for a release tag (default: the current version's), for fixing a release by hand
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// The files Chrome loads: the manifest, its service worker and what that imports, and the content scripts. Anything else in the repository (tests, the verify skill, node_modules) stays out of the zip.
export function extensionFiles(manifest, readFile) {
  const files = new Set(["manifest.json"]);
  const worker = manifest.background?.service_worker;
  if (worker) {
    files.add(worker);
    for (const [, list] of readFile(worker).matchAll(/importScripts\(([^)]*)\)/g)) {
      for (const [, name] of list.matchAll(/["']([^"']+)["']/g)) files.add(name);
    }
  }
  for (const script of manifest.content_scripts ?? []) {
    for (const name of [...(script.js ?? []), ...(script.css ?? [])]) files.add(name);
  }
  for (const icon of Object.values(manifest.icons ?? {})) files.add(icon);
  return [...files];
}

const SECTIONS = [
  ["feat", "Features"],
  ["fix", "Fixes"],
  ["perf", "Performance"],
];

// Notes from Conventional Commit subjects, newest first: features, fixes and performance work get their own sections and everything else goes under Other. Release commits are left out. GitHub's own generated notes list merged pull requests, and this repository merges without them.
export function releaseNotes(subjects) {
  const groups = new Map([...SECTIONS.map(([, title]) => [title, []]), ["Other", []]]);
  for (const subject of subjects) {
    if (/^chore: release /.test(subject)) continue;
    const type = subject.match(/^(\w+)(\([^)]*\))?!?:/)?.[1];
    const title = SECTIONS.find(([key]) => key === type)?.[1] ?? "Other";
    groups.get(title).push(`- ${subject}`);
  }
  return [...groups].filter(([, lines]) => lines.length).map(([title, lines]) => `## ${title}\n\n${lines.join("\n")}`).join("\n\n");
}

function git(...args) {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function fail(message) {
  console.error(`release: ${message}`);
  process.exit(1);
}

function check() {
  const branch = git("branch", "--show-current");
  if (branch !== "main") fail(`releases are cut from main, but this is ${branch || "a detached HEAD"}. Switch to main first.`);
  if (git("status", "--porcelain")) fail("there are uncommitted changes. Commit or stash them first.");
  git("fetch", "--quiet", "origin", "main");
  const [behind, ahead] = git("rev-list", "--left-right", "--count", "origin/main...HEAD").split(/\s+/).map(Number);
  if (behind) fail(`main is ${behind} commit(s) behind origin/main. Pull first.`);
  if (ahead) fail(`main has ${ahead} commit(s) not on origin/main. Push them first, so the release tag points at published history.`);
}

function sync() {
  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const file = path.join(ROOT, "manifest.json");
  const text = fs.readFileSync(file, "utf8");
  const updated = text.replace(/("version"\s*:\s*)"[^"]*"/, `$1"${version}"`);
  if (JSON.parse(updated).version !== version) fail("couldn't find the version field in manifest.json.");
  fs.writeFileSync(file, updated);
}

function pack() {
  const show = (name) => git("show", `HEAD:${name}`);
  const manifest = JSON.parse(show("manifest.json"));
  const files = extensionFiles(manifest, show);
  for (const name of files) {
    try {
      show(name);
    } catch {
      fail(`${name} is referenced by the extension but isn't committed at HEAD.`);
    }
  }
  const out = path.join("dist", `link-hints-${manifest.version}.zip`);
  fs.mkdirSync(path.join(ROOT, "dist"), { recursive: true });
  fs.rmSync(path.join(ROOT, out), { force: true });
  git("archive", "--format=zip", "-o", out, "HEAD", ...files);
  console.log(`${out}: ${files.join(", ")}`);
  return out;
}

// The commits since the tag before this one, or the whole history for the first release.
function notesFor(tag) {
  let range = tag;
  try {
    range = `${git("describe", "--tags", "--abbrev=0", `${tag}^`)}..${tag}`;
  } catch {}
  return releaseNotes(git("log", "--format=%s", range).split("\n").filter(Boolean));
}

function notes() {
  console.log(notesFor(process.argv[3] ?? `v${JSON.parse(git("show", "HEAD:manifest.json")).version}`));
}

function publish() {
  const zip = pack();
  const tag = `v${JSON.parse(git("show", "HEAD:manifest.json")).version}`;
  if (!git("tag", "--points-at", "HEAD").split("\n").includes(tag)) fail(`HEAD isn't tagged ${tag}. Run this through npm version, which makes the tag.`);
  execFileSync("git", ["push", "--follow-tags", "origin", "main"], { cwd: ROOT, stdio: "inherit" });
  execFileSync("gh", ["release", "create", tag, zip, "--verify-tag", "--notes", notesFor(tag), "--title", tag], { cwd: ROOT, stdio: "inherit" });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const steps = { check, sync, package: pack, publish, notes };
  const step = steps[process.argv[2]];
  if (!step) fail(`usage: release.mjs ${Object.keys(steps).join("|")}`);
  step();
}
