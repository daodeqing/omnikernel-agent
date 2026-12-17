import { systemLanguage } from '../lib/input-preferences';
import type { SendKey, BootstrapPayload, GatewayEndpoint, AppLocale, ConversationPreferences, DesktopPreferences, PermissionMode } from '../../../src/types';
import { effortLevels } from '../../../src/conversation-preferences';
import { DirectoryField } from './ProjectDialog';
import { FollowupSetting } from './ConversationSettings';
import { effortLabel } from './SessionControls';
import { SpeedSetting } from './SpeedSetting';
import { Choice, SettingRow, Toggle, useText } from './SettingRow';

export function GeneralSettings({ terminalFamily, defaultFolder, value, onChange, language, setLanguage, sendKey, changeKey,
  permission, setPermission, prefs, setPrefs, gateway, gateways, model, plugins, changePlugins, login, changeLogin }: {
  terminalFamily: BootstrapPayload['terminalFamily']; defaultFolder?: string;
  plugins: boolean; changePlugins: (v: boolean) => void;
  login?: boolean | 'error'; changeLogin: (v: boolean) => void;
  gateway?: GatewayEndpoint; gateways?: GatewayEndpoint[]; model: string;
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
  const toggle = (key: keyof DesktopPreferences, title: string, help?: string) =>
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
        <SettingRow title={scope}>
          <select data-default-permission aria-label={scope} value={permission} onChange={e => setPermission(e.target.value as PermissionMode)}>
            <option value="readonly">{l('只读','Read only')}</option>
            <option value="workspace">{l('工作区','Workspace')}</option>
            <option value="auto">{l('自动','Auto')}</option>
          </select>
        </SettingRow>
        <p>{permission === 'auto' ? l('自动执行常规任务，高危删除、越界写入与外发仍需批准。','Routine tasks run automatically; high-risk, out-of-workspace, and external actions still require approval.')
          : permission === 'workspace' ? l('可读写工作区文件，运行命令需批准。','Read and edit workspace files; commands require approval.')
          : l('仅读取文件，写入、编辑和命令均需批准。','Read only; every write, edit, and command requires approval.')}</p>
      </div>
    </div>
    <div>
      <h3>{l('常规','General')}</h3>
      <SettingRow title={folder} stack>
        <div title={defaultFolder || undefined} className="w-full">
          <DirectoryField label={folder} placeholder={l('默认工作区','Default workspace')}
            value={value.independentFolder ?? ''} onChange={independentFolder => update({ independentFolder })} />
        </div>
      </SettingRow>
      {login !== undefined && <SettingRow title={fileLocation}>
        <Choice title={fileLocation} desktop="fileLocation" value={value.fileLocation}
          options={[['app','OmniKernel'],['manager',l('系统文件管理器','System file manager')]]}
          onChange={v => update({fileLocation: v === 'manager' ? 'manager' : 'app'})}/>
      </SettingRow>}
      <SettingRow title={shell}>
        <Choice title={shell} desktop="terminalShell" value={value.terminalShell} disabled={!terminalFamily}
          options={terminalFamily === 'windows'
            ? [['default',l('系统默认','System')],['powershell','Windows PowerShell'],['cmd','cmd.exe']]
            : [['default',l('系统默认','System')],['sh','/bin/sh'],['bash','/bin/bash']]}
          onChange={v => update({ terminalShell: v as DesktopPreferences['terminalShell'] })}/>
      </SettingRow>
      <SettingRow title={appLanguage}>
        <Choice title={appLanguage} value={value.followLanguage ? 'auto' : language} testId="settings-locale-select"
          options={[['auto',l('自动检测','Auto-detect')],['zh-CN','简体中文'],['en','English']]}
          onChange={v => {
            update({ followLanguage: v === 'auto' });
            setLanguage(v === 'auto' ? systemLanguage() : v === 'en' ? 'en' : 'zh-CN');
          }}/>
      </SettingRow>
      <SettingRow title={name}>
        <input type="text" aria-label={name} maxLength={60} data-desktop="localName" value={value.localName ?? ''}
          placeholder={l('本机','Local')} onChange={e => update({ localName: e.target.value })}/>
      </SettingRow>
      <SettingRow title={startup}>
        <Choice title={startup} desktop="startup" value={value.startup} options={[['last',l('上次的聊天','Last chat')],
          ['new',l('新建独立聊天','New standalone chat')],['projects',l('项目','Projects')]]}
          onChange={v => update({ startup: v as DesktopPreferences['startup'] })}/>
      </SettingRow>
      {toggle('fullView',l('默认使用完整视图','Use full view by default'))}
      {login !== undefined && <SettingRow title={atLogin}>
        {login === 'error' ? <small role="status">{l('无法读取系统启动项','Cannot read login items')}</small>
          : <Toggle title={atLogin} testId="launch-at-login" checked={login} change={changeLogin}/>}
      </SettingRow>}
      <SettingRow title={archive}>
        <Choice title={archive} desktop="autoArchiveDays" value={value.autoArchiveDays}
          options={([0,7,30,90] as const).map(n => [n,n ? n + l(' 天',' days') : l('关闭','Off')])}
          onChange={v => update({ autoArchiveDays: Number(v) as DesktopPreferences['autoArchiveDays'] })}/>
      </SettingRow>
      <SpeedSetting gateway={gateway} gateways={gateways} model={model} value={prefs.speed} onChange={speed => setPrefs({ ...prefs, speed })} />
      <SettingRow title={l('可用推理级别','Available reasoning levels')} stack>
        <div className="chip-filter" data-testid="effort-levels">
          {effortLevels.map(level => <button key={level} data-level={level} type="button" aria-pressed={levels.includes(level)}
            onClick={() => update({ reasoningLevels: effortLevels.filter(x => x === level ? !levels.includes(x) : levels.includes(x)) })}>
            {effortLabel(level,l('zh','en') === 'en')}</button>)}
        </div>
      </SettingRow>
      <SettingRow title={persistent}
        help={l('仅限 GPT-6.3 Astra Responses（最长 24h），可能增加费用。',
          'GPT-6.3 Astra Responses only (up to 24h); may increase cost.')}>
        <Toggle title={persistent} pref="persistent" checked={!!prefs.persistent} change={persistent => setPrefs({ ...prefs, persistent })}/>
      </SettingRow>
      <SettingRow title={pluginsLabel} help={l('关闭会卸载已注册扩展，重开需手动重载。',
        'Disabling unloads extensions; reload manually after re-enabling.')}>
        <Toggle title={pluginsLabel} testId="allow-plugins" checked={plugins} change={changePlugins}/>
      </SettingRow>
      {toggle('homeSuggestions',l('首页建议','Home suggestions'))}
    </div>
    <div>
      <h3>{l('编辑器','Editor')}</h3>
      {toggle('predictions',l('显示预测消息','Show predicted messages'))}
      {toggle('plainText',l('纯文本编辑器','Plain text editor'))}
      {toggle('contextMeter',l('显示上下文使用情况','Show context usage'))}
      <SettingRow title={l('发送消息','Send message')}>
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
