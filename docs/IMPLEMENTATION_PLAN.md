# OmniKernel Agent — 八维深度优化与分期实施方案（`docs/IMPLEMENTATION_PLAN.md`）

> 本文档已整合用户最终拍板决策：**MIT 公开仓库（`daodeqing/omnikernel-agent`）**、**默认「🛠️ 掌控态」（一键切「🎨 创造态」）**、**双轨交付（Node 24 守护进程 + 20ms 前端 + 无边框桌面窗 + GitHub Actions 自动编译 Tauri v2 Windows `.exe` & Linux/Omarchy 包）**、以及 **Omarchy（Arch + Hyprland + Wayland）全局主题与平铺窗口深度适配**。
> 全量 29 款标杆客户端实测特性精选库见 [`CLIENT_BENCHMARK_MATRIX.md`](./CLIENT_BENCHMARK_MATRIX.md)；精确接口与数据库契约见 [`ARCHITECTURE_SPECS.md`](./ARCHITECTURE_SPECS.md)；完整页面与视觉规范见 [`UI_DESIGN_SPEC.md`](./UI_DESIGN_SPEC.md)。

---

## 一、核心架构破局：微内核 + 零膨胀基因卡槽

从 29 款客户端（含 Feedback Bench 1.1 的 785,269 条社区发帖）的成败复盘可见：大单体功能缝合必导致内存黑洞、Token 腐化与界面臃肿（Open WebUI / Orca / Cherry v2 / Claude Desktop 内存泄漏均为前车之鉴）。

**OmniKernel Agent** 采用四层微内核解耦架构：
1. **L1 安全守护进程（Node.js v24 + 原生 `node:sqlite`）**：零 Electron、零遥测、强制随机 `Bearer Token` 防 RCE、流式环形缓冲支持按 `lastSeq` 断点续传、Cowork 级危险命令硬熔断与本地可逆 PII 脱敏。
2. **L2 极简微内核（Pi `<1,400 Tokens` + Claude `ToolSearch`）**：冷启动仅常驻 4 把原子工具与真树状 `/fork` 会话引擎；其余全部进阶能力封装为**零初始 Schema Token 的热插拔基因卡槽**，按需唤醒、用完休眠。
3. **L3 异构算力路由中枢（原生 `8317` CLIProxyAPI 兼容）**：多 Key 池化与 429 自动故障转移、显式角色分工（Planner / Executor / Reviewer / Vision Helper / Monitor Judge）、2–4 模型 Split Arena 盲测、Amp 可编辑结构化交接（Editable Handoff）。
4. **L4 20ms 极速双态控制面（Windows + Omarchy Wayland + 手机伴侣）**：IndexedDB 本地优先 + Markdown 分块记忆化零重绘；默认 **🛠️ 掌控态**，一键切 **🎨 创造态**；自动同步 **Omarchy `colors.toml` 全局主题**并适配 Hyprland 动态平铺。

---

## 二、八大工程维度优化总览

