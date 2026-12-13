# OmniKernel Agent — 系统架构与接口契约规范（`docs/ARCHITECTURE_SPECS.md`）

> 本文档定义 `omnikernel-agent` 的精确数据结构、数据库表结构（DDL）、HTTP/WS 协议、工具总线契约及跨平台（Windows + Linux/Omarchy）运行规范。反重力云端编码时必须严格遵守以下字段名与行为约定，确保前后端与自动化测试零偏差联调。

---

## 一、工程目录结构规范

```text
omnikernel-agent/
├── package.json                       # Node >= 24 ESM 根工程
├── tsconfig.json                      # 严格 TypeScript 配置
├── AGENTS.md / GEMINI.md              # 云端与本地 Agent 自动发现宪法
├── start-desktop.bat                  # Windows 一键拉起 Daemon + 无边框桌面窗
├── scripts/
│   ├── launcher.mjs                   # 跨平台启动器 (Windows / Omarchy Wayland / macOS)
│   ├── install-omarchy.sh             # Omarchy (Arch+Hyprland) Walker 桌面项 + systemd 用户服务 + Hyprland 规则安装器
│   └── verify-phase1.mjs              # Phase 1 全链路真实端到端自动化验收脚本
├── src/
│   ├── config.ts                      # 环境变量、数据目录与安全默认配置加载
│   ├── storage/
│   │   ├── database.ts                # Node 24 原生 node:sqlite (DatabaseSync) 初始化与迁移
│   │   └── session-tree.ts            # Pi 式真树状会话 (id/parent_id, /fork, 祖先链, 剪枝, JSONL 镜像)
│   ├── runtime/
│   │   ├── safety-guard.ts            # 三态权限 + 危险命令/路径逃逸硬拦截 + 审批挂起队列
│   │   ├── pii-redactor.ts            # 发送前本地可逆 PII/密钥脱敏与流式还原
│   │   ├── screenshot.ts              # 跨平台 Chrome/Chromium/Edge --headless=new 0-Token 截屏 + SVG 兜底
│   │   ├── omarchy-theme.ts           # Omarchy ~/.config/omarchy/current/theme/colors.toml 实时监听解析器
│   │   └── worktree-manager.ts        # (Phase 2) 惰性 Git Worktree + Windows NTFS Junction / Linux Symlink + 自动 GC
│   ├── harness/
│   │   ├── core-tools.ts              # 4 原子核心工具 (read_file, write_file, edit_file, run_shell) + Checkpoint 快照
│   │   ├── tool-registry.ts           # Claude Code 式 ToolSearch 零 Schema 延迟工具总线
│   │   ├── agent-loop.ts              # Pi 级 <1,400 Tokens 状态机循环 + Enter 中途注入 + Tab 下轮队列
│   │   └── handoff.ts                 # Amp 式可编辑结构化 Handoff 生成与跨模型新线程迁移
│   ├── providers/
│   │   └── gateway-pool.ts            # OpenAI 兼容网关池 (默认 127.0.0.1:8317/v1) + 多 Key 429 自动 Failover + SSE 解析
│   ├── genes/
│   │   ├── gene-catalog.ts            # 🧬 百家基因元数据注册与热开关管理
│   │   └── orchestrator.ts            # ChatWise 视觉/思考前置 + Antigravity 规划/执行 + Msty 盲测裁判 + /review 交叉审查
│   └── daemon/
│       ├── stream-buffer.ts           # T3 Chat 式流式环形缓冲 (支持按 lastSeq 无损断点续传)
│       └── server.ts                  # 随机 Bearer Token 强鉴权 HTTP + WS 守护进程 + /sandbox + /mobile
├── web/                               # React 19 + Vite + Tailwind CSS v4 极速前端
│   ├── package.json
│   ├── vite.config.ts
│   └── src/
│       ├── styles/tokens.css          # 语义 Design Tokens (Obsidian Dark / Paper Light / Omarchy 动态覆写)
│       ├── lib/ws-client.ts           # 鉴权 WS 客户端 + lastSeq 自动断线重连续传
│       ├── lib/local-cache.ts         # IndexedDB 本地优先会话与消息缓存
│       ├── components/
│       │   ├── MemoMarkdown.tsx       # T3 Chat 块级 AST 切分与 React.memo 零重绘渲染器
│       │   ├── TopBar.tsx             # 双态切换 + Token 显微镜 + 基因仓/遥控/设置入口
│       │   ├── InboxTreeSidebar.tsx   # Agent Manager 收件箱 + Pi 可视化 /fork 会话分叉树
│       │   ├── DualComposer.tsx       # Codex 式 Enter 中途注入 / Tab 下轮队列输入框
│       │   ├── CommandBlock.tsx       # Warp 式可折叠分块命令输出卡片
│       │   ├── PlanReviewCard.tsx     # Antigravity 式行内批注计划审阅卡
│       │   ├── HandoffModal.tsx       # Amp 式可编辑结构化交接弹窗
│       │   ├── SplitArenaView.tsx     # Msty 式 2-4 模型并排盲测 + Monitor 裁判点评
│       │   ├── VisualSandboxPane.tsx  # SEP-1865 / Live 实时画布 + 前后对比滑块 + 独立窗口弹出
│       │   ├── DiffReviewPane.tsx     # Review Queue 内联 Diff + 异构模型 /review 按钮 + Checkpoint Undo
│       │   ├── ApprovalBanner.tsx     # Safety Guard 高危审批拦截卡
│       │   ├── GeneMatrixDrawer.tsx   # 🧬 百家基因热插拔开关仓
│       │   ├── GatewaySettings.tsx    # 8317 网关池、显式角色路由、预算与主题设置
│       │   └── MobileCompanion.tsx    # 📱 手机局域网扫码审批与进度伴侣页 (/mobile)
│       └── App.tsx
└── src-tauri/                         # (Track B) Tauri v2 跨平台原生外壳 (Windows .exe + Linux/Omarchy AppImage)
```

