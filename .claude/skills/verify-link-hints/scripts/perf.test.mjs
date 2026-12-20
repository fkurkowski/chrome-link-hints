import test from "node:test";
import assert from "node:assert/strict";
import { parseArgs, pageComparison, overBudget, pagesToRerun, judge } from "./perf.mjs";
import { summarize } from "./perf-stats.mjs";

const presses = (paint, drawn = paint) => paint.map((p, i) => ({ paintMs: p, hintsMs: drawn[i] }));
const variant = (name, samples, extra = {}) => ({
  name,
  elements: 100,
  hints: 10,
  frames: 1,
  samples,
  paintMs: summarize(samples.map((p) => p.paintMs)),
  hintsMs: summarize(samples.map((p) => p.hintsMs)),
  ...extra,
});
const page = (variants, extra = {}) => ({ page: "article", budgetMs: 100, misses: {}, unreadyFrames: [], variants, ...extra });
const steady = (ms, n = 10) => Array(n).fill(ms);

test("parseArgs reads pages, samples and the ref to compare with", () => {
  assert.deepEqual(parseArgs(["--compare", "main", "--samples", "3", "article"]), { samples: 3, compare: "main", names: ["article"] });
});

test("parseArgs refuses a missing ref, a bad sample count and an unknown page", () => {
  assert.throws(() => parseArgs(["--compare"]), /git ref/);
  assert.throws(() => parseArgs(["--compare", "--samples", "3"]), /git ref/);
  assert.throws(() => parseArgs(["--samples", "0"]), /whole number/);
  assert.throws(() => parseArgs(["nope"]), /Unknown page/);
});

test("overBudget flags a median over budget", () => {
  assert.match(overBudget(page([variant("change", presses(steady(120)))])), /median 120 ms is over its 100 ms budget/);
});

test("overBudget flags a slowest press over twice the budget when the median is fine", () => {
  assert.match(overBudget(page([variant("change", presses([...steady(50, 9), 250]))])), /slowest press 250 ms/);
  assert.equal(overBudget(page([variant("change", presses([...steady(50, 9), 190]))])), null);
});

test("pageComparison is decided by the metric with the more worrying verdict", () => {
  // On screen varies too much to call; drawn is slower on every press.
  const base = variant("base", presses([40, 60, 40, 60, 40, 60, 40, 60, 40, 60], steady(20)));
  const change = variant("change", presses([60, 40, 60, 40, 60, 40, 60, 40, 60, 40], steady(30)));
  const d = pageComparison(page([base, change]));
  assert.equal(d.verdict, "slower");
  assert.equal(d.label, "drawn");
  assert.equal(d.onScreen.verdict, "same");
});

test("pagesToRerun picks pages over budget or slower than the ref", () => {
  const ok = page([variant("base", presses(steady(50))), variant("change", presses(steady(50)))], { page: "ok" });
  const slow = page([variant("base", presses(steady(50))), variant("change", presses(steady(80)))], { page: "slow" });
  const over = page([variant("change", presses(steady(150)))], { page: "over" });
  assert.deepEqual(pagesToRerun([ok, slow, over]), ["slow", "over"]);
});

test("judge fails a page over budget only when its rerun is over too", () => {
  const over = () => page([variant("change", presses(steady(150)))]);
  const fine = page([variant("change", presses(steady(50)))]);
  assert.equal(judge([{ ...over(), rerun: fine }], {}).failures.length, 0);
  assert.match(judge([{ ...over(), rerun: over() }], {}).failures[0], /on two runs/);
});

test("judge fails a slower page only when its rerun is slower too or can't be measured", () => {
  const slow = () => page([variant("base", presses(steady(50))), variant("change", presses(steady(80)))]);
  const same = page([variant("base", presses(steady(50))), variant("change", presses(steady(50)))]);
  const broken = page([variant("base", []), variant("change", [])], { misses: { "no hints in the top page": 10 } });
  assert.deepEqual(judge([{ ...slow(), rerun: same }], { compare: "main" }).failures, []);
  assert.match(judge([{ ...slow(), rerun: slow() }], { compare: "main" }).failures[0], /slower than main until hints are on screen, on two runs/);
  const failures = judge([{ ...slow(), rerun: broken }], { compare: "main" }).failures;
  assert.ok(failures.some((f) => /rerun couldn't measure it/.test(f)));
  assert.ok(failures.some((f) => /10 presses on the rerun: no hints in the top page/.test(f)));
});

test("judge never fails a comparison too short to confirm anything", () => {
  const slow = page([variant("base", presses(steady(50, 3))), variant("change", presses(steady(90, 3)))]);
  assert.deepEqual(judge([slow], { compare: "main" }).failures, []);
});

test("judge fails missed presses and frames where the content script never got ready", () => {
  const r = page([variant("change", presses(steady(50)))], { misses: { "a frame drew hints but never produced the next frame": 1 }, unreadyFrames: ["http://x/frame.html"] });
  assert.deepEqual(judge([r], {}).failures, [
    "article: the content script never got ready in 1 frame",
    "article: 1 press: a frame drew hints but never produced the next frame",
  ]);
});

test("judge warns when the ref and the working tree hint different elements or frames", () => {
  const r = page([variant("base", presses(steady(50)), { hints: 42, frames: 6 }), variant("change", presses(steady(50)), { hints: 41, frames: 5 })]);
  assert.deepEqual(judge([r], { compare: "main" }).warnings, [
    "article: main shows 42 hints and the working tree 41, so their times measure different work",
    "article: main draws hints in 6 frames and the working tree in 5",
  ]);
});
