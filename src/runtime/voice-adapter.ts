import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { GeneCatalog } from '../genes/gene-catalog.js';
import { canTranscribe } from '../model-selection.js';
import { resolveEndpointProtocol, type GatewayPool } from '../providers/gateway-pool.js';
import type { OmniDatabase } from '../storage/database.js';
import type {
  StreamEventType,
  VoiceInputConfig,
  VoiceInputStatus,
  VoiceProviderMode,
} from '../types.js';

const VOICE_CONFIG_KV_KEY = 'voice_input_config';

export class VoiceAdapterError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'VoiceAdapterError';
    this.status = status;
    this.code = code;
  }
}

export interface VoiceTranscribeResult {
  text: string;
  draftOnly: true;
  autoSend: false;
  deviceReleased: true;
  audioRetained: false;
  residualAudioFiles: number;
  adapter: VoiceProviderMode;
  language: string;
  durationMs: number;
}

const DEFAULT_VOICE_CONFIG: VoiceInputConfig = {
  provider: 'web_speech',
  language: 'zh-CN',
  whisperBinaryPath: '',
  whisperModelPath: '',
  sttGatewayId: '',
  sttModelId: 'whisper-1',
  autoSend: false,
};

function detectWhisperBinary(configured?: string): string | null {
  if (configured && configured.trim()) {
    const resolved = path.resolve(configured.trim());
    return fs.statSync(resolved, { throwIfNoEntry: false })?.isFile() ? resolved : null;
  }
  const candidates = ['whisper-cli', 'whisper-cpp'];
  const checker = process.platform === 'win32' ? 'where' : 'which';
  for (const name of candidates) {
    try {
      const res = spawnSync(checker, [name], { encoding: 'utf8', timeout: 1500, windowsHide: true });
      if (res.status === 0 && res.stdout.trim()) {
        return res.stdout.trim().split(/\r?\n/)[0].trim();
      }
    } catch {
      // ignore
    }
  }
  return null;
}

function isValidVoiceProvider(v: unknown): v is VoiceProviderMode {
  return v === 'web_speech' || v === 'whisper_cpp' || v === 'openai_stt';
}

export class VoiceInputAdapter {
  private readonly db: OmniDatabase;
  private readonly geneCatalog: GeneCatalog;
  private readonly gatewayPool: GatewayPool;
  private readonly tempDir: string;
  private readonly emitEvent: (
    sessionId: string,
    type: StreamEventType,
    payload: Record<string, unknown>,
  ) => void;
  private readonly activeProcesses = new Set<ChildProcess>();

  constructor(deps: {
    db: OmniDatabase;
    geneCatalog: GeneCatalog;
    gatewayPool: GatewayPool;
    dataDir: string;
    emitEvent: (
      sessionId: string,
      type: StreamEventType,
      payload: Record<string, unknown>,
    ) => void;
  }) {
    this.db = deps.db;
    this.geneCatalog = deps.geneCatalog;
    this.gatewayPool = deps.gatewayPool;
    this.tempDir = path.join(path.resolve(deps.dataDir), 'voice-tmp');
    this.emitEvent = deps.emitEvent;
    this.purgeTempAudioFiles();
  }

  private purgeTempAudioFiles(): number {
    if (!fs.existsSync(this.tempDir)) return 0;
    let remaining = 0;
    try {
      for (const name of fs.readdirSync(this.tempDir)) {
        const full = path.join(this.tempDir, name);
        try {
          fs.rmSync(full, { force: true, recursive: true });
        } catch {
          remaining += 1;
        }
      }
    } catch {
      // ignore
    }
    return remaining;
  }

  countResidualAudioFiles(): number {
    if (!fs.existsSync(this.tempDir)) return 0;
    try {
      return fs.readdirSync(this.tempDir).length;
    } catch {
      return 0;
    }
  }

  getConfig(): VoiceInputConfig {
    const saved = this.db.getSetting<Partial<VoiceInputConfig>>(VOICE_CONFIG_KV_KEY, {});
    return {
      provider: isValidVoiceProvider(saved.provider) ? saved.provider : DEFAULT_VOICE_CONFIG.provider,
      language: typeof saved.language === 'string' && saved.language.trim() ? saved.language.trim() : 'zh-CN',
      whisperBinaryPath: typeof saved.whisperBinaryPath === 'string' ? saved.whisperBinaryPath.trim() : '',
      whisperModelPath: typeof saved.whisperModelPath === 'string' ? saved.whisperModelPath.trim() : '',
      sttGatewayId: typeof saved.sttGatewayId === 'string' ? saved.sttGatewayId.trim() : '',
      sttModelId: typeof saved.sttModelId === 'string' && saved.sttModelId.trim() ? saved.sttModelId.trim() : 'whisper-1',
      autoSend: false, // Hard invariant: voice transcript NEVER auto-sends commands
    };
  }

