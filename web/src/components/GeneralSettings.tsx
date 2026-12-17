import { systemLanguage } from '../lib/input-preferences';
import type { SendKey, BootstrapPayload, GatewayEndpoint, AppLocale, ConversationPreferences, DesktopPreferences, PermissionMode } from '../../../src/types';
import { effortLevels } from '../../../src/conversation-preferences';
import { DirectoryField } from './ProjectDialog';
import { FollowupSetting } from './ConversationSettings';
import { effortLabel } from './SessionControls';
import { SpeedSetting } from './SpeedSetting';
import { Choice, SettingRow, Toggle, useText } from './SettingRow';

export function GeneralSettings({ terminalFamily, defaultFolder, value, onChange, language, setLanguage, sendKey, changeKey,
  permission, setPermission, prefs, setPrefs, gateway, model, plugins, changePlugins, login, changeLogin }: {
  terminalFamily: BootstrapPayload['terminalFamily']; defaultFolder?: string;
  plugins: boolean; changePlugins: (v: boolean) => void;
  login?: boolean | 'error'; changeLogin: (v: boolean) => void;
  gateway?: GatewayEndpoint; model: string;
  value: DesktopPreferences; onChange: (next: DesktopPreferences) => void;
  language: AppLocale; setLanguage: (language: AppLocale) => void;
  sendKey: SendKey; changeKey: (v: SendKey) => void;
  permission: PermissionMode; setPermission: (v: PermissionMode) => void;
  prefs: ConversationPreferences; setPrefs: (v: ConversationPreferences) => void;
}) {
  const l = useText();
  // The Shell picker must be ready for keyboard focus even while disk usage is loading.
  const update = (patch: Partial<DesktopPreferences>) => onChange({ ...value, ...patch });
  const levels = value.reasoningLevels ?? effortLevels;
  const toggle = (key: keyof DesktopPreferences, title: string, help: string) =>
    <SettingRow title={title} help={help}>
      <Toggle title={title} desktop={key} checked={Boolean(value[key])} change={checked => update({ [key]: checked })}/>
    </SettingRow>;
  const scope = l('默认权限','Default permissions');
  const folder = l('项目外聊天文件夹','Standalone chat folder');
  const fileLocation = l('默认文件打开位置','Default file location');
  const shell = l('集成终端 Shell','Integrated terminal shell');
  const appLanguage = l('应用语言','App language');
  const startup = l('启动界面','Start screen');
  const atLogin = l('登录时启动','Launch at login');
  const pluginsLabel = l('插件','Plugins');
  const persistent = l('Persistent 模式','Persistent mode');
  const archive = l('自动归档不活跃的聊天','Auto-archive inactive chats');
  const name = l('显示名称','Display name');
  return <>
    <div>
      <h3>{l('权限','Permissions')}</h3>
      <div data-testid="permission-presets-guide">
        <SettingRow title={scope} help={l('用于新聊天。现有聊天的权限可在输入框旁单独更改。','Applies to new chats. Change individual chats beside the composer.')}>
          <select data-default-permission aria-label={scope} value={permission} onChange={e => setPermission(e.target.value as PermissionMode)}>
            <option value="readonly">{l('只读','Read only')}</option>
            <option value="workspace">{l('工作区','Workspace')}</option>
            <option value="auto">{l('自动','Auto')}</option>
          </select>
        </SettingRow>
        <p>{permission === 'auto' ? l('自动执行常规任务。高风险删除、工作区外写入、对外发送仍需批准。','Run routine tasks automatically. Risky actions and writes outside the workspace still require approval.')
          : permission === 'workspace' ? l('可以读取和编辑工作区文件。运行命令和额外访问需要你批准。','Read and edit workspace files. Commands and extra access require approval.')
          : l('读取工作区文件。写入、编辑和命令需要逐次批准。','Read workspace files. Ask before every write, edit or command.')}</p>
      </div>
    </div>
    <div>
      <h3>{l('常规','General')}</h3>
      <SettingRow title={folder} stack help={l('选择项目外新建聊天的文件存储位置。留空使用默认工作区。','Where new standalone chats work with files. Leave empty for the default workspace.')}>
        <DirectoryField label={folder} placeholder={defaultFolder || l('默认工作区','Default workspace')}
          value={value.independentFolder ?? ''} onChange={independentFolder => update({ independentFolder })} />
      </SettingRow>
      {login !== undefined && <SettingRow title={fileLocation}
        help={l('在文件面板中点击文件或文件夹时使用。按住 Shift 点击可临时切换。系统文件管理器只定位文件，不运行它。','Click a file or folder in the Files pane. Shift-click for the other action. The system file manager only reveals items.')}>
        <Choice title={fileLocation} desktop="fileLocation" value={value.fileLocation}
          options={[['app','OmniKernel'],['manager',l('系统文件管理器','System file manager')]]}
          onChange={v => update({fileLocation: v === 'manager' ? 'manager' : 'app'})}/>
      </SettingRow>}
      <SettingRow title={shell} help={l('用于新建的终端。不会更改智能体执行命令的权限。','For new terminals. Does not change agent permissions.')}>
        <Choice title={shell} desktop="terminalShell" value={value.terminalShell} disabled={!terminalFamily}
          options={terminalFamily === 'windows'
            ? [['default',l('系统默认','System')],['powershell','Windows PowerShell'],['cmd','cmd.exe']]
            : [['default',l('系统默认','System')],['sh','/bin/sh'],['bash','/bin/bash']]}
          onChange={v => update({ terminalShell: v as DesktopPreferences['terminalShell'] })}/>
      </SettingRow>
      <SettingRow title={appLanguage} help={value.followLanguage
        ? l('优先匹配系统语言列表中的中文或英文。无匹配时使用英文。','Use the first supported system language, Chinese or English. Otherwise use English.')
        : l('选择菜单和控件的显示语言','Language for menus and controls')}>
        <Choice title={appLanguage} value={value.followLanguage ? 'auto' : language} testId="settings-locale-select"
          options={[['auto',l('自动检测','Auto-detect')],['zh-CN','简体中文'],['en','English']]}
          onChange={v => {
            update({ followLanguage: v === 'auto' });
            setLanguage(v === 'auto' ? systemLanguage() : v === 'en' ? 'en' : 'zh-CN');
          }}/>
      </SettingRow>
      <SettingRow title={name} help={l('仅显示在这台设备的侧栏中。','Shown in the sidebar on this device only.')}>
        <input type="text" aria-label={name} maxLength={60} data-desktop="localName" value={value.localName ?? ''}
          placeholder={l('本机','Local')} onChange={e => update({ localName: e.target.value })}/>
      </SettingRow>
      <SettingRow title={startup} help={l('选择启动应用时打开的内容','Choose what opens when the app starts')}>
        <Choice title={startup} desktop="startup" value={value.startup} options={[['last',l('上次的聊天','Last chat')],
          ['new',l('新建独立聊天','New standalone chat')],['projects',l('项目','Projects')]]}
          onChange={v => update({ startup: v as DesktopPreferences['startup'] })}/>
      </SettingRow>
      {toggle('fullView',l('默认使用完整视图','Use full view by default'),l('在宽屏新聊天中自动展开右侧文件面板。','Open the file pane in new chats on wide screens.'))}
      {login !== undefined && <SettingRow title={atLogin} help={l('登录电脑时自动打开此桌面应用。','Open the desktop app when you sign in to this computer.')}>
        {login === 'error' ? <small role="status">{l('无法读取系统启动项','Cannot read login items')}</small>
          : <Toggle title={atLogin} testId="launch-at-login" checked={login} change={changeLogin}/>}
      </SettingRow>}
      <SettingRow title={archive} help={l('启动时检查。跳过当前、正在运行、置顶、待审批和有活动计划的聊天。','Checks on startup. Excludes current, pinned, running, pending and scheduled chats.')}>
        <Choice title={archive} desktop="autoArchiveDays" value={value.autoArchiveDays}
          options={([0,7,30,90] as const).map(n => [n,n ? n + l(' 天',' days') : l('关闭','Off')])}
          onChange={v => update({ autoArchiveDays: Number(v) as DesktopPreferences['autoArchiveDays'] })}/>
      </SettingRow>
      <SpeedSetting gateway={gateway} model={model} value={prefs.speed} onChange={speed => setPrefs({ ...prefs, speed })} />
      <SettingRow title={l('可用推理级别','Available reasoning levels')} stack
        help={l('选择模型选择器显示的档位。按模型支持范围显示，已选档位会保留，直到你主动更改。','Filter the model picker. Unsupported levels are hidden. Current selections are preserved until changed.')}>
        <div className="chip-filter" data-testid="effort-levels">
          {effortLevels.map(level => <button key={level} data-level={level} type="button" aria-pressed={levels.includes(level)}
            onClick={() => update({ reasoningLevels: effortLevels.filter(x => x === level ? !levels.includes(x) : levels.includes(x)) })}>
            {effortLabel(level,l('zh','en') === 'en')}</button>)}
        </div>
      </SettingRow>
      <SettingRow title={persistent}
        help={l('仅限 GPT-6.3 Astra 的 Responses 接口。普通聊天未单选档位时，请求同一模型持续处理任务，最长 24 小时。可能更快耗尽预算，仍受审批、步数和停止操作限制。',
          'GPT-6.3 Astra via Responses only. Normal chats without a fixed level stay on that model for up to 24 hours per task. May cost more. Approvals, step limits, budget and Stop still apply.')}>
        <Toggle title={persistent} pref="persistent" checked={!!prefs.persistent} change={persistent => setPrefs({ ...prefs, persistent })}/>
      </SettingRow>
      <SettingRow title={pluginsLabel} help={l('允许使用已安装的本地插件。关闭会卸载已注册的命令、工具和事件。重新启用后需在插件页手动加载，或重启应用。',
        'Allow installed local plugins. Turning off unregisters commands, tools and events. Reload trusted plugins or restart after enabling.')}>
        <Toggle title={pluginsLabel} testId="allow-plugins" checked={plugins} change={changePlugins}/>
      </SettingRow>
      {toggle('homeSuggestions',l('首页建议','Home suggestions'),l('根据项目根目录中的文件名给出任务建议。只填入草稿，不自动发送。','Suggest tasks from filenames at the project root. Only fills a draft.'))}
    </div>
    <div>
      <h3>{l('编辑器','Editor')}</h3>
      {toggle('predictions',l('显示预测消息','Show predicted messages'),l('根据当前分支已发过的消息补全输入，按 Tab 接受。仅在本机匹配，不调用模型。','Complete a typed prefix from your previous messages in this branch. Tab accepts. Local matching only.'))}
      {toggle('plainText',l('纯文本编辑器','Plain text editor'),l('输入始终为纯文本，开启后你发出的消息也会保留 Markdown 和链接原文。','Typing is always plain text. Show your sent Markdown and links literally too.'))}
      {toggle('contextMeter',l('显示上下文使用情况','Show context usage'),l('估算当前分支文字占自动压缩阈值的比例。','Show estimated branch text relative to the compaction threshold.'))}
      <SettingRow title={l('发送消息','Send message')} help={sendKey === 'enter'
        ? l('按 Enter 发送，Shift+Enter 换行。开启后可指定何时用 Ctrl/⌘+Enter 发送。','Enter sends and Shift+Enter adds a line. Turn on to choose when to require Ctrl/⌘+Enter.')
        : l('选择哪些消息需要按 Ctrl/⌘+Enter 发送。需要组合键时，按 Enter 换行。','Choose when to require Ctrl/⌘+Enter. Enter then adds a line.')}>
        {sendKey !== 'enter' && <Choice title={l('需要组合键的消息','Require Ctrl/⌘+Enter for')} testId="send-key-scope"
          options={[['modified-enter',l('所有消息','All messages')],['multiline',l('仅多行消息','Multiline only')]]}
          value={sendKey} onChange={v => changeKey(v === 'multiline' ? 'multiline' : 'modified-enter')}/>}
        <Toggle title={l('用 Ctrl/⌘+Enter 发送','Send with Ctrl/⌘+Enter')} checked={sendKey !== 'enter'}
          change={enabled => changeKey(enabled ? 'modified-enter' : 'enter')} testId="settings-modified-enter" />
      </SettingRow>
      <FollowupSetting prefs={prefs} onChange={setPrefs} sendKey={sendKey} />
    </div>
  </>;
}
