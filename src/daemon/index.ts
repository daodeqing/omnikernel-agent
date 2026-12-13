import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ensureDaemonToken, loadConfig } from '../config.js';
import { AcpManager } from '../ecosystem/acp-adapter.js';
import { LocalRagEngine } from '../ecosystem/local-rag.js';
import { LspManager } from '../ecosystem/lsp-manager.js';
import { ExtensionManager } from '../extensions/extension-manager.js';
import { RecipeEngine } from '../recipes/recipe-engine.js';
import { HookManager } from '../runtime/hook-manager.js';
import { getBuiltinPalette, parseOmarchyColorsToml } from '../runtime/omarchy-theme.js';
import { captureScreenshot } from '../runtime/screenshot.js';
import { ScriptSandbox } from '../runtime/script-sandbox.js';
import { WorktreeManager } from '../runtime/worktree-manager.js';
import { createDaemonServer } from './server.js';
import { StreamBuffer } from './stream-buffer.js';

export {
  createDaemonServer,
  loadConfig,
  ensureDaemonToken,
  captureScreenshot,
  parseOmarchyColorsToml,
  getBuiltinPalette,
  StreamBuffer,
  WorktreeManager,
  HookManager,
  ScriptSandbox,
  ExtensionManager,
  RecipeEngine,
  AcpManager,
  LspManager,
  LocalRagEngine,
};

function isCliEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const resolved = path.resolve(entry);
    if (import.meta.url === pathToFileURL(resolved).href) {
      return true;
    }
    const real = fs.realpathSync(resolved);
    return import.meta.url === pathToFileURL(real).href;
  } catch {
    return false;
  }
}

async function runCli(): Promise<void> {
  const config = loadConfig();
  const daemon = createDaemonServer(config);
  const started = await daemon.start();
  const secretPath = path.join(config.dataDir, 'daemon-token.secret');
  const connectHost =
    started.host === '0.0.0.0' || started.host === '::' ? '127.0.0.1' : started.host;

  console.log(`[omnikernel-daemon] Listening on http://${started.host}:${started.port}`);
  console.log(`[omnikernel-daemon] Healthcheck: http://${connectHost}:${started.port}/healthz`);
  console.log(`[omnikernel-daemon] Data directory: ${config.dataDir}`);
  console.log(`[omnikernel-daemon] Token secret file: ${secretPath}`);
  console.log(`[omnikernel-daemon] Telemetry: disabled (0 beacons)`);

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[omnikernel-daemon] Received ${signal}, shutting down cleanly...`);
    try {
      await daemon.stop();
    } finally {
      process.exit(0);
    }
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
}

if (isCliEntrypoint()) {
  runCli().catch((err) => {
    console.error(
      '[omnikernel-daemon] Fatal startup error:',
      err instanceof Error ? err.stack || err.message : err,
    );
    process.exit(1);
  });
}
