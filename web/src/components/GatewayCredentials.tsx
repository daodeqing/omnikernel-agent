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
    ? (en ? count + ' in memory. Leave blank to keep.' : '内存中有 ' + count + ' 把，留空沿用。')
    : count && replacing
    ? (en ? 'Saving replaces all stored keys.' : '保存后将替换原有的全部密钥。')
    : count ? (en ? count + ' saved. Leave blank to keep.' : '已保存 ' + count + ' 把，留空沿用。')
      : (en ? 'Paste one or more keys, separated by lines or commas.' : '可粘贴多把密钥，用换行或逗号分隔。');
  return (
    <div className="space-y-1.5 text-[11px] text-[var(--fg-muted)]">
      <div className="flex items-center flex-wrap gap-2">
        <span>API Key · {note}</span>
        {count > 0 && <button type="button" data-testid="clear-saved-keys" className="text-[var(--status-danger)] cursor-pointer"
          onClick={() => onChange({ savedKeyCount: 0, apiKeys: [] })}>{en ? 'Clear on save' : '保存时清除'}</button>}
      </div>
      <label className="flex items-start gap-1.5">
        <input type="checkbox" data-testid="session-keys" checked={!!endpoint.sessionKeys}
          onChange={e => onChange({ sessionKeys: e.target.checked })} className="accent-[var(--accent)]" />
        <span>{en ? 'Keep keys in memory until the service exits' : '仅本次运行使用密钥，后台服务退出后失效'}
          {endpoint.sessionKeys ? (en ? ' · Does not erase prior backups.' : ' · 不清除旧备份。')
            : (en ? ' · Keys are saved locally without encryption.' : ' · 未勾选时密钥在本机明文保存。')}</span>
      </label>
      {rows.map((value, i) => (
        <div key={i} className="flex gap-1 items-center">
          <input type="password" autoComplete="new-password" spellCheck={false} data-testid="gateway-key"
            aria-label={endpoint.name + ' API Key ' + (i + 1)} value={value}
            className="flex-1 w-full min-w-0 px-2.5 py-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--fg-primary)] omni-mono focus:outline-none focus:border-[var(--accent)]"
            placeholder={count ? (en ? 'Keep existing keys' : '保留已保存的密钥') : (en ? 'Enter API key' : '输入密钥')}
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
