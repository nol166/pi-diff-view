# Changelog

## [0.1.0] - 2026-12-31

### Added
- Native in-TUI git diff viewer for pi (`/diff`, `alt+g`) using `ctx.ui.custom` overlays.
- Live right-hand `split` mode with debounced auto-refresh on `edit`, `write`, `bash`, and `turn_end`.
- Centered `full` review mode toggle (`f` / `/diff full`).
- Side-by-side and unified diff rendering with syntax highlighting and word-level intraline spans.
- Drag-to-resize on the split panel's left border plus `<` / `>` keyboard resizing (`30%`–`85%`).
- Hide/peek toggle (`h` / `/diff hide`) preserving file selection, scroll offset, and panel width.
- Right-aligned above-editor status badge showing changed file count and line totals.
- Full unit and end-to-end test suite (`npm test`).
