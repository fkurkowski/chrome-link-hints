#!/usr/bin/env node
// Measures how long `f` takes to put hints on screen, on pages shaped to stress each part of the work, and prints the numbers.
//
// Usage: perf.mjs [--compare <git ref>] [--samples N] [page...]. With no page names it measures every page in PAGES. Exits 1 when a page misses its budget, a press shows no hints, or, with --compare, the working tree is slower than the ref.
//
// Times come from the page's own clock: a page script that runs before any other records the trusted keydown's timestamp, a MutationObserver sees the hint overlay join the document, and the next frame after that is when the hints are on screen. The DevTools round trip of the simulated key press is not part of either.
//
// With --compare, the ref's extension runs in a second Chrome and the two take turns on every press, so a machine that gets busier mid-run slows both alike, and a page that comes out slower is measured again in fresh instances before it counts. That comparison, not the budget, is what catches a regression: the budgets hold on a busy machine and only catch a page becoming slow enough for a user to notice.
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { launch, timestamp, waitFor, sleep, EVIDENCE_ROOT, REPO } from "./harness.mjs";
import { PAGES } from "./perf-pages.mjs";
import { summarize, compare, describe, formatMs, table, tailProbability, COMPARE_MIN_PCT, COMPARE_MIN_MS, COMPARE_MAX_P } from "./perf-stats.mjs";

// Budgets on the median time until hints are on screen. 100 ms is when a response stops feeling instant. The long list and the huge DOM are stress pages, where the budget catches the cost growing faster than the page: on the long list most of the time is Chrome's hit test for each on-screen link, which gets slower with the number of items in the list.
const SCENARIOS = [
  { name: "article", about: "a long article, as most pages", url: "/perf/article", budgetMs: 100 },
  { name: "long-list", about: "10,000 links, nearly all off screen", url: "/perf/long-list?n=10000", budgetMs: 250 },
  { name: "dense", about: "500 links filling the screen", url: "/perf/dense?n=500", budgetMs: 100 },
  { name: "shadow", about: "1,000 closed shadow roots", url: "/perf/shadow?n=1000", budgetMs: 100 },
  { name: "frames", about: "5 frames, 2 of them cross-origin", url: "/perf/frames", budgetMs: 100 },
  { name: "huge-dom", about: "100,000 elements, 10 links", url: "/perf/huge-dom?n=100000", budgetMs: 1000 },
];

// The first presses on a page also pay for its first style and layout, and for compiling the content script's code, which a user pays once.
const WARMUP_PRESSES = 2;
const DEFAULT_SAMPLES = 10;
// Lets the page go idle between presses, so one press's leftover work isn't counted in the next.
const SETTLE_MS = 100;
const PRESS_TIMEOUT_MS = 10000;

// Runs in the page's main world of every frame before any page script. Times are on the clock all frames share (time origin plus now), so frames in other processes compare with the top page. The top frame's keydown listener is the first to see the key; each frame records when its hint overlay joins its document, and the next frame produced after that, when those hints are on screen.
function instrument() {
  const now = () => performance.timeOrigin + performance.now();
  const records = { keys: [], draws: [] };
  window.__linkHintsPerf = records;
  if (window === window.top) {
    addEventListener(
      "keydown",
      (event) => {
        if (event.isTrusted && (event.key === "f" || event.key === "F")) records.keys.push(performance.timeOrigin + event.timeStamp);
      },
      true
    );
  }
  const observer = new MutationObserver((mutations) => {
    if (!mutations.some((m) => [...m.addedNodes].some((n) => n.nodeType === 1 && n.hasAttribute("data-link-hints")))) return;
    const draw = { hints: now() };
    records.draws.push(draw);
    // A message posted from a frame callback runs after that frame is produced.
    requestAnimationFrame(() => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => (draw.paint = now());
      channel.port2.postMessage(null);
    });
  });
  // The overlay is appended to the root element, which doesn't exist yet when this runs.
  document.addEventListener("DOMContentLoaded", () => observer.observe(document.documentElement, { childList: true }));
}

