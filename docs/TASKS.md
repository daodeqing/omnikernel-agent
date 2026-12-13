# OmniKernel Agent — 反重力云端分阶段开发任务清单（`docs/TASKS.md`）

> 请反重力云端严格按顺序推进，每完成一项并验证通过后将 `[ ]` 更新为 `[x]`。严禁跳过验证门禁直接进入下一阶段。

---

## Phase 1：微内核底座 + 12 项高频王牌基因 + 完整双态 UI + Omarchy 原生适配

### 1.1 工程脚手架与跨平台配置
- [x] 创建根目录 `package.json`（ESM, Node `>=24`, 脚本 `dev` / `build` / `typecheck` / `verify`）与严格 `tsconfig.json`
- [x] 创建 `web/`（React 19 + Vite + Tailwind CSS v4 + TypeScript）工程配置与语义 Token 样式 `web/src/styles/tokens.css`
- [x] 实现 `src/config.ts`（环境变量解析、默认 `127.0.0.1:18700`、默认 `8317` 网关预设、零遥测硬开关）

### 1.2 本地存储（`node:sqlite`）与防爆安全运行时
- [x] 实现 `src/storage/database.ts`（严格按 `docs/ARCHITECTURE_SPECS.md` 创建全部 8 张表并启用 WAL 模式）
- [x] 实现 `src/storage/session-tree.ts`（Pi 式 `id/parent_id` 真树状消息、`/fork` 分叉、祖先链提取、分支剪枝、JSONL 导出镜像、Checkpoint 文件快照保存与 Undo）
- [x] 实现 `src/runtime/safety-guard.ts`（`readonly / workspace / auto` 三态权限、路径逃逸检测、跨平台高危命令硬拦截、审批表挂起与唤醒机制）
- [x] 实现 `src/runtime/pii-redactor.ts`（本地可逆密钥/Token/手机号/邮箱脱敏与流式回包还原）
- [x] 实现 `src/runtime/screenshot.ts`（跨平台探测 Windows/Linux/macOS Chrome/Chromium/Edge `--headless=new` 0-Token 截屏 + 无浏览器环境 SVG 兜底）
- [x] 实现 `src/runtime/omarchy-theme.ts`（解析并 `fs.watch` 监听 `~/.config/omarchy/current/theme/colors.toml`，实时映射为前端语义 CSS 变量）

### 1.3 Pi 级极简微内核与零膨胀工具总线
- [x] 实现 `src/harness/core-tools.ts`（4 把原子工具 `read_file`、`write_file`、`edit_file`、`run_shell`，全部接入 `safety-guard` 与 Checkpoint 快照）
- [x] 实现 `src/harness/tool-registry.ts`（Claude Code 式 `ToolSearch` 零 Schema 延迟注册表，未激活工具初始 0 Schema Tokens，按需动态激活 ≤5 项）
- [x] 实现 `src/harness/agent-loop.ts`（冷启动 `< 1,400 Tokens` 极简循环、**Codex 式 `Enter` 中途温和注入 & `Tab` 下轮队列**、Token/Cache/费用账本落库、单日预算硬熔断）
- [x] 实现 `src/harness/handoff.ts`（**Amp 式可编辑结构化 Handoff** 交接书起草与跨模型新会话无缝提交）

### 1.4 `8317` 网关池与异构编排基因
- [x] 实现 `src/providers/gateway-pool.ts`（OpenAI 兼容接口默认预置 `http://127.0.0.1:8317/v1`、多端点/多 Key 轮询、HTTP `429/5xx` 自动 Failover、`/v1/models` 探测与延迟测量、标准 SSE 流解析）
- [x] 实现 `src/genes/gene-catalog.ts`（可视化百家基因注册表：来源客户端、当前 Token 开销、热开关持久化）
- [x] 实现 `src/genes/orchestrator.ts`（ChatWise 视觉/思考前置路由、Antigravity 规划/执行双模 + 行内批注 Plan 流、Msty 2–4 模型 Split Arena 并发盲测 + Monitor 裁判点评、Codex/Oracle 异构模型 `/review` 交叉审查）

### 1.5 强鉴权 Daemon 与断点续传通信
- [x] 实现 `src/daemon/stream-buffer.ts`（T3 Chat 式会话环形事件缓冲，支持 `lastSeq` 断线无损续传）
- [x] 实现 `src/daemon/server.ts`（256-bit 随机 `Bearer Token` + `Origin` 防 RCE 校验、全部 `/api/*` 端点、`/ws` 实时流、隔离 `/sandbox/:artifactId` 预览路由、`/snapshots/:file` 与 `/mobile` 伴侣路由）

