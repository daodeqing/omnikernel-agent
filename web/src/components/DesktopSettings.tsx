import { useState } from 'react';
import { RotateCcw, Volume2 } from 'lucide-react';
import type { DesktopColors, DesktopPreferences, ThemeMode } from '../../../src/types';
import { desktopDefaults, isFontKey } from '../../../src/desktop-preferences';
import { noticePermission, playNoticeTone, showSystemNotice } from '../lib/desktop-notices';
import { codeFonts, interfaceFonts, schemeColors, withModeFonts } from '../lib/desktop-theme';
import { ThemeTransfer } from './ThemeTransfer';
import { SettingRow, Toggle, Choice, useText } from './SettingRow';

type Props = {
  value: DesktopPreferences;
  theme: ThemeMode;
  onTheme: (mode: ThemeMode) => void;
  onChange: (prefs: DesktopPreferences) => void;
  notificationHeading: React.ReactNode;
};

function colorContrast(a: string, b: string) {
  const luminosity = (color: string) => [1,3,5].map(i => parseInt(color.slice(i, i + 2), 16) / 255)
    .map(n => n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4)
    .reduce((v, n, i) => v + n * [0.2126, 0.7152, 0.0722][i], 0);
  const x = luminosity(a), y = luminosity(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

export function validPalettes(value: DesktopPreferences) {
  return [false, true].every(dark => {
    const colors = { ...schemeColors(dark), ...(dark ? value.darkColors : value.lightColors) };
    return colorContrast(colors.foreground, colors.background) >= 3;
  });
}

function Palette({ value, dark, setDark, onChange }: Pick<Props, 'value'|'onChange'> & {
  dark: boolean; setDark: (dark: boolean) => void;
}) {
  const l = useText();
  const fonts = withModeFonts(value, dark);
  const key = dark ? 'darkColors' : 'lightColors';
  const merged = { ...schemeColors(dark), ...value[key] };
  const presets = [['base', l('默认','Default')], ['paper', l('纸张','Paper')], ['sea', l('海洋','Ocean')]];
  const preset = presets.find(([id]) => {
    const p = schemeColors(dark, id);
    return p.background === merged.background && p.foreground === merged.foreground && p.accent === merged.accent;
  })?.[0] ?? '';
  function adjust(change: Partial<DesktopColors>) {
    const patch = { ...value, [key]: { ...value[key], ...change } };
    if (!value.splitPalette && change.accent) {
      const other = dark ? 'lightColors' : 'darkColors';
      patch[other] = { ...patch[other], accent: change.accent };
    }
    onChange(patch);
  }
  const colors = [
    ['accent',l('强调色','Accent color')],
    ['background',l('背景','Background')],
    ['foreground',l('前景','Foreground')],
  ] as const;
  return <>
    <SettingRow title={l('分别设置浅色和深色模式','Separate light and dark modes')}>
      <Toggle title={l('分别设置浅色和深色模式','Separate light and dark modes')} desktop="splitPalette"
        checked={!!value.splitPalette} change={splitPalette => onChange({ ...value, splitPalette })}/>
    </SettingRow>
    <SettingRow title={value.splitPalette ? l('编辑颜色和字体','Edit colors and fonts') : l('编辑配色','Edit palette')}>
      <div className="chip-filter">
        <button type="button" data-testid="edit-light" aria-pressed={!dark} onClick={() => setDark(false)}>{l('浅色','Light')}</button>
        <button type="button" data-testid="edit-dark" aria-pressed={dark} onClick={() => setDark(true)}>{l('深色','Dark')}</button>
      </div>
    </SettingRow>
    <SettingRow title={l('主题','Theme')}>
      <ThemeTransfer value={value} onChange={onChange} valid={validPalettes}/>
      <Choice title={l('主题','Theme')} testId="color-preset" value={preset}
        options={preset ? presets.map(([id, title]) => [id, title]) : [['',l('自定义','Custom')],...presets.map(([id,title]) => [id,title] as const)]}
        onChange={id => {
          if (!id) return;
          const next = (isDark: boolean) => id === 'base' ? {} : schemeColors(isDark, id);
          onChange(value.splitPalette ? { ...value, [key]: next(dark) }
            : { ...value, darkColors: next(true), lightColors: next(false) });
        }}/>
    </SettingRow>
    <details>
      <summary className="cursor-pointer font-medium">{l('自定义颜色','Custom colors')}</summary>
      <div>
        {colors.map(([field, name]) => <SettingRow key={field} title={name}>
          <label className="color-value"><input type="color" aria-label={name} value={merged[field]}
            data-color={field} onChange={e => adjust({ [field]: e.target.value })} />
            {merged[field].toUpperCase()}</label>
        </SettingRow>)}
      </div>
    </details>
    <div className="palette-preview" style={{ background: merged.background, color: merged.foreground }}>
      <span style={{ fontSize: fonts.interfaceSize, fontFamily: interfaceFonts[fonts.interfaceFont ?? 'system'],
        fontWeight: fonts.interfaceWeight === 'bold' ? 600 : fonts.interfaceWeight === 'medium' ? 500 : 400 }}>
        {l('聊天','Chat')}
      </span><span data-testid="font-preview" style={{ fontSize: fonts.chatFontSize, fontFamily: interfaceFonts[fonts.contentFont ?? 'system'] }}>
        {l('对话正文示例 Aa','Chat text Aa')}
      </span>
      <code style={{ fontSize: fonts.codeSize, fontFamily: codeFonts[fonts.codeFont ?? 'system'], color: merged.accent }}>print("Hello")</code>
    </div>
    {!validPalettes(value) && <p role="alert">{l('文字与背景对比度过低','Low foreground and background contrast')}</p>}
  </>;
}

export function DesktopSettings({ value, onChange, theme, onTheme, notificationHeading }: Props) {
  const l = useText();
  const [permission, setPermission] = useState(noticePermission);
  const [feedback, setFeedback] = useState('');
  const update = (patch: Partial<DesktopPreferences>) => onChange({ ...value, ...patch });
  const [preview, setPreview] = useState<boolean>();
  const dark = preview ?? (theme === 'dark' || (theme === 'system' && !window.matchMedia('(prefers-color-scheme: light)').matches));
  const split = theme !== 'omarchy' && value.splitPalette;
  const fields = split ? withModeFonts(value, dark) : value;
  const changeField = (key: keyof DesktopPreferences, choice: string | number) => {
    if (split && isFontKey(key)) {
      const group = dark ? 'darkFonts' : 'lightFonts';
      update({ [group]: { ...value[group], [key]: choice } });
    } else update({ [key]: choice });
  };
  const enableSystem = async () => {
    try {
      if (noticePermission() === 'default') await Notification.requestPermission();
      const available = noticePermission();
      setPermission(available);
      const ok = available === 'granted' && showSystemNotice(l('桌面通知测试', 'Desktop notification test'));
      update({ systemNotices: ok });
      setFeedback(ok ? l('已发送测试，保存后生效', 'Test sent; save to apply')
        : l('系统通知不可用', 'System notifications unavailable'));
    } catch {
      setPermission(noticePermission());
      setFeedback(l('系统通知不可用', 'System notifications unavailable'));
    }
  };
  const toggle = (key: keyof DesktopPreferences, title: string, help?: string) =>
    <SettingRow title={title} help={help}>
      <Toggle title={title} desktop={key} checked={Boolean(value[key])} change={checked => update({ [key]: checked })} />
    </SettingRow>;
  const select = (key: keyof DesktopPreferences, title: string, options: [string,string][], help?: string) =>
    <SettingRow title={title} help={help}><Choice title={title} desktop={key} value={String(fields[key])} options={options}
      onChange={v => changeField(key, v)}/></SettingRow>;
  const size = (key: 'interfaceSize'|'codeSize'|'chatFontSize', title: string, min: number, max: number) =>
    <SettingRow title={title}><Choice title={title} desktop={key} value={fields[key]}
      options={Array.from({ length: max - min + 1 }, (_,i) => [i+min, (i+min) + ' px'])}
      onChange={v => changeField(key, Number(v))}/></SettingRow>;
  const slider = (key: 'alertVolume'|'contrast', title: string, help?: string) =>
    <SettingRow title={title} help={help}><input type="range" aria-label={title} data-desktop={key} min={0} max={100}
      value={value[key]} onChange={e => update({ [key]: e.target.valueAsNumber })}/><output>{value[key]}</output></SettingRow>;
  const fonts: [string,string][] = [['system', l('系统默认','System')],['sans', l('无衬线','Sans serif')],
    ['serif', l('衬线','Serif')],['mono',l('等宽','Monospace')]];
  return <section data-settings-panel="desktop" className="setting-groups">
    <div>
      <h3>{l('视觉风格','Visual style')}</h3>
      <SettingRow title={l('颜色模式','Color mode')}>
        <Choice title={l('颜色模式','Color mode')} testId="settings-theme" value={theme}
          options={[['system',l('跟随系统','System')],['light',l('浅色','Light')],['dark',l('深色','Dark')],['omarchy','Omarchy']]}
          onChange={v => { setPreview(undefined); onTheme(v as ThemeMode); }} />
      </SettingRow>
      {theme !== 'omarchy' && <Palette value={value} onChange={onChange} dark={dark} setDark={setPreview} />}
      {slider('contrast',l('对比度','Contrast'))}
      {toggle('highContrast',l('提高对比度','Increase contrast'))}
    </div>
    <div>
      <h3>{l('字体','Fonts')}{split && (dark ? l(' · 深色',' · Dark') : l(' · 浅色',' · Light'))}</h3>
      {select('interfaceFont',l('字体','Interface font'), fonts)}
      {select('interfaceWeight',l('界面字体样式','Interface font style'),[['normal',l('常规','Regular')],['medium',l('中等','Medium')],['bold',l('加粗','Bold')]])}
      {size('interfaceSize',l('界面字号','Interface font size'),12,18)}
      {select('contentFont',l('内容字体','Content font'),fonts)}
      {size('chatFontSize',l('内容字体大小','Content font size'),12,22)}
      {select('codeFont',l('代码字体','Code font'),[['system',l('系统默认','System')],['consolas','Consolas'],['jetbrains','JetBrains Mono'],['cascadia','Cascadia Code']])}
      {size('codeSize',l('代码字体大小','Code font size'),10,22)}
      {theme === 'omarchy' && <span data-testid="font-preview" style={{ fontSize: value.chatFontSize }}>{l('对话正文示例 Aa','Chat text Aa')}</span>}
    </div>
    <div>
      <h3>{l('聊天与页面','Chats and pages')}</h3>
      {select('motion',l('减少动态效果','Reduce motion'),[['system',l('跟随系统','System')],['reduce',l('开启','On')],['full',l('关闭','Off')]])}
      {toggle('translucentSidebar',l('半透明侧边栏','Translucent sidebar'))}
      {toggle('wideChat',l('页面全宽显示','Full width pages'))}
      {toggle('showPreviews',l('显示聊天预览','Show chat previews'))}
      {toggle('followReplies',l('自动滚动','Follow replies'))}
      {toggle('collapseCode',l('默认折叠代码块','Collapse code blocks by default'))}
      {toggle('showThinking',l('显示思考摘要','Show reasoning summaries'))}
      {toggle('diffMarkers',l('差异标记','Diff markers'))}
      {toggle('pointerCursor',l('使用指针光标','Use pointer cursor'))}
      {toggle('smartPunctuation',l('智能标点','Smart punctuation'))}
      {toggle('spellcheck',l('拼写检查','Spell check'))}
    </div>
    <div>
      <h3>{l('隐私','Privacy')}</h3>
      {toggle('broadcast',l('主播模式','Broadcast mode'),l('仅遮挡本窗口，原上下文与工具权限不变','Masks this window only; history and tool permissions still apply'))}
      {toggle('blockKeyPaste',l('阻止粘贴密钥','Block credential pastes'),l('仅检查输入文本，不检查附件','Text input only; does not inspect attachments'))}
    </div>
    <div data-notices="" data-section="notifications">
      {notificationHeading}
      {toggle('notifyCompletion',l('轮次完成通知','Turn completion notifications'))}
      {value.notifyCompletion && select('completionWhen', l('提醒时间','When to notify'),
        [['unfocused',l('仅在未聚焦时','Only when unfocused')],['always',l('始终','Always')]])}
      {toggle('notifyApproval',l('启用权限通知','Permission notifications'))}
      {toggle('notifyQuestion',l('启用问题通知','Question notifications'))}
      {select('alertSound',l('通知提示音','Notification sound'),[['off',l('关闭','Off')],['chime',l('提示音','Chime')],['bell',l('铃声','Bell')]])}
      {value.alertSound !== 'off' && <>
        {slider('alertVolume',l('音量','Volume'))}
        <button type="button" className="desk-button" data-testid="sound-preview" onClick={async () => {
          const sent = await playNoticeTone(value);
          setFeedback(sent ? l('已播放提示音','Preview played') : l('播放失败','Playback failed'));
        }}><Volume2 size={16} />{l('试听','Preview')}</button>
      </>}
      {(value.notifyApproval || value.notifyCompletion || value.notifyQuestion) && <>
        {(permission === 'granted' || value.systemNotices) && toggle('systemNotices', l('系统通知','System notifications'))}
        {permission === 'denied' || permission === 'unavailable'
          ? <p>{l('系统通知不可用','System notifications unavailable')}</p>
          : <button className="desk-button" type="button" data-testid="check-notices" onClick={() => void enableSystem()}>
              {l('启用并测试系统通知','Enable and test system notifications')}
            </button>}
      </>}
      {feedback && <p role="status">{feedback}</p>}
    </div>
    <div><button className="desk-button" type="button" data-testid="desktop-reset" onClick={() => {
      setPreview(undefined);
      onTheme('system');
      const next = { ...value };
      for (const key of [
        'lightColors', 'darkColors', 'splitPalette', 'lightFonts', 'darkFonts', 'contrast', 'highContrast',
        'interfaceFont', 'interfaceWeight', 'interfaceSize', 'contentFont', 'chatFontSize', 'codeFont', 'codeSize',
        'motion', 'translucentSidebar', 'wideChat', 'showPreviews', 'followReplies', 'collapseCode', 'showThinking',
        'diffMarkers', 'pointerCursor', 'smartPunctuation', 'spellcheck', 'notifyCompletion', 'completionWhen',
        'notifyApproval', 'notifyQuestion', 'alertSound', 'alertVolume', 'systemNotices',
      ] as const) Object.assign(next, { [key]: desktopDefaults[key] });
      onChange(next);
    }}><RotateCcw size={15} />{l('恢复默认', 'Reset defaults')}</button></div>
  </section>;
}
