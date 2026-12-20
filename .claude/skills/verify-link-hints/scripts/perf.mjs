#!/usr/bin/env node
// Measures how long `f` takes to put hints on screen, on pages shaped to stress each part of the work, and prints the numbers.
//
// Usage: perf.mjs [--compare <git ref>] [--samples N] [page...]. With no page names it measures every page in SCENARIOS. Exits 1 when a page is over its budget on two runs, a press shows fewer hints than the warm-up presses, or, with --compare, the working tree is slower than the ref on two runs; exits 2 when the arguments are wrong or the run breaks.
//
// Times come from the page's own clock: a page script that runs before any other records the trusted keydown's timestamp, a MutationObserver sees the hint overlay join the document, and the next frame after that is when the hints are on screen. The DevTools round trip of the simulated key press is not part of either.
//
// With --compare, the ref's extension runs in a second Chrome and the two take turns on every press, so a machine that gets busier mid-run slows both alike. Both the time until hints are drawn and until they are on screen are compared: on pages with frames the second varies more from press to press than the work itself takes. A page that comes out slower or over budget is measured again in fresh instances before it counts. That comparison, not the budget, is what catches a regression: the budgets hold on a busy machine and only catch a page becoming slow enough for a user to notice.
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { launch, timestamp, waitFor, sleep, EVIDENCE_ROOT, REPO } from "./harness.mjs";
import { PAGES } from "./perf-pages.mjs";
import { summarize, compare, describe, formatMs, table, tailProbability, COMPARE_MIN_PCT, COMPARE_MIN_MS, COMPARE_MAX_P } from "./perf-stats.mjs";

