import { useState } from 'react';
import { RotateCcw } from 'lucide-react';
import type { SendKey, ConversationPreferences, ModelRoutingConfig, PermissionMode } from '../../../src/types';
import { availableEfforts, defaultConversation, effortLevels, preferenceLimits } from '../../../src/conversation-preferences';
import { api } from '../lib/api';
import { useKeyPasteGuard } from '../hooks/useKeyPasteGuard';
import { useI18n } from '../lib/i18n';
import { effortLabel } from './SessionControls';
import { Choice, SettingRow, Toggle, useText } from './SettingRow';

export function FollowupSetting({ prefs, onChange, sendKey }: {
  prefs: ConversationPreferences; onChange: (value: ConversationPreferences) => void; sendKey: SendKey;
}) {
  const l = useText();
  const title = l('后续消息处理方式','Follow-up behavior');
  return <SettingRow title={title} help={sendKey === 'multiline'
    ? l('按 Alt+Enter 临时切换处理方式。单行时也可以用 Ctrl/⌘+Enter。','Alt+Enter inverts the action. Ctrl/⌘+Enter also inverts it on a single line.')
    : sendKey === 'modified-enter'
    ? l('运行时按 Alt+Enter 临时切换处理方式。','Press Alt+Enter to do the opposite while running.')
    : l('运行时按 Ctrl/⌘+Enter 临时切换处理方式。带附件或停用记忆的消息会排队。','Press Ctrl/⌘+Enter for the opposite action. Attachments and memory-free messages are queued.')}>
    <Choice title={title} value={prefs.busySendMode} pref="busySendMode"
      options={[['inject',l('引导当前运行','Steer current task')],['queue',l('加入队列','Queue')]]}
      onChange={v => onChange({ ...prefs, busySendMode: v === 'queue' ? 'queue' : 'inject' })} />
  </SettingRow>;
}

function WorkspaceTools() {
  const l = useText();
  const [report, setReport] = useState<Awaited<ReturnType<typeof api.checkWorkspaceTools>>>();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const yes = l('可用','Available');
  const no = l('未检测到','Not detected');
  return <div>
    <h3>{l('工作空间工具','Workspace tools')}</h3>
    <SettingRow title={l('检查工具','Check tools')} help={l('检查正在运行的 Node.js、数据库和终端组件，不下载软件。','Check the running Node.js, database and terminal components. No downloads.')}>
      <button type="button" className="desk-button" data-testid="check-workspace-tools" disabled={checking} onClick={async () => {
        setError(''); setChecking(true); setReport(undefined);
        try { setReport(await api.checkWorkspaceTools()); }
        catch (err) { setError((err as Error).message); }
        finally { setChecking(false); }
      }}>{checking ? l('正在检查…','Checking…') : l('检查工具','Check tools')}</button>
    </SettingRow>
    {report && <div data-testid="workspace-tool-results">
      <SettingRow title="Node.js"><span>{report.node} · {report.platform} · {report.arch}</span></SettingRow>
      <SettingRow title="SQLite"><span>{report.sqlite}</span></SettingRow>
      <SettingRow title={l('终端后端','Terminal backend')}><span>{report.terminal.preferredBackend}</span></SettingRow>
      <SettingRow title={l('Rust 终端助手','Rust terminal helper')}><span>{report.terminal.rustPortablePtyAvailable ? yes : no}</span></SettingRow>
      {report.platform !== 'win32' && <SettingRow title={l('Python 终端助手','Python terminal helper')}><span>{report.terminal.pythonPtyHelperAvailable ? yes : no}</span></SettingRow>}
    </div>}
    {error && <p role="alert">{error}</p>}
  </div>;
}

