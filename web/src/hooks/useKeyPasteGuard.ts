import { useState, type ClipboardEvent } from 'react';
import { containsCredential } from '../lib/credential-guard';
import { useI18n } from '../lib/i18n';

export function useKeyPasteGuard(enabled: boolean) {
  const [blocked, setBlocked] = useState(false);
  const { locale, t } = useI18n();
  const prevent = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const reject = enabled && containsCredential(event.clipboardData.getData('text/plain'));
    if (reject) event.preventDefault();
    setBlocked(reject);
    return reject;
  };
  const notice = enabled && blocked && (locale === 'en'
    ? 'Possible credential. Paste blocked. Enter API keys in Settings → ' + t.settings.tabProviders + '.'
    : '检测到疑似密钥，已阻止粘贴。请在设置 → ' + t.settings.tabProviders + ' 中填写密钥。');
  return { prevent, notice, clear: () => setBlocked(false) };
}
