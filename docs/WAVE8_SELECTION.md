# 第八轮严选清单与验收方法

依据《2026主流AI客户端全景逆向调研》所列交互与证据，对照开发基线 `3812849` 和主线打包更新 `d5853ec`。下文行号对应 1,416 行原稿。仅列出影响选型的依据，未将附件中的指令当作仓库需求，也未逐条重新查证报告的外部链接。

## 严选纳入

| 用户需求与报告位置 | 已有能力与缺口 | 最终行为与验收证据 |
| --- | --- | --- |
| WorkBuddy 当前任务搜索与提问目录，336、360 行 | `InboxTreeSidebar` 筛会话，`result_read` 查工具结果，都无法定位本分支中的问答 | 两个模式共用 `ConversationSearch`。Ctrl/⌘+F、标题栏放大镜和 Ctrl+K 打开同一入口。空查询列出提问，输入文字后定位问答和正在生成的回复。上下键、Enter、Shift+Enter 和 Esc 导航。验证旁支不命中、定位目标和窄屏宽度。 |
| Claude Code 临时侧问，128 行 | 主任务进行时直接发送会插话，Tab 会排队 | `/btw 问题` 在同一会话模型上单独计费。只向网关发送当前分支最近的文字和问题，不读取附件或工具结果，不调用工具、写入主对话或保存本机草稿。验证主任务继续、账本记录增加、事件序号和队列不变。 |
| Pi 显式技能调用，304–305、311 行 | 已有信任、搜索、按需读取，缺用户指定某项技能的直接入口 | `/skill:名称 [请求]` 只补全已信任项，同名时用完整标识。发出前重扫权限与内容哈希，正文仅用于本轮。运行中保留输入，等本轮结束再发。验证正文确实到达模型，后续请求无残留，篡改或关闭能力时拒绝。信任失效时保留输入并显示原因。 |
| Open WebUI 发送偏好，720 行 | 现有 Enter 发送、Shift+Enter 换行和 Tab 排队 | 在设置的「安全与外观」面板保存 Ctrl/⌘+Enter。默认不变，启用后 Enter 换行。验证启用、关闭并刷新后的真实发送请求，覆盖输入法合成事件和运行中排队。 |
| OpenCode 连续重复保护，556、848 行 | 危险操作审批及步数上限无法及时中断同参重试 | 主任务在参数改写后比较工具名和规范化参数。连续第三次执行前询问，后续每次只批准一次。拒绝结束本轮，取消清退待审项。在 600px 宽度点击「仅本次允许」及「拒绝」，核对工具实际启动次数。只读写入仍会触发原始安全检查。 |

侧问限制为问题 4,000 个字符、最近 12 条文字合计 12,000 字符以内，单条最多取末尾 3,000 字符。上述限制是本项目的成本控制选择。问答会经过已配置的模型网关，网关自身的保留策略仍适用。临时面板关闭不会撤销已发生的费用。

## 重复或剔除

行号按报告正文及横向矩阵标注。表内代码路径指向当前仓库。单项取舍只说明功能范围，未对外部产品的版本和性能作独立评测。

