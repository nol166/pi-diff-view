import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import "./helpers/pi-resolve.mjs";

import { existsSync } from "node:fs";
const localKb = join(process.cwd(), "node_modules/@earendil-works/pi-coding-agent/dist/core/keybindings.js");
const kbPath = existsSync(localKb) ? localKb : join(homedir(), ".pi/agent/install/releases", readFileSync(join(homedir(), ".pi/agent/install/current-version"), "utf8").trim(), "node_modules/@earendil-works/pi-coding-agent/dist/core/keybindings.js");
const { KeybindingsManager } = await import(pathToFileURL(kbPath).href);
const { setKeybindings } = await import("@earendil-works/pi-tui");
const diffView = await import("../extensions/diff-view.ts");

const { DEFAULT_HOTKEY, formatStatus, getOverlayOptions, createDiffViewExtension } = diffView;

const flush = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

const makeSnapshot = (overrides = {}) => ({
  isGitRepo: true,
  branch: "main",
  files: [
    {
      path: "src/app.ts",
      status: "modified",
      staged: false,
      unstaged: true,
      additions: 10,
      deletions: 3,
      binary: false,
    },
  ],
  totalAdditions: 10,
  totalDeletions: 3,
  ...overrides,
});

function makeHarness(options = {}) {
  const manager = new KeybindingsManager(options.bindings ?? {});
  setKeybindings(manager);

  let snapshot = options.snapshot ?? makeSnapshot();
  const notifications = [];
  const statuses = [];
  const customCalls = [];
  const shortcuts = new Map();
  const commands = new Map();
  const events = new Map();
  const viewers = [];
  const pushedSnapshots = [];
  let hiddenCount = 0;

  class MockViewer {
    constructor(opts) {
      this.opts = opts;
      this.snapshot = opts.snapshot;
      viewers.push(this);
    }
    setSnapshot(next) {
      this.snapshot = next;
      pushedSnapshots.push(next);
    }
    render() {
      return [];
    }
    handleInput() {}
  }

  const pi = {
    registerShortcut(key, reg) {
      shortcuts.set(key, reg);
    },
    registerCommand(name, reg) {
      commands.set(name, reg);
    },
    on(event, handler) {
      events.set(event, handler);
    },
  };

  const ctx = {
    mode: options.mode ?? "tui",
    cwd: options.cwd ?? "/tmp/repo",
    ui: {
      notify(message, type = "info") {
        notifications.push({ message, type });
      },
      setStatus(key, text) {
        statuses.push({ key, text });
      },
      custom(factory, customOptions) {
        let resolve;
        const promise = new Promise((done) => {
          resolve = done;
        });
        const record = { options: customOptions, resolved: false };
        customCalls.push(record);
        const component = factory({}, {}, manager, (value) => {
          record.resolved = true;
          resolve(value);
        });
        record.component = component;
        if (customOptions?.onHandle) {
          let isHidden = false;
          let isFocused = !customOptions.overlayOptions?.()?.nonCapturing;
          customOptions.onHandle({
            hide() {
              hiddenCount++;
            },
            setHidden(value) {
              isHidden = value;
            },
            isHidden() {
              return isHidden;
            },
            focus() {
              isFocused = true;
            },
            unfocus() {
              isFocused = false;
            },
            isFocused() {
              return isFocused;
            },
          });
        }
        return promise;
      },
    },
  };

  const ext = createDiffViewExtension({
    getRepoSnapshot: async () => snapshot,
    getFileDiff: async (_cwd, file) => ({ file, rows: [], hunkRowIndices: [], truncated: false }),
    DiffViewerComponent: MockViewer,
    renderDiffPane: () => [],
    renderFileSidebar: () => [],
  });
  ext(pi);

  return {
    ctx,
    notifications,
    statuses,
    customCalls,
    shortcuts,
    commands,
    events,
    viewers,
    pushedSnapshots,
    get hiddenCount() {
      return hiddenCount;
    },
    setSnapshot(next) {
      snapshot = next;
    },
  };
}

test("DEFAULT_HOTKEY is alt+g", () => {
  assert.equal(DEFAULT_HOTKEY, "alt+g");
});

test("formatStatus handles non-git, clean, and dirty snapshots", () => {
  assert.equal(formatStatus({ isGitRepo: false, files: [], totalAdditions: 0, totalDeletions: 0 }), undefined);
  assert.equal(formatStatus({ isGitRepo: true, files: [], totalAdditions: 0, totalDeletions: 0 }), undefined);
  assert.equal(formatStatus(makeSnapshot({ totalAdditions: 12, totalDeletions: 4 })), "diff: 1 +12 -4");
});