---

## 二、SQLite 数据库 Schema（`node:sqlite`）

所有本地状态存于 `${OMNIKERNEL_DATA_DIR}/omnikernel.db`（WAL 模式开启，保证高并发读写不锁库）：

```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- 1. Spaces 项目空间 (借鉴 Devin Desktop)
CREATE TABLE IF NOT EXISTS spaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  workspace_path TEXT NOT NULL,
  memory_bank_md TEXT DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 2. 会话主表 (配合 Agent Manager 收件箱状态)
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'idle', -- idle | running | awaiting_approval | completed | error
  active_leaf_id TEXT,                 -- 当前选中的树状会话叶节点 ID
  ui_mode TEXT NOT NULL DEFAULT 'control', -- control | visual
  permission_mode TEXT NOT NULL DEFAULT 'workspace', -- readonly | workspace | auto
  model_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 3. 真树状消息节点表 (借鉴 Pi Session Tree, 支持任意节点 /fork 与剪枝)
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  parent_id TEXT,                      -- NULL 表示根节点; 非空指向父消息形成真树
  branch_label TEXT,                   -- 可选分支名称
  role TEXT NOT NULL,                  -- user | assistant | tool | system_note | plan
  content TEXT NOT NULL,
  tool_calls_json TEXT,
  tool_call_id TEXT,
  model_used TEXT,
  prompt_tokens INTEGER DEFAULT 0,
  completion_tokens INTEGER DEFAULT 0,
  cached_tokens INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_session_parent ON messages(session_id, parent_id);

-- 4. 文件快照表 (借鉴 Claude Code / OpenCode Checkpoint 秒级 Undo)
CREATE TABLE IF NOT EXISTS checkpoints (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  message_id TEXT,
  file_path TEXT NOT NULL,
  existed_before INTEGER NOT NULL,     -- 0 = 新建文件, 1 = 已有文件
  previous_content TEXT,
  new_content TEXT,
  created_at INTEGER NOT NULL
);

-- 5. 安全熔断审批表 (防止 Cowork 误删事故)
CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  tool_name TEXT NOT NULL,
  args_json TEXT NOT NULL,
  risk_reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | approved | rejected
  decision_note TEXT,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);

-- 6. 视觉画布工件与步骤截图表
CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  category TEXT NOT NULL,              -- web | game | poster | motion | blueprint
  entry_file TEXT NOT NULL,
  step_index INTEGER NOT NULL DEFAULT 1,
  step_caption TEXT,
  snapshot_path TEXT,                  -- 本机 0-Token 无头截屏 PNG 路径
  created_at INTEGER NOT NULL
);

-- 7. 费用与 Token 透明账本 (支持单日费用熔断)
CREATE TABLE IF NOT EXISTS usage_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  role_tag TEXT NOT NULL,              -- chat | planner | executor | reviewer | arena | judge
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  cached_tokens INTEGER NOT NULL DEFAULT 0,
  estimated_usd REAL NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- 8. 键值对配置与基因状态表 (网关池、显式角色路由、基因开关、预算)
CREATE TABLE IF NOT EXISTS kv_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
```

