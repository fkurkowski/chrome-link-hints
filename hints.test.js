const test = require("node:test");
const assert = require("node:assert/strict");
const { generateHintLabels, HINT_CHARS } = require("./hints.js");

// In sorted order, a label that is a prefix of any other label is also a prefix of the label right after it, so checking neighbours is enough.
function findPrefixPair(labels) {
  const sorted = [...labels].sort();
  for (let i = 0; i < sorted.length - 1; i++) {
    if (sorted[i + 1].startsWith(sorted[i])) return [sorted[i], sorted[i + 1]];
  }
  return null;
}

function maxLength(labels) {
  return Math.max(...labels.map((label) => label.length));
}

test("returns no labels for zero or negative counts", () => {
  assert.deepEqual(generateHintLabels(0), []);
  assert.deepEqual(generateHintLabels(-3), []);
});

test("returns exactly the requested number of distinct labels", () => {
  for (let count = 1; count <= 500; count++) {
    const labels = generateHintLabels(count);
    assert.equal(labels.length, count, `count ${count}`);
    assert.equal(new Set(labels).size, count, `duplicates at count ${count}`);
  }
});

test("no label is a prefix of another", () => {
  for (let count = 1; count <= 500; count++) {
    const pair = findPrefixPair(generateHintLabels(count));
    assert.equal(pair, null, `count ${count}: ${pair}`);
  }
});

test("labels use only hint characters", () => {
  const allowed = new Set(HINT_CHARS);
  for (const label of generateHintLabels(300)) {
    for (const ch of label) assert.ok(allowed.has(ch), `unexpected "${ch}" in "${label}"`);
  }
});

test("uses single-character labels while they suffice", () => {
  for (let count = 1; count <= HINT_CHARS.length; count++) {
    assert.equal(maxLength(generateHintLabels(count)), 1, `count ${count}`);
  }
});

test("needs a third character only past every two-character label", () => {
  const twoCharCapacity = HINT_CHARS.length ** 2;
  assert.equal(maxLength(generateHintLabels(HINT_CHARS.length + 1)), 2);
  assert.equal(maxLength(generateHintLabels(twoCharCapacity)), 2);
  assert.equal(maxLength(generateHintLabels(twoCharCapacity + 1)), 3);
});

test("accepts a custom character set", () => {
  assert.deepEqual(generateHintLabels(2, "ab"), ["a", "b"]);
  const labels = generateHintLabels(5, "ab");
  assert.equal(labels.length, 5);
  assert.ok(labels.every((label) => /^[ab]+$/.test(label)));
  assert.equal(findPrefixPair(labels), null);
});
