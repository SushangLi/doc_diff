(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.DiffCore = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  function normalizeNewlines(text) {
    return String(text == null ? "" : text).replace(/\r\n?/g, "\n");
  }

  function parseDocument(text) {
    const normalizedText = normalizeNewlines(text);
    const rawLines = normalizedText.length === 0 ? [] : normalizedText.split("\n");
    const lines = [];

    rawLines.forEach((value, index) => {
      if (value.trim() === "") {
        return;
      }

      lines.push({
        value,
        originalNumber: index + 1,
        number: lines.length + 1
      });
    });

    return {
      lines,
      totalLines: rawLines.length,
      ignoredBlankLines: rawLines.length - lines.length
    };
  }

  function buildLcsMatrix(leftLines, rightLines) {
    const matrix = Array.from({ length: leftLines.length + 1 }, () => new Uint32Array(rightLines.length + 1));

    for (let i = leftLines.length - 1; i >= 0; i -= 1) {
      for (let j = rightLines.length - 1; j >= 0; j -= 1) {
        if (leftLines[i].value === rightLines[j].value) {
          matrix[i][j] = matrix[i + 1][j + 1] + 1;
        } else {
          matrix[i][j] = Math.max(matrix[i + 1][j], matrix[i][j + 1]);
        }
      }
    }

    return matrix;
  }

  function buildOperations(leftLines, rightLines) {
    const matrix = buildLcsMatrix(leftLines, rightLines);
    const operations = [];
    let i = 0;
    let j = 0;

    while (i < leftLines.length || j < rightLines.length) {
      if (i < leftLines.length && j < rightLines.length && leftLines[i].value === rightLines[j].value) {
        operations.push({
          type: "equal",
          left: leftLines[i],
          right: rightLines[j]
        });
        i += 1;
        j += 1;
      } else if (j < rightLines.length && (i === leftLines.length || matrix[i][j + 1] >= matrix[i + 1][j])) {
        operations.push({
          type: "insert",
          right: rightLines[j]
        });
        j += 1;
      } else {
        operations.push({
          type: "delete",
          left: leftLines[i]
        });
        i += 1;
      }
    }

    return operations;
  }

  function buildRows(operations) {
    const rows = [];
    let index = 0;

    while (index < operations.length) {
      const operation = operations[index];

      if (operation.type === "equal") {
        rows.push({
          type: "equal",
          left: operation.left,
          right: operation.right
        });
        index += 1;
        continue;
      }

      const deleted = [];
      const inserted = [];

      while (index < operations.length && operations[index].type !== "equal") {
        if (operations[index].type === "delete") {
          deleted.push(operations[index].left);
        } else {
          inserted.push(operations[index].right);
        }
        index += 1;
      }

      const maxLength = Math.max(deleted.length, inserted.length);
      for (let offset = 0; offset < maxLength; offset += 1) {
        const left = deleted[offset] || null;
        const right = inserted[offset] || null;
        rows.push({
          type: left && right ? "modify" : left ? "delete" : "insert",
          left,
          right
        });
      }
    }

    return rows;
  }

  function calculateStats(leftParse, rightParse, operations, rows) {
    return {
      leftLines: leftParse.lines.length,
      rightLines: rightParse.lines.length,
      leftIgnoredBlankLines: leftParse.ignoredBlankLines,
      rightIgnoredBlankLines: rightParse.ignoredBlankLines,
      unchanged: operations.filter((operation) => operation.type === "equal").length,
      added: operations.filter((operation) => operation.type === "insert").length,
      removed: operations.filter((operation) => operation.type === "delete").length,
      modified: rows.filter((row) => row.type === "modify").length
    };
  }

  function lineRangeForRows(rows, side, fallbackStart) {
    const lineNumbers = rows
      .map((row) => row[side])
      .filter(Boolean)
      .map((line) => line.originalNumber);

    if (lineNumbers.length > 0) {
      return {
        start: lineNumbers[0],
        count: lineNumbers.length
      };
    }

    return {
      start: fallbackStart,
      count: 0
    };
  }

  function nearestPreviousLine(rows, hunkStart, side) {
    for (let index = hunkStart - 1; index >= 0; index -= 1) {
      if (rows[index][side]) {
        return rows[index][side].originalNumber;
      }
    }

    return 0;
  }

  function buildHunks(rows, contextLines) {
    const context = contextLines == null || contextLines < 0 ? Number.POSITIVE_INFINITY : Number(contextLines);
    const changedIndexes = rows
      .map((row, index) => (row.type === "equal" ? -1 : index))
      .filter((index) => index >= 0);

    if (changedIndexes.length === 0) {
      return [];
    }

    if (!Number.isFinite(context)) {
      return [createHunk(rows, 0, rows.length - 1, rows)];
    }

    const ranges = [];
    changedIndexes.forEach((index) => {
      const start = Math.max(0, index - context);
      const end = Math.min(rows.length - 1, index + context);
      const previous = ranges[ranges.length - 1];

      if (previous && start <= previous.end + 1) {
        previous.end = Math.max(previous.end, end);
      } else {
        ranges.push({ start, end });
      }
    });

    return ranges.map((range) => createHunk(rows.slice(range.start, range.end + 1), range.start, range.end, rows));
  }

  function createHunk(hunkRows, startIndex, endIndex, allRows) {
    const oldFallback = nearestPreviousLine(allRows, startIndex, "left");
    const newFallback = nearestPreviousLine(allRows, startIndex, "right");
    const oldRange = lineRangeForRows(hunkRows, "left", oldFallback);
    const newRange = lineRangeForRows(hunkRows, "right", newFallback);

    return {
      startIndex,
      endIndex,
      oldRange,
      newRange,
      header: "@@ -" + oldRange.start + "," + oldRange.count + " +" + newRange.start + "," + newRange.count + " @@",
      rows: hunkRows
    };
  }

  function splitInlineDiff(leftValue, rightValue) {
    const left = String(leftValue == null ? "" : leftValue);
    const right = String(rightValue == null ? "" : rightValue);

    if (left === right) {
      return {
        left: [{ text: left, changed: false }],
        right: [{ text: right, changed: false }]
      };
    }

    let prefixLength = 0;
    while (
      prefixLength < left.length &&
      prefixLength < right.length &&
      left[prefixLength] === right[prefixLength]
    ) {
      prefixLength += 1;
    }

    let suffixLength = 0;
    while (
      suffixLength < left.length - prefixLength &&
      suffixLength < right.length - prefixLength &&
      left[left.length - suffixLength - 1] === right[right.length - suffixLength - 1]
    ) {
      suffixLength += 1;
    }

    return {
      left: buildInlineParts(left, prefixLength, suffixLength),
      right: buildInlineParts(right, prefixLength, suffixLength)
    };
  }

  function buildInlineParts(value, prefixLength, suffixLength) {
    const parts = [];
    const middleEnd = suffixLength === 0 ? value.length : value.length - suffixLength;

    if (prefixLength > 0) {
      parts.push({
        text: value.slice(0, prefixLength),
        changed: false
      });
    }

    parts.push({
      text: value.slice(prefixLength, middleEnd),
      changed: true
    });

    if (suffixLength > 0) {
      parts.push({
        text: value.slice(value.length - suffixLength),
        changed: false
      });
    }

    return parts.filter((part) => part.text.length > 0);
  }

  function createDiff(leftText, rightText, options) {
    const settings = Object.assign({ contextLines: 3 }, options);
    const leftParse = parseDocument(leftText);
    const rightParse = parseDocument(rightText);
    const operations = buildOperations(leftParse.lines, rightParse.lines);
    const rows = buildRows(operations);

    return {
      left: leftParse,
      right: rightParse,
      operations,
      rows,
      hunks: buildHunks(rows, settings.contextLines),
      stats: calculateStats(leftParse, rightParse, operations, rows)
    };
  }

  return {
    parseDocument,
    buildOperations,
    buildRows,
    buildHunks,
    splitInlineDiff,
    createDiff
  };
});