---

## 三、HTTP REST 与 WebSocket 断点续传协议

### 3.1 安全鉴权规范（防 OpenCode 4096 RCE）
- 除静态前端资产（`GET /`、`/assets/*`）与健康检查（`GET /healthz` 仅返回 `{ "ok": true }`，不泄任何状态）外，**所有 `/api/*` 与 `/ws` 请求必须携带鉴权凭证**：
  - HTTP Header: `Authorization: Bearer <token>`（或仅对 `/sandbox/:id` 与 `/ws` 允许 query `?token=<token>`）；
  - 校验 `Origin` 仅允许本机回环或显式开启手机遥控时的局域网白名单；未鉴权一律返回 `HTTP 401`。

### 3.2 核心 REST 端点
| 方法与路径 | 说明 |
| :--- | :--- |
| `GET /api/bootstrap` | 返回 Spaces、Sessions（含收件箱计数）、Genes 状态、模型路由配置、当前主题（含 Omarchy 调色板）、Token 预算概况 |
| `POST /api/spaces` / `POST /api/sessions` | 创建项目空间与会话 |
| `GET /api/sessions/:id/tree` | 返回完整树状节点列表与 `active_leaf_id` |
| `POST /api/sessions/:id/fork` | `{ fromMessageId, branchLabel? }` 从任意节点开辟新分支 |
| `POST /api/sessions/:id/send` | `{ content, mode?: 'normal' | 'inject' | 'queue', roleOverride?, modelOverride? }` 支持普通发送、**Codex 中途注入 (`inject`)** 与 **下轮队列 (`queue`)** |
| `POST /api/sessions/:id/handoff/draft` | 调用 `handoff.ts` 起草 Amp 式可编辑交接书 |
| `POST /api/sessions/:id/handoff/commit` | `{ markdown, targetModelId?, targetSpaceId? }` 基于编辑后的交接书开启全新洁净会话 |
| `POST /api/sessions/:id/review` | 调用异构审查模型对当前会话的未撤销 Diff 执行 `/review` 交叉挑刺 |
| `POST /api/arena/run` | `{ prompt, modelIds: string[], blind: boolean, judgeModelId?: string }` 并发启动 2–4 模型 Split Arena 盲测 |
| `POST /api/approvals/:id/decide` | `{ decision: 'approved' | 'rejected', note?: string }` 审批挂起的高危命令或计划 |
| `POST /api/checkpoints/:id/undo` | 秒级回滚指定文件快照 |
| `GET /api/gateways/models` | 实时探测 `8317` 及自定义网关的 `/v1/models` 列表与延迟 |
| `GET /api/genes` / `PATCH /api/genes/:id` | 查询并热开关百家基因模块 |
| `GET /api/mobile/pairing` | 生成局域网/Tailscale 手机扫码连接 URL 与临时授权码 |
| `GET /sandbox/:artifactId` | 在隔离沙盒响应头下提供视觉作品实时交互预览 |
| `GET /snapshots/:filename` | 提供本地无头截屏 PNG 文件 |

