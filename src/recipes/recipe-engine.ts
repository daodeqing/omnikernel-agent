import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { z } from 'zod';
import type { GatewayPool } from '../providers/gateway-pool.js';
import type { SafetyGuard } from '../runtime/safety-guard.js';
import type {
  ModelRole,
  PermissionMode,
  RecipeRunResult,
  RecipeStep,
  RecipeStepResult,
  RecipeSummary,
} from '../types.js';

const MODEL_ROLES = [
  'chat',
  'planner',
  'executor',
  'reviewer',
  'visionHelper',
  'reasoningHelper',
  'judge',
] as const;

const RecipeParameterSchema = z.object({
  description: z.string().optional(),
  default: z
    .union([z.string(), z.number(), z.boolean()])
    .transform((v) => String(v))
    .optional(),
  required: z.boolean().optional(),
});

const RecipeStepSchema = z.object({
  id: z.string().min(1).optional(),
  title: z.string().min(1),
  prompt: z.string().optional(),
  shell: z.string().optional(),
  modelRole: z.enum(MODEL_ROLES).optional(),
  parallel: z.boolean().optional(),
  dependsOn: z.array(z.string()).optional(),
});

const RecipeDocumentSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().min(1),
  description: z.string().optional(),
  version: z
    .union([z.string(), z.number()])
    .transform((v) => String(v))
    .optional(),
  parameters: z.record(RecipeParameterSchema).optional(),
  steps: z.array(RecipeStepSchema).min(1),
});

function interpolateTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (_full, key: string) => {
    return Object.prototype.hasOwnProperty.call(vars, key) ? vars[key] : '';
  });
}

async function runCrossPlatformShell(
  command: string,
  cwd: string,
  timeoutMs = 30_000,
): Promise<{ ok: boolean; output: string; error?: string }> {
  const isWin = process.platform === 'win32';
  const shellExe = isWin
    ? 'powershell.exe'
    : fs.existsSync('/bin/bash')
      ? '/bin/bash'
      : '/bin/sh';
  const shellArgs = isWin
    ? ['-NoProfile', '-NonInteractive', '-Command', command]
    : ['-c', command];

  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const child = spawn(shellExe, shellArgs, {
      cwd,
      windowsHide: true,
      env: process.env,
    });

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
    }, timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        ok: false,
        output: [stdout, stderr].filter(Boolean).join('\n'),
        error: err.message,
      });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const output =
        stdout && stderr
          ? `${stdout.trimEnd()}\n[stderr]\n${stderr.trimEnd()}`
          : (stdout || stderr).trimEnd();
      const exitCode = code ?? (timedOut ? 124 : 1);
      resolve({
        ok: !timedOut && exitCode === 0,
        output,
        ...(timedOut
          ? { error: `Recipe shell step timed out after ${timeoutMs}ms` }
          : exitCode !== 0
            ? { error: `Command exited with code ${exitCode}` }
            : {}),
      });
    });
  });
}

export class RecipeEngine {
  private readonly dataDir: string;
  private workspaceDir: string;
  private readonly safetyGuard: SafetyGuard;
  private readonly gatewayPool?: GatewayPool;

  constructor(deps: {
    dataDir: string;
    workspaceDir: string;
    safetyGuard: SafetyGuard;
    gatewayPool?: GatewayPool;
  }) {
    this.dataDir = path.resolve(deps.dataDir);
    this.workspaceDir = path.resolve(deps.workspaceDir);
    this.safetyGuard = deps.safetyGuard;
    this.gatewayPool = deps.gatewayPool;
  }

  setWorkspaceDir(workspaceDir: string): void {
    this.workspaceDir = path.resolve(workspaceDir);
  }

  listRecipes(workspaceDirOverride?: string): RecipeSummary[] {
    const targetWorkspace = workspaceDirOverride
      ? path.resolve(workspaceDirOverride)
      : this.workspaceDir;

    const dirs = [
      path.join(targetWorkspace, '.omnikernel', 'recipes'),
      path.join(this.dataDir, 'recipes'),
    ];
    const seen = new Set<string>();
    const summaries: RecipeSummary[] = [];

    for (const dir of dirs) {
      if (!fs.existsSync(dir)) {
        continue;
      }
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }

      const files = entries
        .filter((e) => e.isFile() && /\.(?:yaml|yml)$/i.test(e.name))
        .map((e) => e.name)
        .sort((a, b) => a.localeCompare(b));

      for (const name of files) {
        const filePath = path.resolve(dir, name);
        if (seen.has(filePath)) continue;
        seen.add(filePath);

        try {
          const parsed = this.parseRecipeFile(filePath);
          summaries.push(parsed);
        } catch {
          // Skip invalid YAML recipes silently during directory listing; validate explicitly when run
        }
      }
    }

