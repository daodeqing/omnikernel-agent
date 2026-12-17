import React from 'react';
import { Plus, X } from 'lucide-react';
import type { GatewayEndpoint } from '../../../src/types';
import { useI18n } from '../lib/i18n';

export function GatewayCredentials({ endpoint, onChange }: {
  endpoint: GatewayEndpoint;
  onChange: (patch: Partial<GatewayEndpoint>) => void;
}) {
  const { locale } = useI18n();
  const en = locale === 'en';
  const count = endpoint.savedKeyCount ?? 0;
  const rows = endpoint.apiKeys.length ? endpoint.apiKeys : [''];
  const replace = (index: number, ...next: string[]) => {
    const apiKeys = [...rows];
    apiKeys.splice(index, 1, ...next);
    onChange({ apiKeys });
  };
  const replacing = rows.some((value) => !!value.trim());
  const note = endpoint.sessionKeys && count && !replacing
    ? (en ? count + ' in memory' : '内存中 ' + count + ' 把')
    : count && replacing
    ? (en ? 'Saving replaces stored keys' : '保存后替换旧密钥')
    : count ? (en ? count + ' saved' : '已存 ' + count + ' 把')
      : '';
  return (
    <div className="space-y-1.5 text-[11px] text-[var(--fg-muted)]">
      <div className="flex items-center flex-wrap gap-2">
        <span>API Key{note ? ' · ' + note : ''}</span>
        {count > 0 && <button type="button" data-testid="clear-saved-keys" className="text-[var(--status-danger)] cursor-pointer"
          onClick={() => onChange({ savedKeyCount: 0, apiKeys: [] })}>{en ? 'Clear on save' : '保存时清除'}</button>}
      </div>
      <label className="flex items-start gap-1.5">
        <input type="checkbox" data-testid="session-keys" checked={!!endpoint.sessionKeys}
          onChange={e => onChange({ sessionKeys: e.target.checked })} className="accent-[var(--accent)]" />
        <span>{en ? 'Memory only (clears on exit)' : '仅内存保存，退出失效'}
          {endpoint.sessionKeys ? (en ? ' · Keeps prior backup' : ' · 不删旧备份')
            : (en ? ' · Unchecked saves plaintext locally' : ' · 未勾选将明文存本机')}</span>
      </label>
      {rows.map((value, i) => (
        <div key={i} className="flex gap-1 items-center">
          <input type="password" autoComplete="new-password" spellCheck={false} data-testid="gateway-key"
            aria-label={endpoint.name + ' API Key ' + (i + 1)} value={value}
            className="flex-1 w-full min-w-0 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)] omni-mono focus:outline-none focus:border-[var(--accent)]"
            placeholder={count ? (en ? 'Keep saved' : '留空沿用') : (en ? 'API key' : '输入密钥')}
            onChange={(e) => replace(i, e.target.value)}
            onPaste={(e) => {
              const keys = e.clipboardData.getData('text').split(/[\r\n,，]+/).map((s) => s.trim()).filter(Boolean);
              if (keys.length > 1) { e.preventDefault(); replace(i, ...keys); }
            }} />
          {rows.length > 1 && <button type="button" onClick={() => replace(i)} className="p-1.5 cursor-pointer"
            aria-label={en ? 'Remove key' : '移除此行'}><X className="w-3.5 h-3.5" /></button>}
          {i === rows.length - 1 && <button type="button" className="p-1.5 cursor-pointer" onClick={() => onChange({ apiKeys: [...rows, ''] })}
            aria-label={en ? 'Add key' : '添加密钥'}><Plus className="w-3.5 h-3.5" /></button>}
        </div>
      ))}
    </div>
  );
}
