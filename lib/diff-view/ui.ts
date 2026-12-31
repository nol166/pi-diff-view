import type { Component, TuiMouseEventResult } from "@earendil-works/pi-tui";
import { Key, matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { sanitizePath } from "./render.ts";
import type {
  ChangedFile,
  DiffRow,
  FileDiff,
  PanelMode,
  RepoDiffSnapshot,
  ViewLayout,
} from "./types.ts";

export type PaneFocus = "sidebar" | "diff";

export interface DiffTheme {
  fg?(color: string, text: string): string;
  bold?(text: string): string;
}

export interface DiffMouseEvent {
  type?: string;
  action?: string;
  button?: string | number;
  x?: number;
  y?: number;
  col?: number;
  row?: number;
  screenX?: number;
  wheelDelta?: number;
  delta?: number;
  direction?: "up" | "down";
}

export interface RenderDiffPaneOptions {
  width: number;
  height: number;
  scrollTop: number;
  layout: ViewLayout;
  theme?: DiffTheme;
}

export interface RenderFileSidebarOptions {
  width: number;
  height: number;
  selectedIndex: number;
  scrollTop: number;
  focused: boolean;
  theme?: DiffTheme;
}

export interface DiffViewerOptions {
  snapshot: RepoDiffSnapshot;
  mode?: PanelMode;
  layout?: ViewLayout;
  focused?: boolean;
  height?: number;
  sidebarWidth?: number;
  theme?: DiffTheme;
  tui?: {
    terminal?: { rows?: number; columns?: number };
    requestRender?: () => void;
  };
  getFileDiff?: (file: ChangedFile) => FileDiff | undefined;
  renderDiffPane?: (diff: FileDiff | undefined, opts: RenderDiffPaneOptions) => string[];
  renderFileSidebar?: (files: ChangedFile[], opts: RenderFileSidebarOptions) => string[];
  onClose?: () => void;
  onHide?: () => void;
  onUnfocus?: () => void;
  onToggleMode?: (mode: PanelMode) => void;
  splitWidthPercent?: number;
  onResizeSplit?: (percent: number) => void;
  onRefresh?: () => void;
  onSelectFile?: (file: ChangedFile, index: number) => void;
}

const LAYOUT_ORDER: readonly ViewLayout[] = ["auto", "split", "unified"];
const SIDEBAR_AUTO_HIDE_WIDTH = 70;
const DEFAULT_SIDEBAR_WIDTH = 28;
const DEFAULT_HEIGHT = 24;
const WHEEL_SCROLL_STEP = 3;

function clampSplitWidth(percent: number): number {
  return Math.max(30, Math.min(85, Math.round(percent)));
}

function padRight(line: string, width: number): string {
  const truncated = truncateToWidth(line, width);
  const missing = width - visibleWidth(truncated);
  return missing > 0 ? truncated + " ".repeat(missing) : truncated;
}

function defaultRenderSidebar(files: ChangedFile[], opts: RenderFileSidebarOptions): string[] {
  const lines: string[] = [];
  const visible = files.slice(opts.scrollTop, opts.scrollTop + opts.height);
  for (let i = 0; i < visible.length; i++) {
    const fileIndex = opts.scrollTop + i;
    const file = visible[i];
    const marker = fileIndex === opts.selectedIndex ? (opts.focused ? "> " : "* ") : "  ";
    const status = file.status[0]?.toUpperCase() ?? "M";
    lines.push(padRight(`${marker}${status} ${file.path}`, opts.width));
  }
  while (lines.length < opts.height) {
    lines.push(" ".repeat(opts.width));
  }
  return lines;
}

function defaultRenderDiffPane(diff: FileDiff | undefined, opts: RenderDiffPaneOptions): string[] {
  const lines: string[] = [];
  if (!diff) {
    lines.push(padRight("No file selected", opts.width));
  } else {
    const visible = diff.rows.slice(opts.scrollTop, opts.scrollTop + opts.height);
    for (const row of visible) {
      let text = "";
      if (row.kind === "hunk") text = row.header ?? "@@";
      else if (row.kind === "add") text = `+${row.newText ?? ""}`;
      else if (row.kind === "del") text = `-${row.oldText ?? ""}`;
      else if (row.kind === "change") text = `~${row.newText ?? row.oldText ?? ""}`;
      else text = ` ${row.newText ?? row.oldText ?? ""}`;
      lines.push(padRight(text, opts.width));
    }
  }
  while (lines.length < opts.height) {
    lines.push(" ".repeat(opts.width));
  }
  return lines;
}

export class DiffViewerComponent implements Component {
  capturesViewportInput = true;

  snapshot: RepoDiffSnapshot;
  mode: PanelMode;
  layout: ViewLayout;
  private _focused: boolean;
  paneFocus: PaneFocus;
  selectedFileIndex: number;
  diffScrollTop: number;
  sidebarScrollTop: number;
  sidebarHiddenByUser: boolean;

  private lastWidth: number;
  private lastDiffWidth: number;
  private fixedHeight: number | undefined;
  private sidebarWidth: number;
  private theme: DiffTheme | undefined;
  private tui: DiffViewerOptions["tui"];
  private getFileDiff: ((file: ChangedFile) => FileDiff | undefined) | undefined;
  private renderDiffPaneFn: (diff: FileDiff | undefined, opts: RenderDiffPaneOptions) => string[];
  private renderFileSidebarFn: (files: ChangedFile[], opts: RenderFileSidebarOptions) => string[];
  private onClose: (() => void) | undefined;
  private onHide: (() => void) | undefined;
  private onUnfocus: (() => void) | undefined;
  private onToggleMode: ((mode: PanelMode) => void) | undefined;
  private splitWidthPercent: number;
  private draggingBorder = false;
  private onResizeSplit: ((percent: number) => void) | undefined;
  private onRefresh: (() => void) | undefined;
  private onSelectFile: ((file: ChangedFile, index: number) => void) | undefined;
  private cachedLines: string[] | undefined;
  private cachedWidth: number | undefined;
  private cachedHeight: number | undefined;

  constructor(options: DiffViewerOptions) {
    this.snapshot = options.snapshot;
    this.mode = options.mode ?? "split";
    this.layout = options.layout ?? "auto";
    this._focused = options.focused ?? true;
    this.paneFocus = "sidebar";
    this.selectedFileIndex = 0;
    this.diffScrollTop = 0;
    this.sidebarScrollTop = 0;
    this.sidebarHiddenByUser = false;

    this.lastWidth = options.tui?.terminal?.columns ?? 100;
    this.lastDiffWidth = this.lastWidth;
    this.fixedHeight = options.height;
    this.sidebarWidth = options.sidebarWidth ?? DEFAULT_SIDEBAR_WIDTH;
    this.theme = options.theme;
    this.tui = options.tui;
    this.getFileDiff = options.getFileDiff;
    this.renderDiffPaneFn = options.renderDiffPane ?? defaultRenderDiffPane;
    this.renderFileSidebarFn = options.renderFileSidebar ?? defaultRenderSidebar;
    this.onClose = options.onClose;
    this.onHide = options.onHide;
    this.onUnfocus = options.onUnfocus;
    this.onToggleMode = options.onToggleMode;
    this.splitWidthPercent = clampSplitWidth(options.splitWidthPercent ?? 50);
    this.onResizeSplit = options.onResizeSplit;
    this.onRefresh = options.onRefresh;
    this.onSelectFile = options.onSelectFile;
    this.cachedLines = undefined;
    this.cachedWidth = undefined;
    this.cachedHeight = undefined;
  }

  get focused(): boolean {
    return this._focused;
  }

  set focused(value: boolean) {
    if (this._focused === value) return;
    this._focused = value;
    this.redraw();
  }

  updateSnapshot(snapshot: RepoDiffSnapshot): void {
    this.snapshot = snapshot;
    if (snapshot.files.length === 0) {
      this.selectedFileIndex = 0;
      this.sidebarScrollTop = 0;
      this.diffScrollTop = 0;
    } else if (this.selectedFileIndex >= snapshot.files.length) {
      this.selectedFileIndex = snapshot.files.length - 1;
      this.diffScrollTop = 0;
    }
    this.clampSidebarScroll();
    this.clampDiffScroll();
    this.redraw();
  }

  setMode(mode: PanelMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    this.redraw();
  }

  setFocused(focused: boolean): void {
    this.focused = focused;
  }

  invalidate(): void {
    this.cachedLines = undefined;
    this.cachedWidth = undefined;
    this.cachedHeight = undefined;
  }

  private redraw(): void {
    this.invalidate();
    this.requestRender();
  }

  isSidebarVisible(width: number = this.lastWidth): boolean {
    if (this.sidebarHiddenByUser) return false;
    return width >= SIDEBAR_AUTO_HIDE_WIDTH;
  }

  private getEffectiveSidebarWidth(width: number): number {
    if (!this.isSidebarVisible(width)) return 0;
    return Math.min(this.sidebarWidth, Math.max(16, Math.floor(width * 0.35)));
  }

  private getBodyHeight(): number {
    if (this.fixedHeight !== undefined) {
      return Math.max(1, this.fixedHeight - 2);
    }
    const termRows = this.tui?.terminal?.rows ?? DEFAULT_HEIGHT;
    const available = this.mode === "split"
      ? Math.max(3, termRows - 6)
      : Math.max(3, Math.floor(termRows * 0.94));
    // Reserve 1 header line and 1 footer/help line
    return Math.max(1, available - 2);
  }

  private getCurrentFile(): ChangedFile | undefined {
    return this.snapshot.files[this.selectedFileIndex];
  }

  private getCurrentDiff(): FileDiff | undefined {
    const file = this.getCurrentFile();
    if (!file || !this.getFileDiff) return undefined;
    return this.getFileDiff(file);
  }

  private clampSidebarScroll(): void {
    const bodyHeight = this.getBodyHeight();
    const maxScroll = Math.max(0, this.snapshot.files.length - bodyHeight);
    if (this.selectedFileIndex < this.sidebarScrollTop) {
      this.sidebarScrollTop = this.selectedFileIndex;
    } else if (this.selectedFileIndex >= this.sidebarScrollTop + bodyHeight) {
      this.sidebarScrollTop = this.selectedFileIndex - bodyHeight + 1;
    }
    this.sidebarScrollTop = Math.max(0, Math.min(this.sidebarScrollTop, maxScroll));
  }

  private isSplitLayout(): boolean {
    return this.layout === "split" || (this.layout === "auto" && this.lastDiffWidth >= 88);
  }

  private linesForRow(row: DiffRow): number {
    if (this.isSplitLayout()) return 1;
    return row.kind === "change" && row.oldText !== undefined && row.newText !== undefined ? 2 : 1;
  }

  private rowIndexToLine(diff: FileDiff, rowIndex: number): number {
    let line = 0;
    for (let i = 0; i < rowIndex && i < diff.rows.length; i++) {
      line += this.linesForRow(diff.rows[i]);
    }
    return line;
  }

  private getDiffLineCount(diff: FileDiff | undefined): number {
    if (!diff) return 0;
    let count = 0;
    for (const row of diff.rows) count += this.linesForRow(row);
    return count;
  }

  private clampDiffScroll(): void {
    const diff = this.getCurrentDiff();
    const rowCount = this.getDiffLineCount(diff);
    const bodyHeight = this.getBodyHeight();
    const maxScroll = Math.max(0, rowCount - bodyHeight);
    this.diffScrollTop = Math.max(0, Math.min(this.diffScrollTop, maxScroll));
  }

  private selectFile(index: number): void {
    const count = this.snapshot.files.length;
    if (count === 0) return;
    const clamped = Math.max(0, Math.min(index, count - 1));
    if (clamped === this.selectedFileIndex) return;
    this.selectedFileIndex = clamped;
    this.diffScrollTop = 0;
    this.clampSidebarScroll();
    const file = this.snapshot.files[clamped];
    if (file) this.onSelectFile?.(file, clamped);
    this.redraw();
  }

  private scrollDiff(delta: number): void {
    this.diffScrollTop += delta;
    this.clampDiffScroll();
    this.redraw();
  }

  private jumpToHunk(direction: 1 | -1): void {
    const diff = this.getCurrentDiff();
    if (!diff || diff.hunkRowIndices.length === 0) return;
    const current = this.diffScrollTop;
    const hunkLines = diff.hunkRowIndices.map((idx) => this.rowIndexToLine(diff, idx));
    let target: number | undefined;
    if (direction === 1) {
      target = hunkLines.find((line) => line > current);
    } else {
      for (const line of hunkLines) {
        if (line < current) target = line;
      }
    }
    if (target !== undefined) {
      this.diffScrollTop = target;
      this.clampDiffScroll();
      this.redraw();
    }
  }

  private resizeSplit(nextPercent: number): void {
    const clamped = clampSplitWidth(nextPercent);
    if (clamped === this.splitWidthPercent) return;
    this.splitWidthPercent = clamped;
    this.onResizeSplit?.(clamped);
    this.redraw();
  }

  private cycleLayout(): void {
    const idx = LAYOUT_ORDER.indexOf(this.layout);
    this.layout = LAYOUT_ORDER[(idx + 1) % LAYOUT_ORDER.length];
    this.redraw();
  }

  private requestRender(): void {
    this.tui?.requestRender?.();
  }

  handleInput(data: string): void {
    // Quit / close
    if (data === "q") {
      this.onClose?.();
      return;
    }

    // Escape: unfocus in split mode, close in full mode
    if (matchesKey(data, Key.escape) || data === "\x1b") {
      if (this.mode === "split") {
        this.focused = false;
        this.onUnfocus?.();
      } else {
        this.onClose?.();
      }
      this.invalidate();
      this.requestRender();
      return;
    }

    // Hide / peek (preserve scroll & selection state)
    if (data === "h") {
      this.focused = false;
      this.onHide?.();
      this.invalidate();
      this.requestRender();
      return;
    }

    // Mode toggle (split <-> full)
    if (data === "f") {
      const nextMode: PanelMode = this.mode === "split" ? "full" : "split";
      this.mode = nextMode;
      this.onToggleMode?.(nextMode);
      this.invalidate();
      this.requestRender();
      return;
    }

    // Refresh
    if (data === "r") {
      this.onRefresh?.();
      return;
    }

    // Layout toggle: auto -> split -> unified -> auto
    if (data === "v") {
      this.cycleLayout();
      return;
    }

    // Sidebar toggle
    if (data === "b") {
      this.sidebarHiddenByUser = !this.sidebarHiddenByUser;
      if (!this.isSidebarVisible(this.lastWidth)) {
        this.paneFocus = "diff";
      }
      this.invalidate();
      this.requestRender();
      return;
    }

    // Split panel resize: > widens, < narrows
    if (this.mode === "split" && (data === ">" || data === "<")) {
      this.resizeSplit(this.splitWidthPercent + (data === ">" ? 5 : -5));
      return;
    }

    // Switch pane focus
    if (matchesKey(data, Key.tab) || data === "\t") {
      if (this.isSidebarVisible(this.lastWidth)) {
        this.paneFocus = this.paneFocus === "sidebar" ? "diff" : "sidebar";
        this.invalidate();
        this.requestRender();
      }
      return;
    }

    // File nav anywhere: n / p
    if (data === "n") {
      this.selectFile(this.selectedFileIndex + 1);
      return;
    }
    if (data === "p") {
      this.selectFile(this.selectedFileIndex - 1);
      return;
    }

    // Hunk navigation: ] next, [ prev
    if (data === "]") {
      this.jumpToHunk(1);
      return;
    }
    if (data === "[") {
      this.jumpToHunk(-1);
      return;
    }

    // Diff jump top / bottom
    if (data === "g") {
      this.diffScrollTop = 0;
      this.invalidate();
      this.requestRender();
      return;
    }
    if (data === "G") {
      const rowCount = this.getDiffLineCount(this.getCurrentDiff());
      this.diffScrollTop = Math.max(0, rowCount - this.getBodyHeight());
      this.redraw();
      return;
    }

    // Page Up / Page Down and half-page (Ctrl+U / Ctrl+D) scroll diff
    if (matchesKey(data, Key.pageUp) || data === "\x1b[5~") {
      this.scrollDiff(-this.getBodyHeight());
      return;
    }
    if (matchesKey(data, Key.pageDown) || data === "\x1b[6~") {
      this.scrollDiff(this.getBodyHeight());
      return;
    }
    if (matchesKey(data, Key.ctrl("u"))) {
      this.scrollDiff(-Math.max(1, Math.floor(this.getBodyHeight() / 2)));
      return;
    }
    if (matchesKey(data, Key.ctrl("d"))) {
      this.scrollDiff(Math.max(1, Math.floor(this.getBodyHeight() / 2)));
      return;
    }

    // Up / Down arrows and j / k
    const isDown = data === "j" || matchesKey(data, Key.down) || data === "\x1b[B";
    const isUp = data === "k" || matchesKey(data, Key.up) || data === "\x1b[A";

    if (isDown || isUp) {
      const delta = isDown ? 1 : -1;
      if (this.paneFocus === "sidebar" && this.isSidebarVisible(this.lastWidth)) {
        this.selectFile(this.selectedFileIndex + delta);
      } else {
        this.scrollDiff(delta);
      }
    }
  }

  private getLayoutWidths(width: number = this.lastWidth) {
    const safeWidth = Math.max(10, width);
    const useLeftBorder = this.mode === "split" && safeWidth > 2;
    const innerWidth = useLeftBorder ? safeWidth - 1 : safeWidth;
    const sidebarWidth = this.getEffectiveSidebarWidth(safeWidth) > 0
      ? Math.min(this.getEffectiveSidebarWidth(innerWidth), Math.max(0, innerWidth - 1))
      : 0;
    const separator = sidebarWidth > 0 ? " │ " : "";
    const sepWidth = visibleWidth(separator);
    const diffWidth = Math.max(1, innerWidth - sidebarWidth - sepWidth);
    return { safeWidth, useLeftBorder, innerWidth, sidebarWidth, separator, diffWidth };
  }

  handleMouse(event: DiffMouseEvent): TuiMouseEventResult | undefined {
    const x = event.x ?? event.col ?? 0;
    const y = event.y ?? event.row ?? 0;
    const kind = event.type ?? event.action ?? "";
    const { useLeftBorder, sidebarWidth } = this.getLayoutWidths();
    const border = useLeftBorder ? 1 : 0;
    const bodyHeight = this.getBodyHeight();
    // Rendered line: [leftBorder] [sidebar content] [" │ " divider] [diff content]
    const inBody = y >= 1 && y <= bodyHeight;
    const inSidebar = sidebarWidth > 0 && x > border && x <= border + sidebarWidth;
    const inDivider = sidebarWidth > 0 && x > border + sidebarWidth && x <= border + sidebarWidth + 3;

    // Wheel scroll
    const isWheel =
      kind === "wheel" ||
      kind === "scroll" ||
      event.button === "wheelUp" ||
      event.button === "wheelDown" ||
      event.direction !== undefined;

    if (isWheel) {
      if (!inBody) return undefined;
      let delta = event.wheelDelta ?? event.delta ?? 0;
      if (delta === 0) {
        if (event.button === "wheelUp" || event.direction === "up") delta = -WHEEL_SCROLL_STEP;
        else if (event.button === "wheelDown" || event.direction === "down") delta = WHEEL_SCROLL_STEP;
      }
      if (delta !== 0) {
        if (inSidebar) {
          this.selectFile(this.selectedFileIndex + (delta > 0 ? 1 : -1));
        } else if (!inDivider && x > border) {
          this.scrollDiff(delta);
        }
      }
      return { handled: true, render: true };
    }

    // Dragging left border to resize split panel
    if (kind === "drag" && this.draggingBorder) {
      const termCols = this.tui?.terminal?.columns ?? 0;
      if (termCols > 0 && typeof event.screenX === "number") {
        const nextPercent = Math.round(((termCols - event.screenX) / termCols) * 100);
        this.resizeSplit(nextPercent);
      }
      return { handled: true, capture: true, render: true };
    }

    if (kind === "release" && this.draggingBorder) {
      this.draggingBorder = false;
      this.invalidate();
      this.requestRender();
      return { handled: true, render: true };
    }

    // Click: start border drag or switch pane and/or select file
    const isClick = kind === "press" || kind === "click" || kind === "down";
    if (!isClick) return undefined;
    if (event.button !== undefined && event.button !== "left" && event.button !== 0) return undefined;

    if (kind === "press" && useLeftBorder && x === 0) {
      this.draggingBorder = true;
      this.invalidate();
      this.requestRender();
      return { handled: true, capture: true, render: true };
    }

    if (!inBody) return undefined;
    this.focused = true;
    if (inSidebar) {
      this.paneFocus = "sidebar";
      // Row 0 is the header
      const bodyRow = y - 1;
      const targetIndex = this.sidebarScrollTop + bodyRow;
      if (targetIndex >= 0 && targetIndex < this.snapshot.files.length) {
        this.selectFile(targetIndex);
      }
    } else if (x > border) {
      this.paneFocus = "diff";
    }
    this.invalidate();
    this.requestRender();
    return { handled: true, focus: true, render: true };
  }

  private renderHeader(width: number): string {
    const branch = this.snapshot.branch ? `(${sanitizePath(this.snapshot.branch)})` : "";
    const count = this.snapshot.files.length;
    const stats = `+${this.snapshot.totalAdditions} -${this.snapshot.totalDeletions}`;
    const current = this.getCurrentFile();
    const fileLabel = current ? ` · ${sanitizePath(current.path)}` : "";
    const right = ` ${this.layout} | ${this.mode} `;
    const left = ` diff-view ${branch} ${count} file${count === 1 ? "" : "s"} ${stats}${fileLabel}`;
    const availLeft = Math.max(0, width - visibleWidth(right));
    const header = padRight(left, availLeft) + right;
    return padRight(this.theme?.bold ? this.theme.bold(header) : header, width);
  }

  private renderFooter(width: number): string {
    const focusLabel = this.focused ? (this.paneFocus === "sidebar" ? "files" : "diff") : "unfocused";
    const resizeHint = this.mode === "split" ? "  </>:size" : "";
    const hints = `[${focusLabel}] Tab:pane  j/k:move  n/p:file  [/]:hunk  v:layout  b:sidebar  f:mode${resizeHint}  h:hide  r:refresh  q:close`;
    const line = padRight(hints, width);
    return this.theme?.fg ? this.theme.fg("muted", line) : line;
  }

  render(width: number): string[] {
    const bodyHeight = this.getBodyHeight();
    const { safeWidth, useLeftBorder, innerWidth, sidebarWidth, separator, diffWidth } = this.getLayoutWidths(width);
    this.lastWidth = safeWidth;
    this.lastDiffWidth = diffWidth;

    if (this.cachedLines && this.cachedWidth === safeWidth && this.cachedHeight === bodyHeight) {
      return this.cachedLines;
    }

    const borderGlyph = this.draggingBorder ? "┃" : "│";
    const borderColor = this.draggingBorder ? "accent" : "border";
    const leftBorder = useLeftBorder
      ? (this.theme?.fg ? this.theme.fg(borderColor, borderGlyph) : borderGlyph)
      : "";

    const diff = this.getCurrentDiff();
    const diffLines = this.renderDiffPaneFn(diff, {
      width: diffWidth,
      height: bodyHeight,
      scrollTop: this.diffScrollTop,
      layout: this.layout,
      theme: this.theme,
    });

    const rawLines: string[] = [this.renderHeader(innerWidth)];

    if (sidebarWidth > 0) {
      const sidebarLines = this.renderFileSidebarFn(this.snapshot.files, {
        width: sidebarWidth,
        height: bodyHeight,
        selectedIndex: this.selectedFileIndex,
        scrollTop: this.sidebarScrollTop,
        focused: this.focused && this.paneFocus === "sidebar",
        theme: this.theme,
      });

      for (let i = 0; i < bodyHeight; i++) {
        const left = padRight(sidebarLines[i] ?? "", sidebarWidth);
        const right = padRight(diffLines[i] ?? "", diffWidth);
        rawLines.push(`${left}${separator}${right}`);
      }
    } else {
      for (let i = 0; i < bodyHeight; i++) {
        rawLines.push(padRight(diffLines[i] ?? "", diffWidth));
      }
    }

    rawLines.push(this.renderFooter(innerWidth));
    const lines = useLeftBorder ? rawLines.map((line) => `${leftBorder}${line}`) : rawLines;

    this.cachedLines = lines;
    this.cachedWidth = safeWidth;
    this.cachedHeight = bodyHeight;
    return lines;
  }
}
