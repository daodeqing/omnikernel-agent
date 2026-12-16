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
    ['accent',l('强调色','Accent color'),l('高亮显示和选中控件的颜色','Highlights and selected controls')],
    ['background',l('背景','Background'),l('应用内容的背景颜色','Background of the app')],
    ['foreground',l('前景','Foreground'),l('主要文本颜色','Primary text color')],
  ] as const;
  return <>
    <SettingRow title={l('分别设置浅色和深色模式','Separate light and dark modes')}
      help={l('分别选择主题、颜色、字体和字号。关闭后使用共用字体，保留各模式的字体设置。','Choose themes, colors, fonts and sizes separately. Turn off to use shared fonts without losing either set.')}>
      <Toggle title={l('分别设置浅色和深色模式','Separate light and dark modes')} desktop="splitPalette"
        checked={!!value.splitPalette} change={splitPalette => onChange({ ...value, splitPalette })}/>
    </SettingRow>
    <SettingRow title={value.splitPalette ? l('编辑颜色和字体','Edit colors and fonts') : l('编辑配色','Edit palette')} help={l('预览其他模式不会改变当前颜色模式。','Preview without changing your current color mode.')}>
      <div className="chip-filter">
        <button type="button" data-testid="edit-light" aria-pressed={!dark} onClick={() => setDark(false)}>{l('浅色','Light')}</button>
        <button type="button" data-testid="edit-dark" aria-pressed={dark} onClick={() => setDark(true)}>{l('深色','Dark')}</button>
      </div>
    </SettingRow>
    <SettingRow title={l('主题','Theme')} help={l('先选择一个预设，再调整颜色和字体','Start with a preset, then customize colors and fonts')}>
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
    {colors.map(([field, name, help]) => <SettingRow key={field} title={name} help={help}>
      <label className="color-value"><input type="color" aria-label={name} value={merged[field]}
        data-color={field} onChange={e => adjust({ [field]: e.target.value })} />
        {merged[field].toUpperCase()}</label>
    </SettingRow>)}
    <div className="palette-preview" style={{ background: merged.background, color: merged.foreground }}>
      <span style={{ fontSize: fonts.interfaceSize, fontFamily: interfaceFonts[fonts.interfaceFont ?? 'system'],
        fontWeight: fonts.interfaceWeight === 'bold' ? 600 : fonts.interfaceWeight === 'medium' ? 500 : 400 }}>
        {l('聊天','Chat')}
      </span><span data-testid="font-preview" style={{ fontSize: fonts.chatFontSize, fontFamily: interfaceFonts[fonts.contentFont ?? 'system'] }}>
        {l('对话正文示例 Aa','Chat text Aa')}
      </span>
      <code style={{ fontSize: fonts.codeSize, fontFamily: codeFonts[fonts.codeFont ?? 'system'], color: merged.accent }}>print("Hello")</code>
    </div>
    {!validPalettes(value) && <p role="alert">{l('前景和背景过于接近，请调整颜色后保存。','Choose more distinct foreground and background colors before saving.')}</p>}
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
      setFeedback(ok ? l('已请求系统显示测试通知。保存设置后生效。', 'Test requested. Save to apply.')
        : l('无法发送系统通知，仍可使用窗口提醒。', 'System notifications unavailable. In-app notices still work.'));
    } catch {
      setPermission(noticePermission());
      setFeedback(l('当前窗口不允许系统通知。', 'System notifications unavailable here.'));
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
      <SettingRow title={l('颜色模式','Color mode')} help={theme === 'omarchy'
        ? l('同步 Omarchy 配色。没有配色文件时使用深色。','Syncs the Omarchy palette. Uses dark colors if unavailable.')
        : l('使用浅色或深色模式，或跟随系统设置','Choose light, dark or system appearance')}>
        <Choice title={l('颜色模式','Color mode')} testId="settings-theme" value={theme}
          options={[['system',l('跟随系统','System')],['light',l('浅色','Light')],['dark',l('深色','Dark')],['omarchy','Omarchy']]}
          onChange={v => { setPreview(undefined); onTheme(v as ThemeMode); }} />
      </SettingRow>
      {theme !== 'omarchy' && <Palette value={value} onChange={onChange} dark={dark} setDark={setPreview} />}
      {slider('contrast',l('对比度','Contrast'),l('调整次要文字和控件的对比度。','Adjust secondary text and borders.'))}
      {toggle('highContrast',l('提高对比度','Increase contrast'),l('优先突出文字、边框和键盘焦点。','Override the slider for stronger borders, text and focus rings.'))}
    </div>
    <div>
      <h3>{l('字体','Fonts')}{split && (dark ? l(' · 深色',' · Dark') : l(' · 浅色',' · Light'))}</h3>
      {select('interfaceFont',l('字体','Interface font'), fonts,l('设置菜单和控件的字体','Font for menus and controls'))}
      {select('interfaceWeight',l('界面字体样式','Interface font style'),[['normal',l('常规','Regular')],['medium',l('中等','Medium')],['bold',l('加粗','Bold')]])}
      {size('interfaceSize',l('界面字号','Interface font size'),12,18)}
      {select('contentFont',l('内容字体','Content font'),fonts)}
      {size('chatFontSize',l('内容字体大小','Content font size'),12,22)}
      {select('codeFont',l('代码字体','Code font'),[['system',l('系统默认','System')],['consolas','Consolas'],['jetbrains','JetBrains Mono'],['cascadia','Cascadia Code']],
        l('如果没有安装所选字体，使用系统等宽字体。','Falls back to a system monospace font if unavailable.'))}
      {size('codeSize',l('代码字体大小','Code font size'),10,22)}
      {theme === 'omarchy' && <span data-testid="font-preview" style={{ fontSize: value.chatFontSize }}>{l('对话正文示例 Aa','Chat text Aa')}</span>}
    </div>
    <div>
      <h3>{l('聊天与页面','Chats and pages')}</h3>
      {select('motion',l('减少动态效果','Reduce motion'),[['system',l('跟随系统','System')],['reduce',l('开启','On')],['full',l('关闭','Off')]])}
      {toggle('translucentSidebar',l('半透明侧边栏','Translucent sidebar'),l('显示应用背景的颜色。','Let the app background show through.'))}
      {toggle('wideChat',l('页面全宽显示','Full width pages'))}
      {toggle('showPreviews',l('显示聊天预览','Show chat previews'))}
      {toggle('followReplies',l('自动滚动','Follow replies'),l('向上滚动时暂停，回到底部后继续。','Scroll up to pause, return to the end to resume.'))}
      {toggle('collapseCode',l('默认折叠代码块','Collapse code blocks by default'))}
      {toggle('showThinking',l('显示思考摘要','Show reasoning summaries'),l('只影响已有摘要的显示。','Show summaries when supplied by the model.'))}
      {toggle('diffMarkers',l('差异标记','Diff markers'),l('在颜色之外显示 +/−。','Show +/− in addition to color.'))}
      {toggle('pointerCursor',l('使用指针光标','Use pointer cursor'))}
      {toggle('smartPunctuation',l('智能标点','Smart punctuation'),l('在普通聊天末尾输入时替换引号、破折号、箭头和数学符号。不会改动粘贴的文本。','Format quotes, dashes, arrows and math symbols in typed prose. Paste stays unchanged.'))}
      {toggle('spellcheck',l('拼写检查','Spell check'),l('使用当前系统或浏览器提供的词典。','Uses available browser or system dictionaries.'))}
    </div>
    <div>
      <h3>{l('隐私','Privacy')}</h3>
      {toggle('broadcast',l('主播模式','Broadcast mode'),l('保存后仅显示本轮文字。隐藏旧消息、文件、终端和通知，断开电脑控制，不附带个人指令。','Show new text only. Hide history, files and notifications, disconnect computer control and omit personal instructions.'))}
      <p>{l('仅保护本窗口。仍使用原聊天上下文和工具权限，敏感内容可能漏检。退出需要确认。','Applies to this window only. History and tool permissions still apply. Masking can miss sensitive text. Confirm to exit.')}</p>
      {toggle('blockKeyPaste',l('阻止粘贴密钥','Block credential pastes'),l('应用于聊天和自定义指令中的常见密钥格式，不检查附件。','Covers common formats in chat and custom instructions. Does not inspect attachments.'))}
    </div>
    <div data-notices="" data-section="notifications">
      {notificationHeading}
      <h3>{l('桌面通知','Desktop notifications')}</h3>
      {toggle('notifyCompletion',l('轮次完成通知','Turn completion notifications'),l('任务完成或出现错误时提醒。','Notify when a reply finishes or fails.'))}
      {value.notifyCompletion && select('completionWhen', l('提醒时间','When to notify'),
        [['unfocused',l('仅在未聚焦时','Only when unfocused')],['always',l('始终','Always')]])}
      {toggle('notifyApproval',l('启用权限通知','Permission notifications'),l('当对话中需要你批准时显示提醒','Show a reminder when your approval is needed'))}
      {toggle('notifyQuestion',l('启用问题通知','Question notifications'),l('需求访谈中有新问题等待回答时提醒','Notify when a requirements interview is waiting for your answer'))}
      {select('alertSound',l('通知提示音','Notification sound'),[['off',l('关闭','Off')],['chime',l('提示音','Chime')],['bell',l('铃声','Bell')]])}
      {value.alertSound !== 'off' && <>
        {slider('alertVolume',l('音量','Volume'))}
        <button type="button" className="desk-button" data-testid="sound-preview" onClick={async () => {
          const sent = await playNoticeTone(value);
          setFeedback(sent ? l('已播放提示音。','Preview played.') : l('请检查音量、主播模式或应用声音权限。','Check volume, broadcast mode or audio permissions.'));
        }}><Volume2 size={16} />{l('试听','Preview')}</button>
      </>}
      {(value.notifyApproval || value.notifyCompletion || value.notifyQuestion) && <>
        {(permission === 'granted' || value.systemNotices) && toggle('systemNotices', l('系统通知','System notifications'),
          l('窗口不在前台时同时发送系统通知。','Show system notifications when the app is in the background.'))}
        {permission === 'denied' || permission === 'unavailable'
          ? <p>{l('系统通知不可用，仍可使用窗口提醒。','System notifications unavailable. In-app alerts still work.')}</p>
          : <button className="desk-button" type="button" data-testid="check-notices" onClick={() => void enableSystem()}>
              {l('启用并测试系统通知','Enable and test system notifications')}
            </button>}
      </>}
      {feedback && <p role="status">{feedback}</p>}
      <p>{l('通知不包含对话内容。主播模式下静音。','Alerts contain no chat text. Muted during broadcasts.')}</p>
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
    }}><RotateCcw size={15} />{l('恢复外观和通知默认值', 'Reset appearance and notifications')}</button></div>
  </section>;
}
