import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ensureDaemonToken, loadConfig } from '../config.js';
import { AcpManager } from '../ecosystem/acp-adapter.js';
import {
  classifyBrowserDslAction,
  parseBrowserDslLine,
  StreamingDslLineBuffer,
} from '../ecosystem/browser-action-dsl.js';
import { ControlledBrowserManager } from '../ecosystem/browser-controller.js';
import { DocumentService } from '../ecosystem/document-parser.js';
import { LocalRagEngine } from '../ecosystem/local-rag.js';
import { LspManager } from '../ecosystem/lsp-manager.js';
import { ExtensionManager } from '../extensions/extension-manager.js';
import { SwarmCoordinator } from '../genes/swarm-coordinator.js';
import {
  auditProviderFixedInput,
  buildColdStartAudit,
  clearLocalTokenizers,
  evaluateTokenBudget,
  registerLocalTokenizer,
} from '../harness/prompt-budget.js';
import { RoleRequestService } from '../providers/role-request-service.js';
import { RecipeEngine, validateRecipeV2 } from '../recipes/recipe-engine.js';
import {
  computeNextOccurrences,
  LocalScheduler,
  resolveWallClockToUtc,
} from '../recipes/scheduler.js';
import { HookManager } from '../runtime/hook-manager.js';
import { getBuiltinPalette, parseOmarchyColorsToml } from '../runtime/omarchy-theme.js';
import { computeArgsHash } from '../runtime/safety-guard.js';
import { captureScreenshot } from '../runtime/screenshot.js';
import { ScriptSandbox } from '../runtime/script-sandbox.js';
import { WorktreeManager } from '../runtime/worktree-manager.js';
import { detectMagicFormat, ObjectStore } from '../storage/object-store.js';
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
  validateRecipeV2,
  LocalScheduler,
  computeNextOccurrences,
  resolveWallClockToUtc,
  SwarmCoordinator,
  ControlledBrowserManager,
  parseBrowserDslLine,
  StreamingDslLineBuffer,
  classifyBrowserDslAction,
  AcpManager,
  LspManager,
  LocalRagEngine,
  DocumentService,
  ObjectStore,
  detectMagicFormat,
  RoleRequestService,
  auditProviderFixedInput,
  buildColdStartAudit,
  evaluateTokenBudget,
  registerLocalTokenizer,
  clearLocalTokenizers,
  computeArgsHash,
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

function attachDaemonLogFile(dataDir: string): void {
  if (process.env.OMNIKERNEL_DAEMON_LOG_MANAGED === '1') {
    return;
  }
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const logPath = path.join(dataDir, 'daemon.log');
    if (fs.existsSync(logPath) && fs.statSync(logPath).size > 2 * 1024 * 1024) {
      const content = fs.readFileSync(logPath, 'utf8');
      fs.writeFileSync(logPath, content.slice(-512 * 1024), 'utf8');
    }
    const writeLine = (level: string, args: unknown[]) => {
      try {
        const line = `[${new Date().toISOString()}] [${level}] ${args
          .map((a) => (typeof a === 'string' ? a : JSON.stringify(a)))
          .join(' ')}\n`;
        fs.appendFileSync(logPath, line, 'utf8');
      } catch {
        // Ignore non-fatal log write failure
      }
    };
    const origLog = console.log.bind(console);
    const origErr = console.error.bind(console);
    console.log = (...args: unknown[]) => {
      origLog(...args);
      writeLine('INFO', args);
    };
    console.error = (...args: unknown[]) => {
      origErr(...args);
      writeLine('ERROR', args);
    };
  } catch {
    // Ignore non-fatal logger setup error
  }
}

async function runCli(): Promise<void> {
  const config = loadConfig();
  attachDaemonLogFile(config.dataDir);
  const daemon = createDaemonServer(config);
  const started = await daemon.start();
  const secretPath = path.join(config.dataDir, 'daemon-token.secret');
  const connectHost =
    started.host === '0.0.0.0' || started.host === '::' ? '127.0.0.1' : started.host;

  console.log(`[omnikernel-daemon] Listening on http://${started.host}:${started.port}`);
  console.log(`[omnikernel-daemon] Runtime: Node ${process.versions.node} (${process.execPath})`);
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
