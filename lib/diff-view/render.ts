import {
  getLanguageFromPath,
  highlightCode,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import {
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";
import type {
  ChangedFile,
  DiffRow,
  FileDiff,
  FileStatus,
  ViewLayout,
  WordSpan,
} from "./types.ts";

const SPLIT_MIN_WIDTH = 88;
const TAB_SPACES = "    ";
const CONTROL_CHARS_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;

export interface RenderDiffOptions {
  width: number;
  layout: ViewLayout;
  theme: Theme;
  highlight?: (code: string, lang?: string) => string[];
}

function sanitizeText(raw: string): string {
  return stripTerminalSequences(raw)
    .replace(/\t/g, TAB_SPACES)
    .replace(/\r/g, "")
    .replace(CONTROL_CHARS_RE, "");
}

function clampToWidth(text: string, maxWidth: number): string {
  if (maxWidth <= 0) return "";
  if (visibleWidth(text) <= maxWidth) return text;
  return truncateToWidth(text, maxWidth, "");
}

function padToWidth(text: string, targetWidth: number): string {
  if (targetWidth <= 0) return "";
  const clamped = clampToWidth(text, targetWidth);
  const gap = targetWidth - visibleWidth(clamped);
  return gap > 0 ? clamped + " ".repeat(gap) : clamped;
}

function formatLineNo(lineNo: number | undefined, numWidth: number): string {
  if (lineNo === undefined || numWidth <= 0) return " ".repeat(Math.max(0, numWidth));
  const s = String(lineNo);
  if (s.length >= numWidth) return s.slice(-numWidth);
  return s.padStart(numWidth, " ");
}

function maxLineNumber(rows: readonly DiffRow[]): number {
  let max = 0;
  for (const row of rows) {
    if (row.oldLine !== undefined && row.oldLine > max) max = row.oldLine;
    if (row.newLine !== undefined && row.newLine > max) max = row.newLine;
  }
  return max;
}

function renderSpans(
  spans: readonly WordSpan[],
  color: "success" | "error",
  theme: Theme,
): string {
  let out = "";
  for (const span of spans) {
    const clean = sanitizeText(span.text);
    if (!clean) continue;
    out += span.changed ? theme.bold(theme.fg(color, clean)) : theme.fg(color, clean);
  }
  return out;
}

function highlightSingleLine(
  text: string,
  lang: string | undefined,
  highlightFn: (code: string, lang?: string) => string[],
): string {
  const clean = sanitizeText(text);
  if (!clean) return "";
  try {
    const lines = highlightFn(clean, lang);
    if (lines.length > 0) return lines[0];
  } catch {
    // Fall back to sanitized plain text if highlighter throws.
  }
  return clean;
}

function renderSplitRow(
  row: DiffRow,
  width: number,
  leftWidth: number,
  rightWidth: number,
  numWidth: number,
  lang: string | undefined,
  highlightFn: (code: string, lang?: string) => string[],
  theme: Theme,
): string {
  const divider = theme.fg("dim", "│");

  if (row.kind === "hunk") {
    const header = sanitizeText(row.header ?? "");
    return clampToWidth(theme.fg("accent", theme.bold(header)), width);
  }

  if (row.kind === "info") {
    const info = sanitizeText(row.header ?? row.newText ?? row.oldText ?? "");
    return clampToWidth(theme.fg("muted", info), width);
  }

  const gutterWidth = numWidth + 2; // "<num><marker> "
  const leftCodeWidth = Math.max(0, leftWidth - gutterWidth);
  const rightCodeWidth = Math.max(0, rightWidth - gutterWidth);

  const renderHalf = (
    lineNo: number | undefined,
    marker: string,
    markerColor: "success" | "error" | "warning" | "dim",
    text: string | undefined,
    spans: readonly WordSpan[] | undefined,
    spanColor: "success" | "error" | undefined,
    halfWidth: number,
    codeWidth: number,
    empty: boolean,
  ): string => {
    if (empty) {
      return padToWidth("", halfWidth);
    }
    const numStr = theme.fg("muted", formatLineNo(lineNo, numWidth));
    const markerStr = theme.fg(markerColor, marker);
    let body = "";
    if (codeWidth > 0) {
      if (spans && spans.length > 0 && spanColor) {
        body = renderSpans(spans, spanColor, theme);
      } else if (text !== undefined) {
        const hl = highlightSingleLine(text, lang, highlightFn);
        if (spanColor) {
          body = theme.fg(spanColor, sanitizeText(text));
        } else {
          body = hl;
        }
      }
      body = clampToWidth(body, codeWidth);
    }
    const prefix = numStr + markerStr + (codeWidth > 0 ? " " : "");
    return padToWidth(prefix + body, halfWidth);
  };

  let left = "";
  let right = "";

  switch (row.kind) {
    case "context":
      left = renderHalf(row.oldLine, " ", "dim", row.oldText, undefined, undefined, leftWidth, leftCodeWidth, false);
      right = renderHalf(row.newLine, " ", "dim", row.newText, undefined, undefined, rightWidth, rightCodeWidth, false);
      break;
    case "add":
      left = renderHalf(undefined, " ", "dim", undefined, undefined, undefined, leftWidth, leftCodeWidth, true);
      right = renderHalf(row.newLine, "+", "success", row.newText, row.newSpans, "success", rightWidth, rightCodeWidth, false);
      break;
    case "del":
      left = renderHalf(row.oldLine, "-", "error", row.oldText, row.oldSpans, "error", leftWidth, leftCodeWidth, false);
      right = renderHalf(undefined, " ", "dim", undefined, undefined, undefined, rightWidth, rightCodeWidth, true);
      break;
    case "change":
      left = renderHalf(row.oldLine, "~", "error", row.oldText, row.oldSpans, "error", leftWidth, leftCodeWidth, false);
      right = renderHalf(row.newLine, "~", "success", row.newText, row.newSpans, "success", rightWidth, rightCodeWidth, false);
      break;
  }

  return clampToWidth(left + divider + right, width);
}

function renderUnifiedRow(
  row: DiffRow,
  width: number,
  numWidth: number,
  lang: string | undefined,
  highlightFn: (code: string, lang?: string) => string[],
  theme: Theme,
): string[] {
  if (row.kind === "hunk") {
    const header = sanitizeText(row.header ?? "");
    return [clampToWidth(theme.fg("accent", theme.bold(header)), width)];
  }

  if (row.kind === "info") {
    const info = sanitizeText(row.header ?? row.newText ?? row.oldText ?? "");
    return [clampToWidth(theme.fg("muted", info), width)];
  }

  const compactNums = width < 44;
  const effectiveNumWidth = compactNums ? Math.min(numWidth, 3) : numWidth;

  const formatPrefix = (
    oldLine: number | undefined,
    newLine: number | undefined,
    marker: string,
    markerColor: "success" | "error" | "warning" | "dim",
  ): string => {
    if (compactNums) {
      const lineNo = newLine ?? oldLine;
      return `${theme.fg("muted", formatLineNo(lineNo, effectiveNumWidth))}${theme.fg(markerColor, marker)} `;
    }
    const oldStr = theme.fg("muted", formatLineNo(oldLine, effectiveNumWidth));
    const newStr = theme.fg("muted", formatLineNo(newLine, effectiveNumWidth));
    return `${oldStr} ${newStr} ${theme.fg(markerColor, marker)} `;
  };

  const formatLine = (
    oldLine: number | undefined,
    newLine: number | undefined,
    marker: string,
    markerColor: "success" | "error" | "warning" | "dim",
    text: string | undefined,
    spans: readonly WordSpan[] | undefined,
    spanColor: "success" | "error" | undefined,
  ): string => {
    const prefix = formatPrefix(oldLine, newLine, marker, markerColor);
    const bodyWidth = Math.max(0, width - visibleWidth(prefix));
    let body = "";
    if (bodyWidth > 0) {
      if (spans && spans.length > 0 && spanColor) {
        body = renderSpans(spans, spanColor, theme);
      } else if (text !== undefined) {
        body = spanColor
          ? theme.fg(spanColor, sanitizeText(text))
          : highlightSingleLine(text, lang, highlightFn);
      }
      body = clampToWidth(body, bodyWidth);
    }
    return clampToWidth(prefix + body, width);
  };

  switch (row.kind) {
    case "context":
      return [formatLine(row.oldLine, row.newLine, " ", "dim", row.oldText ?? row.newText, undefined, undefined)];
    case "add":
      return [formatLine(undefined, row.newLine, "+", "success", row.newText, row.newSpans, "success")];
    case "del":
      return [formatLine(row.oldLine, undefined, "-", "error", row.oldText, row.oldSpans, "error")];
    case "change":
      return [
        formatLine(row.oldLine, undefined, "-", "error", row.oldText, row.oldSpans, "error"),
        formatLine(undefined, row.newLine, "+", "success", row.newText, row.newSpans, "success"),
      ];
  }
}

export function renderDiffPane(diff: FileDiff, options: RenderDiffOptions): string[] {
  const { width, layout, theme } = options;
  if (width <= 0) return [];

  const highlightFn = options.highlight ?? ((code: string, lang?: string) => highlightCode(code, lang));
  const lang = getLanguageFromPath(diff.file.path);
  const useSplit = layout === "split" || (layout === "auto" && width >= SPLIT_MIN_WIDTH);

  const maxLine = maxLineNumber(diff.rows);
  const numWidth = Math.max(2, Math.min(5, String(maxLine || 1).length));

  const lines: string[] = [];

  if (useSplit) {
    const innerWidth = Math.max(0, width - 1); // reserve 1 col for '│'
    const leftWidth = Math.floor(innerWidth / 2);
    const rightWidth = innerWidth - leftWidth;
    for (const row of diff.rows) {
      lines.push(renderSplitRow(row, width, leftWidth, rightWidth, numWidth, lang, highlightFn, theme));
    }
  } else {
    for (const row of diff.rows) {
      lines.push(...renderUnifiedRow(row, width, numWidth, lang, highlightFn, theme));
    }
  }

  if (diff.truncated) {
    lines.push(clampToWidth(theme.fg("warning", "… diff truncated …"), width));
  }

  return lines.map((line) => clampToWidth(line, width));
}

function statusBadge(status: FileStatus): { char: string; color: "success" | "error" | "warning" | "accent" | "muted" } {
  switch (status) {
    case "modified":
      return { char: "M", color: "warning" };
    case "added":
      return { char: "A", color: "success" };
    case "deleted":
      return { char: "D", color: "error" };
    case "renamed":
      return { char: "R", color: "accent" };
    case "untracked":
      return { char: "?", color: "muted" };
  }
}

export function renderFileSidebar(
  files: readonly ChangedFile[],
  selectedIndex: number,
  width: number,
  height: number,
  scrollOffset: number,
  theme: Theme,
): string[] {
  if (width <= 0 || height <= 0) return [];

  const start = Math.max(0, Math.min(scrollOffset, Math.max(0, files.length - 1)));
  const out: string[] = [];

  for (let i = 0; i < height; i++) {
    const idx = start + i;
    if (idx >= files.length) {
      out.push("");
      continue;
    }

    const file = files[idx];
    const selected = idx === selectedIndex;
    const badge = statusBadge(file.status);
    const pointer = selected ? theme.fg("accent", "▸") : " ";
    const badgeStr = theme.fg(badge.color, badge.char);

    const addStr = file.additions > 0 ? `+${file.additions}` : "";
    const delStr = file.deletions > 0 ? `-${file.deletions}` : "";
    const countsPlain = [addStr, delStr].filter(Boolean).join(" ");
    const countsStyled = [
      addStr ? theme.fg("success", addStr) : "",
      delStr ? theme.fg("error", delStr) : "",
    ]
      .filter(Boolean)
      .join(" ");

    const prefixPlainWidth = 4; // "<ptr><badge> "
    const showCounts = countsPlain.length > 0 && width >= prefixPlainWidth + countsPlain.length + 6;
    const countsWidth = showCounts ? countsPlain.length + 1 : 0; // leading space
    const pathWidth = Math.max(0, width - prefixPlainWidth - countsWidth);

    const cleanPath = sanitizeText(file.path);
    const pathText = pathWidth > 0 ? clampToWidth(cleanPath, pathWidth) : "";
    const styledPath = selected ? theme.bold(theme.fg("accent", pathText)) : pathText;

    const line = showCounts
      ? `${pointer} ${badgeStr} ${padToWidth(styledPath, pathWidth)} ${countsStyled}`
      : `${pointer} ${badgeStr} ${styledPath}`;

    out.push(clampToWidth(line, width));
  }

  return out;
}
