<p align="center">
  <img src="docs/assets/orbit-icon.png" width="112" height="112" alt="Orbit App Icon" />
</p>

<h1 align="center">Orbit</h1>

<p align="center">
  <strong>轻量级原生 macOS 桌面端 &amp; 本地多 Agent 开发工作台（基于 Antigravity <code>agy acp</code>）</strong>
</p>

<p align="center">
  <a href="README_EN.md">English</a> ·
  <a href="#-30-秒快速上手">30 秒上手</a> ·
  <a href="#-保姆级使用教程">使用教程</a> ·
  <a href="#-快捷键速查">快捷键</a> ·
  <a href="#-常见问题-faq">常见问题</a>
</p>

<p align="center">
  <img alt="macOS" src="https://img.shields.io/badge/macOS-13%2B%20Apple%20Silicon-black?logo=apple" />
  <img alt="DMG Size" src="https://img.shields.io/badge/DMG-~13MB%20Native%20AppKit-4f46e5" />
  <img alt="Protocol" src="https://img.shields.io/badge/Protocol-ACP%20(agy%20acp)-0ea5e9" />
  <img alt="License" src="https://img.shields.io/badge/License-MIT-10b981" />
</p>

---

**Orbit** 是为 Google Antigravity CLI（`agy`）打造的本地全功能桌面与 Web 工作台：
- **极轻原生 macOS 体验**：纯 Cocoa/AppKit + WKWebView 外壳（主程序仅 ~163 KB，完整 `.dmg` 仅 **13 MB**），拒绝 Electron 动辄几百 MB 的内存占用；支持菜单栏状态托盘、Dock 拖放文件夹直接打开、`⌘N` 多窗口与深浅主题自适应标题栏。
- **多 Agent 并行工作流**：内置 **Git Worktree 隔离分支管理** + **双会话左右分屏对比**，一边改主分支、一边在隔离分支并行跑第二个 Agent，完成后一键查看 Diff 并安全合并回主分支（冲突自动 `git merge --abort`）。
- **轻量 IDE 全家桶**：内置 CodeMirror 6 多标签代码编辑器、`ripgrep` 全局正则搜索、Git 完整读写与 40 条提交历史、AI 自动写 Commit、**无侵入代码检查点回滚（`git write-tree`）**、多标签 PTY 交互终端，以及可视化权限/MCP/`cc-switch` 管理器。
- **100% 本地隐私安全**：服务仅监听 `127.0.0.1`、强制 `Host`/`Origin`/随机 Token 鉴权，代码与凭据永不上传任何第三方服务器。

### 界面预览

| 深色模式 · Git Worktree 并行 + 双会话分屏 | 浅色模式 · 文件树 + CodeMirror 6 编辑器 |
| :---: | :---: |
| ![Orbit Dark Dual Split & Worktree](docs/assets/preview-workbench-dark.png) | ![Orbit Light Explorer & Editor](docs/assets/preview-editor-light.png) |

---

## ⚡ 30 秒快速上手

### 第 1 步：确认本机已满足 2 个前提

打开终端执行下面两行命令检查：

```bash
node -v        # 需要 Node.js >= 22.5（用于内置 node:sqlite）
agy --version  # 需要已安装并登录 Google Antigravity CLI (agy)
```

> 可选推荐：`brew install ripgrep`（让 `⌘⇧F` 全局全文搜索达到毫秒级速度）。

### 第 2 步：选择一种安装方式

#### 方式 A：下载 macOS 安装包（最简单，推荐）