// Budgets on the median time until hints are on screen. 100 ms is when a response stops feeling instant. The long list and the huge DOM are stress pages, where the budget catches the cost growing faster than the page: on the long list most of the time is Chrome's hit test for each on-screen link, which gets slower with the number of items in the list.
export const SCENARIOS = [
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
// How long a frame that drew its hints gets to produce the next frame, after the top page already has.
const PAINT_TIMEOUT_MS = 1000;
// The slowest press may take this many times the page's budget, so a page that is fast on most presses but stalls on some still fails.
const SLOWEST_BUDGET_FACTOR = 2;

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

// Closes the hints a press opened, if any, so the next `f` isn't typed into them as a label.
async function closeHints(h) {
  await h.type(["Escape"]);
  if (!(await h.hintsGone())) throw new Error("hints did not close after Escape");
  await sleep(SETTLE_MS);
}

/** Presses `f` once. Returns, from the keydown, when the last frame drew its hints (`hintsMs`) and when they were on screen (`paintMs`), with how many hints and in how many frames; or `{ miss }` saying what went wrong. */
async function press(h) {
  const top = h.page.mainFrame();
  const keysBefore = (await records(top)).keys.length;
  await h.page.keyboard.press("f");
  const key = await waitFor(async () => (await records(top)).keys[keysBefore], { timeout: PRESS_TIMEOUT_MS, interval: 10 });
  if (!key) {
    await closeHints(h);
    return { miss: "the page never saw the key" };
  }
  const topDone = await waitFor(async () => (await records(top)).draws.some((d) => d.hints > key && d.paint), { timeout: PRESS_TIMEOUT_MS, interval: 10 });
  if (!topDone) {
    await closeHints(h);
    return { miss: "no hints in the top page" };
  }
  // Frames draw a moment after the top page; waiting for the hint count to settle waits for them.
  const hints = (await h.waitForHints())?.length ?? 0;
  const collect = async () => {
    const draws = [];
    for (const frame of h.page.frames()) draws.push(...((await records(frame))?.draws ?? []).filter((d) => d.hints > key));
    return draws;
  };
  const draws = await waitFor(async () => {
    const d = await collect();
    return d.every((x) => x.paint) && d;
  }, { timeout: PAINT_TIMEOUT_MS, interval: 10 });
  await closeHints(h);
  if (!draws) return { miss: "a frame drew hints but never produced the next frame" };
  return {
    hintsMs: Math.max(...draws.map((d) => d.hints)) - key,
    paintMs: Math.max(...draws.map((d) => d.paint)) - key,
    frames: draws.length,
    hints,
  };
}

const USAGE = `Usage: npm run test:perf -- [--compare <git ref>] [--samples N] [page...]

Times how long pressing f takes to put hints on screen, on each page below.
  --compare <ref>  also run the extension as it is at <ref> and say which pages got slower or faster
  --samples N      measured presses per page (default ${DEFAULT_SAMPLES}); a comparison needs 5 or more to confirm a difference

Pages:
${SCENARIOS.map((s) => `  ${s.name.padEnd(10)} ${s.about}`).join("\n")}`;

export function parseArgs(argv) {
  const opts = { samples: DEFAULT_SAMPLES, compare: null, names: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--help" || argv[i] === "-h") opts.help = true;
    else if (argv[i] === "--compare") opts.compare = argv[++i];
    else if (argv[i] === "--samples") opts.samples = Number(argv[++i]);
    else opts.names.push(argv[i]);
  }
  if (!Number.isInteger(opts.samples) || opts.samples < 1) throw new Error("--samples takes a whole number of at least 1");
  if (opts.compare === undefined || opts.compare?.startsWith("-")) throw new Error("--compare takes a git ref");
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

const METRICS = [
  { key: "paintMs", label: "on screen" },
  { key: "hintsMs", label: "drawn" },
];
// A slower verdict outranks a faster one, and a confirmed one an unconfirmed one, so a page shows the most worrying result of the two metrics.
const RANK = ["slower", "maybe slower", "faster", "maybe faster", "same", "unmeasured"];

/** The comparison of one measured page on both metrics, base and change samples paired by index: the metric that decides the verdict, with the on-screen comparison for display. */
export function pageComparison(r) {
  const [base, change] = r.variants;
  const byMetric = METRICS.map((m) => ({ ...m, ...compare(base.samples.map((p) => p[m.key]), change.samples.map((p) => p[m.key])) }));
  const decisive = byMetric.reduce((worst, d) => (RANK.indexOf(d.verdict) < RANK.indexOf(worst.verdict) ? d : worst));
  return { ...decisive, onScreen: byMetric[0] };
}

/** Whether the working tree's median, or its slowest press, is over the page's budget. */
export function overBudget(r) {
  const t = r.variants.at(-1).paintMs;
  if (!t) return null;
  if (t.median > r.budgetMs) return `median ${formatMs(t.median)} is over its ${r.budgetMs} ms budget`;
  if (t.max > r.budgetMs * SLOWEST_BUDGET_FACTOR) return `slowest press ${formatMs(t.max)} is over ${SLOWEST_BUDGET_FACTOR} times its ${r.budgetMs} ms budget`;
  return null;
}

/** Pages whose first run needs confirming in fresh instances: over budget, or slower than the ref. */
export function pagesToRerun(results) {
  return results.filter((r) => overBudget(r) || (r.variants.length > 1 && pageComparison(r).verdict === "slower")).map((r) => r.page);
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : word.endsWith("s") ? "es" : "s"}`;

/** What failed the run and what deserves a look, from every page's first run and, where there was one, its rerun. */
export function judge(results, { compare: ref }) {
  const failures = [];
  const warnings = [];
  for (const r of results) {
    for (const run of [r, r.rerun].filter(Boolean)) {
      const which = run === r.rerun ? " on the rerun" : "";
      if (run.unreadyFrames?.length) failures.push(`${r.page}: the content script never got ready in ${plural(run.unreadyFrames.length, "frame")}${which}`);
      for (const [miss, count] of Object.entries(run.misses ?? {})) failures.push(`${r.page}: ${plural(count, "press")}${which}: ${miss}`);
    }
    const first = overBudget(r);
    if (first && (!r.rerun || overBudget(r.rerun))) failures.push(`${r.page}: ${r.rerun ? overBudget(r.rerun) : first}${r.rerun ? ", on two runs" : ""}`);
    if (ref) {
      const [base, change] = r.variants;
      if (base.hints !== change.hints) warnings.push(`${r.page}: ${ref} shows ${base.hints} hints and the working tree ${change.hints}, so their times measure different work`);
      if (base.frames !== change.frames) warnings.push(`${r.page}: ${ref} draws hints in ${plural(base.frames, "frame")} and the working tree in ${change.frames}`);
      const d = pageComparison(r);
      if (d.verdict === "slower") {
        const again = r.rerun && pageComparison(r.rerun);
        if (!r.rerun || again.verdict === "slower" || again.verdict === "unmeasured") {
          failures.push(`${r.page}: ${formatMs(d.deltaMs)} slower than ${ref} until hints are ${d.label}${r.rerun ? (again.verdict === "slower" ? ", on two runs" : ", and the rerun couldn't measure it") : ""}`);
        }
      }
    }
  }
  return { failures, warnings };
}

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
      const warm = [];
      const elements = [];
      const unreadyFrames = [];
      const misses = {};
      const miss = (why) => (misses[why] = (misses[why] ?? 0) + 1);
      for (const [i, h] of instances.entries()) {
        h.unreadyFrames.length = 0;
        if (!(await h.goto(s.url))) throw new Error(`content script not ready on ${s.url}`);
        unreadyFrames.push(...h.unreadyFrames);
        elements[i] = await h.page.evaluate(() => document.getElementsByTagName("*").length);
        for (let w = 0; w < WARMUP_PRESSES; w++) {
          warm[i] = await press(h);
          if (warm[i].miss) miss(`warm-up press: ${warm[i].miss}`);
        }
      }
      for (let n = 0; n < samples; n++) {
        // Alternating who goes first keeps either side from always pressing right after the other.
        const order = n % 2 ? [...instances.keys()].reverse() : [...instances.keys()];
        const round = [];
        for (const i of order) {
          const p = await press(instances[i]);
          // A press that hints fewer elements or frames than the warm-up did less work, so its time isn't comparable.
          if (!p.miss && warm[i].hints !== undefined && (p.hints < warm[i].hints || p.frames < warm[i].frames)) {
            round[i] = { miss: `fewer hints or frames than the warm-up press (${p.hints} hints in ${plural(p.frames, "frame")})` };
          } else round[i] = p;
        }
        // Only complete rounds are kept, so base and change samples stay paired by index.
        const complete = round.every((p) => !p.miss);
        if (complete) round.forEach((p, i) => taken[i].push(p));
        else for (const p of round) if (p.miss) miss(p.miss);
        process.stderr.write(complete ? "." : "x");
      }
      const medians = taken.map((t) => (t.length ? formatMs(summarize(t.map((p) => p.paintMs)).median) : "no hints"));
      process.stderr.write(`  ${medians.at(-1)}${variants.length > 1 ? ` (${variants[0].ref}: ${medians[0]})` : ""}\n`);
      results.push({
        page: s.name,
        url: s.url,
        budgetMs: s.budgetMs,
        misses,
        unreadyFrames,
        variants: variants.map((v, i) => ({
          name: v.name,
          ...(v.ref && { ref: v.ref }),
          elements: elements[i],
          hints: warm[i].hints,
          frames: warm[i].frames,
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
const time = (x) => (x === undefined || Number.isNaN(x) ? "—" : formatMs(x));
const signed = (x, text) => (x === undefined || Number.isNaN(x) ? "—" : `${x >= 0 ? "+" : "-"}${text}`);
const indent = (text) => text.replace(/^/gm, "  ");

function budgetTable(results) {
  const rows = [["page", "what it tests", "elements", "hints", "median", "fastest–slowest", "budget", ""]];
  for (const r of results) {
    const shown = r.rerun ?? r;
    const c = shown.variants.at(-1);
    const status = r.rerun ? (overBudget(r.rerun) ? "OVER on two runs" : "ok on a rerun") : overBudget(r) ? "OVER" : "ok";
    rows.push([
      r.page,
      SCENARIOS.find((s) => s.name === r.page).about,
      c.elements.toLocaleString("en-US"),
      String(c.hints ?? 0),
      time(c.paintMs?.median),
      c.paintMs ? `${Math.round(c.paintMs.min)}–${formatMs(c.paintMs.max)}` : "—",
      `${r.budgetMs} ms`,
      status,
    ]);
  }
  return table(rows);
}

function comparisonTable(results, ref) {
  const rows = [["page", ref, "working tree", "difference", "", ""]];
  for (const r of results) {
    const d = pageComparison(r.rerun ?? r);
    const shown = d.onScreen;
    const metric = d.key === "paintMs" || d.verdict === "same" || d.verdict === "unmeasured" ? "" : ` (until ${d.label})`;
    const again = r.rerun && pageComparison(r).verdict === "slower" ? (d.verdict === "slower" ? ", again in fresh Chromes" : " in fresh Chromes") : "";
    rows.push([r.page, time(shown.baseMs), time(shown.changeMs), signed(shown.deltaMs, formatMs(Math.abs(shown.deltaMs))), signed(shown.deltaPct, `${Math.abs(shown.deltaPct).toFixed(0)}%`), `${describe(d)}${metric}${again}`]);
  }
  return table(rows);
}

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

  console.log(`Timing how long f takes to put hints on screen, on ${plural(scenarios.length, "page")}: ${WARMUP_PRESSES} warm-up presses, then ${opts.samples} measured presses each, one dot per press.`);
  if (opts.compare) console.log(`The extension at ${opts.compare} runs in a second Chrome, and the two take turns on every press.`);
  console.log("");
  let results = await measure(scenarios, variants, opts.samples, path.join(runDir, "run"));
  // One Chrome can run slower than the other for a whole run, and a busy machine can push a page over budget; a page has to come out slower or over budget again in fresh instances to count.
  const rerunPages = pagesToRerun(results);
  if (rerunPages.length) {
    process.stderr.write(`\n${rerunPages.join(", ")} came out slow; measuring again in fresh Chromes to rule out a Chrome or the machine running slow:\n`);
    const rerun = await measure(scenarios.filter((s) => rerunPages.includes(s.name)), variants, opts.samples, path.join(runDir, "rerun"));
    results = results.map((r) => ({ ...r, ...(rerunPages.includes(r.page) && { rerun: rerun.find((x) => x.page === r.page) }) }));
  }
  await fs.writeFile(path.join(runDir, "perf.json"), JSON.stringify({ samples: opts.samples, warmup: WARMUP_PRESSES, compare: opts.compare, results }, null, 2));

  const { failures, warnings } = judge(results, opts);
  console.log(`\nTime from pressing f until hints are on screen, in this working tree (median over budget, or slowest press over ${SLOWEST_BUDGET_FACTOR} times it, is OVER):\n`);
  console.log(indent(budgetTable(results)));

  let canConfirm = true;
  if (opts.compare) {
    canConfirm = tailProbability(opts.samples, opts.samples) < COMPARE_MAX_P;
    console.log(`\nCompared with ${opts.compare} (median time until hints are on screen):\n`);
    console.log(indent(comparisonTable(results, opts.compare)));
    const needed = Array.from({ length: opts.samples + 1 }, (_, k) => k).find((k) => tailProbability(k, opts.samples) < COMPARE_MAX_P);
    console.log(`\n  A page is slower or faster when its median, until hints are drawn or on screen, moves by more than ${COMPARE_MIN_PCT}% and ${COMPARE_MIN_MS} ms and ${canConfirm ? `at least ${needed} of ${opts.samples} presses agree` : "enough presses agree"}; past the margins without that, it is "maybe".`);
    if (!canConfirm) console.log(`  With ${plural(opts.samples, "press")} per page no difference can be confirmed, so the comparison only suggests one: use --samples 5 or more to settle it.`);
  }
  if (warnings.length) console.log(`\nWorth a look:\n${warnings.map((w) => `  ! ${w}`).join("\n")}`);

  const passed = `every page is within its budget${opts.compare ? `, and no page is ${canConfirm ? "" : "confirmed "}slower than ${opts.compare}` : ""}`;
  console.log(failures.length ? `\nFAIL\n${failures.map((f) => `  ✗ ${f}`).join("\n")}` : `\nPASS: ${passed}.`);
  console.log(`\nEvery press is in ${path.relative(REPO, runDir)}/perf.json`);
  return failures.length ? 1 : 0;
}

if (import.meta.main) {
  try {
    process.exitCode = await main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
