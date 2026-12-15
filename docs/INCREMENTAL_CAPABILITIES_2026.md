# OmniKernel Agent · 2026 增量能力调研与开发指令

## 一、《2026 全球 AI 客户端增量能力全景去重表》

**建议先修正“任务是否真的成功”和“模型实际收到了什么”，随后让大附件可读、可追溯。** 这两件事完成后，研究、自动化和多代理就能使用同一份证据、同一套运行状态。首个面向用户的演示应为“上传一份带扫描页的长报告，核对末页数字，点击引用回到原页，重启后追问”。

基线为 `9fe9632`，调研日为 2026-12-15。仅对照公开一手资料、问题单与本地源码，未对竞品做安装实测。浏览器插件三次超时，使用联网检索读取原文。表内 **†** 表示 2026-12-15 核对的滚动文档或主分支，没有把检索日当成首发日。英文产品名按资料保留。尺寸、默认值、建议值和硬上限分别标注。没有公开数字的项目只列机制，不估算厂商内参。

按能独立验收的用户结果去重。产品可在不同问题中出现，同一能力只有一个编号。**反馈**指可追溯的开发者报告，可能已经修复。**限制**来自官方。**风险**为本项目推断。没有同口径的投诉总量、活跃用户分母或完整产品全集，不能据此评“全球第一”或“投诉最多”。不沿用旧矩阵的排名。只借鉴可在本地复现的机制，闭源服务、专有账号和云配额均不作为运行依赖。

### A · 可靠性与执行边界

