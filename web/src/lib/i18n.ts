import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { AppLocale, GeneDefinition } from '../../../src/types';

export type { AppLocale };

const LOCALE_STORAGE_KEY = 'omnikernel_locale';

export interface CapabilityCopy {
  name: string;
  description: string;
}

const CAPABILITY_TRANSLATIONS: Record<AppLocale, Record<string, CapabilityCopy>> = {
  'zh-CN': {
    tool_search: {
      name: '按需工具检索',
      description: '按需加载扩展工具结构，保持冷启动轻量',
    },
    session_fork: {
      name: '对话分支分叉',
      description: '从任意节点新建独立对话分支',
    },
    editable_handoff: {
      name: '会话交接新开',
      description: '将进展浓缩为可编辑交接摘要并新开对话',
    },
    codex_steering: {
      name: '运行中插话与排队',
      description: '支持生成期间实时插话与后续排队',
    },
    safety_guard: {
      name: '高危操作安全拦截',
      description: '拦截破坏性命令与越界写入，修改前自动快照',
    },
    pii_redactor: {
      name: '可逆隐私脱敏',
      description: '外发前本地隐藏密钥、手机号与邮箱并可还原',
    },
    split_arena: {
      name: '多模型并发对比',
      description: '同屏对比 2-4 个模型回答、耗时与盲测评分',
    },
    cross_review: {
      name: '独立模型代码审查',
      description: '调用独立审查模型检查代码变更与修复建议',
    },
    visual_sandbox: {
      name: '实时预览画布与截屏',
      description: '隔离运行交互网页与图表，支持报错捕获与截屏',
    },
    omarchy_theme_sync: {
      name: '系统配色实时同步',
      description: '实时同步系统主题配色，支持深浅切换',
    },
    worktree_isolation: {
      name: '隔离工作区并行修改',
      description: '创建独立 Git 分支目录并支持一键合并',
    },
    ts_extensions: {
      name: '热重载本地扩展',
      description: '加载并热重载工作区 TypeScript 扩展',
    },
    deterministic_hooks: {
      name: '自动触发规则',
      description: '在工具调用前后或回合结束执行校验钩子',
    },
    yaml_recipes: {
      name: 'YAML 自动化工作流',
      description: '按 YAML 模板编排多步骤串并行任务',
    },
    script_mode: {
      name: '无网脚本批处理',
      description: '在无网络沙盒中批量执行多步文件与检查',
    },
    acp_workers: {
      name: '外部编程助手接入',
      description: '调用本机外部命令行编程代理协作处理子任务',
    },
    lsp_ondemand: {
      name: '按需语法类型诊断',
      description: '写入代码后自动检查语法类型，闲置自动休眠',
    },
    local_rag: {
      name: '本地文档分块检索',
      description: '按需索引本地文档并提供可溯源行号引用',
    },
    document_intelligence: {
      name: '大文件与原文定位',
      description: '大文件分块解析、超长输出回查与原文定位',
    },
    skills_registry: {
      name: '声明式技能与信任管理',
      description: '扫描受控技能目录与内容校验，默认不执行脚本',
    },
    grill_me: {
      name: '决策访谈',
      description: '核查事实后分轮澄清关键决策并生成摘要',
    },
    web_research: {
      name: '受控搜索与有来源研究',
      description: '分离搜索与允许域抓取，自动去重与引用核验',
    },
    long_term_memory: {
      name: '跨会话长期记忆',
      description: '按空间管理待确认及已确认记忆，支持随时遗忘',
    },
    local_scheduler: {
      name: '本地计划调度',
      description: '按时区执行一次性或每日定时只读任务',
    },
    swarm_readonly: {
      name: '只读并行协作',
      description: '只读子代理共享预算并行分析，补丁需确认落盘',
    },
    controlled_browser: {
      name: '隔离受控浏览器',
      description: '未登录隔离浏览器受控操作，支持急停与接管',
    },
  },
  en: {
    tool_search: {
      name: 'On-Demand Tool Discovery',
      description: 'Loads optional tool schemas only when needed',
    },
    session_fork: {
      name: 'Conversation Branching',
      description: 'Forks independent branches from any turn',
    },
    editable_handoff: {
      name: 'Session Handoff',
      description: 'Summarizes progress into an editable fresh chat',
    },
    codex_steering: {
      name: 'Mid-Run Steer & Queue',
      description: 'Steers active runs or queues follow-up turns',
    },
    safety_guard: {
      name: 'Destructive Action Guard',
      description: 'Blocks risky commands and saves edit checkpoints',
    },
    pii_redactor: {
      name: 'Reversible Privacy Mask',
      description: 'Redacts keys, phones, and emails before sending',
    },
    split_arena: {
      name: 'Multi-Model Arena',
      description: 'Compares 2-4 models side by side with blind scoring',
    },
    cross_review: {
      name: 'Independent Code Review',
      description: 'Audits diffs with a separate reviewer model',
    },
    visual_sandbox: {
      name: 'Live Canvas & Snapshots',
      description: 'Runs interactive previews safely with snapshots',
    },
    omarchy_theme_sync: {
      name: 'Live System Theme Sync',
      description: 'Syncs local system colors across light and dark',
    },
    worktree_isolation: {
      name: 'Isolated Git Worktrees',
      description: 'Creates per-task Git worktrees with branch merge',
    },
    ts_extensions: {
      name: 'Hot-Reload Extensions',
      description: 'Loads and hot-reloads local TypeScript extensions',
    },
    deterministic_hooks: {
      name: 'Lifecycle Trigger Hooks',
      description: 'Runs shell, script, or HTTP checks on events',
    },
    yaml_recipes: {
      name: 'YAML Workflow Recipes',
      description: 'Runs parameterized multi-step YAML workflows',
    },
    script_mode: {
      name: 'Offline Batch Scripting',
      description: 'Runs multi-step file checks in an offline sandbox',
    },
    acp_workers: {
      name: 'External Coding CLIs',
      description: 'Delegates subtasks to local coding CLIs',
    },
    lsp_ondemand: {
      name: 'Auto-Sleep Type Diagnostics',
      description: 'Checks TypeScript/JS files on demand and sleeps idle',
    },
    local_rag: {
      name: 'Local Chunked Docs',
      description: 'Indexes workspace docs on demand with line citations',
    },
    document_intelligence: {
      name: 'Large Files & Source Citations',
      description: 'Chunked uploads, range reads, and source citations',
    },
    skills_registry: {
      name: 'Declarative Skills & Trust',
      description: 'Scans SKILL.md roots with hash and trust checks',
    },
    grill_me: {
      name: 'Decision Interview',
      description: 'Clarifies key decisions in rounds with fact checks',
    },
    web_research: {
      name: 'Controlled Search & Research',
      description: 'Allowlisted web search and fetch with verified cites',
    },
    long_term_memory: {
      name: 'Long-Term Memory Manager',
      description: 'Space-scoped confirmed memories with forget controls',
    },
    local_scheduler: {
      name: 'Local Task Scheduler',
      description: 'Runs timezone-aware local schedules into inbox',
    },
    swarm_readonly: {
      name: 'Read-Only Swarm',
      description: 'Read-only parallel subagents with shared budget',
    },
    controlled_browser: {
      name: 'Isolated Controlled Browser',
      description: 'Unauthenticated sandbox browser with human takeover',
    },
  },
};

