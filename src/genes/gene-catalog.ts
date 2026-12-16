import type { OmniDatabase } from '../storage/database.js';
import type { GeneDefinition } from '../types.js';

const GENES_KV_KEY = 'genes';

interface PersistedGeneState {
  enabled: boolean;
  config?: Record<string, unknown>;
}

const DEFAULT_GENES: GeneDefinition[] = [
  {
    id: 'tool_search',
    name: '按需工具检索',
    description: '扩展工具默认零 Schema 休眠，执行检索时按需加载参数以节省上下文空间。',
    sourceClient: 'builtin',
    category: 'kernel',
    kind: 'tool',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['tool_search'],
  },
  {
    id: 'session_fork',
    name: '对话分支分叉',
    description: '按消息节点分叉新对话流，不同探索方向互不干扰、不串上下文。',
    sourceClient: 'builtin',
    category: 'kernel',
    kind: 'tool',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['fork_session'],
  },
  {
    id: 'editable_handoff',
    name: '会话交接新开',
    description: '将当前对话浓缩为可编辑的结构化交接摘要，在新会话无缝继续执行。',
    sourceClient: 'builtin',
    category: 'workflow',
    kind: 'tool',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['draft_handoff'],
  },
  {
    id: 'codex_steering',
    name: '运行中插话与排队',
    description: '模型执行期间支持 Enter 实时补充指令纠偏，Tab 将后续指令加入队列自动接续。',
    sourceClient: 'builtin',
    category: 'workflow',
    kind: 'runtime',
    enabled: true,
    lazy: true,
    tokenCost: 0,
  },
  {
    id: 'safety_guard',
    name: '危险操作安全拦截',
    description: '始终开启的安全护栏：自动拦截破坏性命令与越界访问并保存修改前快照。',
    sourceClient: 'builtin',
    category: 'safety',
    kind: 'core',
    locked: true,
    enabled: true,
    lazy: true,
    tokenCost: 0,
  },
  {
    id: 'pii_redactor',
    name: '可逆隐私脱敏',
    description: '在发送至远端模型前自动替换密钥、手机号和邮箱，流式返回时本地无感还原。',
    sourceClient: 'builtin',
    category: 'safety',
    kind: 'runtime',
    enabled: true,
    lazy: true,
    tokenCost: 0,
  },
  {
    id: 'split_arena',
    name: '多模型并发盲测',
    description: '同屏对比 2-4 个模型的输出质量与耗时，支持匿名盲测及自动裁判评分。',
    sourceClient: 'builtin',
    category: 'routing',
    kind: 'tool',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['run_split_arena'],
  },
  {
    id: 'cross_review',
    name: '独立模型代码审查',
    description: '使用独立审查模型检查本次代码改动快照，输出分级问题报告与修复建议。',
    sourceClient: 'builtin',
    category: 'routing',
    kind: 'tool',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['cross_model_review'],
  },
  {
    id: 'visual_sandbox',
    name: '实时预览画布与截屏',
    description: '隔离运行前端网页、图表与互动组件，支持报错自动捕获与页面截屏。',
    sourceClient: 'builtin',
    category: 'visual',
    kind: 'tool',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['create_artifact', 'capture_screenshot'],
  },
  {
    id: 'omarchy_theme_sync',
    name: '系统外观实时同步',
    description: '自动跟随系统配色方案变化实时刷新界面主题色，支持深色与浅色外观。',
    sourceClient: 'builtin',
    category: 'visual',
    kind: 'runtime',
    enabled: true,
    lazy: true,
    tokenCost: 0,
  },
  {
    id: 'worktree_isolation',
    name: '隔离工作区并行修改',
    description: '基于独立 Git 分支创建隔离工作目录，安全复用依赖并支持一键合并回主分支。',
    sourceClient: 'builtin',
    category: 'workflow',
    kind: 'tool',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['create_worktree'],
  },
  {
    id: 'ts_extensions',
    name: '自定义热重载扩展',
    description: '加载工作区本地 TypeScript 扩展脚本，支持会话中途即时热重载生效。',
    sourceClient: 'builtin',
    category: 'ecosystem',
    kind: 'tool',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['reload_extensions'],
  },
  {
    id: 'deterministic_hooks',
    name: '工具调用触发规则',
    description: '在工具调用前后或回合结束时运行自定义脚本或命令，实现自动化校验与拦截。',
    sourceClient: 'builtin',
    category: 'safety',
    kind: 'runtime',
    enabled: true,
    lazy: true,
    tokenCost: 0,
  },
  {
    id: 'yaml_recipes',
    name: '可复用 YAML 工作流',
    description: '通过版本化的 YAML 模板定义带参数的多步骤与并行自动化任务流。',
    sourceClient: 'builtin',
    category: 'workflow',
    kind: 'tool',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['run_recipe'],
  },
  {
    id: 'script_mode',
    name: '无网脚本批处理',
    description: '在隔离沙盒中一次编排并执行多次文件读取或检查调用，大幅降低交互延迟。',
    sourceClient: 'builtin',
    category: 'kernel',
    kind: 'tool',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['run_script_mode'],
  },
  {
    id: 'acp_workers',
    name: '外部编程助手接入',
    description: '连接并调用本机已安装的外部命令行编程代理协同完成子任务。',
    sourceClient: 'builtin',
    category: 'ecosystem',
    kind: 'tool',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['acp_dispatch'],
  },
  {
    id: 'lsp_ondemand',
    name: '按需语法类型诊断',
    description: '改写代码后增量检查语法与类型报错并回传自愈，闲置 3 分钟后自动休眠释放内存。',
    sourceClient: 'builtin',
    category: 'ecosystem',
    kind: 'tool',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['lsp_diagnose'],
  },
  {
    id: 'local_rag',
    name: '本地文档检索',
    description: '按需对项目文档建立本地切片索引（支持 BM25 与向量混合检索），闲置时零内存占用。',
    sourceClient: 'builtin',
    category: 'ecosystem',
    kind: 'tool',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['rag_search'],
  },
  {
    id: 'document_intelligence',
    name: '大文件上传与原文引用',
    description: '支持流式分块续传、本地解析大文件/PDF/Office 与大体积工具输出按范围回查，提供不可变版本原文定位引用。',
    sourceClient: 'builtin',
    category: 'ecosystem',
    kind: 'tool',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['document_find', 'document_read', 'result_read'],
  },
  {
    id: 'skills_registry',
    name: '声明式技能与信任管理',
    description: '扫描受控技能目录中的 SKILL.md，校验名称冲突、内容散列与变更复审，按需加载正文与参考资料，脚本默认不执行。',
    sourceClient: 'builtin',
    category: 'ecosystem',
    kind: 'tool',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['skill_search', 'skill_read'],
  },
  {
    id: 'grill_me',
    name: '决策访谈 (/grill-me)',
    description: '先核查已授权事实，再按依赖分轮提出最多 3 个独立关键决策，支持改答级联复核并输出可审阅决策摘要。',
    sourceClient: 'builtin',
    category: 'workflow',
    kind: 'tool',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['grill_start', 'grill_answer'],
  },
  {
    id: 'web_research',
    name: '受控联网搜索与有来源研究',
    description: '分离搜索与受控抓取（域名白名单/重定向与内网拦截），去重并标注转载与冲突，生成逐项可核验引用的研究报告。',
    sourceClient: 'builtin',
    category: 'workflow',
    kind: 'tool',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['web_search', 'web_fetch', 'research_run'],
  },
  {
    id: 'long_term_memory',
    name: '跨会话长期记忆管理',
    description: '按空间与分支隔离保存待确认与已确认记忆，记录来源、有效期与替代关系，仅按需检索且支持纠错、禁用与彻底遗忘。',
    sourceClient: 'builtin',
    category: 'kernel',
    kind: 'tool',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['memory_search', 'memory_propose'],
  },
  {
    id: 'local_scheduler',
    name: '本地定时计划调度',
    description: '支持一次性与每日 IANA 时区计划任务、夏令时防重、休眠错过策略与仅限预批准只读模板的无人值守巡检。',
    sourceClient: 'builtin',
    category: 'workflow',
    kind: 'tool',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['schedule_list', 'schedule_create'],
  },
  {
    id: 'swarm_readonly',
    name: '只读并行子代理协作',
    description: '按最大深度 1、并发 2、每代理 6 轮与共享微美元预算分派隔离只读子任务，涉及改动仅输出候选补丁待人工审阅。',
    sourceClient: 'builtin',
    category: 'workflow',
    kind: 'tool',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['swarm_run', 'swarm_status'],
  },
  {
    id: 'controlled_browser',
    name: '隔离浏览器与点选操控',
    description: '使用全新未登录隔离上下文执行流式逐行动作与元素点选，支持双击 Esc 急停、人工输入自动接管与高危提交强审批。',
    sourceClient: 'builtin',
    category: 'visual',
    kind: 'tool',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['browser_start', 'browser_inspect', 'browser_action', 'browser_stream_dsl'],
  },
  {
    id: 'interactive_pty',
    name: '可重连交互终端 (PTY)',
    description: '基于独立隔离 PTY 辅助进程提供支持缩放、Ctrl+C、人工接管清队、密码遮蔽与重启只读历史的可重连交互终端（零 Node C++ 插件）。',
    sourceClient: 'builtin',
    category: 'workflow',
    kind: 'tool',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['pty_create', 'pty_list', 'pty_exec', 'pty_read', 'pty_close'],
  },
  {
    id: 'live_pilot',
    name: '电脑控制 · 单窗口 (LivePilot)',
    description: '默认关闭。Windows 用户可选择一个支持的窗口，读取控件并逐次确认操作。无截图和坐标点击，双击 Esc 急停。',
    sourceClient: 'builtin',
    category: 'visual',
    kind: 'tool',
    enabled: false,
    lazy: true,
    tokenCost: 0,
    tools: ['live_pilot_probe', 'live_pilot_inspect', 'live_pilot_start', 'live_pilot_stream_dsl', 'live_pilot_stop'],
  },
  {
    id: 'voice_input',
    name: '可插拔离线语音输入',
    description: '默认关闭的可选语音听写：优先浏览器语音识别或用户预装本地 whisper.cpp / 网关 STT，转写仅落入输入框草稿供编辑且停止即释放设备无残留。',
    sourceClient: 'builtin',
    category: 'workflow',
    kind: 'runtime',
    enabled: false,
    lazy: true,
    tokenCost: 0,
  },
  {
    id: 'repo_map',
    name: '仓库符号地图',
    description: '优先复用按需 LSP 提取工作区符号定义、签名与引用排序，LSP 关闭时诚实降级为纯正则符号路径列表（零冷启动开销）。',
    sourceClient: 'builtin',
    category: 'ecosystem',
    kind: 'tool',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['get_repo_map'],
  },
  {
    id: 'local_model_lifecycle',
    name: '本地模型驻留与空闲回收',
    description: '针对明确支持驻留控制的本地网关展示加载/就绪/等待队列与 TTL 状态，严格仅回收本客户端发起加载的实例，绝不卸载外部实例。',
    sourceClient: 'builtin',
    category: 'routing',
    kind: 'tool',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['local_model_status', 'local_model_evict'],
  },
  {
    id: 'im_bridge',
    name: 'IM 外部任务入口',
    description: '默认关闭的外部通信入口（Telegram 长轮询 / Webhook / Discord）：支持配对码、发送人白名单与持久化去重游标，仅允许查本人状态与提交待审草稿，严禁批准高危操作。',
    sourceClient: 'builtin',
    category: 'ecosystem',
    kind: 'runtime',
    enabled: false,
    lazy: true,
    tokenCost: 0,
  },
  {
    id: 'a2a_bridge',
    name: 'A2A v1.0 跨代理交接桥',
    description: '默认关闭的远端 A2A v1.0 协作协议桥：仅连接用户显式配置的远端端点，支持 contextId 多轮并行任务、补充输入、产物隔离与断线取消待核（绝不透传主令牌）。',
    sourceClient: 'builtin',
    category: 'ecosystem',
    kind: 'tool',
    enabled: false,
    lazy: true,
    tokenCost: 0,
    tools: ['a2a_dispatch', 'a2a_status', 'a2a_cancel'],
  },
  {
    id: 'mcp_apps',
    name: 'MCP Apps 工具交互视图',
    description: '默认关闭的受审定 ui:// 只读交互资源沙盒：独立隔离源、严格 CSP 与每实例 nonce，禁止外链/主令牌/直接调工具，动作请求须重新经 SafetyGuard 审批，支持纯文本优雅回退。',
    sourceClient: 'builtin',
    category: 'ecosystem',
    kind: 'runtime',
    enabled: false,
    lazy: true,
    tokenCost: 0,
  },
];

