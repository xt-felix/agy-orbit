# Contributing to Orbit

感谢你对 **Orbit** 的关注与贡献！欢迎提交 Issue、功能建议或 Pull Request。

## 本地开发环境

### 环境要求
- macOS 13+（原生桌面端编译；纯 Web 版支持 macOS / Linux）
- Node.js `>= 22.5`（后端使用内置 `node:sqlite`）
- `pnpm` (`>= 9`)
- Google Antigravity CLI (`agy`) 已安装并可正常执行 `agy --version`
- 可选：`ripgrep` (`rg`) 用于毫秒级全文搜索

### 常用命令

```bash
# 安装依赖
pnpm install

# 前后端热重载开发（Server: 3789, Vite: 5173）
pnpm dev

# 全量类型检查与生产构建
pnpm typecheck && pnpm build

# 构建 macOS 原生应用 (dist/macos/Orbit.app & .dmg)
pnpm build:mac

# 构建并安装到 /Applications/Orbit.app
pnpm install:mac

# 运行隔离冒烟测试 (~15s，不污染 ~/.agy-web-client)
pnpm test:smoke

# 运行全量回归测试 (53 项，含 Headless Chrome E2E)
pnpm test:qa
```

## 项目结构

```text
├── packages/
│   ├── shared/     # 前后端共享 TypeScript 类型定义
│   ├── server/     # Express + WebSocket + ACP 桥接 / Git / Worktree / Checkpoints / PTY 终端
│   ├── web/        # React 19 + Vite + Tailwind v4 + CodeMirror 6 + xterm.js 前端
│   └── macos/      # 原生 Objective-C (AppKit + WKWebView) macOS 桌面应用壳与图标生成器
├── bin/            # 全局 CLI 启动器 (`orbit` / `agy-web`)
└── scripts/qa/     # 隔离环境自动化 QA 测试套件
```

## 提交规范
- 保持 PR 范围聚焦、通过 `pnpm typecheck && pnpm build && pnpm test:smoke`。
- 涉及安全边界（路径校验、Host/Origin 鉴权、Git 参数转义）或核心状态持久化时，请补充对应 QA 用例。
