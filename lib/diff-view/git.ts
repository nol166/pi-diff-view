import { execFile } from "node:child_process";
import { open, stat } from "node:fs/promises";
import { join } from "node:path";
import type { ChangedFile, DiffRow, FileDiff, FileStatus, RepoDiffSnapshot, WordSpan } from "./types.ts";

const DEFAULT_MAX_BUFFER = 10 * 1024 * 1024;
const DEFAULT_MAX_LINES = 2000;
const MAX_UNTRACKED_BYTES = 1024 * 1024;
const MAX_LCS_CELLS = 20_000;

interface ExecResult {
  stdout: string;
  stderr: string;
  ok: boolean;
}

function execGit(cwd: string, args: string[], maxBuffer = DEFAULT_MAX_BUFFER): Promise<ExecResult> {
  return new Promise((resolve) => {
    execFile(
      "git",
      args,
      { cwd, maxBuffer, encoding: "utf8", windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          resolve({
            stdout: typeof stdout === "string" ? stdout : "",
            stderr: typeof stderr === "string" ? stderr : "",
            ok: false,
          });
          return;
        }
        resolve({ stdout, stderr, ok: true });
      },
    );
  });
}

async function hasHeadCommit(cwd: string): Promise<boolean> {
  const res = await execGit(cwd, ["rev-parse", "--verify", "HEAD"]);
  return res.ok;
}

function statusFromXY(x: string, y: string): FileStatus {
  if (x === "?" && y === "?") return "untracked";
  if (x === "R" || y === "R") return "renamed";
  if (x === "D" || y === "D") return "deleted";
  if (x === "A" || y === "A") return "added";
  return "modified";
}

function parsePorcelainZ(output: string): Map<string, ChangedFile> {
  const files = new Map<string, ChangedFile>();
  if (!output) return files;

  const tokens = output.split("\0");
  let i = 0;
  while (i < tokens.length) {
    const entry = tokens[i++];
    if (!entry || entry.length < 4) continue;

    const x = entry[0];
    const y = entry[1];
    const filePath = entry.slice(3);
    let oldPath: string | undefined;

    if (x === "R" || x === "C" || y === "R" || y === "C") {
      oldPath = tokens[i++] || undefined;
    }

    const status = statusFromXY(x, y);
    const staged = x !== " " && x !== "?";
    const unstaged = y !== " " && y !== "?" ? true : status === "untracked";

    files.set(filePath, {
      path: filePath,
      ...(oldPath ? { oldPath } : {}),
      status,
      staged,
      unstaged,
      additions: 0,
      deletions: 0,
      binary: false,
    });
  }

  return files;
}

function applyNumstatZ(output: string, files: Map<string, ChangedFile>): void {
  if (!output) return;
  const tokens = output.split("\0");
  let i = 0;

  while (i < tokens.length) {
    const entry = tokens[i++];
    if (!entry) continue;

    const firstTab = entry.indexOf("\t");
    if (firstTab === -1) continue;
    const secondTab = entry.indexOf("\t", firstTab + 1);
    if (secondTab === -1) continue;

    const addStr = entry.slice(0, firstTab);
    const delStr = entry.slice(firstTab + 1, secondTab);
    let filePath = entry.slice(secondTab + 1);

    if (filePath === "") {
      // Rename format: "<add>\t<del>\t\0<oldPath>\0<newPath>\0"
      i++; // skip oldPath
      filePath = tokens[i++] ?? "";
    }

    if (!filePath) continue;
    const existing = files.get(filePath);
    if (!existing) continue;

    if (addStr === "-" || delStr === "-") {
      existing.binary = true;
      existing.additions = 0;
      existing.deletions = 0;
    } else {
      existing.additions = Number.parseInt(addStr, 10) || 0;
      existing.deletions = Number.parseInt(delStr, 10) || 0;
    }
  }
}

export async function getRepoSnapshot(cwd: string): Promise<RepoDiffSnapshot> {
  const inside = await execGit(cwd, ["rev-parse", "--is-inside-work-tree"]);
  if (!inside.ok || inside.stdout.trim() !== "true") {
    return {
      isGitRepo: false,
      files: [],
      totalAdditions: 0,
      totalDeletions: 0,
    };
  }

  let branch: string | undefined;
  const branchRes = await execGit(cwd, ["branch", "--show-current"]);
  if (branchRes.ok && branchRes.stdout.trim()) {
    branch = branchRes.stdout.trim();
  } else {
    const shortHead = await execGit(cwd, ["rev-parse", "--short", "HEAD"]);
    if (shortHead.ok && shortHead.stdout.trim()) {
      branch = shortHead.stdout.trim();
    }
  }

  const hasHead = await hasHeadCommit(cwd);
  const statusRes = await execGit(cwd, ["status", "--porcelain=v1", "-z", "-uall"]);
  const filesMap = parsePorcelainZ(statusRes.ok ? statusRes.stdout : "");

  const numstatArgs = hasHead ? ["diff", "HEAD", "--numstat", "-z"] : ["diff", "--cached", "--numstat", "-z"];
  const numstatRes = await execGit(cwd, numstatArgs);
  if (numstatRes.ok) {
    applyNumstatZ(numstatRes.stdout, filesMap);
  }

  const files = Array.from(filesMap.values());
  let totalAdditions = 0;
  let totalDeletions = 0;
  for (const file of files) {
    totalAdditions += file.additions;
    totalDeletions += file.deletions;
  }

  return {
    isGitRepo: true,
    ...(branch ? { branch } : {}),
    files,
    totalAdditions,
    totalDeletions,
  };
}