1. 前往本仓库的 **[GitHub Releases](https://github.com/xt-felix/agy-orbit/releases)** 页面，下载最新的 **`Orbit-macOS-arm64.dmg`**。
2. 双击 `.dmg`，把 **`Orbit.app`** 拖进 **`Applications`（应用程序）** 文件夹。
3. **首次打开提示处理（重要）**：因为本开源项目目前使用免费本地自签名（尚未接入 Apple 付费公证），首次双击若 macOS 提示“无法验证开发者”或“文件已损坏”，在终端执行这一行命令放行即可：
   ```bash
   xattr -cr /Applications/Orbit.app
   ```
4. 按 **`⌘ + Space`** 输入 **`orb`** 回车，即可启动 **Orbit**！

#### 方式 B：从源码一键编译并安装到 `/Applications`（约 15 秒）

```bash
git clone https://github.com/xt-felix/agy-orbit.git
cd agy-orbit
pnpm install
pnpm install:mac
```

执行完毕后会自动生成 `dist/macos/Orbit-macOS-arm64.dmg` 并直接安装到 **`/Applications/Orbit.app`**。

#### 方式 C：纯 Web 浏览器模式（支持 macOS / Linux）

如果你偏好在 Chrome / Arc 中使用，或在 Linux 上运行：

```bash
pnpm install
pnpm build
pnpm start
# 浏览器打开 http://127.0.0.1:3789
```

还可以把内置启动脚本软链为全局命令，在任意项目目录一键打开：

```bash
ln -sf "$(pwd)/bin/agy-web.mjs" ~/.local/bin/orbit
orbit .                  # 打开当前目录
orbit ~/Projects/my-app  # 打开指定目录
orbit -d .               # 后台常驻运行
orbit --stop             # 停止后台服务
```

---

## 📖 保姆级使用教程

### 1. 打开任意项目工作区
- **最爽方式（macOS）**：直接把任意项目文件夹**拖到 Dock 上的 Orbit 图标**（或拖进已打开的 Orbit 窗口），立即为该项目新建会话。
- **菜单 / 快捷键**：按 **`⌘O`** 呼出原生 Finder 选目录，或点侧边栏 **`目录…`** 浏览常用/最近工作区（支持 `--add-dir` 附加多目录）。
- **多窗口并行**：按 **`⌘N`** 可同时开多个独立 Orbit 窗口，分别处理不同仓库。

### 2. 多 Agent 并行开发（Git Worktree + 双会话分屏）

想同时让两个 Agent 改同一个 Git 仓库的不同功能，又怕它们互相覆盖文件？按这 4 步走：

1. 点击顶栏右侧 **Git 图标** → 切换到 **`Worktrees`** 子标签。
2. 在顶部输入框填一个新分支名（例如 `feat/auth-guard`），点击右侧 **`分屏`** 按钮。
3. Orbit 会自动在隔离目录检出该分支，并直接把新 Agent 会话打开在**右侧分屏**（左屏继续跑主分支，右屏在隔离分支独立干活，输入框/草稿/模型/权限审批完全隔离）。
4. 完成后点击该 Worktree 的 **`Diff`** 审查全部改动，确认无误点 **`合并回主分支`**（支持合并前自动提交、合并后自动清理临时目录与分支；若遇代码冲突会自动 `git merge --abort` 保护主分支干净）。

> 也可以在任意时候点击顶栏的 **`分屏`** 图标，或悬停左侧任意历史会话点击分屏小图标，把任意两个会话并排对比；右键/点击 `⇄` 可左右互换主副会话。

### 3. 代码改坏了？1 秒无侵入回滚（Checkpoints）
- 每次你发送指令让 Agent 干活前，Orbit 都会用底层 **`git write-tree`** 默默存一份快照（**不产生任何垃圾 Git Commit，不碰你的 `git stash` 和暂存区**）。
- 对某轮修改不满意？直接点击对话卡片或 **Git → `快照`** 里的 **`回滚到此快照`**，工作区瞬间恢复原样；回滚前还会自动留一份“回滚前备份”，不怕手滑。

### 4. 对话输入与高效联动
- 输入 **`/`**：实时模糊补全所有 Antigravity Slash Commands 与 Skills（如 `/plan`、`/compact`）。
- 输入 **`@`**：模糊搜索并附加工作区文件作为精准上下文。
- **`⌘V` 粘贴截图 / 拖拽图片**：直接把报错截图或设计稿丢给 Agent。
- **编辑器 / 终端联动**：
  - 在右侧 **Explorer & Editor** 选中任意几行代码，点工具栏即可带文件路径与行号一键发给 Agent。
  - 在底部 **Terminal（`Ctrl+\``）** 运行构建/测试脚本（自动识别 `package.json` 一键脚本栏），报错里的 `src/foo.ts:42` 可**直接点击跳转到编辑器第 42 行**，也可以一键把终端输出发给 Agent 修 Bug。

### 5. 模型记忆、`cc-switch` 与安全审批
- **模型/思考强度自动记住**：在顶栏切换模型、Thinking Level 或工作模式后，刷新页面、新建会话或重启应用都会自动沿用你上次的选择。
- **审批模式切换**：顶栏 **`Ask / Auto`** 按钮可即时切换手动审批 / 自动放行（无需重启，并自动持久化）；也可以在 **Settings** 里可视化编辑 `permissions.allow / ask / deny` 规则与增删启停 MCP 服务器。
- **`cc-switch` 自动适配**：如果你本机装了 `cc-switch`，Orbit 会自动只读加载配置并在侧边栏左下角提供一键热切；若未安装，则默认使用本机 `~/.gemini` 官方登录态，相关区块会自动隐藏，零干扰。

---

## ⌨️ 快捷键速查

| 快捷键 | 功能 |
| :--- | :--- |
| **`⌘N`** | 新建独立 Orbit 窗口（macOS 桌面端） |
| **`⌘O`** | 通过 Finder 打开项目文件夹（macOS 桌面端） |
| **`⌘P`** | Quick Open：毫秒级模糊快开工作区文件 |
| **`⌘⇧P`** | Command Palette：全局命令面板（分屏、新建 Worktree、切主题、创快照等） |
| **`⌘⇧F`** | Global Search：基于 `ripgrep` 的跨文件全文/正则搜索 |
| **`⌘F`** | 在当前会话内搜索历史消息与工具输出 |
| **`Ctrl + \``** | 展开 / 收起底部内置多标签 PTY 终端 |
| **`⌘S`** | 保存当前 CodeMirror 6 编辑器标签页 |
| **`⌘R` / `⌘+` / `⌘-` / `⌘0`** | 刷新界面 / 放大 / 缩小 / 恢复默认缩放（macOS 桌面端） |

---

## 🛠 自动化测试套件

项目自带 **53 项完全隔离的自动化回归测试**（独立端口 + `os.tmpdir()` 临时沙盒 + `AGY_CLIENT_STATE_DIR`，绝不污染你的真实 `~/.agy-web-client` 和工作仓库）：

```bash
# 快速冒烟测试（安全边界 + 文件 CRUD + Git 读写/检查点 + Worktree 隔离与合并，~15 秒）
pnpm test:smoke

# 全量回归测试（含模型/会话持久化、重启恢复、PTY/ACP 流式、Headless Chrome 双主题 + Worktree/分屏 E2E）
pnpm test:qa
```

---

## ❓ 常见问题 FAQ

<details>
<summary><strong>1. macOS 双击 Orbit.app 提示“无法验证开发者”或“文件已损坏”？</strong></summary>

这是 macOS 对未经过 Apple 付费公证的开源应用的默认拦截机制。在终端执行以下命令清除隔离属性即可正常打开：
```bash
xattr -cr /Applications/Orbit.app
```
</details>

<details>
<summary><strong>2. 启动时一直转圈或提示“未找到 Node.js / ACP 未连接”？</strong></summary>

- 点击启动页的 **「打开运行日志」**（或直接打开 `~/Library/Logs/Orbit/server.log`）查看具体报错。
- 确认终端能正常执行 `node -v`（需 `>= 22.5`）和 `agy --version`。
- 如果 `agy` 尚未登录，可在终端运行一次 `agy` 完成登录，或在 Orbit 左下角点击 **`Sign in`** 填入 API Key。
</details>

<details>
<summary><strong>3. 关闭最后一个窗口后，Orbit 还在顶部菜单栏？</strong></summary>

这是刻意设计的原生桌面行为：关闭窗口不会中断正在后台运行的 Agent 任务。点击顶部菜单栏的 **Orbit 轨道图标** 或 Dock 图标可随时唤回窗口；如需完全退出并关闭本地服务进程，按 **`⌘Q`** 或在托盘菜单点击 **「退出 Orbit」** 即可（会自动清理所有子进程，零残留）。
</details>

<details>
<summary><strong>4. 常用环境变量（进阶配置）</strong></summary>

| 变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `AGY_CLIENT_PORT` | `3789`（桌面端 `3798+`） | 本地服务监听端口 |
| `AGY_CLIENT_CWD` | 启动目录 | 默认工作区路径 |
| `AGY_CLIENT_STATE_DIR` | `~/.agy-web-client` | 偏好、检查点与 Worktree 存储目录 |
| `AGY_BIN` | `agy` | 自定义 `agy` 可执行文件路径 |
| `AGY_CLIENT_SANDBOX` | `0` | 设为 `1` 默认开启 `--sandbox` |
| `AGY_CLIENT_SKIP_PERMISSIONS` | `0` | 设为 `1` 默认开启自动批准 |
</details>

---

## 📄 开源协议与致谢

- 本项目基于 [MIT License](LICENSE) 开源，欢迎提 Issue、PR 与 Fork 二次开发（详见 [CONTRIBUTING.md](CONTRIBUTING.md)）。
- **免责声明**：Orbit 是基于官方公开 ACP 协议（`agy acp`）构建的第三方本地客户端，不内置、不分发任何官方闭源 CLI 二进制文件，需用户自行安装并遵守对应服务条款。
