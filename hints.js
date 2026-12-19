// Hint label generation, kept free of DOM code so it can be tested in Node.

const HINT_CHARS = "sadfjklewcmpgh";

// Returns `count` labels of minimal length where no label is a prefix of
// another (same approach as Vimium). Labels are built by repeatedly expanding
// the shortest available label with every hint character.
function generateHintLabels(count, chars = HINT_CHARS) {
  if (count <= 0) return [];
  const labels = [""];
  let offset = 0;
  while (labels.length - offset < count || labels.length === 1) {
    const label = labels[offset++];
    for (const ch of chars) labels.push(ch + label);
  }
  return labels
    .slice(offset, offset + count)
    .sort()
    .map((label) => [...label].reverse().join(""));
}

if (typeof module !== "undefined") module.exports = { generateHintLabels, HINT_CHARS };