const records = (frame) => frame.evaluate(() => window.__linkHintsPerf).catch(() => null);

/** Presses `f` once and returns, from the keydown, when the last frame drew its hints and when they were on screen, or null if the top page showed none. */
async function press(h, { countHints = false } = {}) {
  const top = h.page.mainFrame();
  const keysBefore = (await records(top)).keys.length;
  await h.page.keyboard.press("f");
  const key = await waitFor(async () => (await records(top)).keys[keysBefore], { timeout: PRESS_TIMEOUT_MS, interval: 10 });
  const topDone = await waitFor(async () => (await records(top)).draws.some((d) => d.hints > key && d.paint), { timeout: PRESS_TIMEOUT_MS, interval: 10 });
  if (!key || !topDone) return null;
  // Frames draw a moment after the top page; waiting for the hint count to settle waits for them.
  const hints = (await h.waitForHints())?.length ?? 0;
  const draws = [];
  for (const frame of h.page.frames()) draws.push(...((await records(frame))?.draws ?? []).filter((d) => d.hints > key));
  await h.type(["Escape"]);
  if (!(await h.hintsGone())) throw new Error("hints did not close after Escape");
  await sleep(SETTLE_MS);
  if (draws.some((d) => !d.paint)) return null;
  return {
    hintsMs: Math.max(...draws.map((d) => d.hints)) - key,
    paintMs: Math.max(...draws.map((d) => d.paint)) - key,
    frames: draws.length,
    ...(countHints && { hints }),
  };
}

const USAGE = `Usage: npm run test:perf -- [--compare <git ref>] [--samples N] [page...]

Times how long pressing f takes to put hints on screen, on each page below.
  --compare <ref>  also run the extension as it is at <ref> and say which pages got slower or faster
  --samples N      measured presses per page (default ${DEFAULT_SAMPLES})

Pages:
${SCENARIOS.map((s) => `  ${s.name.padEnd(10)} ${s.about}`).join("\n")}`;

function parseArgs(argv) {
  const opts = { samples: DEFAULT_SAMPLES, compare: null, names: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--help" || argv[i] === "-h") opts.help = true;
    else if (argv[i] === "--compare") opts.compare = argv[++i];
    else if (argv[i] === "--samples") opts.samples = Number(argv[++i]);
    else opts.names.push(argv[i]);
  }
  if (!Number.isInteger(opts.samples) || opts.samples < 1) throw new Error("--samples takes a whole number of at least 1");
  if (opts.compare === undefined) throw new Error("--compare takes a git ref");
  const unknown = opts.names.filter((n) => !SCENARIOS.some((s) => s.name === n));
  if (unknown.length) throw new Error(`Unknown page(s): ${unknown.join(", ")}.\n\n${USAGE}`);
  return opts;
}

// The extension as it is at `ref`, unpacked into the run folder; uncommitted changes are only in the working tree.
async function extractRef(ref, runDir) {
  const dir = path.join(runDir, "base-extension");
  await fs.mkdir(dir, { recursive: true });
  const archive = execFileSync("git", ["archive", "--format=tar", ref], { cwd: REPO, maxBuffer: 1 << 28 });
  execFileSync("tar", ["-x", "-C", dir], { input: archive });
  return dir;
}

const indent = (text) => text.replace(/^/gm, "  ");

// Pairs each base press with the change press taken next to it. A page where no round of presses completed has nothing to compare.
const comparison = (r) => (r.variants.every((v) => v.samples.length) ? compare(...r.variants.map((v) => v.samples.map((p) => p.paintMs))) : { verdict: "unmeasured", baseMs: NaN, changeMs: NaN, deltaMs: NaN, deltaPct: NaN, slowerPairs: 0, pairs: 0 });

