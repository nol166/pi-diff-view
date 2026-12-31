import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import "./helpers/pi-resolve.mjs";

const { DiffViewerComponent } = await import("../lib/diff-view/ui.ts");

function makeSnapshot(paths = ["src/a.ts", "src/b.ts", "src/c.ts"]) {
  return {
    isGitRepo: true,
    branch: "main",
    files: paths.map((p, i) => ({
      path: p,
      status: i === 1 ? "added" : "modified",
      staged: false,
      unstaged: true,
      additions: 10 + i,
      deletions: i,
      binary: false,
    })),
    totalAdditions: 33,
    totalDeletions: 3,
  };
}

function makeDiff(file, rowCount = 40, hunkRowIndices = [0, 12, 25]) {
  const rows = Array.from({ length: rowCount }, (_, i) => {
    if (hunkRowIndices.includes(i)) {
      return { kind: "hunk", header: `@@ -${i + 1},5 +${i + 1},5 @@` };
    }
    return { kind: "context", oldLine: i + 1, newLine: i + 1, oldText: `line ${i}`, newText: `line ${i}` };
  });
  return { file, rows, hunkRowIndices, truncated: false };
}

function makeViewer(overrides = {}) {
  const calls = {
    close: 0,
    unfocus: 0,
    refresh: 0,
    toggleMode: [],
    selectFile: [],
    renderDiff: [],
    renderSidebar: [],
    renderRequests: 0,
  };
  const snapshot = overrides.snapshot ?? makeSnapshot();
  const diffs = new Map(snapshot.files.map((f) => [f.path, makeDiff(f)]));
  const viewer = new DiffViewerComponent({
    snapshot,
    height: 12,
    tui: {
      terminal: { rows: 12, columns: 100 },
      requestRender() {
        calls.renderRequests++;
      },
    },
    getFileDiff(file) {
      return diffs.get(file.path);
    },
    renderDiffPane(diff, opts) {
      calls.renderDiff.push({ diff, opts });
      return Array.from({ length: opts.height }, (_, i) => `diff:${diff?.file.path ?? "none"}:${opts.scrollTop + i}`);
    },
    renderFileSidebar(files, opts) {
      calls.renderSidebar.push({ files, opts });
      return Array.from({ length: opts.height }, (_, i) => {
        const f = files[opts.scrollTop + i];
        return f ? `${i + opts.scrollTop === opts.selectedIndex ? ">" : " "} ${f.path}` : "";
      });
    },
    onClose() {
      calls.close++;
    },
    onUnfocus() {
      calls.unfocus++;
    },
    onToggleMode(mode) {
      calls.toggleMode.push(mode);
    },
    onRefresh() {
      calls.refresh++;
    },
    onSelectFile(file, index) {
      calls.selectFile.push({ path: file.path, index });
    },
    ...overrides,
  });
  return { viewer, calls, snapshot, diffs };
}

test("DiffViewerComponent has capturesViewportInput and renders two panes at width >= 70", () => {
  const { viewer, calls } = makeViewer();
  assert.equal(viewer.capturesViewportInput, true);
  assert.equal(viewer.isSidebarVisible(100), true);
  const lines = viewer.render(100);
  assert.equal(lines.length, 12);
  assert.match(lines[0], /diff-view/);
  assert.match(lines[0], /\(main\)/);
  assert.equal(calls.renderSidebar.length, 1);
  assert.equal(calls.renderDiff.length, 1);
  assert.ok(lines[1].includes("│"));
});

test("sidebar auto-hides when width < 70 and toggles with b", () => {
  const { viewer, calls } = makeViewer();
  const narrow = viewer.render(69);
  assert.equal(viewer.isSidebarVisible(69), false);
  assert.equal(calls.renderSidebar.length, 0);
  assert.equal(narrow[1].slice(1).includes("│"), false);

  viewer.render(100);
  assert.equal(calls.renderSidebar.length, 1);

  viewer.handleInput("b");
  assert.equal(viewer.sidebarHiddenByUser, true);
  assert.equal(viewer.paneFocus, "diff");
  viewer.render(100);
  assert.equal(calls.renderSidebar.length, 1);

  viewer.handleInput("b");
  assert.equal(viewer.sidebarHiddenByUser, false);
  viewer.render(100);
  assert.equal(calls.renderSidebar.length, 2);
});

test("Tab switches pane focus and j/k/arrows navigate files in sidebar", () => {
  const { viewer, calls } = makeViewer();
  viewer.render(100);
  assert.equal(viewer.paneFocus, "sidebar");

  viewer.handleInput("j");
  assert.equal(viewer.selectedFileIndex, 1);
  viewer.handleInput("\x1b[B");
  assert.equal(viewer.selectedFileIndex, 2);
  viewer.handleInput("k");
  assert.equal(viewer.selectedFileIndex, 1);
  viewer.handleInput("\x1b[A");
  assert.equal(viewer.selectedFileIndex, 0);
  assert.equal(calls.selectFile.length, 4);

  viewer.handleInput("\t");
  assert.equal(viewer.paneFocus, "diff");
  viewer.handleInput("j");
  assert.equal(viewer.selectedFileIndex, 0);
  assert.equal(viewer.diffScrollTop, 1);
});

test("n/p navigate files from anywhere and reset diff scroll", () => {
  const { viewer } = makeViewer();
  viewer.render(100);
  viewer.paneFocus = "diff";
  viewer.handleInput("j");
  assert.equal(viewer.diffScrollTop, 1);

  viewer.handleInput("n");
  assert.equal(viewer.selectedFileIndex, 1);
  assert.equal(viewer.diffScrollTop, 0);

  viewer.handleInput("p");
  assert.equal(viewer.selectedFileIndex, 0);
});

