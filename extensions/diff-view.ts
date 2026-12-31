import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  getKeybindings,
  truncateToWidth,
  visibleWidth,
  type OverlayHandle,
  type OverlayOptions,
} from "@earendil-works/pi-tui";
import type { FileDiff, PanelMode, RepoDiffSnapshot } from "../lib/diff-view/types.ts";

export const DEFAULT_HOTKEY = "alt+g";
const STATUS_KEY = "diff-view";
const REFRESH_DEBOUNCE_MS = 150;
const REFRESH_TOOLS = new Set(["edit", "write", "bash"]);

export interface DiffViewDeps {
  getRepoSnapshot?: (cwd: string) => Promise<RepoDiffSnapshot>;
  getFileDiff?: (cwd: string, file: RepoDiffSnapshot["files"][number]) => Promise<FileDiff>;
  DiffViewerComponent?: new (options: any) => any;
  renderDiffPane?: (...args: any[]) => string[];
  renderFileSidebar?: (...args: any[]) => string[];
}

export function formatStatus(snapshot: RepoDiffSnapshot): string | undefined {
  if (!snapshot.isGitRepo || snapshot.files.length === 0) {
    return undefined;
  }
  const count = snapshot.files.length;
  return `diff: ${count} +${snapshot.totalAdditions} -${snapshot.totalDeletions}`;
}

export function getOverlayOptions(mode: PanelMode, splitWidthPercent = 50): OverlayOptions {
  if (mode === "full") {
    return {
      anchor: "center",
      width: "96%",
      maxHeight: "94%",
      nonCapturing: false,
    };
  }
  const clamped = Math.max(30, Math.min(85, Math.round(splitWidthPercent)));
  return {
    anchor: "top-right",
    width: `${clamped}%`,
    maxHeight: "100%",
    margin: { top: 0, right: 0, bottom: 6, left: 0 },
    nonCapturing: true,
    visible: (w: number) => w >= 80,
  };
}

