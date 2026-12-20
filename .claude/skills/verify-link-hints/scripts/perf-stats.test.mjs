import test from "node:test";
import assert from "node:assert/strict";
import { summarize, compare, tailProbability, table, formatMs, describe } from "./perf-stats.mjs";

test("summarize gives min, median and max of unsorted samples", () => {
  assert.deepEqual(summarize([30, 10, 20]), { n: 3, min: 10, median: 20, max: 30 });
});

test("summarize averages the two middle samples of an even count", () => {
  assert.deepEqual(summarize([4, 1, 3, 2]), { n: 4, min: 1, median: 2.5, max: 4 });
});

test("summarize of no samples is null", () => {
  assert.equal(summarize([]), null);
});

const steady = (ms, n = 10) => Array(n).fill(ms);

test("compare flags a change slower in every pair by more than both margins", () => {
  assert.deepEqual(compare(steady(100), steady(130)), { baseMs: 100, changeMs: 130, deltaMs: 30, deltaPct: 30, slowerPairs: 10, fasterPairs: 0, pairs: 10, canConfirm: true, verdict: "slower" });
});

test("compare flags a change faster in every pair by more than both margins", () => {
  assert.equal(compare(steady(100), steady(70)).verdict, "faster");
});

test("compare calls a small relative change the same", () => {
  assert.equal(compare(steady(100), steady(110)).verdict, "same");
});

test("compare calls a large relative change of a few milliseconds the same", () => {
  assert.equal(compare(steady(2), steady(4)).verdict, "same");
});

test("compare calls a slower median only maybe slower when the pairs disagree", () => {
  // Medians 100 → 130, but the change is slower in only 6 of 10 pairs, which a coin does 38% of the time.
  const base = [100, 100, 100, 100, 100, 100, 200, 200, 200, 200];
  const change = [130, 130, 130, 130, 130, 130, 50, 50, 50, 50];
  assert.equal(compare(base, change).verdict, "maybe slower");
});

test("compare calls a faster median only maybe faster when the pairs disagree", () => {
  const base = [130, 130, 130, 130, 130, 130, 50, 50, 50, 50];
  const change = [100, 100, 100, 100, 100, 100, 200, 200, 200, 200];
  assert.equal(compare(base, change).verdict, "maybe faster");
});

test("compare needs 9 of 10 pairs to call a change slower", () => {
  const base = steady(100);
  const eight = [...steady(130, 8), 90, 90];
  const nine = [...steady(130, 9), 90];
  assert.equal(compare(base, eight).verdict, "maybe slower");
  assert.equal(compare(base, nine).verdict, "slower");
});

test("compare can't confirm anything with fewer than 5 pairs, however they agree", () => {
  const d = compare(steady(100, 4), steady(200, 4));
  assert.equal(d.canConfirm, false);
  assert.equal(d.verdict, "maybe slower");
  assert.equal(compare(steady(100, 5), steady(200, 5)).verdict, "slower");
});

test("compare counts tied pairs as neither slower nor faster", () => {
  const d = compare([100, 100, 100], [100, 200, 50]);
  assert.equal(d.slowerPairs, 1);
  assert.equal(d.fasterPairs, 1);
});

test("compare pairs only as many samples as the shorter side has", () => {
  assert.equal(compare(steady(100, 10), steady(130, 6)).pairs, 6);
});

test("compare of no samples is unmeasured", () => {
  assert.equal(compare([], []).verdict, "unmeasured");
  assert.equal(compare(steady(100), []).verdict, "unmeasured");
});

test("compare needs the change to be past both margins, not just reach them", () => {
  assert.equal(compare(steady(100), steady(115)).verdict, "same");
  assert.equal(compare(steady(100), steady(115.1)).verdict, "slower");
  assert.equal(compare(steady(20), steady(25)).verdict, "same");
  assert.equal(compare(steady(20), steady(25.1)).verdict, "slower");
});

test("tailProbability is the chance of at least k heads in n fair coin flips", () => {
  assert.equal(tailProbability(10, 10), 1 / 1024);
  assert.equal(tailProbability(0, 10), 1);
  assert.equal(tailProbability(9, 10), 11 / 1024);
});

test("table pads every column to its widest cell", () => {
  assert.equal(
    table([
      ["a", "bb"],
      ["ccc", "d"],
    ]),
    "a    bb\nccc  d"
  );
});

test("table right-aligns columns of numbers", () => {
  assert.equal(
    table([
      ["page", "ms"],
      ["x", "5"],
      ["y", "120"],
    ]),
    "page   ms\nx       5\ny     120"
  );
});

test("formatMs keeps one decimal under 10 ms and rounds above", () => {
  assert.equal(formatMs(4.26), "4.3 ms");
  assert.equal(formatMs(187.7), "188 ms");
});

test("describe says how many presses agree with a verdict", () => {
  assert.equal(describe(compare(steady(100), steady(130))), "slower in 10 of 10 presses");
  assert.equal(describe(compare(steady(100), steady(70))), "faster in 10 of 10 presses");
  assert.equal(describe(compare(steady(100), steady(105))), "no clear change");
});

test("describe doesn't call a change it can't confirm slower or faster", () => {
  assert.equal(describe(compare(steady(100), [...steady(130, 7), 90, 90, 90])), "maybe slower: only 7 of 10 presses agree");
  assert.equal(describe(compare(steady(100, 3), steady(70, 3))), "maybe faster (3 of 3 presses), too few presses to tell");
  assert.equal(describe(compare([], [])), "not measured");
});

test("table right-aligns ranges and signed differences", () => {
  assert.equal(
    table([
      ["range", "diff"],
      ["13–20 ms", "-4 ms"],
      ["170–201 ms", "+61 ms"],
    ]),
    "     range    diff\n  13–20 ms   -4 ms\n170–201 ms  +61 ms"
  );
});
