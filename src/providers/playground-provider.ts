import {
  type ChatMessagePayload,
  type CompleteChatRequest,
  type CompleteChatResponse,
  extractMessageText,
  safeParseToolArguments,
} from './provider-types.js';

export const PLAYGROUND_BASE_URL = 'omnikernel://playground';
export const PLAYGROUND_MODELS = [
  'omnikernel-playground',
  'omnikernel-playground-fast',
  'omnikernel-playground-judge',
];

function extractRequestedWriteTarget(promptText: string): string {
  const candidates = promptText.match(
    /(?:^|[\s`"'(])([a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*\.(?:txt|md|ts|tsx|js|jsx|mjs|json|py|go|rs|html|css|yml|yaml))/g,
  );
  if (!candidates) return 'playground-demo.md';
  for (const rawMatch of candidates) {
    const cleaned = rawMatch
      .trim()
      .replace(/^["'`(]+/, '')
      .replace(/^\.\//, '');
    if (
      cleaned &&
      !cleaned.startsWith('/') &&
      !cleaned.includes('..') &&
      !cleaned.includes('http')
    ) {
      return cleaned;
    }
  }
  return 'playground-demo.md';
}

function buildInteractiveShowcaseHtml(isEn: boolean): string {
  const title = isEn ? 'Sprint Task & Signal Board' : '敏捷任务与实时状态看板';
  const sub = isEn
    ? 'Interactive workspace micro-app with live filtering, priority toggling, and console telemetry'
    : '内置实时过滤、状态切换与控制台事件输出的交互式微型应用预览';
  const placeholder = isEn ? 'Filter tasks or add a new item...' : '筛选任务或输入新任务名称...';
  const addLabel = isEn ? 'Add Task' : '添加任务';
  const pulseLabel = isEn ? 'Run Health Check' : '执行状态巡检';
  const seedTasks = isEn
    ? [
        { id: 1, title: 'Verify workspace SafetyGuard rules', tag: 'Security', done: true },
        { id: 2, title: 'Enable Anthropic prompt cache breakpoints', tag: 'Core', done: true },
        { id: 3, title: 'Polish @file quick reference flow', tag: 'UX', done: false },
      ]
    : [
        { id: 1, title: '核验工作区读写与命令安全护栏', tag: '安全', done: true },
        { id: 2, title: '配置长对话上下文本地自动压缩', tag: '内核', done: true },
        { id: 3, title: '完善右侧文件树语法高亮与快捷引用', tag: '体验', done: false },
      ];

  return `<!doctype html>
<html lang="${isEn ? 'en' : 'zh-CN'}">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${title}</title>
<style>
  :root { color-scheme: dark; --bg: #0f131a; --panel: #161c26; --card: #1b2330; --border: rgba(255,255,255,.1); --text: #e7edf5; --muted: #8fa0b5; --accent: #3b82f6; --ok: #22c55e; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; padding: 24px; background: radial-gradient(circle at top right, rgba(59,130,246,.14), transparent 45%), var(--bg); color: var(--text); font-family: system-ui, -apple-system, sans-serif; }
  .shell { max-width: 780px; margin: 0 auto; display: grid; gap: 16px; }
  .hero { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; padding: 18px 20px; background: var(--panel); border: 1px solid var(--border); border-radius: 12px; }
  .hero h1 { margin: 0 0 4px; font-size: 18px; letter-spacing: -0.01em; }
  .hero p { margin: 0; font-size: 13px; color: var(--muted); }
  .stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; }
  .stat { padding: 12px 14px; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; }
  .stat-label { font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; }
  .stat-value { margin-top: 4px; font-size: 22px; font-weight: 700; font-variant-numeric: tabular-nums; }
  .toolbar { display: flex; gap: 8px; flex-wrap: wrap; }
  input { flex: 1; min-width: 180px; height: 36px; padding: 0 12px; border-radius: 8px; border: 1px solid var(--border); background: var(--card); color: var(--text); font-size: 13px; outline: none; }
  input:focus { border-color: var(--accent); }
  button { height: 36px; padding: 0 14px; border-radius: 8px; border: 1px solid var(--border); background: var(--card); color: var(--text); font-size: 13px; font-weight: 500; cursor: pointer; }
  button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
  button:hover { filter: brightness(1.08); }
  .list { display: grid; gap: 8px; }
  .row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 11px 14px; border-radius: 10px; background: var(--panel); border: 1px solid var(--border); cursor: pointer; }
  .row.done .name { text-decoration: line-through; color: var(--muted); }
  .left { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .dot { width: 14px; height: 14px; border-radius: 99px; border: 1.5px solid var(--accent); flex-shrink: 0; display: grid; place-items: center; }
  .row.done .dot { background: var(--ok); border-color: var(--ok); }
  .name { font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .tag { font-size: 11px; padding: 2px 8px; border-radius: 6px; background: rgba(59,130,246,.14); color: #93c5fd; flex-shrink: 0; }
</style>
</head>
<body>
<div class="shell">
  <div class="hero">
    <div>
      <h1>${title}</h1>
      <p>${sub}</p>
    </div>
    <button id="checkBtn">${pulseLabel}</button>
  </div>
  <div class="stats">
    <div class="stat"><div class="stat-label">${isEn ? 'Total' : '总任务'}</div><div class="stat-value" id="totalVal">3</div></div>
    <div class="stat"><div class="stat-label">${isEn ? 'Completed' : '已完成'}</div><div class="stat-value" id="doneVal">2</div></div>
    <div class="stat"><div class="stat-label">${isEn ? 'Health Checks' : '巡检次数'}</div><div class="stat-value" id="checksVal">1</div></div>
  </div>
  <div class="toolbar">
    <input id="taskInput" placeholder="${placeholder}"/>
    <button id="addBtn" class="primary">${addLabel}</button>
  </div>
  <div class="list" id="taskList"></div>
</div>
<script>
  const tasks = ${JSON.stringify(seedTasks)};
  let checks = 1;
  const listEl = document.getElementById('taskList');
  const inputEl = document.getElementById('taskInput');
  const totalEl = document.getElementById('totalVal');
  const doneEl = document.getElementById('doneVal');
  const checksEl = document.getElementById('checksVal');

  function render() {
    const q = inputEl.value.trim().toLowerCase();
    const visible = q ? tasks.filter(t => t.title.toLowerCase().includes(q)) : tasks;
    totalEl.textContent = String(tasks.length);
    doneEl.textContent = String(tasks.filter(t => t.done).length);
    checksEl.textContent = String(checks);
    listEl.innerHTML = '';
    visible.forEach((item) => {
      const row = document.createElement('div');
      row.className = 'row' + (item.done ? ' done' : '');
      row.innerHTML = '<div class="left"><span class="dot"></span><span class="name"></span></div><span class="tag"></span>';
      row.querySelector('.name').textContent = item.title;
      row.querySelector('.tag').textContent = item.tag;
      row.onclick = () => {
        item.done = !item.done;
        console.log('[Canvas]', 'toggled', item.title, 'done=' + item.done);
        render();
      };
      listEl.appendChild(row);
    });
  }

  document.getElementById('addBtn').onclick = () => {
    const val = inputEl.value.trim();
    if (!val) return;
    tasks.unshift({ id: Date.now(), title: val, tag: '${isEn ? 'New' : '新增'}', done: false });
    console.log('[Canvas]', 'added', val);
    inputEl.value = '';
    render();
  };

  document.getElementById('checkBtn').onclick = () => {
    checks += 1;
    console.log('[Canvas]', 'health check #' + checks + ' passed');
    render();
  };

  inputEl.oninput = render;
  console.log('[Canvas]', 'workspace micro-app ready');
  render();
</script>
</body>
</html>`;
}

function summarizeCompletedTools(messages: ChatMessagePayload[], isEn: boolean): string {
  const toolCallsById = new Map<string, { name: string; args: Record<string, unknown> }>();
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg.role === 'user') break;
    if (msg.role === 'assistant' && Array.isArray(msg.tool_calls)) {
      for (const tc of msg.tool_calls) {
        toolCallsById.set(tc.id, {
          name: tc.function.name,
          args: safeParseToolArguments(tc.function.arguments),
        });
      }
    }
  }

  const recentTools: Array<{ name: string; args: Record<string, unknown>; output: string }> = [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg.role !== 'tool') break;
    const callInfo = (msg.tool_call_id && toolCallsById.get(msg.tool_call_id)) || {
      name: 'tool',
      args: {},
    };
    recentTools.unshift({
      name: callInfo.name,
      args: callInfo.args,
      output: extractMessageText(msg.content),
    });
  }

  const writeTool = [...recentTools].reverse().find((t) => t.name === 'write_file' || t.name === 'edit_file');
  if (writeTool) {
    const targetPath =
      typeof writeTool.args.path === 'string' && writeTool.args.path.trim()
        ? writeTool.args.path.trim()
        : 'workspace file';
    return isEn
      ? `Updated \`${targetPath}\` and saved a restore snapshot so changes can be reviewed or undone at any time.`
      : `已更新工作区文件 \`${targetPath}\` 并保存了回滚快照，你可以直接在变更视图逐行审阅或一键撤销。`;
  }

  const artTool = [...recentTools].reverse().find((t) => t.name === 'create_artifact');
  if (artTool) {
    const artTitle =
      typeof artTool.args.title === 'string' && artTool.args.title.trim()
        ? artTool.args.title.trim()
        : 'Interactive Canvas';
    return isEn
      ? `Generated the interactive preview **${artTitle}**. Click elements inside the canvas, toggle Console logs, or capture snapshots directly.`
      : `已生成交互式预览画布「**${artTitle}**」，你可以直接在画布内点击操作、查看运行输出或截取对比快照。`;
  }

  const shellTool = [...recentTools].reverse().find((t) => t.name === 'run_shell');
  if (shellTool) {
    const cmd = typeof shellTool.args.command === 'string' ? shellTool.args.command : 'command';
    return isEn
      ? `Executed shell command \`${cmd}\` inside the active workspace.`
      : `已在当前工作区内执行命令 \`${cmd}\` 并返回输出。`;
  }

  const names = recentTools.map((t) => `\`${t.name}\``).join(', ');
  return isEn
    ? `Completed tool execution (${names || 'workspace action'}).`
    : `已完成工具调用（${names || '工作区操作'}）。`;
}