function isHotkeyTaken(hotkey: string): boolean {
  try {
    const kb = getKeybindings();
    if (!kb || typeof kb.getResolvedBindings !== "function") return false;
    const resolved = kb.getResolvedBindings();
    const target = hotkey.toLowerCase();
    for (const value of Object.values(resolved)) {
      if (Array.isArray(value)) {
        if (value.some((k) => String(k).toLowerCase() === target)) return true;
      } else if (typeof value === "string" && value.toLowerCase() === target) {
        return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

async function resolveDeps(deps: DiffViewDeps) {
  let getRepoSnapshot = deps.getRepoSnapshot;
  let getFileDiff = deps.getFileDiff;
  let DiffViewerComponent = deps.DiffViewerComponent;
  let renderDiffPane = deps.renderDiffPane;
  let renderFileSidebar = deps.renderFileSidebar;

  if (!getRepoSnapshot || !getFileDiff) {
    const git = await import("../lib/diff-view/git.ts");
    getRepoSnapshot ??= git.getRepoSnapshot;
    getFileDiff ??= git.getFileDiff;
  }
  if (!DiffViewerComponent) {
    const ui = await import("../lib/diff-view/ui.ts");
    DiffViewerComponent = ui.DiffViewerComponent;
  }
  if (!renderDiffPane || !renderFileSidebar) {
    const render = await import("../lib/diff-view/render.ts");
    renderDiffPane ??= render.renderDiffPane;
    renderFileSidebar ??= render.renderFileSidebar;
  }

  return {
    getRepoSnapshot,
    getFileDiff,
    DiffViewerComponent,
    renderDiffPane,
    renderFileSidebar,
  };
}

export function createDiffViewExtension(deps: DiffViewDeps = {}) {
  return function diffViewExtension(pi: ExtensionAPI) {
    let activeViewer: any = undefined;
    let activeMode: PanelMode | undefined = undefined;
    let activeClearCache: (() => void) | undefined = undefined;
    let splitWidthPercent = 50;
    let activeHandle: OverlayHandle | undefined = undefined;
    let activeDone: ((value: unknown) => void) | undefined = undefined;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined = undefined;
    let lastCtx: ExtensionContext | undefined = undefined;
    let lastSnapshot: RepoDiffSnapshot | undefined = undefined;
    let closed = false;

    function clearTimer() {
      if (refreshTimer !== undefined) {
        clearTimeout(refreshTimer);
        refreshTimer = undefined;
      }
    }

    function closeViewer() {
      const done = activeDone;
      const handle = activeHandle;
      activeViewer = undefined;
      activeMode = undefined;
      activeClearCache = undefined;
      activeHandle = undefined;
      activeDone = undefined;
      if (handle && typeof handle.hide === "function") {
        handle.hide();
      }
      if (done) {
        done(undefined);
      }
    }

    function updateBadge(ctx: ExtensionContext, snapshot: RepoDiffSnapshot | undefined) {
      const statusText = snapshot ? formatStatus(snapshot) : undefined;
      if (typeof ctx.ui.setWidget === "function") {
        ctx.ui.setStatus(STATUS_KEY, undefined);
        if (!snapshot || !statusText) {
          ctx.ui.setWidget(STATUS_KEY, undefined, { placement: "aboveEditor" });
          return;
        }
        const count = snapshot.files.length;
        const additions = snapshot.totalAdditions;
        const deletions = snapshot.totalDeletions;
        ctx.ui.setWidget(
          STATUS_KEY,
          (_tui, theme) => ({
            invalidate() {},
            render(width: number) {
              const fg = (token: string, text: string) =>
                typeof theme?.fg === "function" ? theme.fg(token as any, text) : text;
              const hidden = activeHandle?.isHidden?.() === true;
              const badge =
                fg("muted", `diff: ${count} `) +
                fg("success", `+${additions}`) +
                " " +
                fg("error", `-${deletions}`) +
                fg("dim", hidden ? ` (${DEFAULT_HOTKEY} hidden)` : ` (${DEFAULT_HOTKEY})`);
              const safeWidth = Math.max(0, width);
              if (visibleWidth(badge) > safeWidth) {
                return [truncateToWidth(badge, safeWidth)];
              }
              return [" ".repeat(safeWidth - visibleWidth(badge)) + badge];
            },
          }),
          { placement: "aboveEditor" },
        );
        return;
      }
      ctx.ui.setStatus(STATUS_KEY, statusText);
    }

    async function refreshNow(ctx: ExtensionContext) {
      lastCtx = ctx;
      const cwd = ctx.cwd ?? process.cwd();
      let getRepoSnapshot = deps.getRepoSnapshot;
      if (!getRepoSnapshot) {
        const git = await import("../lib/diff-view/git.ts");
        getRepoSnapshot = git.getRepoSnapshot;
      }
      const snapshot = await getRepoSnapshot(cwd);
      if (closed) return;
      lastSnapshot = snapshot;
      updateBadge(ctx, snapshot);
      activeClearCache?.();
      if (activeViewer && typeof activeViewer.setSnapshot === "function") {
        activeViewer.setSnapshot(snapshot);
      } else if (activeViewer && typeof activeViewer.updateSnapshot === "function") {
        activeViewer.updateSnapshot(snapshot);
      }
    }

    function scheduleRefresh(ctx: ExtensionContext) {
      lastCtx = ctx;
      clearTimer();
      refreshTimer = setTimeout(() => {
        refreshTimer = undefined;
        void refreshNow(ctx);
      }, REFRESH_DEBOUNCE_MS);
    }

    async function openViewer(ctx: ExtensionContext, mode: PanelMode) {
      if (ctx.mode !== "tui") {
        ctx.ui.notify("/diff needs pi's interactive terminal UI.", "warning");
        return;
      }

      lastCtx = ctx;
      const resolved = await resolveDeps(deps);
      const cwd = ctx.cwd ?? process.cwd();
      const snapshot = await resolved.getRepoSnapshot(cwd);
      lastSnapshot = snapshot;
      updateBadge(ctx, snapshot);

      if (!snapshot.isGitRepo) {
        ctx.ui.notify("Not inside a git repository.", "info");
        return;
      }

      if (activeViewer) {
        if (activeMode === mode) {
          closeViewer();
          return;
        }
        closeViewer();
      }

      activeMode = mode;
      const liveOverlayOptions: OverlayOptions = getOverlayOptions(mode, splitWidthPercent);
      const syncOverlayOptions = () => {
        const next = getOverlayOptions(activeMode ?? mode, splitWidthPercent);
        for (const key of Object.keys(liveOverlayOptions)) {
          delete (liveOverlayOptions as Record<string, unknown>)[key];
        }
        Object.assign(liveOverlayOptions, next);
      };
      const diffCache = new Map<string, FileDiff>();
      const loadingDiffs = new Set<string>();
      activeClearCache = () => {
        diffCache.clear();
        loadingDiffs.clear();
      };
      const getCacheKey = (file: RepoDiffSnapshot["files"][number]) =>
        `${file.status}:${file.oldPath ?? ""}:${file.path}:${file.staged ? 1 : 0}:${file.unstaged ? 1 : 0}`;

      void ctx.ui.custom(
        (tui: any, theme: any, keybindings: any, done: (value: unknown) => void) => {
          activeDone = done;
          const finish = () => {
            if (activeDone === done) {
              activeViewer = undefined;
              activeMode = undefined;
              activeClearCache = undefined;
              activeHandle = undefined;
              activeDone = undefined;
            }
            done(undefined);
          };

          const renderDiffAdapter = (diff: FileDiff | undefined, opts: any): string[] => {
            if (!diff) {
              return ["".padEnd(Math.max(0, opts.width))];
            }
            const allLines = resolved.renderDiffPane(diff, {
              width: opts.width,
              layout: opts.layout,
              theme: opts.theme ?? theme,
            });
            return allLines.slice(opts.scrollTop, opts.scrollTop + opts.height);
          };

          const renderSidebarAdapter = (files: RepoDiffSnapshot["files"], opts: any): string[] => {
            return resolved.renderFileSidebar(
              files,
              opts.selectedIndex,
              opts.width,
              opts.height,
              opts.scrollTop,
              opts.theme ?? theme,
            );
          };

          const viewer = new resolved.DiffViewerComponent({
            cwd,
            mode,
            splitWidthPercent,
            focused: mode === "full",
            snapshot,
            tui,
            theme,
            keybindings,
            getFileDiff: (file: RepoDiffSnapshot["files"][number]) => {
              const key = getCacheKey(file);
              const cached = diffCache.get(key);
              if (cached) return cached;
              if (!loadingDiffs.has(key)) {
                loadingDiffs.add(key);
                void Promise.resolve(resolved.getFileDiff(cwd, file))
                  .then((loaded) => {
                    diffCache.set(key, loaded);
                    loadingDiffs.delete(key);
                    if (activeViewer && typeof activeViewer.invalidate === "function") {
                      activeViewer.invalidate();
                    }
                    if (tui && typeof tui.requestRender === "function") {
                      tui.requestRender();
                    }
                  })
                  .catch(() => {
                    loadingDiffs.delete(key);
                  });
              }
              return undefined;
            },
            renderDiffPane: renderDiffAdapter,
            renderFileSidebar: renderSidebarAdapter,
            onClose: finish,
            done: finish,
            onHide() {
              if (activeHandle && typeof activeHandle.setHidden === "function") {
                activeHandle.unfocus?.();
                activeHandle.setHidden(true);
              }
              activeViewer?.setFocused?.(false);
              if (lastCtx) updateBadge(lastCtx, lastSnapshot);
            },
            onUnfocus() {
              if (activeHandle && typeof activeHandle.unfocus === "function") {
                activeHandle.unfocus();
              }
              activeViewer?.setFocused?.(false);
            },
            onToggleMode(nextMode: PanelMode) {
              activeMode = nextMode;
              syncOverlayOptions();
              if (activeHandle && typeof activeHandle.focus === "function") {
                activeHandle.focus();
              }
              activeViewer?.setFocused?.(true);
              tui?.requestRender?.();
            },
            onModeChange(nextMode: PanelMode) {
              activeMode = nextMode;
              syncOverlayOptions();
            },
            onResizeSplit(nextPercent: number) {
              splitWidthPercent = Math.max(30, Math.min(85, Math.round(nextPercent)));
              syncOverlayOptions();
              tui?.requestRender?.();
            },
            onRefresh: () => {
              diffCache.clear();
              void refreshNow(ctx);
            },
          });
          activeViewer = viewer;
          return viewer;
        },
        {
          overlay: true,
          overlayOptions: () => liveOverlayOptions,
          onHandle(handle: OverlayHandle) {
            activeHandle = handle;
          },
        },
      ).catch(() => {});
    }

    async function handleCommand(rawArgs: string, ctx: ExtensionContext) {
      const arg = (rawArgs ?? "").trim().toLowerCase();
      if (arg === "close") {
        closeViewer();
        return;
      }
      if (arg === "hide") {
        if (activeViewer && activeHandle && typeof activeHandle.setHidden === "function") {
          activeHandle.unfocus?.();
          activeHandle.setHidden(true);
          activeViewer.setFocused?.(false);
          updateBadge(ctx, lastSnapshot);
        }
        return;
      }
      if (arg === "split") {
        if (activeViewer && activeMode === "split" && activeHandle?.isHidden?.()) {
          activeHandle.setHidden(false);
          activeHandle.focus?.();
          activeViewer.setFocused?.(true);
          updateBadge(ctx, lastSnapshot);
          return;
        }
        await openViewer(ctx, "split");
        return;
      }
      if (arg === "full") {
        await openViewer(ctx, "full");
        return;
      }
      if (arg === "focus") {
        if (activeViewer) {
          if (activeHandle?.isHidden?.()) {
            activeHandle.setHidden(false);
          }
          activeHandle?.focus?.();
          activeViewer.setFocused?.(true);
          updateBadge(ctx, lastSnapshot);
        } else {
          await openViewer(ctx, "split");
        }
        return;
      }
      if (arg === "") {
        if (activeViewer) {
          if (activeHandle?.isHidden?.()) {
            activeHandle.setHidden(false);
            activeHandle.focus?.();
            activeViewer.setFocused?.(true);
            updateBadge(ctx, lastSnapshot);
          } else if (activeMode === "split" && activeHandle && typeof activeHandle.isFocused === "function" && !activeHandle.isFocused()) {
            activeHandle.focus?.();
            activeViewer.setFocused?.(true);
          } else {
            closeViewer();
          }
        } else {
          await openViewer(ctx, "split");
        }
        return;
      }
      ctx.ui.notify("Usage: /diff [split|full|focus|hide|close]", "warning");
    }

    pi.registerCommand("diff", {
      description: "Open or toggle the native in-TUI git diff viewer",
      handler: handleCommand,
    });

    if (!isHotkeyTaken(DEFAULT_HOTKEY)) {
      pi.registerShortcut(DEFAULT_HOTKEY, {
        description: "Toggle diff viewer",
        handler: async (ctx: ExtensionContext) => {
          if (activeViewer) {
            if (activeHandle?.isHidden?.()) {
              activeHandle.setHidden(false);
              activeHandle.focus?.();
              activeViewer.setFocused?.(true);
              updateBadge(ctx, lastSnapshot);
            } else if (activeMode === "split" && activeHandle && typeof activeHandle.isFocused === "function") {
              if (!activeHandle.isFocused()) {
                activeHandle.focus?.();
                activeViewer.setFocused?.(true);
              } else {
                activeHandle.unfocus?.();
                activeViewer.setFocused?.(false);
              }
            } else {
              closeViewer();
            }
          } else {
            await openViewer(ctx, "split");
          }
        },
      });
    }

    pi.on("session_start", async (_event: unknown, ctx: ExtensionContext) => {
      closed = false;
      scheduleRefresh(ctx);
    });

    pi.on("tool_result", async (event: any, ctx: ExtensionContext) => {
      const toolName = event?.toolName;
      if (typeof toolName === "string" && REFRESH_TOOLS.has(toolName)) {
        scheduleRefresh(ctx);
      }
    });

    pi.on("turn_end", async (_event: unknown, ctx: ExtensionContext) => {
      scheduleRefresh(ctx);
    });

    pi.on("session_shutdown", async () => {
      closed = true;
      clearTimer();
      closeViewer();
      if (lastCtx) {
        lastSnapshot = undefined;
        updateBadge(lastCtx, undefined);
      }
    });
  };
}

export default function (pi: ExtensionAPI) {
  return createDiffViewExtension()(pi);
}
