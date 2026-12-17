import { useState } from 'react';
import type { SendKey } from '../../../src/types';
import { Search, Keyboard, Trash2 } from 'lucide-react';
import { SettingRow, useText } from './SettingRow';
import { actions, choices, defaultBindings, type DesktopBindings, type ShortcutAction } from '../../../src/desktop-shortcuts';
import { useI18n } from '../lib/i18n';

export const shortcutLabels: Record<ShortcutAction, [string, string]> = {
  mode: ['切换对话和画布', 'Switch modes'],
  fork: ['创建聊天分支', 'Branch chat'],
  handoff: ['交接对话', 'Open handoff'],
  settings: ['打开设置', 'Settings'],
  sidebar: ['切换侧栏', 'Toggle sidebar'],
  collapse: ['收起侧栏', 'Close drawers'],
  inspector: ['切换右侧面板', 'Toggle inspector'],
  temporary: ['新建临时聊天', 'New temporary chat'],
  skills: ['技能', 'Skill folders'],
  browser: ['浏览器', 'Isolated browser'],
  computer: ['电脑控制', 'Computer control'],
  newChat: ['新聊天', 'New chat'],
  newChatAlt: ['新聊天（备用）','New chat (alternate)'],
  queue: ['将提示词加入队列','Queue prompt'],
  steer: ['引导提示词','Steer prompt'],
  send: ['发送消息（自定义）','Send message (custom)'],
  attach: ['添加文件','Attach files'],
  files: ['打开文件面板','Show files'],
  diff: ['查看更改','View changes'],
  terminal: ['集成终端','Integrated terminal'],
  worktrees: ['打开 Worktrees','Show worktrees'],
  newProject: ['新建项目', 'New project'],
  independent: ['新建独立聊天', 'New standalone chat'],
  searchChats: ['搜索聊天', 'Search chats'],
};

const categories = {
  chat: ['newChat', 'newChatAlt', 'temporary', 'independent', 'fork', 'handoff', 'send', 'queue', 'steer', 'attach'],
  navigation: ['newProject', 'searchChats', 'sidebar', 'collapse', 'inspector', 'settings'],
  coding: ['files','terminal','diff','worktrees'],
  tools: ['mode', 'skills', 'browser', 'computer'],
} satisfies Record<string, ShortcutAction[]>;

