import { useState } from 'react';
import { Copy, Import } from 'lucide-react';
import type { DesktopPreferences } from '../../../src/types';
import { parseDesktop } from '../../../src/desktop-preferences';
import { useText } from './SettingRow';

// Export only the visual choices, never the rest of the desktop profile. The
// shared validator also checks nested palettes, font ids and size limits.
const keys = [
  'interfaceFont', 'contentFont', 'codeFont', 'interfaceWeight', 'interfaceSize', 'chatFontSize', 'codeSize',
  'splitPalette', 'lightColors', 'darkColors', 'lightFonts', 'darkFonts', 'contrast', 'highContrast', 'translucentSidebar',
] as const;
const format = 'omnikernel.theme.v1';

export function ThemeTransfer({ value, onChange, valid }: {
  value: DesktopPreferences;
  onChange: (next: DesktopPreferences) => void;
  valid: (next: DesktopPreferences) => boolean;
}) {
  const l = useText();
  const [mode, setMode] = useState<'edit' | 'copy'>();
  const [text, setText] = useState('');
  const [error, setError] = useState(false);
  const [info, setInfo] = useState('');
  const copy = l('复制主题','Copy theme');
  const paste = l('导入主题','Import theme');
  const start = (action?: 'edit' | 'copy', source = '') => {
    setMode(action); setText(source); setError(false); setInfo('');
  };
  const emit = async () => {
    start();
    const settings = Object.fromEntries(keys.map(key => [key, value[key]]));
    const json = JSON.stringify({ format, settings }, null, 2);
    try {
      await navigator.clipboard.writeText(json);
      setInfo(l('已复制浅色和深色主题。仅包含配色、对比度、侧栏透明度和字体。','Copied both themes. Includes colors, contrast, sidebar translucency and fonts only.'));
    } catch {
      start('copy', json);
      setInfo(l('无法写入剪贴板，请手动复制。','Clipboard unavailable. Copy the text manually.'));
    }
  };
  const apply = () => {
    try {
      const input = JSON.parse(text);
      if (input?.format !== format || Object.keys(input).length !== 2 ||
          !input.settings || Object.keys(input.settings).length !== keys.length ||
          !keys.every(key => Object.hasOwn(input.settings, key))) throw new Error();
      const next = parseDesktop(input.settings, value);
      if (!valid(next)) throw new Error();
      onChange(next);
      start(); setInfo(l('已加载到预览。保存设置后生效。','Preview loaded. Save settings to apply.'));
    } catch { setError(true); }
  };
  return <>
    <button className="desk-button" type="button" aria-label={paste} title={paste} data-testid="theme-import"
      aria-expanded={mode === 'edit'} onClick={() => start(mode === 'edit' ? undefined : 'edit')}><Import size={16}/></button>
    <button className="desk-button" type="button" aria-label={copy} title={copy} data-testid="theme-copy"
      disabled={!valid(value)} onClick={() => void emit()}><Copy size={16}/></button>
    {mode && <div className="theme-transfer">
      <small>{l('仅支持本应用通过“复制主题”生成的 JSON。','Paste the JSON from Copy theme in OmniKernel.')}</small>
      <textarea data-testid="theme-json" rows={5} spellCheck={false} aria-label={l('主题 JSON','Theme JSON')}
        maxLength={16384} readOnly={mode === 'copy'} value={text} autoComplete="off"
        onChange={e => { setText(e.target.value); setError(false); }} onFocus={e => { if (mode === 'copy') e.target.select(); }}/>
      <div className="flex flex-wrap gap-2">
        {mode === 'edit' && <button className="desk-button" type="button" data-testid="theme-apply" disabled={!text.trim()}
          onClick={apply}>{l('加载到预览','Load preview')}</button>}
        <button type="button" className="desk-button" onClick={() => start()}>{l('关闭','Close')}</button>
      </div>
    </div>}
    {info && <small role="status">{info}</small>}
    {error && <small role="alert">{l('无法导入。请检查主题格式、字号和文字对比度。','Check the theme format, font sizes and text contrast.')}</small>}
  </>;
}