test("getOverlayOptions returns expected split and full overlay configs", () => {
  const split = getOverlayOptions("split");
  assert.equal(split.anchor, "top-right");
  assert.equal(split.width, "50%");
  assert.equal(split.maxHeight, "100%");
  assert.deepEqual(split.margin, { top: 0, right: 0, bottom: 6, left: 0 });
  assert.equal(split.nonCapturing, true);
  assert.equal(split.visible(79), false);
  assert.equal(split.visible(80), true);
  assert.equal(getOverlayOptions("split", 65).width, "65%");
  assert.equal(getOverlayOptions("split", 10).width, "30%");
  assert.equal(getOverlayOptions("split", 99).width, "85%");

  const full = getOverlayOptions("full");
  assert.deepEqual(full, {
    anchor: "center",
    width: "96%",
    maxHeight: "94%",
    nonCapturing: false,
  });
});

test("/diff command opens split, switches to full, toggles closed, and handles close/invalid args", async () => {
  const h = makeHarness();
  const cmd = h.commands.get("diff");
  assert.ok(cmd);

  const p1 = cmd.handler("", h.ctx);
  await p1;
  assert.equal(h.customCalls.length, 1);
  assert.equal(h.customCalls[0].resolved, false);
  assert.equal(h.customCalls[0].options.overlay, true);
  assert.equal(h.customCalls[0].options.overlayOptions().anchor, "top-right");

  const p2 = cmd.handler("full", h.ctx);
  await flush();
  await p1;
  assert.equal(h.customCalls.length, 2);
  assert.equal(h.customCalls[1].options.overlayOptions().anchor, "center");

  await cmd.handler("close", h.ctx);
  await p2;
  assert.equal(h.customCalls[1].resolved, true);
  assert.ok(h.hiddenCount >= 2);

  await cmd.handler("bogus", h.ctx);
  assert.deepEqual(h.notifications.at(-1), {
    message: "Usage: /diff [split|full|focus|hide|close]",
    type: "warning",
  });
});

test("hide/peek preserves the open viewer and alt+g unhides it", async () => {
  const h = makeHarness();
  const cmd = h.commands.get("diff");
  const shortcut = h.shortcuts.get("alt+g");
  await cmd.handler("split", h.ctx);
  assert.equal(h.customCalls.length, 1);

  h.viewers[0].opts.onHide();
  assert.equal(h.customCalls[0].resolved, false);

  await shortcut.handler(h.ctx);
  assert.equal(h.customCalls.length, 1);
  assert.equal(h.customCalls[0].resolved, false);

  await cmd.handler("close", h.ctx);
  assert.equal(h.customCalls[0].resolved, true);
});

test("onResizeSplit and onToggleMode mutate the live overlayOptions object in place", async () => {
  const h = makeHarness();
  const cmd = h.commands.get("diff");
  const openPromise = cmd.handler("split", h.ctx);
  await flush();

  const optsRef = h.customCalls[0].options.overlayOptions();
  const viewerOpts = h.viewers[0].opts;
  assert.equal(optsRef.width, "50%");

  viewerOpts.onResizeSplit(65);
  assert.equal(optsRef.width, "65%");
  assert.equal(h.customCalls[0].options.overlayOptions(), optsRef);

  viewerOpts.onToggleMode("full");
  assert.equal(optsRef.anchor, "center");
  assert.equal(optsRef.width, "96%");

  await cmd.handler("close", h.ctx);
  await openPromise;
});

test("alt+g shortcut toggles viewer and skips registration if already bound", async () => {
  const h = makeHarness();
  const shortcut = h.shortcuts.get("alt+g");
  assert.ok(shortcut);

  const openPromise = shortcut.handler(h.ctx);
  await openPromise;
  assert.equal(h.customCalls.length, 1);
  assert.equal(h.customCalls[0].resolved, false);

  await shortcut.handler(h.ctx);
  assert.equal(h.customCalls[0].resolved, false);

  await h.commands.get("diff").handler("close", h.ctx);
  assert.equal(h.customCalls[0].resolved, true);

  const taken = makeHarness({ bindings: { "tui.input.newLine": "alt+g" } });
  assert.equal(taken.shortcuts.has("alt+g"), false);
});