export class GeneCatalog {
  private readonly db: OmniDatabase;
  private readonly catalog: Map<string, GeneDefinition> = new Map();

  constructor(db: OmniDatabase) {
    this.db = db;
    this.initCatalog();
  }

  private initCatalog(): void {
    const persisted = this.db.getSetting<Record<string, PersistedGeneState>>(GENES_KV_KEY, {});
    for (const def of DEFAULT_GENES) {
      const saved = persisted[def.id];
      this.catalog.set(def.id, {
        ...def,
        enabled: def.locked ? true : saved ? Boolean(saved.enabled) : def.enabled,
        ...(saved?.config ? { config: { ...saved.config } } : def.config ? { config: { ...def.config } } : {}),
      });
    }
    // Persist merged state if first run or new genes added
    this.persistState();
  }

  private persistState(): void {
    const serialized: Record<string, PersistedGeneState> = {};
    for (const [id, gene] of this.catalog.entries()) {
      serialized[id] = {
        enabled: gene.locked ? true : gene.enabled,
        ...(gene.config ? { config: gene.config } : {}),
      };
    }
    this.db.setSetting(GENES_KV_KEY, serialized);
  }

  listGenes(): GeneDefinition[] {
    return [...this.catalog.values()].map((g) => ({
      ...g,
      ...(g.tools ? { tools: [...g.tools] } : {}),
      ...(g.config ? { config: { ...g.config } } : {}),
    }));
  }