1. **上下文与 Token 主权**：冷启动 `<1,400 Tokens` 硬指标、`ToolSearch` 零 Schema 延迟加载（削减 85% 工具税）、Pi 真树状 `/fork` 消灭上下文泥沙、Amp 可编辑 Handoff 取代黑盒压缩、Phase 2 加入 Factory/Pi `Script Mode` 沙箱批处理。
2. **降审查税（Review Tax）微交互**：Codex `Enter` 中途温和注入 / `Tab` 下轮队列、Kiro/Antigravity 行内批注 Plan 审批、Cursor/Codex Review Queue 内联 Diff + 异构模型 `/review` 交叉挑刺、Warp 分块命令卡片、Checkpoint 秒级文件 Undo。
3. **双态视觉造物面**：默认 `🛠️ 掌控态` + 一键 `🎨 创造态`（彻底规避 Cursor 3 强制隐藏代码引发的反噬）；SEP-1865 / Live 沙盒交互画布、本机 Chrome/Chromium/Edge 0-Token 无头截屏与前后对比滑块、一键弹出独立桌面微应用。
4. **算力透明与 `8317` 生态原生融合**：开箱适配 `http://127.0.0.1:8317/v1` 及任意 BYOK 协议；429 静默故障转移；ChatWise 视觉/思考前置路由；Msty 2–4 模型同屏盲测 + 旁听裁判；Kilo/TypingMind 实时 Token、Cache 命中率与单日预算硬熔断。
5. **多 Agent 异步指挥中心与物理隔离**：Devin/Antigravity 异步任务收件箱 + Spaces 项目空间 + Memory Bank；Phase 2 落地惰性 Git Worktree 隔离（Windows 采用 NTFS Junction / Linux 采用 Symlink 实现 `<0.5s` 零拷贝共享 `node_modules`，附磁盘配额自动 GC 防 500GB 爆盘）。
6. **扩展自进化与确定性 Hooks**：Phase 1 提供可视化「🧬 百家基因插件仓」热开关；Phase 2 落地 Pi 进程内 TS 扩展 `/reload` 会话中途热重载、Claude Code 3 层确定性 Hooks 与 Goose YAML Recipes 引擎；Phase 3 落地 Zed/Devin ACP 外部 CLI 接入槽。
7. **防爆安全、零遥测与跨端续航**：256-bit 随机鉴权 Token 防 RCE；三态权限（只读 / 工作区 / 自动）+ 高危命令与越界写入硬熔断审批；发送前本地 PII/密钥可逆脱敏；100% 默认零遥测；Paseo 风格局域网免账号扫码手机审批伴侣页。
8. **全平台双轨交付（Windows + Omarchy Linux + macOS）**：
   - **Track A（Phase 1 立刻可运行）**：Node 24 Daemon + 20ms React/Vite UI + 跨平台无边框桌面启动器（Windows Edge/Chrome `--app`；Omarchy 自动启用 `--ozone-platform=wayland` + Walker `.desktop` + `systemd --user` 后台服务 + 实时 `colors.toml` 主题同步）。
   - **Track B（GitHub Actions 云端自动编译原生安装包）**：`src-tauri/` 轻量 Tauri v2 外壳（~5MB），通过 `.github/workflows/release-desktop.yml` 自动在云端编译 **Windows `.exe`/NSIS 安装包** 与 **Linux/Omarchy `.AppImage`/`.deb` + Arch `PKGBUILD`**。

---

## 三、三期演进路线图

- **Phase 1（反重力云端首期全自动编码与验通目标）**：完成四层微内核底座、全套 SQLite/JSONL 存储、安全熔断与 PII 脱敏、`<1,400` Tokens 核心循环与 `ToolSearch`、`Enter`/`Tab` 双态输入、可编辑 Handoff、`8317` 网关池与 429 Failover、Split Arena 盲测与裁判、异构 `/review`、20ms 双态完整 UI（含 Omarchy `colors.toml` 实时联动与 Hyprland 断点）、Live 视觉沙盒与无头截屏、手机扫码审批页，以及全链路自动化脚本 `scripts/verify-phase1.mjs`。
- **Phase 2（进阶隔离、自进化与 Tauri 原生编译）**：惰性 Git Worktree + NTFS Junction/Symlink 零拷贝 + 磁盘 GC、Pi 进程内 TS 扩展 `/reload` 热重载、Claude 3 层确定性 Hooks、Goose YAML Recipes、Factory `Script Mode` 沙箱、Herdr 持久化 PTY，以及完成 `src-tauri/` 脚手架触发 GitHub Actions 编译出首个 Windows `.exe` 与 Linux/Omarchy 原生包。
- **Phase 3（大生态互联与按需重装）**：ACP 协议接管外部本地 CLI（Claude Code / Codex / OpenCode）、按需唤醒闲置自动休眠的 LSP 自纠错闭环（告别 1.2GB 常驻内存）、本地透明分块 RAG 调试器。

---

## 四、自动化与跨平台验证策略

1. **云端 CI（Ubuntu + Windows 双矩阵）**：每次推送自动执行 `npm run typecheck`、`npm run build` 与 `node scripts/verify-phase1.mjs`。
2. **核心硬指标断言**（全部由 `verify-phase1.mjs` 真实启服校验）：
   - 冷启动 `System + 4 Core Tools + ToolSearch` 估算值严格 `< 1,400 Tokens`；
   - 无 Token 请求返回 `401`；
   - `/fork` 后新分支祖先链绝不含旧旁支“上下文泥沙”；
   - WS 断连携 `lastSeq` 重连 100% 无损补齐流式事件；
   - `rm -rf` / `Remove-Item -Recurse` / 越界写入被 `safety-guard` 100% 挂起进入待审批；
   - PII 脱敏对 `sk-*` / 手机号出站替换与回包还原 100% 准确；
   - 模拟写入 Omarchy `colors.toml` 触发实时主题变量解析与 WS 广播；
   - 无头截屏支持真实 Chrome/Chromium 并在无浏览器 CI 环境下稳定回退至确定性兜底图。