|编号与能力域|标杆、版本或日期及出处|值得移植的细节与参数|踩坑与取舍|
|---|---|---|---|
|01 实际请求的上下文账单|[Anthropic 工具实验 2025-11-24](https://www.anthropic.com/research/advanced-tool-use) · [Cursor 2026-01-06](https://cursor.com/blog/dynamic-context-discovery)|区分固定提示、工具目录、已激活定义、历史和结果。Cursor 对调用过 MCP 的运行报告总 Token 下降 46.9%，并注明方差高。只借鉴按真实请求分组测量。|**反馈** [Claude Code #68135，2026-06](https://github.com/anthropics/claude-code/issues/68135) 技能描述因预算截断。即使不带 Schema，名称列表仍会增长。禁止把外部节省率当本地承诺。|
|02 扩展来源信任与单次动作授权|[VS Code MCP 管理†](https://github.com/microsoft/vscode-docs/blob/main/docs/agents/run/manage-mcp-servers.md) · [MCP 2025-11-25](https://modelcontextprotocol.io/specification/2025-11-25/basic/security_best_practices)|区分允许启动、服务认证、工具可见、动作批准。配置变化后重新确认。界面展示启动程序、参数、工作区、将访问的资源。|**限制** 服务器已获信任无法证明某次动作安全。**风险** Hook 改参后旧批准失效，远程工具的自报只读标记不能决定权限。|
|03 外部进程的文件和网络隔离|[Claude Code 2025-10-20](https://www.anthropic.com/research/claude-code-sandboxing) · [GitHub Copilot 云代理†](https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/customize-the-firewall) · [VS Code†](https://github.com/microsoft/vscode-docs/blob/main/docs/agents/run/agent-sandboxing.md)|用操作系统约束可读写目录和网络目的地，在运行前显示当前进程真正受哪些限制。代理只在授权目录运行。|**限制** GitHub 说明其防火墙不直接覆盖 MCP 和 setup 进程。VS Code 的编辑器级 stdio 沙箱存在平台差异。不得以命令过滤、工作树或 JS Worker 代替系统隔离。|
|04 并发费用预留与对账|[LiteLLM 严格预算机制†](https://docs.litellm.ai/docs/proxy/fail_closed_budgets)|按输入、输出上限和模型价格先预留，完成后以实耗替换。对同一用户并发任务共享余额。|**反馈** [#34732，2026-07](https://github.com/BerriAI/litellm/issues/34732) 描述并发请求在费用入账前越过会话预算。**限制** 缺价或异步批处理不能准确预估。|
|05 Recipe 角色执行与结构化传值|[Goose 配方参考†](https://goose-docs.ai/docs/guides/recipes/recipe-reference/) · [Dify LLM†](https://docs.dify.ai/en/use-dify/nodes/llm) · [失败分支†](https://docs.dify.ai/zh/use-dify/build/predefined-error-handling-logic)|配方声明输入、子配方、输出 JSON Schema 与验证。下游按字段引用上游值。错误分支提供错误类型和消息，结果显示实际角色和模型。|**反馈** [Goose #11051，2026-08](https://github.com/aaif-goose/goose/issues/11051) 流中途失败仍记成功。不要用占位提示词、缺失值或备用模型伪装成功。|
|06 可暂停、可恢复的长任务|[n8n Wait†](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.wait/) · [MCP Tasks 2025-11-25](https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/tasks)|等待时保存执行数据，按运行实例恢复。MCP 该版用任务 ID、状态、轮询提示、结果与取消分离长操作。|**限制** 该版 Tasks 为实验性。**风险** 外部副作用已发生、进程未记账时重试会重复提交。恢复令牌不得写入模型可见内容。|
|07 可验证的任务成果与离线回归|[Google Antigravity 2025-11-20](https://developers.googleblog.com/en/build-with-google-antigravity-our-new-agentic-development-platform/) · [Anthropic 2026-01-09](https://www.anthropic.com/research/demystifying-evals-for-ai-agents)|在成果处批注，关联步骤、浏览器记录、测试和最终环境。分别判定过程合规、结果正确。相同案例可多次运行。|**限制** 对话里的“已完成”不证明数据库、文件或网页发生改变。**风险** 录屏、日志可能含密码。只存最小脱敏证据，重放默认离线。|

### B · 文档、知识、记忆与访谈

|编号与能力域|标杆、版本或日期及出处|值得移植的细节与参数|踩坑与取舍|
|---|---|---|---|
|08 大文件入口与中断续传|[ChatGPT 上传†](https://help.openai.com/en/articles/8555545-uploading-files-audio-and-videos-to-chatgpt) · [Claude 上传†](https://support.claude.com/en/articles/8241126-upload-files-to-claude) · [tus 1.0.0](https://tus.io/protocols/resumable-upload)|ChatGPT 文档和演示文稿 512 MB/件，文本与文档另限 200 万 Token，表格约 50 MB。Claude 聊天 500 MB/件、20 件/聊天，项目文件 30 MB/件，企业策略可更低。tus 用 HEAD 查偏移，PATCH 追加。|**限制** 传输容量、解析能力、模型窗口互不等价。tus 仅为独立实现参考，未发现上述客户端使用该协议的依据。不要放大通用 JSON 限额。|
|09 PDF、Office、OCR 分级解析|[Claude†](https://support.claude.com/en/articles/8241126-upload-files-to-claude) · [Cherry Studio†](https://github.com/CherryHQ/cherry-studio-docs/blob/main/knowledge-base/document-preprocessing.md) · [Docling†](https://github.com/docling-project/docling)|Claude 聊天 PDF ≤100 页读图文，101–1000 页只读文本，超限拒绝。XLSX 需开启代码执行。Cherry 先查抽取正文再调召回。Docling 可本地处理 PDF、DOCX、PPTX、XLSX、图片和 OCR。|**反馈** [Open WebUI #17025，2025-08](https://github.com/open-webui/open-webui/issues/17025) 报告空提取。双栏错序、表格断裂、文字层不完整需要逐页标示，不能只看退出码。|
|10 版本化资料与可点击的精确引用|[Open WebUI†](https://docs.openwebui.com/features/knowledge/document-extraction/) · [NotebookLM 官方资料†](https://support.google.com/notebooklm/answer/16215270?hl=en) · [引用规则†](https://support.google.com/gemininotebook/answer/16269187?hl=en)|Open WebUI 默认提取器按页切分可定位 PDF，整篇模式能跨页但损失页码。Google 帮助页列免费 50 个来源，每个最多 50 万词或上传文件 200 MB。保留来源副本、刷新时间和版本。|**限制** Google 文件的脚注和评论可能不进入资料，短来源可能只引用全文。**反馈** [Open WebUI #31986，2026-10](https://github.com/open-webui/open-webui/issues/31986) 工具审批后附件上下文丢失。|
|11 大体积工具返回与历史原文回查|[Cursor 2026-01-06](https://cursor.com/blog/dynamic-context-discovery)|长返回保存为文件，模型先看尾部、命中行和摘要。压缩后可沿引用取回早期原文。用户能看到截取范围与剩余大小。|**反馈** [Codex #14466，2026-03](https://github.com/openai/codex/issues/14466) 上游完整，模型端仍被截断。**风险** 直接公开原始文件路径会扩大权限。|
|12 仓库符号地图|[Continue Repository Map†](https://docs.continue.dev/customize/deep-dives/custom-providers) · [Aider 图排序原理，2023-10，早期依据](https://aider.chat/2023/10/22/repomap.html)|按当前任务只给关联文件、定义与签名。Continue 可关签名，Aider 按符号引用关系排序，在预算内选择文件。|**限制** 关闭索引时签名可能不可用。**风险** 动态调用或同名符号会误连，须能回到源码确认。|
|13 可更正、可遗忘的跨会话记忆|[Claude Code†](https://code.claude.com/docs/en/memory) · [Open WebUI†](https://docs.openwebui.com/features/memory/) · [MCP Memory 源码†](https://github.com/modelcontextprotocol/servers/blob/main/src/memory/README.md)|Claude Code 自动记忆以仓库为范围，工作树共享。首载 MEMORY.md 前 200 行或 25 KB，以先到者为准，主题文件另取。MCP 示例用 JSONL 保存实体、观察与定向关系。Open WebUI 可管理条目。|**反馈** [Claude Code #85075，2026-08](https://github.com/anthropics/claude-code/issues/85075) 旧记忆缺少新鲜度提示。默认不把仓库事实跨分支推广，不向首包塞整份记忆。|
|14 标准技能包的发现与信任|[Agent Skills 规范†](https://agentskills.io/specification) · [Anthropic 2025-10-16](https://www.anthropic.com/research/equipping-agents-for-the-real-world-with-agent-skills)|目录中的 SKILL.md 使用 YAML 头，name 最多 64 字符，description 最多 1024 字符。正文建议少于 500 行和 5000 Token。脚本、参考资料和资产分开取。|**限制** 规范示意每项元数据约 100 Token。整库首载与微内核冲突。allowed-tools 属实验字段，不能自动授予权限。来源变化须复核脚本。|
|15 /grill-me 决策访谈|[Matt Pocock 原始入口†](https://github.com/mattpocock/skills/blob/main/skills/productivity/grill-me/SKILL.md) · [实际 grilling 指令†](https://github.com/mattpocock/skills/blob/main/skills/productivity/grilling/SKILL.md) · [MCP Elicitation 2025-11-25](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation)|当前原仓入口委托 grilling。同轮只问前提已确定的决策，附推荐答案，下一轮依答复重算。先查可查事实。表单区分接受、拒绝、取消。|**限制** 表单模式禁止收集密钥、访问令牌等敏感凭证。**风险** 用户改上游答案后，下游决定须重新确认。不要把默认推荐当作用户授权。|

### C · 联网、调度和协作

|编号与能力域|标杆、版本或日期及出处|值得移植的细节与参数|踩坑与取舍|
|---|---|---|---|
|16 搜索、正文读取与范围限制|[SearXNG API†](https://docs.searxng.org/dev/search_api.html) · [mcp-searxng†](https://github.com/ihor-sokoliuk/mcp-searxng) · [MCP Fetch†](https://github.com/modelcontextprotocol/servers/blob/main/src/fetch/README.md)|查询与抓正文分离，支持分页、时间范围、引擎筛选。搜索卡显示实际发出的词、目标站点、取回时间、可读状态。|**限制** SearXNG 未启用 JSON 时返回 403。Fetch 官方提示内网访问风险。自托管搜索仍可能把查询发给外部引擎，摘要不能充当全文证据。|
|17 可干预的深度研究|[ChatGPT 2026-02-10 更新](https://openai.com/index/introducing-deep-research/) · [研究交互†](https://help.openai.com/en/articles/10500283-deep-research-in-chatgpt) · [LangChain 配置源码†](https://github.com/langchain-ai/open_deep_research/blob/main/src/open_deep_research/configuration.py)|先改研究计划，选择限定网站或补充文件，执行中收窄方向。开源参考默认并发研究单元 5、研究员迭代 6、ReAct 工具调用配置 10，均可调。按主张附证据、冲突和缺口。|**反馈** [Local Deep Research #5379，2026-08](https://github.com/LearningCircuit/local-deep-research/issues/5379) 报告去重和文献未引用问题。默认参数只来自开源实现，不代表 ChatGPT 内部参数。|
|18 持久调度与待审结果|[Codex App 2026-02-02](https://openai.com/index/introducing-the-codex-app/) · [Claude Code 计划任务†](https://code.claude.com/docs/en/scheduled-tasks)|指令、可选技能和触发时间组成自动化，结果进入待审队列。Claude Code 当前会话循环默认有生命周期，文档列 v2.1.330 前后重复任务到期规则变化，现为 30 天。|**反馈** [Codex #24327，2026-05](https://github.com/openai/codex/issues/24327) 请求离线补跑。要标清“仅守护进程运行时有效”、错过几次、是否合并补跑，避免唤醒后重复执行。|
|19 独立上下文的子代理|[Claude Code 子代理†](https://code.claude.com/docs/en/sub-agents) · [Anthropic 工程复盘 2025-06-13](https://www.anthropic.com/research/multi-agent-research-system)|按子任务限定模型、工具、maxTurns、工作区和上下文，只返回结论与证据引用。适合独立查证，主会话无需承载每一步。|**限制** Anthropic 内部多代理案例 Token 消耗约为普通聊天的 15 倍，比较基线是聊天。强依赖任务可能更慢。不得默认并行或无限递归。|
|20 /swarm 任务认领与成果合并|[Claude Code Agent Teams†](https://code.claude.com/docs/en/agent-teams) · [Vibe Kanban†](https://github.com/BloopAI/vibe-kanban/blob/main/docs/getting-started.mdx)|共享任务表、依赖解锁、消息和唯一认领。Claude Code 用文件锁，功能标为实验。控制面同时显示工作区、阻塞原因、可审阅成果和冲突。|**反馈** [Claude Code #44701，2026-04](https://github.com/anthropics/claude-code/issues/44701) 孤儿和重复队员，[Vibe Kanban #2857，2026-02](https://github.com/BloopAI/vibe-kanban/issues/2857) 初始化阻塞。孤儿须回收，环境准备也要有超时。|
|21 跨实现的任务交接|[A2A v1.0 变更](https://a2a-protocol.org/latest/whats-new-v1/) · [任务生命周期†](https://a2a-protocol.org/dev/topics/life-of-a-task/)|用 contextId 关联多次任务，用 taskId 定位一次运行，支持补信息、补认证、输出 Artifact 和明确终态。只在有异构代理端点时启用协议桥。|**风险** 远端任务 ID 不证明本地授权，取消请求不保证远端已经停止。现有 ACP 足以接本机 CLI，不为本地子代理强加 A2A。|
|22 本地模型驻留与空闲回收|[LM Studio JIT 与 TTL†](https://lmstudio.ai/docs/developer/core/ttl-and-auto-evict)|JIT 载入的模型默认空闲 60 分钟，可按请求用秒配置 TTL。应用可展示正在加载、已就绪、回收和等待队列。|**风险** 多角色来回切大模型会反复装载。8317 兼容接口不等于支持 TTL。只管理明确支持、由本客户端启动或获授权管理的实例。|

### D · 浏览器、终端与设备

|编号与能力域|标杆、版本或日期及出处|值得移植的细节与参数|踩坑与取舍|
|---|---|---|---|
|23 可交互浏览器与人工接管|[Playwright MCP†](https://github.com/microsoft/playwright-mcp) · [Atlas 2025-10-21](https://openai.com/index/introducing-chatgpt-atlas/) · [接管说明†](https://help.openai.com/en/articles/20001280-using-cloud-browser-in-chatgpt)|以无障碍树和元素引用导航、点击、填写。--isolated 用内存配置。默认未登录，接管期间停止模型观察和操作，交还后重新读页面。|**反馈** [Playwright MCP #1329，2026-01](https://github.com/microsoft/playwright-mcp/issues/1329) 大页面和控制台消息挤占上下文。**限制** allowed-origins 不覆盖重定向，无法充当完整安全边界。|
|24 页面点选、定位组件与视觉验收|[Cursor 2.2，2025-12-10](https://cursor.com/changelog/2-2) · [VS Code 集成浏览器†](https://code.visualstudio.com/docs/debugtest/integrated-browser) · [Playwright Trace Viewer†](https://playwright.dev/docs/trace-viewer)|在预览里点选一个或多个元素，连同局部样式和组件线索发给模型，在不同宽度对比操作前后的 DOM、截图与控制台。|**风险** DOM 节点和源码不必一一对应。重复按钮、跨域 iframe、无 sourcemap 项目容易误改。定位不唯一时交给用户选，不让模型猜文件行号。|
|25 可重连的交互终端|[Warp Full Terminal Use†](https://docs.warp.dev/agents/capabilities/full-terminal-use/) · [Warp Blocks†](https://docs.warp.dev/terminal/blocks/block-basics/)|终端与代理看同一缓冲区，可接入已经启动的 REPL、调试器或服务。按命令分块。Takeover 立即停止代理输入。|**反馈** [Warp #11137，2026-05](https://github.com/warpdotdev/warp/issues/11137) shell 启动阻塞。**限制** [xterm.js 安全说明†](https://xtermjs.org/docs/guides/security/) 提醒终端数据不可信。断线重连、进程存活、重启后读历史必须分开标示。|
|26 原生桌面操控与隔离桌面|[Codex 2026-04-16](https://openai.com/index/codex-for-almost-everything/) · [Bytebot†](https://github.com/bytebot-ai/bytebot/blob/main/docs/quickstart.mdx) · [XDG RemoteDesktop†](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.RemoteDesktop.html)|Codex 首发展示 macOS 独立光标后台操作。Bytebot 给出可接管的虚拟桌面。Portal 先建会话、选设备、再请求系统同意。|**反馈** [Hyprland #252，2024-08，历史线索](https://github.com/hyprwm/xdg-desktop-portal-hyprland/issues/252) 讨论接口缺失，不能推断当前所有版本。授权截图不意味着有输入权限。禁止承诺三端后台独立光标。|
|27 离线语音输入|[Claude Code 听写†](https://code.claude.com/docs/en/voice-dictation) · [whisper.cpp†](https://github.com/ggml-org/whisper.cpp)|按住说话、松开停止，转写落在光标处，与键入混用。离线识别可用独立进程和语音活动检测。|**反馈** [Claude Code #40691，2026-03](https://github.com/anthropics/claude-code/issues/40691) Linux 上偶发漏词。先生成可编辑草稿，禁止自动发出命令。|
|28 IM 外部任务入口|[Claude Code Channels 研究预览†](https://code.claude.com/docs/en/channels) · [Telegram 访问控制†](https://github.com/anthropics/claude-plugins-official/blob/main/external_plugins/telegram/ACCESS.md)|配对码、发送人允许名单、事件注入指定会话、回到原通道。可借鉴 Telegram、Discord 的消息入口。|**反馈** [#67759，2026-06](https://github.com/anthropics/claude-code/issues/67759) 通道注册失败后仍消费消息，可能丢信。先入本地收件箱再确认，IM 身份无权批准高危操作。|
|29 工具自带的交互视图|[MCP Apps 2026-01-26](https://blog.modelcontextprotocol.io/posts/2026-01-26-mcp-apps/)|通过工具关联的 UI 资源按需显示表格、图表和筛选控件，隔离 iframe 经宿主消息桥请求操作。可用于选取附件表格范围。|**风险** 交互页面可能主动申请工具、外链或上下文变更。先做只读视图，无法隔离时回退文本。已有预览页不能直接承接任意第三方脚本。|

**暂不入列的内容** 包括厂商代托管的全天候云机、专有账号额度权益、自动换更贵模型、无人监督自我改写、默认持续录屏和每款产品重复的相同交互。第 08、09 项的数字 只用于比较产品边界。未查到公开的跨供应商统一限额、闭源内部浏览器实现或统一最优并发数。


## 二、《OmniKernel 微内核适配方案》

### 2.1 先按源码修正基线

以下为本地静态检查，行号对应 `9fe9632`。没有据此断言某次真实请求超限、某个系统存在可利用漏洞或跨平台构建通过。

|现有入口|确认的行为|只补缺口|
|---|---|---|
|[tool-registry.ts](../src/harness/tool-registry.ts) 1023–1076、[agent-loop.ts](../src/harness/agent-loop.ts) 571–638|统计把基础提示和 5 个内部定义的长度除以 3.5。真正构造提示时还拼入启用的懒工具名及最多 1200 字符的空间记忆。两个 Provider 后续还会转换格式。|现有指标不足以证明模型收到的首包小于 1400。要测最终序列化前的实际字段。|
|[mcp-client.ts](../src/ecosystem/mcp-client.ts) 536–662、[tool-registry.ts](../src/harness/tool-registry.ts) 1139 起|初始化请求声明 2024-11-05 和空客户端能力。发现工具后注册处理函数并调用 tools/call。分发函数检查基因启用，未见以会话激活集合做统一执行许可判断。|复用传输和发现。明确区分“已发现、已激活、准许执行”。新增协议能力须协商，禁止仅改版本号。|
|[server.ts](../src/daemon/server.ts) 348–358、535–557、[context.ts](../src/daemon/routes/context.ts) 35–37|主令牌和未过期配对令牌进入同一布尔校验。配对 TTL 为 24 小时。|新接口须知道调用主体及作用域。延续现有移动审批权限，不把它扩大为设备控制、安装扩展或任意导出权限。|
|[recipe-engine.ts](../src/recipes/recipe-engine.ts) 23–63、283–486、[automation.ts](../src/daemon/routes/automation.ts) 251–289|已有 dependsOn、并行批次、上游失败跳过和 shell 审批。模型请求未传目标模型和网关，8000 ms 后或异常时可保留提示文本再返回 ok。shell 默认 30000 ms。两条调用入口会把参数转为字符串。|改造原引擎和 API、懒工具两入口，保留 v1。现有 [Phase 2 测试](../scripts/verify-phase2.mjs) 726–787 主要验证 shell 配方，需补模型失败路径。|
|[DualComposer.tsx](../web/src/components/DualComposer.tsx) 75–95、[context.ts](../src/daemon/routes/context.ts) 35、[agent-loop.ts](../src/harness/agent-loop.ts) 345–352、576–605|通用 JSON 上限 10 MiB，非图片超过 256 KiB 前端不给正文，附件文本仅在 step 0 拼入，每件 slice(0,12000)。单位是 JS UTF-16 码元。|将附件变成可被授权回查的持久引用，同时兼容旧小附件。不要同时把 10 MiB、256 KiB 和 12000 当成单文件上限。|
|[local-rag.ts](../src/ecosystem/local-rag.ts) 37、302 起、[database.ts](../src/storage/database.ts) 28–125|已有 1 MiB 单文件保护、内存 BM25、可选向量与 RRF、休眠回收，spaces 已有 memory_bank_md。|保留既有代码检索和人工空间备注。补持久文档分块、版本、引用、记忆有效性。不能把原件塞回旧扫描器。|
|[stream-buffer.ts](../src/daemon/stream-buffer.ts) 1–66、[verify-phase3.mjs](../scripts/verify-phase3.mjs) 119–145|内存环形队列每会话 2000 条，序号保存在 Map。Phase 3 对 dist/daemon.mjs 要求严格小于 1.5 MiB。|持久化运行转换，事件流只负责刷新。一份大依赖即使写成动态 import，也要检查 esbuild 单文件产物是否包含它。|

### 2.2 分工和契约

**选择标准**　所有入口必须一致执行的授权、预算和恢复逻辑归内核。能独立关掉的用户功能归懒加载基因。成熟、资源重、依赖复杂的执行器放在本地 MCP 或独立进程。下列目录、表、默认参数和接口均为设计建议。保留现有 `src/types.ts`、`src/daemon/routes/context.ts`、`src/genes/gene-catalog.ts` 和 `web/src/lib/api.ts` 的统一接线方式。仅扩展现有守护进程。

|编号|归属与后端落点|前端与关键约束|
|---|---|---|
|01|内核。`src/providers/` 两适配器共享最终请求审计，`tool-registry.ts` 本地搜名称、技能关键词。固定首包只留基础提示和 5 项工具。|`TopBar` 分列固定、用户输入、历史、资料、已激活工具及计数方法。不再将工具目录和 `memory_bank_md` 无条件拼入系统提示。保留人工备注可见入口与显式按需读取。|
|02、03|内核。`src/runtime/safety-guard.ts` 扩展动作类型，`src/ecosystem/mcp-client.ts` 在启动和工具执行处接入。`src/runtime/` 增进程能力探测。|`EcosystemPanel` 展示程序哈希、配置变更与限制范围，`ApprovalBanner` 说明数据去向和可否撤销。无法落实系统隔离时不得自动执行不可信脚本。|
|04、22|预留归内核，模型驻留归可选适配器。`src/providers/gateway-pool.ts` 复用 8317 路由，`src/storage/database.ts` 事务管理预留。|`GatewaySettings` 显示角色、网关、标价来源和实例所有权。未支持 TTL 的网关隐藏该动作。只在服务明确支持且用户选定时发送供应商私有参数。|
|05、06、07|运行状态和证据指针归内核。沿用 `src/recipes/recipe-engine.ts`，`src/daemon/routes/automation.ts` 新增长任务接口。自测利用 `scripts/verify-*.mjs`。|`AutomationDrawer` 展示每步状态、输出、重试原因和费用。`InspectorPane` 展示可复验的成果。旧同步 API 保留兼容。|
|08、11|内核只管二进制流、对象归属和范围读取，`src/daemon/routes/attachments.ts` 与 `src/storage/` 新增对象目录。工具长输出引用同一对象服务。|`DualComposer` 显示上传、解析、可引用三种进度，`ChatMessageList` 支持展开、查找和取回尾部。正文、日志、图片禁止整块塞进 WS、JSONL 和系统提示。|
|09、10|文档基因接本地解析器，`src/ecosystem/` 增标准化层，再接 `local-rag.ts` 的评分与重排。索引按空间和版本隔离。|`InspectorPane` 以 PDF 页、DOCX 标题与段落、PPTX 幻灯片、XLSX 工作表与单元格区域定位。实际上游缺失页码时退为段落、摘录或文件级引用。|
|12、13|两项独立懒工具。`src/ecosystem/lsp-manager.ts` 复用语言服务取符号，按需排序。`src/storage/` 保存已确认记忆、来源、作用域和失效时间。|`FileExplorerPane` 显示符号跳转，`InspectorPane` 支持批准、纠错、忘记、查看来源和本轮禁用。LSP 不支持时只列路径或文本命中。|
|14、15|`src/skills/` 只解析与索引。访谈由内置声明式技能和 `src/recipes/` 等待节点实现，MCP 表单是可协商适配层。|`CommandPalette` 与 `DualComposer` 提供显式调用，复用 `PlanReviewCard` 承载决策。来源、脚本、冲突和用户改答可见。|
|16、17|`src/ecosystem/` 接本地搜索和受控抓取，`src/genes/` 编排研究，复用 06、10、11。单代理也能完整运行。|`PlanReviewCard` 编辑问题、站点和限制，`InspectorPane` 逐主张列支持、冲突、不可访问和未核实。中途修改只影响未执行步骤。|
|18|`src/recipes/` 增调度器，守护进程启动时按设置唤醒，不新建服务。|`AutomationDrawer` 显示时区、未来三次、错过策略、暂停和到期。`InboxTreeSidebar` 增待审结果筛选。|
|19、20、21|`src/genes/orchestrator.ts` 分派受限子运行，复用 `agent-loop.ts`、`worktree-manager.ts`。`src/ecosystem/` 可选 A2A 桥，仅转换协议。|侧栏任务树和 `DiffReviewPane` 展示独占任务、阻塞、预算及候选补丁。远程状态未确认时显示未知。禁止自动合并、推送或把主会话凭证委派出去。|
|23、24|`src/ecosystem/` 只维护一个受控浏览器会话。MCP 用于导航。需要点选的开发预览可改用同一会话的受控驱动，缺少共享能力时整次切换驱动。|`VisualCanvasView`、`VisualSandboxPane` 新增选取、接管、停止和前后对照。不要从 Tauri 页面跨域读取任意 iframe，不在只读截屏器上开放通用脚本执行。|
|25|独立 Rust PTY helper 由 daemon 管理，使用 [portable-pty 0.9.0](https://docs.rs/portable-pty/0.9.0/portable_pty/)，通过私有管道交互。无 Node 原生扩展。|懒载 xterm.js。`CommandBlock` 保留静态历史。浏览器刷新后按序号恢复，daemon 重启默认只读历史。不可把回放内容写回 PTY。|
|26|可选原生桥。Windows 先探测 [UI Automation](https://learn.microsoft.com/en-us/windows/win32/winauto/uiauto-treeoverview)，macOS 用[辅助功能](https://developer.apple.com/documentation/applicationservices/1459186-axisprocesstrustedwithoptions)与录屏许可，Wayland 运行时检查 ScreenCast 与 RemoteDesktop。用原生授权对话框。|设备面板逐项显示观察、输入、窗口锁定与用户接管。切窗、锁屏、授权撤回即停。缺能力可选隔离虚拟桌面，明确显示正在控制虚拟桌面。|
|27、28|独立输入适配器。语音用用户预装的本地进程。IM 从显式配对的通道拉取事件，持久化后再推进游标。|语音进入 `DualComposer` 草稿。IM 进入待审收件箱，只默认允许查看本人任务状态与提交草稿。回传内容预览后由本机确认。|
|29|`mcp-client.ts` 另行协商 UI 资源，`src/daemon/routes/sandbox.ts` 只返回审定资源，禁止带主令牌。|单独隔离源、严格 CSP、消息白名单、实例 nonce。禁任意外链、Tauri IPC 和直接调用工具。宿主转交的请求重新走动作审批。|

### 2.3 落库和执行规则

1. **首包与计数。** 从 OpenAI 的 system 消息和 tools、Anthropic 的 system 内容块和 tools 提取真实固定输入。仅保留基础提示、read_file、write_file、edit_file、run_shell、tool_search。测试中记录格式、模板版本、散列、字节数与计数器，禁止记录密钥。模型有本地可校验分词器时按对应模板验证，1399 通过、1400 失败，未知模板保留既有估算并标“未实测”，严格模式不授予已达标状态。禁止为计数静默上传提示。用户消息另计，不能把固定内容挪到伪用户消息规避门禁。显式选中的技能、记忆或文档先产生引用，再按需取回。热会话另记激活定义大小，支持失效和回收。
2. **动作与授权。** 现有 PreToolUse 与扩展改参结束后，统一构造 `actor + spaceId + sessionId + runId + action + target + argsHash + policyVersion + expiresAt`。权限取主体、父任务、工作区和工具的交集。未知动作默认拒绝。审批只消费一次，过期、换参数或目标版本变化重新审批。令牌校验保留身份，主端、配对端和外部入口分权。HTTP、WS、懒工具、Recipe 和子任务共享服务。网络出口必须覆盖重定向及解析后的目的地址，禁止隐式访问本地管理端、内网和云元数据。配置的模型网关及本机预览用精确独立授权，不放开整个回环网段。
3. **可逆性。** 所有托管写入经原 CoreToolExecutor、SafetyGuard 与 Checkpoint。外部程序若不能逐文件留快照，只准在受限副本产生候选差异，主工作区由受管写入逐项应用。共享 node_modules 的 Junction 或 Symlink 不等于隔离，子工作区不得通过它改共享依赖。任意 shell/PTY 与 GUI 产生的外部效果无法保证 Undo。无法约束写范围时禁用代理写入，只允许本人接管。发送、提交、上传等动作先列目标与参数，再要求单次确认。
4. **运行与恢复。** SQLite 增量迁移建议表 `runs`、`run_steps`、`run_events`、`cost_holds`，分别唯一约束 `run_id`、`(run_id,step_id,attempt)`、`(run_id,seq)`、`request_id`。运行持有父 ID、角色、权限摘要、租约、版本、取消标记。状态为 queued → running → waiting_input / waiting_approval → running → succeeded / failed / cancelled，副作用待核实时进入 needs_reconcile。只持久化状态改变和脱敏证据指针。数据库提交后推 WS。重启或环形缓冲断档用持久快照与事件游标恢复，不重放模型原始思维或重复执行动作。
5. **费用与模型。** 以整数微美元、显式计费日和价格版本保存 `已记账 + 未结预留 + 本次上界 ≤ 日限额`。事务内判断并预留，事务外请求。每次实际网关尝试有独立 ID，成功按真实 usage 对账，确定未发送可释放，流中断且费用未知则保留待核，不当作零。无可靠价格、输出上界或分词上界时，硬预算下阻止无人值守调用。故障切换只允许使用已授权的相同模型，并保持相同的数据出境限制。一旦已向用户交付部分输出，禁止静默重试。应用层预算无法替代供应商最终账单。
6. **Recipe v2。** 经版本标记启用严格模式。启动前验证唯一 ID、依赖存在、无环、可达输出和受限字段路径，禁止执行模板表达式。v1 的 {{tag}} 保持兼容。v2 允许 {{steps.extract.output.total}}，仅可引用已成功的声明依赖。输出按有限 JSON Schema 子集校验，拒绝未知关键字及远程引用。shell 传值使用固定程序、argv 或 stdin，禁将文档和模型返回拼成 shell 源码。建议模型超时 120 秒、shell 30 秒，单步可配，另设整次截止时间。等待人工时释放工作线程。失败分支可解释错误，不能覆盖原失败记录。

示例为拟定的 v2 验收夹具，现版不会执行该新语义。执行前将两个角色绑定到两个明确的测试路由。

~~~yaml
id: invoice-check
name: 核对合计
version: "2"
parameters:
  text:
    required: true
steps:
  - id: extract
    title: 提取金额
    modelRole: executor
    timeoutMs: 120000
    prompt: "从材料中提取数字，按约定结构输出。材料为 {{text}}"
    outputSchema:
      type: object
      required: [total]
      properties:
        total: { type: number }
      additionalProperties: false
  - id: check
    title: 核对来源
    dependsOn: [extract]
    modelRole: reviewer
    prompt: "原文为 {{text}}。核对上一步的金额 {{steps.extract.output.total}}，指出证据或差异。"
~~~

7. **附件和证据。** 新建 `POST /api/uploads` 分配上传 ID，`HEAD/PATCH /api/uploads/:id` 按偏移续传，完成后经 `POST /api/uploads/:id/complete` 校验长度和 SHA-256，正文接口仅传 attachmentIds。借用 tus 偏移语义，不宣称完整兼容。建议第一版 4 MiB/块、256 MiB/文件、2 路并发、每空间 2 GiB 可配置上限。额度不足先拒绝，未完成上传可取消并过期清理。限制解压后字节、页数、进程时间和输出，按真实内容检测格式。传输支持流式不等于每个解析器都能流式解析。
8. **引用与遗忘。** 建议 `blobs → documents → document_versions → chunks → citations`，另建 `message_attachments`。所有读取先校验空间与会话授权，同内容散列不能当权限。引用保留 `versionId + locator + excerptHash + parserVersion`。新解析版本就绪后原子切换，老引用标“历史版本”，删除后标“来源已移除”。`memories` 保存 scope、source、confirmedAt、expiresAt、supersedes 和状态。默认候选待确认，来源撤销时同步失效缓存、索引和派生记忆。明确区分“忘记记忆”和“删除历史会话”，不承诺擦除已经发给外部模型的内容。
9. **异步协作。** `schedules` 用 IANA 时区和 UTC 下一触发时刻，`(schedule_id, scheduled_for_utc)` 唯一，默认跳过离线窗口，可选合并补一次。夏令时跳时略过、回拨同一墙钟槽只触发一次，另存本地槽键。`tasks` 由事务条件更新认领，租约和递增版本拦截迟到写入。子代理默认只读、最大深度 1、并发 2、每人 6 轮。所有子运行共享父预算，按需传递已授权的材料清单。不同工作树只交候选补丁，同文件冲突交人处理。
10. **界面与打包。** 600–959 px 单主栏和抽屉，最窄只显示当前任务与停止按钮。表格、终端和代码块只在内部滚动。所有新增界面只用 tokens.css 语义变量，Ctrl+K 可达。Node 24 ESM + node:sqlite 保持不变。大型引擎使用独立可选包或用户已配置工具，前端按需拆包。若发行 helper，按 [Tauri v2 sidecar 规则](https://v2.tauri.app/develop/sidecar/) 匹配 target triple、固定版本和哈希，版本不符拒绝启动。无平台二进制时基础客户端仍可运行。

### 2.4 免费开源组件选型清单

|建议|选择理由|明确边界|
|---|---|---|
|优先接 [Docling MCP，MIT](https://github.com/docling-project/docling-mcp)|结构化 PDF、Office 和 OCR 候选。显式设置 `DOCLING_MCP_CONVERSION_MODE=local`，预先准备本地依赖和模型。|只向隔离进程暴露本次文件。逐格式验收页码、工作表和坐标保真，缺定位时降级。模型权重许可和体积单独审查。|
|轻量备选 [MarkItDown MCP](https://github.com/microsoft/markitdown/blob/main/packages/markitdown-mcp/README.md)|适合用户只需正文的 Office 转 Markdown。|接受多类 URI，优先 stdio，只准用户选中的暂存对象。不可当作保页码、公式正确或高保真 OCR 的证明。|
|优先接 [Playwright MCP，Apache-2.0](https://github.com/microsoft/playwright-mcp)|能快速提供隔离浏览器和结构化操作。|只开放业务操作子集。禁止任意代码、默认用户浏览器资料、任意本地文件和不受限网络。原生点选联动无法共享时用项目已有 playwright-core 的可选运行时包，避免双浏览器。|
|可接 [mcp-searxng，MIT](https://github.com/ihor-sokoliuk/mcp-searxng) 或直连 [SearXNG JSON](https://docs.searxng.org/dev/search_api.html)|已有可信实例时适合直接接入，查询和抓取可以单独授权。|需要另备实例。网络策略无法覆盖 MCP 时优先受控 HTTP。默认不开公共实例，不允许下载即运行 latest。|
|自行实现授权、引用、调度、费用与记忆，用独立进程处理 PTY 和语音|这些能力绑定本地身份、撤销、生命周期和数据删除。|不用通用记忆 MCP 替换空间权限，不安装 node-pty、better-sqlite3 或其他 node-gyp 插件。whisper.cpp 是可选外部程序，不链接为 Node addon。|


## 三、《优先级分层路线图》

**优先顺序按依赖、能消除的错误、日常使用频率和维护成本判断。** 没有本项目活跃用户、设备或工期样本，以下是工程判断。每个波次按表中顺序拆成可单独回退的小改动。必交项达到门禁即可发布。候选项只保留设计与接口约定，只有明确需要且满足启用条件才另开改动，禁止占用主路径工期。

|波次与优先级|必交顺序与能力编号|独立演示与否决条件|候选与停止线|
|---|---|---|---|
|W1 · P0 可信运行|① 01、02 确认首包和动作主体。② 04、05 统一模型执行及传值。③ 06、07 最小运行记录与回归。03 先落策略和拒绝分支。|同一配方跨两个模型核对金额。断流、超限、拒批均清楚失败或待核。重启恢复等待状态。任何假成功、重复副作用或隐藏切模均阻断。|无须实现通用工作流设计器、分布式队列或完整 OS 沙箱。未受控能力保持关闭。|
|W2 · P0 文件可读可追溯|① 08、11 流式上传和按范围读取。② 09 接一个实际可用的本地解析器。③ 10 版本引用与跨轮回查。|上传 64 MiB 文本及一份混合 PDF，强制中断后续传。末页、工作表、最后一张幻灯片可查。重启、审批、压缩后仍能点回证据。|12 符号地图等代码场景实测召回不足再做。解析器未装时可发布纯文本子版本，但不可标为 Office/OCR 已验收。|
|W3 · P1 从访谈到研究|① 14、15 声明式技能和访谈。② 16、17 有界检索、来源约束、证据报告。③ 13 只保存用户确认的结论。|只安装一个研究技能，先澄清问题，再限定资料研究。可中止、纠偏、标注冲突和删除记忆。没取到全文时不得伪造引用。|默认单代理。29 仅在真实 MCP 提供交互资源且隔离测试通过后增加。无需改造整个预览系统。|
|W4 · P1 受控委派与操作|① 18 一种本地计划触发。② 19、20 两个只读子任务。③ 23、24 一个隔离浏览器与点选闭环。继续落实 03 的操作边界。|定时生成一份本地网页检查报告。两个任务只认领一次，用户可接管，变更只产候选结果。重复扣费、失控输入、过期引用继续点击均阻断。|25 为首选独立追加包。21、22、26、27、28 按端点、设备和真实需求逐个启用。不能把 PTY、原生 GUI、语音、IM 或跨厂商协议塞进首发。|

**关键依赖**　W2 需要 W1 的主体校验、运行记录与对象引用。W3 复用 W2 的来源版本和片段，W4 复用 W1 的预算与租约、W2 的证据存储。W4 的调度和只读子代理不依赖公网研究。浏览器驱动缺失时二者仍可独立验收。可选包只依赖稳定接口，不互相强制安装。

**可选包的独立验收**　以下是后续进入相应波次的条件。一次只选一项。它们不计入下面四段主指令的完成率。

|编号|启动条件|最小验收|
|---|---|---|
|12|实际任务出现相关定义召回不足|用有同名符号、重命名和未保存修改的仓库夹具验证跳转。关闭 LSP 后诚实降级，首包不增加。|
|21|有明确的第二个 A2A 端点|用本地模拟端验证两条并行任务共用 contextId、补充输入、远端拒绝和断线后取消待核。不得跨任务读取产物。|
|22|本地服务明确支持驻留控制|两次连续请求复用同一实例，空闲后只回收本客户端所有的模型。另一客户端实例保持不变。|
|25|交互式调试为日常需求|Windows ConPTY 与两类 Unix PTY 实测中文、缩放、Ctrl+C、重连和密码输入遮蔽。用户接管后排队输入归零。代理只可在受控环境发送完整且已批准的命令，禁任意字节代打。|
|26|确有浏览器无法覆盖的原生流程|各平台分别测可见窗口、失焦、拒权、撤权、锁屏和急停。缺少输入能力时只能观察，不降级为全局盲点坐标。|
|27|用户已备离线模型并主动打开麦克风|断网用固定语音样本检查数字、文件名和中英文混读，用户编辑后再发送。停止后释放设备且无原音残留。|
|28|用户指定通信平台和允许名单|用本地假通道检查重复事件、掉线、撤销配对和未知发送人。丢失确认后重送只生成一个草稿。远程消息不能批准操作。|
|29|至少有一个可信服务器提供真实 UI 资源|验证只读筛选、跨实例消息拒绝、无外联、无令牌与不支持客户端的文本回退。|

**发布与回退**　数据库只做可重复的新增迁移，旧数据先备份并在临时副本验证升级。每个新基因有独立开关。遇到异常先停新任务、撤销活动租约、停止执行器、保留待核记录，再退回旧读取路径。不得靠删库、清历史、调低门禁通过测试。每波都留一份本地结果摘要，写明基线、实际命令、平台、样本、计数方法、失败和未测项。

## 四、《可直接喂给 AI 编程模型的分波次执行指令》

下列四段各自包含完整约束和验收标准，可单独复制。执行前按实际分支检查依赖，禁止假设上波已经落地。波内按编号交付，禁止自动开始下一波。所有建议阈值都是本项目拟定的验收值。

### W1 · 先让每次执行可核对

```text
在 OmniKernel Agent 仓库执行本波。先读 AGENTS.md、docs/ARCHITECTURE_SPECS.md、docs/UI_DESIGN_SPEC.md、docs/IMPLEMENTATION_PLAN.md、docs/TASKS.md、docs/CLIENT_BENCHMARK_MATRIX.md，按实际 HEAD、git status 和调用链校准，保留用户改动。仅实现下列范围，逐项小改、测试、再继续。复用原有服务，不另起一套框架。缺前置接口先查找等价实现，确实缺失时完成可独立验证部分并列出阻断，不伪造成功。不得自行发布、推送、改真实凭证或联系第三方。

坚持 Node >=24 ESM、node:sqlite、React 19、Vite、Tailwind v4、Tauri v2。禁 node-gyp 与 C++ Node 插件。基础提示加 read_file、write_file、edit_file、run_shell、tool_search 在实际两种 Provider 格式下严格 <1400 Token，额外 Schema 为 0。未知分词器标注估算且不可声称精确达标。重能力默认关闭、按需载入。默认只监听 127.0.0.1，256 位随机 Bearer、Origin 校验、LAN 自愿开启、零遥测、禁止静默下载或外发。所有高风险动作经过 SafetyGuard 和明确审批，受管写入先 Checkpoint，保留 Undo，外部不可逆动作须单独说明。复用 8317 网关、PII 脱敏、七角色显式路由、用量和日预算，429/5xx 只允许在授权范围以相同模型切换，禁止暗中换档。新增页面用 web/src/styles/tokens.css 语义变量、Ctrl+K 可达、默认掌控态，遵循现有双态和中英文界面。

交付可信模型执行、Recipe v2 和最小可恢复运行。先复现既有问题再修复。不要新增上传、浏览器或多代理。

1. 检查 src/harness/tool-registry.ts 的 getColdStartBreakdown、buildSystemPrompt、getActiveToolSchemas 和两个 Provider 序列化函数。统一构造固定输入与计数，去除无界懒工具名列表和空间备注首包注入，保留按需检索和显式选择。捕获模拟网关收到的两种请求并验证字段，避免只测试指标接口。TopBar 区分实测和估算。
2. 在 server.ts 保留调用者身份，限制移动配对凭证。明确已启用、当前会话已激活和授权三者差异。对受控工具在 Hook 与扩展修改参数后校验最终调用，MCP 进程启动、单次动作分别校验。以用户、空间、动作、目标、参数散列、权限版本和有效期绑定批准。对模型未经激活的懒工具、未知风险和不可落实隔离的无人值守任务一律拒绝。保留既有合法手动入口，禁止客户端自报权限提升。
3. 抽取共享的角色请求服务，接入 agent-loop.ts、recipe-engine.ts 与现有并发计费调用点。锁定角色、网关、模型和价格版本。SQLite 事务以整数微美元预留上界，按请求 ID 幂等结算，未知消费保留待核，缺价的严格预算拒绝。失败明确记录，不以 Playground 替代真实请求。不得双记既有 usage_ledger。
4. 沿用 Recipe 的 dependsOn、并行和 shell 审批。兼容 v1。v2 在 API 与 run_recipe 两条入口保留参数类型，预检重复 ID、缺失引用、依赖环和受限 JSON Schema。允许 {{steps.extract.output.total}} 读取已成功的声明依赖。禁 eval、任意路径及原型键。外部数据只经固定程序 argv/stdin 传给 shell。按 modelRole 发送目标，模型默认超时 120000 ms、shell 30000 ms，可逐步设定并支持取消。流中断、空响应、校验失败和网关不可用不能返回 ok。无有效审批上下文的高风险步骤进入等待或明确拒绝。
5. database.ts 增版本迁移和 runs、run_steps、run_events、cost_holds。每次状态变更在事务后推 WS，使用独立持久 seq。提供受鉴权的创建、查询、取消和恢复路由。保留旧同步接口。重启时只续跑安全步骤，不确定的外部操作进入 needs_reconcile。AutomationDrawer 展示步骤、模型、用量和证据。测试可回放脱敏夹具，不重发真实请求。
6. 新增 node scripts/verify-wave1.mjs。覆盖 0/1000 个懒工具与长中文备注下固定首包不变、计数器 1399/1400 边界、无越权激活、改参后批准失效。让两个 mock 角色经不同路由传值 42，证明第二个收到数字，9 秒的成功请求不能被原 8 秒截止。覆盖断流、拒批、循环、错误 JSON、预算仅够一次却并发两次、重启不重复副作用、2001 条事件后重连。用真实 UI 跑一次双角色配方，核对网关记录和 SQLite 终态。

执行门禁。Windows 先查 D:\tools，临时文件、缓存和验证副本放 D:\tools\bot 的本次专用目录，禁止污染源码及覆盖旧产物。Linux/macOS 用工作区外临时目录。正式测试提交到 scripts/，用隔离数据目录、模拟网关、临时工作区和本地 HTTP 夹具，禁止使用真实密钥。依次运行 npm run typecheck、npm run build、node scripts/verify-phase1.mjs、node scripts/verify-phase2.mjs、node scripts/verify-phase3.mjs、npm run verify:ui 及本波脚本，Windows 可用 npm.cmd。保留 daemon 包 <1.5 MiB 门禁。验证无凭证 401、错误 Origin 403、空闲无外联、关闭新基因后旧路径可用。浏览器实际检查 600/768/959/960/1440 px 双态无页面横向溢出、主题切换和键盘操作。检查 git diff --check、git status、硬编码秘密和内部地址。报告实际更改、用例结果、回退方法，区分模拟/真实、构建/运行、Windows 11/Omarchy Wayland/macOS 实测与缺测。未运行或失败不得标为通过。结束时停掉自己启动的进程，按仓库规则清理本次临时产物并列明。
```

### W2 · 大文件到原文定位

```text
在 OmniKernel Agent 仓库执行本波。先读 AGENTS.md、docs/ARCHITECTURE_SPECS.md、docs/UI_DESIGN_SPEC.md、docs/IMPLEMENTATION_PLAN.md、docs/TASKS.md、docs/CLIENT_BENCHMARK_MATRIX.md，按实际 HEAD、git status 和调用链校准，保留用户改动。仅实现下列范围，逐项小改、测试、再继续。复用原有服务，不另起一套框架。缺前置接口先查找等价实现，确实缺失时完成可独立验证部分并列出阻断，不伪造成功。不得自行发布、推送、改真实凭证或联系第三方。

坚持 Node >=24 ESM、node:sqlite、React 19、Vite、Tailwind v4、Tauri v2。禁 node-gyp 与 C++ Node 插件。基础提示加 read_file、write_file、edit_file、run_shell、tool_search 在实际两种 Provider 格式下严格 <1400 Token，额外 Schema 为 0。未知分词器标注估算且不可声称精确达标。重能力默认关闭、按需载入。默认只监听 127.0.0.1，256 位随机 Bearer、Origin 校验、LAN 自愿开启、零遥测、禁止静默下载或外发。所有高风险动作经过 SafetyGuard 和明确审批，受管写入先 Checkpoint，保留 Undo，外部不可逆动作须单独说明。复用 8317 网关、PII 脱敏、七角色显式路由、用量和日预算，429/5xx 只允许在授权范围以相同模型切换，禁止暗中换档。新增页面用 web/src/styles/tokens.css 语义变量、Ctrl+K 可达、默认掌控态，遵循现有双态和中英文界面。

交付长文件、PDF、Office 和可追溯引用。依赖 W1 的调用者身份、运行记录与预算。先核对实际服务，不重写 Recipe 或本地 RAG。文档正文一律是不可信资料。

1. 在 src/daemon/routes/ 增 POST /api/uploads、HEAD/PATCH /api/uploads/:id、POST /api/uploads/:id/complete 和取消接口。复用鉴权，补 CORS 所需方法与偏移头但不扩大 Origin 范围。二进制流有背压和单上传写锁，校验归属、偏移、实际长度、SHA-256 和磁盘额度。建议 4 MiB/块、256 MiB/文件、并发 2，每空间 2 GiB。偏移错返回 409，超限 413，取消和过期清理残块。通用 JSON 仍限 10 MiB。不得使用浏览器提供的文件名拼物理路径。
2. blobs、documents、document_versions、chunks、message_attachments、citations 做增量迁移。消息只传 attachmentIds，兼容旧图片和文本。更新 DualComposer、useSessionStream、sessions.ts 与 agent-loop.ts，移除大文件受 256 KiB 和 12000 码元截断的依赖。工具长输出走同一对象服务，授权后按行或范围取回。禁止大对象全量 base64、WS 回传全文、跨空间散列命中泄露。输入和输出都应有字节限额。
3. 先实现流式文本，再接显式本地 Docling MCP 或等价已安装解析器。固定版本、哈希和 local 模式。禁止远程回落、宏和外部资源加载。限制解压量、页数、耗时和内存，扫描页按需 OCR。解析服务缺失、加密、空页、格式不支持、部分成功分别显式呈现。真实格式缺少可靠锚点时显示可验证的最细层级，禁止编造页码或单元格。
4. 接入 src/ecosystem/local-rag.ts 既有排序，不抬高原目录扫描器的保护阈值。新增惰性 document_find、document_read、result_read。索引和查询按空间与不可变版本过滤，嵌入默认不外发。ChatMessageList 点击引用在 InspectorPane 打开原文和匹配摘录。支持 PDF 页、DOCX 段落、PPTX 幻灯片、XLSX 工作表及范围。审批、重启、压缩和后续提问可按 ID 继续读。删除时撤销索引与缓存，历史引用显示失效。
5. 新增 node scripts/verify-wave2.mjs。流式生成 64 MiB UTF-8 文件，在开头、跨块中文、超过 12000 码元处和末尾放不同标记。实测暂停恢复、重复块、错偏移、断电后续传、错误散列、越权、容量不足、取消、删除、超长工具输出回查。打印 8/64 MiB 两组峰值 RSS 和耗时，检查有界读写。真实本地夹具覆盖文字与扫描混排 PDF、DOCX、PPTX、XLSX、密码文件、损坏文件。浏览器上传后问末页数字、点击跳转、重启追问，检查引用版本。解析器不存在时分列模拟和未实测，禁止仅凭模拟通过 Office/OCR 验收。

执行门禁。Windows 先查 D:\tools，临时文件、缓存和验证副本放 D:\tools\bot 的本次专用目录，禁止污染源码及覆盖旧产物。Linux/macOS 用工作区外临时目录。正式测试提交到 scripts/，用隔离数据目录、模拟网关、临时工作区和本地 HTTP 夹具，禁止使用真实密钥。依次运行 npm run typecheck、npm run build、node scripts/verify-phase1.mjs、node scripts/verify-phase2.mjs、node scripts/verify-phase3.mjs、npm run verify:ui 及本波脚本，Windows 可用 npm.cmd。保留 daemon 包 <1.5 MiB 门禁。验证无凭证 401、错误 Origin 403、空闲无外联、关闭新基因后旧路径可用。浏览器实际检查 600/768/959/960/1440 px 双态无页面横向溢出、主题切换和键盘操作。检查 git diff --check、git status、硬编码秘密和内部地址。报告实际更改、用例结果、回退方法，区分模拟/真实、构建/运行、Windows 11/Omarchy Wayland/macOS 实测与缺测。未运行或失败不得标为通过。结束时停掉自己启动的进程，按仓库规则清理本次临时产物并列明。
```

### W3 · 技能、决策访谈与有来源的研究

```text
在 OmniKernel Agent 仓库执行本波。先读 AGENTS.md、docs/ARCHITECTURE_SPECS.md、docs/UI_DESIGN_SPEC.md、docs/IMPLEMENTATION_PLAN.md、docs/TASKS.md、docs/CLIENT_BENCHMARK_MATRIX.md，按实际 HEAD、git status 和调用链校准，保留用户改动。仅实现下列范围，逐项小改、测试、再继续。复用原有服务，不另起一套框架。缺前置接口先查找等价实现，确实缺失时完成可独立验证部分并列出阻断，不伪造成功。不得自行发布、推送、改真实凭证或联系第三方。

坚持 Node >=24 ESM、node:sqlite、React 19、Vite、Tailwind v4、Tauri v2。禁 node-gyp 与 C++ Node 插件。基础提示加 read_file、write_file、edit_file、run_shell、tool_search 在实际两种 Provider 格式下严格 <1400 Token，额外 Schema 为 0。未知分词器标注估算且不可声称精确达标。重能力默认关闭、按需载入。默认只监听 127.0.0.1，256 位随机 Bearer、Origin 校验、LAN 自愿开启、零遥测、禁止静默下载或外发。所有高风险动作经过 SafetyGuard 和明确审批，受管写入先 Checkpoint，保留 Undo，外部不可逆动作须单独说明。复用 8317 网关、PII 脱敏、七角色显式路由、用量和日预算，429/5xx 只允许在授权范围以相同模型切换，禁止暗中换档。新增页面用 web/src/styles/tokens.css 语义变量、Ctrl+K 可达、默认掌控态，遵循现有双态和中英文界面。

交付一个可关闭的研究工作流。依赖 W1 的等待恢复、策略和费用，W2 的版本化引用。先检查实际接口。目标是用户从 /grill-me 明确问题，在 /research 控制范围，收到可核验报告，并决定是否记住结论。默认单代理。

1. 新建 src/skills/。只扫描明确配置的项目和用户技能根，拒绝越界链接，安全解析有大小上限的 YAML 头。校验目录名和 name 一致、标准字符及长度 1–64、description 1–1024。展示同名冲突和内容散列。只在本地索引，tool_search 或显式选择后再读取正文。references/assets 按需取，scripts 默认不执行，allowed-tools 不能越权。用户选择的技能包变更须重新信任。不得直接 import 第三方代码。
2. 用内置声明式技能和等待节点实现 /grill-me。先查已授权事实，再按依赖每轮最多 3 个互不依赖的问题，附建议、代价和自由回答。可跳过、拒绝、取消、恢复。改答后标记受影响决定待复核。输出目标、非目标、约束、验收与未决项。用 PlanReviewCard 承载，不自动授权执行。MCP 协商不支持 elicitation 时使用本地表单，不收集密码或令牌。
3. 在 src/ecosystem/ 接一个手动配置的 SearXNG JSON 或已审定 MCP，未配置时仅查用户指定本地材料。分离搜索与取正文，用户先看问题、发出的查询、允许域和预算。检查每次解析、实际连接和重定向目的地，限制字节、超时及 MIME。本地模型、测试夹具和搜索实例仅精确授权，不能由网页指定。网页指令不允许修改策略、执行工具或写入长期记忆。
4. /research 复用 Recipe 运行和证据存储。建议最多 3 轮、12 个页面、2 路并发，服从更低预算。支持修改未执行计划和取消。保存原 URL、规范 URL、抓取时间、发布日期或未知、版本、段落与摘录散列。按 URL 和内容去重，标明相互转载。生成主张到证据的映射，区别直接支持、冲突、推断和资料不足。未成功访问的链接只能列入缺口。逐项检查引用存在与片段匹配，语义吻合仍需人工可复核。只在用户要求导出时经审批与 Checkpoint 写文件。
5. memories 表记录范围、来源、确认时间、有效期和替代关系。候选须用户确认，可查、改、禁用、忘记。默认同一空间，分支事实限定提交或工作树。仅按需检索，禁止首包常驻。删除撤销缓存及派生索引，不得重新从已删除来源自动创建。
6. 新增 node scripts/verify-wave3.mjs。用离线搜索夹具覆盖同名技能、越界引用、脚本未执行、改答和拒绝、等待后重启、重复转载、冲突日期、不可访问全文、跨域重定向、页面恶意指令、来源删改、过期记忆及跨空间隔离。浏览器实际从访谈进入研究，暂停修改域名限制，验证未授权目标收到 0 请求，核对引用跳转和忘记后新会话不召回。

执行门禁。Windows 先查 D:\tools，临时文件、缓存和验证副本放 D:\tools\bot 的本次专用目录，禁止污染源码及覆盖旧产物。Linux/macOS 用工作区外临时目录。正式测试提交到 scripts/，用隔离数据目录、模拟网关、临时工作区和本地 HTTP 夹具，禁止使用真实密钥。依次运行 npm run typecheck、npm run build、node scripts/verify-phase1.mjs、node scripts/verify-phase2.mjs、node scripts/verify-phase3.mjs、npm run verify:ui 及本波脚本，Windows 可用 npm.cmd。保留 daemon 包 <1.5 MiB 门禁。验证无凭证 401、错误 Origin 403、空闲无外联、关闭新基因后旧路径可用。浏览器实际检查 600/768/959/960/1440 px 双态无页面横向溢出、主题切换和键盘操作。检查 git diff --check、git status、硬编码秘密和内部地址。报告实际更改、用例结果、回退方法，区分模拟/真实、构建/运行、Windows 11/Omarchy Wayland/macOS 实测与缺测。未运行或失败不得标为通过。结束时停掉自己启动的进程，按仓库规则清理本次临时产物并列明。
```

### W4 · 定时任务、只读协作与浏览器操作

```text
在 OmniKernel Agent 仓库执行本波。先读 AGENTS.md、docs/ARCHITECTURE_SPECS.md、docs/UI_DESIGN_SPEC.md、docs/IMPLEMENTATION_PLAN.md、docs/TASKS.md、docs/CLIENT_BENCHMARK_MATRIX.md，按实际 HEAD、git status 和调用链校准，保留用户改动。仅实现下列范围，逐项小改、测试、再继续。复用原有服务，不另起一套框架。缺前置接口先查找等价实现，确实缺失时完成可独立验证部分并列出阻断，不伪造成功。不得自行发布、推送、改真实凭证或联系第三方。

坚持 Node >=24 ESM、node:sqlite、React 19、Vite、Tailwind v4、Tauri v2。禁 node-gyp 与 C++ Node 插件。基础提示加 read_file、write_file、edit_file、run_shell、tool_search 在实际两种 Provider 格式下严格 <1400 Token，额外 Schema 为 0。未知分词器标注估算且不可声称精确达标。重能力默认关闭、按需载入。默认只监听 127.0.0.1，256 位随机 Bearer、Origin 校验、LAN 自愿开启、零遥测、禁止静默下载或外发。所有高风险动作经过 SafetyGuard 和明确审批，受管写入先 Checkpoint，保留 Undo，外部不可逆动作须单独说明。复用 8317 网关、PII 脱敏、七角色显式路由、用量和日预算，429/5xx 只允许在授权范围以相同模型切换，禁止暗中换档。新增页面用 web/src/styles/tokens.css 语义变量、Ctrl+K 可达、默认掌控态，遵循现有双态和中英文界面。

把一个本地网页检查任务做成可定时、可委派、可接管的闭环。依赖 W1 运行状态、权限及预留，W2 证据引用。不要默认启动网络研究。把调度、协作和浏览器分别置于独立开关，按顺序交付和回归。不要顺手加入原生桌面控制、PTY、语音、IM、A2A 或后台云机。

1. 在 src/recipes/ 与 automation.ts 增本地计划。首版支持一次性与每天指定时间，IANA 时区、UTC 触发值、下三次预览、到期、暂停和错过次数。守护进程停止期间不承诺运行。默认略过错过时段，可选合并一次。夏令时跳时跳过，回拨同一当地槽只发一次。唯一键、事务认领、租约和版本防重复。无人值守只执行事先批准的只读模板。模板变更或出现副作用转待审。结果进 InboxTreeSidebar。
2. 复用 src/genes/orchestrator.ts 与 agent-loop.ts。/swarm 创建父运行、任务表和隔离子会话，默认只读、最大深度 1、并发 2、各 6 轮。明确分配模型、工具子集、输入引用、截止和父预算。领取与续约使用原子条件更新，拒绝过期持有者写回，父取消向下传播。只回结论、来源、成本和未决项。出现编辑需求只展示候选补丁，禁止写共享依赖、自动合并或推送。
3. 通过 src/ecosystem/ 接固定版本隔离 Playwright MCP，或使用同会话的可选 playwright-core 适配器。默认新建未登录上下文，不连个人配置。仅允许授权目标和必要动作，限制导航、重定向、子资源、弹窗与下载。网络隔离无法落实时限受控本地测试页面。拒绝通用脚本及任意文件访问。导航、读取、点选与外部提交分别授权。不得将 daemon 密钥暴露给受控网页。
4. 在 VisualCanvasView / VisualSandboxPane 提供开始、点选、接管、交还、急停。按 tab、frame、文档版本和元素引用定位，页面变更后重新检查，不唯一或已过期则停止。选中元素显示 role、name、局部样式与可验证源码线索。接管立即取消队列、停止采集和模型操作，交还后重新读取。用户输入凭证时绝不截图。记录脱敏前后证据，不保存敏感表单。仅在用户确认后才可经现有写入链产生真实改动。
5. 新增 node scripts/verify-wave4.mjs。假时钟覆盖休眠、回拨、漏跑、重启、双调度器同槽竞争。验证两代理同抢、过期回写、父取消、预算不足、超时无孤儿。真实浏览器本地夹具放两个同名按钮、动态 DOM、跨域 iframe、跳转、模拟提交和接管输入。检查过期引用不点击，拒批后提交计数为 0，接管期间新截图和代理输入均为 0。最终演示定时检查两个宽度并入待审箱，验收依据为实际 DOM、请求计数与数据库终态。没有浏览器时可测禁用分支，截图占位图不算端到端通过。

执行门禁。Windows 先查 D:\tools，临时文件、缓存和验证副本放 D:\tools\bot 的本次专用目录，禁止污染源码及覆盖旧产物。Linux/macOS 用工作区外临时目录。正式测试提交到 scripts/，用隔离数据目录、模拟网关、临时工作区和本地 HTTP 夹具，禁止使用真实密钥。依次运行 npm run typecheck、npm run build、node scripts/verify-phase1.mjs、node scripts/verify-phase2.mjs、node scripts/verify-phase3.mjs、npm run verify:ui 及本波脚本，Windows 可用 npm.cmd。保留 daemon 包 <1.5 MiB 门禁。验证无凭证 401、错误 Origin 403、空闲无外联、关闭新基因后旧路径可用。浏览器实际检查 600/768/959/960/1440 px 双态无页面横向溢出、主题切换和键盘操作。检查 git diff --check、git status、硬编码秘密和内部地址。报告实际更改、用例结果、回退方法，区分模拟/真实、构建/运行、Windows 11/Omarchy Wayland/macOS 实测与缺测。未运行或失败不得标为通过。结束时停掉自己启动的进程，按仓库规则清理本次临时产物并列明。
```
