import React, { useEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { useI18n } from '../lib/i18n';
import { actions, defaultBindings, type DesktopBindings } from '../../../src/desktop-shortcuts';
import { shortcutLabels } from './ShortcutSettings';
import type { SettingsPage } from './SettingsNavigation';

// Only static labels and validated shortcut choices. Never index API credentials, personal prompts, URLs, chat
// content or log lines. A match only moves focus, never triggers the action.
type Entry = readonly [SettingsPage, string, string, string, string];
const entries: Entry[] = [
  ['desktop', '[data-desktop=broadcast]', '主播模式', 'Broadcast mode', '桌面与隐私 直播 屏幕共享 共享屏幕 演示 隐私 遮挡 防窥 脱敏 streamer screen sharing privacy'],
  ['desktop', '[data-desktop=chatFontSize]', '对话正文字号', 'Chat text size', '字体 大小 放大 显示 font size 内容字体大小 content font size'],
  ['desktop', '[data-desktop=wideChat]', '宽屏对话', 'Wide chat', '铺满 阅读 对话宽度 宽屏模式 widescreen width 页面全宽显示 full width pages'],
  ['desktop', '[data-desktop=followReplies]', '自动滚动', 'Follow replies', '滚屏 跟随 生成 阅读 最新消息 auto scroll'],
  ['desktop', '[data-desktop=collapseCode]', '默认折叠代码块', 'Collapse code blocks', '展开 收起 代码折叠 fold snippets'],
  ['desktop', '[data-desktop=showThinking]', '显示思考摘要', 'Reasoning summaries', '显示推理 折叠 隐藏 thinking'],
  ['notifications', '[data-desktop=notifyCompletion]', '回答完成或出错时提醒', 'Completion and error alerts', '通知 系统通知 任务通知 桌面通知 提醒 弹窗 notifications 轮次完成通知 提醒时间 仅在未聚焦时 turn completion notifications when to notify'],
  ['notifications', '[data-desktop=notifyApproval]', '审批提醒', 'Approval alerts', '通知 确认 permissions alerts notifications 启用权限通知 permission notifications'],
  ['conversation', '[data-pref=style]', '回答风格', 'Response style', '对话与执行 语气 语调 个性化 简洁 技术 分步 personality tone 基础风格和语气 base style and tone'],
  ['conversation', '[data-pref=instructions]', '自定义指令', 'Custom instructions', '系统提示词 个人指令 个性化 prompt'],
  ['conversation', '[data-pref=instructionsEnabled]', '暂停或启用自定义指令', 'Enable custom instructions', '关闭个人指令 暂停指令 disable personalization'],
  ['safety', '[data-pref=busySendMode]', '忙时发送方式', 'Send while busy', '排队 插话 排队消息 打断 queue steer interrupt 后续消息处理方式 follow-up behavior'],
  ['configuration', '[data-pref=reasoningEffort]', '推理强度', 'Reasoning effort', '思考深度 effort thinking'],
  ['configuration', '[data-pref=maxOutputTokens]', '单次输出上限', 'Output token limit', 'Token 长度 截断 max tokens'],
  ['configuration', '[data-pref=compactAtTokens]', '自动压缩阈值', 'Context compaction', '上下文 token compact'],
  ['configuration', '[data-pref=reviewAgentChanges]', '逐次审核文件修改和命令', 'Review file changes and commands', '严格模式 权限 审批 确认 执行 安全 手动 strict mode review shell terminal 批准策略 approval policy'],
  ['conversation', '[data-pref=memoryTools]', '模型记忆工具', 'Memory tools', '记忆开关 隐私 memory recall 启用记忆 enable memory'],
  ['conversation', '[data-pref=sideQuestionContext]', '临时提问时引用最近的消息', 'Side question context', '临时侧问引用当前分支 btw 临时对话 历史 隐私 temporary'],
  ['configuration', '[data-pref=swarmConcurrency]', '子代理并发上限', 'Concurrent agents', 'swarm 多代理 并行 协作 concurrency'],
  ['configuration', '[data-pref=swarmTurns]', '每个子代理调用次数', 'Model calls per agent', 'swarm 多代理 轮数 限制 turns'],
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
  ['capabilities', '[data-testid=settings-web-search-mode]', '联网搜索', 'Web search', '联网搜索源 Web search source 搜索引擎 检索方式 searxng mcp 允许域名 白名单 网页搜索'],
  ['capabilities', '[data-testid=settings-voice-enabled-toggle]', '语音输入', 'Voice input', '语音适配 转写后端 语音识别方式 听写 麦克风 录音 转写 whisper stt microphone speech'],
  ['integrations', '[data-testid=settings-mcp-apps-toggle]', 'MCP 应用', 'MCP Apps', 'extensions 扩展'],
  ['integrations', '[data-testid=settings-im-bridge-toggle]', '消息通道', 'IM bridge', '消息应用 集成与通道 IM 集成'],
  ['integrations', '[data-testid=settings-a2a-bridge-toggle]', 'A2A 集成', 'A2A bridge', 'A2A 通道'],
  ['safety', '[data-default-permission]', '新会话默认权限', 'Default permissions', '只读 工作区 自动 approval read only 默认权限 沙盒设置 sandbox'],
  ['desktop', '[data-testid=settings-theme]', '主题', 'Theme', '主题与外观 theme and appearance 安全与外观 omarchy 跟随系统 深色 浅色 亮色 暗色 dark light system 颜色模式 color mode'],
  ['desktop', '[data-desktop=highContrast]', '提高对比度', 'Increase contrast', '高对比 无障碍 辅助功能 high contrast accessibility'],
  ['safety', '[data-testid=settings-locale-select]', '界面语言', 'Language', '中文 英文 English locale 应用语言 app language 自动检测 auto-detect'],
  ['safety', '[data-testid=settings-modified-enter]', '发送快捷键', 'Send shortcut', '换行 回车 ctrl enter keyboard 发送消息 send message 多行消息 multiline'],
  ['safety', '[data-testid=settings-budget]', '每日预算', 'Daily budget', '花费 金额 美元 限额 费用 成本 cost USD'],
  ['safety', '[data-testid=settings-strict-budget-toggle]', '严格预算', 'Strict budget', '费用 计费 未定价 limit'],
  ['safety', '[data-testid=pricing-editor] summary', '自定义模型价格', 'Custom model prices', '定价 计费 单价 缓存 费用 价格表 pricing cost'],
  ['safety', '[data-testid=settings-default-honest-toggle]', '优先提示任务受阻的原因', 'Explain blockers first', '默认求真模式 Honesty by default 求真 严格 honest strict'],
  ['safety', '[data-testid=settings-redaction]', '发送前脱敏', 'Redact before sending', '敏感信息 隐私 遮挡 PII privacy redaction'],
  ['capabilities', '[data-testid=settings-open-skills]', '技能', 'Skills', 'skill.md skill folders 技能目录 信任'],
  ['capabilities', '[data-testid=settings-open-browser]', '浏览器', 'Browser', '网页 隔离受控浏览器 browser control'],
  ['capabilities', '[data-testid=settings-open-computer]', '电脑控制', 'Computer control', '桌面操控 桌面控制 电脑操控 computer use livepilot'],
  ['diagnostics', '[data-testid=settings-log-query]', '运行日志', 'Runtime logs', '诊断 排错 debug daemon'],
  ['safety', '.directory-field input', '项目外聊天文件夹', 'Standalone chat folder', '工作目录 workspace'],
  ['safety', '[data-desktop=terminalShell]', '集成终端 Shell', 'Integrated terminal shell', 'powershell cmd bash'],
  ['safety', '[data-desktop=localName]', '显示名称', 'Display name', '名称 头像 本机 profile'],
  ['safety', '[data-desktop=startup]', '启动界面', 'Start screen', '启动时 默认打开 startup last'],
  ['safety', '[data-desktop=fullView]', '默认使用完整视图', 'Use full view by default', '文件面板 full view'],
  ['safety', '[data-desktop=autoArchiveDays]', '自动归档不活跃的聊天', 'Auto-archive inactive chats', '过期 days'],
  ['safety', '[data-pref=speed]', '速度', 'Speed', '快速模式 标准 服务商默认 fast priority service tier'],
  ['safety', '[data-level]', '可用推理级别', 'Available reasoning levels', '强度筛选 model picker effort'],
  ['safety', '[data-pref=persistent]', 'Persistent 模式', 'Persistent mode', '持续处理 长任务 时钟 Astra'],
  ['safety', '[data-testid=allow-plugins]', '允许使用插件', 'Allow plugins', '本地插件扩展 ts_extensions'],
  ['safety', '[data-desktop=homeSuggestions]', '首页建议', 'Home suggestions', '项目建议 任务 文件 建议 tasks'],
  ['safety', '[data-desktop=predictions]', '显示预测消息', 'Show predicted messages', '自动补全 tab autocomplete'],
  ['safety', '[data-desktop=plainText]', '纯文本编辑器', 'Plain text editor', 'Markdown 链接'],
  ['safety', '[data-desktop=contextMeter]', '显示上下文使用情况', 'Show context usage', '上下文上限 token 占用'],
  ['desktop', '[data-testid=theme-import]', '导入主题', 'Import theme', '配色 JSON 粘贴 paste theme'],
  ['desktop', '[data-testid=theme-copy]', '复制主题', 'Copy theme', '分享配色 JSON share theme'],
  ['desktop', '[data-testid=color-preset]', '预设主题', 'Theme preset', '配色 纸张'],
  ['desktop', '[data-desktop=splitPalette]', '分别设置浅色和深色模式', 'Separate light and dark modes', '颜色'],
  ['desktop', '[data-color=accent]', '强调色', 'Accent color', '高亮色'],
  ['desktop', '[data-color=background]', '背景', 'Background', '背景色'],
  ['desktop', '[data-color=foreground]', '前景', 'Foreground', '墨迹颜色 文本颜色'],
  ['desktop', '[data-desktop=contrast]', '对比度', 'Contrast', '文字 控件'],
  ['desktop', '[data-desktop=interfaceFont]', '界面字体', 'Interface font', '菜单 控件'],
  ['desktop', '[data-desktop=interfaceWeight]', '界面字体样式', 'Interface font style', '文字 粗细 weight'],
  ['desktop', '[data-desktop=interfaceSize]', '界面字号', 'Interface font size', '基础字号'],
  ['desktop', '[data-desktop=contentFont]', '内容字体', 'Content font', '聊天字体 正文'],
  ['desktop', '[data-desktop=codeFont]', '代码字体', 'Code font', '等宽'],
  ['desktop', '[data-desktop=codeSize]', '代码字体大小', 'Code font size', '代码字号'],
  ['desktop', '[data-desktop=motion]', '减少动态效果', 'Reduce motion', '动画 animations'],
  ['desktop', '[data-desktop=translucentSidebar]', '半透明侧边栏', 'Translucent sidebar', '透明度'],
  ['desktop', '[data-desktop=showPreviews]', '显示聊天预览', 'Show chat previews', '侧栏预览'],
  ['desktop', '[data-desktop=diffMarkers]', '差异标记', 'Diff markers', '加减号'],
  ['desktop', '[data-desktop=pointerCursor]', '使用指针光标', 'Use pointer cursor', '鼠标 mouse'],
  ['desktop', '[data-desktop=smartPunctuation]', '智能标点', 'Smart punctuation', '引号 破折号 箭头'],
  ['desktop', '[data-desktop=spellcheck]', '拼写检查', 'Spell check', '字典 dictionary'],
  ['notifications', '[data-desktop=notifyQuestion]', '启用问题通知', 'Question notifications', '访谈 interview'],
  ['notifications', '[data-desktop=alertSound]', '通知提示音', 'Notification sound', '试听 音量 volume'],
  ['notifications', '[data-notices]', '系统通知', 'System notifications', '未聚焦时 permissions'],
  ['voice', '[data-desktop=readAloud]', '朗读', 'Read aloud', '阅读 朗读速度 朗读声音 本机语音 voice playback'],
  ['configuration', '[data-testid=allow-web-search]', '允许网页搜索', 'Allow web search', '设置搜索源 网络访问'],
  ['conversation', '[data-testid=allow-local-search]', '资料空间搜索', 'Workspace search', '本地检索 知识库 rag'],
  ['configuration', '[data-testid=configure-permissions]', '沙盒设置', 'Sandbox settings', '命令执行权限'],
  ['configuration', '[data-testid=check-workspace-tools]', '检查工具', 'Check tools', '工作空间工具 终端诊断 Node.js SQLite Python PTY'],
  ['configuration', '[data-config-toggle]', '配置范围', 'Configuration scope', '查看配置 智能体配置 config'],
  ['configuration', '[data-pref=reasoningSummary]', '推理摘要', 'Reasoning summary', '自动摘要 Responses 模型'],
  ['configuration', '[data-pref=verbosity]', '输出详细程度', 'Output verbosity', '详细度'],
  ['configuration', '[data-pref=plannerEffort]', '规划模型推理强度', 'Planner effort', '规划模型'],
  ['configuration', '[data-pref=executorEffort]', '执行模型推理强度', 'Executor effort', '执行模型'],
  ['conversation', '[data-pref=warmth]', '亲切程度', 'Warmth', '亲和友善'],
  ['conversation', '[data-pref=enthusiasm]', '热情程度', 'Enthusiasm', '热情'],
  ['conversation', '[data-pref=emoji]', '表情符号', 'Emoji', '表情'],
  ['conversation', '[data-pref=visualAnswers]', '可视化回答', 'Visual answers', '图表 表格'],
  ['conversation', '[data-pref=headings]', '标题和列表', 'Headings and lists', '项目符号'],
  ['import', '[data-testid=import-file]', '导入聊天', 'Import chat', 'ChatGPT conversations.json JSON'],
  ['archived', 'input[type=search]', '已归档的聊天', 'Archived chats', '取消归档 恢复 unarchive'],
  ['storage', 'h2', '设备存储', 'Device storage', '数据库占用 聊天 消息 文档 文件夹'],
  ['data', '[data-testid=archive-preview]', '归档所有聊天', 'Archive all chats', '批量归档 选择项目 预览 撤销 batch archive'],
  ['data', '[data-testid=export-chat]', '导出聊天', 'Export chat', '下载 JSON 数据管理'],
  ['memory', 'h2', '记忆摘要', 'Memory summary', '项目记忆 长期记忆 忘记'],
  ['extensions', 'h2', '插件', 'Plugins', '扩展 extensions'],
  ['hooks', 'h2', '钩子', 'Hooks', '工作流 触发器'],
  ['worktrees', 'h2', '工作树', 'Worktrees', '独立工作区'],
  ['diff', 'h2', 'Git 变更', 'Git changes', '本地变更 仓库'],
  ['review', 'h2', '代码审查', 'Code review', '评审'],
  ['about', 'h2', '关于', 'About', '版本 开源许可证 第三方声明 许可证 license version'],
];

const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[\s_/-]+/g, '');
export function SettingsSearch({ tabs, onPick, bindings = defaultBindings }: {
  bindings?: DesktopBindings;
  tabs: { id: SettingsPage; label: string }[];
  onPick: (tab: SettingsPage, selector: string) => void;
}) {
  const { locale } = useI18n();
  const en = locale === 'en';
  const [value, setValue] = useState('');
  const [cursor, setCursor] = useState(0);
  const [composing, setComposing] = useState(false);
  const composingRef = useRef(false);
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
  const deviceEntries: Entry[] = window.__OMNIKERNEL_DAEMON__?.isTauri
    ? [['safety','[data-testid=launch-at-login]','登录时启动','Launch at login','开机自启 startup'],
       ['safety','[data-desktop=fileLocation]','默认文件打开位置','Default file location','路径 文件管理器 file manager']] : [];
  const searchSet = /^(?:快捷键|keyboardshortcuts|shortcuts|hotkeys|改键)$/i.test(normalize(value))
    ? shortcuts : [...entries, ...deviceEntries, ...shortcuts];
  const query = normalize(value);
  const exact = (entry: Entry) => [entry[2],entry[3]].some(title => normalize(title) === query)
    ? 2 : Number(entry[4].split(/\s+/).some(word => normalize(word) === query));
  const hits = terms.length === 0 ? [] : searchSet.filter(([tab, , zh, english, more]) => {
    const all = normalize([zh, english, more, tab, tabs.find(item => item.id === tab)?.label].join(' '));
    return terms.every(word => all.includes(word));
  }).sort((a,b) => exact(b) - exact(a));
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
        title={en ? 'Search settings' : '搜索设置'} aria-keyshortcuts="Control+f Meta+f"
        placeholder={en ? 'Search' : '搜索设置'}
        value={value} onChange={e => { setValue(e.currentTarget.value); setCursor(0); }}
        onCompositionStart={() => { composingRef.current = true; setComposing(true); }}
        onCompositionEnd={() => { composingRef.current = false; setComposing(false); }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing || e.keyCode === 229 || composingRef.current || !value) return;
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
          {!composing && hits.length === 0 && <div className="text-xs text-[var(--fg-muted)] p-3">{en ? 'No matches' : '无匹配项'}</div>}
          {hits.map(([tab, selector, zh, english], i) => (
            <button key={tab + ':' + selector} role="option" id={'setting-match-' + i} type="button" tabIndex={-1}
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
