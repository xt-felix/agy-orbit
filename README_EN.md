<p align="center">
  <img src="docs/assets/orbit-icon.png" width="112" height="112" alt="Orbit App Icon" />
</p>

<h1 align="center">Orbit</h1>

<p align="center">
  <strong>Lightweight native macOS desktop app &amp; local multi-agent workbench powered by Antigravity <code>agy acp</code></strong>
</p>

<p align="center">
  <a href="README.md">简体中文</a> ·
  <a href="#-quick-start-30-seconds">Quick Start</a> ·
  <a href="#-workflow-guide">Workflow Guide</a> ·
  <a href="#-keyboard-shortcuts">Shortcuts</a> ·
  <a href="#-faq">FAQ</a>
</p>

<p align="center">
  <img alt="macOS" src="https://img.shields.io/badge/macOS-13%2B%20Apple%20Silicon-black?logo=apple" />
  <img alt="DMG Size" src="https://img.shields.io/badge/DMG-~13MB%20Native%20AppKit-4f46e5" />
  <img alt="Protocol" src="https://img.shields.io/badge/Protocol-ACP%20(agy%20acp)-0ea5e9" />
  <img alt="License" src="https://img.shields.io/badge/License-MIT-10b981" />
</p>

---

**Orbit** is an open-source, local-first desktop & web workbench built on the official **Agent Client Protocol (`agy acp`)**:
- **Ultra-Light Native macOS App**: Built with native Objective-C (AppKit + WKWebView) — ~163 KB native executable, **13 MB `.dmg`**, zero Electron bloat. Includes a live Menu Bar status tray, Dock folder drag-and-drop, multi-window (`⌘N`), and adaptive Dark/Light titlebars.
- **Multi-Agent Parallel Workbench**: First-class **Git Worktree isolation** (create branch worktree, inspect unified/split diff, safely merge back into main with automatic `git merge --abort` on conflict) + **Dual-Session Split View** to run and compare two live agents side-by-side.
- **Built-In Lightweight IDE**: CodeMirror 6 multi-tab editor, `ripgrep` global regex search, full Git staging/commit/history + AI commit suggestions, non-invasive **`git write-tree` Checkpoints** (1-click rollback with auto-backup), multi-tab PTY terminal (`xterm.js` with clickable `file:line` links & `package.json` scripts), and visual Permissions/MCP management.
- **100% Local & Secure**: Strictly binds to `127.0.0.1` with `Host`/`Origin` validation and per-launch auth tokens. Your code and credentials never leave your machine.

### Preview

| Dark Theme · Git Worktrees + Dual-Session Split View | Light Theme · File Tree + CodeMirror 6 Editor |
| :---: | :---: |
| ![Orbit Dark Dual Split & Worktree](docs/assets/preview-workbench-dark.png) | ![Orbit Light Explorer & Editor](docs/assets/preview-editor-light.png) |

---

## ⚡ Quick Start (30 seconds)

### Prerequisites

```bash
node -v        # Node.js >= 22.5 (for built-in node:sqlite)
agy --version  # Google Antigravity CLI installed & authenticated
```

> Optional: `brew install ripgrep` for instant workspace-wide regex search (`⌘⇧F`).

### Option A: Download macOS `.dmg` (Recommended)

1. Download the latest **`Orbit-macOS-arm64.dmg`** from [GitHub Releases](https://github.com/xt-felix/agy-orbit/releases).
2. Drag **`Orbit.app`** into **`Applications`**.
3. **First-launch Gatekeeper note**: Since this open-source build uses local ad-hoc signing (not Apple-notarized yet), run this once if macOS blocks the first open:
   ```bash
   xattr -cr /Applications/Orbit.app
   ```
4. Press **`⌘ + Space`**, type **`orb`**, and hit Enter!

### Option B: Build & Install from Source

```bash
git clone https://github.com/xt-felix/agy-orbit.git
cd agy-orbit
pnpm install
pnpm install:mac
```

This builds `dist/macos/Orbit-macOS-arm64.dmg` and installs `/Applications/Orbit.app`.

### Option C: Browser Web Mode (macOS / Linux)

```bash
pnpm install
pnpm build
pnpm start
# Open http://127.0.0.1:3789
```

---

## 📖 Workflow Guide

1. **Open any project**: Drag any folder onto the **Orbit Dock icon** (or drop it directly into an Orbit window), press `⌘O`, or run `orbit .` in your terminal.
2. **Parallel Multi-Agent with Git Worktrees + Split View**:
   - Open the right **Git** drawer → **`Worktrees`** tab → enter a branch name (e.g. `feat/auth-guard`) → click **Split**.
   - Orbit creates an isolated worktree branch and opens a second live agent session in the right pane without touching your main working tree.
   - Review the **Diff** vs main and click **Merge into Main** (optional auto-commit & auto-cleanup; conflicts auto-abort cleanly).
3. **Safe Rollback with Checkpoints**: Every prompt turn snapshots the workspace via `git write-tree` without polluting Git commits or stash. Roll back in 1 click from the timeline or **Git → Checkpoints**.
4. **Power Input**: Type `/` for Slash Commands & Skills, `@` to attach files, or `⌘V` to paste screenshots directly into the composer.

---

## ⌨️ Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `⌘N` / `⌘O` | New Window / Open Workspace Folder (macOS app) |
| `⌘P` / `⌘⇧P` | Quick Open File / Command Palette |
| `⌘⇧F` / `⌘F` | Global Content Search (`rg`) / In-Chat Search |
| `Ctrl + \`` | Toggle Integrated Multi-Tab PTY Terminal |
| `⌘S` | Save active CodeMirror editor tab |

---

## 🧪 Automated QA Suite

```bash
pnpm test:smoke   # Security, FS CRUD, Git, Checkpoints & Worktree APIs (~15s)
pnpm test:qa      # Full 53-assertion regression incl. Headless Chrome E2E
```

All tests run in isolated temp directories (`AGY_CLIENT_STATE_DIR`) and dedicated ports without touching your real config or repositories.

---

## ❓ FAQ

- **macOS says "Orbit is damaged" or "unverified developer"**: Run `xattr -cr /Applications/Orbit.app` once after copying to `/Applications`.
- **Where are desktop server logs?**: `~/Library/Logs/Orbit/server.log` (also reachable from the Menu Bar tray icon → *View Server Log*).
- **Closing the window keeps Orbit in the Menu Bar**: Intentional, so background agent turns aren't killed. Press `⌘Q` (or Tray → *Quit Orbit*) for a clean shutdown with zero orphan processes.

---

## 📄 License

[MIT License](LICENSE). Third-party open-source client built on the official ACP protocol; does not bundle or redistribute any proprietary CLI binaries.
