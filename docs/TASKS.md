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
- [x] **Track B — Tauri v2 原生外壳 (`src-tauri/`)**：包装 `web/dist` + 托管 Node 24 Daemon Sidecar，在 Linux/Omarchy 自动配置 Wayland 参数与图标，跑通 `.github/workflows/release-desktop.yml` 自动产出 Windows `.exe`/NSIS 安装包与 Linux `.AppImage`/`.deb` + Arch `PKGBUILD`

---

## Phase 3：开放生态互联与按需重装能力

- [x] **ACP（Agent Client Protocol）外部 Worker 接入槽**：统一编排本机已装的 Claude Code / Codex / OpenCode CLI
- [x] **按需唤醒 + 闲置 3 分钟自动休眠的 LSP 诊断自纠错闭环**（根治常驻吃 1.2GB 内存痛点）
- [x] **本地透明分块 RAG 调试器**（支持 PDF/Markdown 溯源引用与分块可视化，默认休眠占 0 内存）

---

## 2026 增量能力路线图（Wave 1 – Wave 7，全 29 项能力 + Freefall + `/honest` 集齐）

> 所有可选扩展包在冷启动时均保持 **0 Schema Token**（懒加载）；凡涉及外部网络、桌面操控、音频设备或外部协议的包默认处于**关闭态（`enabled: false`，空闲 0 外联、0 遥测）**，仅在用户显式启用后按需生效。

### Wave 1：可执行内核底座（Pack 01–04, 15, 23–24）
- [x] **状态化可验证执行内核与微美元预算预占**：`RoleRequestService` 显式路由与并发预算扣减、防超支熔断、RBAC 令牌隔离与 Recipe v2 确定性工作流（`scripts/verify-wave1.mjs`）

### Wave 2：大文档与引用溯源（Pack 05–08）
- [x] **流式分块上传、大输出对象溢出与版本化引用溯源**：避免巨型输出污染上下文，支持文档解析适配器、对象存储引用与版本化来源追踪（`scripts/verify-wave2.mjs`）

### Wave 3：技能信任、访谈、受控联网与长期记忆（Pack 09–11, 13–14）
- [x] **声明式 `SKILL.md` 信任校验、`/grill-me` 需求访谈、受控 `/research` 联网检索（默认关闭）与跨会话长期记忆库**（`scripts/verify-wave3.mjs`）

### Wave 4：本地调度、只读 `/swarm`、隔离浏览器与 Freefall 流畅安全交互（Pack 16–20 + Freefall）
- [x] **本地定时调度器、只读 `/swarm` 多角色并行调查、隔离浏览器与 Freefall 流式动作 DSL / 键鼠让权急停**（`scripts/verify-wave4.mjs`）

### Wave 5：交互终端 + LivePilot 桌面操控 + 离线语音（Pack 25, 26, 27）
- [x] **可重连交互式 PTY 终端（Pack 25，零 Node C++ native addon）**：Rust `src-pty-helper`（`portable-pty`）与跨平台受控进程桥接、按序号重连不重放写入、`resize` / `Ctrl+C` / Takeover 立即清零代理输入、密码提示遮蔽、代理命令强制经 `SafetyGuard` 审批；前端懒加载终端视图
- [x] **Freefall 风格原生桌面操控 LivePilot Sidecar（Pack 26，默认关闭基因 `live_pilot`）**：`src/runtime/live-pilot-bridge.ts`，平台分层能力探测与诚实降级（严禁盲点全局坐标）、流式动作 DSL、双击 `Esc` 急停、键鼠物理触碰即刻暂停清零队列、切窗/失焦/锁屏/密码框零截图、高危动作强制 `SafetyGuard` 审批
- [x] **可插拔离线语音输入（Pack 27，默认关闭基因 `voice_input`）**：`src/runtime/voice-adapter.ts` 与前端 `DualComposer` 说话按钮（Web Speech 优先，预留本地 `whisper.cpp` 与网关 `/audio/transcriptions`），转写仅落入草稿输入框绝不自动发送、停止立即释放且不留存原音（`scripts/verify-wave5.mjs`）

### Wave 6：仓库符号地图 + 本地模型 TTL + `/honest` + 统一设置中心（Pack 12, 22 + `/honest` + Settings UX）
- [x] **`/honest` 严格求真与阻塞即时反馈模式（别名 `/strict`，默认关闭、冷启动 0 额外 Token）**：按会话持久化，开启时动态注入求真协议并在工具报错/拦截/空检索/截断时附加 `[STRICT_HONESTY_SIGNAL]` 强信号；前端快捷芯片与补全同步支持
- [x] **仓库符号地图（Pack 12，懒加载基因 `repo_map`）**：`src/ecosystem/repo-map.ts` 与 `get_repo_map` 工具，优先复用 `LspManager`，LSP 关闭时诚实降级并标记 `degraded: true`；前端文件浏览器增加符号列表与行号跳转
- [x] **本地模型驻留与空闲回收（Pack 22，懒加载基因 `local_model_lifecycle`）**：`src/providers/local-model-lifecycle.ts`，支持 LM Studio / Ollama 驻留状态与按秒 TTL 自动回收，严格仅回收本客户端加载实例（绝不卸载外部客户端实例），普通 `8317` 网关自动隐藏
- [x] **统一设置中心升级（`GatewaySettings.tsx`）**：补齐本地模型驻留/TTL、能力与工具源（Docling / 搜索源 / 语音适配）、权限预设直白说明、新会话默认 `/honest` 与严格预算开关（`scripts/verify-wave6.mjs`）

