import vm from 'node:vm';
import type { ScriptRunResult } from '../types.js';

export type ScriptToolsBridge = Record<
  string,
  (args: Record<string, unknown>) => Promise<unknown> | unknown
>;

export interface RunScriptInput {
  code: string;
  toolsBridge?: ScriptToolsBridge;
  allowedTools?: string[];
  timeoutMs?: number;
  maxToolCalls?: number;
}

const DEFAULT_SCRIPT_TIMEOUT_MS = 5_000;
const MAX_LOGS = 1000;
const DEFAULT_MAX_TOOL_CALLS = 100;

function formatLogArg(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (
    value === null ||
    value === undefined ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return String(value);
  }
  if (value instanceof Error) {
    return value.message;
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function safeJsonClone<T>(value: T): T {
  if (value === undefined) {
    return value;
  }
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return String(value) as unknown as T;
  }
}

export class ScriptSandbox {
  async runScript(input: RunScriptInput): Promise<ScriptRunResult> {
    const startedAt = Date.now();
    const timeoutMs =
      typeof input.timeoutMs === 'number' && input.timeoutMs > 0
        ? Math.floor(input.timeoutMs)
        : DEFAULT_SCRIPT_TIMEOUT_MS;
    const maxToolCalls =
      typeof input.maxToolCalls === 'number' && input.maxToolCalls > 0
        ? Math.floor(input.maxToolCalls)
        : DEFAULT_MAX_TOOL_CALLS;

    const logs: string[] = [];
    let toolCallsCount = 0;
    let timedOut = false;

    const bridgeEntries = Object.entries(input.toolsBridge ?? {}).filter(([name, fn]) => {
      if (typeof fn !== 'function') {
        return false;
      }
      if (input.allowedTools && !input.allowedTools.includes(name)) {
        return false;
      }
      return true;
    });
    const allowedMap = new Map(bridgeEntries);
    const allowedNames = Array.from(allowedMap.keys());

    const pushLog = (prefix: string, args: unknown[]) => {
      if (logs.length >= MAX_LOGS) {
        return;
      }
      const line = args.map(formatLogArg).join(' ');
      logs.push(prefix ? `${prefix} ${line}` : line);
    };

    const hostInvokeTool = async (name: string, argsJson: string): Promise<string> => {
      if (timedOut) {
        throw new Error(`Script execution timed out after ${timeoutMs}ms`);
      }
      toolCallsCount += 1;
      if (toolCallsCount > maxToolCalls) {
        throw new Error(`Script exceeded maximum tool calls limit (${maxToolCalls})`);
      }

      const fn = allowedMap.get(name);
      if (!fn) {
        throw new Error(`Tool "${name}" is not allowlisted in ScriptSandbox`);
      }

      let parsedArgs: Record<string, unknown> = {};
      if (argsJson && argsJson !== 'undefined') {
        const parsed = JSON.parse(argsJson) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          parsedArgs = parsed as Record<string, unknown>;
        }
      }

      const result = await Promise.resolve(fn(parsedArgs));
      if (result === undefined) {
        return 'undefined';
      }
      return JSON.stringify(result);
    };

    const activeTimers = new Set<NodeJS.Timeout>();

    const sandboxConsole = Object.freeze({
      log: (...args: unknown[]) => pushLog('', args),
      info: (...args: unknown[]) => pushLog('', args),
      warn: (...args: unknown[]) => pushLog('[warn]', args),
      error: (...args: unknown[]) => pushLog('[error]', args),
      debug: (...args: unknown[]) => pushLog('[debug]', args),
    });

    const sandboxGlobal: Record<string, unknown> = {
      console: sandboxConsole,
      __omnikernelAllowedTools: allowedNames,
      __omnikernelHostInvoke: hostInvokeTool,
      setTimeout: (cb: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
        if (typeof cb !== 'function') {
          throw new TypeError('setTimeout callback must be a function');
        }
        const delay = typeof ms === 'number' && Number.isFinite(ms) ? Math.max(0, ms) : 0;
        const handle = setTimeout(() => {
          activeTimers.delete(handle);
          if (!timedOut) {
            cb(...args);
          }
        }, delay);
        activeTimers.add(handle);
        return handle;
      },
      clearTimeout: (handle: NodeJS.Timeout) => {
        activeTimers.delete(handle);
        clearTimeout(handle);
      },
    };

    // Disable eval & new Function inside the VM realm to block prototype constructor escapes
    const context = vm.createContext(sandboxGlobal, {
      name: 'OmniKernelScriptSandbox',
      codeGeneration: {
        strings: false,
        wasm: false,
      },
    });

    // Build VM-realm `tools` object inside the VM so promises/errors stay strictly in VM realm
    const bootstrapToolsScript = new vm.Script(
      `(() => {
        const invokeHost = __omnikernelHostInvoke;
        const names = __omnikernelAllowedTools;
        delete globalThis.__omnikernelHostInvoke;
        delete globalThis.__omnikernelAllowedTools;
        const toolsObj = Object.create(null);
        for (const toolName of names) {
          toolsObj[toolName] = (args) => {
            const payload = args === undefined ? 'undefined' : JSON.stringify(args);
            return new Promise((resolve, reject) => {
              invokeHost(toolName, payload).then(
                (rawResult) => {
                  try {
                    resolve(rawResult === 'undefined' ? undefined : JSON.parse(rawResult));
                  } catch (parseErr) {
                    reject(new Error(parseErr && parseErr.message ? parseErr.message : String(parseErr)));
                  }
                },
                (hostErr) => {
                  reject(new Error(hostErr && hostErr.message ? hostErr.message : String(hostErr)));
                }
              );
            });
          };
        }
        globalThis.tools = Object.freeze(toolsObj);
      })();`,
      { filename: 'omnikernel-sandbox-bootstrap.js' },
    );

    bootstrapToolsScript.runInContext(context, { timeout: 1000 });

    let asyncTimeoutTimer: NodeJS.Timeout | null = null;
    try {
      const wrappedCode = `(async () => {\n${input.code}\n})()`;
      const userScript = new vm.Script(wrappedCode, {
        filename: 'omnikernel-script-mode.js',
      });

      const executionPromise = Promise.resolve(
        userScript.runInContext(context, {
          timeout: timeoutMs,
          breakOnSigint: true,
        }) as Promise<unknown>,
      );

      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        asyncTimeoutTimer = setTimeout(() => {
          timedOut = true;
          reject(new Error(`Script execution timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      });

      const rawResult = await Promise.race([executionPromise, timeoutPromise]);
      const result = safeJsonClone(rawResult);

      return {
        ok: true,
        result: result === undefined ? null : result,
        logs,
        toolCallsCount,
        durationMs: Date.now() - startedAt,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        result: null,
        logs,
        toolCallsCount,
        durationMs: Date.now() - startedAt,
        error: message,
      };
    } finally {
      if (asyncTimeoutTimer) {
        clearTimeout(asyncTimeoutTimer);
      }
      for (const handle of activeTimers) {
        clearTimeout(handle);
      }
      activeTimers.clear();
    }
  }
}
