(function () {
  "use strict";

  const {
    createDiff,
    splitInlineDiff
  } = window.DiffCore;
  const {
    readDocumentFile
  } = window.DocumentReader;

  const leftText = document.querySelector("#leftText");
  const rightText = document.querySelector("#rightText");
  const leftFile = document.querySelector("#leftFile");
  const rightFile = document.querySelector("#rightFile");
  const leftFileName = document.querySelector("#leftFileName");
  const rightFileName = document.querySelector("#rightFileName");
  const compareButton = document.querySelector("#compareButton");
  const clearButton = document.querySelector("#clearButton");
  const contextSelect = document.querySelector("#contextSelect");
  const stats = document.querySelector("#stats");
  const emptyState = document.querySelector("#emptyState");
  const unifiedView = document.querySelector("#unifiedView");
  const sideView = document.querySelector("#sideView");
  const tabButtons = Array.from(document.querySelectorAll("[data-tab]"));

  let activeTab = "unified";

  leftFile.addEventListener("change", () => loadFile(leftFile, leftText, leftFileName));
  rightFile.addEventListener("change", () => loadFile(rightFile, rightText, rightFileName));
  compareButton.addEventListener("click", renderDiff);
  clearButton.addEventListener("click", clearAll);
  contextSelect.addEventListener("change", renderDiff);
  tabButtons.forEach((button) => {
    button.addEventListener("click", () => {
      activeTab = button.dataset.tab;
      updateTabs();
    });
  });

  async function loadFile(input, textarea, label) {
    const file = input.files && input.files[0];
    if (!file) {
      return;
    }

    label.classList.remove("error");
    label.textContent = file.name + " · 读取中";

    try {
      const result = await readDocumentFile(file);
      textarea.value = result.text;
      label.textContent = file.name + " · " + formatFileMeta(result);
      renderDiff();
    } catch (error) {
      textarea.value = "";
      label.classList.add("error");
      label.textContent = file.name + " · " + error.message;
      renderDiff();
    }
  }

  function clearAll() {
    leftText.value = "";
    rightText.value = "";
    leftFile.value = "";
    rightFile.value = "";
    leftFileName.classList.remove("error");
    rightFileName.classList.remove("error");
    leftFileName.textContent = "未选择文件";
    rightFileName.textContent = "未选择文件";
    stats.replaceChildren();
    unifiedView.replaceChildren();
    sideView.replaceChildren();
    emptyState.hidden = false;
  }

  function formatFileMeta(result) {
    if (result.format === "docx") {
      return "DOCX";
    }

    return result.encoding.toUpperCase();
  }

  function renderDiff() {
    const contextLines = Number(contextSelect.value);
    const hasInput = leftText.value.length > 0 || rightText.value.length > 0;
    const diff = createDiff(leftText.value, rightText.value, {
      contextLines
    });

    renderStats(diff.stats);
    emptyState.hidden = hasInput;

    if (!hasInput) {
      unifiedView.replaceChildren();
      sideView.replaceChildren();
      updateTabs();
      return;
    }

    unifiedView.replaceChildren(renderUnified(diff));
    sideView.replaceChildren(renderSideBySide(diff));
    updateTabs();
  }

  function renderStats(diffStats) {
    const items = [
      ["未变", diffStats.unchanged],
      ["新增", diffStats.added],
      ["删除", diffStats.removed],
      ["修改", diffStats.modified],
      ["左侧空行忽略", diffStats.leftIgnoredBlankLines],
      ["右侧空行忽略", diffStats.rightIgnoredBlankLines]
    ];

    stats.replaceChildren(...items.map(([label, value]) => {
      const item = document.createElement("div");
      item.className = "stat";

      const valueNode = document.createElement("strong");
      valueNode.textContent = value;
      const labelNode = document.createElement("span");
      labelNode.textContent = label;

      item.append(valueNode, labelNode);
      return item;
    }));
  }

  function renderUnified(diff) {
    const wrapper = document.createElement("div");
    wrapper.className = "unified-list";

    if (diff.hunks.length === 0) {
      wrapper.append(createNotice(diff.rows.length === 0 ? "没有可比较的非空行" : "没有差异"));
      return wrapper;
    }

    diff.hunks.forEach((hunk) => {
      const header = document.createElement("div");
      header.className = "diff-row hunk-row";
      const headerText = document.createElement("code");
      headerText.textContent = hunk.header;
      header.append(
        createGutter(""),
        createGutter(""),
        createMarker(""),
        headerText
      );
      wrapper.append(header);

      hunk.rows.forEach((row) => {
        if (row.type === "modify") {
          wrapper.append(createUnifiedLine("delete", row.left, null, splitInlineDiff(row.left.value, row.right.value).left));
          wrapper.append(createUnifiedLine("insert", null, row.right, splitInlineDiff(row.left.value, row.right.value).right));
        } else if (row.type === "delete") {
          wrapper.append(createUnifiedLine("delete", row.left, null));
        } else if (row.type === "insert") {
          wrapper.append(createUnifiedLine("insert", null, row.right));
        } else {
          wrapper.append(createUnifiedLine("equal", row.left, row.right));
        }
      });
    });

    return wrapper;
  }

  function createUnifiedLine(type, left, right, inlineParts) {
    const row = document.createElement("div");
    row.className = "diff-row " + type;
    const oldNumber = left ? left.originalNumber : "";
    const newNumber = right ? right.originalNumber : "";
    const line = left || right;
    const code = document.createElement("code");

    if (inlineParts) {
      appendInlineParts(code, inlineParts);
    } else {
      code.textContent = line ? line.value : "";
    }

    row.append(
      createGutter(oldNumber),
      createGutter(newNumber),
      createMarker(type === "insert" ? "+" : type === "delete" ? "-" : " "),
      code
    );

    return row;
  }

  function renderSideBySide(diff) {
    const wrapper = document.createElement("div");
    wrapper.className = "side-table";

    if (diff.rows.length === 0) {
      wrapper.append(createNotice("没有可比较的非空行"));
      return wrapper;
    }

    const header = document.createElement("div");
    header.className = "side-row side-header";
    header.append(
      createCell("line-number", "#"),
      createCell("line-content", "原文档"),
      createCell("line-number", "#"),
      createCell("line-content", "新文档")
    );
    wrapper.append(header);

    diff.rows.forEach((row) => {
      const sideRow = document.createElement("div");
      sideRow.className = "side-row " + row.type;
      const leftCode = document.createElement("code");
      const rightCode = document.createElement("code");

      if (row.type === "modify") {
        const inline = splitInlineDiff(row.left.value, row.right.value);
        appendInlineParts(leftCode, inline.left);
        appendInlineParts(rightCode, inline.right);
      } else {
        leftCode.textContent = row.left ? row.left.value : "";
        rightCode.textContent = row.right ? row.right.value : "";
      }

      sideRow.append(
        createCell("line-number", row.left ? row.left.originalNumber : ""),
        wrapCode("line-content left-line", leftCode),
        createCell("line-number", row.right ? row.right.originalNumber : ""),
        wrapCode("line-content right-line", rightCode)
      );
      wrapper.append(sideRow);
    });

    return wrapper;
  }

  function appendInlineParts(target, parts) {
    parts.forEach((part) => {
      const span = document.createElement("span");
      if (part.changed) {
        span.className = "inline-change";
      }
      span.textContent = part.text;
      target.append(span);
    });
  }

  function createCell(className, text) {
    const cell = document.createElement("div");
    cell.className = className;
    cell.textContent = text;
    return cell;
  }

  function wrapCode(className, code) {
    const cell = document.createElement("div");
    cell.className = className;
    cell.append(code);
    return cell;
  }

  function createGutter(value) {
    const gutter = document.createElement("span");
    gutter.className = "gutter";
    gutter.textContent = value;
    return gutter;
  }

  function createMarker(value) {
    const marker = document.createElement("span");
    marker.className = "marker";
    marker.textContent = value;
    return marker;
  }

  function createNotice(text) {
    const notice = document.createElement("p");
    notice.className = "notice";
    notice.textContent = text;
    return notice;
  }

  function updateTabs() {
    tabButtons.forEach((button) => {
      const selected = button.dataset.tab === activeTab;
      button.classList.toggle("active", selected);
      button.setAttribute("aria-selected", selected ? "true" : "false");
    });

    unifiedView.hidden = activeTab !== "unified";
    sideView.hidden = activeTab !== "side";
  }

  renderDiff();
})();
