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
    safety: [l('常规','General'),l('设置应用语言和其他偏好','Set your app language and preferences')],
    desktop: [l('外观','Appearance'),l('选择应用中显示的颜色和字体','Choose your colors and fonts')],
    notifications: [l('通知','Notifications'),l('选择要接收的通知及接收方式','Choose which notifications to receive and how')],
    voice: [l('语音','Voice'),l('设置听写和本机朗读','Set up dictation and local read aloud')],
    configuration: [l('配置','Configuration'),l('设置在本机运行的任务的默认选项','Set defaults for tasks on this computer')],
    conversation: [l('个性化','Personalization'),l('选择助手要记住的内容及其回复方式','Choose what to remember and how to respond')],
    shortcuts: [l('键盘快捷键','Keyboard shortcuts'),l('查看并更改键盘快捷键','View and change keyboard shortcuts')],
    import: [l('导入','Import'),l('从本地文件导入聊天','Import a chat from a local file')],
    archived: [l('已归档的聊天','Archived chats'),l('还原后可以继续聊天','Restore chats to continue where you left off')],
    storage: [l('设备存储','Device storage'),l('查看本机数据库用量','See how much space the local database uses')],
    data: [l('数据管理','Data controls'),l('保存一份本地聊天副本','Download a local copy of a conversation')],
    memory: [l('记忆摘要','Memory summary'),l('管理当前项目的记忆','Manage memories for the current project')],
    providers: [l('模型提供商','Model providers'),l('连接模型服务，获取模型并验证访问权限','Connect to providers, get models and test access')],
    routing: [l('模型','Models'),l('选择默认聊天模型和各项任务使用的模型','Choose the chat model and models for individual roles')],
    capabilities: [l('工具','Tools'),l('设置文档解析、网页搜索和桌面工具','Manage documents, web search and desktop tools')],
    integrations: [l('连接','Connections'),l('选择允许使用的外部服务','Choose which external services are available')],
    extensions: [l('插件','Plugins'),l('查看已加载的本地扩展和工具','Manage installed local extensions and tools')],
    computer: [l('电脑操控','Computer use'),l('选择要授权的窗口，随时停止访问','Choose a window and stop access at any time')],
    browser: [l('浏览器','Browser'),l('在独立浏览器中查看网页','Browse in an isolated window')],
    skills: [l('技能','Skills'),l('检查技能文件并决定是否信任','Inspect skill files and decide which ones to trust')],
    hooks: [l('钩子','Hooks'),l('设置工作流触发规则','Configure workflow triggers')],
    worktrees: ['Worktrees',l('用独立工作区隔离文件更改','Isolate changes in separate worktrees')],
    diff: ['Git',l('检查当前项目及工作区的变更','Inspect changes in the current project and worktree')],
    review: [l('代码审查','Code review'),l('查看用于审查的模型和当前更改','Review the selected model and current changes')],
    diagnostics: [l('运行日志','Runtime logs'),l('检查本机服务运行情况','Inspect local activity')],
    about: [l('关于','About'),l('版本和开源许可证','Version and open source licenses')],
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