function tokenizeWords(text: string): string[] {
  return text.match(/[A-Za-z0-9_]+|\s+|./g) ?? [];
}

function pushSpan(spans: WordSpan[], text: string, changed: boolean): void {
  if (!text) return;
  const prev = spans[spans.length - 1];
  if (prev && prev.changed === changed) {
    prev.text += text;
  } else {
    spans.push({ text, changed });
  }
}

function computeWordDiff(oldText: string, newText: string): { oldSpans: WordSpan[]; newSpans: WordSpan[] } {
  const a = tokenizeWords(oldText);
  const b = tokenizeWords(newText);

  if (a.length === 0 && b.length === 0) {
    return { oldSpans: [], newSpans: [] };
  }

  if (a.length * b.length > MAX_LCS_CELLS) {
    let prefix = 0;
    while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
      prefix++;
    }
    let suffix = 0;
    while (
      suffix < a.length - prefix &&
      suffix < b.length - prefix &&
      a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
    ) {
      suffix++;
    }

    const oldSpans: WordSpan[] = [];
    const newSpans: WordSpan[] = [];
    if (prefix > 0) {
      const p = a.slice(0, prefix).join("");
      pushSpan(oldSpans, p, false);
      pushSpan(newSpans, p, false);
    }
    if (prefix < a.length - suffix) {
      pushSpan(oldSpans, a.slice(prefix, a.length - suffix).join(""), true);
    }
    if (prefix < b.length - suffix) {
      pushSpan(newSpans, b.slice(prefix, b.length - suffix).join(""), true);
    }
    if (suffix > 0) {
      const s = a.slice(a.length - suffix).join("");
      pushSpan(oldSpans, s, false);
      pushSpan(newSpans, s, false);
    }
    return { oldSpans, newSpans };
  }

  const m = a.length;
  const n = b.length;
  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));

  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }

  const oldSpans: WordSpan[] = [];
  const newSpans: WordSpan[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      pushSpan(oldSpans, a[i], false);
      pushSpan(newSpans, b[j], false);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      pushSpan(oldSpans, a[i], true);
      i++;
    } else {
      pushSpan(newSpans, b[j], true);
      j++;
    }
  }
  while (i < m) {
    pushSpan(oldSpans, a[i], true);
    i++;
  }
  while (j < n) {
    pushSpan(newSpans, b[j], true);
    j++;
  }

  return { oldSpans, newSpans };
}