test("non-TUI mode and non-git repo notify without opening overlay", async () => {
  const rpc = makeHarness({ mode: "rpc" });
  await rpc.commands.get("diff").handler("", rpc.ctx);
  assert.equal(rpc.customCalls.length, 0);
  assert.equal(rpc.notifications.at(-1).type, "warning");

  const noGit = makeHarness({
    snapshot: { isGitRepo: false, files: [], totalAdditions: 0, totalDeletions: 0 },
  });
  await noGit.commands.get("diff").handler("", noGit.ctx);
  assert.equal(noGit.customCalls.length, 0);
  assert.equal(noGit.notifications.at(-1).type, "info");
});

test("debounced refresh updates status and pushes snapshots for edit/write/bash/turn_end", async () => {
  const h = makeHarness();
  const openPromise = h.commands.get("diff").handler("", h.ctx);
  await flush();

  const updated = makeSnapshot({ totalAdditions: 42, totalDeletions: 7 });
  h.setSnapshot(updated);

  await h.events.get("tool_result")({ toolName: "read" }, h.ctx);
  await flush(200);
  assert.equal(h.pushedSnapshots.length, 0);

  await h.events.get("tool_result")({ toolName: "edit" }, h.ctx);
  await h.events.get("tool_result")({ toolName: "write" }, h.ctx);
  await h.events.get("tool_result")({ toolName: "bash" }, h.ctx);
  await flush(200);
  assert.equal(h.pushedSnapshots.length, 1);
  assert.deepEqual(h.statuses.at(-1), { key: "diff-view", text: "diff: 1 +42 -7" });

  await h.events.get("session_shutdown")({}, h.ctx);
  await openPromise;
  assert.deepEqual(h.statuses.at(-1), { key: "diff-view", text: undefined });
});

test("powershell tool_result schedules a debounced refresh", async () => {
  const h = makeHarness();
  const openPromise = h.commands.get("diff").handler("", h.ctx);
  await flush();
  const updated = makeSnapshot({ totalAdditions: 55 });
  h.setSnapshot(updated);
  await h.events.get("tool_result")({ toolName: "powershell" }, h.ctx);
  await flush(200);
  assert.equal(h.pushedSnapshots.length, 1);
  assert.equal(h.statuses.at(-1).text, "diff: 1 +55 -3");
  await h.commands.get("diff").handler("close", h.ctx);
  await openPromise;
});

test("/diff close and session_shutdown during in-flight openViewer cancel the open", async () => {
  for (const cancel of ["close", "shutdown"]) {
    let resolveSnapshot;
    const snapshotPromise = new Promise((resolve) => {
      resolveSnapshot = resolve;
    });
    const customs = [];
    const statuses = [];
    const commands = new Map();
    const events = new Map();
    const pi = {
      registerCommand(name, reg) {
        commands.set(name, reg);
      },
      registerShortcut() {},
      on(event, handler) {
        events.set(event, handler);
      },
    };
    const ctx = {
      mode: "tui",
      cwd: "/tmp/repo",
      ui: {
        notify() {},
        setStatus(k, v) {
          statuses.push(v);
        },
        setWidget() {},
        custom(factory, options) {
          const rec = { options };
          factory({}, {}, { getResolvedBindings: () => ({}) }, () => {});
          options.onHandle?.({ hide() {}, isHidden: () => false, isFocused: () => true });
          customs.push(rec);
          return new Promise(() => {});
        },
      },
    };
    createDiffViewExtension({
      getRepoSnapshot: () => snapshotPromise,
      getFileDiff: async (_cwd, file) => ({ file, rows: [], hunkRowIndices: [], truncated: false }),
      DiffViewerComponent: class {
        render() {
          return [];
        }
        invalidate() {}
      },
      renderDiffPane: () => [],
      renderFileSidebar: () => [],
    })(pi);

    const open = commands.get("diff").handler("", ctx);
    await flush(5);
    if (cancel === "close") await commands.get("diff").handler("close", ctx);
    else await events.get("session_shutdown")({}, ctx);
    resolveSnapshot(makeSnapshot());
    await open;
    await flush(10);
    assert.equal(customs.length, 0, `${cancel} should cancel the in-flight open`);
    if (cancel === "shutdown") assert.equal(statuses.at(-1), undefined);
  }
});