    return summaries;
  }

  parseRecipeFile(filePath: string): RecipeSummary {
    const rawText = fs.readFileSync(filePath, 'utf8');
    const rawDoc = YAML.parse(rawText) as unknown;
    const doc = RecipeDocumentSchema.parse(rawDoc);

    const fallbackId = path.basename(filePath, path.extname(filePath));
    const steps: RecipeStep[] = doc.steps.map((s, idx) => ({
      id: s.id || `step_${idx + 1}`,
      title: s.title,
      ...(s.prompt !== undefined ? { prompt: s.prompt } : {}),
      ...(s.shell !== undefined ? { shell: s.shell } : {}),
      ...(s.modelRole !== undefined ? { modelRole: s.modelRole as ModelRole } : {}),
      ...(s.parallel !== undefined ? { parallel: s.parallel } : {}),
      ...(s.dependsOn !== undefined ? { dependsOn: s.dependsOn } : {}),
    }));

    return {
      id: doc.id || fallbackId,
      name: doc.name,
      ...(doc.description ? { description: doc.description } : {}),
      filePath,
      ...(doc.version ? { version: doc.version } : {}),
      ...(doc.parameters ? { parameters: doc.parameters } : {}),
      steps,
    };
  }

  async runRecipe(input: {
    recipeId: string;
    params?: Record<string, string>;
    sessionId?: string;
    permissionMode?: PermissionMode;
    workspaceDir?: string;
  }): Promise<RecipeRunResult> {
    const startedAt = Date.now();
    const runId = `recipe_${crypto.randomUUID().slice(0, 8)}`;
    const targetWorkspace = input.workspaceDir
      ? path.resolve(input.workspaceDir)
      : this.workspaceDir;

    const recipes = this.listRecipes(targetWorkspace);
    const recipe = recipes.find(
      (r) =>
        r.id === input.recipeId ||
        path.basename(r.filePath) === input.recipeId ||
        path.basename(r.filePath, path.extname(r.filePath)) === input.recipeId,
    );
    if (!recipe) {
      throw new Error(`Recipe not found: ${input.recipeId}`);
    }

    const resolvedParams: Record<string, string> = {};
    const provided = input.params ?? {};

    if (recipe.parameters) {
      for (const [key, spec] of Object.entries(recipe.parameters)) {
        const val = provided[key] ?? spec.default;
        if (spec.required && (val === undefined || val === '')) {
          throw new Error(`Missing required recipe parameter: ${key}`);
        }
        if (val !== undefined) {
          resolvedParams[key] = String(val);
        }
      }
    }
    for (const [k, v] of Object.entries(provided)) {
      resolvedParams[k] = String(v);
    }

    const permissionMode: PermissionMode = input.permissionMode ?? 'workspace';
    const hasDependencies = recipe.steps.some(
      (s) => Array.isArray(s.dependsOn) && s.dependsOn.length > 0,
    );

    const stepResults: RecipeStepResult[] = [];
    const resultsById = new Map<string, RecipeStepResult>();

    const executeSingleStep = async (step: RecipeStep): Promise<RecipeStepResult> => {
      const stepStarted = Date.now();
      const outputs: string[] = [];

      try {
        if (step.shell) {
          const command = interpolateTemplate(step.shell, resolvedParams);
          const safety = this.safetyGuard.evaluate(
            'run_shell',
            { command },
            permissionMode,
            targetWorkspace,
          );

          if (!safety.allowed) {
            if (safety.requiresApproval && input.sessionId) {
              const reason =
                safety.riskReason || `Recipe step '${step.id}' shell command requires approval`;
              const { decisionPromise } = this.safetyGuard.requestApproval(
                input.sessionId,
                'run_shell',
                { command, recipeId: recipe.id, stepId: step.id },
                reason,
              );
              const decision = await decisionPromise;
              if (!decision.approved) {
                return {
                  stepId: step.id,
                  ok: false,
                  output: '',
                  durationMs: Date.now() - stepStarted,
                  error: `Blocked by SafetyGuard: ${reason}${decision.note ? ` (${decision.note})` : ''}`,
                };
              }
            } else {
              return {
                stepId: step.id,
                ok: false,
                output: '',
                durationMs: Date.now() - stepStarted,
                error: safety.riskReason || 'Blocked by SafetyGuard',
              };
            }
          }

          const shellRes = await runCrossPlatformShell(command, targetWorkspace);
          if (!shellRes.ok) {
            return {
              stepId: step.id,
              ok: false,
              output: shellRes.output,
              durationMs: Date.now() - stepStarted,
              error: shellRes.error || 'Shell step failed',
            };
          }
          if (shellRes.output) {
            outputs.push(shellRes.output);
          }
        }

        if (step.prompt) {
          const interpolatedPrompt = interpolateTemplate(step.prompt, resolvedParams);
          let promptOutput = `[Prompt (${step.modelRole || 'chat'})]: ${interpolatedPrompt}`;

          if (this.gatewayPool) {
            const enabledGateways = this.gatewayPool
              .getGateways()
              .filter((g) => g.enabled && g.baseUrl.length > 0);
            if (enabledGateways.length > 0) {
              try {
                const resp = await this.gatewayPool.completeChat({
                  stream: true,
                  signal: AbortSignal.timeout(8000),
                  messages: [
                    {
                      role: 'system',
                      content: `Execute recipe step "${step.title}" concisely.`,
                    },
                    {
                      role: 'user',
                      content: interpolatedPrompt,
                    },
                  ],
                });
                if (resp.content.trim()) {
                  promptOutput = resp.content.trim();
                }
              } catch {
                // Offline fallback preserves interpolated prompt note
              }
            }
          }

          outputs.push(promptOutput);
        }

        return {
          stepId: step.id,
          ok: true,
          output: outputs.join('\n') || `Completed step ${step.title}`,
          durationMs: Math.max(1, Date.now() - stepStarted),
        };
      } catch (error) {
        return {
          stepId: step.id,
          ok: false,
          output: outputs.join('\n'),
          durationMs: Math.max(1, Date.now() - stepStarted),
          error: error instanceof Error ? error.message : String(error),
        };
      }
    };

    if (!hasDependencies) {
      // Sequential steps run in order; consecutive parallel: true steps run concurrently
      let i = 0;
      while (i < recipe.steps.length) {
        if (recipe.steps[i].parallel) {
          const batch: RecipeStep[] = [];
          while (i < recipe.steps.length && recipe.steps[i].parallel) {
            batch.push(recipe.steps[i]);
            i += 1;
          }
          const batchResults = await Promise.all(batch.map((s) => executeSingleStep(s)));
          for (const res of batchResults) {
            stepResults.push(res);
            resultsById.set(res.stepId, res);
          }
        } else {
          const res = await executeSingleStep(recipe.steps[i]);
          stepResults.push(res);
          resultsById.set(res.stepId, res);
          i += 1;
        }
      }
    } else {
      // Dependency-aware DAG wave execution
      const remaining = [...recipe.steps];
      while (remaining.length > 0) {
        const ready: RecipeStep[] = [];
        const blockedByFailed: RecipeStep[] = [];

        for (const step of remaining) {
          const deps = step.dependsOn ?? [];
          const allDone = deps.every((d) => resultsById.has(d));
          if (!allDone) continue;
          const anyFailed = deps.some((d) => resultsById.get(d)?.ok === false);
          if (anyFailed) {
            blockedByFailed.push(step);
          } else {
            ready.push(step);
          }
        }

        for (const skipped of blockedByFailed) {
          const skipRes: RecipeStepResult = {
            stepId: skipped.id,
            ok: false,
            output: '',
            durationMs: 0,
            error: 'Skipped because an upstream dependency step failed',
          };
          stepResults.push(skipRes);
          resultsById.set(skipped.id, skipRes);
        }

        if (ready.length === 0 && blockedByFailed.length === 0) {
          for (const stuck of remaining) {
            const errRes: RecipeStepResult = {
              stepId: stuck.id,
              ok: false,
              output: '',
              durationMs: 0,
              error: 'Unresolvable or cyclic dependsOn reference',
            };
            stepResults.push(errRes);
            resultsById.set(stuck.id, errRes);
          }
          break;
        }

        const parallelBatch = ready.filter((s) => s.parallel);
        const sequentialBatch = ready.filter((s) => !s.parallel);

        if (parallelBatch.length > 0) {
          const resList = await Promise.all(parallelBatch.map((s) => executeSingleStep(s)));
          for (const res of resList) {
            stepResults.push(res);
            resultsById.set(res.stepId, res);
          }
        }

        for (const seqStep of sequentialBatch) {
          const res = await executeSingleStep(seqStep);
          stepResults.push(res);
          resultsById.set(seqStep.id, res);
        }

        for (const doneId of resultsById.keys()) {
          const idx = remaining.findIndex((s) => s.id === doneId);
          if (idx !== -1) remaining.splice(idx, 1);
        }
      }
    }

    return {
      recipeId: recipe.id,
      runId,
      ok: stepResults.every((r) => r.ok),
      steps: stepResults,
      startedAt,
      finishedAt: Date.now(),
    };
  }
}