export function ConversationSettings({ prefs, model, onChange, blockKeyPaste, configurationHeading, routing, sendKey, manage,
  localAccess, changeLocal, webAccess, changeWeb, openSearch, webSource, permission, openPermissions }: {
  localAccess: boolean; webAccess: boolean; webSource: string; permission: PermissionMode;
  changeLocal: (enabled: boolean) => void; changeWeb: (enabled: boolean) => void;
  openSearch: () => void; openPermissions: () => void;
  blockKeyPaste: boolean; prefs: ConversationPreferences; model: string; configurationHeading: React.ReactNode; sendKey: SendKey;
  routing: ModelRoutingConfig; onChange: (next: ConversationPreferences) => void; manage: () => void;
}) {
  const en = useI18n().locale === 'en';
  const keyPaste = useKeyPasteGuard(blockKeyPaste);
  const l = useText();
  const update = (delta: Partial<ConversationPreferences>) => onChange({ ...prefs, ...delta });
  const [showConfig, setShowConfig] = useState(false);
  const limit = (key: 'maxOutputTokens' | 'compactAtTokens' | 'swarmConcurrency' | 'swarmTurns', title: string, help: string) => {
    const [min, max] = preferenceLimits[key];
    return <SettingRow title={title} help={help + ' · ' + min + '–' + max}>
      <input data-pref={key} type="number" aria-label={title} required min={min} max={max}
        value={prefs[key] || ''} onChange={e => update({ [key]: Number(e.target.value) })} />
    </SettingRow>;
  };
  const toggle = (key: 'instructionsEnabled' | 'memoryTools' | 'reviewAgentChanges' | 'sideQuestionContext', title: string, help: string) =>
    <SettingRow title={title} help={help}>
      <Toggle title={title} pref={key} checked={prefs[key]} change={v => update({ [key]: v })} />
    </SettingRow>;
  const degree = (key: 'warmth'|'enthusiasm'|'emoji'|'headings'|'visualAnswers'|'verbosity', title: string) =>
    <SettingRow title={title}>
      <Choice title={title} pref={key} value={prefs[key] ?? 'default'} onChange={v => update({ [key]: v })}
        options={[['less',l('较少','Less')],['default',l('默认','Default')],['more',l('较多','More')]]}/>
    </SettingRow>;
  const reasoning = (key: 'reasoningEffort'|'plannerEffort'|'executorEffort', title: string, id: string) => {
    const levels = availableEfforts(id.split('/').at(-1) ?? '');
    const all: [string,string][] = [['default', effortLabel('default', en)], ...effortLevels.map(k => [k, effortLabel(k, en)] as [string,string])];
    if (key !== 'reasoningEffort') all.unshift(['inherit',l('跟随聊天设置','Follow chat setting')]);
    const level = prefs[key] ?? 'inherit';
    return <SettingRow title={title} help={level !== 'inherit' && level !== 'default' && !levels.includes(level)
      ? l('此模型不支持该档位，请求会省略强度。','This level will be omitted for the current model.')
      : id || l('未配置模型','No model configured')}>
      <Choice title={title} pref={key} value={level} options={all} onChange={v => update({ [key]: v })}/>
    </SettingRow>;
  };
  return <section data-settings-panel="conversation" className="setting-groups">
    <div>
      <h3>{l('记忆','Memory')}</h3>
      {toggle('memoryTools',l('启用记忆','Enable memory'),
        l('允许使用项目记忆和长期记忆工具。关闭后仍可手动管理已保存的内容。','Use project and long-term memory tools. Saved memories remain manageable when turned off.'))}
      <SettingRow title={l('资料空间搜索','Workspace search')}
        help={l('允许助手检索本机已建立索引的项目资料。关闭不会删除索引。','Let the assistant search locally indexed project material. Turning off keeps the index.')}>
        <Toggle title={l('资料空间搜索','Workspace search')} checked={localAccess} change={changeLocal} testId="allow-local-search"/>
      </SettingRow>
      <SettingRow title={l('记忆摘要','Memory summary')} help={l('查看或删除当前项目中保存的记忆。','Review and forget memories in the current project.')}>
        <button type="button" className="desk-button" onClick={manage}>{l('管理','Manage')}</button>
      </SettingRow>
      {toggle('sideQuestionContext',l('临时提问时引用最近的消息（/btw）','Use recent branch text in /btw'),
        l('开启时最多引用 12 条消息。临时提问不写入聊天记录，模型调用仍计费。','Includes up to 12 messages. Side questions are billed and excluded from history.'))}
    </div>
    <div>
      <h3>{l('回复方式','Responses')}</h3>
      <SettingRow title={l('基础风格和语气','Base style and tone')} help={l('作为偏好发送给模型，效果取决于模型。','Sent as instructions. Results vary by model.')}>
        <Choice title={l('基础风格和语气','Base style and tone')} pref="style" value={prefs.style}
          onChange={v => update({ style: v as ConversationPreferences['style'] })}
          options={[['default',l('默认','Default')],['concise',l('简洁','Concise')],['stepByStep',l('分步讲解','Step by step')],['technical',l('专业','Technical')]]}/>
      </SettingRow>
      {degree('warmth',l('亲切程度','Warmth'))}
      {degree('enthusiasm',l('热情程度','Enthusiasm'))}
      {degree('emoji',l('表情符号','Emoji'))}
      {degree('visualAnswers',l('可视化回答','Visual answers'))}
      {degree('headings',l('标题和列表','Headings and lists'))}
    </div>
    <div>
      <h3>{l('自定义指令','Custom instructions')}</h3>
      {toggle('instructionsEnabled',l('启用自定义指令','Enable custom instructions'),
        l('关闭后保留文字，后续请求不再附带。','Turn off to keep the text without sending it.'))}
      <SettingRow title={l('所有普通聊天','Regular chats')} stack
        help={l('不要填写密码或密钥。主播模式、临时聊天、临时提问和自动任务不附带个人指令。','Keep secrets out. Omitted in broadcast mode, temporary chats, side questions and automation.')}>
        <textarea rows={4} aria-label={l('自定义指令','Custom instructions')} data-pref="instructions" maxLength={preferenceLimits.instructions}
          placeholder={l('例如，先给结论，再列出关键步骤。','For instance, start with the answer, then list the main steps.')}
          value={prefs.instructions} onPaste={keyPaste.prevent}
          onChange={e => { keyPaste.clear(); update({ instructions: e.target.value }); }} />
        <small>{prefs.instructions.length} / {preferenceLimits.instructions}</small>
        {keyPaste.notice && <span role="alert" data-testid="key-paste-warning">{keyPaste.notice}</span>}
      </SettingRow>
    </div>
    <div data-section="configuration">
      {configurationHeading}
      <h3>{l('智能体默认设置','Agent defaults')}</h3>
      <SettingRow title={l('配置范围','Configuration scope')} stack
        help={l('本机所有项目共用。单条聊天可覆盖模型、推理强度和权限。预览仅列出当前草稿中的任务参数。','Shared on this device. Individual chats can override model, effort or permissions. Preview shows task settings from this draft only.')}>
        <button type="button" className="desk-button" data-config-toggle="" onClick={() => setShowConfig(v => !v)}>
          {showConfig ? l('收起配置','Hide configuration') : l('查看配置','View configuration')}
        </button>
        {showConfig && <pre data-testid="config-preview">{JSON.stringify({
          modelRouting: routing, speed: prefs.speed, persistent: !!prefs.persistent, reasoningEffort: prefs.reasoningEffort, plannerEffort: prefs.plannerEffort,
          executorEffort: prefs.executorEffort, maxOutputTokens: prefs.maxOutputTokens, compactAtTokens: prefs.compactAtTokens,
          reviewAgentChanges: prefs.reviewAgentChanges, memoryTools: prefs.memoryTools, verbosity: prefs.verbosity, reasoningSummary: prefs.reasoningSummary,
        }, null, 2)}</pre>}
      </SettingRow>
      {toggle('reviewAgentChanges',l('批准策略','Approval policy'),
        l('开启后，修改文件或执行命令前逐次询问。关闭后仍需确认高风险操作。','Ask before each write, edit or command. High-risk actions still require approval when off.'))}
      <SettingRow title={l('沙盒设置','Sandbox settings')}
        help={l('修改新聊天的工作区权限。命令执行受审批策略约束，不提供操作系统级隔离。','Change workspace permissions for new chats. Commands use approval rules without OS sandboxing.')}>
        <button data-testid="configure-permissions" className="desk-button" type="button" onClick={openPermissions}>
          {permission === 'readonly' ? l('只读','Read only') : permission === 'auto' ? l('自动','Auto') : l('工作区','Workspace')}
        </button>
      </SettingRow>
      <SettingRow title={l('网页搜索','Web search')}
        help={l('允许助手查找网页。搜索需要配置搜索源，网址读取也受此开关控制。','Allow web search and page retrieval. Search requires a configured provider.')}>
        <button data-testid="configure-search" className="desk-button" type="button" onClick={openSearch}>
          {webSource === 'none' ? l('选择搜索源','Choose source') : webSource === 'mcp' ? 'MCP' : 'SearXNG'}
        </button>
        <Toggle title={l('允许网页搜索','Allow web search')} checked={webAccess} change={changeWeb} testId="allow-web-search"/>
      </SettingRow>
      <FollowupSetting {...{ prefs, onChange, sendKey }} />
      {degree('verbosity',l('输出详细程度','Output verbosity'))}
      <SettingRow title={l('推理摘要','Reasoning summary')}
        help={l('仅向兼容的 Responses 推理模型请求摘要。主播模式或关闭“显示思考摘要”时不请求。','Request summaries from supported Responses models. Disabled during broadcasts or when summaries are hidden.')}>
        <Choice title={l('推理摘要','Reasoning summary')} pref="reasoningSummary" value={prefs.reasoningSummary ?? 'off'}
          options={[['off',l('关闭','Off')],['auto',l('自动','Auto')]]}
          onChange={value => update({ reasoningSummary: value === 'auto' ? 'auto' : 'off' })} />
      </SettingRow>
      {reasoning('reasoningEffort',l('推理强度','Reasoning effort'),model)}
      {reasoning('plannerEffort',l('规划模型推理强度','Planner effort'),routing.planner.modelId || model)}
      {reasoning('executorEffort',l('执行模型推理强度','Executor effort'),routing.executor.modelId || model)}
      {limit('maxOutputTokens',l('单次输出上限（Token）','Output token limit'),l('包括推理，按较低的限制执行','Includes reasoning, lower step limits apply'))}
      {limit('compactAtTokens',l('自动压缩阈值（Token）','Compact at (tokens)'),l('按文字估算，保留原始记录','Estimated, original history is kept'))}
    </div>
    <div>
      <h3>{l('并行任务（只读）','Parallel tasks (read only)')} · /swarm</h3>
      {limit('swarmConcurrency',l('同时运行的子智能体数','Concurrent agents'),l('1 表示依次执行','1 runs serially'))}
      {limit('swarmTurns',l('每个子智能体的模型调用上限','Model calls per agent'),l('仅影响新任务','New tasks only'))}
    </div>
    <WorkspaceTools />
    <button type="button" className="desk-button" data-testid="reset-conversation" onClick={() => onChange({ ...defaultConversation })}>
      <RotateCcw size={14} />{l('恢复个性化和智能体默认值','Reset personalization and agent defaults')}
    </button>
  </section>;
}
