import { useCallback, useEffect, useRef, useState } from 'react';
import { Square, Volume2 } from 'lucide-react';
import type { DesktopPreferences } from '../../../src/types';
import { useI18n } from '../lib/i18n';
import { Choice, SettingRow, useText } from './SettingRow';

const localVoices = () => window.speechSynthesis?.getVoices().filter(v => v.localService) ?? [];

function useVoices(active: boolean) {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  useEffect(() => {
    const engine = window.speechSynthesis;
    if (!active || !engine || typeof SpeechSynthesisUtterance === 'undefined') return;
    const sync = () => setVoices(localVoices());
    sync();
    engine.addEventListener('voiceschanged', sync);
    return () => engine.removeEventListener('voiceschanged', sync);
  }, [active]);
  return voices;
}

export function ReadingSettings({ value, change }: { value: DesktopPreferences; change: (value: DesktopPreferences) => void }) {
  const voices = useVoices(true);
  const l = useText();
  const title = l('朗读','Read aloud');
  return <div className="setting-groups">
    <div>
      <h3>{title}</h3>
      <SettingRow title={l('显示朗读按钮','Show read aloud button')}
        help={voices.length ? l('点击回复旁的喇叭，使用本机语音朗读。切换聊天时停止。','Click the speaker by a reply to use a local voice. Stops when switching chats.')
          : l('当前环境没有可用的本机语音。请在系统中安装语音包后再试。','No local voice available. Install a system voice and try again.')}>
        <input type="checkbox" aria-label={title} className="setting-switch" data-desktop="readAloud"
          disabled={!voices.length && !value.readAloud} checked={!!value.readAloud}
          onChange={e => change({...value, readAloud:e.target.checked})}/>
      </SettingRow>
      <SettingRow title={l('朗读声音','Reading voice')}>
        <Choice title={l('朗读声音','Reading voice')} desktop="readingVoice" value={voices.some(v => v.voiceURI === value.readingVoice) ? value.readingVoice : ''}
          disabled={!voices.length}
          options={[['',l('按语言选择本机语音','Match language locally')],...voices.map(v => [v.voiceURI, v.name + ' · ' + v.lang] as const)]}
          onChange={readingVoice => change({...value,readingVoice})}/>
      </SettingRow>
      <SettingRow title={l('朗读速度','Reading speed')}>
        <Choice title={l('朗读速度','Reading speed')} desktop="readingSpeed" value={value.readingSpeed}
          disabled={!voices.length} options={[50,75,100,125,150,175,200].map(n => [n,n/100 + '×'])}
          onChange={speed => change({...value,readingSpeed:Number(speed)})}/>
      </SettingRow>
    </div>
  </div>;
}

export function useReadAloud(value: DesktopPreferences, session?: string) {
  const { locale } = useI18n();
  const active = !!value.readAloud && !value.broadcast;
  const voices = useVoices(active);
  const [current, setCurrent] = useState('');
  const [failed, setFailed] = useState('');
  const owner = useRef<SpeechSynthesisUtterance | null>(null);
  const stop = useCallback(() => {
    if (owner.current) {
      owner.current = null;
      window.speechSynthesis?.cancel();
    }
    setCurrent('');
  }, []);
  useEffect(() => stop, [session,active,stop,value.readingVoice,value.readingSpeed]);

  const read = (id: string, text: string) => {
    stop();
    setFailed('');
    if (id === current) return;
    const candidates = localVoices();
    const language = /[\u3400-\u9fff]/.test(text) ? 'zh' : 'en';
    const selected = candidates.find(v => v.voiceURI === value.readingVoice)
      ?? candidates.find(v => v.lang.startsWith(language)) ?? candidates[0];
    if (!selected) { setFailed(id); return; }
    // Keep requests short for engines with utterance size limits. Only queue one at a time.
    const parts = text.match(/[\s\S]{1,210}(?:[。！？.!?\n]|\s|$)|[\s\S]{1,210}/gu) ?? [];
    let index = 0;
    const next = () => {
      if (index === parts.length) { owner.current = null; setCurrent(''); return; }
      const part = new SpeechSynthesisUtterance(parts[index++]);
      owner.current = part;
      part.voice = selected;
      part.lang = selected.lang;
      part.rate = (value.readingSpeed ?? 100) / 100;
      part.onend = () => { if (owner.current === part) next(); };
      const fail = () => {
        if (owner.current !== part) return;
        setFailed(id);
        stop();
      };
      part.onerror = fail;
      try { window.speechSynthesis.speak(part); } catch { fail(); }
    };
    setCurrent(id);
    next();
  };
  return (id: string, text: string) => {
    if (!active || !voices.length || !text.trim()) return null;
    const playing = current === id;
    const label = locale === 'en' ? playing ? 'Stop reading' : 'Read aloud' : playing ? '停止朗读' : '朗读';
    return <>
      {failed === id && <small role="status">{locale === 'en' ? 'Voice unavailable' : '朗读失败'}</small>}
      <button type="button" aria-label={label} title={label} aria-pressed={playing}
        data-testid="read-reply" onClick={() => read(id,text)}
        className="inline-flex items-center p-1 rounded-md hover:bg-[var(--bg-hover)]">
        {playing ? <Square size={14}/> : <Volume2 size={14}/>}
      </button>
    </>;
  };
}
