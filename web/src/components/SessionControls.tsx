import type { ReasoningEffort } from '../../../src/types';
import { useI18n } from '../lib/i18n';

export function effortLabel(value: ReasoningEffort, en: boolean) {
  return (en ? { default: 'Model default', none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' }
    : { default: '模型默认', none: '关闭推理', minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高' })[value];
}
export interface ReasoningControls {
  levels: readonly ReasoningEffort[];
  shown: readonly ReasoningEffort[];
  override?: ReasoningEffort | null;
  persistent?: boolean;
  tier?: 'fast' | 'default';
  fallback: ReasoningEffort;
  onChange: (value: ReasoningEffort | null) => void;
  onSettings: () => void;
  busy: boolean;
  confirmed: boolean;
  context?: { used: number; limit: number };
}

export function SessionControls({ model, models, defaultModel, onModel, reasoning }: {
  model: string; models: string[]; defaultModel?: string; onModel: (id: string) => void; reasoning: ReasoningControls;
}) {
  const { locale, t } = useI18n();
  const en = locale === 'en';
  const { levels, shown, override, fallback, busy, context } = reasoning;
  const inherited = levels.includes(fallback) ? fallback : 'default';
  const followLabel = reasoning.persistent ? (en ? 'Persistent mode' : 'Persistent 模式') : effortLabel(inherited, en);
  const actual = override && levels.includes(override) ? override : override ? 'default' : inherited;
  const visible = levels.filter(level => shown.includes(level) || level === actual);
  const chosen = override === 'default' || (override && levels.includes(override)) ? override : '';
  const contextText = context && (en ? 'Estimated messages vs compaction threshold' : '当前分支文字估算量 / 自动压缩阈值') +
    ' · ' + context.used.toLocaleString() + ' / ' + context.limit.toLocaleString() + ' tokens';
  return <div className="session-controls">
    {reasoning.tier && <span className="context-meter" data-testid="requested-speed"
      title={en ? 'Requested speed, subject to provider support' : '请求速度，以服务商实际支持为准'}>
      {reasoning.tier === 'fast' ? (en ? 'Fast' : '快速') : (en ? 'Standard' : '标准')}</span>}
    {context && <span data-testid="context-usage" title={contextText} aria-label={contextText} className="context-meter">
      <meter aria-label={contextText} min="0" max={context.limit} value={context.used} />
      {Math.round(context.used / context.limit * 100)}%
    </span>}
    {models.length || defaultModel ? <select value={model} data-testid="session-model" onChange={e => onModel(e.target.value)}
      disabled={busy} aria-label={t.composer.modelSelectLabel} title={model || defaultModel} className="omni-model-choice">
      <option value="">{defaultModel ? (en ? 'Default · ' : '默认 · ') + defaultModel : t.composer.noModelOption}</option>
      {models.map(m => <option key={m} value={m}>{m}</option>)}
    </select> : <button type="button" data-testid="configure-model" onClick={reasoning.onSettings}>
      {en ? 'Choose model' : '选择模型'}
    </button>}
    {levels.length > 0 && <select value={chosen} data-testid="session-effort" disabled={busy}
      aria-label={en ? 'Reasoning effort' : '推理强度'}
      title={(en ? 'Reasoning effort for this chat · ' : '当前聊天的推理强度 · ') + (override ? effortLabel(actual, en) : followLabel)}
      onChange={e => reasoning.onChange(e.target.value ? e.target.value as ReasoningEffort : null)}>
      <option value="">{reasoning.persistent ? followLabel : (en ? 'Follow · ' : '跟随 · ') + followLabel}</option>
      <option value="default">{effortLabel('default', en)}</option>
      {visible.map(level => <option value={level} key={level}>{effortLabel(level, en)}</option>)}
    </select>}
  </div>;
}

// Only transform a just-typed suffix. Leave paste, IME composition, commands,
// URLs, code spans and edits in the middle of a draft alone.
export function smartText(value: string, input: InputEvent, caret: number) {
  if (input.inputType !== 'insertText' || input.isComposing || input.data?.length !== 1 || value.length !== caret) return value;
  const line = value.split('\n').pop() ?? '';
  if (/^\s*[/@]|\S+:\/\/\S*$/.test(line) || value.split('\x60').length % 2 === 0) return value;
  if (/["']$/.test(line)) {
    const opening = /(?:^|[\s([，。！？])["']$/.test(line);
    return value.slice(0,-1) + (value.endsWith('"') ? opening ? '“' : '”' : opening ? '‘' : '’');
  }
  const pairs: Record<string, string> = { '...': '…', '--': '—', '->': '→', '<-': '←', '<=': '≤', '>=': '≥', '!=': '≠' };
  for (const symbol of Object.keys(pairs)) if (line.endsWith(symbol)) return value.slice(0, -symbol.length) + pairs[symbol];
  return value;
}