export function ShortcutSettings({ value = defaultBindings, onChange, sendKey, changeKey, resetSignal }: {
  value?: DesktopBindings;
  onChange: (value: DesktopBindings) => void;
  sendKey: SendKey;
  changeKey: (value: SendKey) => void;
  resetSignal: number;
}) {
  const en = useI18n().locale === 'en';
  const l = useText();
  const [filter, setFilter] = useState('');
  const [recording, setRecording] = useState(false);
  const [selected, setSelected] = useState('all');
  const [lastReset, setLastReset] = useState(resetSignal);
  if (lastReset !== resetSignal) {
    setFilter(''); setSelected('all'); setLastReset(resetSignal); setRecording(false);
  }
  const labels: Record<string, string> = {
    all: l('全部', 'All'), chat: l('聊天','Chat'), navigation: l('导航','Navigation'), tools: l('工具','Tools'), coding: l('编程','Coding'),
  };
  const hints: Partial<Record<ShortcutAction,string>> = {
    newChat: l('在当前项目中开始新聊天','Start a new chat in the current project'),
    newChatAlt: l('第二组快捷键，可单独取消绑定','A second shortcut, removable separately'),
    temporary: l('此聊天不会显示在历史记录中','Chat without saving a transcript'),
    independent: l('在项目外开始新聊天','Start a new chat outside projects'),
    fork: l('基于当前聊天创建分支','Create a branch of this chat'),
    queue: l('运行时，将当前输入排在下一轮','During a run, submit this draft for the next turn'),
    steer: l('运行时，引导当前任务。带附件的消息会排队。','Guide the current run. Attachments are queued.'),
    attach: l('在聊天输入框中打开文件选择器','Open the file picker from the composer'),
    send: l('仅在聊天输入框中生效','Only while the chat composer has focus'),
  };
  const normal = (text: string) => text.toLowerCase().replace(/\s|\+/g, '').replace('⌘','ctrl');
  const query = normal(filter);
  const sendLabel = l('发送消息', 'Send message');
  const sendMatch = ['chat','all'].includes(selected) && normal(sendLabel + ' Enter ' + (sendKey !== 'enter' ? 'Ctrl+Enter' : '')).includes(query);
  const matches = actions.filter(action => normal(shortcutLabels[action].join(' ') + value[action]).includes(query));
  const sections = Object.entries(categories).filter(([id]) => selected === 'all' || selected === id)
    .map(([id, items]) => ({ id, items: items.filter(action => matches.includes(action)) }))
    .filter(group => group.items.length || (group.id === 'chat' && sendMatch));
  return <div className="setting-groups" data-testid="shortcut-settings">
    <div>
      <div className="key-filter">
        <Search size={16} />
        <input type="search" autoComplete="off" data-testid="shortcut-search" value={filter}
          aria-label={l('搜索快捷键','Search shortcuts')} onChange={e => setFilter(e.target.value)}
          placeholder={recording ? l('请按组合键','Press a shortcut') : l('搜索快捷键','Search shortcuts')}
          onKeyDown={e => {
            if (!recording || e.nativeEvent.isComposing || ['Control','Alt','Meta','Shift','Tab'].includes(e.key)) return;
            e.preventDefault(); e.stopPropagation();
            if (e.key !== 'Escape') setFilter([e.ctrlKey || e.metaKey ? 'Ctrl' : '', e.altKey ? 'Alt' : '',
              e.shiftKey ? 'Shift' : '', e.key.toUpperCase()].filter(Boolean).join('+'));
            setRecording(false);
          }} />
        <button type="button" aria-label={l('按键查找','Find by pressing keys')} aria-pressed={recording}
          onClick={e => {
            setRecording(!recording); setFilter('');
            e.currentTarget.parentElement?.querySelector('input')?.focus();
          }}><Keyboard size={17}/></button>
      </div>
      <div className="chip-filter">{Object.keys(labels).map(id =>
        <button key={id} type="button" aria-pressed={selected === id} onClick={() => setSelected(id)}>{labels[id]}</button>)}</div>
    </div>
    {!sections.length && <small>{l('没有匹配的快捷键','No matching shortcuts')}</small>}
    {sections.map(({ id, items }) => <div key={id}>
      <h3>{labels[id]}</h3>
      {id === 'chat' && sendMatch && <SettingRow title={sendLabel} help={l('选择按 Enter 时是发送消息还是换行','Choose whether Enter sends or adds a line')}>
        <select value={sendKey} aria-label={sendLabel} data-testid="send-key-shortcuts" onChange={e => changeKey(e.target.value as SendKey)}>
          <option value="enter">Enter</option><option value="multiline">{l('仅多行用 Ctrl/⌘+Enter','Ctrl/⌘+Enter for multiple lines')}</option>
          <option value="modified-enter">Ctrl/⌘ + Enter</option>
        </select>
      </SettingRow>}
      {items.map(action => <SettingRow key={action} title={shortcutLabels[action][en ? 1 : 0]} help={hints[action]}>
        <select aria-label={shortcutLabels[action][en ? 1 : 0]} value={value[action]} data-shortcut={action}
          onChange={e => onChange({ ...value, [action]: e.target.value })}>
          <option value="">{l('未分配','Unassigned')}</option>
          {choices.map(key => {
            const other = actions.find(name => name !== action && value[name] === key);
            return <option key={key} value={key} disabled={!!other}>
              {key}{other && ' · ' + shortcutLabels[other][en ? 1 : 0]}
            </option>;
          })}
        </select>
        <button type="button" aria-label={l('取消绑定 ', 'Unbind ') + shortcutLabels[action][en ? 1 : 0]}
          disabled={!value[action]} onClick={() => onChange({ ...value, [action]: '' })}><Trash2 size={14} /></button>
      </SettingRow>)}
    </div>)}
    <div>
      <p>{l('保存后在应用内生效。Ctrl/⌘+K、Ctrl/⌘+F 和 Esc 保持不变。系统或浏览器保留的组合键可能无法使用。',
        'Applies in this window after saving. Ctrl/⌘+K, Ctrl/⌘+F and Esc stay available. System shortcuts may take priority.')}</p>
      <button type="button" data-testid="reset-shortcuts" className="desk-button" onClick={() => onChange({ ...defaultBindings })}>
        {l('仅恢复快捷键默认值','Restore shortcut defaults')}
      </button>
    </div>
  </div>;
}
