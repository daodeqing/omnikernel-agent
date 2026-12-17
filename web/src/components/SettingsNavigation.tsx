import { ArrowLeft, Archive, Bell, BookOpen, Boxes, CircleUserRound, CodeXml, Database,
  FileDown, FolderGit2, Globe, HardDrive, Headphones, MousePointer2, Shield,
  SlidersHorizontal, Webhook, Workflow, type LucideIcon } from 'lucide-react';
import type { DesktopBindings } from '../../../src/desktop-shortcuts';
import type { SettingsTab } from './GatewaySettings';
import type { DataPage } from './DataSettings';
import { SettingsSearch } from './SettingsSearch';
import { useText } from './SettingRow';

export type ToolPage = 'computer'|'browser'|'skills'|'hooks'|'worktrees'|'extensions'|'diff'|'review';
export type DetailPage = DataPage | ToolPage | 'notifications' | 'voice' | 'configuration' | 'about';
export type SettingsPage = SettingsTab | DetailPage;

export function usePageNames() {
  const l = useText();
  return {
    safety: [l('常规','General'),''],
    desktop: [l('外观','Appearance'),''],
    notifications: [l('通知','Notifications'),''],
    voice: [l('语音','Voice'),''],
    configuration: [l('配置','Configuration'),''],
    conversation: [l('个性化','Personalization'),''],
    shortcuts: [l('键盘快捷键','Keyboard shortcuts'),''],
    import: [l('导入','Import'),''],
    archived: [l('已归档的聊天','Archived chats'),''],
    storage: [l('设备存储','Device storage'),''],
    data: [l('数据管理','Data controls'),''],
    memory: [l('记忆摘要','Memory summary'),''],
    providers: [l('模型提供商','Model providers'),''],
    routing: [l('模型','Models'),''],
    capabilities: [l('工具','Tools'),''],
    integrations: [l('连接','Connections'),''],
    extensions: [l('插件','Plugins'),''],
    computer: [l('电脑操控','Computer use'),''],
    browser: [l('浏览器','Browser'),''],
    skills: [l('技能','Skills'),''],
    hooks: [l('钩子','Hooks'),''],
    worktrees: ['Worktrees',''],
    diff: ['Git',''],
    review: [l('代码审查','Code review'),''],
    diagnostics: [l('运行日志','Runtime logs'),''],
    about: [l('关于','About'),''],
  } satisfies Record<SettingsPage, [string, string]>;
}

export function SettingsNavigation({ tabs, active, select, detail, jump, bindings, close }: {
  tabs: { id: SettingsTab; label: string; icon: LucideIcon }[]; active: SettingsPage;
  select: (tab: SettingsTab) => void; detail: (page: DetailPage) => void;
  jump: (tab: SettingsPage, selector: string) => void; bindings?: DesktopBindings; close: () => void;
}) {
  const l = useText();
  const names = usePageNames();
  const tab = (id: SettingsTab) => {
    const index = tabs.findIndex(item => item.id === id);
    const { icon: Icon, label } = tabs[index];
    const name = names[id][0];
    return <button type="button" role="tab" id={'settings-tab-' + id} aria-controls="settings-content"
      aria-label={name} data-settings-tab={id} aria-selected={active === id}
      tabIndex={active === id || (id === 'safety' && !tabs.some(t => t.id === active)) ? 0 : -1}
      onClick={() => select(id)}
      onKeyDown={event => {
        const delta = ['ArrowRight','ArrowDown'].includes(event.key) ? 1 : ['ArrowLeft','ArrowUp'].includes(event.key) ? -1 : 0;
        if (!delta && event.key !== 'Home' && event.key !== 'End') return;
        event.preventDefault();
        const next = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs[tabs.length - 1] : tabs[(index + delta + tabs.length) % tabs.length];
        select(next.id);
        document.getElementById('settings-tab-' + next.id)?.focus();
      }}>
      <Icon size={16} strokeWidth={1.65}/><span className="nav-caption" data-expanded={name}><span>{label}</span></span>
      {active === id && <span data-settings-active-bar={id} aria-hidden="true" />}
    </button>;
  };
  const page = (id: DetailPage, Icon: LucideIcon) => <button type="button" data-page={id} id={'settings-tab-' + id}
    aria-current={active === id ? 'page' : undefined} onClick={() => detail(id)}>
    <Icon size={16} strokeWidth={1.65}/>{names[id][0]}
  </button>;
  return <aside className="settings-rail">
    <button type="button" onClick={close} className="settings-back" aria-label={l('关闭','Close')} title={l('返回应用','Back to app')}><ArrowLeft size={17}/>{l('返回应用','Back to app')}</button>
    <SettingsSearch tabs={(Object.keys(names) as SettingsPage[]).map(id => ({ id, label: names[id][0] }))} bindings={bindings} onPick={jump}/>
    <div className="settings-navigation" role="tablist" aria-orientation="vertical" aria-label={l('设置','Settings')}>
      {tab('safety')}{tab('desktop')}{page('notifications',Bell)}{page('voice',Headphones)}
      {page('configuration',SlidersHorizontal)}{tab('shortcuts')}{tab('conversation')}
      <h3>{l('数据与隐私','Data & privacy')}</h3>
      {page('import',FileDown)}{page('archived',Archive)}{page('storage',HardDrive)}{page('data',Shield)}{page('memory',Database)}
      <h3>{l('集成','Integrations')}</h3>
      {page('extensions',Boxes)}{page('skills',BookOpen)}{page('computer',MousePointer2)}{page('browser',Globe)}
      <h3>{l('编码','Coding')}</h3>
      {page('hooks',Webhook)}{tab('providers')}{tab('routing')}{tab('capabilities')}{tab('integrations')}
      {page('review',CodeXml)}{page('diff',FolderGit2)}{page('worktrees',Workflow)}
      <h3>{l('应用','App')}</h3>
      {tab('diagnostics')}{page('about',CircleUserRound)}
    </div>
  </aside>;
}
