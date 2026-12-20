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

/** How the change's median compares with the base's: `slower`, `faster` or `same`. */
export function compare(baseMs, changeMs) {
  const deltaMs = changeMs - baseMs;
  const deltaPct = baseMs > 0 ? (deltaMs / baseMs) * 100 : 0;
  const beyond = Math.abs(deltaPct) > COMPARE_MIN_PCT && Math.abs(deltaMs) > COMPARE_MIN_MS;
  return { deltaMs, deltaPct, verdict: beyond ? (deltaMs > 0 ? "slower" : "faster") : "same" };
}

const NUMERIC = /^[-+]?[\d.,]+( ?%| ms)?$/;

/** Lays out rows of strings in columns two spaces apart; a column whose cells below the header are all numbers is right-aligned. */
export function table(rows) {
  const widths = rows[0].map((_, c) => Math.max(...rows.map((r) => r[c].length)));
  const right = rows[0].map((_, c) => rows.slice(1).every((r) => NUMERIC.test(r[c])));
  return rows
    .map((r) => r.map((cell, c) => (right[c] ? cell.padStart(widths[c]) : cell.padEnd(widths[c]))).join("  ").trimEnd())
    .join("\n");
}