test("rapid /diff then /diff full with out-of-order snapshots keeps the latest viewer", async () => {
  let call = 0;
  const customs = [];
  const commands = new Map();
  const pi = {
    registerCommand(name, reg) {
      commands.set(name, reg);
    },
    registerShortcut() {},
    on() {},
  };
  const ctx = {
    mode: "tui",
    cwd: "/tmp/repo",
    ui: {
      notify() {},
      setStatus() {},
      setWidget() {},
      custom(factory, options) {
        const rec = { options, hidden: false };
        factory({}, {}, { getResolvedBindings: () => ({}) }, () => {});
        options.onHandle?.({ hide() { rec.hidden = true; }, isHidden: () => false, isFocused: () => true });
        customs.push(rec);
        return new Promise(() => {});
      },
    },
  };
  createDiffViewExtension({
    getRepoSnapshot: async () => {
      const mine = ++call;
      await flush(mine === 1 ? 60 : 5);
      return makeSnapshot();
    },
    getFileDiff: async (_cwd, file) => ({ file, rows: [], hunkRowIndices: [], truncated: false }),
    DiffViewerComponent: class {
      render() {
        return [];
      }
      invalidate() {}
    },
    renderDiffPane: () => [],
    renderFileSidebar: () => [],
  })(pi);

  const p1 = commands.get("diff").handler("", ctx);
  await flush(10);
  const p2 = commands.get("diff").handler("full", ctx);
  await Promise.all([p1, p2]);
  await flush(80);
  assert.equal(customs.length, 1);
  assert.equal(customs[0].hidden, false);
});

test("stale getFileDiff does not overwrite a fresh cache entry after refresh", async () => {
  let loadNum = 0;
  const file = makeSnapshot().files[0];
  let viewer;
  const commands = new Map();
  const pi = {
    registerCommand(name, reg) {
      commands.set(name, reg);
    },
    registerShortcut() {},
    on() {},
  };
  const ctx = {
    mode: "tui",
    cwd: "/tmp/repo",
    ui: {
      notify() {},
      setStatus() {},
      setWidget() {},
      custom(factory, options) {
        viewer = factory({ requestRender() {} }, {}, {}, () => {});
        options.onHandle?.({ hide() {}, isHidden: () => false, isFocused: () => true });
        return new Promise(() => {});
      },
    },
  };
  createDiffViewExtension({
    getRepoSnapshot: async () => makeSnapshot(),
    getFileDiff: async () => {
      const mine = ++loadNum;
      await flush(mine === 1 ? 80 : 10);
      return { file, rows: [{ kind: "info", header: mine === 1 ? "STALE" : "FRESH" }], hunkRowIndices: [], truncated: false };
    },
    renderDiffPane: () => [],
    renderFileSidebar: () => [],
  })(pi);
  await commands.get("diff").handler("", ctx);
  viewer.getFileDiff(file);
  await flush(10);
  viewer.onRefresh();
  await flush(40);
  assert.equal(viewer.getFileDiff(file)?.rows[0].header, "FRESH");
  await flush(100);
  assert.equal(viewer.getFileDiff(file)?.rows[0].header, "FRESH");
});

test("failed getFileDiff is negatively cached instead of retried on every render", async () => {
  let loads = 0;
  const file = makeSnapshot().files[0];
  let viewer;
  const commands = new Map();
  const pi = {
    registerCommand(name, reg) {
      commands.set(name, reg);
    },
    registerShortcut() {},
    on() {},
  };
  const ctx = {
    mode: "tui",
    cwd: "/tmp/repo",
    ui: {
      notify() {},
      setStatus() {},
      setWidget() {},
      custom(factory, options) {
        viewer = factory({ requestRender() {} }, {}, {}, () => {});
        options.onHandle?.({ hide() {}, isHidden: () => false, isFocused: () => true });
        return new Promise(() => {});
      },
    },
  };
  createDiffViewExtension({
    getRepoSnapshot: async () => makeSnapshot(),
    getFileDiff: async () => {
      loads++;
      throw new Error("EISDIR");
    },
    renderDiffPane: () => [],
    renderFileSidebar: () => [],
  })(pi);
  await commands.get("diff").handler("", ctx);
  assert.equal(viewer.getFileDiff(file), undefined);
  await flush(10);
  for (let i = 0; i < 5; i++) {
    const cached = viewer.getFileDiff(file);
    assert.equal(cached.rows[0].kind, "info");
  }
  assert.equal(loads, 1);
});