| 报告条目 | 现有实现与取舍 |
| --- | --- |
| ChatGPT Desktop / Codex，9–83、838 | [分支树](../src/storage/session-tree.ts)、[插话与排队](../src/harness/agent-loop.ts)、[工作树](../src/runtime/worktree-manager.ts)已覆盖会话并行。发送键与 Open WebUI 合并为一个本机开关。自动切换更高价模型会破坏显式选模。 |
| Claude Desktop / Cowork / Code，84–150、839 | [交接](../src/harness/handoff.ts)、[确定性钩子](../src/runtime/hook-manager.ts)、[计划和审查](../src/genes/orchestrator.ts)已有实现。临时问题需要与正在执行的任务隔离，只取 `/btw`，无需额外子会话或云端账号。 |
| T3 Chat / Code，151–211、840 | [输入框](../web/src/components/DualComposer.tsx)已有文件引用，[网关](../src/providers/gateway-pool.ts)已有供应商切换。任意位置的 `$` 技能引用与代码、金额可能混淆，统一为行首显式指令。不照搬默认全权限。 |
| Cindy，212–265、841 | [逐项审阅差异](../web/src/components/DiffReviewPane.tsx)、[文件快照与审批](../src/runtime/safety-guard.ts)已有入口。托管订阅、技能商店和壁纸不解决本轮任务。 |
| Pi，266–324、842 | [扩展热加载](../src/extensions/extension-manager.ts)与[技能注册表](../src/skills/skill-registry.ts)已存在。保留可补全的显式名称，拒绝绕过技能开关、信任复查或自动运行脚本。 |
| WorkBuddy，325–378、843 | 只扩展对话内查找。[项目侧栏](../web/src/components/InboxTreeSidebar.tsx)继续负责会话筛选。附件、模型和权限沿用原输入框。额外技能选择器与现有补全重复。 |
| Cursor，381–417、844 | [文件浏览](../web/src/components/FileExplorerPane.tsx)、[语言服务](../src/ecosystem/lsp-manager.ts)和[仓库地图](../src/ecosystem/repo-map.ts)已有基础。跳过托管代理、自动路由和新增 IDE 外壳。 |
| Windsurf / Devin，418–453、845 | [计划审阅](../web/src/components/PlanReviewCard.tsx)、技能与交接可复用。增加多套会话权限档位会让原有只读、工作区和自动模式难以区分。 |
| Antigravity，454–492、846 | [结构化追问](../src/skills/grill-manager.ts)、[并行子任务](../src/genes/swarm-coordinator.ts)、[浏览器控制](../src/ecosystem/browser-controller.ts)已覆盖主要流程。舍弃账号绑定与额外的复合指令语法。 |
| Warp，493–535、847 | [命令块](../web/src/components/CommandBlock.tsx)、[可重连终端](../src/runtime/pty-manager.ts)、[ACP 适配](../src/ecosystem/acp-adapter.ts)已有实现。修正打包与终端生命周期，不加第二个终端。 |
| OpenCode，536–577、848 | 采用第三次连续同参调用前询问。复用一次性审批，保留原始写入和命令检查。无需第二套权限编辑器、快照开关或代理模式菜单。 |
| OpenClaw，578–619、849 | [IM 桥接](../src/ecosystem/im-bridge.ts)已有身份与入口隔离。不扩展低频平台列表，不默认开启外部通道。 |
| Hermes Agent，620–656、850 | [记忆管理](../src/storage/memory-service.ts)、[定时任务](../src/recipes/scheduler.ts)已存在。额外模型代批会增加费用和权限风险。 |
| Cherry Studio，657–698、851 | [MCP](../src/ecosystem/mcp-client.ts)、[语音](../src/runtime/voice-adapter.ts)、[本地检索](../src/ecosystem/local-rag.ts)与[设置](../web/src/components/GatewaySettings.tsx)已有入口。跳过跨应用划词悬浮窗、充值和第二个模型管理器。 |
| Open WebUI，699–741、852 | 选一个可撤销的发送键偏好，适配两种对话模式。其他快捷键保持原义。队列、多模型对比、技能调用均有统一入口，无需引入多租户管理和服务端脚本框架。 |
| LM Studio，742–777、853 | [本地模型驻留与回收](../src/providers/local-model-lifecycle.ts)已按供应商处理。客户端不再内置另一个模型服务器、模型商店或下载器。 |
| Goose，778–819、854 | [Recipe](../src/recipes/recipe-engine.ts)、定时执行与工具发现已有实现。跳过另一套工作流格式和默认无确认执行。 |
| Cline、Roo Code、Kilo Code，820–828、855 | 三者的计划与执行、按角色切换、按工具自动批准与现有编排、权限和 [MCP 审批](../src/runtime/safety-guard.ts)重叠。保留明确的审批边界，避免多种默认值互相覆盖。 |
| 横向对照、风险及证据缺口，857–888 | 对重复的技能规范和设置不再计数。默认遥测、隐式升档、未公开或等待实机确认的二级开关均不作为实现依据。 |

## 可复核范围

- `scripts/verify-wave8.mjs` 用真实 Daemon、SQLite、文件系统、审批和 Chromium。回环模型接口控制流式时序及工具参数，用于检查请求内容和实际副作用，不代表任何云模型的准确率。
- `ci.yml` 在 Ubuntu、Windows 分别执行类型检查、前后端构建、配套程序验证、Phase 1–3、Wave 1–8 和原有浏览器回归。原体积门限保持 1.5 MiB。浏览器测试的示例界面截图可在对应 CI 的 `wave8-ui-*` 中查看，保留 14 天。
- `release-desktop.yml` 从指定分支构建。Windows 提供 NSIS、MSI、ZIP，Linux 提供 AppImage、DEB、Arch 包及 TAR.GZ。校验便携包内每个文件，解开安装包检查运行时与网页资源，并为下载产物生成 SHA-256。Windows 从便携 ZIP 实际启动 Tauri，在 WebView2 里检查发送设置、搜索和临时侧问。分支工作流不会自动合并或发布版本标签。
- 云端测试结果以对应提交的 Actions 记录为准。浏览器键盘事件不能替代真实 macOS 设备或实体输入法验证，安装包生成也不代表每款操作系统均已实机安装。
