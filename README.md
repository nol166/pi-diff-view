# pi-diff-view

Native in-TUI git diff viewer for [pi](https://pi.dev) with a live right-hand split overlay, fullscreen review mode, drag-to-resize, hide/peek, and syntax highlighting.

Uses 100% native pi APIs (`ctx.ui.custom` overlays, `highlightCode`, `getKeybindings`, and pi's mouse event protocol) — no `herdr`, tmux, or external multiplexer required.

![pi-diff-view in Ghostty](https://raw.githubusercontent.com/nol166/pi-diff-view/main/docs/screenshot.png)

## Features

- **Live split overlay (`/diff split`):** non-capturing right-hand panel (`50%` default width, auto-hidden below 80 columns) that stays open alongside chat and auto-refreshes (debounced) on `edit`, `write`, `bash`, and `turn_end`.
- **Fullscreen review (`/diff full`):** centered overlay (`96%` width) for wide side-by-side reviews.
- **Drag-to-resize & keyboard resize:** drag the left `│` border (in pi fullscreen mode) or press `<` / `>` to resize the split panel between `30%` and `85%`.
- **Hide / peek (`h`):** temporarily hide the overlay to read full-width chat while preserving your selected file, scroll offset, and width; press `alt+g` (or `/diff`) to pop it back.
- **Syntax-highlighted side-by-side & unified diffs:** uses pi's built-in `highlightCode` with word-level intraline change spans and a VS Code–style changed-file sidebar.
- **Unobtrusive status badge:** right-aligned, theme-colored 1-line widget above the editor (`diff: 3 +42 -11 (alt+g)`).

## Install

```bash
pi install npm:pi-diff-view
```

Or install directly from GitHub:

```bash
pi install git:https://github.com/nol166/pi-diff-view.git
```

Or try it for a single session without installing:

```bash
pi -e npm:pi-diff-view
```

## Commands

| Command | Action |
|---|---|
| `/diff` | Open split view, unhide if hidden, focus if unfocused, or close |
| `/diff split` | Open (or unhide) the right-hand live split overlay |
| `/diff full` | Open the centered fullscreen review overlay |
| `/diff focus` | Focus (and unhide) the open diff viewer |
| `/diff hide` | Hide the open diff viewer while keeping state |
| `/diff close` | Close the diff viewer |

## Controls

| Key / Mouse | Action |
|---|---|
| `alt+g` | Open split view, unhide if hidden, or toggle focus/unfocus |
| `Tab` | Switch focus between file sidebar and diff pane |
| `j` / `k` or `↑` / `↓` | Navigate files (sidebar) or scroll diff (diff pane) |
| `ctrl+d` / `ctrl+u` | Scroll diff half a page |
| `PgDn` / `PgUp` | Scroll diff a full page |
| `g` / `G` | Jump to top / bottom of diff |
| `[` / `]` | Jump to previous / next hunk |
| `n` / `p` | Next / previous changed file |
| `v` | Cycle layout (`auto` → `split` → `unified`) |
| `b` | Toggle file sidebar |
| `f` | Toggle `split` / `full` mode |
| `<` / `>` | Shrink / widen split panel (5% steps, 30%–85%) |
| `h` | Hide (peek behind) the diff viewer |
| `r` | Refresh git status and diff |
| `esc` | Unfocus in split mode, close in full mode |
| `q` | Close the diff viewer |
| Mouse wheel | Scroll diff or file sidebar (fullscreen mode) |
| Mouse click / drag | Focus pane, select file, or drag left `│` border to resize |

## Development

```bash
npm install   # also enables .githooks/commit-msg via prepare
npm test
```

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/)
(`feat:`, `fix:`, `chore:`, ...), enforced by the `commit-msg` hook and CI.

## License

[MIT](LICENSE)