  getGene(id: string): GeneDefinition | undefined {
    const gene = this.catalog.get(id);
    if (!gene) return undefined;
    return {
      ...gene,
      ...(gene.tools ? { tools: [...gene.tools] } : {}),
      ...(gene.config ? { config: { ...gene.config } } : {}),
    };
  }

  isEnabled(id: string): boolean {
    const gene = this.catalog.get(id);
    if (!gene) return false;
    return gene.locked ? true : gene.enabled;
  }

  setGeneEnabled(id: string, enabled: boolean): GeneDefinition | undefined {
    const existing = this.catalog.get(id);
    if (!existing) return undefined;
    if (existing.locked && !enabled) {
      return this.getGene(id);
    }
    const updated: GeneDefinition = {
      ...existing,
      enabled: existing.locked ? true : Boolean(enabled),
    };
    this.catalog.set(id, updated);
    this.persistState();
    return this.getGene(id);
  }

  updateGeneConfig(id: string, cfg: Record<string, unknown>): GeneDefinition | undefined {
    const existing = this.catalog.get(id);
    if (!existing) return undefined;
    const updated: GeneDefinition = {
      ...existing,
      config: {
        ...(existing.config ?? {}),
        ...cfg,
      },
    };
    this.catalog.set(id, updated);
    this.persistState();
    return this.getGene(id);
  }
}
