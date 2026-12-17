import type { ReactNode } from 'react';
import { useI18n } from '../lib/i18n';

export function useText() {
  const en = useI18n().locale === 'en';
  return (zh: string, english: string) => en ? english : zh;
}

export function shortPath(full?: string): string {
  if (!full) return '';
  const norm = full.replace(/\\/g, '/').replace(/\/+$/, '');
  const home = norm.replace(/^(?:[A-Za-z]:\/Users\/[^/]+|\/(?:home|Users)\/[^/]+)(?=\/|$)/, '~');
  if (home.length <= 36) return home;
  const parts = home.split('/').filter(Boolean);
  if (parts.length <= 2) return home;
  return (home.startsWith('~/') ? '~/…/' : '…/') + parts.slice(-2).join('/');
}

export function SettingRow({ title, help, children, stack }: {
  title: string; help?: ReactNode; children: ReactNode; stack?: boolean;
}) {
  return <div className={'setting-row' + (stack ? ' stack' : '')}>
    <div className="setting-name"><span>{title}</span>{help && <small>{help}</small>}</div>
    <div className="setting-value">{children}</div>
  </div>;
}

export function Choice({ title, value, onChange, options, testId, desktop, pref, disabled }: {
  title: string; value?: string | number; onChange: (value: string) => void;
  options: readonly (readonly [string | number, string])[]; testId?: string; desktop?: string; pref?: string; disabled?: boolean;
}) {
  return <select value={value} aria-label={title} onChange={e => onChange(e.target.value)} disabled={disabled}
    data-testid={testId} data-desktop={desktop} data-pref={pref}>
    {options.map(([id, name]) => <option value={id} key={id}>{name}</option>)}
  </select>;
}

export function Toggle({ title, checked, change, desktop, pref, testId }: {
  title: string; checked: boolean; change: (checked: boolean) => void; desktop?: string; pref?: string; testId?: string;
}) {
  return <input className="setting-switch" aria-label={title} type="checkbox" checked={checked} data-testid={testId}
    data-desktop={desktop} data-pref={pref} onChange={e => change(e.target.checked)} />;
}