export function getCapabilityCopy(gene: GeneDefinition, locale: AppLocale): CapabilityCopy {
  return (
    CAPABILITY_TRANSLATIONS[locale]?.[gene.id] ?? {
      name: gene.name,
      description: gene.description,
    }
  );
}

export function localizeDefaultName(rawName: string, locale: AppLocale): string {
  if (rawName === 'Default Workspace') {
    return locale === 'en' ? 'Default Workspace' : '默认工作区';
  }
  if (rawName === 'Main Session' || rawName === 'New Session') {
    return locale === 'en' ? 'New Chat' : '新对话';
  }
  return rawName;
}

export interface TranslationDictionary {
  common: {
    close: string;
    cancel: string;
    save: string;
    delete: string;
    refresh: string;
    retry: string;
    running: string;
    done: string;
    failed: string;
    enabled: string;
    disabled: string;
    loading: string;
    empty: string;
    worktreeTag: string;
  };
  topbar: {
    toggleLeftDrawer: string;
    switchWorkspace: string;
    deleteWorkspaceLabel: string;
    modeCode: string;
    modeCanvas: string;
    modeCodeTitle: string;
    modeCanvasTitle: string;
    contextCostTitle: string;
    budgetHealthy: string;
    budgetExceeded: string;
    systemPrompt: string;
    coreTools: string;
    onDemandTools: string;
    coldStartTotal: string;
    historyMessages: string;
    cacheHit: string;
    todaySpend: string;
    heldBudget: string;
    reconcilePending: string;
    badgeEstimated: string;
    badgeMeasured: string;
    activeModel: string;
    extensionsMenu: string;
    arena: string;
    capabilities: string;
    automation: string;
    integrations: string;
    mobileRemote: string;
    commandPalette: string;
    statusConnected: string;
    statusNoModel: string;
    statusDemo: string;
    statusReconnecting: string;
    openSettings: string;
    toggleInspector: string;
    langToggleTitle: string;
  };
  sidebar: {
    newChat: string;
    chats: string;
    filterPlaceholder: string;
    noMatches: string;
    branches: string;
    noBranchNodes: string;
    branchButton: string;
    pruneNode: string;
    branchLabelPlan: string;
    projectMemory: string;
    memoryPlaceholder: string;
    saveMemory: string;
    memorySaved: string;
    statusIdle: string;
    statusRunning: string;
    statusApproval: string;
    statusCompleted: string;
    statusError: string;
    renameChat: string;
    deleteChat: string;
    drawerTitle: string;
    expandRail: string;
  };
  composer: {
    scopeWorkspace: string;
    scopeReadonly: string;
    scopeAuto: string;
    privacyMask: string;
    privacyOnTitle: string;
    privacyOffTitle: string;
    attach: string;
    attachTitle: string;
    branch: string;
    branchTitle: string;
    handoff: string;
    handoffTitle: string;
    plan: string;
    planTitle: string;
    queue: string;
    queueTitle: string;
    steer: string;
    send: string;
    stopTitle: string;
    runningHint: string;
    queuedListLabel: string;
    queuedBadge: string;
    modelSelectLabel: string;
    noModelOption: string;
    placeholderIdle: string;
    placeholderRunning: string;
    slashListLabel: string;
    slashPlanDesc: string;
    slashForkDesc: string;
    slashReviewDesc: string;
    slashHandoffDesc: string;
    slashArenaDesc: string;
    slashCompactDesc: string;
    slashReloadDesc: string;
    slashClearDesc: string;
    slashHelpDesc: string;
    uploadUploading: string;
    uploadParsing: string;
    uploadReady: string;
    uploadPartial: string;
    uploadParserMissing: string;
    uploadError: string;
  };
  chat: {
    turnsUnit: string;
    generating: string;
    thinkingProcess: string;
    copyMessage: string;
    copiedMessage: string;
    forkFromTurn: string;
    toolRunning: string;
    toolDone: string;
    toolBlocked: string;
    emptyWelcomeTitle: string;
    discoverLocalBtn: string;
    discovering: string;
    fillApiKeyBtn: string;
    offlineDemoLink: string;
    readyTitle: string;
    offlineDemoBanner: string;
    exitDemoLink: string;
    canvasModeEmpty: string;
    canvasBackToCode: string;
    requestErrorTitle: string;
    planSyncedBanner: string;
    planJumpBtn: string;
    toolActionRead: string;
    toolActionWrite: string;
    toolActionEdit: string;
    toolActionArtifact: string;
    toolActionScreenshot: string;
    toolActionSearch: string;
    toolActionShell: string;
    toolActionMcp: string;
    toolActionDocFind: string;
    toolActionDocRead: string;
    toolActionResultRead: string;
    toolActionGeneric: string;
    citationOpenLabel: string;
    outputFetchTail: string;
    outputSearchPlaceholder: string;
    outputSearchBtn: string;
  };
  inspector: {
    tabFiles: string;
    tabCanvas: string;
    tabDiff: string;
    tabPlan: string;
    tabSources: string;
    closeInspector: string;
    resizeHandle: string;
    noPlans: string;
    planInputPlaceholder: string;
    generatePlan: string;
    generatingPlan: string;
    boundWorktreePrefix: string;
    unbindWorktree: string;
    sourcesTitle: string;
    sourcesEmpty: string;
    documentsTitle: string;
    documentsEmpty: string;
    citationCurrent: string;
    citationHistorical: string;
    citationRemoved: string;
    citationRemovedNotice: string;
    citationExcerptLabel: string;
    citationFullRangeLabel: string;
    citationParserMeta: string;
    citationOcrBadge: string;
    deleteDocumentBtn: string;
  };
  files: {
    rootLabel: string;
    emptyDir: string;
    binaryNotice: string;
    truncatedNotice: string;
    selectPrompt: string;
    linesLabel: string;
    refreshFiles: string;
    searchPlaceholder: string;
    wrapToggle: string;
    copyBtn: string;
    copiedBtn: string;
    citeBtn: string;
    editBtn: string;
    saveFileBtn: string;
    savedBadge: string;
  };
  sandbox: {
    emptyTitle: string;
    quickCreateBtn: string;
    viewportDesktop: string;
    viewportMobile: string;
    viewportPoster: string;
    compareSnapshots: string;
    popoutWindow: string;
    prevSnapshotLabel: string;
    liveFrameLabel: string;
    noBaselineSnap: string;
    captureSnapshot: string;
    capturing: string;
    runtimeErrorPrefix: string;
    fixWithAi: string;
    dismissError: string;
    consoleToggle: string;
    consoleEmpty: string;
    clearConsole: string;
  };
  diff: {
    noChangesTitle: string;
    gitChangesTitle: string;
    cleanRepo: string;
    checkpointsTitle: string;
    runReviewBtn: string;
    reviewingBtn: string;
    revertFileBtn: string;
    undoCheckpointBtn: string;
    verdictApprove: string;
    verdictChanges: string;
    verdictComment: string;
    applyFixBtn: string;
    severityCritical: string;
    severityWarning: string;
    severityInfo: string;
  };
  planCard: {
    draft: string;
    awaitingApproval: string;
    inProgress: string;
    completed: string;
    revised: string;
    approved: string;
    rejected: string;
    annotate: string;
    annotationPrefix: string;
    annotationPlaceholder: string;
    saveNote: string;
    reviseBtn: string;
    executeBtn: string;
    markComplete: string;
  };
  settings: {
    title: string;
    tabProviders: string;
    tabRoles: string;
    tabSafety: string;
    tabLogs: string;
    providersHeading: string;
    probeModels: string;
    probing: string;
    addProvider: string;
    providerNamePlaceholder: string;
    protocolLabel: string;
    protocolOpenAI: string;
    protocolAnthropic: string;
    modelsCount: string;
    rolesHeading: string;
    autoSelect: string;
    modelInputPlaceholder: string;
    roleChat: string;
    rolePlanner: string;
    roleExecutor: string;
    roleReviewer: string;
    roleVision: string;
    roleReasoning: string;
    roleJudge: string;
    roleFastDecision: string;
    dailyBudgetLabel: string;
    piiToggleLabel: string;
    piiToggleDesc: string;
    lanToggleLabel: string;
    lanToggleDesc: string;
    offlineDemoHeading: string;
    offlineDemoEnable: string;
    offlineDemoDisable: string;
    logsHeading: string;
    logsRefresh: string;
    logsEmpty: string;
    logsLoading: string;
    logsFilterAll: string;
    logsSearchPlaceholder: string;
    logsCopyBtn: string;
    logsCopiedBtn: string;
    saveAndApply: string;
    saving: string;
  };
  capabilities: {
    title: string;
    catAll: string;
    catKernel: string;
    catWorkflow: string;
    catSafety: string;
    catRouting: string;
    catVisual: string;
    catEcosystem: string;
  };
  automation: {
    title: string;
    tabWorktrees: string;
    tabExtensions: string;
    tabHooks: string;
    tabRecipes: string;
    tabScripts: string;
    tabSchedules: string;
    tabSwarm: string;
    createWorktree: string;
    baseBranchPlaceholder: string;
    branchNamePlaceholder: string;
    gcBtn: string;
    bindSessionBtn: string;
    boundBadge: string;
    mergeToBaseBtn: string;
    deleteWorktreeBtn: string;
    noWorktrees: string;
    reloadExtensionsBtn: string;
    extensionsGuideBtn: string;
    noExtensions: string;
    addHookBtn: string;
    saveHooksBtn: string;
    runRecipeBtn: string;
    noRecipes: string;
    runHistoryHeading: string;
    noRuns: string;
    stepModelLabel: string;
    stepTokensLabel: string;
    replayOfflineBtn: string;
    resumeRunBtn: string;
    cancelRunBtn: string;
    offlineReplayNotice: string;
    runScriptBtn: string;
    scriptOutputLabel: string;
  };
  integrations: {
    title: string;
    tabMcp: string;
    tabExternalClis: string;
    tabDiagnostics: string;
    tabLocalDocs: string;
    mcpHeading: string;
    mcpNamePlaceholder: string;
    mcpTransportStdio: string;
    mcpTransportHttp: string;
    mcpCommandPlaceholder: string;
    mcpArgsPlaceholder: string;
    mcpUrlPlaceholder: string;
    mcpEnvLabel: string;
    mcpEnvPlaceholder: string;
    mcpHeadersLabel: string;
    mcpHeadersPlaceholder: string;
    mcpImportBtn: string;
    mcpImportPlaceholder: string;
    mcpImportApply: string;
    mcpTemplatesLabel: string;
    mcpInspectSchema: string;
    mcpAddConnectBtn: string;
    mcpConnectBtn: string;
    mcpDisconnectBtn: string;
    mcpRemoveBtn: string;
    mcpEmpty: string;
    protocolCliBadge: string;
    protocolAcpBadge: string;
    ragModeBm25: string;
    ragModeHybrid: string;
    detectClisBtn: string;
    sendCliPromptBtn: string;
    cliPromptPlaceholder: string;
    lspWakeDiagnoseBtn: string;
    lspSleepBtn: string;
    lspFilePlaceholder: string;
    ragIndexBtn: string;
    ragSleepBtn: string;
    ragQueryBtn: string;
    ragQueryPlaceholder: string;
  };
  arena: {
    title: string;
    promptPlaceholder: string;
    blindLabel: string;
    judgeLabel: string;
    runBtn: string;
    runningBtn: string;
    adoptWinnerBtn: string;
    waitingNotice: string;
    pickModelsHint: string;
  };
  handoff: {
    title: string;
    newTitleLabel: string;
    targetSpaceLabel: string;
    targetModelLabel: string;
    markdownLabel: string;
    commitBtn: string;
    committing: string;
  };
  mobile: {
    title: string;
    selectChat: string;
    tabApprovals: string;
    tabChat: string;
    tabPreview: string;
    noApprovals: string;
    notePlaceholder: string;
    rejectBtn: string;
    approveOnceBtn: string;
    roleSystem: string;
    roleUser: string;
    roleAssistant: string;
    streamingLabel: string;
    inputPlaceholder: string;
    inputRunningPlaceholder: string;
    qrTitle: string;
    qrAllowLanBtn: string;
    qrLanDisabledWarn: string;
    qrCopyUrl: string;
    qrCopied: string;
  };
  auth: {
    title: string;
    desc: string;
    placeholder: string;
    submitBtn: string;
    approvalBannerTitle: string;
    approvalReject: string;
    approvalApprove: string;
  };
  palette: {
    placeholder: string;
    noResults: string;
    groupTasks: string;
    groupMode: string;
    groupView: string;
    groupBranch: string;
    groupTools: string;
    groupSessions: string;
    switchCode: string;
    switchCanvas: string;
    openInspector: string;
    closeInspector: string;
    openSources: string;
    forkCurrent: string;
    openHandoff: string;
    openArena: string;
    closeArena: string;
    openCapabilities: string;
    openAutomation: string;
    openIntegrations: string;
    openSettings: string;
    openMobileQr: string;
  };
}

