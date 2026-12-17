import React, { useEffect, useRef, useState } from 'react';
import { Loader2, Mic, MicOff } from 'lucide-react';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { recordingSeconds, wavBase64 } from '../lib/voice-recording';

interface Speech {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: (e: { results: ArrayLike<{ 0: { transcript: string } }> }) => void;
  onerror: (e: { error?: string }) => void;
  onend: () => void;
  start(): void;
  stop(): void;
  abort?(): void;
}
type SpeechConstructor = new () => Speech;

type Capture = {
  abort: AbortController;
  release?: () => void;
  stop?: () => void;
  timer?: number;
};

function discard(capture: Capture | null) {
  if (!capture) return;
  window.clearTimeout(capture.timer);
  capture.abort.abort();
  capture.release?.();
}

export function VoiceButton({ sessionId, disabled, onText, onError }: {
  sessionId?: string;
  disabled?: boolean;
  onText: (text: string) => void;
  onError: (error: string | null) => void;
}) {
  const { locale } = useI18n();
  const txt = (zh: string, en: string) => locale === 'en' ? en : zh;
  const [phase, setPhase] = useState<'idle' | 'starting' | 'recording' | 'transcribing'>('idle');
  const active = useRef<Capture | null>(null);
  const gesture = useRef<{ start: number; wasActive: boolean } | null>(null);
  const insert = useRef(onText);
  insert.current = onText;
  useEffect(() => {
    setPhase('idle');
    onError(null);
    return () => {
      const pending = active.current;
      active.current = null;
      discard(pending);
    };
  }, [sessionId]);

  const cancel = () => {
    const pending = active.current;
    active.current = null;
    setPhase('idle');
    discard(pending);
  };

  const begin = async () => {
    if (active.current || disabled) return;
    const capture: Capture = { abort: new AbortController() };
    active.current = capture;
    const current = () => active.current === capture;
    const fail = (err: unknown) => {
      if (!current()) return;
      onError(err instanceof Error ? err.message : String(err));
      cancel();
    };
    const finish = (transcript: string) => {
      if (!current()) return;
      if (transcript.trim()) insert.current(transcript);
      else onError(txt('未识别到语音', 'No speech'));
      cancel();
    };
    const started = () => {
      setPhase('recording');
      capture.timer = window.setTimeout(() => capture.stop?.(), recordingSeconds * 1000);
    };
    onError(null);
    setPhase('starting');
    try {
      const status = await api.getVoiceStatus();
      if (!current()) return;
      if (!status.enabled) throw new Error(txt('语音输入未启用', 'Dictation disabled'));
      const { language, provider } = status.config;
      if (provider === 'web_speech') {
        const w = window as Window & { SpeechRecognition?: SpeechConstructor; webkitSpeechRecognition?: SpeechConstructor };
        const SpeechApi = w.SpeechRecognition || w.webkitSpeechRecognition;
        if (!SpeechApi) throw new Error(txt('浏览器语音不可用', 'Browser speech unavailable'));
        const recognition = new SpeechApi();
        recognition.lang = language === 'auto' ? navigator.language : language;
        recognition.continuous = false;
        recognition.interimResults = false;
        let result = '';
        recognition.onresult = (e) => {
          result = Array.from(e.results, (v) => v[0]?.transcript ?? '').join(' ');
        };
        recognition.onerror = (e) => fail(e.error || txt('识别失败', 'Speech recognition failed'));
        recognition.onend = () => {
          capture.release = undefined;
          finish(result);
        };
        capture.release = () => {
          try { if (recognition.abort) recognition.abort(); else recognition.stop(); } catch { /* already ended */ }
        };
        capture.stop = () => {
          if (!current()) return;
          window.clearTimeout(capture.timer);
          setPhase('transcribing');
          try { recognition.stop(); } catch (err) { fail(err); }
        };
        started();
        recognition.start();
        return;
      }
      if (provider === 'openai_stt' && !status.adapters.openaiStt.configured) {
        throw new Error(txt('转写网关未配置', 'Speech gateway unavailable'));
      }
      if (provider === 'whisper_cpp' && (!status.adapters.whisperCpp.available ||
          (status.config.whisperModelPath && !status.adapters.whisperCpp.modelConfigured))) {
        throw new Error(txt('whisper.cpp 路径无效', 'Invalid whisper.cpp path'));
      }
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder || !window.OfflineAudioContext) {
        throw new Error(txt('无法访问麦克风', 'Microphone unavailable'));
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 }, video: false });
      const releaseDevice = () => stream.getTracks().forEach((t) => t.stop());
      if (!current()) return releaseDevice();
      capture.release = releaseDevice;
      const recorder = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      recorder.ondataavailable = (e) => { if (current() && e.data.size) chunks.push(e.data); };
      recorder.onerror = () => fail(txt('录音中断', 'Recording interrupted'));
      recorder.onstop = async () => {
        releaseDevice();
        if (!current()) return;
        window.clearTimeout(capture.timer);
        setPhase('transcribing');
        try {
          const audioBase64 = await wavBase64(new Blob(chunks, { type: recorder.mimeType }));
          if (!current()) return;
          const result = await api.transcribeVoice({
            sessionId, language, configVersion: status.configVersion, provider, audioBase64, mimeType: 'audio/wav',
          }, capture.abort.signal);
          finish(result.text);
        } catch (err) { fail(err); }
      };
      capture.release = () => {
        if (recorder.state !== 'inactive') recorder.stop();
        releaseDevice();
      };
      capture.stop = () => {
        if (!current() || recorder.state === 'inactive') return;
        window.clearTimeout(capture.timer);
        setPhase('transcribing');
        capture.release?.();
      };
      recorder.start();
      started();
    } catch (err) { fail(err); }
  };

  const toggle = () => {
    if (!active.current) void begin();
    else if (phase === 'recording') active.current.stop?.();
    else cancel();
  };
  const hint = phase === 'recording' ? txt('停止录音', 'Stop')
    : phase === 'starting' || phase === 'transcribing' ? txt('取消', 'Cancel')
    : txt('语音输入', 'Dictate');
  return (
    <button type="button" data-testid="voice-dictation-btn" data-voice-phase={phase} disabled={disabled && phase === 'idle'}
      title={hint} aria-label={hint} aria-pressed={phase !== 'idle'}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        gesture.current = { start: Date.now(), wasActive: Boolean(active.current) };
        if (!active.current) void begin();
      }}
      onPointerUp={() => {
        const press = gesture.current;
        gesture.current = null;
        if (press && (press.wasActive || Date.now() - press.start > 280) && active.current) toggle();
      }}
      onPointerCancel={() => { gesture.current = null; cancel(); }}
      onClick={(e) => { if (e.detail === 0) toggle(); }}
      onKeyDown={(e) => { if (e.key === 'Escape') cancel(); }}
      className={'inline-flex items-center p-1.5 rounded-[var(--radius-sm)] border shrink-0 cursor-pointer ' +
        (phase === 'idle' ? 'text-[var(--fg-muted)] border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:text-[var(--fg-primary)]'
          : 'text-[var(--status-danger)] border-[var(--status-danger)] bg-[var(--bg-canvas)]')}>
      {phase === 'recording' ? <MicOff className="w-3 h-3" /> : phase === 'idle'
        ? <Mic className="w-3 h-3" /> : <Loader2 className="w-3 h-3 animate-spin" />}
    </button>
  );
}
