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
      else onError(txt('没有识别到语音。', 'No speech detected.'));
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
      if (!status.enabled) throw new Error(txt('请先启用语音输入。', 'Enable dictation in Settings.'));
      const { language, provider } = status.config;
      if (provider === 'web_speech') {
        const w = window as Window & { SpeechRecognition?: SpeechConstructor; webkitSpeechRecognition?: SpeechConstructor };
        const SpeechApi = w.SpeechRecognition || w.webkitSpeechRecognition;
        if (!SpeechApi) throw new Error(txt('此窗口不支持浏览器语音识别。请选择本地或网关转写。',
          'Browser speech is unavailable. Choose local or gateway transcription.'));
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
        throw new Error(txt('转写网关不可用，请在设置中选择。', 'Choose an available speech gateway in Settings.'));
      }
      if (provider === 'whisper_cpp' && (!status.adapters.whisperCpp.available ||
          (status.config.whisperModelPath && !status.adapters.whisperCpp.modelConfigured))) {
        throw new Error(txt('请检查 whisper.cpp 程序及模型路径。', 'Check the whisper.cpp executable and model paths.'));
      }
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder || !window.OfflineAudioContext) {
        throw new Error(txt('此窗口无法录音，请检查浏览器和麦克风权限。', 'This window cannot record. Check microphone access.'));
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 }, video: false });
      const releaseDevice = () => stream.getTracks().forEach((t) => t.stop());
      if (!current()) return releaseDevice();
      capture.release = releaseDevice;
      const recorder = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      recorder.ondataavailable = (e) => { if (current() && e.data.size) chunks.push(e.data); };
      recorder.onerror = () => fail(txt('录音中断，请检查设备。', 'Recording interrupted. Check your microphone.'));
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
  const hint = phase === 'recording' ? txt('停止录音并转写', 'Stop recording and transcribe')
    : phase === 'starting' ? txt('正在请求麦克风，点击取消', 'Requesting microphone, click to cancel')
    : phase === 'transcribing' ? txt('转写中，点击取消', 'Transcribing, click to cancel')
    : txt('点击或按住听写，最长 2 分钟，仅插入草稿', 'Click or hold to dictate up to 2 min. Draft only.');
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