### Wave 7：全生态收官 — IM 外部入口 + A2A v1.0 + MCP Apps（Pack 28, 21, 29）
- [x] **IM 外部任务入口（Pack 28，默认关闭基因 `im_bridge`）**：`src/ecosystem/im-bridge.ts` + SQLite 迁移表 `im_channels` / `im_cursors` / `im_inbox_drafts`，默认关闭零外联；支持 Telegram 长轮询与 Webhook/Discord、一次性配对码、发送人白名单与吊销、防丢信原子游标与幂等去重、本地待审草稿收件箱与回传前本地预览确认；IM 身份强制 `403` 禁止审批任何高危操作
- [x] **A2A v1.0 跨实现任务交接桥（Pack 21，默认关闭基因 `a2a_bridge`）**：`src/ecosystem/a2a-bridge.ts` + 懒加载工具 `a2a_dispatch` / `a2a_status` / `a2a_cancel`，仅对接用户显式配置的远端端点（独立凭证、严禁透传主 Bearer Token）；支持共享 `contextId` 并行任务、`input-required` 补充输入、远端拒绝、跨任务 Artifact `403` 归属隔离及断线取消标为 `needs_reconcile`
- [x] **MCP Apps 工具自带交互视图（Pack 29，默认关闭基因 `mcp_apps`）**：升级 `mcp-client.ts` 与 `routes/sandbox.ts`，仅协商可信 Server 的只读 `ui://` 资源，以无 `allow-same-origin` 严格 CSP + 每次渲染独立 `nonce` + 临时票据挂载隔离 iframe（零主令牌、剥离外链/脚本、禁止 Tauri IPC 与直调工具）；跨实例消息 `403` 拒绝，宿主动作转发强制重走 `SafetyGuard` 审批，不支持隔离时自动回退纯文本渲染
- [x] **设置中心「集成与通道」与 `EcosystemPanel` 补齐 + 全仓库 13 项终极回归门禁全部通过**（`scripts/verify-wave7.mjs` + `verify-phase1~3` + `verify-wave1~6` + `verify:ui`）

### Wave 8 · 对话检索、临时侧问与重复调用保护

- [x] 两种模式共用当前分支搜索和提问目录，保留原有全局快捷键与分支树。
- [x] 实现只读临时侧问、可信技能按轮加载和本机发送键偏好。覆盖费用、消息隔离、技能变更失效与输入法合成事件。
- [x] 连续第三次同参工具调用前申请一次性审批，拒绝时终止本轮，原危险操作检查继续生效。
- [x] 增加 `verify-wave8.mjs` 和桌面包校验脚本，更新 CI 及发布矩阵。详见[选型和验收方法](./WAVE8_SELECTION.md)。

### Wave 9 · 桌面设置实效与主播模式

- [x] 修复旧配置密钥回传、OpenAI 根地址处理与输出上限。增加跨服务重启的升级对照，普通 PR 不使用真实密钥。
- [x] 接通对话偏好、逐次审核、记忆工具边界、真实分支压缩、侧问上下文和只读子代理上限。对照捕获的模型请求与预算记录。
- [x] 连接录音、转写目标、MCP 搜索工具名、模型单价和单次试发。保留现有权限与费用限制。
- [x] 八页设置共用搜索。增加主播模式、密钥粘贴拦截、阅读与滚动偏好、窗口和系统提醒。补充双语斜杠指令说明。
- [x] 将 `verify-settings-upgrade.mjs`、`verify-wave9.mjs` 和 Windows 便携包 WebView2 检查纳入云端工作流。详见[桌面版设置实效与取舍](./WAVE9_DESKTOP_AUDIT.md)。

### Wave 10 · 桌面工具与设置

- [x] 提供 ECPA 本地代理预设、仅本次运行的密钥和基于已保存模型的临时聊天。区分服务商配置、模型列表与试发结果。
- [x] 设置分为九页。增加跟随系统、高对比度、快捷键改绑和按键查找。窄窗口保留侧栏中的操作和草稿。
- [x] 复用项目及个人技能目录。预览后按版本信任，移除保留原文件。通过浏览器直接填写、点击，变更后要求重新选择。
- [x] 接入 Windows 单窗口控件。用户指定窗口并逐次批准，模型只提议。验证拒绝、批准、读回、急停和主播模式撤销。
- [x] CI 接入 `verify-wave10.mjs` 和 Windows 原生测试。发布包包含浏览器驱动，核对便携版、安装器和 Omarchy 资源。详见[去重依据与使用条件](./WAVE10_DESKTOP_AUDIT.md)。

### Wave 11 · 项目、模型和桌面偏好

- [x] 侧栏新建项目、项目外聊天、临时聊天、全文查找、置顶、归档和恢复，分开保存草稿与项目指令。
- [x] 按模型列出推理级别。验证会话覆盖、角色设置、速度计价、公开摘要和 Persistent 工具往返。
- [x] 按用途整理设置与快捷键，接入本机外观、编辑器、通知、权限、启动、语音和归档偏好。
- [x] 通过本机真实服务与浏览器测试，将 Wave 11 加入双平台 CI 和桌面发布。平台依赖和模拟边界见[桌面功能与验证说明](./WAVE11_DESKTOP_AUDIT.md)。
- [x] 0.3.4 检查选模型后立即发送、超时取消、跨聊天独立保存、失效模型保留提示和更换模型后的试发结果。另测浅色和深色的独立字体设置、跟随系统模式和重启恢复。
