export type FileStatus = "modified" | "added" | "deleted" | "renamed" | "untracked";

export interface ChangedFile {
  path: string;
  oldPath?: string;
  status: FileStatus;
  staged: boolean;
  unstaged: boolean;
  additions: number;
  deletions: number;
  binary: boolean;
}

export interface WordSpan {
  text: string;
  changed: boolean;
}

export type DiffRowKind = "hunk" | "context" | "add" | "del" | "change" | "info";

export interface DiffRow {
  kind: DiffRowKind;
  header?: string;
  oldLine?: number;
  newLine?: number;
  oldText?: string;
  newText?: string;
  oldSpans?: WordSpan[];
  newSpans?: WordSpan[];
}

export interface FileDiff {
  file: ChangedFile;
  rows: DiffRow[];
  hunkRowIndices: number[];
  truncated: boolean;
}

export interface RepoDiffSnapshot {
  isGitRepo: boolean;
  branch?: string;
  files: ChangedFile[];
  totalAdditions: number;
  totalDeletions: number;
}

export type ViewLayout = "auto" | "split" | "unified";
export type PanelMode = "split" | "full";
