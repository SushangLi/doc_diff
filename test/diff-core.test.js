const test = require("node:test");
const assert = require("node:assert/strict");
const {
  parseDocument,
  createDiff,
  splitInlineDiff
} = require("../src/diff-core");

test("parseDocument ignores empty and whitespace-only lines", () => {
  const parsed = parseDocument("alpha\n\n   \nbeta\n");

  assert.deepEqual(parsed.lines.map((line) => line.value), ["alpha", "beta"]);
  assert.deepEqual(parsed.lines.map((line) => line.originalNumber), [1, 4]);
  assert.equal(parsed.ignoredBlankLines, 3);
});

test("parseDocument treats an empty document as zero lines", () => {
  const parsed = parseDocument("");

  assert.equal(parsed.totalLines, 0);
  assert.equal(parsed.ignoredBlankLines, 0);
  assert.deepEqual(parsed.lines, []);
});

test("createDiff treats documents that only differ by blank lines as equal", () => {
  const diff = createDiff("alpha\n\nbeta\n", "\nalpha\nbeta\n\n");

  assert.equal(diff.stats.added, 0);
  assert.equal(diff.stats.removed, 0);
  assert.equal(diff.stats.modified, 0);
  assert.equal(diff.stats.unchanged, 2);
  assert.equal(diff.hunks.length, 0);
  assert.deepEqual(diff.rows.map((row) => row.type), ["equal", "equal"]);
});

test("createDiff reports added, removed, and modified rows", () => {
  const left = "title\nold line\nremoved line\nfooter\n";
  const right = "title\nnew line\nfooter\nadded line\n";
  const diff = createDiff(left, right, { contextLines: 1 });

  assert.equal(diff.stats.added, 2);
  assert.equal(diff.stats.removed, 2);
  assert.equal(diff.stats.modified, 1);
  assert.deepEqual(diff.rows.map((row) => row.type), ["equal", "modify", "delete", "equal", "insert"]);
  assert.equal(diff.hunks.length, 1);
  assert.equal(diff.hunks[0].header, "@@ -1,4 +1,4 @@");
});

test("createDiff builds separated hunks when changes are outside the context", () => {
  const left = "a\nb\nc\nd\ne\nf\ng\n";
  const right = "a\nB\nc\nd\ne\nF\ng\n";
  const diff = createDiff(left, right, { contextLines: 0 });

  assert.equal(diff.hunks.length, 2);
  assert.deepEqual(diff.hunks.map((hunk) => hunk.rows.map((row) => row.type)), [["modify"], ["modify"]]);
});

test("splitInlineDiff isolates the changed middle of a line", () => {
  const inline = splitInlineDiff("version: 1.0.0", "version: 1.1.0");

  assert.deepEqual(inline.left, [
    { text: "version: 1.", changed: false },
    { text: "0", changed: true },
    { text: ".0", changed: false }
  ]);
  assert.deepEqual(inline.right, [
    { text: "version: 1.", changed: false },
    { text: "1", changed: true },
    { text: ".0", changed: false }
  ]);
});
