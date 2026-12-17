import { useState, type ClipboardEvent } from 'react';
import { containsCredential } from '../lib/credential-guard';
import { useI18n } from '../lib/i18n';

export function useKeyPasteGuard(enabled: boolean) {
  const [blocked, setBlocked] = useState(false);
  const { locale } = useI18n();
  const prevent = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const reject = enabled && containsCredential(event.clipboardData.getData('text/plain'));
    if (reject) event.preventDefault();
    setBlocked(reject);
    return reject;
  };
  const notice = enabled && blocked && (locale === 'en'
    ? 'Credential paste blocked'
    : '疑似密钥，已阻止粘贴');
  return { prevent, notice, clear: () => setBlocked(false) };
}