  saveConfig(patch: Partial<VoiceInputConfig>): VoiceInputConfig {
    const current = this.getConfig();
    const next: VoiceInputConfig = {
      provider: isValidVoiceProvider(patch.provider) ? patch.provider : current.provider,
      language:
        typeof patch.language === 'string' && patch.language.trim()
          ? patch.language.trim()
          : current.language,
      whisperBinaryPath:
        typeof patch.whisperBinaryPath === 'string'
          ? patch.whisperBinaryPath.trim()
          : current.whisperBinaryPath,
      whisperModelPath:
        typeof patch.whisperModelPath === 'string'
          ? patch.whisperModelPath.trim()
          : current.whisperModelPath,
      sttGatewayId:
        typeof patch.sttGatewayId === 'string' ? patch.sttGatewayId.trim() : current.sttGatewayId,
      sttModelId:
        typeof patch.sttModelId === 'string' && patch.sttModelId.trim()
          ? patch.sttModelId.trim()
          : current.sttModelId,
      autoSend: false,
    };
    this.db.setSetting(VOICE_CONFIG_KV_KEY, next);
    return next;
  }

  private transcriptionGateway(id?: string) {
    if (!id) return undefined;
    return this.gatewayPool.getGateways().find((g) => g.id === id && canTranscribe(g) &&
      resolveEndpointProtocol(g, g.apiKeys[0]) === 'openai');
  }

  private configVersion(cfg: VoiceInputConfig): string {
    const destination = cfg.provider === 'openai_stt' ? this.transcriptionGateway(cfg.sttGatewayId)?.baseUrl : '';
    return crypto.createHash('sha256').update(JSON.stringify([cfg, destination])).digest('hex');
  }

  getStatus(): VoiceInputStatus {
    const cfg = this.getConfig();
    const detectedWhisper = detectWhisperBinary(cfg.whisperBinaryPath);
    const sttGateway = this.transcriptionGateway(cfg.sttGatewayId);

    return {
      enabled: this.geneCatalog.isEnabled('voice_input'),
      configVersion: this.configVersion(cfg),
      config: cfg,
      adapters: {
        webSpeech: { supportedInBrowser: true, zeroCost: true },
        whisperCpp: {
          available: Boolean(detectedWhisper),
          binaryPath: detectedWhisper,
          modelConfigured: Boolean(cfg.whisperModelPath && fs.existsSync(cfg.whisperModelPath)),
        },
        openaiStt: {
          configured: Boolean(sttGateway),
          gatewayId: sttGateway?.id ?? null,
          modelId: cfg.sttModelId,
        },
      },
      activeSessions: this.activeProcesses.size,
      residualAudioFiles: this.countResidualAudioFiles(),
    };
  }

