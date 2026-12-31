import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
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
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
