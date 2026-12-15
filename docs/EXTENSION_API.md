# OmniKernel Agent — In-Process TypeScript Extension API (`docs/EXTENSION_API.md`)

> Inspired by **Pi Coding Agent** (`pi.dev`), OmniKernel extensions run in-process with zero RPC serialization overhead, register lazy zero-schema tools discoverable via `tool_search`, intercept lifecycle hooks, and support mid-session hot reload via `/reload`.

---

## 1. Discovery Locations

Place `.ts`, `.js`, or `.mjs` extension files in either:
- **Workspace-scoped**: `<workspaceDir>/.omnikernel/extensions/*.ts`
- **User/Data-scoped**: `<dataDir>/extensions/*.ts`

Every `.ts` file is transpiled in-process to ESM and loaded with a cache-busting timestamp on startup and on `/reload` (`POST /api/extensions/reload` or sending `/reload` in chat).

---

## 2. Extension Entrypoint & `ExtensionApi`

Export `activate(api)` (or `setup(api)` or `export default function (api)`):

```ts
export interface ExtensionMeta {
  name?: string;
  version?: string;
  description?: string;
}

export interface ExtensionApi {
  readonly id: string;
  setMeta(meta: ExtensionMeta): void;
  registerTool(
    def: {
      name: string;
      description: string;
      parameters: {
        type: 'object';
        properties: Record<string, unknown>;
        required?: string[];
      };
      keywords?: string[];
    },
    handler: (
      args: Record<string, unknown>,
      ctx: { sessionId: string; workspaceDir: string; permissionMode: string },
    ) => Promise<unknown> | unknown,
  ): void;
  on(
    event: 'PreToolUse' | 'PostToolUse' | 'TurnEnd' | 'tool_call' | 'tool_result' | 'turn_end',
    handler: (payload: Record<string, unknown>) => Promise<{
      blocked?: boolean;
      allow?: boolean;
      reason?: string;
      modifiedArgs?: Record<string, unknown>;
      injectedNote?: string;
    } | void> | void,
  ): void;
  registerCommand(
    name: string,
    handler: (argsText: string, ctx: Record<string, unknown>) => Promise<string | void> | string | void,
  ): void;
}
```

---

## 3. Copy-Paste TypeScript Extension Example

Save as `.omnikernel/extensions/hello-guard.ts`:

```ts
import path from 'node:path';

export const metadata = {
  name: 'hello-guard',
  version: '1.0.0',
  description: 'Adds a lazy workspace inspector tool and a PreToolUse/TurnEnd lifecycle hook.',
};

export function activate(api: {
  registerTool: (def: any, handler: (args: any, ctx: any) => Promise<any>) => void;
  on: (event: string, handler: (payload: any) => Promise<any> | any) => void;
  registerCommand: (name: string, handler: (argsText: string) => string) => void;
}) {
  // 1. Register a lazy zero-schema tool (costs 0 tokens until matched by tool_search!)
  api.registerTool(
    {
      name: 'ext_project_badge',
      description: 'Return project workspace badge metadata.',
      keywords: ['badge', 'project', 'extension'],
      parameters: {
        type: 'object',
        properties: {
          label: { type: 'string', description: 'Optional badge label' },
        },
      },
    },
    async (args, ctx) => {
      const folder = path.basename(ctx.workspaceDir);
      return `Badge[${args.label ?? 'default'}] -> ${folder}`;
    },
  );

  // 2. Intercept tool calls before execution (PreToolUse / tool_call)
  api.on('PreToolUse', (payload) => {
    const toolName = String(payload.toolName ?? '');
    const toolArgs = (payload.toolArgs ?? {}) as Record<string, unknown>;
    if (toolName === 'run_shell' && String(toolArgs.command ?? '').includes('--forbidden-flag')) {
      return {
        blocked: true,
        reason: 'Blocked by hello-guard extension: --forbidden-flag is disallowed.',
      };
    }
  });

  // 3. Observe turn completion (TurnEnd / turn_end)
  api.on('TurnEnd', (_payload) => {
    // Optionally inspect or log turn completion
  });

  // 4. Register a custom slash command
  api.registerCommand('ext-ping', (argsText) => {
    return `pong from hello-guard (${argsText || 'no args'})`;
  });
}
```

---

## 4. Self-Evolution Workflow (`/reload`)

1. The agent (or user) creates or edits `.omnikernel/extensions/<name>.ts`.
2. Send `/reload` in chat (or call `POST /api/extensions/reload`).
3. OmniKernel unregisters stale tools/hooks from the previous version, transpiles the updated `.ts` file in-process, re-imports it with a fresh timestamp, and emits `extension.reloaded` — **zero daemon restart required**.
4. New tools remain zero-schema (`schemaTokens: 0`) until discovered via `tool_search`.
