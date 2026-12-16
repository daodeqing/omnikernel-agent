import React, { useEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { useI18n } from '../lib/i18n';
import { actions, defaultBindings, type DesktopBindings } from '../../../src/desktop-shortcuts';
import { shortcutLabels } from './ShortcutSettings';
import type { SettingsTab } from './GatewaySettings';

// Only static labels and validated shortcut choices. Never index API credentials, personal prompts, URLs, chat
// content or log lines. A match only moves focus, never triggers the action.
type Entry = readonly [SettingsTab, string, string, string, string];
const entries: Entry[] = [
  ['desktop', '[data-desktop=broadcast]', '主播模式', 'Broadcast mode', '桌面与隐私 直播 屏幕共享 共享屏幕 演示 隐私 遮挡 防窥 脱敏 streamer screen sharing privacy'],
  ['desktop', '[data-desktop=chatFontSize]', '对话正文字号', 'Chat text size', '字体 大小 放大 显示 font size'],
  ['desktop', '[data-desktop=wideChat]', '宽屏对话', 'Wide chat', '铺满 阅读 对话宽度 宽屏模式 widescreen width'],
  ['desktop', '[data-desktop=followReplies]', '自动滚动', 'Follow replies', '滚屏 跟随 生成 阅读 最新消息 auto scroll'],
  ['desktop', '[data-desktop=collapseCode]', '默认折叠代码块', 'Collapse code blocks', '展开 收起 代码折叠 fold snippets'],
  ['desktop', '[data-desktop=showThinking]', '显示思考摘要', 'Reasoning summaries', '显示推理 折叠 隐藏 thinking'],
  ['desktop', '[data-desktop=notifyCompletion]', '回答完成或出错时提醒', 'Completion and error alerts', '系统通知 任务通知 桌面通知 提醒 弹窗 notifications'],
  ['desktop', '[data-desktop=notifyApproval]', '审批提醒', 'Approval alerts', '通知 确认 permissions alerts notifications'],
  ['conversation', '[data-pref=style]', '回答风格', 'Response style', '对话与执行 语气 语调 个性化 简洁 技术 分步 personality tone'],
  ['conversation', '[data-pref=instructions]', '自定义指令', 'Custom instructions', '系统提示词 个人指令 个性化 prompt'],
  ['conversation', '[data-pref=instructionsEnabled]', '暂停或启用自定义指令', 'Enable custom instructions', '关闭个人指令 暂停指令 disable personalization'],
  ['conversation', '[data-pref=busySendMode]', '忙时发送方式', 'Send while busy', '排队 插话 排队消息 打断 queue steer interrupt'],
  ['conversation', '[data-pref=reasoningEffort]', '推理强度', 'Reasoning effort', '思考深度 effort thinking'],
  ['conversation', '[data-pref=maxOutputTokens]', '单次输出上限', 'Output token limit', 'Token 长度 截断 max tokens'],
  ['conversation', '[data-pref=compactAtTokens]', '自动压缩阈值', 'Context compaction', '上下文 token compact'],
  ['conversation', '[data-pref=reviewAgentChanges]', '逐次审核文件修改和命令', 'Review file changes and commands', '严格模式 权限 审批 确认 执行 安全 手动 strict mode review shell terminal'],
  ['conversation', '[data-pref=memoryTools]', '模型记忆工具', 'Memory tools', '记忆开关 隐私 memory recall'],
  ['conversation', '[data-pref=sideQuestionContext]', '临时提问时引用最近的消息', 'Side question context', '临时侧问引用当前分支 btw 临时对话 历史 隐私 temporary'],
  ['conversation', '[data-pref=swarmConcurrency]', '子代理并发上限', 'Concurrent agents', 'swarm 多代理 并行 协作 concurrency'],
  ['conversation', '[data-pref=swarmTurns]', '每个子代理调用次数', 'Model calls per agent', 'swarm 多代理 轮数 限制 turns'],
  ['providers', '[data-testid=ecpa-preset]', '接入 ECPA 代理', 'ECPA preset', 'codex cli proxy api cliproxyapi responses 8317'],
  ['providers', '[data-testid=session-keys]', '仅本次运行保存密钥', 'Keep keys in memory', '临时密钥 RAM credentials storage'],
  ['providers', '[data-testid=gateway-url]', '模型接口地址', 'Gateway URL', 'OpenAI Anthropic 网关 协议 API base url endpoint'],
  ['providers', '[data-testid=gateway-key]', '模型密钥', 'API keys', 'key 多密钥 多 Key 密码 token credentials'],
  ['desktop', '[data-desktop=blockKeyPaste]', '阻止粘贴密钥', 'Block credential pastes', '粘贴拦截 密钥保护 泄漏 剪贴板 安全 clipboard secrets key paste guard'],
  ['providers', '[data-testid=probe-drafts]', '获取模型', 'Get models', '探测模型列表 Probe model catalog 连接测试 模型列表 models'],
  ['providers', '[data-testid=check-chat]', '试发一条', 'Send test message', '真实调用 权限 连通性 测试对话 试发 扣费 permission test chat'],
  ['providers', '[data-testid=toggle-playground]', '离线演示', 'Offline demo', '本地演示 模拟体验 免费 试用 playground'],
  ['providers', '[data-testid=ttl-provider]', '本地模型服务', 'Local models', '驻留控制 空闲后卸载 本地模型驻留 ollama 本地模型 常驻 回收 空闲 LM Studio TTL'],
  ['routing', '[data-role-model=chat]', '默认聊天模型', 'Default chat model', '模型分工与默认对话模型 Model routing 默认角色 网关 routing profile default model'],
  ['routing', '[data-role-model=reviewer]', '审查模型', 'Review model', 'review 评审 reviewer'],
  ['capabilities', '[data-testid=settings-doc-parser-mode]', '文档解析', 'Document parser', '解析器模式 解析方式 内置解析器 PDF Docling OCR 附件 能力与工具源'],
  ['capabilities', '[data-testid=settings-web-search-mode]', '联网搜索', 'Web search', '联网搜索源 Web search source 搜索引擎 检索方式 searxng mcp 允许域名 白名单'],
  ['capabilities', '[data-testid=settings-voice-enabled-toggle]', '语音输入', 'Voice input', '语音适配 转写后端 语音识别方式 听写 麦克风 录音 转写 whisper stt microphone speech'],
  ['integrations', '[data-testid=settings-mcp-apps-toggle]', 'MCP 应用', 'MCP Apps', 'extensions 扩展'],
  ['integrations', '[data-testid=settings-im-bridge-toggle]', '消息通道', 'IM bridge', '消息应用 集成与通道 IM 集成'],
  ['integrations', '[data-testid=settings-a2a-bridge-toggle]', 'A2A 集成', 'A2A bridge', 'A2A 通道'],
  ['safety', '[data-default-permission]', '新会话默认权限', 'Default permissions', '只读 工作区 自动 approval read only'],
  ['desktop', '[data-testid=settings-theme]', '主题', 'Theme', '主题与外观 theme and appearance 安全与外观 omarchy 跟随系统 深色 浅色 亮色 暗色 dark light system'],
  ['desktop', '[data-desktop=highContrast]', '提高对比度', 'Increase contrast', '高对比 无障碍 辅助功能 high contrast accessibility'],
  ['safety', '[data-testid=settings-locale-select]', '界面语言', 'Language', '中文 英文 English locale'],
  ['safety', '[data-testid=settings-modified-enter]', '发送快捷键', 'Send shortcut', '换行 回车 ctrl enter keyboard'],
  ['safety', '[data-testid=settings-budget]', '每日预算', 'Daily budget', '花费 金额 美元 限额 费用 成本 cost USD'],
  ['safety', '[data-testid=settings-strict-budget-toggle]', '严格预算', 'Strict budget', '费用 计费 未定价 limit'],
  ['safety', '[data-testid=pricing-editor] summary', '自定义模型价格', 'Custom model prices', '定价 计费 单价 缓存 费用 价格表 pricing cost'],
  ['safety', '[data-testid=settings-default-honest-toggle]', '优先提示任务受阻的原因', 'Explain blockers first', '默认求真模式 Honesty by default 求真 严格 honest strict'],
  ['safety', '[data-testid=settings-redaction]', '发送前脱敏', 'Redact before sending', '敏感信息 隐私 遮挡 PII privacy redaction'],
  ['capabilities', '[data-testid=settings-open-skills]', '技能', 'Skills', 'skill.md skill folders 技能目录 信任'],
  ['capabilities', '[data-testid=settings-open-browser]', '浏览器', 'Browser', '网页 隔离受控浏览器 browser control'],
  ['capabilities', '[data-testid=settings-open-computer]', '电脑控制', 'Computer control', '桌面操控 桌面控制 电脑操控 computer use livepilot'],
  ['diagnostics', '[data-testid=settings-log-query]', '运行日志', 'Runtime logs', '诊断 排错 debug daemon'],
];

const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[\s_/-]+/g, '');
export function SettingsSearch({ tabs, onPick, bindings = defaultBindings }: {
  bindings?: DesktopBindings;
  tabs: { id: SettingsTab; label: string }[];
  onPick: (tab: SettingsTab, selector: string) => void;
}) {
  const { locale } = useI18n();
  const en = locale === 'en';
  const [value, setValue] = useState('');
  const [cursor, setCursor] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const terms = value.trim().split(/\s+/).map(normalize).filter(Boolean);
  const shortcuts: Entry[] = actions.map(action => {
    const key = bindings[action];
    const [zh, english] = shortcutLabels[action];
    const hint = key ? ' · ' + key : '';
    return ['shortcuts', '[data-shortcut=' + action + ']', zh + hint, english + hint,
      '快捷键 自定义快捷键 绑定 改键 解绑 按键 keyboard shortcuts keybindings hotkeys ' +
      (action === 'temporary' ? '临时聊天按键 无痕 多轮 临时窗口 temporary chat shortcut ' : '') +
      (key || '未绑定 unbound')];
  });
  const searchSet = /^(?:快捷键|keyboardshortcuts|shortcuts|hotkeys|改键)$/i.test(normalize(value))
    ? shortcuts : [...entries, ...shortcuts];
  const hits = terms.length === 0 ? [] : searchSet.filter(([tab, , zh, english, more]) => {
    const all = normalize([zh, english, more, tab, tabs.find(item => item.id === tab)?.label].join(' '));
    return terms.every(word => all.includes(word));
  });
  const clear = () => { setValue(''); setCursor(0); };
  const pick = (entry?: Entry) => {
    if (!entry) return;
    onPick(entry[0], entry[1]);
    clear();
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!e.isComposing && (e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        input.current?.focus();
        input.current?.select();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  useEffect(() => {
    list.current?.children[cursor]?.scrollIntoView({ block: 'nearest' });
  }, [cursor]);
  const active = terms.length > 0;
  return (
    <div className="relative ml-auto min-w-0 w-56 sm:w-72" onBlur={e => {
      if (!e.currentTarget.contains(e.relatedTarget)) clear();
    }}>
      <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--fg-muted)] pointer-events-none" />
      <input ref={input} type="search" role="combobox" aria-autocomplete="list" autoComplete="off" spellCheck={false}
        aria-label={en ? 'Search settings' : '搜索设置'} data-testid="settings-search"
        aria-expanded={active} aria-controls="settings-matches"
        aria-activedescendant={active && hits.length ? 'setting-match-' + cursor : undefined}
        placeholder={en ? 'Search settings · Ctrl+F' : '搜索设置 · Ctrl+F'}
        value={value} onChange={e => { setValue(e.currentTarget.value); setCursor(0); }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing || e.keyCode === 229 || !value) return;
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); clear(); }
          if (e.key === 'Enter') { e.preventDefault(); pick(hits[cursor]); }
          if (hits.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            setCursor((cursor + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length);
          }
        }}
        className="w-full rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] pl-8 pr-2 py-1.5 text-xs outline-none focus:border-[var(--accent)]" />
      {active && (
        <div id="settings-matches" ref={list} role="listbox"
          className="absolute z-20 right-0 top-full mt-1 w-80 max-w-[70vw] max-h-[42vh] p-1 overflow-y-auto bg-[var(--bg-elevated)] border border-[var(--border-strong)] rounded-[var(--radius-md)] shadow-[var(--shadow-lg)]">
          {hits.length === 0 && <div className="text-xs text-[var(--fg-muted)] p-3">{en ? 'No matching settings' : '没有匹配的设置'}</div>}
          {hits.map(([tab, selector, zh, english], i) => (
            <button key={selector} role="option" id={'setting-match-' + i} type="button" tabIndex={-1}
              aria-selected={i === cursor} onMouseDown={e => e.preventDefault()} onClick={() => pick(hits[i])}
              className={'w-full flex items-center justify-between gap-2 text-xs text-left rounded-[var(--radius-sm)] px-2.5 py-2 cursor-pointer hover:bg-[var(--accent-soft)] ' +
                (i === cursor ? 'text-[var(--accent)] bg-[var(--accent-soft)]' : 'text-[var(--fg-primary)]')}>
              <span>{en ? english : zh}</span>
              <span className="text-[10px] text-[var(--fg-muted)] text-right">{tabs.find(item => item.id === tab)?.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