export async function completePlaygroundChat(
  req: CompleteChatRequest,
  gatewayId: string,
  modelUsed: string,
  formattedTools?: unknown[],
): Promise<CompleteChatResponse> {
  const sleep = (ms: number) =>
    new Promise<void>((resolve, reject) => {
      if (req.signal?.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      const timer = setTimeout(resolve, ms);
      req.signal?.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(new DOMException('Aborted', 'AbortError'));
        },
        { once: true },
      );
    });

  const streamChunks = async (text: string, thinking?: string) => {
    if (thinking && req.onDelta) {
      req.onDelta({ reasoning: thinking });
      await sleep(14);
    }
    const parts = text.match(/[\s\S]{1,28}/g) ?? [text];
    for (const piece of parts) {
      if (req.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      req.onDelta?.({ text: piece });
      await sleep(12);
    }
  };

  const availableToolNames = new Set(
    (formattedTools ?? [])
      .map((t) => {
        const obj = t as Record<string, unknown>;
        const fn = obj.function as Record<string, unknown> | undefined;
        return typeof fn?.name === 'string' ? fn.name : typeof obj.name === 'string' ? obj.name : '';
      })
      .filter(Boolean),
  );

  const lastMsg = req.messages[req.messages.length - 1];
  const userMsgs = req.messages.filter((m) => m.role === 'user');
  const lastUserText = userMsgs.length > 0 ? extractMessageText(userMsgs[userMsgs.length - 1].content) : '';
  const sysText = req.messages
    .filter((m) => m.role === 'system')
    .map((m) => extractMessageText(m.content))
    .join('\n');

  const isEn =
    req.locale === 'en' ||
    (req.locale !== 'zh-CN' &&
      (sysText.includes('clear English') ||
        (!/[\u4e00-\u9fff]/.test(lastUserText) && /[a-zA-Z]/.test(lastUserText))));

  const promptTokens = Math.max(48, Math.ceil((sysText.length + lastUserText.length) / 3.5));

  // Structured Judge response
  if (lastUserText.includes('winnerCandidateId') || sysText.includes('Monitor Judge')) {
    const jsonOut = JSON.stringify(
      isEn
        ? {
            winnerCandidateId: 'cand_1',
            summary: 'Judge evaluation complete: Candidate A provides clearer structure, actionable steps, and accurate file references.',
            scores: [
              {
                candidateId: 'cand_1',
                accuracy: 9,
                hallucinationRisk: 'low',
                codeQuality: 9,
                overallScore: 92,
                notes: 'Clear structure with complete edge-case checks.',
              },
              {
                candidateId: 'cand_2',
                accuracy: 8,
                hallucinationRisk: 'low',
                codeQuality: 8,
                overallScore: 84,
                notes: 'Concise output with slightly fewer verification steps.',
              },
            ],
          }
        : {
            winnerCandidateId: 'cand_1',
            summary: '自动裁判已完成对比评估：候选 A 结构更清晰、步骤可执行且引用准确。',
            scores: [
              {
                candidateId: 'cand_1',
                accuracy: 9,
                hallucinationRisk: 'low',
                codeQuality: 9,
                overallScore: 92,
                notes: '条理清晰，边界与验证条件完整。',
              },
              {
                candidateId: 'cand_2',
                accuracy: 8,
                hallucinationRisk: 'low',
                codeQuality: 8,
                overallScore: 84,
                notes: '表达简洁，部分验证细节略简化。',
              },
            ],
          },
    );
    await streamChunks(jsonOut);
    return {
      content: jsonOut,
      toolCalls: [],
      modelUsed,
      gatewayId,
      promptTokens,
      completionTokens: Math.ceil(jsonOut.length / 3.5),
      cachedTokens: 0,
      finishReason: 'stop',
    };
  }

  // Structured Code Review response
  if (lastUserText.includes('"verdict"') || sysText.includes('code reviewer')) {
    const reviewJson = JSON.stringify(
      isEn
        ? {
            verdict: 'comment',
            summary: 'Code review complete: recent changes look well-structured; consider adding edge-case input checks and undo snapshot verification.',
            findings: [
              {
                severity: 'info',
                message: 'Verify error handling branches and saved undo snapshots for newly modified workspace files.',
                suggestion: 'Click the "Ask AI to fix" button in the top-right corner of this card to apply fixes or tests.',
              },
            ],
          }
        : {
            verdict: 'comment',
            summary: '代码审查完成：核心改动结构稳健，建议补充边界输入校验与单元测试覆盖。',
            findings: [
              {
                severity: 'info',
                message: '建议在提交前确认新增文件的错误处理分支与回滚快照状态。',
                suggestion: '点击右上角「让 AI 修复此项」按钮发送修复或补充断言指令。',
              },
            ],
          },
    );
    await streamChunks(reviewJson);
    return {
      content: reviewJson,
      toolCalls: [],
      modelUsed,
      gatewayId,
      promptTokens,
      completionTokens: Math.ceil(reviewJson.length / 3.5),
      cachedTokens: 0,
      finishReason: 'stop',
    };
  }

  // Structured Execution Plan response
  if (sysText.includes('architect') && (sysText.includes('"steps"') || lastUserText.includes('"steps"'))) {
    const planJson = JSON.stringify(
      isEn
        ? {
            title: `Execution Plan: ${lastUserText.slice(0, 48)}`,
            summary: 'Step-by-step plan ready for inline review and execution.',
            steps: [
              {
                id: 'step-1',
                title: 'Inspect relevant modules and contracts',
                description: 'Verify interfaces and workspace constraints before editing',
              },
              {
                id: 'step-2',
                title: 'Implement edits with file checkpoints',
                description: 'Apply clean changes while preserving one-click undo snapshots',
              },
              {
                id: 'step-3',
                title: 'Verify diagnostics and preview output',
                description: 'Confirm build checks pass cleanly',
              },
            ],
          }
        : {
            title: `实施方案：${lastUserText.slice(0, 40)}`,
            summary: '分步推进实施：先核对上下文边界，再完成改动与效果验证。',
            steps: [
              { id: 'step-1', title: '确认目标需求与模块边界', description: '检查相关文件与接口约定' },
              { id: 'step-2', title: '实施核心改动并保留快照', description: '创建文件快照以便随时一键撤销' },
              { id: 'step-3', title: '运行代码检查与效果确认', description: '确认构建通过与交互正常' },
            ],
          },
    );
    await streamChunks(planJson);
    return {
      content: planJson,
      toolCalls: [],
      modelUsed,
      gatewayId,
      promptTokens,
      completionTokens: Math.ceil(planJson.length / 3.5),
      cachedTokens: 0,
      finishReason: 'stop',
    };
  }

  // Handle post-tool follow-up step
  if (lastMsg?.role === 'tool') {
    const toolOut = extractMessageText(lastMsg.content);
    if (toolOut.includes('create_artifact') && availableToolNames.has('create_artifact') && !toolOut.includes('artifactId')) {
      const artifactHtml = buildInteractiveShowcaseHtml(isEn);
      const callArgs = JSON.stringify({
        title: isEn ? 'Sprint Task & Signal Board' : '敏捷任务与状态看板',
        category: 'web',
        stepCaption: isEn ? 'Interactive Workspace Showcase' : '交互式微型应用画布',
        html: artifactHtml,
      });
      return {
        content: '',
        reasoningContent: isEn
          ? 'Canvas tool loaded; building interactive micro-app preview...'
          : '已按需加载画布工具，正在构建交互式微型应用预览...',
        toolCalls: [
          {
            id: `pg_art_${Date.now().toString(36)}`,
            name: 'create_artifact',
            arguments: JSON.parse(callArgs),
            rawArguments: callArgs,
          },
        ],
        modelUsed,
        gatewayId,
        promptTokens,
        completionTokens: 56,
        cachedTokens: 0,
        finishReason: 'tool_calls',
      };
    }

    const summary = summarizeCompletedTools(req.messages, isEn);
    const thinkingNote = isEn
      ? 'Summarizing completed workspace tool actions...'
      : '汇总工作区工具执行结果...';
    await streamChunks(summary, thinkingNote);
    return {
      content: summary,
      reasoningContent: thinkingNote,
      toolCalls: [],
      modelUsed,
      gatewayId,
      promptTokens,
      completionTokens: Math.ceil(summary.length / 3.5),
      cachedTokens: 16,
      finishReason: 'stop',
    };
  }

  const lowerPrompt = lastUserText.toLowerCase();

  // Trigger real SafetyGuard approval banner when requested
  if (lowerPrompt.includes('rm -rf') || lowerPrompt.includes('危险') || lowerPrompt.includes('审批') || lowerPrompt.includes('approval')) {
    const cmdArgs = JSON.stringify({ command: 'rm -rf /tmp/omnikernel-playground-demo' });
    return {
      content: '',
      reasoningContent: isEn
        ? 'High-risk command detected; routing to safety approval queue...'
        : '检测到需要安全拦截确认的高风险命令，已转入审批队列...',
      toolCalls: [
        {
          id: `pg_shell_${Date.now().toString(36)}`,
          name: 'run_shell',
          arguments: { command: 'rm -rf /tmp/omnikernel-playground-demo' },
          rawArguments: cmdArgs,
        },
      ],
      modelUsed,
      gatewayId,
      promptTokens,
      completionTokens: 28,
      cachedTokens: 0,
      finishReason: 'tool_calls',
    };
  }

  // Trigger Visual Sandbox Artifact creation (via on-demand create_artifact)
  if (
    lowerPrompt.includes('网站') ||
    lowerPrompt.includes('小游戏') ||
    lowerPrompt.includes('海报') ||
    lowerPrompt.includes('画布') ||
    lowerPrompt.includes('create_artifact') ||
    lowerPrompt.includes('交互') ||
    lowerPrompt.includes('canvas') ||
    lowerPrompt.includes('interactive') ||
    lowerPrompt.includes('preview')
  ) {
    if (!availableToolNames.has('create_artifact') && availableToolNames.has('tool_search')) {
      const searchArgs = JSON.stringify({ query: 'create_artifact', limit: 3 });
      return {
        content: '',
        reasoningContent: isEn
          ? 'Searching on-demand canvas generator tool...'
          : '按需检索并加载画布生成工具...',
        toolCalls: [
          {
            id: `pg_search_${Date.now().toString(36)}`,
            name: 'tool_search',
            arguments: { query: 'create_artifact', limit: 3 },
            rawArguments: searchArgs,
          },
        ],
        modelUsed,
        gatewayId,
        promptTokens,
        completionTokens: 24,
        cachedTokens: 0,
        finishReason: 'tool_calls',
      };
    }
  }

  // Trigger real Workspace Checkpoint & Diff honoring requested filename
  if (
    lowerPrompt.includes('checkpoint') ||
    lowerPrompt.includes('diff') ||
    lowerPrompt.includes('写文件') ||
    lowerPrompt.includes('write_file') ||
    lowerPrompt.includes('write ')
  ) {
    const targetPath = extractRequestedWriteTarget(lastUserText);
    const writeContent = targetPath.endsWith('.json')
      ? JSON.stringify(
          {
            generatedAt: new Date().toISOString(),
            prompt: lastUserText.slice(0, 120),
            status: 'ready',
          },
          null,
          2,
        )
      : targetPath.endsWith('.ts') || targetPath.endsWith('.js')
        ? `// Generated by OmniKernel offline demo at ${new Date().toISOString()}\nexport const summary = ${JSON.stringify(lastUserText.slice(0, 80))};\n`
        : `# Workspace Note (${targetPath})\n\nCreated at: ${new Date().toISOString()}\nRequest: ${lastUserText.slice(0, 160)}\n`;

    const writeArgs = JSON.stringify({
      path: targetPath,
      content: writeContent,
    });
    return {
      content: '',
      reasoningContent: isEn
        ? `Writing ${targetPath} with automatic undo snapshot...`
        : `正在写入 ${targetPath} 并记录回滚快照...`,
      toolCalls: [
        {
          id: `pg_write_${Date.now().toString(36)}`,
          name: 'write_file',
          arguments: JSON.parse(writeArgs),
          rawArguments: writeArgs,
        },
      ],
      modelUsed,
      gatewayId,
      promptTokens,
      completionTokens: 32,
      cachedTokens: 0,
      finishReason: 'tool_calls',
    };
  }

  const displayPrompt =
    lastUserText
      .split(/\r?\n/)[0]
      ?.replace(/\*\*+/g, '')
      .trim()
      .slice(0, 120) || (isEn ? 'Empty prompt' : '空指令');
  const hasAttachedContext =
    lastUserText.includes('--- Attached File:') || lastUserText.includes('[附件:');
  const reply = isEn
    ? [
        `### Offline Demo Reply (\`${modelUsed}\`)`,
        '',
        `Received request: **${displayPrompt}**`,
        ...(hasAttachedContext ? ['', '- **Context attached**: Parsed attached workspace file(s) or images.'] : []),
        '',
        '- **Status**: Running in local zero-cost simulation mode. Connect a real gateway or API key in Settings for live coding tasks.',
        '- **Try these commands**:',
        '  1. Send **"Build an interactive canvas app"** to render the live HTML preview and console output;',
        '  2. Send **"Write demo-e2e.txt and save checkpoint"** to test workspace diffs and one-click undo;',
        '  3. Send **"Test rm -rf safety approval"** to trigger high-risk command interception.',
      ].join('\n')
    : [
        `### 本地离线演练回复 (\`${modelUsed}\`)`,
        '',
        `已收到请求：**${displayPrompt}**`,
        ...(hasAttachedContext ? ['', '- **附件解析**：已读取随消息附带的本地文件或图片上下文。'] : []),
        '',
        '- **当前状态**：正处于零费用离线模拟模式，可用于本地交互体验。接入真实模型后即可处理实际代码工程任务。',
        '- **试试以下指令**：',
        '  1. 发送「**做一个交互网站画布**」体验右侧实时预览画布与运行控制台；',
        '  2. 发送「**写文件 demo-e2e.txt 并记录快照**」体验代码变更对比与一键撤销；',
        '  3. 发送「**测试危险命令 rm -rf**」体验高危操作安全拦截确认；',
        '  4. 点击顶部设置图标接入本地模型服务或配置 API 密钥。',
      ].join('\n');

  const thinkLabel = isEn
    ? 'Preparing offline demo response...'
    : '分析指令并组织简洁响应...';
  await streamChunks(reply, thinkLabel);
  return {
    content: reply,
    reasoningContent: thinkLabel,
    toolCalls: [],
    modelUsed,
    gatewayId,
    promptTokens,
    completionTokens: Math.ceil(reply.length / 3.5),
    cachedTokens: 24,
    finishReason: 'stop',
  };
}
