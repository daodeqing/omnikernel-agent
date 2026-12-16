import React, { useState } from 'react';
import { Bell, Monitor, ShieldCheck } from 'lucide-react';
import type { DesktopPreferences, ThemeMode } from '../../../src/types';
import { desktopDefaults } from '../../../src/desktop-preferences';
import { noticePermission, showSystemNotice } from '../lib/desktop-notices';
import { useI18n } from '../lib/i18n';

type Props = {
  value: DesktopPreferences;
  theme: ThemeMode;
  onTheme: (mode: ThemeMode) => void;
  onChange: (prefs: DesktopPreferences) => void;
};

export function DesktopSettings({ value, onChange, theme, onTheme }: Props) {
  const { locale, t } = useI18n();
  const l = (zh: string, en: string) => locale === 'en' ? en : zh;
  const [permission, setPermission] = useState(noticePermission);
  const [feedback, setFeedback] = useState('');
  const update = (patch: Partial<DesktopPreferences>) => onChange({ ...value, ...patch });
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
  const section = 'rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3.5 space-y-3';
  const heading = 'flex items-center gap-2 text-sm font-semibold';
  const note = 'text-[11px] leading-relaxed text-[var(--fg-muted)]';
  const button = 'rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-2.5 py-1 text-xs hover:border-[var(--accent)] cursor-pointer';
  const option = (name: Exclude<keyof DesktopPreferences, 'chatFontSize' | 'shortcuts'>, text: string) => (
    <label className="flex items-start gap-2 cursor-pointer text-xs font-medium leading-5">
      <input type="checkbox" className="shrink-0 mt-1 accent-[var(--accent)]" data-desktop={name}
        checked={value[name]} onChange={e => update({ [name]: e.currentTarget.checked })} />
      {text}
    </label>
  );
  return (
    <section data-settings-panel="desktop" className="space-y-3">
      <div className={section}>
        <label className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium">
          {t.settings.themeLabel}
          <select className={button + ' bg-[var(--bg-canvas)]'} data-testid="settings-theme" value={theme}
            onChange={e => onTheme(e.currentTarget.value as ThemeMode)}>
            <option value="system">{l('跟随系统', 'System')}</option>
            <option value="light">{t.settings.themeLight}</option>
            <option value="dark">{t.settings.themeDark}</option>
            <option value="omarchy">{t.settings.themeOmarchy}</option>
          </select>
        </label>
        {theme === 'omarchy' && <p className={note}>{l('同步 Omarchy 配色。没有配色文件时使用深色。', 'Syncs the Omarchy theme. Uses dark colors if the theme file is unavailable.')}</p>}
        {option('highContrast', l('提高对比度', 'Increase contrast'))}
        <p className={note}>{l('加深文字与背景的反差，突出边框和键盘焦点。', 'Make secondary text, borders and keyboard focus easier to see.')}</p>
      </div>
      <div className={section + ' bg-[var(--accent-soft)]'}>
        <h3 className={heading}><ShieldCheck size={16} className="text-[var(--accent)]" />
          {l('主播模式', 'Broadcast mode')}
        </h3>
        {option('broadcast', l('保存后切换到屏幕分享视图', 'Use the screen-sharing view after saving'))}
        <p className={note}>{l(
          '断开电脑控制，仅显示当前对话的文字。隐藏旧消息、侧栏、费用、终端、文件和通知。常见密钥、邮箱和 IP 会替换成占位符，粘贴后可先检查再发送。',
          'Disconnects computer use and shows text from the current chat only. Hides earlier turns, sidebars, costs, terminals, files and notices. Review the masked text before sending.'
        )}</p>
        <p className={note}>{l('可能漏掉敏感内容。仅保护本窗口，仍使用当前会话的历史和工具权限。演示期间不附带自定义指令。退出需要确认。',
          'Detection is imperfect. Only this window is protected. Existing chat context and tool permissions still apply. Personal instructions are omitted. Exiting requires confirmation.')}</p>
      </div>
      <div className={section}>
        {option('blockKeyPaste', l('阻止向普通对话和自定义指令粘贴密钥', 'Block credential pastes in chat and custom instructions'))}
        <p className={note}>{l('仅识别常见格式，不检查附件。含疑似密钥的聊天草稿始终不缓存。主播模式会直接遮挡。',
          'Recognizes common formats in text only. Drafts with detected credentials are never cached. Broadcast mode masks pasted text.')}</p>
      </div>
      <div className={section}>
        <h3 className={heading}><Monitor size={16} />{l('对话显示', 'Chat display')}</h3>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="inline-flex items-center gap-3 text-xs">{l('正文字号', 'Text size')}
            <select data-desktop="chatFontSize" value={value.chatFontSize}
              className="bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-[var(--radius-sm)] px-2 py-1.5"
              onChange={e => update({ chatFontSize: Number(e.target.value) as DesktopPreferences['chatFontSize'] })}>
              {[13, 14, 16, 18].map(size => <option key={size} value={size}>{size} px</option>)}
            </select>
          </label>
          <span data-testid="font-preview" style={{ fontSize: value.chatFontSize }}>{l('对话正文示例 Aa', 'Chat text Aa')}</span>
        </div>
        {option('wideChat', l('宽屏对话', 'Wide chat'))}
        {option('followReplies', l('生成回答时自动滚动到底部', 'Follow replies as they arrive'))}
        <p className={note}>{l('上翻查看旧消息时暂停跟随，回到底部后继续。关闭后可以手动跳到最新消息。',
          'Scrolling up pauses following until you return to the bottom. With this off, jump to the latest message manually.')}</p>
        {option('collapseCode', l('默认折叠对话中的代码块', 'Collapse code blocks in chat by default'))}
        {option('showThinking', l('显示思考摘要', 'Show reasoning summaries'))}
        <p className={note}>{l('只影响显示，不更改推理强度或计费。', 'Display only. This does not change effort or billing.')}</p>
      </div>
      <div className={section}>
        <h3 className={heading}><Bell size={16} />{l('通知', 'Notifications')}</h3>
        <div className="flex gap-x-6 gap-y-2 flex-wrap">
          {option('notifyApproval', l('需要审批时', 'When approval is needed'))}
          {option('notifyCompletion', l('回答完成或出错时', 'When a reply finishes or fails'))}
        </div>
        <p className={note}>{l('窗口内显示简短提醒。窗口在后台时，标题也会提示状态。通知不包含对话内容，主播模式下静音。',
          'Shows short in-app alerts and a title badge in the background. No message content. Muted during broadcasts.')}</p>
        {(value.notifyApproval || value.notifyCompletion) && (
          <div className="space-y-2">
            {permission === 'granted' || value.systemNotices
              ? option('systemNotices', l('窗口不在前台时同时发送系统通知', 'Also send system notifications in the background'))
              : null}
            {permission === 'denied' || permission === 'unavailable' ? (
              <p className={note}>{l('系统通知不可用，窗口提醒仍可用。', 'System notifications unavailable. In-app alerts still work.')}</p>
            ) : <button className={button} type="button" data-testid="check-notices" onClick={() => void enableSystem()}>
              {l('启用并测试系统通知', 'Enable and test system notifications')}
            </button>}
            {feedback && <p role="status" className={note}>{feedback}</p>}
          </div>
        )}
      </div>
      <button className={button} type="button" data-testid="desktop-reset" onClick={() => {
        onTheme('omarchy');
        onChange({ ...desktopDefaults, ...(value.shortcuts ? { shortcuts: value.shortcuts } : {}) });
      }}>
        {l('恢复本页默认值', 'Reset this page')}
      </button>
    </section>
  );
}
