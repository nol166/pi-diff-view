import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { getFileDiff, getRepoSnapshot, parseUnifiedDiff } from "../lib/diff-view/git.ts";

function makeTempDir(prefix = "pi-diff-view-git-") {
  return mkdtempSync(join(tmpdir(), prefix));
}

function git(cwd, ...args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function initRepo(cwd) {
  git(cwd, "init", "-b", "main");
  git(cwd, "config", "user.email", "test@example.com");
  git(cwd, "config", "user.name", "Test User");
  git(cwd, "config", "commit.gpgsign", "false");
}

function sampleFile(overrides = {}) {
  return {
    path: "a.ts",
    status: "modified",
    staged: false,
    unstaged: true,
    additions: 1,
    deletions: 1,
    binary: false,
    ...overrides,
  };
}

test("parseUnifiedDiff pairs consecutive del+add into change rows with word spans", () => {
  const patch = [
    "diff --git a/a.ts b/a.ts",
    "index 1111111..2222222 100644",
    "--- a/a.ts",
    "+++ b/a.ts",
    "@@ -1,4 +1,5 @@",
    " const x = 1;",
    "-const greeting = 'hello world';",
    "+const greeting = 'hello pi';",
    "+const extra = true;",
    " console.log(greeting);",
    "",
  ].join("\n");

  const result = parseUnifiedDiff(patch, sampleFile());
  assert.equal(result.truncated, false);
  assert.deepEqual(result.hunkRowIndices, [0]);
  assert.equal(result.rows.length, 5);

  assert.equal(result.rows[0].kind, "hunk");
  assert.equal(result.rows[1].kind, "context");
  assert.equal(result.rows[1].oldLine, 1);
  assert.equal(result.rows[1].newLine, 1);

  const change = result.rows[2];
  assert.equal(change.kind, "change");
  assert.equal(change.oldLine, 2);
  assert.equal(change.newLine, 2);
  assert.ok(change.oldSpans?.some((s) => s.changed && s.text === "world"));
  assert.ok(change.newSpans?.some((s) => s.changed && s.text === "pi"));
  assert.ok(change.oldSpans?.some((s) => !s.changed && s.text.includes("const greeting")));

  assert.equal(result.rows[3].kind, "add");
  assert.equal(result.rows[3].newLine, 3);
  assert.equal(result.rows[3].newText, "const extra = true;");

  assert.equal(result.rows[4].kind, "context");
  assert.equal(result.rows[4].oldLine, 3);
  assert.equal(result.rows[4].newLine, 4);
});

test("parseUnifiedDiff handles truncation and binary markers", () => {
  const patch = [
    "@@ -1,4 +1,4 @@",
    " line 1",
    " line 2",
    " line 3",
    " line 4",
  ].join("\n");

  const truncated = parseUnifiedDiff(patch, sampleFile(), 3);
  assert.equal(truncated.truncated, true);
  assert.equal(truncated.rows.length, 4);
  assert.equal(truncated.rows[3].kind, "info");

  const binary = parseUnifiedDiff("Binary files a/img.png and b/img.png differ\n", sampleFile({ path: "img.png" }));
  assert.equal(binary.rows.length, 1);
  assert.equal(binary.rows[0].kind, "info");
});

test("getRepoSnapshot returns isGitRepo: false for non-git directories", async () => {
  const dir = makeTempDir();
  try {
    const snap = await getRepoSnapshot(dir);
    assert.equal(snap.isGitRepo, false);
    assert.deepEqual(snap.files, []);
    assert.equal(snap.totalAdditions, 0);
    assert.equal(snap.totalDeletions, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("getRepoSnapshot and getFileDiff work on unborn HEAD", async () => {
  const dir = makeTempDir();
  try {
    initRepo(dir);
    writeFileSync(join(dir, "hello.txt"), "hello\nworld\n", "utf8");
    git(dir, "add", "hello.txt");

    const snap = await getRepoSnapshot(dir);
    assert.equal(snap.isGitRepo, true);
    assert.equal(snap.branch, "main");
    assert.equal(snap.files.length, 1);
    assert.equal(snap.files[0].status, "added");
    assert.equal(snap.files[0].staged, true);
    assert.equal(snap.files[0].additions, 2);
    assert.equal(snap.totalAdditions, 2);

    const diff = await getFileDiff(dir, snap.files[0]);
    assert.equal(diff.hunkRowIndices.length, 1);
    assert.ok(diff.rows.some((r) => r.kind === "add" && r.newText === "hello"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("getRepoSnapshot tracks modified, renamed, deleted, untracked, and binary files", async () => {
  const dir = makeTempDir();
  try {
    initRepo(dir);
    writeFileSync(join(dir, "mod.txt"), "one\ntwo\n", "utf8");
    writeFileSync(join(dir, "old.txt"), "keep\n", "utf8");
    writeFileSync(join(dir, "del.txt"), "bye\n", "utf8");
    writeFileSync(join(dir, "bin.dat"), Buffer.from([1, 2, 0, 3]));
    git(dir, "add", ".");
    git(dir, "commit", "-m", "initial");

    writeFileSync(join(dir, "mod.txt"), "one\ntwo updated\nthree\n", "utf8");
    git(dir, "mv", "old.txt", "new.txt");
    unlinkSync(join(dir, "del.txt"));
    writeFileSync(join(dir, "bin.dat"), Buffer.from([4, 5, 0, 6]));
    writeFileSync(join(dir, "untracked.txt"), "a\nb\nc\n", "utf8");

    const snap = await getRepoSnapshot(dir);
    assert.equal(snap.isGitRepo, true);
    assert.equal(snap.branch, "main");

    const byPath = new Map(snap.files.map((f) => [f.path, f]));
    assert.equal(byPath.get("mod.txt")?.status, "modified");
    assert.equal(byPath.get("mod.txt")?.unstaged, true);
    assert.equal(byPath.get("new.txt")?.status, "renamed");
    assert.equal(byPath.get("new.txt")?.oldPath, "old.txt");
    assert.equal(byPath.get("del.txt")?.status, "deleted");
    assert.equal(byPath.get("untracked.txt")?.status, "untracked");
    assert.equal(byPath.get("bin.dat")?.binary, true);
    assert.ok(snap.totalAdditions >= 2);
    assert.ok(snap.totalDeletions >= 2);

    const modDiff = await getFileDiff(dir, byPath.get("mod.txt"));
    assert.ok(modDiff.rows.some((r) => r.kind === "change"));
    assert.ok(modDiff.rows.some((r) => r.kind === "add" && r.newText === "three"));

    const binDiff = await getFileDiff(dir, byPath.get("bin.dat"));
    assert.equal(binDiff.rows[0].kind, "info");

    const untrackedDiff = await getFileDiff(dir, byPath.get("untracked.txt"), { maxLines: 3 });
    assert.equal(untrackedDiff.truncated, true);
    assert.equal(untrackedDiff.rows[0].kind, "hunk");
    assert.equal(untrackedDiff.rows[1].kind, "add");
    assert.equal(untrackedDiff.rows[untrackedDiff.rows.length - 1].kind, "info");
    assert.equal(byPath.get("untracked.txt")?.additions, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("getRepoSnapshot and getFileDiff resolve paths from a repository subdirectory", async () => {
  const dir = makeTempDir();
  try {
    initRepo(dir);
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "root.txt"), "one\n", "utf8");
    writeFileSync(join(dir, "sub", "nested.txt"), "x\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "initial");
    writeFileSync(join(dir, "root.txt"), "one\ntwo\n", "utf8");
    writeFileSync(join(dir, "sub", "nested.txt"), "x\ny\n", "utf8");
    writeFileSync(join(dir, "sub", "untracked.txt"), "new\n", "utf8");

    const sub = join(dir, "sub");
    const snap = await getRepoSnapshot(sub);
    assert.equal(snap.isGitRepo, true);
    assert.deepEqual(snap.files.map((f) => f.path).sort(), ["root.txt", "sub/nested.txt", "sub/untracked.txt"]);
    assert.equal(snap.totalAdditions, 3);

    for (const file of snap.files) {
      const diff = await getFileDiff(sub, file);
      assert.ok(diff.rows.length > 0, `expected diff rows for ${file.path}`);
      assert.ok(diff.rows.some((r) => r.kind === "add"), `expected added lines for ${file.path}`);
    }
    const untracked = snap.files.find((f) => f.path === "sub/untracked.txt");
    assert.equal(untracked.additions, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("unborn HEAD snapshot and file diff include unstaged working-tree edits", async () => {
  const dir = makeTempDir();
  try {
    initRepo(dir);
    writeFileSync(join(dir, "a.txt"), "one\ntwo\n", "utf8");
    git(dir, "add", "a.txt");
    writeFileSync(join(dir, "a.txt"), "one\ntwo\nthree\n", "utf8");

    const snap = await getRepoSnapshot(dir);
    assert.equal(snap.isGitRepo, true);
    assert.equal(snap.files.length, 1);
    assert.equal(snap.files[0].staged, true);
    assert.equal(snap.files[0].unstaged, true);
    assert.equal(snap.files[0].additions, 3);
    assert.equal(snap.totalAdditions, 3);

    const diff = await getFileDiff(dir, snap.files[0]);
    assert.equal(diff.rows.filter((r) => r.kind === "add").length, 3);
    assert.ok(diff.rows.some((r) => r.newText === "three"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("untracked symlinks and directories return info rows instead of throwing", async () => {
  const dir = makeTempDir();
  try {
    initRepo(dir);
    writeFileSync(join(dir, "base.txt"), "base\n", "utf8");
    git(dir, "add", "base.txt");
    git(dir, "commit", "-m", "initial");
    symlinkSync("base.txt", join(dir, "link-to-file"));
    symlinkSync("/nonexistent/target", join(dir, "dangling"));
    symlinkSync(".", join(dir, "link-to-dir"));
    mkdirSync(join(dir, "nested"));
    writeFileSync(join(dir, "nested", "deep.txt"), "a\nb\n", "utf8");

    const snap = await getRepoSnapshot(dir);
    const byPath = new Map(snap.files.map((f) => [f.path, f]));
    for (const name of ["link-to-file", "dangling", "link-to-dir"]) {
      const diff = await getFileDiff(dir, byPath.get(name));
      assert.equal(diff.rows.length, 1);
      assert.equal(diff.rows[0].kind, "info");
      assert.match(diff.rows[0].header, /symlink/i);
    }
    const deep = byPath.get("nested/deep.txt");
    assert.equal(deep.additions, 2);
    const deepDiff = await getFileDiff(dir, deep);
    assert.equal(deepDiff.rows.filter((r) => r.kind === "add").length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parseUnifiedDiff resets hunk state at diff --git boundaries", () => {
  const patch = [
    "diff --git a/a.txt b/a.txt",
    "--- a/a.txt",
    "+++ b/a.txt",
    "@@ -1,2 +1,2 @@",
    " keep",
    "-old",
    "+new",
    "diff --git a/b.txt b/b.txt",
    "--- /dev/null",
    "+++ b/b.txt",
    "@@ -0,0 +1 @@",
    "+added",
    "",
  ].join("\n");
  const result = parseUnifiedDiff(patch, sampleFile());
  assert.equal(result.rows.length, 5);
  assert.deepEqual(result.hunkRowIndices, [0, 3]);
  assert.equal(result.rows.some((r) => (r.oldText ?? "").includes("a/a.txt") || (r.newText ?? "").includes("b/b.txt")), false);
});

test("getFileDiff marks oversized git output as truncated instead of failing", async () => {
  const dir = makeTempDir();
  try {
    initRepo(dir);
    writeFileSync(join(dir, "big.txt"), "base\n", "utf8");
    git(dir, "add", "big.txt");
    git(dir, "commit", "-m", "initial");
    writeFileSync(
      join(dir, "big.txt"),
      Array.from({ length: 350000 }, (_, i) => `line ${i} padding padding padding padding`).join("\n") + "\n",
      "utf8",
    );
    const snap = await getRepoSnapshot(dir);
    const diff = await getFileDiff(dir, snap.files[0], { maxLines: 20 });
    assert.equal(diff.truncated, true);
    assert.ok(diff.rows.length > 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