interface PendingLine {
  lineNo: number;
  text: string;
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

export function parseUnifiedDiff(patch: string, file: ChangedFile, maxLines = DEFAULT_MAX_LINES): FileDiff {
  if (file.binary || /^Binary files /m.test(patch) || /^GIT binary patch$/m.test(patch)) {
    return {
      file,
      rows: [{ kind: "info", header: "Binary file changed" }],
      hunkRowIndices: [],
      truncated: false,
    };
  }

  const rows: DiffRow[] = [];
  const hunkRowIndices: number[] = [];
  let truncated = false;

  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  let pendingDel: PendingLine[] = [];
  let pendingAdd: PendingLine[] = [];

  const pushRow = (row: DiffRow): boolean => {
    if (rows.length >= maxLines) {
      truncated = true;
      return false;
    }
    rows.push(row);
    return true;
  };

  const flushPending = (): boolean => {
    const pairCount = Math.min(pendingDel.length, pendingAdd.length);
    for (let i = 0; i < pairCount; i++) {
      const del = pendingDel[i];
      const add = pendingAdd[i];
      const { oldSpans, newSpans } = computeWordDiff(del.text, add.text);
      if (
        !pushRow({
          kind: "change",
          oldLine: del.lineNo,
          newLine: add.lineNo,
          oldText: del.text,
          newText: add.text,
          oldSpans,
          newSpans,
        })
      ) {
        pendingDel = [];
        pendingAdd = [];
        return false;
      }
    }

    for (let i = pairCount; i < pendingDel.length; i++) {
      const del = pendingDel[i];
      if (!pushRow({ kind: "del", oldLine: del.lineNo, oldText: del.text })) {
        pendingDel = [];
        pendingAdd = [];
        return false;
      }
    }

    for (let i = pairCount; i < pendingAdd.length; i++) {
      const add = pendingAdd[i];
      if (!pushRow({ kind: "add", newLine: add.lineNo, newText: add.text })) {
        pendingDel = [];
        pendingAdd = [];
        return false;
      }
    }

    pendingDel = [];
    pendingAdd = [];
    return true;
  };

  const lines = patch.split(/\r?\n/);
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    if (truncated) break;

    const hunkMatch = HUNK_HEADER_RE.exec(line);
    if (hunkMatch) {
      if (!flushPending()) break;
      oldLine = Number.parseInt(hunkMatch[1], 10);
      newLine = Number.parseInt(hunkMatch[2], 10);
      inHunk = true;
      const rowIndex = rows.length;
      if (!pushRow({ kind: "hunk", header: line })) break;
      hunkRowIndices.push(rowIndex);
      continue;
    }

    if (!inHunk) continue;
    if (line === "\\ No newline at end of file") continue;

    if (line.startsWith("-")) {
      pendingDel.push({ lineNo: oldLine++, text: line.slice(1) });
    } else if (line.startsWith("+")) {
      pendingAdd.push({ lineNo: newLine++, text: line.slice(1) });
    } else if (line.startsWith(" ")) {
      if (!flushPending()) break;
      const text = line.slice(1);
      if (!pushRow({ kind: "context", oldLine: oldLine++, newLine: newLine++, oldText: text, newText: text })) {
        break;
      }
    } else if (line === "" && idx === lines.length - 1) {
      continue;
    }
  }

  if (!truncated) {
    flushPending();
  }

  if (truncated) {
    rows.push({ kind: "info", header: `... truncated (${maxLines} lines shown)` });
  }

  return { file, rows, hunkRowIndices, truncated };
}

async function readUntrackedDiff(cwd: string, file: ChangedFile, maxLines: number): Promise<FileDiff> {
  const fullPath = join(cwd, file.path);
  const info = await stat(fullPath);
  const readSize = Math.min(info.size, MAX_UNTRACKED_BYTES);

  const handle = await open(fullPath, "r");
  let buffer: Buffer;
  try {
    buffer = Buffer.allocUnsafe(readSize);
    await handle.read(buffer, 0, readSize, 0);
  } finally {
    await handle.close();
  }

  if (buffer.includes(0)) {
    return {
      file: { ...file, binary: true },
      rows: [{ kind: "info", header: "Binary file (untracked)" }],
      hunkRowIndices: [],
      truncated: false,
    };
  }

  const text = buffer.toString("utf8");
  const lines = text.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }

  let truncated = info.size > MAX_UNTRACKED_BYTES;
  const rows: DiffRow[] = [{ kind: "hunk", header: `@@ -0,0 +1,${lines.length} @@ (new file)` }];
  const hunkRowIndices = [0];

  for (let i = 0; i < lines.length; i++) {
    if (rows.length >= maxLines) {
      truncated = true;
      break;
    }
    rows.push({ kind: "add", newLine: i + 1, newText: lines[i] });
  }

  if (truncated) {
    rows.push({ kind: "info", header: `... truncated (${maxLines} lines shown)` });
  }

  return { file, rows, hunkRowIndices, truncated };
}

export async function getFileDiff(
  cwd: string,
  file: ChangedFile,
  options?: { maxLines?: number },
): Promise<FileDiff> {
  const maxLines = options?.maxLines ?? DEFAULT_MAX_LINES;

  if (file.binary) {
    return {
      file,
      rows: [{ kind: "info", header: "Binary file changed" }],
      hunkRowIndices: [],
      truncated: false,
    };
  }

  if (file.status === "untracked") {
    return readUntrackedDiff(cwd, file, maxLines);
  }

  const hasHead = await hasHeadCommit(cwd);
  const paths = file.oldPath ? [file.oldPath, file.path] : [file.path];
  const args = hasHead
    ? ["diff", "HEAD", "--no-color", "--no-ext-diff", "--", ...paths]
    : ["diff", "--cached", "--no-color", "--no-ext-diff", "--", ...paths];

  const res = await execGit(cwd, args);
  if (!res.ok) {
    return {
      file,
      rows: [{ kind: "info", header: res.stderr.trim() || "Failed to read diff" }],
      hunkRowIndices: [],
      truncated: false,
    };
  }

  return parseUnifiedDiff(res.stdout, file, maxLines);
}
