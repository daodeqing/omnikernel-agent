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
      description: '扩展工具默认不占用上下文，需要时再自动检索加载参数结构。',
    },
    session_fork: {
      name: '对话分支分叉',
      description: '按消息节点新建独立分支，不同思路互不干扰、不混杂上下文。',
    },
    editable_handoff: {
      name: '会话交接新开',
      description: '将当前进展浓缩为可编辑的结构化交接文档，在新对话无缝续接。',
    },
    codex_steering: {
      name: '运行中插话与排队',
      description: '执行期间按 Enter 随时补充指令，按 Tab 将后续消息加入排队。',
    },
    safety_guard: {
      name: '高危操作安全拦截',
      description: '自动拦截破坏性命令与越界写入并等待人工确认，修改前自动保存快照。',
    },
    pii_redactor: {
      name: '可逆隐私脱敏',
      description: '发送前本地替换密钥、手机号和邮箱，流式响应返回时自动无损还原。',
    },
    split_arena: {
      name: '多模型并发对比',
      description: '同屏对比 2-4 个模型的作答表现与耗时，支持匿名盲测和自动裁判评分。',
    },
    cross_review: {
      name: '独立模型代码审查',
      description: '调用独立审查模型检查代码修改快照，输出分级问题和修复建议。',
    },
    visual_sandbox: {
      name: '实时预览画布与截屏',
      description: '隔离运行交互网页、图表与组件，支持错误自动捕获与页面截屏。',
    },
    omarchy_theme_sync: {
      name: '系统配色实时同步',
      description: '跟随系统主题文件变化实时更新界面配色，支持深色与浅色切换。',
    },
    worktree_isolation: {
      name: '隔离工作区并行修改',
      description: '基于独立 Git 分支建立隔离工作目录，复用依赖并支持一键合并回主分支。',
    },
    ts_extensions: {
      name: '热重载本地扩展',
      description: '加载工作区本地 TypeScript 扩展脚本，支持会话中途即时重新加载。',
    },
    deterministic_hooks: {
      name: '自动触发规则',
      description: '在工具调用前后或回合结束时运行本地校验脚本、命令或网页回调。',
    },
    yaml_recipes: {
      name: 'YAML 自动化工作流',
      description: '通过版本化的 YAML 模板编排带参数、串行及并行的多步骤任务流。',
    },
    script_mode: {
      name: '无网脚本批处理',
      description: '在无网络沙盒中一次组合多步文件与检查操作，减少来回交互等待。',
    },
    acp_workers: {
      name: '外部编程助手接入',
      description: '调用本机已安装的外部命令行编程代理协同完成复杂工程子任务。',
    },
    lsp_ondemand: {
      name: '按需语法类型诊断',
      description: '写入代码后自动检查语法与类型错误并反馈修正，闲置 3 分钟自动休眠。',
    },
    local_rag: {
      name: '本地文档分块检索',
      description: '按需索引项目文档并提供可溯源的代码或段落引用，闲置时零内存占用。',
    },
    document_intelligence: {
      name: '大文件与原文定位',
      description: '支持大文件流式分块上传、按范围回查超长输出，以及可核对版本的原文引用定位。',
    },
    skills_registry: {
      name: '声明式技能与信任管理',
      description: '扫描受控技能目录中的 SKILL.md，展示同名冲突与内容散列，按需读取正文与参考资料，脚本默认不执行。',
    },
    grill_me: {
      name: '决策访谈 (/grill-me)',
      description: '先核查授权事实再分轮澄清最多 3 个独立决策，支持改答级联复核并生成待审阅决策摘要。',
    },
    web_research: {
      name: '受控搜索与有来源研究',
      description: '分离搜索与允许域抓取（拦截内网与跨域跳转），自动去重转载、标注冲突并逐项核验引用。',
    },
    long_term_memory: {
      name: '跨会话长期记忆',
      description: '按空间与分支保存待确认及已确认记忆，按需检索且支持纠错、停用与彻底遗忘。',
    },
    local_scheduler: {
      name: '本地计划调度',
      description: '支持一次性与每日计划、IANA 时区与夏令时防重，无人值守仅执行事先批准的只读模板，结果汇总至收件箱。',
    },
    swarm_readonly: {
      name: '只读并行协作 (/swarm)',
      description: '最多两路只读子代理并行分析并共享微美元预算，修改建议仅生成候选补丁等待人工确认落盘。',
    },
    controlled_browser: {
      name: '隔离受控浏览器',
      description: '在全新未登录隔离上下文中执行受控网页检视与交互，支持逐行流式动作、双击 Esc 急停与人工即时接管。',
    },
  },
  en: {
    tool_search: {
      name: 'On-Demand Tool Discovery',
      description: 'Keeps optional tools unloaded until needed so cold starts remain fast and focused.',
    },
    session_fork: {
      name: 'Conversation Branching',
      description: 'Fork clean conversation branches from any turn with zero cross-branch context pollution.',
    },
    editable_handoff: {
      name: 'Structured Session Handoff',
      description: 'Summarize progress into an editable Markdown handoff brief to continue in a fresh chat.',
    },
    codex_steering: {
      name: 'Mid-Run Steer & Queue',
      description: 'Press Enter while running to steer immediately, or Tab to queue follow-up turns.',
    },
    safety_guard: {
      name: 'Destructive Action Guard',
      description: 'Pauses dangerous shell commands and out-of-workspace writes for approval with file checkpoints.',
    },
    pii_redactor: {
      name: 'Reversible Privacy Mask',
      description: 'Replaces API keys, phones, and emails before outbound requests and restores them locally.',
    },
    split_arena: {
      name: 'Multi-Model Side-by-Side',
      description: 'Compare 2-4 models concurrently with blind labels, latency metrics, and automated judging.',
    },
    cross_review: {
      name: 'Independent Code Review',
      description: 'Summon a separate reviewer model to audit recent changes and flag issues with suggestions.',
    },
    visual_sandbox: {
      name: 'Live Canvas & Snapshots',
      description: 'Run interactive web views safely in an isolated sandbox with runtime error capture and snapshots.',
    },
    omarchy_theme_sync: {
      name: 'Live System Theme Sync',
      description: 'Tracks local system color updates live alongside dark and light built-in themes.',
    },
    worktree_isolation: {
      name: 'Isolated Git Worktrees',
      description: 'Creates per-task isolated Git worktrees with fast dependency linking and one-click branch merge.',
    },
    ts_extensions: {
      name: 'Hot-Reload Extensions',
      description: 'Load local workspace TypeScript extensions and reload them live without restarting.',
    },
    deterministic_hooks: {
      name: 'Lifecycle Trigger Hooks',
      description: 'Enforce deterministic shell, script, or HTTP checks before tools run or at turn end.',
    },
    yaml_recipes: {
      name: 'YAML Workflow Recipes',
      description: 'Version-controlled multi-step YAML workflows with parameters and parallel execution.',
    },
    script_mode: {
      name: 'Offline Batch Scripting',
      description: 'Chain file and shell steps in an isolated no-network VM to skip extra round trips.',
    },
    acp_workers: {
      name: 'External Coding CLIs',
      description: 'Detect and delegate subtasks to compatible local command-line coding agents.',
    },
    lsp_ondemand: {
      name: 'Auto-Sleep Type Diagnostics',
      description: 'Automatically verifies written TypeScript/JS files and sleeps after 3 minutes of idle time.',
    },
    local_rag: {
      name: 'Local Chunked Docs',
      description: 'On-demand local workspace indexing with cited line snippets and zero idle RAM usage.',
    },
    document_intelligence: {
      name: 'Large Files & Source Citations',
      description: 'Streaming chunked uploads, range reads for large tool outputs, and version-verified citations.',
    },
    skills_registry: {
      name: 'Declarative Skills & Trust',
      description: 'Scans configured SKILL.md roots with conflict and hash checks; loads bodies on demand and never executes scripts by default.',
    },
    grill_me: {
      name: 'Decision Interview (/grill-me)',
      description: 'Checks authorized facts first, clarifies up to 3 independent decisions per round, and tracks revision reconfirmations.',
    },
    web_research: {
      name: 'Controlled Search & Research',
      description: 'Separates search from domain-allowlisted fetching with SSRF/redirect guards, repost deduplication, and verified citations.',
    },
    long_term_memory: {
      name: 'Long-Term Memory Manager',
      description: 'Space- and branch-scoped confirmed memories retrieved on demand with expiry, disable, and permanent forget controls.',
    },
    local_scheduler: {
      name: 'Local Task Scheduler',
      description: 'Once and daily local schedules with IANA timezone and DST protection; unattended runs require pre-approved read-only templates.',
    },
    swarm_readonly: {
      name: 'Read-Only Swarm (/swarm)',
      description: 'Runs up to 2 read-only subagents with shared micro-USD budget; edits emit candidate patches only until approved.',
    },
    controlled_browser: {
      name: 'Isolated Controlled Browser',
      description: 'Fresh unauthenticated browser context with streaming action checks, double-Esc emergency stop, and instant human takeover.',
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
    create: string;
    delete: string;
    refresh: string;
    retry: string;
    running: string;
    done: string;
    failed: string;
    error: string;
    enabled: string;
    disabled: string;
    loading: string;
    empty: string;
    unknown: string;
    worktreeTag: string;
  };
  topbar: {
    toggleLeftDrawer: string;
    switchWorkspace: string;
    workspacesHeading: string;
    newWorkspace: string;
    workspaceNamePlaceholder: string;
    workspacePathPlaceholder: string;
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
    noMessages: string;
    branches: string;
    noBranchNodes: string;
    branchButton: string;
    pruneNode: string;
    activeBranchBadge: string;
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
    emptyWelcomeSubtitle: string;
    discoverLocalBtn: string;
    discovering: string;
    fillApiKeyBtn: string;
    offlineDemoLink: string;
    readyTitle: string;
    readySubtitle: string;
    offlineDemoBanner: string;
    exitDemoLink: string;
    canvasModeEmpty: string;
    canvasBackToCode: string;
    planGoalPromptDefault: string;
    attachDefaultPrompt: string;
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
    liveBadge: string;
    emptyTitle: string;
    emptySubtitle: string;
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
    noChangesDesc: string;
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
    untrackedLabel: string;
    addedLabel: string;
    deletedLabel: string;
    modifiedLabel: string;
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
    providersDesc: string;
    probeModels: string;
    probing: string;
    addProvider: string;
    providerNamePlaceholder: string;
    protocolLabel: string;
    protocolOpenAI: string;
    protocolAnthropic: string;
    apiKeysLabel: string;
    modelsCount: string;
    rolesHeading: string;
    rolesDesc: string;
    autoSelect: string;
    modelInputPlaceholder: string;
    roleChat: string;
    roleChatDesc: string;
    rolePlanner: string;
    rolePlannerDesc: string;
    roleExecutor: string;
    roleExecutorDesc: string;
    roleReviewer: string;
    roleReviewerDesc: string;
    roleVision: string;
    roleVisionDesc: string;
    roleReasoning: string;
    roleReasoningDesc: string;
    roleJudge: string;
    roleJudgeDesc: string;
    roleFastDecision: string;
    roleFastDecisionDesc: string;
    safetyHeading: string;
    safetyDesc: string;
    dailyBudgetLabel: string;
    defaultScopeLabel: string;
    themeLabel: string;
    themeOmarchy: string;
    themeDark: string;
    themeLight: string;
    languageLabel: string;
    piiToggleLabel: string;
    piiToggleDesc: string;
    lanToggleLabel: string;
    lanToggleDesc: string;
    offlineDemoHeading: string;
    offlineDemoDesc: string;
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
    subtitle: string;
    catAll: string;
    catKernel: string;
    catWorkflow: string;
    catSafety: string;
    catRouting: string;
    catVisual: string;
    catEcosystem: string;
    noToolsBadge: string;
    coreGuardBadge: string;
    runtimeBadge: string;
    lazyToolBadge: string;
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
    stepEvidenceLabel: string;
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
    mcpDesc: string;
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
    mcpZeroTokenBadge: string;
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
    subtitle: string;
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
    subtitle: string;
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
    pendingBadge: string;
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
    qrDesc: string;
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
    create: '创建',
    delete: '删除',
    refresh: '刷新',
    retry: '重试',
    running: '运行中',
    done: '完成',
    failed: '失败',
    error: '错误',
    enabled: '已启用',
    disabled: '未启用',
    loading: '加载中...',
    empty: '暂无内容',
    unknown: '未知',
    worktreeTag: '隔离分支',
  },
  topbar: {
    toggleLeftDrawer: '切换会话侧边栏',
    switchWorkspace: '切换当前工作区',
    workspacesHeading: '工作区目录',
    newWorkspace: '新建',
    workspaceNamePlaceholder: '工作区名称（如 api-service）',
    workspacePathPlaceholder: '工作目录绝对路径',
    deleteWorkspaceLabel: '删除工作区',
    modeCode: '编码对话',
    modeCanvas: '预览画布',
    modeCodeTitle: '切换到编码对话视图 (Ctrl+Shift+M)',
    modeCanvasTitle: '切换到预览画布视图 (Ctrl+Shift+M)',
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
    toggleInspector: '切换右侧面板 (Alt+3)',
    langToggleTitle: '切换界面语言 (中文 / English)',
  },
  sidebar: {
    newChat: '新对话',
    chats: '会话列表',
    filterPlaceholder: '搜索会话...',
    noMatches: '无匹配会话',
    noMessages: '暂无消息',
    branches: '对话分支',
    noBranchNodes: '暂无对话分支节点',
    branchButton: '从此处新建分支',
    pruneNode: '剪除此节点及子树',
    activeBranchBadge: '当前分支',
    branchLabelPlan: '方案',
    projectMemory: '项目记忆',
    memoryPlaceholder: '记录项目约束、架构偏好或常用构建指令...',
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
    privacyOnTitle: '隐私脱敏已开启：出站自动隐藏密钥、邮箱与手机号',
    privacyOffTitle: '隐私脱敏已关闭：点击开启发送前本地脱敏',
    attach: '附件',
    attachTitle: '添加代码文件或图片附件',
    branch: '创建分支',
    branchTitle: '从当前节点分叉一条新分支',
    handoff: '交接新开',
    handoffTitle: '总结当前进展并开启干净新对话',
    plan: '先出方案',
    planTitle: '先生成可编辑分步方案，确认后再修改代码',
    queue: '排队',
    queueTitle: 'Tab 将该消息加入下一轮排队',
    steer: '插话',
    send: '发送',
    stopTitle: '停止当前生成',
    runningHint: '运行中：Enter 随时插话 · Tab 排队下条',
    queuedListLabel: '待发送队列',
    queuedBadge: '排队中',
    modelSelectLabel: '选择对话模型',
    noModelOption: '未配置模型',
    placeholderIdle: '输入问题或指令，输入 / 查看快捷命令，支持拖拽代码或截图...',
    placeholderRunning: '运行中：Enter 随时插话 · Tab 排队下条...',
    slashListLabel: '快捷命令提示',
    slashPlanDesc: '生成可批注的分步方案再实施代码修改',
    slashForkDesc: '从当前节点开辟独立对话分支',
    slashReviewDesc: '用独立审查模型检查当前代码变更',
    slashHandoffDesc: '将上下文浓缩为可编辑的交接文档并新开会话',
    slashArenaDesc: '开启 2-4 模型同屏盲测对比',
    slashCompactDesc: '浓缩早先对话并折叠冗长工具输出，节省上下文长度',
    slashReloadDesc: '重新加载工作区本地扩展脚本',
    slashClearDesc: '从起点开始新分支（保留历史分支）',
    slashHelpDesc: '查看全部可用快捷命令说明',
    uploadUploading: '上传中',
    uploadParsing: '解析中',
    uploadReady: '可引用',
    uploadPartial: '部分可读',
    uploadParserMissing: '待配解析器',
    uploadError: '上传失败',
  },
  chat: {
    turnsUnit: '轮对话',
    generating: '正在生成响应...',
    thinkingProcess: '思考过程',
    copyMessage: '复制内容',
    copiedMessage: '已复制',
    forkFromTurn: '从此分叉',
    toolRunning: '执行中',
    toolDone: '完成',
    toolBlocked: '已拦截',
    emptyWelcomeTitle: '开始你的工程或创作任务',
    emptyWelcomeSubtitle: '连接本地模型服务或配置任意 API 密钥即可开始读写代码、预览网页与安全执行命令。',
    discoverLocalBtn: '自动探测本地服务',
    discovering: '探测中...',
    fillApiKeyBtn: '填写 API Key',
    offlineDemoLink: '离线模拟体验',
    readyTitle: '已就绪，输入目标开始工作',
    readySubtitle: '支持按 / 唤起快捷命令、@ 引用工作区文件、粘贴截图，或按 Ctrl+K 打开命令面板。',
    offlineDemoBanner: '当前正使用离线模拟回复（仅作界面体验）',
    exitDemoLink: '切换为真实模型',
    canvasModeEmpty: '在右侧生成预览作品后，可在此继续微调交互细节或配色布局。',
    canvasBackToCode: '返回编码对话',
    planGoalPromptDefault: '制定当前任务的分步方案',
    attachDefaultPrompt: '请分析并处理随附的文件与图片内容。',
    requestErrorTitle: '执行遇到问题',
    planSyncedBanner: '实施方案已在右侧「方案」面板同步打开，可直接勾选步骤或批注。',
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
    outputSearchPlaceholder: '搜索完整输出...',
    outputSearchBtn: '搜索',
  },
  inspector: {
    tabFiles: '文件',
    tabCanvas: '画布',
    tabDiff: '变更',
    tabPlan: '方案',
    tabSources: '原文',
    closeInspector: '关闭检视面板',
    resizeHandle: '拖拽调整右侧面板宽度',
    noPlans: '暂无执行方案。在上方输入目标，或点击输入框底部「先出方案」生成。',
    planInputPlaceholder: '描述目标，生成可逐行批注的实施计划...',
    generatePlan: '生成方案',
    generatingPlan: '生成中...',
    boundWorktreePrefix: '隔离工作区：',
    unbindWorktree: '切回主目录',
    sourcesTitle: '原文引用定位',
    sourcesEmpty: '点击对话中的引用芯片即可在此定位原文页码、行号或工作表范围。',
    documentsTitle: '当前空间文档',
    documentsEmpty: '暂未上传文档。通过输入框附件或拖拽上传大文件后即可检索与引用。',
    citationCurrent: '当前版本',
    citationHistorical: '历史版本',
    citationRemoved: '来源已移除',
    citationRemovedNotice: '原文档已被删除，此处仅保留历史摘录与不可变版本元数据。',
    citationExcerptLabel: '引用摘录',
    citationFullRangeLabel: '原文范围内容',
    citationParserMeta: '解析版本',
    citationOcrBadge: 'OCR 识别',
    deleteDocumentBtn: '删除文档',
  },
  files: {
    rootLabel: '工作区根目录',
    emptyDir: '该目录为空',
    binaryNotice: '二进制文件不支持直接预览文本内容。',
    truncatedNotice: '文件较大，仅展示前 256 KB 内容。',
    selectPrompt: '从左侧目录树点击任意源码文件即可高亮查看、引用或编辑保存。',
    linesLabel: '行',
    refreshFiles: '刷新目录',
    searchPlaceholder: '快速筛选工作区文件...',
    wrapToggle: '自动换行',
    copyBtn: '复制',
    copiedBtn: '已复制',
    citeBtn: '@引用',
    editBtn: '编辑',
    saveFileBtn: '保存',
    savedBadge: '已保存',
  },
  sandbox: {
    liveBadge: '实时沙盒',
    emptyTitle: '暂无交互画布作品',
    emptySubtitle: '要求 AI 制作网页、数据看板、游戏或海报组件时，将自动在此实时运行。',
    quickCreateBtn: '快速生成一个互动作品预览',
    viewportDesktop: '桌面视图',
    viewportMobile: '手机视图',
    viewportPoster: '海报比例',
    compareSnapshots: '前后对比',
    popoutWindow: '独立窗口',
    prevSnapshotLabel: '上一步快照',
    liveFrameLabel: '当前画面',
    noBaselineSnap: '暂无历史快照，点击下方截图可建立基线。',
    captureSnapshot: '页面截图',
    capturing: '截图中...',
    runtimeErrorPrefix: '画布运行报错：',
    fixWithAi: '交给 AI 自动修复',
    dismissError: '忽略提示',
    consoleToggle: '控制台',
    consoleEmpty: '暂无控制台日志或运行时报错。',
    clearConsole: '清空',
  },
  diff: {
    noChangesTitle: '工作区暂无代码变更',
    noChangesDesc: '修改工作区文件或执行代码任务后，变更差异与撤回点会出现在这里。',
    gitChangesTitle: '工作区变更文件',
    cleanRepo: '工作区干净，暂无未提交改动',
    checkpointsTitle: '修改前快照（一键撤销）',
    runReviewBtn: '发起代码审查',
    reviewingBtn: '审查中...',
    revertFileBtn: '还原此文件',
    undoCheckpointBtn: '撤回此次修改',
    verdictApprove: '审查通过',
    verdictChanges: '建议修改',
    verdictComment: '审查意见',
    applyFixBtn: '让 AI 修复此项',
    untrackedLabel: '新增',
    addedLabel: '新增',
    deletedLabel: '删除',
    modifiedLabel: '修改',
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
    annotationPlaceholder: '填写针对该步骤的修改要求或约束...',
    saveNote: '保存',
    reviseBtn: '按批注修订方案',
    executeBtn: '确认并开始执行',
    markComplete: '切换步骤完成状态',
  },
  settings: {
    title: '设置',
    tabProviders: '模型接口',
    tabRoles: '模型分工',
    tabSafety: '安全与外观',
    tabLogs: '运行日志',
    providersHeading: '模型服务与 API 接口',
    providersDesc: '支持兼容 OpenAI 格式及原生 Anthropic 接口，支持多 Key 池与限流自动切换。',
    probeModels: '探测模型',
    probing: '探测中...',
    addProvider: '添加接口',
    providerNamePlaceholder: '服务名称',
    protocolLabel: '接口协议',
    protocolOpenAI: 'OpenAI 兼容接口',
    protocolAnthropic: 'Anthropic 原生接口',
    apiKeysLabel: 'API 密钥（多个可换行分隔，遇到 429 自动故障切换）',
    modelsCount: '个模型',
    rolesHeading: '按场景分配模型分工',
    rolesDesc: '所有角色模型均清晰可见、独立配置，绝不在后台暗中切换。',
    autoSelect: '随主模型默认',
    modelInputPlaceholder: '选择或输入模型 ID',
    roleChat: '日常对话',
    roleChatDesc: '默认问答与流式输出',
    rolePlanner: '方案规划',
    rolePlannerDesc: '生成分步计划与方案修订',
    roleExecutor: '代码执行',
    roleExecutorDesc: '读写工程文件与终端操作',
    roleReviewer: '代码审查',
    roleReviewerDesc: '检查变更 Diff 并报告问题',
    roleVision: '图像理解',
    roleVisionDesc: '分析截图、设计稿与图片附件',
    roleReasoning: '深度推理',
    roleReasoningDesc: '复杂拆解与边界推演助手',
    roleJudge: '盲测裁判',
    roleJudgeDesc: '多模型对比自动评估打分',
    roleFastDecision: '快速判别 (可选)',
    roleFastDecisionDesc: '高频安全分类与页面变化判定，留空则回退日常对话模型',
    safetyHeading: '安全策略、预算控制与界面外观',
    safetyDesc: '管理每日费用熔断、操作权限、隐私脱敏及界面语言主题。',
    dailyBudgetLabel: '单日费用熔断上限 (USD)',
    defaultScopeLabel: '新对话默认权限',
    themeLabel: '界面配色主题',
    themeOmarchy: '跟随系统配色 (动态同步)',
    themeDark: '深邃暗色 (Obsidian)',
    themeLight: '纸感浅色 (Paper)',
    languageLabel: '界面语言 (Language)',
    piiToggleLabel: '开启可逆隐私脱敏',
    piiToggleDesc: '发送到模型前自动替换密钥、邮箱及手机号，收到回复后自动在本地还原。',
    lanToggleLabel: '允许局域网手机协同访问',
    lanToggleDesc: '开启后允许同局域网设备通过一次性配对令牌浏览进度与确认高危操作。',
    offlineDemoHeading: '离线模拟体验（无需模型）',
    offlineDemoDesc: '仅用于无网或未配置模型时的功能演练，启用后主界面的所有模型路由将临时指向本地模拟器。',
    offlineDemoEnable: '开启离线模拟体验',
    offlineDemoDisable: '退出离线模拟',
    logsHeading: '后台运行日志',
    logsRefresh: '刷新日志',
    logsEmpty: '当前暂无后台日志记录。',
    logsLoading: '正在读取日志...',
    logsFilterAll: '全部级别',
    logsSearchPlaceholder: '搜索日志关键词...',
    logsCopyBtn: '复制日志',
    logsCopiedBtn: '已复制',
    saveAndApply: '保存设置',
    saving: '保存中...',
  },
  capabilities: {
    title: '能力中心',
    subtitle: '所有扩展能力按需按场景启用，闲置时零冗余内存与上下文开销。',
    catAll: '全部',
    catKernel: '核心',
    catWorkflow: '工作流',
    catSafety: '安全',
    catRouting: '模型路由',
    catVisual: '视觉',
    catEcosystem: '外部生态',
    noToolsBadge: '内置开关',
    coreGuardBadge: '核心护栏 · 常驻启用',
    runtimeBadge: '内置特性',
    lazyToolBadge: '按需工具 · 0 冷启动',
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
    createWorktree: '创建并绑定工作区',
    baseBranchPlaceholder: '基准分支 (如 main)',
    branchNamePlaceholder: '新分支名（留空自动生成）',
    gcBtn: '清理过期空间',
    bindSessionBtn: '绑定到当前会话',
    boundBadge: '当前会话已绑定',
    mergeToBaseBtn: '合并回主分支',
    deleteWorktreeBtn: '移除',
    noWorktrees: '暂无隔离工作区，可点击上方按钮为当前会话创建独立分支目录。',
    reloadExtensionsBtn: '立即重载扩展',
    extensionsGuideBtn: '查看编写规范',
    noExtensions: '当前工作区未发现自定义扩展脚本。',
    addHookBtn: '新增规则',
    saveHooksBtn: '保存触发规则',
    runRecipeBtn: '运行工作流',
    noRecipes: '当前工作区未发现 YAML 工作流模板。',
    runHistoryHeading: '运行历史与核对',
    noRuns: '暂无工作流运行记录。',
    stepModelLabel: '模型',
    stepTokensLabel: '用量',
    stepEvidenceLabel: '输出证据',
    replayOfflineBtn: '离线回放',
    resumeRunBtn: '继续运行',
    cancelRunBtn: '取消',
    offlineReplayNotice: '离线回放完成（0 次外部请求）',
    runScriptBtn: '执行沙盒脚本',
    scriptOutputLabel: '执行结果与日志',
  },
  integrations: {
    title: '外部集成',
    tabMcp: 'MCP 工具',
    tabExternalClis: '外部编程助手',
    tabDiagnostics: '代码语法检查',
    tabLocalDocs: '本地知识库',
    mcpHeading: '外部 MCP 工具服务',
    mcpDesc: '支持本地命令行 (Stdio) 与远程流式 HTTP 接入，发现的工具默认零冷启动 Token 开销。',
    mcpNamePlaceholder: '服务名称（如 filesystem）',
    mcpTransportStdio: '本地命令 (Stdio)',
    mcpTransportHttp: '流式 HTTP',
    mcpCommandPlaceholder: '启动命令（如 npx）',
    mcpArgsPlaceholder: '参数（如 -y @mcp/server-fs .）',
    mcpUrlPlaceholder: '服务地址 (https://...)',
    mcpEnvLabel: '环境变量 (KEY=VALUE，每行一条)',
    mcpEnvPlaceholder: 'API_KEY=...\nROOT_DIR=.',
    mcpHeadersLabel: 'HTTP 请求头 (Header: Value，每行一条)',
    mcpHeadersPlaceholder: 'Authorization: Bearer your-token',
    mcpImportBtn: '导入 mcp.json',
    mcpImportPlaceholder: '粘贴标准 {"mcpServers": {...}} JSON 配置以批量填充...',
    mcpImportApply: '解析并导入',
    mcpTemplatesLabel: '常用模板：',
    mcpInspectSchema: '查看参数结构',
    mcpAddConnectBtn: '保存并连接',
    mcpConnectBtn: '连接',
    mcpDisconnectBtn: '断开',
    mcpRemoveBtn: '移除',
    mcpZeroTokenBadge: '0 冷启动开销',
    mcpEmpty: '尚未接入外部 MCP 工具服务。',
    protocolCliBadge: '命令行模式',
    protocolAcpBadge: '标准协议',
    ragModeBm25: 'BM25 + 三元组',
    ragModeHybrid: '向量 + 关键词混合',
    detectClisBtn: '扫描本机工具',
    sendCliPromptBtn: '派发任务',
    cliPromptPlaceholder: '输入交给外部助手执行的子任务描述...',
    lspWakeDiagnoseBtn: '唤醒并检查文件',
    lspSleepBtn: '立即休眠释放内存',
    lspFilePlaceholder: '输入工作区相对路径（如 src/index.ts）',
    ragIndexBtn: '索引工作区文档',
    ragSleepBtn: '休眠清空索引缓存',
    ragQueryBtn: '检索切片',
    ragQueryPlaceholder: '输入检索关键词...',
  },
  arena: {
    title: '多模型并发对比',
    subtitle: '同时对比 2-4 个模型的输出效果、延迟和成本，支持匿名盲测与自动裁判。',
    promptPlaceholder: '输入测试问题或编码要求，将并发发送至选中的多个模型...',
    blindLabel: '匿名盲测（隐藏模型名称）',
    judgeLabel: '启用裁判评分',
    runBtn: '开始并发对比',
    runningBtn: '并发运行中...',
    adoptWinnerBtn: '采纳此回复继续对话',
    waitingNotice: '请在设置中接入至少 1 个模型后再运行对比。',
    pickModelsHint: '选择 2-4 个参与对比的模型：',
  },
  handoff: {
    title: '会话交接新开',
    subtitle: '编辑下方结构化摘要后，将在一个全新无历史负担的对话中接续任务。',
    newTitleLabel: '新对话标题',
    targetSpaceLabel: '所属工作区',
    targetModelLabel: '接续使用模型',
    markdownLabel: '交接上下文内容（可自由编辑）',
    commitBtn: '创建交接新对话',
    committing: '创建中...',
  },
  mobile: {
    title: '移动端协同',
    selectChat: '切换会话',
    pendingBadge: '待确认',
    tabApprovals: '安全确认',
    tabChat: '对话进度',
    tabPreview: '作品预览',
    noApprovals: '当前没有需要处理的高危操作请求。',
    notePlaceholder: '可选备注说明或拒绝理由...',
    rejectBtn: '拒绝执行',
    approveOnceBtn: '仅本次放行',
    roleSystem: '系统',
    roleUser: '我',
    roleAssistant: '助手',
    streamingLabel: '正在回复...',
    inputPlaceholder: '发送消息给桌面端...',
    inputRunningPlaceholder: '运行中：发送插话指令...',
    qrTitle: '手机扫码协同',
    qrDesc: '同一局域网下的手机扫码即可同步查看生成进展、确认高危操作与预览画布。',
    qrAllowLanBtn: '开启局域网访问',
    qrLanDisabledWarn: '当前处于仅限本机安全模式，需显式开启局域网访问后手机才能扫码连接。',
    qrCopyUrl: '复制链接',
    qrCopied: '已复制',
  },
  auth: {
    title: '连接认证',
    desc: '本地服务受随机令牌保护，请输入本机访问令牌（Bearer Token）或从桌面端重新打开。',
    placeholder: '粘贴本地访问令牌...',
    submitBtn: '验证并进入',
    approvalBannerTitle: '高危操作等待安全确认',
    approvalReject: '拒绝',
    approvalApprove: '仅本次允许',
  },
  palette: {
    placeholder: '搜索功能、命令或切换对话...',
    noResults: '未找到匹配命令',
    groupTasks: '对话与分支',
    groupMode: '视图模式',
    groupView: '面板控制',
    groupBranch: '分支管理',
    groupTools: '功能与设置',
    groupSessions: '历史会话',
    switchCode: '切换到编码对话模式',
    switchCanvas: '切换到预览画布模式',
    openInspector: '打开右侧检视面板 (文件 / 画布 / 变更 / 方案 / 原文)',
    closeInspector: '收起右侧检视面板',
    openSources: '打开原文引用与上传文档',
    forkCurrent: '从当前位置新建对话分支',
    openHandoff: '打开会话交接新开弹窗',
    openArena: '打开多模型并发盲测',
    closeArena: '关闭多模型对比视图',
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
    create: 'Create',
    delete: 'Delete',
    refresh: 'Refresh',
    retry: 'Retry',
    running: 'Running',
    done: 'Done',
    failed: 'Failed',
    error: 'Error',
    enabled: 'Enabled',
    disabled: 'Disabled',
    loading: 'Loading...',
    empty: 'Nothing here yet',
    unknown: 'Unknown',
    worktreeTag: 'Isolated',
  },
  topbar: {
    toggleLeftDrawer: 'Toggle chat sidebar',
    switchWorkspace: 'Switch workspace',
    workspacesHeading: 'Workspaces',
    newWorkspace: 'New',
    workspaceNamePlaceholder: 'Workspace name (e.g. api-service)',
    workspacePathPlaceholder: 'Absolute directory path',
    deleteWorkspaceLabel: 'Delete workspace',
    modeCode: 'Code',
    modeCanvas: 'Canvas',
    modeCodeTitle: 'Switch to Code mode (Ctrl+Shift+M)',
    modeCanvasTitle: 'Switch to Canvas mode (Ctrl+Shift+M)',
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
    toggleInspector: 'Toggle Inspector (Alt+3)',
    langToggleTitle: 'Switch Language (中文 / English)',
  },
  sidebar: {
    newChat: 'New Chat',
    chats: 'Chats',
    filterPlaceholder: 'Filter chats...',
    noMatches: 'No matching chats',
    noMessages: 'No messages yet',
    branches: 'Branches',
    noBranchNodes: 'No conversation nodes yet',
    branchButton: 'Branch from here',
    pruneNode: 'Remove node & descendants',
    activeBranchBadge: 'Active',
    branchLabelPlan: 'Plan',
    projectMemory: 'Project Memory',
    memoryPlaceholder: 'Record project conventions, constraints, or build commands...',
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
    privacyOnTitle: 'Privacy Mask enabled: redacts secrets, phones, and emails outbound',
    privacyOffTitle: 'Privacy Mask disabled: click to enable outbound redaction',
    attach: 'Attach',
    attachTitle: 'Attach code files or screenshots',
    branch: 'Branch',
    branchTitle: 'Fork a new branch from the current node',
    handoff: 'Handoff',
    handoffTitle: 'Summarize progress into a fresh chat',
    plan: 'Plan',
    planTitle: 'Draft a reviewable step-by-step plan first',
    queue: 'Queue',
    queueTitle: 'Tab queues this follow-up message for the next turn',
    steer: 'Steer',
    send: 'Send',
    stopTitle: 'Stop current generation',
    runningHint: 'Running: Enter to steer · Tab to queue',
    queuedListLabel: 'Queued messages',
    queuedBadge: 'Queued',
    modelSelectLabel: 'Select chat model',
    noModelOption: 'No model configured',
    placeholderIdle: 'Ask anything, type / for commands, or drop files and screenshots...',
    placeholderRunning: 'Running: Enter to steer · Tab to queue...',
    slashListLabel: 'Slash commands',
    slashPlanDesc: 'Draft an editable execution plan before coding',
    slashForkDesc: 'Branch a clean thread from the current node',
    slashReviewDesc: 'Audit workspace changes with an independent reviewer model',
    slashHandoffDesc: 'Open editable handoff brief into a clean session',
    slashArenaDesc: 'Compare 2-4 models side by side',
    slashCompactDesc: 'Compact earlier history and fold verbose tool outputs',
    slashReloadDesc: 'Hot-reload workspace local extensions',
    slashClearDesc: 'Start fresh from root (keeps earlier branches intact)',
    slashHelpDesc: 'Show available slash commands',
    uploadUploading: 'Uploading',
    uploadParsing: 'Parsing',
    uploadReady: 'Ready to cite',
    uploadPartial: 'Partial text',
    uploadParserMissing: 'Parser needed',
    uploadError: 'Upload failed',
  },
  chat: {
    turnsUnit: 'turns',
    generating: 'Generating response...',
    thinkingProcess: 'Reasoning',
    copyMessage: 'Copy message',
    copiedMessage: 'Copied',
    forkFromTurn: 'Branch',
    toolRunning: 'Running',
    toolDone: 'Done',
    toolBlocked: 'Blocked',
    emptyWelcomeTitle: 'Ready for code & visual work',
    emptyWelcomeSubtitle: 'Connect a local model service or enter an API key to read/edit files, preview apps, and run safe commands.',
    discoverLocalBtn: 'Auto-Detect Local Models',
    discovering: 'Detecting...',
    fillApiKeyBtn: 'Enter API Key',
    offlineDemoLink: 'Offline Demo',
    readyTitle: 'Ready — describe what you want to build',
    readySubtitle: 'Type / for commands, @ to reference workspace files, paste screenshots, or press Ctrl+K.',
    offlineDemoBanner: 'Offline Demo active (simulated responses for preview only)',
    exitDemoLink: 'Use Real Model',
    canvasModeEmpty: 'Ask the assistant to build a web widget or prototype to iterate on it visually.',
    canvasBackToCode: 'Back to Code',
    planGoalPromptDefault: 'Create an execution plan for the current task',
    attachDefaultPrompt: 'Please analyze the attached file(s) and image(s).',
    requestErrorTitle: 'Request Error',
    planSyncedBanner: 'Execution plan is open in the Plan tab on the right — check off steps or add inline notes there.',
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
    outputSearchPlaceholder: 'Search full output...',
    outputSearchBtn: 'Search',
  },
  inspector: {
    tabFiles: 'Files',
    tabCanvas: 'Canvas',
    tabDiff: 'Changes',
    tabPlan: 'Plan',
    tabSources: 'Sources',
    closeInspector: 'Close Inspector',
    resizeHandle: 'Resize inspector panel',
    noPlans: 'No plans yet. Enter a goal above or click Plan in the composer.',
    planInputPlaceholder: 'Describe a goal to generate an interactive plan...',
    generatePlan: 'Create Plan',
    generatingPlan: 'Planning...',
    boundWorktreePrefix: 'Worktree: ',
    unbindWorktree: 'Detach',
    sourcesTitle: 'Citation Source View',
    sourcesEmpty: 'Click any citation chip in chat to jump to its exact page, line range, or sheet location.',
    documentsTitle: 'Space Documents',
    documentsEmpty: 'No uploaded documents yet. Attach or drop large files in the composer to search and cite.',
    citationCurrent: 'Current',
    citationHistorical: 'Historical Version',
    citationRemoved: 'Source Removed',
    citationRemovedNotice: 'The underlying document was deleted. Only the archived excerpt and immutable version metadata remain.',
    citationExcerptLabel: 'Cited Excerpt',
    citationFullRangeLabel: 'Original Range Content',
    citationParserMeta: 'Parser Version',
    citationOcrBadge: 'OCR',
    deleteDocumentBtn: 'Delete document',
  },
  files: {
    rootLabel: 'Workspace root',
    emptyDir: 'Directory is empty',
    binaryNotice: 'Binary files cannot be displayed in the text viewer.',
    truncatedNotice: 'Showing first 256 KB of file.',
    selectPrompt: 'Select any source file in the tree to view, cite, or edit its contents.',
    linesLabel: 'lines',
    refreshFiles: 'Refresh directory',
    searchPlaceholder: 'Filter workspace files...',
    wrapToggle: 'Wrap',
    copyBtn: 'Copy',
    copiedBtn: 'Copied',
    citeBtn: '@Cite',
    editBtn: 'Edit',
    saveFileBtn: 'Save',
    savedBadge: 'Saved',
  },
  sandbox: {
    liveBadge: 'Live Sandbox',
    emptyTitle: 'No preview canvas yet',
    emptySubtitle: 'When the assistant builds an interactive page, dashboard, or widget, it renders live here.',
    quickCreateBtn: 'Create a quick interactive demo',
    viewportDesktop: 'Desktop',
    viewportMobile: 'Mobile',
    viewportPoster: 'Poster',
    compareSnapshots: 'Compare',
    popoutWindow: 'Pop out',
    prevSnapshotLabel: 'Previous snapshot',
    liveFrameLabel: 'Live output',
    noBaselineSnap: 'No snapshot saved yet. Capture one below for visual comparison.',
    captureSnapshot: 'Snapshot',
    capturing: 'Capturing...',
    runtimeErrorPrefix: 'Canvas runtime error:',
    fixWithAi: 'Fix with AI',
    dismissError: 'Dismiss',
    consoleToggle: 'Console',
    consoleEmpty: 'No console output or runtime errors yet.',
    clearConsole: 'Clear',
  },
  diff: {
    noChangesTitle: 'No workspace modifications yet',
    noChangesDesc: 'File edits and Git working-tree changes appear here for side-by-side review and undo.',
    gitChangesTitle: 'Modified Files',
    cleanRepo: 'Working tree is clean',
    checkpointsTitle: 'Checkpoints (1-Click Undo)',
    runReviewBtn: 'Run Code Review',
    reviewingBtn: 'Reviewing...',
    revertFileBtn: 'Revert File',
    undoCheckpointBtn: 'Undo Edit',
    verdictApprove: 'Approved',
    verdictChanges: 'Changes Requested',
    verdictComment: 'Comments',
    applyFixBtn: 'Fix with AI',
    untrackedLabel: 'Untracked',
    addedLabel: 'Added',
    deletedLabel: 'Deleted',
    modifiedLabel: 'Modified',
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
    annotationPlaceholder: 'Add constraints or adjustments for this step...',
    saveNote: 'Save',
    reviseBtn: 'Revise with Notes',
    executeBtn: 'Approve & Execute',
    markComplete: 'Toggle step completion',
  },
  settings: {
    title: 'Settings',
    tabProviders: 'Providers',
    tabRoles: 'Model Roles',
    tabSafety: 'Safety & Theme',
    tabLogs: 'Logs',
    providersHeading: 'Model Providers & Keys',
    providersDesc: 'Connect OpenAI-compatible or Anthropic endpoints with key pooling and rate-limit failover.',
    probeModels: 'Probe Models',
    probing: 'Probing...',
    addProvider: 'Add Provider',
    providerNamePlaceholder: 'Provider name',
    protocolLabel: 'Protocol',
    protocolOpenAI: 'OpenAI-Compatible',
    protocolAnthropic: 'Anthropic Native',
    apiKeysLabel: 'API Keys (one per line or comma-separated for automatic 429 failover)',
    modelsCount: 'models',
    rolesHeading: 'Explicit Role Routing',
    rolesDesc: 'Every role is explicitly configured and transparent in the Context & Cost view.',
    autoSelect: 'Default route',
    modelInputPlaceholder: 'Enter or select model ID',
    roleChat: 'Primary Chat',
    roleChatDesc: 'Main conversation and streaming',
    rolePlanner: 'Planner',
    rolePlannerDesc: 'Step-by-step plans and revisions',
    roleExecutor: 'Code Executor',
    roleExecutorDesc: 'File edits and terminal commands',
    roleReviewer: 'Code Reviewer',
    roleReviewerDesc: 'Audits diffs and suggests fixes',
    roleVision: 'Vision Helper',
    roleVisionDesc: 'Inspects attached images and screenshots',
    roleReasoning: 'Reasoning Helper',
    roleReasoningDesc: 'Complex breakdown & verification checks',
    roleJudge: 'Arena Judge',
    roleJudgeDesc: 'Scores multi-model comparisons',
    roleFastDecision: 'Fast Decision (Optional)',
    roleFastDecisionDesc: 'High-frequency safety & page-change check; falls back to Chat if unset',
    safetyHeading: 'Safety, Budget & Appearance',
    safetyDesc: 'Configure spend caps, default permissions, privacy masking, theme, and language.',
    dailyBudgetLabel: 'Daily Spend Cap (USD)',
    defaultScopeLabel: 'Default Permission Scope',
    themeLabel: 'Theme Source',
    themeOmarchy: 'System Theme Sync',
    themeDark: 'Obsidian Dark',
    themeLight: 'Paper Light',
    languageLabel: 'Language (语言)',
    piiToggleLabel: 'Enable Reversible Privacy Mask',
    piiToggleDesc: 'Redacts keys, emails, and phones locally before outbound calls and restores on return.',
    lanToggleLabel: 'Allow LAN Mobile Companion Access',
    lanToggleDesc: 'Lets devices on your LAN pair via one-time token for approvals and live monitoring.',
    offlineDemoHeading: 'Offline Demo Mode (No Model Required)',
    offlineDemoDesc: 'Simulates responses locally without calling external providers. Useful only for offline UI testing.',
    offlineDemoEnable: 'Enable Offline Demo',
    offlineDemoDisable: 'Disable Offline Demo',
    logsHeading: 'Background Service Logs',
    logsRefresh: 'Refresh Logs',
    logsEmpty: 'No log lines recorded yet.',
    logsLoading: 'Reading logs...',
    logsFilterAll: 'All Levels',
    logsSearchPlaceholder: 'Filter logs...',
    logsCopyBtn: 'Copy Logs',
    logsCopiedBtn: 'Copied',
    saveAndApply: 'Save Settings',
    saving: 'Saving...',
  },
  capabilities: {
    title: 'Capabilities',
    subtitle: 'Modular capabilities stay unloaded when unused so startup stays crisp.',
    catAll: 'All',
    catKernel: 'Core',
    catWorkflow: 'Workflow',
    catSafety: 'Safety',
    catRouting: 'Routing',
    catVisual: 'Visual',
    catEcosystem: 'Ecosystem',
    noToolsBadge: 'Built-in toggle',
    coreGuardBadge: 'Core Guard · Always On',
    runtimeBadge: 'Built-in Feature',
    lazyToolBadge: 'Lazy Tool · 0 Startup',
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
    createWorktree: 'Create & Bind Worktree',
    baseBranchPlaceholder: 'Base branch (e.g. main)',
    branchNamePlaceholder: 'Branch name (optional)',
    gcBtn: 'Clean Unused',
    bindSessionBtn: 'Bind to Current Chat',
    boundBadge: 'Bound to Chat',
    mergeToBaseBtn: 'Merge to Base',
    deleteWorktreeBtn: 'Remove',
    noWorktrees: 'No isolated worktrees yet. Create one to work cleanly on a dedicated Git branch.',
    reloadExtensionsBtn: 'Reload Extensions',
    extensionsGuideBtn: 'Authoring Guide',
    noExtensions: 'No workspace extensions found.',
    addHookBtn: 'Add Hook',
    saveHooksBtn: 'Save Hooks',
    runRecipeBtn: 'Run Workflow',
    noRecipes: 'No YAML workflow recipes found.',
    runHistoryHeading: 'Run History & Verification',
    noRuns: 'No workflow runs recorded yet.',
    stepModelLabel: 'Model',
    stepTokensLabel: 'Usage',
    stepEvidenceLabel: 'Evidence',
    replayOfflineBtn: 'Offline Replay',
    resumeRunBtn: 'Resume',
    cancelRunBtn: 'Cancel',
    offlineReplayNotice: 'Offline replay completed (0 outbound requests)',
    runScriptBtn: 'Run Sandboxed Script',
    scriptOutputLabel: 'Output & Logs',
  },
  integrations: {
    title: 'Integrations',
    tabMcp: 'MCP Servers',
    tabExternalClis: 'External CLIs',
    tabDiagnostics: 'Diagnostics',
    tabLocalDocs: 'Local Docs',
    mcpHeading: 'External MCP Servers',
    mcpDesc: 'Connect local Stdio or Streamable HTTP MCP servers. Discovered tools consume 0 initial context tokens.',
    mcpNamePlaceholder: 'Server name (e.g. filesystem)',
    mcpTransportStdio: 'Local Command (Stdio)',
    mcpTransportHttp: 'Streamable HTTP',
    mcpCommandPlaceholder: 'Command (e.g. npx)',
    mcpArgsPlaceholder: 'Args (e.g. -y @mcp/server-fs .)',
    mcpUrlPlaceholder: 'Endpoint URL (https://...)',
    mcpEnvLabel: 'Environment Variables (KEY=VALUE, one per line)',
    mcpEnvPlaceholder: 'API_KEY=...\nROOT_DIR=.',
    mcpHeadersLabel: 'HTTP Headers (Header: Value, one per line)',
    mcpHeadersPlaceholder: 'Authorization: Bearer your-token',
    mcpImportBtn: 'Import mcp.json',
    mcpImportPlaceholder: 'Paste standard {"mcpServers": {...}} JSON to import...',
    mcpImportApply: 'Parse & Import',
    mcpTemplatesLabel: 'Quick templates:',
    mcpInspectSchema: 'Inspect Schema',
    mcpAddConnectBtn: 'Save & Connect',
    mcpConnectBtn: 'Connect',
    mcpDisconnectBtn: 'Disconnect',
    mcpRemoveBtn: 'Remove',
    mcpZeroTokenBadge: '0 Cold-Start Tokens',
    mcpEmpty: 'No external MCP servers configured yet.',
    protocolCliBadge: 'CLI Runner',
    protocolAcpBadge: 'ACP Protocol',
    ragModeBm25: 'BM25 + Trigram',
    ragModeHybrid: 'Hybrid Vector + BM25',
    detectClisBtn: 'Detect Installed CLIs',
    sendCliPromptBtn: 'Dispatch Subtask',
    cliPromptPlaceholder: 'Describe a subtask for the external coding agent...',
    lspWakeDiagnoseBtn: 'Check File',
    lspSleepBtn: 'Sleep Now',
    lspFilePlaceholder: 'Relative workspace file (e.g. src/index.ts)',
    ragIndexBtn: 'Index Workspace Docs',
    ragSleepBtn: 'Sleep & Clear RAM',
    ragQueryBtn: 'Search Chunks',
    ragQueryPlaceholder: 'Enter search keywords...',
  },
  arena: {
    title: 'Multi-Model Arena',
    subtitle: 'Compare 2-4 models in parallel with blind mode, latency metrics, and automated scoring.',
    promptPlaceholder: 'Enter a prompt or coding task to send to all selected models simultaneously...',
    blindLabel: 'Blind Mode (hide model names)',
    judgeLabel: 'Auto-Judge Scoring',
    runBtn: 'Run Comparison',
    runningBtn: 'Running...',
    adoptWinnerBtn: 'Continue Chat with This Reply',
    waitingNotice: 'Configure at least 1 model in Settings before running Arena.',
    pickModelsHint: 'Select 2-4 models:',
  },
  handoff: {
    title: 'Session Handoff',
    subtitle: 'Review and edit the summary below before launching a clean session with fresh context.',
    newTitleLabel: 'New Chat Title',
    targetSpaceLabel: 'Workspace',
    targetModelLabel: 'Target Model',
    markdownLabel: 'Handoff Context (Editable Markdown)',
    commitBtn: 'Start Handed-Off Chat',
    committing: 'Starting...',
  },
  mobile: {
    title: 'Mobile Companion',
    selectChat: 'Select Chat',
    pendingBadge: 'pending',
    tabApprovals: 'Approvals',
    tabChat: 'Chat',
    tabPreview: 'Preview',
    noApprovals: 'No pending safety approvals right now.',
    notePlaceholder: 'Optional note or rejection reason...',
    rejectBtn: 'Reject',
    approveOnceBtn: 'Allow Once',
    roleSystem: 'System',
    roleUser: 'You',
    roleAssistant: 'Assistant',
    streamingLabel: 'Responding...',
    inputPlaceholder: 'Message desktop assistant...',
    inputRunningPlaceholder: 'Running: send steer instruction...',
    qrTitle: 'Pair Mobile Companion',
    qrDesc: 'Scan on your local Wi-Fi to review live progress, approve commands, and preview builds.',
    qrAllowLanBtn: 'Enable LAN Remote Access',
    qrLanDisabledWarn: 'Localhost-only security is active. Enable LAN access below so your phone can connect.',
    qrCopyUrl: 'Copy URL',
    qrCopied: 'Copied',
  },
  auth: {
    title: 'Daemon Authentication',
    desc: 'Local server requires a Bearer token. Paste the secret token or open from the launcher.',
    placeholder: 'Paste Bearer token...',
    submitBtn: 'Verify & Connect',
    approvalBannerTitle: 'Action Requires Your Approval',
    approvalReject: 'Reject',
    approvalApprove: 'Allow Once',
  },
  palette: {
    placeholder: 'Search actions, settings, or chats...',
    noResults: 'No matching commands',
    groupTasks: 'Session',
    groupMode: 'Mode',
    groupView: 'Layout',
    groupBranch: 'Branching',
    groupTools: 'Tools & Settings',
    groupSessions: 'Chats',
    switchCode: 'Switch to Code Mode',
    switchCanvas: 'Switch to Canvas Mode',
    openInspector: 'Open Inspector (Files / Canvas / Changes / Plan / Sources)',
    closeInspector: 'Close Inspector',
    openSources: 'Open Citation Sources & Documents',
    forkCurrent: 'Branch from current node',
    openHandoff: 'Open Session Handoff',
    openArena: 'Open Multi-Model Arena',
    closeArena: 'Close Multi-Model Arena',
    openCapabilities: 'Open Capabilities',
    openAutomation: 'Open Automation',
    openIntegrations: 'Open Integrations',
    openSettings: 'Open Settings',
    openMobileQr: 'Open Mobile Companion Pairing',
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
