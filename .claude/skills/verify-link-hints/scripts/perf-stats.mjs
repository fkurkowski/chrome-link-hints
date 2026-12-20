// Numbers for the performance run: summaries of timing samples, the verdict of an A/B comparison, and plain-text tables.

// An A/B difference counts only past both margins: the relative one absorbs the noise of a busy machine, the absolute one keeps a 1 ms page from flagging a 50% change no user can feel.
export const COMPARE_MIN_PCT = 15;
export const COMPARE_MIN_MS = 5;

/** Min, median and max of timing samples in ms, or null when there are none. */
export function summarize(samples) {
  if (samples.length === 0) return null;
  const sorted = samples.toSorted((a, b) => a - b);
  const mid = sorted.length >> 1;
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return { n: sorted.length, min: sorted[0], median, max: sorted.at(-1) };
}

// The most a coin could explain: a change counts as slower or faster only if that many pairs or more going one way would happen less often than this by chance.
export const COMPARE_MAX_P = 0.05;

/** Chance of at least `k` heads in `n` fair coin flips. */
export function tailProbability(k, n) {
  let coefficient = 1;
  let ways = 0;
  for (let i = 0; i <= n; i++) {
    if (i >= k) ways += coefficient;
    coefficient = (coefficient * (n - i)) / (i + 1);
  }
  return ways / 2 ** n;
}

/**
 * Compares samples of the base and the change taken in turns, paired by index. The verdict is:
 * - `slower` or `faster` when the medians differ past both margins and the pairs agree beyond chance (a sign test);
 * - `maybe slower` or `maybe faster` when the medians differ past both margins but the pairs don't agree enough, or are too few for any agreement to count (`canConfirm` false);
 * - `same` when the medians are within the margins, and `unmeasured` when either side has no samples.
 */
export function compare(baseSamples, changeSamples) {
  const pairs = Math.min(baseSamples.length, changeSamples.length);
  const canConfirm = tailProbability(pairs, pairs) < COMPARE_MAX_P;
  if (pairs === 0) return { pairs, canConfirm, slowerPairs: 0, fasterPairs: 0, verdict: "unmeasured" };
  const baseMs = summarize(baseSamples).median;
  const changeMs = summarize(changeSamples).median;
  const deltaMs = changeMs - baseMs;
  const deltaPct = baseMs > 0 ? (deltaMs * 100) / baseMs : 0;
  let slowerPairs = 0;
  let fasterPairs = 0;
  for (let i = 0; i < pairs; i++) {
    if (changeSamples[i] > baseSamples[i]) slowerPairs += 1;
    else if (changeSamples[i] < baseSamples[i]) fasterPairs += 1;
  }
  const direction = deltaMs > 0 ? "slower" : "faster";
  const beyond = Math.abs(deltaPct) > COMPARE_MIN_PCT && Math.abs(deltaMs) > COMPARE_MIN_MS;
  const agree = tailProbability(deltaMs > 0 ? slowerPairs : fasterPairs, pairs) < COMPARE_MAX_P;
  const verdict = !beyond ? "same" : agree ? direction : `maybe ${direction}`;
  return { baseMs, changeMs, deltaMs, deltaPct, slowerPairs, fasterPairs, pairs, canConfirm, verdict };
}

/** A comparison's verdict in words, with how many presses agree with it. */
export function describe(d) {
  const agreeing = d.verdict.endsWith("slower") ? d.slowerPairs : d.fasterPairs;
  switch (d.verdict) {
    case "slower":
    case "faster":
      return `${d.verdict} in ${agreeing} of ${d.pairs} presses`;
    case "maybe slower":
    case "maybe faster":
      return d.canConfirm ? `${d.verdict}: only ${agreeing} of ${d.pairs} presses agree` : `${d.verdict} (${agreeing} of ${d.pairs} presses), too few presses to tell`;
    case "unmeasured":
      return "not measured";
    default:
      return "no clear change";
  }
}

/** Milliseconds as people read them: one decimal under 10 ms, whole numbers above. */
export function formatMs(x) {
  return `${x < 10 ? x.toFixed(1) : Math.round(x)} ms`;
}

const NUMERIC = /^[-+]?[\d.,]+(–[\d.,]+)?( ?%| ms)?$/;

/** Lays out rows of strings in columns two spaces apart; a column whose cells below the header are all numbers is right-aligned. */
export function table(rows) {
  const widths = rows[0].map((_, c) => Math.max(...rows.map((r) => r[c].length)));
  const right = rows[0].map((_, c) => rows.slice(1).every((r) => NUMERIC.test(r[c])));
  return rows
    .map((r) => r.map((cell, c) => (right[c] ? cell.padStart(widths[c]) : cell.padEnd(widths[c]))).join("  ").trimEnd())
    .join("\n");
}