/** Measures every scenario with one fresh Chrome per variant, the variants taking turns on each press. */
async function measure(scenarios, variants, samples, evidenceDir) {
  const instances = [];
  const results = [];
  try {
    for (const v of variants) {
      const h = await launch({ evidenceDir: path.join(evidenceDir, v.name), extension: v.extension, pages: PAGES });
      await h.page.evaluateOnNewDocument(instrument);
      instances.push(h);
    }
    for (const s of scenarios) {
      process.stderr.write(`  ${s.name.padEnd(PAGE_WIDTH)} `);
      const taken = variants.map(() => []);
      const hints = [];
      const elements = [];
      for (const [i, h] of instances.entries()) {
        if (!(await h.goto(s.url))) throw new Error(`content script not ready on ${s.url}`);
        elements[i] = await h.page.evaluate(() => document.getElementsByTagName("*").length);
        for (let w = 0; w < WARMUP_PRESSES; w++) {
          const p = await press(h, { countHints: w === 0 });
          if (w === 0) hints[i] = p?.hints ?? 0;
        }
      }
      let missed = 0;
      for (let n = 0; n < samples; n++) {
        // Alternating who goes first keeps either side from always pressing right after the other.
        const order = n % 2 ? [...instances.keys()].reverse() : [...instances.keys()];
        const round = [];
        for (const i of order) round[i] = await press(instances[i]);
        // Only complete rounds are kept, so base and change samples stay paired by index.
        if (round.every(Boolean)) round.forEach((p, i) => taken[i].push(p));
        else missed += 1;
        process.stderr.write(round.every(Boolean) ? "." : "x");
      }
      const medians = taken.map((t) => (t.length ? formatMs(summarize(t.map((p) => p.paintMs)).median) : "no hints"));
      process.stderr.write(`  ${medians.at(-1)}${variants.length > 1 ? ` (${variants[0].ref}: ${medians[0]})` : ""}\n`);
      results.push({
        page: s.name,
        url: s.url,
        budgetMs: s.budgetMs,
        missed,
        variants: variants.map((v, i) => ({
          name: v.name,
          ...(v.ref && { ref: v.ref }),
          elements: elements[i],
          hints: hints[i],
          hintsMs: summarize(taken[i].map((p) => p.hintsMs)),
          paintMs: summarize(taken[i].map((p) => p.paintMs)),
          samples: taken[i],
        })),
      });
    }
  } finally {
    for (const h of instances) await h.close().catch(() => {});
  }
  return results;
}

