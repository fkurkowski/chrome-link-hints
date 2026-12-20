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
import { summarize, compare, table, COMPARE_MIN_PCT, COMPARE_MIN_MS, COMPARE_MAX_P } from "./perf-stats.mjs";

// Budgets on the median time until hints are on screen. 100 ms is when a response stops feeling instant; the huge DOM is a stress page, where the budget catches the cost of walking it growing faster than the page.
const SCENARIOS = [
  { name: "article", url: "/perf/article", budgetMs: 100 },
  { name: "long-list", url: "/perf/long-list?n=10000", budgetMs: 100 },
  { name: "dense", url: "/perf/dense?n=500", budgetMs: 100 },
  { name: "shadow", url: "/perf/shadow?n=1000", budgetMs: 100 },
  { name: "frames", url: "/perf/frames", budgetMs: 100 },
  { name: "huge-dom", url: "/perf/huge-dom?n=100000", budgetMs: 1000 },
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

function parseArgs(argv) {
  const opts = { samples: DEFAULT_SAMPLES, compare: null, names: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--compare") opts.compare = argv[++i];
    else if (argv[i] === "--samples") opts.samples = Number(argv[++i]);
    else opts.names.push(argv[i]);
  }
  if (!Number.isInteger(opts.samples) || opts.samples < 1) throw new Error("--samples takes a whole number of at least 1");
  if (opts.compare === undefined) throw new Error("--compare takes a git ref");
  const unknown = opts.names.filter((n) => !SCENARIOS.some((s) => s.name === n));
  if (unknown.length) throw new Error(`unknown page(s): ${unknown.join(", ")}; pages: ${SCENARIOS.map((s) => s.name).join(", ")}`);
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
      process.stderr.write(`${s.name}…`);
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
      }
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
      process.stderr.write(" done\n");
    }
  } finally {
    for (const h of instances) await h.close().catch(() => {});
  }
  return results;
}

const ms = (x) => x.toFixed(1);
const time = (x) => (x === undefined ? "—" : `${ms(x)} ms`);

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const scenarios = opts.names.length ? SCENARIOS.filter((s) => opts.names.includes(s.name)) : SCENARIOS;
  // The PID keeps two runs started in the same millisecond apart.
  const runDir = path.join(EVIDENCE_ROOT, `${timestamp()}-${process.pid}-perf`);
  await fs.mkdir(runDir, { recursive: true });

  const variants = [{ name: "change", extension: REPO }];
  if (opts.compare) variants.unshift({ name: "base", ref: opts.compare, extension: await extractRef(opts.compare, runDir) });

  let results = await measure(scenarios, variants, opts.samples, path.join(runDir, "run"));
  const flagged = (rs) => (opts.compare ? rs.filter((r) => comparison(r).verdict === "slower").map((r) => r.page) : []);
  // One Chrome can run slower than the other for a whole run, which taking turns can't cancel; a page has to come out slower again in fresh instances to count.
  const suspects = flagged(results);
  let confirmed = suspects;
  if (suspects.length) {
    process.stderr.write(`measuring ${suspects.join(", ")} again in fresh instances\n`);
    const rerun = await measure(scenarios.filter((s) => suspects.includes(s.name)), variants, opts.samples, path.join(runDir, "rerun"));
    confirmed = flagged(rerun);
    results = results.map((r) => ({ ...r, ...(suspects.includes(r.page) && { rerun: rerun.find((x) => x.page === r.page) }) }));
  }

  const failures = [];
  const change = (r) => r.variants.at(-1);
  const rows = [["page", "elements", "hints", "drawn median", "on screen min", "median", "max", "budget", ""]];
  for (const r of results) {
    const c = change(r);
    const over = !c.paintMs || c.paintMs.median > r.budgetMs;
    if (r.missed) failures.push(`${r.page}: ${r.missed} round(s) of presses where hints didn't show`);
    if (!c.hints) failures.push(`${r.page}: no hints on the first press`);
    if (over) failures.push(`${r.page}: median ${c.paintMs ? ms(c.paintMs.median) : "—"} ms is over the ${r.budgetMs} ms budget`);
    rows.push([
      r.page,
      String(c.elements),
      String(c.hints),
      time(c.hintsMs?.median),
      time(c.paintMs?.min),
      time(c.paintMs?.median),
      time(c.paintMs?.max),
      `${r.budgetMs} ms`,
      over ? "OVER" : "ok",
    ]);
  }
  console.log(`\nTime from pressing f until hints are drawn (median) and on screen (min, median, max), over ${opts.samples} presses after ${WARMUP_PRESSES} warm-up presses:\n`);
  console.log(table(rows));

  if (opts.compare) {
    const signed = (x, digits) => `${x >= 0 ? "+" : ""}${x.toFixed(digits)}`;
    const cmp = [["page", `${opts.compare} median`, "working tree median", "change", "", "slower pairs", ""]];
    for (const r of results) {
      const d = comparison(r.rerun ?? r);
      const verdict = !r.rerun ? d.verdict : confirmed.includes(r.page) ? "slower, again on a rerun" : `${d.verdict} on a rerun`;
      if (confirmed.includes(r.page)) failures.push(`${r.page}: ${ms(d.deltaMs)} ms (${d.deltaPct.toFixed(0)}%) slower than ${opts.compare}, twice`);
      cmp.push([r.page, `${ms(d.baseMs)} ms`, `${ms(d.changeMs)} ms`, `${signed(d.deltaMs, 1)} ms`, `${signed(d.deltaPct, 0)}%`, `${d.slowerPairs}/${d.pairs}`, verdict]);
    }
    console.log(`\nWorking tree against ${opts.compare}, presses taking turns. A difference counts past both ${COMPARE_MIN_PCT}% and ${COMPARE_MIN_MS} ms when the pairs agree beyond chance (p < ${COMPARE_MAX_P}); a page that comes out slower is measured again in fresh instances, and those numbers are shown:\n`);
    console.log(table(cmp));
  }

  await fs.writeFile(path.join(runDir, "perf.json"), JSON.stringify({ samples: opts.samples, warmup: WARMUP_PRESSES, compare: opts.compare, results }, null, 2));
  console.log(failures.length ? `\nFAIL\n${failures.map((f) => `  ✗ ${f}`).join("\n")}` : "\nPASS");
  console.log(`\nEvidence: ${path.relative(REPO, runDir)}/`);
  return failures.length ? 1 : 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