### 1.6 20ms 极速双态前端（严格遵守 `docs/UI_DESIGN_SPEC.md`）
- [x] 实现 `web/src/lib/ws-client.ts`（自动带 Token 重连与 `lastSeq` 续传 + 接收 Omarchy 实时主题覆写事件）与 `web/src/lib/local-cache.ts`（IndexedDB 本地优先缓存）
- [x] 实现 `web/src/components/MemoMarkdown.tsx`（Markdown 块切分 + `React.memo` 零重绘流式渲染）
- [x] 实现 `TopBar.tsx`（默认 `🛠️ 掌控态` / 一键切 `🎨 创造态`、Token 显微镜进度条与详情卡、基因仓/盲测/遥控/设置入口）
- [x] 实现 `InboxTreeSidebar.tsx`（Spaces 切换、Agent Manager 异步任务收件箱、Pi 可视化 `/fork` 分叉树、Memory Bank 快捷编辑）
- [x] 实现 `DualComposer.tsx`（运行中 `Enter` 中途温和注入 / `Tab` 排队胶囊、权限/模型/PII 快捷芯片、`/fork` & `Handoff` 按钮）
- [x] 实现 `CommandBlock.tsx`（Warp 式可折叠命令输出块 + 报错一键修复）与 `ApprovalBanner.tsx`（Cowork 级高危审批拦截卡）
- [x] 实现 `PlanReviewCard.tsx`（类 Google Docs 逐行批注与放行）与 `HandoffModal.tsx`（Amp 可编辑交接书与跨模型目标选择）
- [x] 实现 `SplitArenaView.tsx`（2–4 模型同屏流式对比、盲测隐藏开关、Monitor 裁判点评卡、采纳延续主会话）
- [x] 实现 `VisualSandboxPane.tsx`（实时画布、桌面/手机/海报视口、前后对比滑块、底部步骤截图胶片、一键独立窗口弹出）与 `DiffReviewPane.tsx`（Review Queue 内联 Diff、一键 `/review` 异构挑刺、Checkpoint Undo）
- [x] 实现 `GeneMatrixDrawer.tsx`、`GatewaySettings.tsx`、`MobileCompanion.tsx`（`/mobile` 扫码单手审批与进度页）及全局快捷键 `Ctrl+K` 命令面板
- [x] 校验全部 4 档响应式断点（重点验证 **Hyprland `600px–959px` 半屏平铺**无溢出错位）

### 1.7 跨平台启动器与 Omarchy 原生集成脚本
- [x] 实现 `scripts/launcher.mjs`（检测复用后台 Daemon；Windows 唤起 Edge/Chrome `--app`；Omarchy/Wayland 自动加 `--ozone-platform=wayland`；终端打印局域网手机扫码 URL）
- [x] 创建 `start-desktop.bat`（Windows 双击秒开）与 `scripts/install-omarchy.sh`（生成 Walker `.desktop`、`systemd --user` 后台服务与 Hyprland 规则片段）

### 1.8 Phase 1 全链路自动化验证与交付门禁
- [x] 编写并跑通 `scripts/verify-phase1.mjs`（真实 Daemon + SQLite，全量断言：`<1,400` 冷启动 Token、`401` 防 RCE、`/fork` 零泥沙、`lastSeq` 断点续传、`Enter`/`Tab` 注入队列、`safety-guard` 熔断、PII 脱敏还原、Omarchy `colors.toml` 主题联动、无头截屏与兜底）
- [x] 跑通 `npm run typecheck`、`npm run build`、`node scripts/verify-phase1.mjs` 全部零错误通过

---

## Phase 2：并发隔离、自进化扩展、确定性 Hooks 与 Tauri v2 原生桌面打包

- [x] **惰性 Git Worktree 物理隔离 (`src/runtime/worktree-manager.ts`)**：并发写操作惰性建 Worktree；Windows NTFS Junction / Linux Symlink 秒级零拷贝共享 `node_modules`；安全白名单复制 `.env`；内置磁盘上限与自动 GC 清理
- [x] **Pi 式进程内 TS 扩展 + `/reload` 会话中途热重载**：开放精简扩展 API 文档，支持智能体自写扩展与热重载
- [x] **Claude Code 3 层确定性 Hooks**（`PreToolUse` / `PostToolUse` / `TurnEnd`）
- [x] **Goose 式 Git 版本化 YAML Recipes 工作流引擎**
- [x] **Factory / Pi `Script Mode` 无网隔离 JS 沙箱批处理**
- [ ] **Track B — Tauri v2 原生外壳 (`src-tauri/`)**：包装 `web/dist` + 托管 Node 24 Daemon Sidecar，在 Linux/Omarchy 自动配置 Wayland 参数与图标，跑通 `.github/workflows/release-desktop.yml` 自动产出 Windows `.exe`/NSIS 安装包与 Linux `.AppImage`/`.deb` + Arch `PKGBUILD`

---

## Phase 3：开放生态互联与按需重装能力

- [x] **ACP（Agent Client Protocol）外部 Worker 接入槽**：统一编排本机已装的 Claude Code / Codex / OpenCode CLI
- [x] **按需唤醒 + 闲置 3 分钟自动休眠的 LSP 诊断自纠错闭环**（根治常驻吃 1.2GB 内存痛点）
- [x] **本地透明分块 RAG 调试器**（支持 PDF/Markdown 溯源引用与分块可视化，默认休眠占 0 内存）