const ZH_DICT: TranslationDictionary = {
  common: {
    close: '关闭',
    cancel: '取消',
    save: '保存',
    delete: '删除',
    refresh: '刷新',
    retry: '重试',
    running: '运行中',
    done: '完成',
    failed: '失败',
    enabled: '已启用',
    disabled: '未启用',
    loading: '加载中…',
    empty: '暂无内容',
    worktreeTag: '隔离分支',
  },
  topbar: {
    toggleLeftDrawer: '切换会话侧边栏',
    switchWorkspace: '切换工作区',
    deleteWorkspaceLabel: '删除工作区',
    modeCode: '编码对话',
    modeCanvas: '预览画布',
    modeCodeTitle: '编码对话',
    modeCanvasTitle: '预览画布',
    contextCostTitle: '上下文与费用',
    budgetHealthy: '上下文紧凑',
    budgetExceeded: '超出预算建议',
    systemPrompt: '系统提示',
    coreTools: '核心工具',
    onDemandTools: '按需工具',
    coldStartTotal: '冷启动合计',
    historyMessages: '历史消息',
    cacheHit: '缓存命中',
    todaySpend: '今日花费',
    heldBudget: '预占费用',
    reconcilePending: '待核对账单',
    badgeEstimated: '估算',
    badgeMeasured: '实测',
    activeModel: '当前模型',
    extensionsMenu: '工具',
    arena: '多模型对比',
    capabilities: '能力中心',
    automation: '自动化工具',
    integrations: '外部集成',
    mobileRemote: '手机端协同',
    commandPalette: '命令面板',
    statusConnected: '已连接',
    statusNoModel: '未配置模型',
    statusDemo: '离线模拟',
    statusReconnecting: '连接中',
    openSettings: '打开设置',
    toggleInspector: '切换右侧面板',
    langToggleTitle: '切换语言',
  },
  sidebar: {
    newChat: '新对话',
    chats: '会话列表',
    filterPlaceholder: '搜索会话',
    noMatches: '无匹配会话',
    branches: '对话分支',
    noBranchNodes: '暂无分支',
    branchButton: '新建分支',
    pruneNode: '剪除分支',
    branchLabelPlan: '方案',
    projectMemory: '项目记忆',
    memoryPlaceholder: '项目约束',
    saveMemory: '保存记忆',
    memorySaved: '已保存',
    statusIdle: '空闲',
    statusRunning: '进行中',
    statusApproval: '待确认',
    statusCompleted: '完成',
    statusError: '异常',
    renameChat: '重命名会话',
    deleteChat: '删除会话',
    drawerTitle: '会话列表与分支',
    expandRail: '展开侧边栏',
  },
  composer: {
    scopeWorkspace: '权限：仅当前目录',
    scopeReadonly: '权限：只读',
    scopeAuto: '权限：自动执行',
    privacyMask: '隐私脱敏',
    privacyOnTitle: '隐私脱敏已开启',
    privacyOffTitle: '隐私脱敏已关闭',
    attach: '附件',
    attachTitle: '添加附件',
    branch: '创建分支',
    branchTitle: '新建分支',
    handoff: '交接新开',
    handoffTitle: '交接新开',
    plan: '先出方案',
    planTitle: '生成方案',
    queue: '排队',
    queueTitle: '加入排队',
    steer: '插话',
    send: '发送',
    stopTitle: '停止生成',
    runningHint: '运行中',
    queuedListLabel: '待发送队列',
    queuedBadge: '排队中',
    modelSelectLabel: '选择对话模型',
    noModelOption: '未配置模型',
    placeholderIdle: '输入消息',
    placeholderRunning: '输入插话',
    slashListLabel: '快捷命令提示',
    slashPlanDesc: '生成分步方案',
    slashForkDesc: '新建对话分支',
    slashReviewDesc: '审查代码变更',
    slashHandoffDesc: '生成交接摘要',
    slashArenaDesc: '多模型对比',
    slashCompactDesc: '压缩上下文',
    slashReloadDesc: '重载本地扩展',
    slashClearDesc: '开启空白分支',
    slashHelpDesc: '查看命令',
    uploadUploading: '上传中',
    uploadParsing: '解析中',
    uploadReady: '可引用',
    uploadPartial: '部分可读',
    uploadParserMissing: '待配解析器',
    uploadError: '上传失败',
  },
  chat: {
    turnsUnit: '轮对话',
    generating: '生成中…',
    thinkingProcess: '思考过程',
    copyMessage: '复制内容',
    copiedMessage: '已复制',
    forkFromTurn: '从此分叉',
    toolRunning: '执行中',
    toolDone: '完成',
    toolBlocked: '已拦截',
    emptyWelcomeTitle: '开始你的工程或创作任务',
    discoverLocalBtn: '自动探测本地服务',
    discovering: '探测中…',
    fillApiKeyBtn: '填写 API Key',
    offlineDemoLink: '离线模拟体验',
    readyTitle: '今天想做什么？',
    offlineDemoBanner: '当前使用离线模拟回复',
    exitDemoLink: '切换为真实模型',
    canvasModeEmpty: '暂无画布',
    canvasBackToCode: '返回编码对话',
    requestErrorTitle: '执行遇到问题',
    planSyncedBanner: '方案已打开',
    planJumpBtn: '聚焦方案',
    toolActionRead: '读取文件',
    toolActionWrite: '写入文件',
    toolActionEdit: '修改文件',
    toolActionArtifact: '创建预览画布',
    toolActionScreenshot: '截取画面快照',
    toolActionSearch: '检索按需工具',
    toolActionShell: '运行终端命令',
    toolActionMcp: '调用外部工具',
    toolActionDocFind: '检索上传文档',
    toolActionDocRead: '读取文档范围',
    toolActionResultRead: '回查完整输出',
    toolActionGeneric: '执行工具操作',
    citationOpenLabel: '查看原文',
    outputFetchTail: '查看末尾 40 行',
    outputSearchPlaceholder: '搜索输出',
    outputSearchBtn: '搜索',
  },
  inspector: {
    tabFiles: '文件',
    tabCanvas: '画布',
    tabDiff: '变更',
    tabPlan: '方案',
    tabSources: '原文',
    closeInspector: '关闭检视面板',
    resizeHandle: '调整面板宽度',
    noPlans: '暂无方案',
    planInputPlaceholder: '输入目标',
    generatePlan: '生成方案',
    generatingPlan: '生成中…',
    boundWorktreePrefix: '隔离工作区：',
    unbindWorktree: '切回主目录',
    sourcesTitle: '原文引用定位',
    sourcesEmpty: '暂无引用',
    documentsTitle: '当前空间文档',
    documentsEmpty: '暂无文档',
    citationCurrent: '当前版本',
    citationHistorical: '历史版本',
    citationRemoved: '来源已移除',
    citationRemovedNotice: '原文档已删除，仅保留历史摘录与版本记录。',
    citationExcerptLabel: '引用摘录',
    citationFullRangeLabel: '原文范围内容',
    citationParserMeta: '解析版本',
    citationOcrBadge: 'OCR 识别',
    deleteDocumentBtn: '删除文档',
  },
  files: {
    rootLabel: '工作区根目录',
    emptyDir: '空目录',
    binaryNotice: '二进制文件',
    truncatedNotice: '仅展示前 256 KB',
    selectPrompt: '选择文件',
    linesLabel: '行',
    refreshFiles: '刷新目录',
    searchPlaceholder: '搜索文件',
    wrapToggle: '自动换行',
    copyBtn: '复制',
    copiedBtn: '已复制',
    citeBtn: '@引用',
    editBtn: '编辑',
    saveFileBtn: '保存',
    savedBadge: '已保存',
  },
  sandbox: {
    emptyTitle: '暂无画布',
    quickCreateBtn: '创建示例',
    viewportDesktop: '桌面视图',
    viewportMobile: '手机视图',
    viewportPoster: '海报比例',
    compareSnapshots: '前后对比',
    popoutWindow: '独立窗口',
    prevSnapshotLabel: '上一步快照',
    liveFrameLabel: '当前画面',
    noBaselineSnap: '暂无基线快照',
    captureSnapshot: '页面截图',
    capturing: '截图中…',
    runtimeErrorPrefix: '画布运行报错：',
    fixWithAi: '交给 AI 修复',
    dismissError: '忽略',
    consoleToggle: '控制台',
    consoleEmpty: '暂无日志',
    clearConsole: '清空',
  },
  diff: {
    noChangesTitle: '暂无变更',
    gitChangesTitle: '工作区变更文件',
    cleanRepo: '无未提交改动',
    checkpointsTitle: '修改前快照',
    runReviewBtn: '发起代码审查',
    reviewingBtn: '审查中…',
    revertFileBtn: '还原此文件',
    undoCheckpointBtn: '撤回此次修改',
    verdictApprove: '审查通过',
    verdictChanges: '建议修改',
    verdictComment: '审查意见',
    applyFixBtn: '让 AI 修复此项',
    severityCritical: '严重',
    severityWarning: '警告',
    severityInfo: '提示',
  },
  planCard: {
    draft: '草稿',
    awaitingApproval: '待确认',
    inProgress: '执行中',
    completed: '已完成',
    revised: '已修订',
    approved: '已批准',
    rejected: '已驳回',
    annotate: '批注',
    annotationPrefix: '批注：',
    annotationPlaceholder: '输入批注',
    saveNote: '保存',
    reviseBtn: '按批注修订',
    executeBtn: '确认执行',
    markComplete: '切换步骤完成状态',
  },
  settings: {
    title: '设置',
    tabProviders: '服务商',
    tabRoles: '模型',
    tabSafety: '常规',
    tabLogs: '日志',
    providersHeading: '模型提供商',
    probeModels: '获取模型',
    probing: '获取中…',
    addProvider: '添加服务商',
    providerNamePlaceholder: '服务名称',
    protocolLabel: '接口协议',
    protocolOpenAI: 'OpenAI 兼容接口',
    protocolAnthropic: 'Anthropic 原生接口',
    modelsCount: '个模型',
    rolesHeading: '默认模型',
    autoSelect: '使用聊天模型',
    modelInputPlaceholder: '模型 ID',
    roleChat: '日常对话',
    rolePlanner: '方案规划',
    roleExecutor: '代码执行',
    roleReviewer: '代码审查',
    roleVision: '图像理解',
    roleReasoning: '深度推理',
    roleJudge: '对比评分',
    roleFastDecision: '快速判断',
    dailyBudgetLabel: '每日预算',
    piiToggleLabel: '发送前隐藏敏感信息',
    piiToggleDesc: '外发前本地替换密钥、邮箱和手机号，回复时还原。',
    lanToggleLabel: '允许局域网手机协同访问',
    lanToggleDesc: '允许同局域网设备凭令牌访问本机服务。',
    offlineDemoHeading: '离线演示',
    offlineDemoEnable: '开启演示',
    offlineDemoDisable: '退出演示',
    logsHeading: '运行日志',
    logsRefresh: '刷新日志',
    logsEmpty: '暂无日志',
    logsLoading: '加载中…',
    logsFilterAll: '全部',
    logsSearchPlaceholder: '搜索日志',
    logsCopyBtn: '复制日志',
    logsCopiedBtn: '已复制',
    saveAndApply: '保存设置',
    saving: '保存中…',
  },
  capabilities: {
    title: '能力中心',
    catAll: '全部',
    catKernel: '核心',
    catWorkflow: '工作流',
    catSafety: '安全',
    catRouting: '模型路由',
    catVisual: '视觉',
    catEcosystem: '外部生态',
  },
  automation: {
    title: '自动化工具',
    tabWorktrees: '隔离工作区',
    tabExtensions: '热重载扩展',
    tabHooks: '触发规则',
    tabRecipes: '工作流模板',
    tabScripts: '脚本批处理',
    tabSchedules: '定时调度',
    tabSwarm: '并行协作',
    createWorktree: '创建工作区',
    baseBranchPlaceholder: '基准分支',
    branchNamePlaceholder: '新分支名',
    gcBtn: '清理过期空间',
    bindSessionBtn: '绑定当前会话',
    boundBadge: '已绑定',
    mergeToBaseBtn: '合并回主分支',
    deleteWorktreeBtn: '移除',
    noWorktrees: '暂无工作区',
    reloadExtensionsBtn: '重载扩展',
    extensionsGuideBtn: '编写规范',
    noExtensions: '暂无扩展',
    addHookBtn: '新增规则',
    saveHooksBtn: '保存触发规则',
    runRecipeBtn: '运行工作流',
    noRecipes: '暂无模板',
    runHistoryHeading: '运行历史',
    noRuns: '暂无记录',
    stepModelLabel: '模型',
    stepTokensLabel: '用量',
    replayOfflineBtn: '离线回放',
    resumeRunBtn: '继续运行',
    cancelRunBtn: '取消',
    offlineReplayNotice: '离线回放完成',
    runScriptBtn: '执行脚本',
    scriptOutputLabel: '执行输出',
  },
  integrations: {
    title: '外部集成',
    tabMcp: 'MCP 工具',
    tabExternalClis: '外部编程助手',
    tabDiagnostics: '代码语法检查',
    tabLocalDocs: '本地知识库',
    mcpHeading: '外部 MCP 工具服务',
    mcpNamePlaceholder: '服务名称',
    mcpTransportStdio: '本地命令',
    mcpTransportHttp: '流式 HTTP',
    mcpCommandPlaceholder: '启动命令',
    mcpArgsPlaceholder: '启动参数',
    mcpUrlPlaceholder: '服务地址',
    mcpEnvLabel: '环境变量',
    mcpEnvPlaceholder: 'KEY=VALUE',
    mcpHeadersLabel: 'HTTP 请求头',
    mcpHeadersPlaceholder: 'Header: Value',
    mcpImportBtn: '导入 mcp.json',
    mcpImportPlaceholder: '粘贴 mcp.json',
    mcpImportApply: '解析并导入',
    mcpTemplatesLabel: '常用模板：',
    mcpInspectSchema: '查看参数结构',
    mcpAddConnectBtn: '保存并连接',
    mcpConnectBtn: '连接',
    mcpDisconnectBtn: '断开',
    mcpRemoveBtn: '移除',
    mcpEmpty: '暂无服务',
    protocolCliBadge: '命令行',
    protocolAcpBadge: '标准协议',
    ragModeBm25: 'BM25 + 三元组',
    ragModeHybrid: '向量 + 关键词',
    detectClisBtn: '扫描本机工具',
    sendCliPromptBtn: '派发任务',
    cliPromptPlaceholder: '子任务描述',
    lspWakeDiagnoseBtn: '检查文件',
    lspSleepBtn: '立即休眠',
    lspFilePlaceholder: '文件路径',
    ragIndexBtn: '索引工作区文档',
    ragSleepBtn: '清空索引缓存',
    ragQueryBtn: '检索切片',
    ragQueryPlaceholder: '检索词',
  },
  arena: {
    title: '多模型并发对比',
    promptPlaceholder: '输入对比问题',
    blindLabel: '匿名盲测',
    judgeLabel: '裁判评分',
    runBtn: '开始对比',
    runningBtn: '运行中…',
    adoptWinnerBtn: '采纳此回复',
    waitingNotice: '请先配置模型',
    pickModelsHint: '选择模型',
  },
  handoff: {
    title: '会话交接新开',
    newTitleLabel: '新对话标题',
    targetSpaceLabel: '所属工作区',
    targetModelLabel: '接续模型',
    markdownLabel: '交接摘要',
    commitBtn: '创建交接对话',
    committing: '创建中…',
  },
  mobile: {
    title: '移动端协同',
    selectChat: '切换会话',
    tabApprovals: '安全确认',
    tabChat: '对话进度',
    tabPreview: '作品预览',
    noApprovals: '暂无待确认',
    notePlaceholder: '备注',
    rejectBtn: '拒绝执行',
    approveOnceBtn: '仅本次放行',
    roleSystem: '系统',
    roleUser: '我',
    roleAssistant: '助手',
    streamingLabel: '回复中…',
    inputPlaceholder: '输入消息',
    inputRunningPlaceholder: '输入插话',
    qrTitle: '手机扫码协同',
    qrAllowLanBtn: '开启局域网访问',
    qrLanDisabledWarn: '默认仅限本机，开启后局域网设备可凭令牌连接。',
    qrCopyUrl: '复制链接',
    qrCopied: '已复制',
  },
  auth: {
    title: '连接认证',
    desc: '输入本机访问令牌',
    placeholder: '访问令牌',
    submitBtn: '验证并进入',
    approvalBannerTitle: '高危操作等待安全确认',
    approvalReject: '拒绝',
    approvalApprove: '仅本次允许',
  },
  palette: {
    placeholder: '搜索功能',
    noResults: '无匹配命令',
    groupTasks: '对话与分支',
    groupMode: '视图模式',
    groupView: '面板控制',
    groupBranch: '分支管理',
    groupTools: '功能与设置',
    groupSessions: '历史会话',
    switchCode: '切换到编码对话',
    switchCanvas: '切换到预览画布',
    openInspector: '打开检视面板',
    closeInspector: '收起检视面板',
    openSources: '打开原文与文档',
    forkCurrent: '新建对话分支',
    openHandoff: '会话交接新开',
    openArena: '打开多模型对比',
    closeArena: '关闭多模型对比',
    openCapabilities: '打开能力中心',
    openAutomation: '打开自动化工具',
    openIntegrations: '打开外部集成',
    openSettings: '打开系统设置',
    openMobileQr: '打开手机扫码协同',
  },
};