  async transcribe(input: {
    sessionId?: string;
    audioBase64?: string;
    mimeType?: string;
    language?: string;
    providerOverride?: VoiceProviderMode;
    configVersion?: string;
    browserTranscript?: string;
  }): Promise<VoiceTranscribeResult> {
    if (!this.geneCatalog.isEnabled('voice_input')) {
      throw new VoiceAdapterError(403, 'CAPABILITY_DISABLED', 'Capability disabled: voice_input');
    }

    const startedAt = Date.now();
    const cfg = this.getConfig();
    if (input.configVersion !== undefined && (input.configVersion !== this.configVersion(cfg) ||
        (input.providerOverride && input.providerOverride !== cfg.provider))) {
      throw new VoiceAdapterError(409, 'VOICE_CONFIG_CHANGED', 'Speech settings changed. Recording discarded.');
    }
    const provider = input.providerOverride ?? cfg.provider;
    const language = input.language?.trim() || cfg.language;

    if (provider === 'web_speech') {
      const text = (input.browserTranscript ?? '').trim();
      const durationMs = Date.now() - startedAt;
      if (input.sessionId) {
        this.emitEvent(input.sessionId, 'voice.updated', {
          adapter: 'web_speech',
          draftOnly: true,
          autoSend: false,
          deviceReleased: true,
          audioRetained: false,
        });
      }
      return {
        text,
        draftOnly: true,
        autoSend: false,
        deviceReleased: true,
        audioRetained: false,
        residualAudioFiles: this.countResidualAudioFiles(),
        adapter: 'web_speech',
        language,
        durationMs,
      };
    }

    const rawBase64 = (input.audioBase64 || '').trim();
    if (!rawBase64) {
      throw new VoiceAdapterError(400, 'AUDIO_REQUIRED', 'audioBase64 payload is required for backend STT');
    }
    const audioBuf = Buffer.from(rawBase64, 'base64');
    if (audioBuf.length === 0 || audioBuf.length > 25 * 1024 * 1024) {
      throw new VoiceAdapterError(400, 'INVALID_AUDIO_SIZE', 'Audio payload must be between 1 byte and 25 MiB');
    }

    if (provider === 'whisper_cpp') {
      const bin = detectWhisperBinary(cfg.whisperBinaryPath);
      if (!bin) {
        throw new VoiceAdapterError(
          422,
          'WHISPER_NOT_INSTALLED',
          'Local whisper.cpp executable not found. Configure whisperBinaryPath in Settings or use Web Speech API.',
        );
      }

      fs.mkdirSync(this.tempDir, { recursive: true, mode: 0o700 });
      const tmpWav = path.join(
        this.tempDir,
        `voice_${crypto.randomBytes(8).toString('hex')}.wav`,
      );
      try {
        fs.writeFileSync(tmpWav, audioBuf, { mode: 0o600 });
        const args: string[] = [];
        if (cfg.whisperModelPath) {
          args.push('-m', cfg.whisperModelPath);
        }
        args.push('-f', tmpWav, '-l', language.split('-')[0] || 'auto', '--no-timestamps');

        const text = await new Promise<string>((resolve, reject) => {
          // Windows cannot launch a shebang based local Node adapter directly.
          const nodeAdapter = process.platform === 'win32' && bin.toLowerCase().endsWith('.mjs');
          const child = spawn(nodeAdapter ? process.execPath : bin, nodeAdapter ? [bin, ...args] : args, {
            windowsHide: true,
            cwd: os.tmpdir(),
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          this.activeProcesses.add(child);
          let stdout = '';
          let stderr = '';
          const timer = setTimeout(() => {
            child.kill('SIGTERM');
            reject(new VoiceAdapterError(504, 'WHISPER_TIMEOUT', 'Local whisper.cpp timed out'));
          }, 30_000);

          child.stdout.on('data', (c: Buffer) => {
            stdout += c.toString('utf8');
          });
          child.stderr.on('data', (c: Buffer) => {
            stderr += c.toString('utf8');
          });
          child.on('error', (err) => {
            clearTimeout(timer);
            this.activeProcesses.delete(child);
            reject(new VoiceAdapterError(500, 'WHISPER_SPAWN_FAILED', err.message));
          });
          child.on('close', (code) => {
            clearTimeout(timer);
            this.activeProcesses.delete(child);
            if (code !== 0) {
              reject(
                new VoiceAdapterError(
                  502,
                  'WHISPER_FAILED',
                  `whisper.cpp exited with code ${code}: ${stderr.trim().slice(0, 300)}`,
                ),
              );
              return;
            }
            resolve(stdout.trim());
          });
        });

        if (!text) throw new VoiceAdapterError(502, 'STT_EMPTY', 'whisper.cpp returned no transcript.');
        return {
          text,
          draftOnly: true,
          autoSend: false,
          deviceReleased: true,
          audioRetained: false,
          residualAudioFiles: 0,
          adapter: 'whisper_cpp',
          language,
          durationMs: Date.now() - startedAt,
        };
      } finally {
        // Strict privacy invariant: ALWAYS wipe temporary audio immediately
        try {
          fs.rmSync(tmpWav, { force: true });
        } catch {
          // ignore
        }
        // Another concurrent recording may still be using its own file.
      }
    }

    // provider === 'openai_stt'
    const gw = this.transcriptionGateway(cfg.sttGatewayId);
    if (!gw) {
      throw new VoiceAdapterError(
        422,
        'STT_GATEWAY_UNCONFIGURED',
        'Select an enabled OpenAI-compatible gateway for speech in Settings. No audio was sent.',
      );
    }

    const endpoint = `${gw.baseUrl.replace(/\/+$/, '')}/audio/transcriptions`;
    const form = new FormData();
    const ext = (input.mimeType || 'audio/wav').includes('webm') ? 'webm' : 'wav';
    form.append('file', new Blob([audioBuf], { type: input.mimeType || 'audio/wav' }), `speech.${ext}`);
    form.append('model', cfg.sttModelId || 'whisper-1');
    if (language && language !== 'auto') {
      form.append('language', language.split('-')[0]);
    }

    const headers: Record<string, string> = {};
    const apiKey = gw.apiKeys?.[0]?.trim();
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: form,
      redirect: 'manual',
      signal: AbortSignal.timeout(30_000),
    }).catch(() => {
      throw new VoiceAdapterError(502, 'STT_UPSTREAM_ERROR', 'Speech gateway unavailable or timed out.');
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new VoiceAdapterError(
        502,
        'STT_UPSTREAM_ERROR',
        `OpenAI STT upstream HTTP ${res.status}`,
      );
    }
    const json = (await res.json().catch(() => null)) as { text?: unknown } | null;
    if (typeof json?.text !== 'string' || !json.text.trim()) {
      throw new VoiceAdapterError(502, 'STT_EMPTY', 'Speech gateway returned no transcript.');
    }
    return {
      text: String(json.text || '').trim(),
      draftOnly: true,
      autoSend: false,
      deviceReleased: true,
      audioRetained: false,
      residualAudioFiles: this.countResidualAudioFiles(),
      adapter: 'openai_stt',
      language,
      durationMs: Date.now() - startedAt,
    };
  }

  stopAll(): { released: true; activeSessions: number; residualAudioFiles: number } {
    for (const proc of this.activeProcesses) {
      try {
        proc.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
    this.activeProcesses.clear();
    const remaining = this.purgeTempAudioFiles();
    return {
      released: true,
      activeSessions: this.activeProcesses.size,
      residualAudioFiles: remaining,
    };
  }
}