### 3.3 WebSocket 流式断点续传协议（`Resumable Streams`）
- 客户端连接：`ws://127.0.0.1:<port>/ws?token=<token>&sessionId=<id>&lastSeq=<n>`
- Daemon 的 `StreamBuffer` 为每个会话维护最近 `2,000` 条带单调递增序号 `seq` 的结构化事件：
  ```ts
  export type StreamEvent = {
    seq: number;
    sessionId: string;
    timestamp: number;
    type:
      | 'run.started'
      | 'text.delta'
      | 'thinking.delta'
      | 'tool.started'
      | 'tool.output'
      | 'tool.finished'
      | 'approval.requested'
      | 'approval.resolved'
      | 'plan.proposed'
      | 'artifact.updated'
      | 'metrics.tokens'
      | 'queue.updated'
      | 'theme.omarchy_updated'
      | 'run.finished'
      | 'run.error';
    payload: Record<string, unknown>;
  };
  ```
- 重连时只要传入上次收到的 `lastSeq`，Daemon 自动按顺序补发 `seq > lastSeq` 的全部事件后再无缝切入实时流，实现刷新页面/切手机端零丢字。

---

## 四、微内核冷启动与 `ToolSearch` 协议

1. **4 原子核心工具**（直接注入初始工具表）：
   - `read_file({ path, startLine?, endLine? })`
   - `write_file({ path, content })`
   - `edit_file({ path, target, replacement })`
   - `run_shell({ command, cwd?, timeoutMs? })`
2. **第 5 个元工具 `tool_search({ query, limit? })`**（仅 ~65 tokens）：
   - 当存在已启用的扩展基因/MCP 工具时，系统提示词末尾仅追加极简工具名称清单（无参数 Schema，几乎零开销）；
   - 模型调用 `tool_search("arena")` 或 `tool_search("screenshot")` 时，`ToolRegistry` 返回匹配工具（最多 5 个）的完整 JSON Schema 并在本轮会话中激活其执行权限。
3. **Token 预算硬校验**：`estimateColdStartTokens()` 计算 `baseSystemPrompt + coreToolsSchema`，自动化测试强制断言 `< 1,400` Tokens。

---

## 五、Omarchy（Arch Linux + Hyprland）专项适配规范

1. **主题实时联动（`src/runtime/omarchy-theme.ts`）**：
   - 自动检测 `process.platform === 'linux'` 且存在 `~/.config/omarchy/current/theme/colors.toml`（兼容 `/usr/share/omarchy/themes` 回退）。
   - 解析 TOML 键值（`background`, `foreground`, `accent`, `color0`..`color15`）映射为前端语义 CSS 变量，并通过 `fs.watch` 监听目录软链接变更实现毫秒级热更新。
2. **Wayland 原生启动器（`scripts/launcher.mjs`）**：
   - 检测到 `WAYLAND_DISPLAY` 或 `XDG_CURRENT_DESKTOP=Hyprland` 时，启动 Chromium/Brave/Chrome 桌面无边框窗口自动注入 `--ozone-platform=wayland --enable-features=UseOzonePlatform`。
   - 对 Tauri v2 二进制包装启动自动配置 `GDK_BACKEND=wayland`，并提供 `WEBKIT_DISABLE_COMPOSITING_MODE=1` 兼容选项防止部分显卡在 Hyprland 下黑屏。
3. **一键融入 Omarchy 生态（`scripts/install-omarchy.sh`）**：
   - 生成 `~/.local/share/applications/omnikernel-agent.desktop`（立即可被 **Walker `Super + Space`** 搜索唤出）；
   - 安装 `~/.config/systemd/user/omnikernel-daemon.service`（开机自启后台守护进程，关窗任务不死）；
   - 输出推荐的 Hyprland `windowrulev2` 与快捷键片段（如 `bind = SUPER SHIFT, A, exec, ...`）。