const EN_DICT: TranslationDictionary = {
  common: {
    close: 'Close',
    cancel: 'Cancel',
    save: 'Save',
    delete: 'Delete',
    refresh: 'Refresh',
    retry: 'Retry',
    running: 'Running',
    done: 'Done',
    failed: 'Failed',
    enabled: 'Enabled',
    disabled: 'Disabled',
    loading: 'Loading…',
    empty: 'Empty',
    worktreeTag: 'Isolated',
  },
  topbar: {
    toggleLeftDrawer: 'Toggle chat sidebar',
    switchWorkspace: 'Switch workspace',
    deleteWorkspaceLabel: 'Delete workspace',
    modeCode: 'Code',
    modeCanvas: 'Canvas',
    modeCodeTitle: 'Code',
    modeCanvasTitle: 'Canvas',
    contextCostTitle: 'Context & Cost',
    budgetHealthy: 'Compact',
    budgetExceeded: 'Over threshold',
    systemPrompt: 'System Prompt',
    coreTools: 'Core Tools',
    onDemandTools: 'On-Demand Tools',
    coldStartTotal: 'Cold-Start Total',
    historyMessages: 'History',
    cacheHit: 'Cache Hit',
    todaySpend: "Today's Spend",
    heldBudget: 'Reserved Hold',
    reconcilePending: 'Pending Reconcile',
    badgeEstimated: 'Est.',
    badgeMeasured: 'Measured',
    activeModel: 'Active Model',
    extensionsMenu: 'Tools',
    arena: 'Model Arena',
    capabilities: 'Capabilities',
    automation: 'Automation',
    integrations: 'Integrations',
    mobileRemote: 'Mobile Companion',
    commandPalette: 'Command Palette',
    statusConnected: 'Connected',
    statusNoModel: 'No Model',
    statusDemo: 'Offline Demo',
    statusReconnecting: 'Connecting',
    openSettings: 'Open Settings',
    toggleInspector: 'Toggle Inspector',
    langToggleTitle: 'Switch language',
  },
  sidebar: {
    newChat: 'New Chat',
    chats: 'Chats',
    filterPlaceholder: 'Filter chats',
    noMatches: 'No matches',
    branches: 'Branches',
    noBranchNodes: 'No branches',
    branchButton: 'Branch',
    pruneNode: 'Prune node',
    branchLabelPlan: 'Plan',
    projectMemory: 'Project Memory',
    memoryPlaceholder: 'Project notes',
    saveMemory: 'Save Memory',
    memorySaved: 'Saved',
    statusIdle: 'Idle',
    statusRunning: 'Running',
    statusApproval: 'Pending',
    statusCompleted: 'Done',
    statusError: 'Error',
    renameChat: 'Rename chat',
    deleteChat: 'Delete chat',
    drawerTitle: 'Chats & Branches',
    expandRail: 'Expand sidebar',
  },
  composer: {
    scopeWorkspace: 'Scope: Workspace',
    scopeReadonly: 'Scope: Read-only',
    scopeAuto: 'Scope: Auto',
    privacyMask: 'Privacy Mask',
    privacyOnTitle: 'Privacy mask on',
    privacyOffTitle: 'Privacy mask off',
    attach: 'Attach',
    attachTitle: 'Attach files',
    branch: 'Branch',
    branchTitle: 'New branch',
    handoff: 'Handoff',
    handoffTitle: 'Handoff chat',
    plan: 'Plan',
    planTitle: 'Create plan',
    queue: 'Queue',
    queueTitle: 'Queue next',
    steer: 'Steer',
    send: 'Send',
    stopTitle: 'Stop',
    runningHint: 'Running',
    queuedListLabel: 'Queued messages',
    queuedBadge: 'Queued',
    modelSelectLabel: 'Select chat model',
    noModelOption: 'No model configured',
    placeholderIdle: 'Ask anything',
    placeholderRunning: 'Steer',
    slashListLabel: 'Slash commands',
    slashPlanDesc: 'Create plan',
    slashForkDesc: 'Fork branch',
    slashReviewDesc: 'Review changes',
    slashHandoffDesc: 'Session handoff',
    slashArenaDesc: 'Model arena',
    slashCompactDesc: 'Compact context',
    slashReloadDesc: 'Reload extensions',
    slashClearDesc: 'New root branch',
    slashHelpDesc: 'Show commands',
    uploadUploading: 'Uploading',
    uploadParsing: 'Parsing',
    uploadReady: 'Ready to cite',
    uploadPartial: 'Partial text',
    uploadParserMissing: 'Parser needed',
    uploadError: 'Upload failed',
  },
  chat: {
    turnsUnit: 'turns',
    generating: 'Generating…',
    thinkingProcess: 'Reasoning',
    copyMessage: 'Copy message',
    copiedMessage: 'Copied',
    forkFromTurn: 'Branch',
    toolRunning: 'Running',
    toolDone: 'Done',
    toolBlocked: 'Blocked',
    emptyWelcomeTitle: 'Ready for code & visual work',
    discoverLocalBtn: 'Auto-Detect Local Models',
    discovering: 'Detecting…',
    fillApiKeyBtn: 'Enter API Key',
    offlineDemoLink: 'Offline Demo',
    readyTitle: 'What are you working on?',
    offlineDemoBanner: 'Offline demo reply',
    exitDemoLink: 'Use Real Model',
    canvasModeEmpty: 'No canvas',
    canvasBackToCode: 'Back to Code',
    requestErrorTitle: 'Request Error',
    planSyncedBanner: 'Plan opened',
    planJumpBtn: 'Focus Plan',
    toolActionRead: 'Read file',
    toolActionWrite: 'Write file',
    toolActionEdit: 'Edit file',
    toolActionArtifact: 'Create preview canvas',
    toolActionScreenshot: 'Capture snapshot',
    toolActionSearch: 'Load on-demand tools',
    toolActionShell: 'Run command',
    toolActionMcp: 'Run external tool',
    toolActionDocFind: 'Search documents',
    toolActionDocRead: 'Read document range',
    toolActionResultRead: 'Inspect full output',
    toolActionGeneric: 'Run tool',
    citationOpenLabel: 'View source',
    outputFetchTail: 'Fetch last 40 lines',
    outputSearchPlaceholder: 'Search output',
    outputSearchBtn: 'Search',
  },
  inspector: {
    tabFiles: 'Files',
    tabCanvas: 'Canvas',
    tabDiff: 'Changes',
    tabPlan: 'Plan',
    tabSources: 'Sources',
    closeInspector: 'Close Inspector',
    resizeHandle: 'Resize panel',
    noPlans: 'No plans',
    planInputPlaceholder: 'Plan goal',
    generatePlan: 'Create Plan',
    generatingPlan: 'Planning…',
    boundWorktreePrefix: 'Worktree: ',
    unbindWorktree: 'Detach',
    sourcesTitle: 'Citation Source View',
    sourcesEmpty: 'No citations',
    documentsTitle: 'Space Documents',
    documentsEmpty: 'No documents',
    citationCurrent: 'Current',
    citationHistorical: 'Historical Version',
    citationRemoved: 'Source Removed',
    citationRemovedNotice: 'Document removed; archived excerpt and version retained.',
    citationExcerptLabel: 'Cited Excerpt',
    citationFullRangeLabel: 'Original Range Content',
    citationParserMeta: 'Parser Version',
    citationOcrBadge: 'OCR',
    deleteDocumentBtn: 'Delete document',
  },
  files: {
    rootLabel: 'Workspace root',
    emptyDir: 'Empty folder',
    binaryNotice: 'Binary file',
    truncatedNotice: 'First 256 KB shown',
    selectPrompt: 'Select a file',
    linesLabel: 'lines',
    refreshFiles: 'Refresh directory',
    searchPlaceholder: 'Filter files',
    wrapToggle: 'Wrap',
    copyBtn: 'Copy',
    copiedBtn: 'Copied',
    citeBtn: '@Cite',
    editBtn: 'Edit',
    saveFileBtn: 'Save',
    savedBadge: 'Saved',
  },
  sandbox: {
    emptyTitle: 'No canvas',
    quickCreateBtn: 'Create demo',
    viewportDesktop: 'Desktop',
    viewportMobile: 'Mobile',
    viewportPoster: 'Poster',
    compareSnapshots: 'Compare',
    popoutWindow: 'Pop out',
    prevSnapshotLabel: 'Previous snapshot',
    liveFrameLabel: 'Live output',
    noBaselineSnap: 'No baseline',
    captureSnapshot: 'Snapshot',
    capturing: 'Capturing…',
    runtimeErrorPrefix: 'Canvas runtime error:',
    fixWithAi: 'Fix with AI',
    dismissError: 'Dismiss',
    consoleToggle: 'Console',
    consoleEmpty: 'No logs',
    clearConsole: 'Clear',
  },
  diff: {
    noChangesTitle: 'No changes',
    gitChangesTitle: 'Modified Files',
    cleanRepo: 'Working tree clean',
    checkpointsTitle: 'Checkpoints',
    runReviewBtn: 'Run Code Review',
    reviewingBtn: 'Reviewing…',
    revertFileBtn: 'Revert File',
    undoCheckpointBtn: 'Undo Edit',
    verdictApprove: 'Approved',
    verdictChanges: 'Changes Requested',
    verdictComment: 'Comments',
    applyFixBtn: 'Fix with AI',
    severityCritical: 'Critical',
    severityWarning: 'Warning',
    severityInfo: 'Info',
  },
  planCard: {
    draft: 'Draft',
    awaitingApproval: 'Pending Review',
    inProgress: 'In Progress',
    completed: 'Completed',
    revised: 'Revised',
    approved: 'Approved',
    rejected: 'Rejected',
    annotate: 'Note',
    annotationPrefix: 'Note: ',
    annotationPlaceholder: 'Add note',
    saveNote: 'Save',
    reviseBtn: 'Revise',
    executeBtn: 'Execute',
    markComplete: 'Toggle step completion',
  },
  settings: {
    title: 'Settings',
    tabProviders: 'Providers',
    tabRoles: 'Models',
    tabSafety: 'General',
    tabLogs: 'Logs',
    providersHeading: 'Model Providers',
    probeModels: 'Probe Models',
    probing: 'Probing…',
    addProvider: 'Add Provider',
    providerNamePlaceholder: 'Provider name',
    protocolLabel: 'Protocol',
    protocolOpenAI: 'OpenAI-Compatible',
    protocolAnthropic: 'Anthropic Native',
    modelsCount: 'models',
    rolesHeading: 'Default Models',
    autoSelect: 'Default route',
    modelInputPlaceholder: 'Model ID',
    roleChat: 'Primary Chat',
    rolePlanner: 'Planner',
    roleExecutor: 'Code Executor',
    roleReviewer: 'Code Reviewer',
    roleVision: 'Vision Helper',
    roleReasoning: 'Reasoning Helper',
    roleJudge: 'Arena Judge',
    roleFastDecision: 'Fast Decision',
    dailyBudgetLabel: 'Daily Budget',
    piiToggleLabel: 'Hide sensitive information before sending',
    piiToggleDesc: 'Redacts keys, emails, and phones locally before sending.',
    lanToggleLabel: 'Allow LAN Mobile Companion Access',
    lanToggleDesc: 'Lets LAN devices connect with token auth.',
    offlineDemoHeading: 'Offline Demo',
    offlineDemoEnable: 'Enable Demo',
    offlineDemoDisable: 'Disable Demo',
    logsHeading: 'Service Logs',
    logsRefresh: 'Refresh Logs',
    logsEmpty: 'No logs',
    logsLoading: 'Loading…',
    logsFilterAll: 'All',
    logsSearchPlaceholder: 'Filter logs',
    logsCopyBtn: 'Copy Logs',
    logsCopiedBtn: 'Copied',
    saveAndApply: 'Save Settings',
    saving: 'Saving…',
  },
  capabilities: {
    title: 'Capabilities',
    catAll: 'All',
    catKernel: 'Core',
    catWorkflow: 'Workflow',
    catSafety: 'Safety',
    catRouting: 'Routing',
    catVisual: 'Visual',
    catEcosystem: 'Ecosystem',
  },
  automation: {
    title: 'Automation',
    tabWorktrees: 'Worktrees',
    tabExtensions: 'Extensions',
    tabHooks: 'Hooks',
    tabRecipes: 'Workflows',
    tabScripts: 'Scripts',
    tabSchedules: 'Schedules',
    tabSwarm: 'Swarm',
    createWorktree: 'Create Worktree',
    baseBranchPlaceholder: 'Base branch',
    branchNamePlaceholder: 'Branch name',
    gcBtn: 'Clean Unused',
    bindSessionBtn: 'Bind to Chat',
    boundBadge: 'Bound',
    mergeToBaseBtn: 'Merge to Base',
    deleteWorktreeBtn: 'Remove',
    noWorktrees: 'No worktrees',
    reloadExtensionsBtn: 'Reload Extensions',
    extensionsGuideBtn: 'Authoring Guide',
    noExtensions: 'No extensions',
    addHookBtn: 'Add Hook',
    saveHooksBtn: 'Save Hooks',
    runRecipeBtn: 'Run Workflow',
    noRecipes: 'No workflows',
    runHistoryHeading: 'Run History',
    noRuns: 'No runs',
    stepModelLabel: 'Model',
    stepTokensLabel: 'Usage',
    replayOfflineBtn: 'Offline Replay',
    resumeRunBtn: 'Resume',
    cancelRunBtn: 'Cancel',
    offlineReplayNotice: 'Offline replay done',
    runScriptBtn: 'Run Script',
    scriptOutputLabel: 'Output',
  },
  integrations: {
    title: 'Integrations',
    tabMcp: 'MCP Servers',
    tabExternalClis: 'External CLIs',
    tabDiagnostics: 'Diagnostics',
    tabLocalDocs: 'Local Docs',
    mcpHeading: 'External MCP Servers',
    mcpNamePlaceholder: 'Server name',
    mcpTransportStdio: 'Stdio',
    mcpTransportHttp: 'Streamable HTTP',
    mcpCommandPlaceholder: 'Command',
    mcpArgsPlaceholder: 'Arguments',
    mcpUrlPlaceholder: 'Endpoint URL',
    mcpEnvLabel: 'Environment Variables',
    mcpEnvPlaceholder: 'KEY=VALUE',
    mcpHeadersLabel: 'HTTP Headers',
    mcpHeadersPlaceholder: 'Header: Value',
    mcpImportBtn: 'Import mcp.json',
    mcpImportPlaceholder: 'Paste mcp.json',
    mcpImportApply: 'Import',
    mcpTemplatesLabel: 'Templates:',
    mcpInspectSchema: 'Inspect Schema',
    mcpAddConnectBtn: 'Save & Connect',
    mcpConnectBtn: 'Connect',
    mcpDisconnectBtn: 'Disconnect',
    mcpRemoveBtn: 'Remove',
    mcpEmpty: 'No servers',
    protocolCliBadge: 'CLI',
    protocolAcpBadge: 'ACP',
    ragModeBm25: 'BM25 + Trigram',
    ragModeHybrid: 'Vector + BM25',
    detectClisBtn: 'Detect CLIs',
    sendCliPromptBtn: 'Dispatch',
    cliPromptPlaceholder: 'Subtask prompt',
    lspWakeDiagnoseBtn: 'Check File',
    lspSleepBtn: 'Sleep',
    lspFilePlaceholder: 'File path',
    ragIndexBtn: 'Index Workspace Docs',
    ragSleepBtn: 'Clear Cache',
    ragQueryBtn: 'Search',
    ragQueryPlaceholder: 'Search query',
  },
  arena: {
    title: 'Multi-Model Arena',
    promptPlaceholder: 'Enter prompt',
    blindLabel: 'Blind Mode',
    judgeLabel: 'Auto-Judge',
    runBtn: 'Compare',
    runningBtn: 'Running…',
    adoptWinnerBtn: 'Adopt Reply',
    waitingNotice: 'Configure a model first',
    pickModelsHint: 'Select models',
  },
  handoff: {
    title: 'Session Handoff',
    newTitleLabel: 'New Chat Title',
    targetSpaceLabel: 'Workspace',
    targetModelLabel: 'Target Model',
    markdownLabel: 'Handoff Summary',
    commitBtn: 'Start Handoff',
    committing: 'Starting…',
  },
  mobile: {
    title: 'Mobile Companion',
    selectChat: 'Select Chat',
    tabApprovals: 'Approvals',
    tabChat: 'Chat',
    tabPreview: 'Preview',
    noApprovals: 'No pending approvals',
    notePlaceholder: 'Note',
    rejectBtn: 'Reject',
    approveOnceBtn: 'Allow Once',
    roleSystem: 'System',
    roleUser: 'You',
    roleAssistant: 'Assistant',
    streamingLabel: 'Responding…',
    inputPlaceholder: 'Message',
    inputRunningPlaceholder: 'Steer',
    qrTitle: 'Pair Mobile Companion',
    qrAllowLanBtn: 'Enable LAN Access',
    qrLanDisabledWarn: 'Localhost only. Enable to allow LAN token access.',
    qrCopyUrl: 'Copy URL',
    qrCopied: 'Copied',
  },
  auth: {
    title: 'Daemon Authentication',
    desc: 'Enter local Bearer token',
    placeholder: 'Bearer token',
    submitBtn: 'Verify & Connect',
    approvalBannerTitle: 'Action Requires Your Approval',
    approvalReject: 'Reject',
    approvalApprove: 'Allow Once',
  },
  palette: {
    placeholder: 'Search',
    noResults: 'No matches',
    groupTasks: 'Session',
    groupMode: 'Mode',
    groupView: 'Layout',
    groupBranch: 'Branching',
    groupTools: 'Tools & Settings',
    groupSessions: 'Chats',
    switchCode: 'Switch to Code',
    switchCanvas: 'Switch to Canvas',
    openInspector: 'Open Inspector',
    closeInspector: 'Close Inspector',
    openSources: 'Open Sources & Docs',
    forkCurrent: 'Branch from here',
    openHandoff: 'Session Handoff',
    openArena: 'Open Model Arena',
    closeArena: 'Close Model Arena',
    openCapabilities: 'Open Capabilities',
    openAutomation: 'Open Automation',
    openIntegrations: 'Open Integrations',
    openSettings: 'Open Settings',
    openMobileQr: 'Pair Mobile Companion',
  },
};

