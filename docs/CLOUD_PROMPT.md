# 反重力云端（Antigravity Cloud）一键开工提示词（`docs/CLOUD_PROMPT.md`）

在 **Antigravity Cloud** 打开本仓库 `daodeqing/omnikernel-agent` 后，直接复制以下对应阶段的提示词发送，即可驱动云端自主完成编码、视觉实现、跨平台适配、自动化验收与编译。

---

## 一、Phase 1 全自动编码 + 验证一键开工 Prompt（推荐首条发送）

```text
/goal 请先完整阅读仓库内的 AGENTS.md、GEMINI.md、.agents/skills/cloud-build-omnikernel/SKILL.md、docs/ARCHITECTURE_SPECS.md、docs/UI_DESIGN_SPEC.md、docs/IMPLEMENTATION_PLAN.md 和 docs/TASKS.md。

请严格按照上述全部架构契约、视觉设计规范与安全红线，完整实现并验证 Phase 1（任务清单 1.1 至 1.8 的每一项）：
1. 基于 Node.js >= 24（原生 node:sqlite，零 C++ native addon）构建四层微内核守护进程（< 1,400 Tokens 冷启动、ToolSearch 零 Schema 延迟注册表、Pi 真树状 /fork 会话、Codex Enter 中途注入 / Tab 下轮队列、Amp 可编辑 Handoff、Cowork 级安全熔断、本地可逆 PII 脱敏、8317 网关池 + 429 Failover、Msty 2-4 模型盲测 + 裁判、异构模型 /review、T3 式 lastSeq 断点续传与防 RCE 鉴权）。
2. 严格按 docs/UI_DESIGN_SPEC.md 构建 20ms 级 React 19 + Vite + Tailwind v4 双态前端（默认「🛠️ 掌控态」，一键切「🎨 创造态」，含 MemoMarkdown 块级记忆化、Token 显微镜、可视化分叉树、Warp 命令块、计划行内批注、Live 视觉沙盒与前后对比滑块、百家基因开关仓、/mobile 手机扫码伴侣页），并重点保障 Omarchy（~/.config/omarchy/current/theme/colors.toml 实时主题同步 + Hyprland 600px 半屏平铺响应式 + scripts/install-omarchy.sh）。
3. 编写并跑通真实端到端验证脚本 scripts/verify-phase1.mjs，确保 npm run typecheck、npm run build 和 node scripts/verify-phase1.mjs 全部零错误通过，更新 docs/TASKS.md 勾选状态，最后提交干净的 commit。
```

---

## 二、Phase 2 + Tauri v2 云端编译 Windows `.exe` 与 Linux/Omarchy 原生包 Prompt

```text
/goal Phase 1 已验收通过。请阅读 docs/TASKS.md 的 Phase 2 清单与 .github/workflows/release-desktop.yml，依次完成：
1. 实现惰性 Git Worktree 物理隔离（含 Windows NTFS Junction / Linux Symlink 秒级零拷贝共享 node_modules 及磁盘自动 GC）、Pi 进程内 TS 扩展 /reload 热重载、Claude 3 层确定性 Hooks、Goose YAML Recipes 引擎与 Script Mode 隔离沙箱，并补充自动化验证脚本 scripts/verify-phase2.mjs 全部跑通。
2. 创建轻量 Tauri v2 原生桌面外壳（src-tauri/），内嵌 web/dist 并托管本地 Daemon 生命周期，同时为 Linux/Omarchy 做好 Wayland 运行包装与 Arch PKGBUILD 模板，确保 .github/workflows/release-desktop.yml 能在 GitHub Actions 上成功编译产出 Windows .exe/NSIS 安装包与 Linux AppImage/deb。
```
