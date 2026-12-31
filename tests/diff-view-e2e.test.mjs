import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { registerHooks } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import "./helpers/pi-resolve.mjs";

const { default: loadExtension } = await import("../extensions/diff-view.ts");
const { stripTerminalSequences, visibleWidth } = await import("@earendil-works/pi-tui");

const plain = (line) => stripTerminalSequences(line);
const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

function makeTheme() {
  return {
    fg(_color, text) {
      return text;
    },
    bold(text) {
      return text;
    },
  };
}

function makeTempRepo() {
  const dir = mkdtempSync(join(tmpdir(), "pi-diff-view-e2e-"));
  const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  git("init", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  writeFileSync(join(dir, "app.ts"), "export const a = 1;\nexport const b = 2;\n");
  git("add", "app.ts");
  git("commit", "-m", "initial");
  writeFileSync(join(dir, "app.ts"), "export const a = 10;\nexport const b = 2;\nexport const c = 3;\n");
  return dir;
}

test("end-to-end: /diff split uses real git, render, and ui modules", async () => {
  const repoDir = makeTempRepo();
  try {
    const commands = new Map();
    const statuses = [];
    const notifications = [];
    const overlayCalls = [];
    let component;

    const pi = {
      registerCommand(name, registration) {
        commands.set(name, registration);
      },
      registerShortcut() {},
      on() {},
    };

    const tui = {
      terminal: { rows: 30, columns: 120 },
      renderRequests: 0,
      requestRender() {
        tui.renderRequests++;
      },
    };

    const ctx = {
      cwd: repoDir,
      mode: "tui",
      ui: {
        setStatus(key, text) {
          statuses.push({ key, text });
        },
        notify(message, type) {
          notifications.push({ message, type });
        },
        custom(factory, options) {
          let resolve;
          const promise = new Promise((done) => {
            resolve = done;
          });
          component = factory(tui, makeTheme(), { matches: () => false }, resolve);
          overlayCalls.push({ options, done: resolve });
          return promise;
        },
      },
    };

    loadExtension(pi);
    let resolveOpened;
    const opened = new Promise((resolve) => {
      resolveOpened = resolve;
    });
    const originalCustom = ctx.ui.custom;
    ctx.ui.custom = (factory, options) => {
      const promise = originalCustom(factory, options);
      resolveOpened();
      return promise;
    };
    const openPromise = commands.get("diff").handler("split", ctx);
    await opened;

    assert.equal(overlayCalls.length, 1);
    assert.equal(overlayCalls[0].options.overlay, true);
    assert.equal(overlayCalls[0].options.overlayOptions().nonCapturing, true);
    assert.equal(statuses.at(-1).text, "diff: 1 +2 -1");

    // First render triggers async git diff load.
    component.render(120);
    await new Promise((resolve) => setTimeout(resolve, 150));
    const lines = component.render(120);
    assert.ok(lines.length > 0);
    for (const line of lines) {
      assert.ok(visibleWidth(line) <= 120, `overflow: ${visibleWidth(line)}`);
    }
    const text = lines.map(plain).join("\n");
    assert.match(text, /app\.ts/);
    assert.match(text, /export const a = 1/);
    assert.match(text, /export const a = 10/);

    // Toggle mode with f and close with q.
    component.handleInput("f");
    component.handleInput("q");
    await openPromise;
    assert.equal(notifications.length, 0);
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }
});