export interface I18nContextValue {
  locale: AppLocale;
  setLocale: (next: AppLocale) => void;
  toggleLocale: () => void;
  t: TranslationDictionary;
}

const I18nContext = createContext<I18nContextValue>({
  locale: 'zh-CN',
  setLocale: () => {},
  toggleLocale: () => {},
  t: ZH_DICT,
});

function readStoredLocale(): AppLocale {
  if (typeof window === 'undefined') return 'zh-CN';
  const stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
  return stored === 'en' ? 'en' : 'zh-CN';
}

export const I18nProvider: React.FC<{
  children: React.ReactNode;
  initialLocale?: AppLocale;
  onLocalePersist?: (locale: AppLocale) => void;
}> = ({ children, initialLocale, onLocalePersist }) => {
  const [locale, setLocaleState] = useState<AppLocale>(() => initialLocale ?? readStoredLocale());

  useEffect(() => {
    if (initialLocale && (initialLocale === 'zh-CN' || initialLocale === 'en')) {
      setLocaleState(initialLocale);
      try {
        window.localStorage.setItem(LOCALE_STORAGE_KEY, initialLocale);
      } catch {
        // ignore storage restrictions
      }
    }
  }, [initialLocale]);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale;
    }
  }, [locale]);

  const setLocale = useCallback(
    (next: AppLocale) => {
      setLocaleState(next);
      try {
        window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
      } catch {
        // ignore
      }
      onLocalePersist?.(next);
    },
    [onLocalePersist],
  );

  const toggleLocale = useCallback(() => {
    setLocale(locale === 'zh-CN' ? 'en' : 'zh-CN');
  }, [locale, setLocale]);

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      setLocale,
      toggleLocale,
      t: locale === 'en' ? EN_DICT : ZH_DICT,
    }),
    [locale, setLocale, toggleLocale],
  );

  return React.createElement(I18nContext.Provider, { value }, children);
};

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