test("diff scroll supports j/k, PgUp/PgDn, g/G, and [/] hunk jumps", () => {
  const { viewer } = makeViewer();
  viewer.render(100);
  viewer.paneFocus = "diff";

  viewer.handleInput("]");
  assert.equal(viewer.diffScrollTop, 12);
  viewer.handleInput("]");
  assert.equal(viewer.diffScrollTop, 25);
  viewer.handleInput("[");
  assert.equal(viewer.diffScrollTop, 12);
  viewer.handleInput("[");
  assert.equal(viewer.diffScrollTop, 0);

  // body height is 10 (12 - 2)
  viewer.handleInput("\x1b[6~");
  assert.equal(viewer.diffScrollTop, 10);
  viewer.handleInput("\x1b[5~");
  assert.equal(viewer.diffScrollTop, 0);

  viewer.handleInput("G");
  assert.equal(viewer.diffScrollTop, 30);
  viewer.handleInput("g");
  assert.equal(viewer.diffScrollTop, 0);
});

test("mouse click switches pane / selects file and wheel scrolls", () => {
  const { viewer } = makeViewer();
  viewer.render(100);

  // Click in diff pane (x >= sidebarWidth)
  viewer.handleMouse({ type: "press", x: 50, y: 2 });
  assert.equal(viewer.paneFocus, "diff");

  // Click row 2 in sidebar (y=2 => bodyRow=1 => file index 1)
  viewer.handleMouse({ type: "press", x: 5, y: 2 });
  assert.equal(viewer.paneFocus, "sidebar");
  assert.equal(viewer.selectedFileIndex, 1);

  // Wheel down in diff pane scrolls diff
  viewer.handleMouse({ type: "wheel", x: 50, y: 3, delta: 3 });
  assert.equal(viewer.diffScrollTop, 3);

  // Wheel up in sidebar selects previous file
  viewer.handleMouse({ type: "wheel", x: 5, y: 3, delta: -3 });
  assert.equal(viewer.selectedFileIndex, 0);
});

test("v cycles layout, f toggles mode, r refreshes, q closes, esc unfocuses in split / closes in full", () => {
  const { viewer, calls } = makeViewer({ mode: "split" });
  assert.equal(viewer.layout, "auto");
  viewer.handleInput("v");
  assert.equal(viewer.layout, "split");
  viewer.handleInput("v");
  assert.equal(viewer.layout, "unified");
  viewer.handleInput("v");
  assert.equal(viewer.layout, "auto");

  viewer.handleInput("r");
  assert.equal(calls.refresh, 1);

  viewer.handleInput("\x1b");
  assert.equal(calls.unfocus, 1);
  assert.equal(calls.close, 0);
  assert.equal(viewer.focused, false);

  viewer.setFocused(true);
  assert.equal(viewer.focused, true);

  viewer.handleInput("f");
  assert.equal(viewer.mode, "full");
  assert.deepEqual(calls.toggleMode, ["full"]);

  viewer.handleInput("\x1b");
  assert.equal(calls.close, 1);

  viewer.handleInput("q");
  assert.equal(calls.close, 2);
});

test("h hides the viewer and unfocuses without closing", () => {
  let hidden = 0;
  const viewer = new DiffViewerComponent({
    snapshot: makeSnapshot(["a.ts"]),
    mode: "split",
    focused: true,
    onHide() {
      hidden++;
    },
  });
  viewer.handleInput("h");
  assert.equal(hidden, 1);
  assert.equal(viewer.focused, false);
});

test("updateSnapshot clamps selectedFileIndex and setMode updates mode", () => {
  const { viewer } = makeViewer();
  viewer.handleInput("n");
  viewer.handleInput("n");
  assert.equal(viewer.selectedFileIndex, 2);

  viewer.updateSnapshot(makeSnapshot(["only.ts"]));
  assert.equal(viewer.selectedFileIndex, 0);

  viewer.setMode("full");
  assert.equal(viewer.mode, "full");
});

test("split mode supports left-border drag resize and </> keyboard resize", () => {
  const resized = [];
  const viewer = new DiffViewerComponent({
    snapshot: makeSnapshot(["a.ts", "b.ts"]),
    mode: "split",
    tui: { terminal: { rows: 30, columns: 120 }, requestRender() {} },
    onResizeSplit(percent) {
      resized.push(percent);
    },
  });

  const press = viewer.handleMouse({ type: "press", x: 0, y: 5 });
  assert.deepEqual(press, { handled: true, capture: true, render: true });

  const drag = viewer.handleMouse({ type: "drag", screenX: 40, x: 0, y: 5 });
  assert.deepEqual(drag, { handled: true, capture: true, render: true });
  assert.equal(resized.at(-1), 67);

  const release = viewer.handleMouse({ type: "release", screenX: 40, x: 0, y: 5 });
  assert.deepEqual(release, { handled: true, render: true });

  viewer.handleInput(">");
  assert.equal(resized.at(-1), 72);
  viewer.handleInput("<");
  assert.equal(resized.at(-1), 67);

  for (let i = 0; i < 10; i++) viewer.handleInput(">");
  assert.equal(resized.at(-1), 85);
  for (let i = 0; i < 20; i++) viewer.handleInput("<");
  assert.equal(resized.at(-1), 30);
});
