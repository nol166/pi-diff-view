import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import "./helpers/pi-resolve.mjs";

const { stripTerminalSequences, visibleWidth } = await import("@earendil-works/pi-tui");
const { renderDiffPane, renderFileSidebar, sanitizePath } = await import("../lib/diff-view/render.ts");

function makeTheme() {
  const colors = {
    accent: 35,
    muted: 90,
    dim: 2,
    warning: 33,
    border: 36,
    success: 32,
    error: 31,
  };
  return {
    fg(color, text) {
      return `\x1b[${colors[color] ?? 37}m${text}\x1b[0m`;
    },
    bold(text) {
      return `\x1b[1m${text}\x1b[0m`;
    },
  };
}

const sampleDiff = {
  file: {
    path: "src/example.ts",
    status: "modified",
    staged: false,
    unstaged: true,
    additions: 2,
    deletions: 1,
    binary: false,
  },
  rows: [
    { kind: "hunk", header: "@@ -1,4 +1,5 @@ function demo()" },
    { kind: "context", oldLine: 1, newLine: 1, oldText: "const a = 1;", newText: "const a = 1;" },
    {
      kind: "change",
      oldLine: 2,
      newLine: 2,
      oldText: "const msg = 'old';",
      newText: "const msg = 'new';",
      oldSpans: [
        { text: "const msg = '", changed: false },
        { text: "old", changed: true },
        { text: "';", changed: false },
      ],
      newSpans: [
        { text: "const msg = '", changed: false },
        { text: "new", changed: true },
        { text: "';", changed: false },
      ],
    },
    { kind: "del", oldLine: 3, oldText: "return oldVal;\t// tab\x07bell" },
    { kind: "add", newLine: 3, newText: "return 你好 🚀;" },
    { kind: "info", header: "No newline at end of file" },
  ],
  hunkRowIndices: [0],
  truncated: true,
};

test("renderDiffPane switches between unified and split based on layout and width", () => {
  const theme = makeTheme();

  const autoNarrow = renderDiffPane(sampleDiff, { width: 87, layout: "auto", theme });
  assert.equal(autoNarrow.some((l) => stripTerminalSequences(l).includes("│")), false);

  const autoWide = renderDiffPane(sampleDiff, { width: 88, layout: "auto", theme });
  assert.equal(autoWide.some((l) => stripTerminalSequences(l).includes("│")), true);

  const forcedSplit = renderDiffPane(sampleDiff, { width: 60, layout: "split", theme });
  assert.equal(forcedSplit.some((l) => stripTerminalSequences(l).includes("│")), true);

  const forcedUnified = renderDiffPane(sampleDiff, { width: 120, layout: "unified", theme });
  assert.equal(forcedUnified.some((l) => stripTerminalSequences(l).includes("│")), false);
});

test("renderDiffPane strictly respects visibleWidth <= width across 20..240 including CJK and emoji", () => {
  const theme = makeTheme();
  const widths = [20, 21, 30, 40, 60, 87, 88, 89, 120, 160, 240];
  for (const layout of ["auto", "split", "unified"]) {
    for (const width of widths) {
      const lines = renderDiffPane(sampleDiff, { width, layout, theme });
      assert.ok(lines.length > 0, `lines should be non-empty for ${layout}@${width}`);
      for (const line of lines) {
        assert.ok(
          visibleWidth(line) <= width,
          `line exceeded width ${width} in ${layout}: got ${visibleWidth(line)} (${JSON.stringify(stripTerminalSequences(line))})`,
        );
      }
    }
  }
});

test("renderDiffPane expands tabs, strips unsafe control chars, and highlights word spans", () => {
  const theme = makeTheme();
  const lines = renderDiffPane(sampleDiff, { width: 120, layout: "split", theme });
  const plain = lines.map((l) => stripTerminalSequences(l));

  assert.ok(plain.some((l) => l.includes("return oldVal;    // tabbell")), "tab expanded and BEL stripped");
  assert.ok(plain.some((l) => l.includes("~")), "change marker ~ rendered in split mode");
  assert.ok(plain.some((l) => l.includes("truncated")), "truncated footer rendered");
  assert.ok(lines.some((l) => l.includes("\x1b[1m\x1b[31mold\x1b[0m\x1b[0m")), "old changed span bolded");
  assert.ok(lines.some((l) => l.includes("\x1b[1m\x1b[32mnew\x1b[0m\x1b[0m")), "new changed span bolded");
});

test("renderDiffPane uses custom highlight callback when provided", () => {
  const theme = makeTheme();
  const seen = [];
  renderDiffPane(sampleDiff, {
    width: 100,
    layout: "unified",
    theme,
    highlight(code, lang) {
      seen.push({ code, lang });
      return [code];
    },
  });
  assert.ok(seen.length > 0);
  assert.equal(seen[0].lang, "typescript");
});

test("renderFileSidebar renders badges, counts, selection, scroll, and respects width", () => {
  const theme = makeTheme();
  const files = [
    { path: "a.ts", status: "modified", staged: true, unstaged: false, additions: 3, deletions: 1, binary: false },
    { path: "b.ts", status: "added", staged: true, unstaged: false, additions: 10, deletions: 0, binary: false },
    { path: "c.ts", status: "deleted", staged: false, unstaged: true, additions: 0, deletions: 5, binary: false },
    { path: "d.ts", status: "renamed", oldPath: "old-d.ts", staged: true, unstaged: false, additions: 1, deletions: 1, binary: false },
    { path: "你好/e🚀.ts", status: "untracked", staged: false, unstaged: false, additions: 0, deletions: 0, binary: false },
  ];

  const lines = renderFileSidebar(files, 1, 36, 5, 0, theme);
  assert.equal(lines.length, 5);
  const plain = lines.map((l) => stripTerminalSequences(l));
  assert.match(plain[0], /^  M a\.ts.*\+3 -1$/);
  assert.match(plain[1], /^▸ A b\.ts.*\+10$/);
  assert.match(plain[2], /^  D c\.ts.*-5$/);
  assert.match(plain[3], /^  R d\.ts.*\+1 -1$/);
  assert.match(plain[4], /^  \? 你好\/e🚀\.ts$/);

  for (const width of [20, 24, 36, 80]) {
    const out = renderFileSidebar(files, 4, width, 3, 2, theme);
    assert.equal(out.length, 3);
    for (const line of out) {
      assert.ok(visibleWidth(line) <= width, `sidebar line exceeded width ${width}: ${visibleWidth(line)}`);
    }
  }
});

test("sanitizePath strips escapes, newlines, and tabs so sidebar rows stay single-line", () => {
  const theme = makeTheme();
  assert.equal(sanitizePath("a\x1b[31mRED\x1b[0m\nline2\tend.txt"), "aRED line2 end.txt");
  const files = [
    { path: "line1\nline2\x1b[2J.txt", status: "modified", staged: false, unstaged: true, additions: 1, deletions: 0, binary: false },
    { path: "b.ts", status: "modified", staged: false, unstaged: true, additions: 1, deletions: 0, binary: false },
  ];
  const out = renderFileSidebar(files, 0, 40, 2, 0, theme);
  assert.equal(out.length, 2);
  assert.equal(out.join("\n").includes("\x1b[2J"), false);
  assert.equal(out.every((line) => !line.includes("\n")), true);
  assert.ok(out[1].includes("b.ts"));
});