const PAGE_WIDTH = Math.max(...SCENARIOS.map((s) => s.name.length));
const time = (x) => (x === undefined ? "—" : formatMs(x));
const signed = (x, text) => `${x >= 0 ? "+" : "-"}${text}`;

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(USAGE);
    return 0;
  }
  const scenarios = opts.names.length ? SCENARIOS.filter((s) => opts.names.includes(s.name)) : SCENARIOS;
  // The PID keeps two runs started in the same millisecond apart.
  const runDir = path.join(EVIDENCE_ROOT, `${timestamp()}-${process.pid}-perf`);
  await fs.mkdir(runDir, { recursive: true });

  const variants = [{ name: "change", extension: REPO }];
  if (opts.compare) variants.unshift({ name: "base", ref: opts.compare, extension: await extractRef(opts.compare, runDir) });

  console.log(`Timing how long f takes to put hints on screen, on ${scenarios.length} page${scenarios.length > 1 ? "s" : ""}: ${WARMUP_PRESSES} warm-up presses, then ${opts.samples} measured presses each, one dot per press.`);
  if (opts.compare) console.log(`The extension at ${opts.compare} runs in a second Chrome, and the two take turns on every press.`);
  console.log("");
  let results = await measure(scenarios, variants, opts.samples, path.join(runDir, "run"));
  const flagged = (rs) => (opts.compare ? rs.filter((r) => comparison(r).verdict === "slower").map((r) => r.page) : []);
  // One Chrome can run slower than the other for a whole run, which taking turns can't cancel; a page has to come out slower again in fresh instances to count.
  const suspects = flagged(results);
  let confirmed = suspects;
  if (suspects.length) {
    process.stderr.write(`\n${suspects.join(", ")} came out slower than ${opts.compare}; measuring again in fresh Chromes to rule out one Chrome running slow:\n`);
    const rerun = await measure(scenarios.filter((s) => suspects.includes(s.name)), variants, opts.samples, path.join(runDir, "rerun"));
    confirmed = flagged(rerun);
    results = results.map((r) => ({ ...r, ...(suspects.includes(r.page) && { rerun: rerun.find((x) => x.page === r.page) }) }));
  }

  const failures = [];
  const change = (r) => r.variants.at(-1);
  const rows = [["page", "what it tests", "elements", "hints", "median", "fastest–slowest", "budget", ""]];
  for (const r of results) {
    const c = change(r);
    const over = !c.paintMs || c.paintMs.median > r.budgetMs;
    if (r.missed) failures.push(`${r.page}: hints didn't show on ${r.missed} press${r.missed > 1 ? "es" : ""}`);
    if (!c.hints) failures.push(`${r.page}: no hints on the first press`);
    if (c.paintMs && over) failures.push(`${r.page}: ${formatMs(c.paintMs.median)} is over its ${r.budgetMs} ms budget`);
    rows.push([
      r.page,
      SCENARIOS.find((s) => s.name === r.page).about,
      c.elements.toLocaleString("en-US"),
      String(c.hints),
      time(c.paintMs?.median),
      c.paintMs ? `${Math.round(c.paintMs.min)}–${formatMs(c.paintMs.max)}` : "—",
      `${r.budgetMs} ms`,
      over ? "OVER" : "ok",
    ]);
  }
  console.log("\nTime from pressing f until hints are on screen, in this working tree:\n");
  console.log(indent(table(rows)));

  if (opts.compare) {
    const cmp = [["page", opts.compare, "working tree", "difference", "", ""]];
    for (const r of results) {
      const d = comparison(r.rerun ?? r);
      const slow = confirmed.includes(r.page);
      if (slow) failures.push(`${r.page}: ${formatMs(d.deltaMs)} slower than ${opts.compare}, on two runs`);
      const verdict = d.verdict === "unmeasured" ? "not measured" : r.rerun ? (slow ? `${describe(d)}, again in fresh Chromes` : `${describe(d)} in fresh Chromes`) : describe(d);
      cmp.push([r.page, time(d.baseMs), time(d.changeMs), signed(d.deltaMs, formatMs(Math.abs(d.deltaMs))), signed(d.deltaPct, `${Math.abs(d.deltaPct).toFixed(0)}%`), verdict]);
    }
    const needed = Array.from({ length: opts.samples + 1 }, (_, k) => k).find((k) => tailProbability(k, opts.samples) < COMPARE_MAX_P);
    console.log(`\nCompared with ${opts.compare} (median time until hints are on screen):\n`);
    console.log(indent(table(cmp)));
    console.log(`\n  A page is faster or slower only when its median moves by more than ${COMPARE_MIN_PCT}% and ${COMPARE_MIN_MS} ms${needed === undefined ? "; with this few presses, none can" : ` and at least ${needed} of ${opts.samples} presses agree`}.`);
  }

  await fs.writeFile(path.join(runDir, "perf.json"), JSON.stringify({ samples: opts.samples, warmup: WARMUP_PRESSES, compare: opts.compare, results }, null, 2));
  const passed = `every page is within its budget${opts.compare ? ` and none is slower than ${opts.compare}` : ""}`;
  console.log(failures.length ? `\nFAIL\n${failures.map((f) => `  ✗ ${f}`).join("\n")}` : `\nPASS: ${passed}.`);
  console.log(`\nEvery press is in ${path.relative(REPO, runDir)}/perf.json`);
  return failures.length ? 1 : 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
