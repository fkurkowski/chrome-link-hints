import test from "node:test";
import assert from "node:assert/strict";
import { summarize, compare, table } from "./perf-stats.mjs";

test("summarize gives min, median and max of unsorted samples", () => {
  assert.deepEqual(summarize([30, 10, 20]), { n: 3, min: 10, median: 20, max: 30 });
});

test("summarize averages the two middle samples of an even count", () => {
  assert.deepEqual(summarize([4, 1, 3, 2]), { n: 4, min: 1, median: 2.5, max: 4 });
});

test("summarize of no samples is null", () => {
  assert.equal(summarize([]), null);
});

test("compare flags a change slower by more than both the relative and the absolute margin", () => {
  assert.deepEqual(compare(100, 130), { deltaMs: 30, deltaPct: 30, verdict: "slower" });
});

test("compare flags a change faster by more than both margins", () => {
  assert.equal(compare(100, 70).verdict, "faster");
});

test("compare calls a small relative change the same", () => {
  assert.equal(compare(100, 110).verdict, "same");
});

test("compare calls a large relative change of a few milliseconds the same", () => {
  assert.equal(compare(2, 4).verdict, "same");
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
