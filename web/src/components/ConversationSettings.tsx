import { useState } from 'react';
import { RotateCcw } from 'lucide-react';
import type { SendKey, ConversationPreferences, ModelRoutingConfig, PermissionMode } from '../../../src/types';
import { availableEfforts, defaultConversation, effortLevels, preferenceLimits } from '../../../src/conversation-preferences';
import { api } from '../lib/api';
import { useKeyPasteGuard } from '../hooks/useKeyPasteGuard';
import { useI18n } from '../lib/i18n';
import { effortLabel } from './SessionControls';
import { Choice, SettingRow, Toggle, useText } from './SettingRow';

export function FollowupSetting({ prefs, onChange }: {
  prefs: ConversationPreferences; onChange: (value: ConversationPreferences) => void; sendKey?: SendKey;
}) {
  const l = useText();
  const title = l('后续消息处理方式','Follow-up behavior');
  return <SettingRow title={title}>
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
    <SettingRow title={l('检查工具','Check tools')}>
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
  const hasCustomTone = (['warmth', 'enthusiasm', 'emoji', 'visualAnswers', 'headings'] as const)
    .some((k) => (prefs[k] ?? 'default') !== 'default');
  const limit = (key: 'maxOutputTokens' | 'compactAtTokens' | 'swarmConcurrency' | 'swarmTurns', title: string) => {
    const [min, max] = preferenceLimits[key];
    return <SettingRow title={title} help={`${min}–${max}`}>
      <input data-pref={key} type="number" aria-label={title} required min={min} max={max}
        value={prefs[key] || ''} onChange={e => update({ [key]: Number(e.target.value) })} />
    </SettingRow>;
  };
  const toggle = (key: 'instructionsEnabled' | 'memoryTools' | 'reviewAgentChanges' | 'sideQuestionContext', title: string, help?: string) =>
    <SettingRow title={title} help={help}>
      <Toggle title={title} pref={key} checked={prefs[key]} change={v => update({ [key]: v })} />
    </SettingRow>;
  const degree = (key: 'warmth'|'enthusiasm'|'emoji'|'headings'|'visualAnswers'|'verbosity', title: string) =>
    <SettingRow title={title}>
      <Choice title={title} pref={key} value={prefs[key] ?? 'default'} onChange={v => update({ [key]: v })}
        options={[['less',l('较少','Less')],['default',l('默认','Default')],['more',l('较多','More')]]}/>
    </SettingRow>;
  const reasoning = (key: 'reasoningEffort'|'plannerEffort'|'executorEffort', title: string, id: string) => {
    const shortId = id.split('/').at(-1) ?? '';
    const levels = availableEfforts(shortId);
    const all: [string,string][] = [['default', effortLabel('default', en)], ...effortLevels.map(k => [k, effortLabel(k, en)] as [string,string])];
    if (key !== 'reasoningEffort') all.unshift(['inherit',l('跟随聊天设置','Follow chat setting')]);
    const level = prefs[key] ?? 'inherit';
    const unsupported = level !== 'inherit' && level !== 'default' && !levels.includes(level);
    return <SettingRow title={title} help={unsupported
      ? l('当前模型不支持该档位','Unsupported by current model')
      : <span title={id || undefined}>{shortId || l('未配置模型','No model')}</span>}>
      <Choice title={title} pref={key} value={level} options={all} onChange={v => update({ [key]: v })}/>
    </SettingRow>;
  };
  return <section data-settings-panel="conversation" className="setting-groups">
    <div>
      <h3>{l('记忆','Memory')}</h3>
      {toggle('memoryTools',l('启用记忆','Enable memory'),l('关闭不删已存记忆','Turning off keeps saved memories'))}
      <SettingRow title={l('资料空间搜索','Workspace search')} help={l('关闭不删本地索引','Turning off keeps local index')}>
        <Toggle title={l('资料空间搜索','Workspace search')} checked={localAccess} change={changeLocal} testId="allow-local-search"/>
      </SettingRow>
      <SettingRow title={l('记忆摘要','Memory summary')}>
        <button type="button" className="desk-button" onClick={manage}>{l('管理','Manage')}</button>
      </SettingRow>
      <details>
        <summary className="cursor-pointer font-medium">{l('更多选项','More options')}</summary>
        <div>
          {toggle('sideQuestionContext',l('临时提问引用上下文','Include context in /btw'))}
        </div>
      </details>
    </div>
    <div>
      <h3>{l('回复方式','Responses')}</h3>
      <SettingRow title={l('基础风格和语气','Base style and tone')}>
        <Choice title={l('基础风格和语气','Base style and tone')} pref="style" value={prefs.style}
          onChange={v => update({ style: v as ConversationPreferences['style'] })}
          options={[['default',l('默认','Default')],['concise',l('简洁','Concise')],['stepByStep',l('分步讲解','Step by step')],['technical',l('专业','Technical')]]}/>
      </SettingRow>
      <details open={hasCustomTone || undefined}>
        <summary className="cursor-pointer font-medium">{l('风格微调','Tone details')}</summary>
        <div>
          {degree('warmth',l('亲切程度','Warmth'))}
          {degree('enthusiasm',l('热情程度','Enthusiasm'))}
          {degree('emoji',l('表情符号','Emoji'))}
          {degree('visualAnswers',l('可视化回答','Visual answers'))}
          {degree('headings',l('标题和列表','Headings and lists'))}
        </div>
      </details>
    </div>
    <div>
      <h3>{l('自定义指令','Custom instructions')}</h3>
      {toggle('instructionsEnabled',l('启用自定义指令','Enable custom instructions'))}
      <SettingRow title={l('所有普通聊天','Regular chats')} stack
        help={l('随普通聊天发送给外部模型，勿填密钥。','Sent to models in regular chats; do not enter secrets.')}>
        <textarea rows={4} aria-label={l('自定义指令','Custom instructions')} data-pref="instructions" maxLength={preferenceLimits.instructions}
          placeholder={l('输入自定义指令','Custom instructions')}
          value={prefs.instructions} onPaste={keyPaste.prevent}
          onChange={e => { keyPaste.clear(); update({ instructions: e.target.value }); }} />
        <small>{prefs.instructions.length} / {preferenceLimits.instructions}</small>
        {keyPaste.notice && <span role="alert" data-testid="key-paste-warning">{keyPaste.notice}</span>}
      </SettingRow>
    </div>
    <div data-section="configuration">
      {configurationHeading}
      <SettingRow title={l('配置范围','Configuration scope')} stack>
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
        l('修改文件或执行命令前询问；关闭后高危操作仍需批准。','Ask before edits or commands; high-risk actions always require approval.'))}
      <SettingRow title={l('沙盒设置','Sandbox settings')}
        help={l('无操作系统级沙盒，仅受权限审批约束。','Approval-gated only; no OS sandboxing.')}>
        <button data-testid="configure-permissions" className="desk-button" type="button" onClick={openPermissions}>
          {permission === 'readonly' ? l('只读','Read only') : permission === 'auto' ? l('自动','Auto') : l('工作区','Workspace')}
        </button>
      </SettingRow>
      <SettingRow title={l('网页搜索','Web search')}>
        <button data-testid="configure-search" className="desk-button" type="button" onClick={openSearch}>
          {webSource === 'none' ? l('选择搜索源','Choose source') : webSource === 'mcp' ? 'MCP' : 'SearXNG'}
        </button>
        <Toggle title={l('允许网页搜索','Allow web search')} checked={webAccess} change={changeWeb} testId="allow-web-search"/>
      </SettingRow>
      <FollowupSetting {...{ prefs, onChange, sendKey }} />
      {degree('verbosity',l('输出详细程度','Output verbosity'))}
      <SettingRow title={l('推理摘要','Reasoning summary')}>
        <Choice title={l('推理摘要','Reasoning summary')} pref="reasoningSummary" value={prefs.reasoningSummary ?? 'off'}
          options={[['off',l('关闭','Off')],['auto',l('自动','Auto')]]}
          onChange={value => update({ reasoningSummary: value === 'auto' ? 'auto' : 'off' })} />
      </SettingRow>
      {reasoning('reasoningEffort',l('推理强度','Reasoning effort'),model)}
      {reasoning('plannerEffort',l('规划模型推理强度','Planner effort'),routing.planner.modelId || model)}
      {reasoning('executorEffort',l('执行模型推理强度','Executor effort'),routing.executor.modelId || model)}
      {limit('maxOutputTokens',l('单次输出上限','Output token limit'))}
      {limit('compactAtTokens',l('自动压缩阈值','Compact threshold'))}
    </div>
    <details>
      <summary className="cursor-pointer font-medium">{l('并行任务 · /swarm','Parallel tasks · /swarm')}</summary>
      <div>
        {limit('swarmConcurrency',l('同时运行的子智能体数','Concurrent agents'))}
        {limit('swarmTurns',l('每个子智能体的模型调用上限','Model calls per agent'))}
      </div>
    </details>
    <WorkspaceTools />
    <button type="button" className="desk-button" data-testid="reset-conversation" onClick={() => onChange({ ...defaultConversation })}>
      <RotateCcw size={14} />{l('恢复默认','Reset defaults')}
    </button>
  </section>;
}
