import { actions, choices, defaultBindings, type DesktopBindings, type ShortcutAction } from '../../../src/desktop-shortcuts';
import { useI18n } from '../lib/i18n';

export const shortcutLabels: Record<ShortcutAction, [string, string]> = {
  mode: ['切换对话和画布', 'Switch modes'],
  fork: ['从当前对话新建分支', 'Fork current chat'],
  handoff: ['交接对话', 'Open handoff'],
  settings: ['打开设置', 'Settings'],
  sidebar: ['切换侧栏', 'Toggle sidebar'],
  collapse: ['收起侧栏', 'Close drawers'],
  inspector: ['切换右侧面板', 'Toggle inspector'],
  temporary: ['临时聊天', 'Temporary chat'],
  skills: ['技能', 'Skill folders'],
  browser: ['浏览器', 'Isolated browser'],
  computer: ['电脑控制', 'Computer control'],
};

export function ShortcutSettings({ value = defaultBindings, onChange }: {
  value?: DesktopBindings;
  onChange: (value: DesktopBindings) => void;
}) {
  const en = useI18n().locale === 'en';
  return <div className="space-y-3 p-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)]" data-testid="shortcut-settings">
    <h3 className="font-semibold text-sm">{en ? 'Keyboard shortcuts' : '快捷键'}</h3>
    <p className="text-[11px] leading-relaxed text-[var(--fg-muted)]">
      {en ? 'Active in this window after saving. Unbind a key to free it. Ctrl/⌘+K, Ctrl/⌘+F and Esc stay available.'
        : '保存后在应用内生效。要换用已占用的键，请先取消原绑定。Ctrl/⌘+K、Ctrl/⌘+F 和 Esc 保持不变。'}
    </p>
    <div className="grid gap-2 grid-cols-[repeat(auto-fit,minmax(min(100%,245px),1fr))]">
      {actions.map(action => <label key={action} className="grid grid-cols-[minmax(0,1fr)_minmax(120px,48%)] gap-2 items-center min-w-0 text-xs">
        {shortcutLabels[action][en ? 1 : 0]}
        <select value={value[action]} data-shortcut={action} onChange={e => onChange({ ...value, [action]: e.target.value })}
          className="min-w-0 w-full p-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--fg-primary)] max-w-full">
          <option value="">{en ? 'Unbound' : '未绑定'}</option>
          {choices.map(key => {
            const other = actions.find(name => name !== action && value[name] === key);
            return <option key={key} value={key} disabled={!!other}>
              {key}{other && ' · ' + shortcutLabels[other][en ? 1 : 0]}
            </option>;
          })}
        </select>
      </label>)}
    </div>
    <button type="button" data-testid="reset-shortcuts" onClick={() => onChange({ ...defaultBindings })} className="text-xs text-[var(--accent)]">
      {en ? 'Restore shortcut defaults' : '仅恢复快捷键默认值'}
    </button>
  </div>;
}
