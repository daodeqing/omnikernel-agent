import React from 'react';
import { RotateCcw } from 'lucide-react';
import type { ConversationPreferences } from '../../../src/types';
import {
  defaultConversation, preferenceLimits, supportsReasoningEffort,
} from '../../../src/conversation-preferences';
import { useKeyPasteGuard } from '../hooks/useKeyPasteGuard';
import { useI18n } from '../lib/i18n';

const field = 'block min-w-0 w-full mt-1.5 px-2.5 py-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-primary)] focus:outline-none focus:border-[var(--accent)]';
const hint = 'mt-1 block text-[11px] leading-relaxed text-[var(--fg-muted)]';
const group = 'p-3.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] space-y-3 min-w-0';

export function ConversationSettings({ prefs, model, onChange, blockKeyPaste }: {
  blockKeyPaste: boolean;
  prefs: ConversationPreferences;
  model: string;
  onChange: (next: ConversationPreferences) => void;
}) {
  const { locale } = useI18n();
  const keyPaste = useKeyPasteGuard(blockKeyPaste);
  const txt = (zh: string, en: string) => locale === 'en' ? en : zh;
  const update = (delta: Partial<ConversationPreferences>) => onChange({ ...prefs, ...delta });
  const compatible = supportsReasoningEffort(model.split('/').at(-1) ?? '');
  const choice = <K extends 'style' | 'busySendMode' | 'reasoningEffort'>(
    key: K, title: string, entries: Record<ConversationPreferences[K], string>, help?: string,
  ) => (
    <label className="block min-w-0">
      {title}
      <select className={field} data-pref={key} value={prefs[key]} onChange={(e) => update({ [key]: e.target.value })}>
        {Object.entries(entries).map(([value, label]) => <option key={value} value={value}>{String(label)}</option>)}
      </select>
      {help && <span className={hint}>{help}</span>}
    </label>
  );
  const limit = (key: 'maxOutputTokens' | 'compactAtTokens' | 'swarmConcurrency' | 'swarmTurns', title: string, help: string) => {
    const [min, max] = preferenceLimits[key];
    return (
      <label className="min-w-0">
        {title}
        <input className={field + ' tabular-nums'} data-pref={key} type="number" required min={min} max={max}
          value={prefs[key] || ''} onChange={(e) => update({ [key]: Number(e.target.value) })} />
        <span className={hint}>{help} · {min}–{max}</span>
      </label>
    );
  };
  const toggle = (key: 'instructionsEnabled' | 'memoryTools' | 'reviewAgentChanges' | 'sideQuestionContext', title: string, help: string) => (
    <label className="flex gap-2.5 items-start cursor-pointer">
      <input type="checkbox" className="mt-0.5 accent-[var(--accent)]" data-pref={key} checked={prefs[key]}
        onChange={(e) => update({ [key]: e.target.checked })} />
      <span>{title}<span className={hint}>{help}</span></span>
    </label>
  );
  return (
    <section data-settings-panel="conversation" className="text-xs space-y-3 leading-relaxed">
      <div className="flex flex-wrap justify-between items-center gap-2">
        <h3 className="font-semibold">{txt('对话与执行', 'Conversation & actions')}</h3>
        <button type="button" className="inline-flex items-center gap-1 text-[var(--fg-muted)] hover:text-[var(--accent)] cursor-pointer"
          data-testid="reset-conversation" onClick={() => onChange({ ...defaultConversation })}>
          <RotateCcw className="w-3 h-3" />{txt('恢复本页默认值', 'Reset this tab')}
        </button>
      </div>
      <div className={group}>
        <div className="grid grid-cols-1 min-[720px]:grid-cols-2 gap-3">
          {choice('style', txt('回答风格', 'Response style'), {
            default: txt('跟随模型', 'Model default'), concise: txt('简洁，结论优先', 'Concise, answer first'),
            stepByStep: txt('分步讲解', 'Step by step'), technical: txt('专业，注明依据', 'Technical, with verification'),
          })}
          {choice('busySendMode', txt('运行中发送新消息', 'Send while running'), {
            inject: txt('插话，引导当前任务', 'Steer current task'), queue: txt('排队，下一轮再执行', 'Queue for the next turn'),
          })}
        </div>
        <label className="block">
          <span className="flex justify-between gap-2">{txt('自定义指令', 'Custom instructions')}
            <span className="tabular-nums text-[var(--fg-muted)]">{prefs.instructions.length} / {preferenceLimits.instructions}</span>
          </span>
          <textarea rows={3} className={field + ' resize-y'} data-pref="instructions" maxLength={preferenceLimits.instructions}
            placeholder={txt('例如，先给结论，用中文解释术语，代码示例使用 TypeScript。', 'For example, explain technical terms and use TypeScript in examples.')}
            value={prefs.instructions} onPaste={keyPaste.prevent}
            onChange={(e) => { keyPaste.clear(); update({ instructions: e.target.value }); }} />
          {keyPaste.notice && <span role="alert" data-testid="key-paste-warning" className="block text-[var(--status-warn)]">{keyPaste.notice}</span>}
          <span className={hint}>{txt(
            '不要填入密码或密钥。主播模式、临时侧问和自动任务不附带个人指令。',
            'Omit secrets. Personal instructions are excluded from broadcasts, side questions and automation.',
          )}</span>
        </label>
        {toggle('instructionsEnabled', txt('在桌面主对话中使用自定义指令', 'Use custom instructions in desktop chats'),
          txt('关闭后保留文字，后续请求不再附带。回答风格仍单独生效。', 'Turn off to keep the text without sending it. Response style still applies.'))}
      </div>
      <div className={group + ' grid grid-cols-1 min-[720px]:grid-cols-3 gap-3 space-y-0'}>
        {choice('reasoningEffort', txt('推理强度', 'Reasoning effort'), {
          default: txt('跟随模型', 'Model default'), low: txt('低', 'Low'), medium: txt('中', 'Medium'), high: txt('高', 'High'),
        }, compatible
          ? txt('适用于支持该参数的 OpenAI 模型。', 'For compatible OpenAI reasoning models.')
          : txt('默认对话模型未识别为推理模型，自动省略此参数。', 'Omitted for the current default model.'))}
        {limit('maxOutputTokens', txt('单次输出上限（Token）', 'Output limit (tokens)'),
          txt('含推理。单步已有更低限制时取小值', 'Includes reasoning. Lower per-step caps win'))}
        {limit('compactAtTokens', txt('自动压缩阈值（Token）', 'Compact at (tokens)'),
          txt('估算值。保留近期消息和原始记录', 'Estimated. Keeps recent messages and original history'))}
      </div>
      <div className={group}>
        {toggle('reviewAgentChanges', txt('逐次审核文件修改和命令', 'Review each file change and command'),
          txt('即使在自动模式下，写入、编辑及运行命令或程序也要逐次确认。无人值守时阻止执行。普通文件读取不受影响。',
            'Even in Auto, each write, edit, shell or program execution through SafetyGuard needs consent. Unattended requests are blocked. Reads are unaffected.'))}
        {toggle('memoryTools', txt('允许模型使用记忆工具', 'Allow memory tools'),
          txt('关闭后禁止读取空间记忆、搜索长期记忆和提出新记忆。手动管理仍可用，已有对话不会被删除。',
            'Off blocks space memory reads, recall and suggestions. You can still manage saved memories. Existing messages remain.'))}
        {toggle('sideQuestionContext', txt('临时侧问引用当前分支', 'Use recent branch text in /btw'),
          txt('开启后，/btw 最多引用最近 12 条文字。关闭后仅发送本次问题。两种方式都会计费，不把侧问写入聊天记录。',
            'Share up to 12 recent messages with /btw. Turn off to send only your question. Both are billed and excluded from chat history.'))}
      </div>
      <div className={group}>
        <h4 className="font-medium">{txt('只读多代理任务', 'Read-only swarm tasks')} · /swarm</h4>
        <div className="grid grid-cols-2 gap-3">
          {limit('swarmConcurrency', txt('同时运行的子代理数', 'Concurrent agents'), txt('1 表示依次执行', '1 runs serially'))}
          {limit('swarmTurns', txt('每个子代理最多调用次数', 'Model calls per agent'), txt('仅影响新任务', 'New tasks only'))}
        </div>
      </div>
    </section>
  );
}
