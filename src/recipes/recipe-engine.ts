import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { z } from 'zod';
import type { GatewayPool } from '../providers/gateway-pool.js';
import {
  RoleRequestError,
  type RoleRequestService,
} from '../providers/role-request-service.js';
import {
  intersectPermissionModes,
  type SafetyGuard,
} from '../runtime/safety-guard.js';
import type { OmniDatabase } from '../storage/database.js';
import type {
  DurableRunDetail,
  DurableRunEventRecord,
  DurableRunRecord,
  DurableRunStatus,
  DurableRunStepRecord,
  DurableStepStatus,
  ModelRole,
  PermissionMode,
  RecipeParameterSpec,
  RecipeRunResult,
  RecipeStep,
  RecipeStepResult,
  RecipeSummary,
  SideEffectClass,
  StreamEventType,
} from '../types.js';

const MODEL_ROLES = [
  'chat',
  'planner',
  'executor',
  'reviewer',
  'visionHelper',
  'reasoningHelper',
  'judge',
  'fastDecision',
] as const;

const SIDE_EFFECT_CLASSES = ['read_only', 'idempotent', 'external_side_effect'] as const;

const DEFAULT_MODEL_TIMEOUT_MS = 120_000;
const DEFAULT_SHELL_TIMEOUT_MS = 30_000;

const FORBIDDEN_PATH_SEGMENTS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'valueOf',
  'hasOwnProperty',
]);

const ALLOWED_JSON_SCHEMA_KEYWORDS = new Set([
  'type',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'enum',
  'minimum',
  'maximum',
  'minLength',
  'maxLength',
  'description',
]);

const ALLOWED_JSON_SCHEMA_TYPES = new Set([
  'object',
  'array',
  'string',
  'number',
  'integer',
  'boolean',
  'null',
]);

const SAFE_TEMPLATE_PATH_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;

const RecipeParameterSchema = z.object({
  description: z.string().optional(),
  type: z.enum(['string', 'number', 'boolean', 'object', 'array']).optional(),
  default: z.unknown().optional(),
  required: z.boolean().optional(),
});

const RecipeBrowserInspectSchema = z.object({
  url: z.string().min(1),
  viewports: z
    .array(
      z.object({
        width: z.number().int().positive().max(3840),
        height: z.number().int().positive().max(2160),
        label: z.string().optional(),
      }),
    )
    .optional(),
  checkOverflow: z.boolean().optional(),
  expectedText: z.string().optional(),
});

const RecipeStepSchema = z.object({
  id: z.string().min(1).optional(),
  title: z.string().min(1),
  prompt: z.string().optional(),
  shell: z.string().optional(),
  program: z.string().min(1).optional(),
  argv: z.array(z.union([z.string(), z.number(), z.boolean()])).optional(),
  stdin: z.string().optional(),
  browserInspect: RecipeBrowserInspectSchema.optional(),
  modelRole: z.enum(MODEL_ROLES).optional(),
  timeoutMs: z.number().int().positive().max(600_000).optional(),
  maxTokens: z.number().int().positive().max(32_768).optional(),
  outputSchema: z.record(z.unknown()).optional(),
  sideEffectClass: z.enum(SIDE_EFFECT_CLASSES).optional(),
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
  timeoutMs: z.number().int().positive().max(1_800_000).optional(),
  parameters: z.record(RecipeParameterSchema).optional(),
  steps: z.array(RecipeStepSchema).min(1),
});

export function isRecipeV2(recipe: Pick<RecipeSummary, 'version'>): boolean {
  return typeof recipe.version === 'string' && /^2(?:\.|$)/.test(recipe.version.trim());
}

/**
 * Validates that a schema strictly conforms to the safe restricted JSON Schema subset.
 * Rejects remote/local $ref, unknown keywords, and unconstrained constructs.
 */
export function validateRestrictedJsonSchema(
  schema: unknown,
  pathLabel = 'outputSchema',
  depth = 0,
): string | null {
  if (depth > 8) {
    return `${pathLabel}: schema nesting depth exceeded (max 8)`;
  }
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return `${pathLabel}: must be a JSON object`;
  }
  const obj = schema as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!ALLOWED_JSON_SCHEMA_KEYWORDS.has(key)) {
      return `${pathLabel}: unsupported or forbidden JSON Schema keyword '${key}'`;
    }
  }
  if (typeof obj.type !== 'string' || !ALLOWED_JSON_SCHEMA_TYPES.has(obj.type)) {
    return `${pathLabel}: valid 'type' is required (${[...ALLOWED_JSON_SCHEMA_TYPES].join('|')})`;
  }
  if (obj.additionalProperties !== undefined && typeof obj.additionalProperties !== 'boolean') {
    return `${pathLabel}: additionalProperties must be a boolean`;
  }
  if (obj.required !== undefined) {
    if (!Array.isArray(obj.required) || !obj.required.every((r) => typeof r === 'string')) {
      return `${pathLabel}: required must be an array of strings`;
    }
  }
  if (obj.enum !== undefined && !Array.isArray(obj.enum)) {
    return `${pathLabel}: enum must be an array`;
  }
  if (obj.properties !== undefined) {
    if (!obj.properties || typeof obj.properties !== 'object' || Array.isArray(obj.properties)) {
      return `${pathLabel}: properties must be an object`;
    }
    for (const [propKey, propSchema] of Object.entries(obj.properties as Record<string, unknown>)) {
      if (FORBIDDEN_PATH_SEGMENTS.has(propKey)) {
        return `${pathLabel}: forbidden property key '${propKey}'`;
      }
      const err = validateRestrictedJsonSchema(propSchema, `${pathLabel}.properties.${propKey}`, depth + 1);
      if (err) return err;
    }
  }
  if (obj.items !== undefined) {
    const err = validateRestrictedJsonSchema(obj.items, `${pathLabel}.items`, depth + 1);
    if (err) return err;
  }
  return null;
}

export function validateValueAgainstSchema(
  value: unknown,
  schema: Record<string, unknown>,
  pathLabel = '$',
): string | null {
  const expectedType = schema.type as string;
  if (expectedType === 'null') {
    if (value !== null) return `${pathLabel}: expected null`;
  } else if (expectedType === 'boolean') {
    if (typeof value !== 'boolean') return `${pathLabel}: expected boolean, got ${typeof value}`;
  } else if (expectedType === 'string') {
    if (typeof value !== 'string') return `${pathLabel}: expected string, got ${typeof value}`;
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
      return `${pathLabel}: string length < ${schema.minLength}`;
    }
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
      return `${pathLabel}: string length > ${schema.maxLength}`;
    }
  } else if (expectedType === 'number' || expectedType === 'integer') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return `${pathLabel}: expected ${expectedType}, got ${typeof value}`;
    }
    if (expectedType === 'integer' && !Number.isInteger(value)) {
      return `${pathLabel}: expected integer, got ${value}`;
    }
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      return `${pathLabel}: value ${value} < minimum ${schema.minimum}`;
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      return `${pathLabel}: value ${value} > maximum ${schema.maximum}`;
    }
  } else if (expectedType === 'array') {
    if (!Array.isArray(value)) return `${pathLabel}: expected array`;
    if (schema.items && typeof schema.items === 'object') {
      for (let i = 0; i < value.length; i += 1) {
        const err = validateValueAgainstSchema(
          value[i],
          schema.items as Record<string, unknown>,
          `${pathLabel}[${i}]`,
        );
        if (err) return err;
      }
    }
  } else if (expectedType === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return `${pathLabel}: expected object`;
    }
    const obj = value as Record<string, unknown>;
    const props = (schema.properties as Record<string, Record<string, unknown>> | undefined) ?? {};
    const required = (schema.required as string[] | undefined) ?? [];

    for (const reqKey of required) {
      if (!Object.prototype.hasOwnProperty.call(obj, reqKey) || obj[reqKey] === undefined) {
        return `${pathLabel}: missing required property '${reqKey}'`;
      }
    }
    for (const [k, v] of Object.entries(obj)) {
      if (FORBIDDEN_PATH_SEGMENTS.has(k)) {
        return `${pathLabel}: forbidden property '${k}'`;
      }
      if (Object.prototype.hasOwnProperty.call(props, k)) {
        const err = validateValueAgainstSchema(v, props[k], `${pathLabel}.${k}`);
        if (err) return err;
      } else if (schema.additionalProperties === false) {
        return `${pathLabel}: unexpected property '${k}' (additionalProperties=false)`;
      }
    }
  }

  if (Array.isArray(schema.enum)) {
    const matched = schema.enum.some((e) => Object.is(e, value));
    if (!matched) {
      return `${pathLabel}: value not in allowed enum`;
    }
  }

  return null;
}

function isFieldReachableInSchema(
  schema: Record<string, unknown>,
  fieldPath: string[],
): boolean {
  let cursor: Record<string, unknown> = schema;
  for (const seg of fieldPath) {
    if (cursor.type !== 'object') {
      return false;
    }
    const props = (cursor.properties as Record<string, Record<string, unknown>> | undefined) ?? {};
    if (Object.prototype.hasOwnProperty.call(props, seg)) {
      cursor = props[seg];
      continue;
    }
    if (cursor.additionalProperties === true || Object.keys(props).length === 0) {
      return true;
    }
    return false;
  }
  return true;
}

function extractTemplateExpressions(template: string): string[] {
  const found: string[] = [];
  const regex = /\{\{([\s\S]*?)\}\}/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(template)) !== null) {
    found.push((match[1] ?? '').trim());
  }
  return found;
}

function parseModelJsonOutput(raw: string): { ok: true; data: unknown } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'Empty response where JSON output was required' };
  }
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    const parsed = JSON.parse(candidate) as unknown;
    return { ok: true, data: parsed };
  } catch (err) {
    return {
      ok: false,
      error: `Invalid JSON output: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

function interpolateV1Template(template: string, vars: Record<string, unknown>): string {
  return template.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (_full, key: string) => {
    if (!Object.prototype.hasOwnProperty.call(vars, key)) return '';
    const v = vars[key];
    return v === undefined || v === null ? '' : String(v);
  });
}

function resolveV2Expression(
  expr: string,
  params: Record<string, unknown>,
  stepOutputs: Map<string, { ok: boolean; output: string; outputData?: unknown }>,
  allowedDeps: ReadonlySet<string>,
): { value: unknown; found: boolean; error?: string } {
  if (!SAFE_TEMPLATE_PATH_RE.test(expr)) {
    return { value: undefined, found: false, error: `Forbidden template expression '{{${expr}}}'` };
  }
  const parts = expr.split('.');
  for (const seg of parts) {
    if (FORBIDDEN_PATH_SEGMENTS.has(seg)) {
      return { value: undefined, found: false, error: `Forbidden prototype key '${seg}' in '{{${expr}}}'` };
    }
  }

  if (parts[0] === 'steps') {
    if (parts.length < 3 || parts[2] !== 'output') {
      return {
        value: undefined,
        found: false,
        error: `Invalid step reference '{{${expr}}}': expected steps.<depId>.output[.field]`,
      };
    }
    const depId = parts[1];
    if (!allowedDeps.has(depId)) {
      return {
        value: undefined,
        found: false,
        error: `Step reference '${depId}' is not in declared dependsOn`,
      };
    }
    const depRes = stepOutputs.get(depId);
    if (!depRes || !depRes.ok) {
      return {
        value: undefined,
        found: false,
        error: `Referenced dependency step '${depId}' did not succeed`,
      };
    }
    let current: unknown = depRes.outputData !== undefined ? depRes.outputData : depRes.output;
    for (const seg of parts.slice(3)) {
      if (current === null || typeof current !== 'object' || Array.isArray(current)) {
        return {
          value: undefined,
          found: false,
          error: `Path segment '${seg}' not readable in '{{${expr}}}'`,
        };
      }
      if (!Object.prototype.hasOwnProperty.call(current, seg)) {
        return {
          value: undefined,
          found: false,
          error: `Missing field '${seg}' in '{{${expr}}}'`,
        };
      }
      current = (current as Record<string, unknown>)[seg];
    }
    return { value: current, found: true };
  }

  // Parameter lookup (supports both {{params.<key>}} and {{<key>}})
  const paramParts = parts[0] === 'params' && parts.length >= 2 ? parts.slice(1) : parts;
  let current: unknown = params;
  for (const seg of paramParts) {
    if (current === null || typeof current !== 'object' || Array.isArray(current)) {
      return { value: undefined, found: false, error: `Cannot traverse parameter '${expr}'` };
    }
    if (!Object.prototype.hasOwnProperty.call(current, seg)) {
      return { value: undefined, found: false, error: `Unknown parameter '${expr}'` };
    }
    current = (current as Record<string, unknown>)[seg];
  }
  return { value: current, found: true };
}

function interpolateV2Template(
  template: string,
  params: Record<string, unknown>,
  stepOutputs: Map<string, { ok: boolean; output: string; outputData?: unknown }>,
  allowedDeps: ReadonlySet<string>,
): {
  rendered: string;
  resolvedRefs: Record<string, unknown>;
  refTypes: Record<string, string>;
} {
  const resolvedRefs: Record<string, unknown> = {};
  const refTypes: Record<string, string> = {};

  const rendered = template.replace(/\{\{([\s\S]*?)\}\}/g, (_full, rawExpr: string) => {
    const expr = rawExpr.trim();
    const res = resolveV2Expression(expr, params, stepOutputs, allowedDeps);
    if (!res.found) {
      throw new Error(res.error || `Failed to resolve template '{{${expr}}}'`);
    }
    resolvedRefs[expr] = res.value;
    refTypes[expr] = res.value === null ? 'null' : Array.isArray(res.value) ? 'array' : typeof res.value;
    if (res.value === null || res.value === undefined) return '';
    if (typeof res.value === 'object') return JSON.stringify(res.value);
    return String(res.value);
  });

  return { rendered, resolvedRefs, refTypes };
}

export function validateRecipeV2(
  recipe: RecipeSummary,
  providedParams: Record<string, unknown> = {},
): string[] {
  const errors: string[] = [];
  const stepMap = new Map<string, RecipeStep>();

  // 1. Unique step IDs & schema checks
  for (const step of recipe.steps) {
    if (stepMap.has(step.id)) {
      errors.push(`Duplicate step ID: '${step.id}'`);
      continue;
    }
    stepMap.set(step.id, step);

    if (!step.prompt && !step.shell && !step.program && !step.browserInspect) {
      errors.push(`Step '${step.id}' must define prompt, shell, program, or browserInspect`);
    }

    if (step.outputSchema) {
      const schemaErr = validateRestrictedJsonSchema(step.outputSchema, `steps.${step.id}.outputSchema`);
      if (schemaErr) errors.push(schemaErr);
    }
  }

  // 2. Declared dependsOn existence & self-reference check
  for (const step of recipe.steps) {
    const deps = step.dependsOn ?? [];
    for (const dep of deps) {
      if (dep === step.id) {
        errors.push(`Step '${step.id}' cannot depend on itself`);
      } else if (!stepMap.has(dep)) {
        errors.push(`Step '${step.id}' references missing dependency '${dep}'`);
      }
    }
  }

  // 3. Cycle detection (3-color DFS)
  const visitState = new Map<string, 'visiting' | 'visited'>();
  const dfs = (id: string, stack: string[]) => {
    const st = visitState.get(id);
    if (st === 'visiting') {
      errors.push(`Cyclic dependency detected: ${[...stack, id].join(' -> ')}`);
      return;
    }
    if (st === 'visited') return;
    visitState.set(id, 'visiting');
    const step = stepMap.get(id);
    if (step) {
      for (const dep of step.dependsOn ?? []) {
        if (stepMap.has(dep)) {
          dfs(dep, [...stack, id]);
        }
      }
    }
    visitState.set(id, 'visited');
  };
  for (const step of recipe.steps) {
    if (!visitState.has(step.id)) {
      dfs(step.id, []);
    }
  }

  // 4. Template reference & shell injection checks
  const knownParamKeys = new Set<string>([
    ...Object.keys(recipe.parameters ?? {}),
    ...Object.keys(providedParams ?? {}),
  ]);

  for (const step of recipe.steps) {
    const allowedDeps = new Set(step.dependsOn ?? []);

    // In v2, interpolating untrusted/external data directly into shell source is forbidden
    if (step.shell) {
      const shellExprs = extractTemplateExpressions(step.shell);
      if (shellExprs.length > 0) {
        errors.push(
          `Step '${step.id}': Recipe v2 forbids interpolating template values into shell source (${shellExprs.join(', ')}); use fixed 'program' with 'argv'/'stdin' instead.`,
        );
      }
    }

    const templateFields: Array<{ label: string; text: string }> = [];
    if (step.prompt) templateFields.push({ label: 'prompt', text: step.prompt });
    if (step.stdin) templateFields.push({ label: 'stdin', text: step.stdin });
    if (step.browserInspect?.url) {
      templateFields.push({ label: 'browserInspect.url', text: step.browserInspect.url });
    }
    if (step.browserInspect?.expectedText) {
      templateFields.push({
        label: 'browserInspect.expectedText',
        text: step.browserInspect.expectedText,
      });
    }
    if (Array.isArray(step.argv)) {
      step.argv.forEach((arg, idx) => {
        if (typeof arg === 'string') {
          templateFields.push({ label: `argv[${idx}]`, text: arg });
        }
      });
    }

    for (const field of templateFields) {
      for (const expr of extractTemplateExpressions(field.text)) {
        if (!SAFE_TEMPLATE_PATH_RE.test(expr)) {
          errors.push(`Step '${step.id}' (${field.label}): invalid/forbidden expression '{{${expr}}}'`);
          continue;
        }
        const parts = expr.split('.');
        if (parts.some((p) => FORBIDDEN_PATH_SEGMENTS.has(p))) {
          errors.push(`Step '${step.id}' (${field.label}): forbidden prototype key in '{{${expr}}}'`);
          continue;
        }
        if (parts[0] === 'steps') {
          if (parts.length < 3 || parts[2] !== 'output') {
            errors.push(`Step '${step.id}' (${field.label}): invalid step reference '{{${expr}}}'`);
            continue;
          }
          const depId = parts[1];
          if (!stepMap.has(depId)) {
            errors.push(`Step '${step.id}' (${field.label}): references non-existent step '${depId}'`);
            continue;
          }
          if (!allowedDeps.has(depId)) {
            errors.push(
              `Step '${step.id}' (${field.label}): references step '${depId}' not declared in dependsOn`,
            );
            continue;
          }
          const depStep = stepMap.get(depId)!;
          const fieldPath = parts.slice(3);
          if (fieldPath.length > 0 && depStep.outputSchema) {
            if (!isFieldReachableInSchema(depStep.outputSchema, fieldPath)) {
              errors.push(
                `Step '${step.id}' (${field.label}): field '${fieldPath.join('.')}' is not reachable in '${depId}.outputSchema'`,
              );
            }
          }
        } else {
          const paramKey = parts[0] === 'params' && parts.length >= 2 ? parts[1] : parts[0];
          if (!knownParamKeys.has(paramKey)) {
            errors.push(`Step '${step.id}' (${field.label}): references undeclared parameter '${paramKey}'`);
          }
        }
      }
    }
  }

  return errors;
}

function combineSignals(signals: Array<AbortSignal | undefined>): AbortSignal | undefined {
  const active = signals.filter((s): s is AbortSignal => Boolean(s));
  if (active.length === 0) return undefined;
  if (active.length === 1) return active[0];
  return AbortSignal.any(active);
}

async function runCrossPlatformProcess(input: {
  kind: 'shell' | 'program';
  command?: string;
  program?: string;
  argv?: string[];
  stdin?: string;
  cwd: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<{ ok: boolean; output: string; error?: string; errorCode?: string }> {
  const timeoutMs = input.timeoutMs ?? DEFAULT_SHELL_TIMEOUT_MS;
  let exe: string;
  let args: string[];

  if (input.kind === 'program') {
    exe = input.program!;
    args = input.argv ?? [];
  } else {
    const isWin = process.platform === 'win32';
    exe = isWin
      ? 'powershell.exe'
      : fs.existsSync('/bin/bash')
        ? '/bin/bash'
        : '/bin/sh';
    args = isWin
      ? ['-NoProfile', '-NonInteractive', '-Command', input.command ?? '']
      : ['-c', input.command ?? ''];
  }

  return new Promise((resolve) => {
    if (input.signal?.aborted) {
      resolve({ ok: false, output: '', error: 'Step cancelled before start', errorCode: 'CANCELLED' });
      return;
    }

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let cancelled = false;
    let settled = false;

    const child = spawn(exe, args, {
      cwd: input.cwd,
      shell: false,
      windowsHide: true,
      env: process.env,
    });

    const killChild = () => {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
    };

    const onAbort = () => {
      cancelled = true;
      killChild();
    };
    input.signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      killChild();
    }, timeoutMs);

    if (input.stdin !== undefined && child.stdin) {
      try {
        child.stdin.write(input.stdin);
        child.stdin.end();
      } catch {
        // ignore stdin error
      }
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    const cleanup = () => {
      clearTimeout(timer);
      input.signal?.removeEventListener('abort', onAbort);
    };

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        ok: false,
        output: [stdout, stderr].filter(Boolean).join('\n'),
        error: err.message,
        errorCode: 'SPAWN_ERROR',
      });
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      const output =
        stdout && stderr
          ? `${stdout.trimEnd()}\n[stderr]\n${stderr.trimEnd()}`
          : (stdout || stderr).trimEnd();
      const exitCode = code ?? (timedOut ? 124 : 1);
      resolve({
        ok: !timedOut && !cancelled && exitCode === 0,
        output,
        ...(cancelled
          ? { error: 'Recipe step cancelled', errorCode: 'CANCELLED' }
          : timedOut
            ? { error: `Recipe process step timed out after ${timeoutMs}ms`, errorCode: 'TIMEOUT' }
            : exitCode !== 0
              ? { error: `Command exited with code ${exitCode}`, errorCode: 'NON_ZERO_EXIT' }
              : {}),
      });
    });
  });
}

export interface RunRecipeInput {
  recipeId: string;
  params?: Record<string, unknown>;
  sessionId?: string;
  spaceId?: string;
  actorId?: string;
  permissionMode?: PermissionMode;
  maxPermissionMode?: PermissionMode;
  workspaceDir?: string;
  unattended?: boolean;
  strictBudget?: boolean;
  deadlineMs?: number;
  signal?: AbortSignal;
  /** If true, returns immediately with status='waiting_approval' when approval is needed instead of blocking */
  pauseOnApproval?: boolean;
  /** Internal: resume an existing durable runId */
  resumeRunId?: string;
}

export class RecipeEngine {
  private readonly dataDir: string;
  private workspaceDir: string;
  private readonly safetyGuard: SafetyGuard;
  private readonly gatewayPool?: GatewayPool;
  private readonly roleRequestService?: RoleRequestService;
  private readonly db?: OmniDatabase;
  private readonly emitEvent?: (
    sessionId: string,
    type: StreamEventType,
    payload: Record<string, unknown>,
  ) => void;
  private readonly onRunEvent?: (event: DurableRunEventRecord) => void;
  private readonly activeRunControllers = new Map<string, AbortController>();
  private browserInspector?: (input: {
    url: string;
    viewports: Array<{ width: number; height: number; label?: string }>;
    checkOverflow?: boolean;
    expectedText?: string;
    sessionId?: string;
    spaceId?: string;
  }) => Promise<{
    ok: boolean;
    summary: string;
    data: Record<string, unknown>;
    error?: string;
  }>;

  constructor(deps: {
    dataDir: string;
    workspaceDir: string;
    safetyGuard: SafetyGuard;
    gatewayPool?: GatewayPool;
    roleRequestService?: RoleRequestService;
    db?: OmniDatabase;
    emitEvent?: (
      sessionId: string,
      type: StreamEventType,
      payload: Record<string, unknown>,
    ) => void;
    onRunEvent?: (event: DurableRunEventRecord) => void;
  }) {
    this.dataDir = path.resolve(deps.dataDir);
    this.workspaceDir = path.resolve(deps.workspaceDir);
    this.safetyGuard = deps.safetyGuard;
    this.gatewayPool = deps.gatewayPool;
    this.roleRequestService = deps.roleRequestService;
    this.db = deps.db;
    this.emitEvent = deps.emitEvent;
    this.onRunEvent = deps.onRunEvent;
  }

  setWorkspaceDir(workspaceDir: string): void {
    this.workspaceDir = path.resolve(workspaceDir);
  }

  setBrowserInspector(
    fn: NonNullable<RecipeEngine['browserInspector']>,
  ): void {
    this.browserInspector = fn;
  }

  private pushDurableEvent(eventRecord?: DurableRunEventRecord): void {
    if (!eventRecord) return;
    this.onRunEvent?.(eventRecord);
    if (this.emitEvent) {
      let parsedPayload: Record<string, unknown> = {};
      try {
        parsedPayload = JSON.parse(eventRecord.payload_json) as Record<string, unknown>;
      } catch {
        parsedPayload = {};
      }
      this.emitEvent(
        eventRecord.session_id || 'global',
        eventRecord.type as StreamEventType,
        {
          ...parsedPayload,
          runId: eventRecord.run_id,
          runSeq: eventRecord.seq,
        },
      );
    }
  }

  /**
   * Called on daemon startup to recover interrupted durable runs safely.
   * - External side-effect steps that were mid-execution transition to `needs_reconcile` (never re-executed blindly).
   * - Safe read-only/idempotent steps transition back to `queued` so the run can be resumed.
   * - Runs in `waiting_approval` remain `waiting_approval` awaiting user decision + resume.
   */
  recoverInterruptedRuns(): { reconciled: string[]; resumable: string[] } {
    if (!this.db) return { reconciled: [], resumable: [] };
    const runningRuns = this.db.listDurableRuns({ status: 'running', limit: 200 });
    const reconciled: string[] = [];
    const resumable: string[] = [];

    for (const run of runningRuns) {
      const steps = this.db.listRunSteps(run.run_id);
      let hasUncertainSideEffect = false;

      for (const st of steps) {
        if (st.status === 'running') {
          if (st.side_effect_class === 'external_side_effect') {
            hasUncertainSideEffect = true;
            const { eventRecord } = this.db.upsertRunStepWithEvent(
              {
                runId: run.run_id,
                stepId: st.step_id,
                attempt: st.attempt,
                title: st.title,
                kind: st.kind,
                sideEffectClass: st.side_effect_class,
                status: 'needs_reconcile',
                errorCode: 'RESTART_UNCERTAIN_SIDE_EFFECT',
                errorMessage:
                  'Daemon restarted while external side-effect step was executing; manual reconciliation required to prevent duplicate effects.',
                finishedAt: Date.now(),
              },
              {
                type: 'run.step.updated',
                payload: { stepId: st.step_id, status: 'needs_reconcile' },
              },
            );
            this.pushDurableEvent(eventRecord);
          } else {
            const { eventRecord } = this.db.upsertRunStepWithEvent(
              {
                runId: run.run_id,
                stepId: st.step_id,
                attempt: st.attempt,
                title: st.title,
                kind: st.kind,
                sideEffectClass: st.side_effect_class,
                status: 'queued',
                errorMessage: 'Reset to queued after daemon restart (safe read-only/idempotent step)',
              },
              {
                type: 'run.step.updated',
                payload: { stepId: st.step_id, status: 'queued' },
              },
            );
            this.pushDurableEvent(eventRecord);
          }
        }
      }

      if (hasUncertainSideEffect) {
        const { eventRecord } = this.db.updateDurableRunWithEvent(
          run.run_id,
          {
            status: 'needs_reconcile',
            leaseOwner: null,
            leaseExpiresAt: null,
            errorMessage: 'Interrupted during external side-effect step; requires reconciliation.',
          },
          {
            type: 'run.updated',
            payload: { status: 'needs_reconcile', reason: 'daemon_restart_side_effect' },
          },
        );
        this.pushDurableEvent(eventRecord);
        reconciled.push(run.run_id);
      } else {
        const { eventRecord } = this.db.updateDurableRunWithEvent(
          run.run_id,
          {
            status: 'queued',
            leaseOwner: null,
            leaseExpiresAt: null,
            errorMessage: 'Interrupted by daemon restart; safe to resume.',
          },
          {
            type: 'run.updated',
            payload: { status: 'queued', reason: 'daemon_restart_safe_recovery' },
          },
        );
        this.pushDurableEvent(eventRecord);
        resumable.push(run.run_id);
      }
    }

    return { reconciled, resumable };
  }

  listRuns(filter?: { sessionId?: string; status?: DurableRunStatus; limit?: number }): DurableRunRecord[] {
    return this.db ? this.db.listDurableRuns(filter) : [];
  }

  getRunDetail(runId: string): DurableRunDetail | undefined {
    if (!this.db) return undefined;
    const run = this.db.getDurableRun(runId);
    if (!run) return undefined;
    return {
      run,
      steps: this.db.listRunSteps(runId),
      costHolds: this.db.listCostHolds({ runId }),
    };
  }

  listRunEvents(runId: string, afterSeq = 0, limit = 5000): DurableRunEventRecord[] {
    return this.db ? this.db.listRunEvents(runId, afterSeq, limit) : [];
  }

  cancelRun(runId: string): DurableRunRecord {
    if (!this.db) {
      throw new Error('Database not attached to RecipeEngine');
    }
    const existing = this.db.getDurableRun(runId);
    if (!existing) {
      throw new Error(`Run not found: ${runId}`);
    }
    const controller = this.activeRunControllers.get(runId);
    if (controller) {
      controller.abort();
    }
    const { run, eventRecord } = this.db.updateDurableRunWithEvent(
      runId,
      {
        status: 'cancelled',
        cancelRequested: true,
        errorMessage: 'Cancelled by user',
        finishedAt: Date.now(),
      },
      {
        type: 'run.updated',
        payload: { status: 'cancelled' },
      },
    );
    this.pushDurableEvent(eventRecord);
    return run;
  }

  async resumeRun(
    runId: string,
    options?: { actorId?: string; workspaceDir?: string; pauseOnApproval?: boolean },
  ): Promise<RecipeRunResult> {
    if (!this.db) {
      throw new Error('Database not attached to RecipeEngine');
    }
    const run = this.db.getDurableRun(runId);
    if (!run) {
      throw new Error(`Run not found: ${runId}`);
    }
    if (run.status === 'needs_reconcile') {
      throw new Error(
        `Run '${runId}' is in needs_reconcile state due to uncertain external side effects and cannot be auto-resumed.`,
      );
    }
    if (run.status === 'succeeded' || run.status === 'cancelled') {
      const steps = this.db.listRunSteps(runId).map((s) => this.mapStepRecordToResult(s));
      return {
        recipeId: run.recipe_id || '',
        recipeVersion: run.recipe_version || undefined,
        runId: run.run_id,
        ok: run.status === 'succeeded',
        status: run.status,
        steps,
        startedAt: run.started_at ?? run.created_at,
        finishedAt: run.finished_at ?? run.updated_at,
        ...(run.error_message ? { error: run.error_message } : {}),
      };
    }
    if (!run.recipe_id) {
      throw new Error(`Run '${runId}' has no recipe_id to resume`);
    }

    let parsedParams: Record<string, unknown> = {};
    if (run.params_json) {
      try {
        parsedParams = JSON.parse(run.params_json) as Record<string, unknown>;
      } catch {
        parsedParams = {};
      }
    }

    const permissionMode = (run.permission_summary as PermissionMode | null) ?? 'workspace';
    return this.runRecipe({
      recipeId: run.recipe_id,
      params: parsedParams,
      sessionId: run.session_id ?? undefined,
      spaceId: run.space_id ?? undefined,
      actorId: options?.actorId ?? run.actor_id,
      permissionMode,
      maxPermissionMode: permissionMode,
      workspaceDir: options?.workspaceDir,
      pauseOnApproval: options?.pauseOnApproval ?? true,
      resumeRunId: runId,
    });
  }

  /**
   * Offline regression replay from sanitized recorded evidence — sends ZERO real gateway or shell requests.
   */
  replayRunOffline(runId: string): {
    sourceRunId: string;
    replayRunId: string;
    offline: true;
    requestsSent: 0;
    status: DurableRunStatus;
    steps: Array<{
      stepId: string;
      status: DurableStepStatus;
      modelRole: string | null;
      modelId: string | null;
      outputData?: unknown;
      outputText: string | null;
      promptTokens: number;
      completionTokens: number;
      microUsd: number;
      evidence?: unknown;
    }>;
  } {
    if (!this.db) {
      throw new Error('Database not attached to RecipeEngine');
    }
    const source = this.db.getDurableRun(runId);
    if (!source) {
      throw new Error(`Run not found: ${runId}`);
    }
    const sourceSteps = this.db.listRunSteps(runId);
    const replayRunId = `replay_${crypto.randomUUID().slice(0, 10)}`;

    const replayedSteps = sourceSteps.map((s) => {
      let outputData: unknown;
      let evidence: unknown;
      if (s.output_data_json) {
        try {
          outputData = JSON.parse(s.output_data_json);
        } catch {
          outputData = undefined;
        }
      }
      if (s.evidence_json) {
        try {
          evidence = JSON.parse(s.evidence_json);
        } catch {
          evidence = undefined;
        }
      }
      return {
        stepId: s.step_id,
        status: s.status,
        modelRole: s.model_role,
        modelId: s.model_id,
        ...(outputData !== undefined ? { outputData } : {}),
        outputText: s.output_text,
        promptTokens: s.prompt_tokens,
        completionTokens: s.completion_tokens,
        microUsd: s.micro_usd,
        ...(evidence !== undefined ? { evidence } : {}),
      };
    });

    return {
      sourceRunId: runId,
      replayRunId,
      offline: true,
      requestsSent: 0,
      status: source.status,
      steps: replayedSteps,
    };
  }

  private mapStepRecordToResult(s: DurableRunStepRecord): RecipeStepResult {
    let outputData: unknown;
    if (s.output_data_json) {
      try {
        outputData = JSON.parse(s.output_data_json);
      } catch {
        outputData = undefined;
      }
    }
    return {
      stepId: s.step_id,
      ok: s.status === 'succeeded',
      status: s.status,
      output: s.output_text ?? '',
      ...(outputData !== undefined ? { outputData } : {}),
      durationMs:
        s.started_at && s.finished_at ? Math.max(0, s.finished_at - s.started_at) : 0,
      ...(s.model_role ? { modelRole: s.model_role } : {}),
      ...(s.gateway_id ? { gatewayId: s.gateway_id } : {}),
      ...(s.model_id ? { modelId: s.model_id } : {}),
      ...(s.request_id ? { requestId: s.request_id } : {}),
      ...(s.approval_id ? { approvalId: s.approval_id } : {}),
      promptTokens: s.prompt_tokens,
      completionTokens: s.completion_tokens,
      cachedTokens: s.cached_tokens,
      microUsd: s.micro_usd,
      ...(s.error_code ? { errorCode: s.error_code } : {}),
      ...(s.error_message ? { error: s.error_message } : {}),
    };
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
          // Skip invalid YAML recipes during listing; validated explicitly when executed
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
      ...(s.program !== undefined ? { program: s.program } : {}),
      ...(s.argv !== undefined ? { argv: s.argv } : {}),
      ...(s.stdin !== undefined ? { stdin: s.stdin } : {}),
      ...(s.browserInspect !== undefined ? { browserInspect: s.browserInspect } : {}),
      ...(s.modelRole !== undefined ? { modelRole: s.modelRole as ModelRole } : {}),
      ...(s.timeoutMs !== undefined ? { timeoutMs: s.timeoutMs } : {}),
      ...(s.maxTokens !== undefined ? { maxTokens: s.maxTokens } : {}),
      ...(s.outputSchema !== undefined ? { outputSchema: s.outputSchema } : {}),
      ...(s.sideEffectClass !== undefined ? { sideEffectClass: s.sideEffectClass } : {}),
      ...(s.parallel !== undefined ? { parallel: s.parallel } : {}),
      ...(s.dependsOn !== undefined ? { dependsOn: s.dependsOn } : {}),
    }));

    const paramsOut: Record<string, RecipeParameterSpec> | undefined = doc.parameters
      ? Object.fromEntries(
          Object.entries(doc.parameters).map(([k, v]) => [
            k,
            {
              ...(v.description !== undefined ? { description: v.description } : {}),
              ...(v.type !== undefined ? { type: v.type } : {}),
              ...(v.default !== undefined ? { default: v.default } : {}),
              ...(v.required !== undefined ? { required: v.required } : {}),
            },
          ]),
        )
      : undefined;

    return {
      id: doc.id || fallbackId,
      name: doc.name,
      ...(doc.description ? { description: doc.description } : {}),
      filePath,
      ...(doc.version ? { version: doc.version } : {}),
      ...(doc.timeoutMs !== undefined ? { timeoutMs: doc.timeoutMs } : {}),
      ...(paramsOut ? { parameters: paramsOut } : {}),
      steps,
    };
  }

  /**
   * Computes deterministic SHA-256 hash of a recipe file + params and verifies
   * whether every step is strictly read-only (safe for pre-approved unattended scheduling).
   */
  inspectRecipeTemplate(
    recipeId: string,
    params?: Record<string, unknown>,
    workspaceDirOverride?: string,
  ): {
    found: boolean;
    recipe?: RecipeSummary;
    templateHash: string;
    readOnly: boolean;
    sideEffectReasons: string[];
  } {
    const recipes = this.listRecipes(workspaceDirOverride);
    const recipe = recipes.find((r) => r.id === recipeId);
    if (!recipe) {
      return {
        found: false,
        templateHash: '',
        readOnly: false,
        sideEffectReasons: [`Recipe '${recipeId}' not found`],
      };
    }
    const rawContent = fs.existsSync(recipe.filePath)
      ? fs.readFileSync(recipe.filePath, 'utf8')
      : JSON.stringify(recipe);
    const canonicalParams = JSON.stringify(params ?? {}, Object.keys(params ?? {}).sort());
    const templateHash = crypto
      .createHash('sha256')
      .update(`${recipe.id}\n---\n${rawContent}\n---\n${canonicalParams}`)
      .digest('hex');

    const sideEffectReasons: string[] = [];
    for (const step of recipe.steps) {
      if (step.shell) {
        sideEffectReasons.push(`Step '${step.id}' executes shell command`);
      }
      if (step.program) {
        sideEffectReasons.push(`Step '${step.id}' executes external program '${step.program}'`);
      }
      if (step.sideEffectClass && step.sideEffectClass !== 'read_only') {
        sideEffectReasons.push(`Step '${step.id}' declares sideEffectClass='${step.sideEffectClass}'`);
      }
    }

    return {
      found: true,
      recipe,
      templateHash,
      readOnly: sideEffectReasons.length === 0,
      sideEffectReasons,
    };
  }

  async runRecipe(input: RunRecipeInput): Promise<RecipeRunResult> {
    const startedAt = Date.now();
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

    const v2 = isRecipeV2(recipe);
    const resolvedParams: Record<string, unknown> = {};
    const provided = input.params ?? {};

    if (recipe.parameters) {
      for (const [key, spec] of Object.entries(recipe.parameters)) {
        const hasProvided = Object.prototype.hasOwnProperty.call(provided, key) && provided[key] !== undefined;
        const val = hasProvided ? provided[key] : spec.default;
        if (spec.required && (val === undefined || val === '')) {
          throw new Error(`Missing required recipe parameter: ${key}`);
        }
        if (val !== undefined) {
          if (v2 && spec.type) {
            const actualType = Array.isArray(val) ? 'array' : typeof val;
            if (actualType !== spec.type) {
              throw new Error(`Parameter '${key}' expected type '${spec.type}', got '${actualType}'`);
            }
          }
          resolvedParams[key] = v2 ? val : String(val);
        }
      }
    }
    for (const [k, v] of Object.entries(provided)) {
      if (!Object.prototype.hasOwnProperty.call(resolvedParams, k) && v !== undefined) {
        resolvedParams[k] = v2 ? v : String(v);
      }
    }

    // Strict v2 pre-flight validation BEFORE creating or executing any steps
    if (v2) {
      const validationErrors = validateRecipeV2(recipe, resolvedParams);
      if (validationErrors.length > 0) {
        const failRunId = input.resumeRunId || `recipe_${crypto.randomUUID().slice(0, 10)}`;
        const errMessage = `Recipe v2 validation failed: ${validationErrors.join('; ')}`;
        if (this.db && !input.resumeRunId) {
          this.db.createDurableRun({
            runId: failRunId,
            kind: 'recipe',
            recipeId: recipe.id,
            recipeVersion: recipe.version ?? '2',
            sessionId: input.sessionId ?? null,
            spaceId: input.spaceId ?? null,
            actorId: input.actorId ?? 'local-master',
            permissionSummary: input.permissionMode ?? 'workspace',
            status: 'failed',
            paramsJson: JSON.stringify(resolvedParams),
          });
          const { eventRecord } = this.db.updateDurableRunWithEvent(
            failRunId,
            { status: 'failed', errorMessage: errMessage, finishedAt: Date.now() },
            { type: 'run.updated', payload: { status: 'failed', error: errMessage } },
          );
          this.pushDurableEvent(eventRecord);
        }
        return {
          recipeId: recipe.id,
          recipeVersion: recipe.version,
          runId: failRunId,
          ok: false,
          status: 'failed',
          steps: [],
          startedAt,
          finishedAt: Date.now(),
          error: errMessage,
        };
      }
    }

    // Enforce permission intersection (prevents self-reported escalation)
    const effectivePermission: PermissionMode = intersectPermissionModes(
      input.permissionMode ?? 'workspace',
      input.maxPermissionMode,
    );
    const actorId = input.actorId?.trim() || 'local-master';
    const session = input.sessionId && this.db ? this.db.getSession(input.sessionId) : undefined;
    const spaceId = input.spaceId || session?.space_id || 'default-space';

    const runId = input.resumeRunId || `recipe_${crypto.randomUUID().slice(0, 10)}`;
    const runController = new AbortController();
    this.activeRunControllers.set(runId, runController);

    const deadlineMs = input.deadlineMs ?? recipe.timeoutMs;
    const runSignal = combineSignals([
      input.signal,
      runController.signal,
      deadlineMs ? AbortSignal.timeout(deadlineMs) : undefined,
    ]);

    const priorSucceededByStepId = new Map<string, DurableRunStepRecord>();
    const priorWaitingByStepId = new Map<string, DurableRunStepRecord>();

    if (this.db) {
      if (!input.resumeRunId) {
        this.db.createDurableRun({
          runId,
          kind: 'recipe',
          recipeId: recipe.id,
          recipeVersion: recipe.version ?? '1',
          sessionId: input.sessionId ?? null,
          spaceId,
          actorId,
          permissionSummary: effectivePermission,
          status: 'running',
          paramsJson: JSON.stringify(resolvedParams),
          leaseOwner: `daemon:${process.pid}`,
          leaseExpiresAt: Date.now() + (deadlineMs ?? 600_000),
        });
        const { eventRecord } = this.db.updateDurableRunWithEvent(
          runId,
          { status: 'running' },
          {
            type: 'run.updated',
            payload: {
              status: 'running',
              recipeId: recipe.id,
              recipeVersion: recipe.version ?? '1',
            },
          },
        );
        this.pushDurableEvent(eventRecord);
      } else {
        const existingSteps = this.db.listRunSteps(runId);
        for (const st of existingSteps) {
          if (st.status === 'succeeded') {
            priorSucceededByStepId.set(st.step_id, st);
          } else if (st.status === 'waiting_approval') {
            priorWaitingByStepId.set(st.step_id, st);
          }
        }
        const { eventRecord } = this.db.updateDurableRunWithEvent(
          runId,
          {
            status: 'running',
            leaseOwner: `daemon:${process.pid}`,
            leaseExpiresAt: Date.now() + (deadlineMs ?? 600_000),
            errorMessage: null,
          },
          { type: 'run.updated', payload: { status: 'running', resumed: true } },
        );
        this.pushDurableEvent(eventRecord);
      }
    }

    const stepResults: RecipeStepResult[] = [];
    const resultsById = new Map<string, RecipeStepResult>();
    let pausedForApproval = false;
    let runCancelled = false;

    const persistStep = (
      step: RecipeStep,
      kind: 'model' | 'shell' | 'program' | 'approval' | 'browser_inspect',
      sideEffectClass: SideEffectClass,
      status: DurableStepStatus,
      fields: Partial<{
        modelRole: string | null;
        gatewayId: string | null;
        modelId: string | null;
        requestId: string | null;
        approvalId: string | null;
        inputSummaryJson: string | null;
        outputText: string | null;
        outputDataJson: string | null;
        evidenceJson: string | null;
        promptTokens: number;
        completionTokens: number;
        cachedTokens: number;
        microUsd: number;
        errorCode: string | null;
        errorMessage: string | null;
        startedAt: number | null;
        finishedAt: number | null;
      }>,
    ) => {
      if (!this.db) return;
      const { eventRecord } = this.db.upsertRunStepWithEvent(
        {
          runId,
          stepId: step.id,
          attempt: 1,
          title: step.title,
          kind,
          sideEffectClass,
          status,
          ...fields,
        },
        {
          type: 'run.step.updated',
          payload: {
            stepId: step.id,
            title: step.title,
            status,
            ...(fields.modelRole ? { modelRole: fields.modelRole } : {}),
            ...(fields.modelId ? { modelId: fields.modelId } : {}),
            ...(fields.gatewayId ? { gatewayId: fields.gatewayId } : {}),
            ...(fields.approvalId ? { approvalId: fields.approvalId } : {}),
            ...(fields.errorMessage ? { error: fields.errorMessage } : {}),
          },
        },
      );
      this.pushDurableEvent(eventRecord);
    };

    const executeSingleStep = async (step: RecipeStep): Promise<RecipeStepResult> => {
      // On resume, reuse already-succeeded upstream steps without re-executing!
      const alreadySucceeded = priorSucceededByStepId.get(step.id);
      if (alreadySucceeded) {
        return this.mapStepRecordToResult(alreadySucceeded);
      }

      const stepStarted = Date.now();
      const stepKind: 'model' | 'shell' | 'program' | 'browser_inspect' = step.browserInspect
        ? 'browser_inspect'
        : step.program
          ? 'program'
          : step.shell
            ? 'shell'
            : 'model';
      const sideEffectClass: SideEffectClass =
        step.sideEffectClass ??
        (stepKind === 'model' || stepKind === 'browser_inspect'
          ? 'read_only'
          : 'external_side_effect');

      if (runSignal?.aborted) {
        runCancelled = true;
        persistStep(step, stepKind, sideEffectClass, 'cancelled', {
          errorCode: 'CANCELLED',
          errorMessage: 'Run cancelled before step start',
          startedAt: stepStarted,
          finishedAt: Date.now(),
        });
        return {
          stepId: step.id,
          ok: false,
          status: 'cancelled',
          output: '',
          durationMs: 0,
          errorCode: 'CANCELLED',
          error: 'Run cancelled before step start',
        };
      }

      const allowedDeps = new Set(step.dependsOn ?? []);
      const stepOutputsMap = new Map<string, { ok: boolean; output: string; outputData?: unknown }>();
      for (const [k, v] of resultsById.entries()) {
        stepOutputsMap.set(k, { ok: v.ok, output: v.output, outputData: v.outputData });
      }

      const outputs: string[] = [];
      let outputData: unknown;
      let modelRoleUsed: string | undefined = step.modelRole;
      let gatewayIdUsed: string | undefined;
      let modelIdUsed: string | undefined;
      let requestIdUsed: string | undefined;
      let promptTokens = 0;
      let completionTokens = 0;
      let cachedTokens = 0;
      let microUsd = 0;
      let inputSummary: Record<string, unknown> = {};

      try {
        // 0. Read-only isolated browser viewport inspection (Wave 4)
        if (step.browserInspect) {
          if (!this.browserInspector) {
            throw new Error('Isolated browser inspector is not attached or disabled');
          }
          const rawUrl = step.browserInspect.url;
          const resolvedUrl = v2
            ? interpolateV2Template(rawUrl, resolvedParams, stepOutputsMap, allowedDeps).rendered
            : interpolateV1Template(rawUrl, resolvedParams);
          const resolvedExpected = step.browserInspect.expectedText
            ? v2
              ? interpolateV2Template(
                  step.browserInspect.expectedText,
                  resolvedParams,
                  stepOutputsMap,
                  allowedDeps,
                ).rendered
              : interpolateV1Template(step.browserInspect.expectedText, resolvedParams)
            : undefined;
          const viewports =
            step.browserInspect.viewports && step.browserInspect.viewports.length > 0
              ? step.browserInspect.viewports
              : [
                  { width: 1280, height: 800, label: 'desktop' },
                  { width: 640, height: 800, label: 'split' },
                ];
          inputSummary = { url: resolvedUrl, viewports };
          persistStep(step, 'browser_inspect', 'read_only', 'running', {
            inputSummaryJson: JSON.stringify(inputSummary),
            startedAt: stepStarted,
          });
          const inspectRes = await this.browserInspector({
            url: resolvedUrl,
            viewports,
            checkOverflow: step.browserInspect.checkOverflow !== false,
            expectedText: resolvedExpected,
            sessionId: input.sessionId,
            spaceId: input.spaceId,
          });
          if (!inspectRes.ok) {
            throw new Error(inspectRes.error || 'Browser viewport inspection failed');
          }
          outputs.push(inspectRes.summary);
          outputData = inspectRes.data;
        }

        // 1. Safe fixed-program execution (preferred in v2 for untrusted data)
        if (step.program) {
          const resolvedArgv: string[] = [];
          const refAgg: Record<string, unknown> = {};
          const typeAgg: Record<string, string> = {};

          for (const rawArg of step.argv ?? []) {
            if (typeof rawArg === 'string') {
              if (v2) {
                const interp = interpolateV2Template(rawArg, resolvedParams, stepOutputsMap, allowedDeps);
                resolvedArgv.push(interp.rendered);
                Object.assign(refAgg, interp.resolvedRefs);
                Object.assign(typeAgg, interp.refTypes);
              } else {
                resolvedArgv.push(interpolateV1Template(rawArg, resolvedParams));
              }
            } else {
              resolvedArgv.push(String(rawArg));
            }
          }

          let resolvedStdin: string | undefined;
          if (step.stdin !== undefined) {
            if (v2) {
              const interp = interpolateV2Template(step.stdin, resolvedParams, stepOutputsMap, allowedDeps);
              resolvedStdin = interp.rendered;
              Object.assign(refAgg, interp.resolvedRefs);
              Object.assign(typeAgg, interp.refTypes);
            } else {
              resolvedStdin = interpolateV1Template(step.stdin, resolvedParams);
            }
          }

          inputSummary = {
            program: step.program,
            argv: resolvedArgv,
            resolvedRefs: refAgg,
            refTypes: typeAgg,
          };

          const progArgs = { program: step.program, argv: resolvedArgv };
          const safety = this.safetyGuard.evaluate(
            'run_program',
            progArgs,
            effectivePermission,
            targetWorkspace,
            { unattended: input.unattended, actorId, spaceId },
          );

          if (!safety.allowed) {
            const authRes = await this.handleStepApproval({
              step,
              recipe,
              runId,
              stepKind: 'program',
              sideEffectClass,
              toolName: 'run_program',
              args: progArgs,
              target: safety.normalizedTarget ?? step.program,
              reason: safety.riskReason || `Recipe step '${step.id}' requires approval`,
              sessionId: input.sessionId,
              spaceId,
              actorId,
              unattended: input.unattended,
              pauseOnApproval: input.pauseOnApproval,
              priorWaiting: priorWaitingByStepId.get(step.id),
              stepStarted,
              inputSummary,
              persistStep,
            });
            if (!authRes.approved) {
              if (authRes.waiting) pausedForApproval = true;
              return authRes.result!;
            }
          }

          persistStep(step, 'program', sideEffectClass, 'running', {
            inputSummaryJson: JSON.stringify(inputSummary),
            startedAt: stepStarted,
          });

          const stepSignal = combineSignals([
            runSignal,
            AbortSignal.timeout(step.timeoutMs ?? DEFAULT_SHELL_TIMEOUT_MS),
          ]);
          const procRes = await runCrossPlatformProcess({
            kind: 'program',
            program: step.program,
            argv: resolvedArgv,
            stdin: resolvedStdin,
            cwd: targetWorkspace,
            timeoutMs: step.timeoutMs ?? DEFAULT_SHELL_TIMEOUT_MS,
            signal: stepSignal,
          });
          if (!procRes.ok) {
            const stStatus: DurableStepStatus = procRes.errorCode === 'CANCELLED' ? 'cancelled' : 'failed';
            if (stStatus === 'cancelled') runCancelled = true;
            persistStep(step, 'program', sideEffectClass, stStatus, {
              outputText: procRes.output,
              errorCode: procRes.errorCode ?? 'PROGRAM_FAILED',
              errorMessage: procRes.error || 'Program step failed',
              finishedAt: Date.now(),
            });
            return {
              stepId: step.id,
              ok: false,
              status: stStatus,
              output: procRes.output,
              durationMs: Math.max(1, Date.now() - stepStarted),
              errorCode: procRes.errorCode,
              error: procRes.error || 'Program step failed',
            };
          }
          if (procRes.output) outputs.push(procRes.output);
        }

        // 2. Shell execution (v1 interpolation or v2 constant command only)
        if (step.shell) {
          const command = v2 ? step.shell : interpolateV1Template(step.shell, resolvedParams);
          inputSummary = { command };
          const shellArgs = { command };
          const safety = this.safetyGuard.evaluate(
            'run_shell',
            shellArgs,
            effectivePermission,
            targetWorkspace,
            { unattended: input.unattended, actorId, spaceId },
          );

          if (!safety.allowed) {
            const authRes = await this.handleStepApproval({
              step,
              recipe,
              runId,
              stepKind: 'shell',
              sideEffectClass,
              toolName: 'run_shell',
              args: shellArgs,
              target: safety.normalizedTarget ?? command,
              reason: safety.riskReason || `Recipe step '${step.id}' shell command requires approval`,
              sessionId: input.sessionId,
              spaceId,
              actorId,
              unattended: input.unattended,
              pauseOnApproval: input.pauseOnApproval,
              priorWaiting: priorWaitingByStepId.get(step.id),
              stepStarted,
              inputSummary,
              persistStep,
            });
            if (!authRes.approved) {
              if (authRes.waiting) pausedForApproval = true;
              return authRes.result!;
            }
          }

          persistStep(step, 'shell', sideEffectClass, 'running', {
            inputSummaryJson: JSON.stringify(inputSummary),
            startedAt: stepStarted,
          });

          const stepSignal = combineSignals([
            runSignal,
            AbortSignal.timeout(step.timeoutMs ?? DEFAULT_SHELL_TIMEOUT_MS),
          ]);
          const shellRes = await runCrossPlatformProcess({
            kind: 'shell',
            command,
            cwd: targetWorkspace,
            timeoutMs: step.timeoutMs ?? DEFAULT_SHELL_TIMEOUT_MS,
            signal: stepSignal,
          });
          if (!shellRes.ok) {
            const stStatus: DurableStepStatus = shellRes.errorCode === 'CANCELLED' ? 'cancelled' : 'failed';
            if (stStatus === 'cancelled') runCancelled = true;
            persistStep(step, 'shell', sideEffectClass, stStatus, {
              outputText: shellRes.output,
              errorCode: shellRes.errorCode ?? 'SHELL_FAILED',
              errorMessage: shellRes.error || 'Shell step failed',
              finishedAt: Date.now(),
            });
            return {
              stepId: step.id,
              ok: false,
              status: stStatus,
              output: shellRes.output,
              durationMs: Math.max(1, Date.now() - stepStarted),
              errorCode: shellRes.errorCode,
              error: shellRes.error || 'Shell step failed',
            };
          }
          if (shellRes.output) outputs.push(shellRes.output);
        }

        // 3. Model prompt execution via shared RoleRequestService (no fake success, 120s default timeout!)
        if (step.prompt) {
          let interpolatedPrompt: string;
          if (v2) {
            const interp = interpolateV2Template(step.prompt, resolvedParams, stepOutputsMap, allowedDeps);
            interpolatedPrompt = interp.rendered;
            inputSummary = {
              ...inputSummary,
              promptPreview: interpolatedPrompt.slice(0, 400),
              resolvedRefs: interp.resolvedRefs,
              refTypes: interp.refTypes,
            };
          } else {
            interpolatedPrompt = interpolateV1Template(step.prompt, resolvedParams);
            inputSummary = { ...inputSummary, promptPreview: interpolatedPrompt.slice(0, 400) };
          }

          const role: ModelRole = step.modelRole ?? 'chat';
          modelRoleUsed = role;
          const modelTimeoutMs = step.timeoutMs ?? DEFAULT_MODEL_TIMEOUT_MS;

          persistStep(step, 'model', sideEffectClass, 'running', {
            modelRole: role,
            inputSummaryJson: JSON.stringify(inputSummary),
            startedAt: stepStarted,
          });

          if (!this.roleRequestService && !this.gatewayPool) {
            throw new Error('No model gateway service available for recipe model step');
          }

          const stepSignal = combineSignals([runSignal, AbortSignal.timeout(modelTimeoutMs)]);
          const systemInstruction = step.outputSchema
            ? `Execute recipe step "${step.title}". Respond ONLY with valid JSON conforming to this schema: ${JSON.stringify(step.outputSchema)}`
            : `Execute recipe step "${step.title}" concisely and accurately.`;

          let modelText = '';
          if (this.roleRequestService) {
            const roleRes = await this.roleRequestService.executeRoleRequest({
              role,
              sessionId: input.sessionId ?? null,
              runId,
              stepId: step.id,
              messages: [
                { role: 'system', content: systemInstruction },
                { role: 'user', content: interpolatedPrompt },
              ],
              stream: true,
              maxTokens: step.maxTokens,
              strictBudget: input.strictBudget,
              allowPlayground: false,
              signal: stepSignal,
            });
            modelText = roleRes.response.content;
            gatewayIdUsed = roleRes.gatewayId;
            modelIdUsed = roleRes.modelUsed;
            requestIdUsed = roleRes.requestId;
            promptTokens = roleRes.response.promptTokens;
            completionTokens = roleRes.response.completionTokens;
            cachedTokens = roleRes.response.cachedTokens;
            microUsd = roleRes.actualMicroUsd;
          } else {
            const resp = await this.gatewayPool!.completeChat({
              stream: true,
              maxTokens: step.maxTokens,
              signal: stepSignal,
              messages: [
                { role: 'system', content: systemInstruction },
                { role: 'user', content: interpolatedPrompt },
              ],
            });
            modelText = resp.content;
            gatewayIdUsed = resp.gatewayId;
            modelIdUsed = resp.modelUsed;
            promptTokens = resp.promptTokens;
            completionTokens = resp.completionTokens;
            cachedTokens = resp.cachedTokens;
          }

          if (!modelText.trim()) {
            const errMsg = `Model returned empty response for step '${step.id}'`;
            persistStep(step, 'model', sideEffectClass, 'failed', {
              modelRole: role,
              gatewayId: gatewayIdUsed ?? null,
              modelId: modelIdUsed ?? null,
              requestId: requestIdUsed ?? null,
              promptTokens,
              completionTokens,
              cachedTokens,
              microUsd,
              errorCode: 'EMPTY_RESPONSE',
              errorMessage: errMsg,
              finishedAt: Date.now(),
            });
            return {
              stepId: step.id,
              ok: false,
              status: 'failed',
              output: '',
              durationMs: Math.max(1, Date.now() - stepStarted),
              modelRole: role,
              gatewayId: gatewayIdUsed,
              modelId: modelIdUsed,
              requestId: requestIdUsed,
              promptTokens,
              completionTokens,
              cachedTokens,
              microUsd,
              errorCode: 'EMPTY_RESPONSE',
              error: errMsg,
            };
          }

          if (step.outputSchema) {
            const parsedJson = parseModelJsonOutput(modelText);
            if (!parsedJson.ok) {
              persistStep(step, 'model', sideEffectClass, 'failed', {
                modelRole: role,
                gatewayId: gatewayIdUsed ?? null,
                modelId: modelIdUsed ?? null,
                requestId: requestIdUsed ?? null,
                outputText: modelText,
                promptTokens,
                completionTokens,
                cachedTokens,
                microUsd,
                errorCode: 'OUTPUT_SCHEMA_INVALID',
                errorMessage: parsedJson.error,
                finishedAt: Date.now(),
              });
              return {
                stepId: step.id,
                ok: false,
                status: 'failed',
                output: modelText,
                durationMs: Math.max(1, Date.now() - stepStarted),
                modelRole: role,
                gatewayId: gatewayIdUsed,
                modelId: modelIdUsed,
                requestId: requestIdUsed,
                promptTokens,
                completionTokens,
                cachedTokens,
                microUsd,
                errorCode: 'OUTPUT_SCHEMA_INVALID',
                error: parsedJson.error,
              };
            }

            const schemaErr = validateValueAgainstSchema(parsedJson.data, step.outputSchema);
            if (schemaErr) {
              const msg = `Output schema validation failed for step '${step.id}': ${schemaErr}`;
              persistStep(step, 'model', sideEffectClass, 'failed', {
                modelRole: role,
                gatewayId: gatewayIdUsed ?? null,
                modelId: modelIdUsed ?? null,
                requestId: requestIdUsed ?? null,
                outputText: modelText,
                promptTokens,
                completionTokens,
                cachedTokens,
                microUsd,
                errorCode: 'OUTPUT_SCHEMA_INVALID',
                errorMessage: msg,
                finishedAt: Date.now(),
              });
              return {
                stepId: step.id,
                ok: false,
                status: 'failed',
                output: modelText,
                durationMs: Math.max(1, Date.now() - stepStarted),
                modelRole: role,
                gatewayId: gatewayIdUsed,
                modelId: modelIdUsed,
                requestId: requestIdUsed,
                promptTokens,
                completionTokens,
                cachedTokens,
                microUsd,
                errorCode: 'OUTPUT_SCHEMA_INVALID',
                error: msg,
              };
            }
            outputData = parsedJson.data;
          }

          outputs.push(modelText.trim());
        }

        const finalOutput = outputs.join('\n') || `Completed step ${step.title}`;

        if (step.outputSchema && outputData === undefined) {
          const parsedJson = parseModelJsonOutput(finalOutput);
          if (!parsedJson.ok) {
            persistStep(step, stepKind, sideEffectClass, 'failed', {
              outputText: finalOutput,
              errorCode: 'OUTPUT_SCHEMA_INVALID',
              errorMessage: parsedJson.error,
              finishedAt: Date.now(),
            });
            return {
              stepId: step.id,
              ok: false,
              status: 'failed',
              output: finalOutput,
              durationMs: Math.max(1, Date.now() - stepStarted),
              errorCode: 'OUTPUT_SCHEMA_INVALID',
              error: parsedJson.error,
            };
          }
          const schemaErr = validateValueAgainstSchema(parsedJson.data, step.outputSchema);
          if (schemaErr) {
            const msg = `Output schema validation failed for step '${step.id}': ${schemaErr}`;
            persistStep(step, stepKind, sideEffectClass, 'failed', {
              outputText: finalOutput,
              errorCode: 'OUTPUT_SCHEMA_INVALID',
              errorMessage: msg,
              finishedAt: Date.now(),
            });
            return {
              stepId: step.id,
              ok: false,
              status: 'failed',
              output: finalOutput,
              durationMs: Math.max(1, Date.now() - stepStarted),
              errorCode: 'OUTPUT_SCHEMA_INVALID',
              error: msg,
            };
          }
          outputData = parsedJson.data;
        }

        const evidence = {
          kind: stepKind,
          modelRole: modelRoleUsed ?? null,
          gatewayId: gatewayIdUsed ?? null,
          modelId: modelIdUsed ?? null,
          requestId: requestIdUsed ?? null,
          inputSummary,
          outputHash: crypto.createHash('sha256').update(finalOutput).digest('hex'),
        };

        persistStep(step, stepKind, sideEffectClass, 'succeeded', {
          modelRole: modelRoleUsed ?? null,
          gatewayId: gatewayIdUsed ?? null,
          modelId: modelIdUsed ?? null,
          requestId: requestIdUsed ?? null,
          inputSummaryJson: JSON.stringify(inputSummary),
          outputText: finalOutput,
          outputDataJson: outputData !== undefined ? JSON.stringify(outputData) : null,
          evidenceJson: JSON.stringify(evidence),
          promptTokens,
          completionTokens,
          cachedTokens,
          microUsd,
          finishedAt: Date.now(),
        });

        return {
          stepId: step.id,
          ok: true,
          status: 'succeeded',
          output: finalOutput,
          ...(outputData !== undefined ? { outputData } : {}),
          durationMs: Math.max(1, Date.now() - stepStarted),
          ...(modelRoleUsed ? { modelRole: modelRoleUsed } : {}),
          ...(gatewayIdUsed ? { gatewayId: gatewayIdUsed } : {}),
          ...(modelIdUsed ? { modelId: modelIdUsed } : {}),
          ...(requestIdUsed ? { requestId: requestIdUsed } : {}),
          promptTokens,
          completionTokens,
          cachedTokens,
          microUsd,
        };
      } catch (error) {
        const isAbort =
          runSignal?.aborted || (error instanceof Error && error.name === 'AbortError');
        const errCode =
          error instanceof RoleRequestError
            ? error.code
            : isAbort
              ? 'CANCELLED'
              : 'STEP_EXECUTION_ERROR';
        const errMsg = error instanceof Error ? error.message : String(error);
        const stStatus: DurableStepStatus = isAbort ? 'cancelled' : 'failed';
        if (isAbort) runCancelled = true;

        persistStep(step, stepKind, sideEffectClass, stStatus, {
          modelRole: modelRoleUsed ?? null,
          gatewayId: gatewayIdUsed ?? null,
          modelId: modelIdUsed ?? null,
          requestId:
            (error instanceof RoleRequestError ? error.requestId : undefined) ??
            requestIdUsed ??
            null,
          outputText: outputs.join('\n'),
          promptTokens,
          completionTokens,
          cachedTokens,
          microUsd,
          errorCode: errCode,
          errorMessage: errMsg,
          finishedAt: Date.now(),
        });

        return {
          stepId: step.id,
          ok: false,
          status: stStatus,
          output: outputs.join('\n'),
          durationMs: Math.max(1, Date.now() - stepStarted),
          ...(modelRoleUsed ? { modelRole: modelRoleUsed } : {}),
          ...(gatewayIdUsed ? { gatewayId: gatewayIdUsed } : {}),
          ...(modelIdUsed ? { modelId: modelIdUsed } : {}),
          ...(error instanceof RoleRequestError && error.requestId
            ? { requestId: error.requestId }
            : {}),
          errorCode: errCode,
          error: errMsg,
        };
      }
    };

    try {
      const hasDependencies = recipe.steps.some(
        (s) => Array.isArray(s.dependsOn) && s.dependsOn.length > 0,
      );

      if (!hasDependencies) {
        let i = 0;
        while (i < recipe.steps.length && !pausedForApproval) {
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
        const remaining = [...recipe.steps];
        while (remaining.length > 0 && !pausedForApproval) {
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
            const skipKind = skipped.program ? 'program' : skipped.shell ? 'shell' : 'model';
            const skipSide =
              skipped.sideEffectClass ?? (skipKind === 'model' ? 'read_only' : 'external_side_effect');
            const skipRes: RecipeStepResult = {
              stepId: skipped.id,
              ok: false,
              status: 'skipped',
              output: '',
              durationMs: 0,
              errorCode: 'UPSTREAM_FAILED',
              error: 'Skipped because an upstream dependency step failed',
            };
            persistStep(skipped, skipKind, skipSide, 'skipped', {
              errorCode: 'UPSTREAM_FAILED',
              errorMessage: skipRes.error,
              finishedAt: Date.now(),
            });
            stepResults.push(skipRes);
            resultsById.set(skipped.id, skipRes);
          }

          if (ready.length === 0 && blockedByFailed.length === 0) {
            for (const stuck of remaining) {
              const stuckKind = stuck.program ? 'program' : stuck.shell ? 'shell' : 'model';
              const stuckSide =
                stuck.sideEffectClass ?? (stuckKind === 'model' ? 'read_only' : 'external_side_effect');
              const errRes: RecipeStepResult = {
                stepId: stuck.id,
                ok: false,
                status: 'failed',
                output: '',
                durationMs: 0,
                errorCode: 'CYCLIC_DEPENDENCY',
                error: 'Unresolvable or cyclic dependsOn reference',
              };
              persistStep(stuck, stuckKind, stuckSide, 'failed', {
                errorCode: 'CYCLIC_DEPENDENCY',
                errorMessage: errRes.error,
                finishedAt: Date.now(),
              });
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
            if (pausedForApproval) break;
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

      const allOk = !pausedForApproval && !runCancelled && stepResults.every((r) => r.ok);
      const finalStatus: DurableRunStatus = pausedForApproval
        ? 'waiting_approval'
        : runCancelled
          ? 'cancelled'
          : allOk
            ? 'succeeded'
            : 'failed';
      const firstErr = stepResults.find((r) => !r.ok)?.error;
      const finishedAt = Date.now();

      const runResult: RecipeRunResult = {
        recipeId: recipe.id,
        recipeVersion: recipe.version,
        runId,
        ok: allOk,
        status: finalStatus,
        steps: stepResults,
        startedAt,
        finishedAt,
        ...(firstErr ? { error: firstErr } : {}),
      };

      if (this.db) {
        const { eventRecord } = this.db.updateDurableRunWithEvent(
          runId,
          {
            status: finalStatus,
            resultJson: JSON.stringify(runResult),
            errorMessage: firstErr ?? null,
            leaseOwner: null,
            leaseExpiresAt: null,
            ...(pausedForApproval ? { finishedAt: null } : { finishedAt }),
          },
          {
            type: 'run.updated',
            payload: {
              status: finalStatus,
              ok: allOk,
              ...(firstErr ? { error: firstErr } : {}),
            },
          },
        );
        this.pushDurableEvent(eventRecord);
      }

      return runResult;
    } finally {
      this.activeRunControllers.delete(runId);
    }
  }

  private async handleStepApproval(ctx: {
    step: RecipeStep;
    recipe: RecipeSummary;
    runId: string;
    stepKind: 'shell' | 'program';
    sideEffectClass: SideEffectClass;
    toolName: string;
    args: Record<string, unknown>;
    target: string;
    reason: string;
    sessionId?: string;
    spaceId: string;
    actorId: string;
    unattended?: boolean;
    pauseOnApproval?: boolean;
    priorWaiting?: DurableRunStepRecord;
    stepStarted: number;
    inputSummary: Record<string, unknown>;
    persistStep: (
      step: RecipeStep,
      kind: 'model' | 'shell' | 'program' | 'approval',
      sideEffectClass: SideEffectClass,
      status: DurableStepStatus,
      fields: Record<string, unknown>,
    ) => void;
  }): Promise<{ approved: boolean; waiting?: boolean; result?: RecipeStepResult }> {
    // On resume: if this step was waiting for an approval that has now been resolved, verify & consume it!
    if (ctx.priorWaiting?.approval_id) {
      const existingApproval = this.db?.getApproval(ctx.priorWaiting.approval_id);
      if (existingApproval?.status === 'approved') {
        const check = this.safetyGuard.verifyAndConsumeApproval(existingApproval.id, {
          actorId: ctx.actorId,
          spaceId: ctx.spaceId,
          sessionId: ctx.sessionId ?? existingApproval.session_id,
          runId: ctx.runId,
          action: ctx.toolName,
          target: ctx.target,
          args: ctx.args,
          policyVersion: existingApproval.policy_version ?? undefined,
        });
        if (check.valid) {
          return { approved: true };
        }
        const errMsg = check.reason || `Approval '${existingApproval.id}' invalidated before resume`;
        ctx.persistStep(ctx.step, ctx.stepKind, ctx.sideEffectClass, 'failed', {
          approvalId: existingApproval.id,
          errorCode: 'APPROVAL_INVALIDATED',
          errorMessage: errMsg,
          finishedAt: Date.now(),
        });
        return {
          approved: false,
          result: {
            stepId: ctx.step.id,
            ok: false,
            status: 'failed',
            output: '',
            durationMs: Math.max(1, Date.now() - ctx.stepStarted),
            approvalId: existingApproval.id,
            errorCode: 'APPROVAL_INVALIDATED',
            error: errMsg,
          },
        };
      }
      if (existingApproval?.status === 'rejected') {
        const errMsg = `Blocked by SafetyGuard: ${ctx.reason}${existingApproval.decision_note ? ` (${existingApproval.decision_note})` : ''}`;
        ctx.persistStep(ctx.step, ctx.stepKind, ctx.sideEffectClass, 'failed', {
          approvalId: existingApproval.id,
          errorCode: 'APPROVAL_REJECTED',
          errorMessage: errMsg,
          finishedAt: Date.now(),
        });
        return {
          approved: false,
          result: {
            stepId: ctx.step.id,
            ok: false,
            status: 'failed',
            output: '',
            durationMs: Math.max(1, Date.now() - ctx.stepStarted),
            approvalId: existingApproval.id,
            errorCode: 'APPROVAL_REJECTED',
            error: errMsg,
          },
        };
      }
      // Still pending
      if (ctx.pauseOnApproval) {
        return {
          approved: false,
          waiting: true,
          result: {
            stepId: ctx.step.id,
            ok: false,
            status: 'waiting_approval',
            output: '',
            durationMs: Math.max(1, Date.now() - ctx.stepStarted),
            approvalId: ctx.priorWaiting.approval_id,
            errorCode: 'WAITING_APPROVAL',
            error: `Waiting for approval (${ctx.priorWaiting.approval_id}): ${ctx.reason}`,
          },
        };
      }
    }

    // No valid interactive approval context -> explicit rejection
    if (!ctx.sessionId || ctx.unattended) {
      const errMsg = `Blocked by SafetyGuard (no approval context): ${ctx.reason}`;
      ctx.persistStep(ctx.step, ctx.stepKind, ctx.sideEffectClass, 'failed', {
        inputSummaryJson: JSON.stringify(ctx.inputSummary),
        errorCode: 'APPROVAL_REQUIRED',
        errorMessage: errMsg,
        finishedAt: Date.now(),
      });
      return {
        approved: false,
        result: {
          stepId: ctx.step.id,
          ok: false,
          status: 'failed',
          output: '',
          durationMs: Math.max(1, Date.now() - ctx.stepStarted),
          errorCode: 'APPROVAL_REQUIRED',
          error: errMsg,
        },
      };
    }

    const { approval, decisionPromise } = this.safetyGuard.requestApproval(
      ctx.sessionId,
      ctx.toolName,
      ctx.args,
      ctx.reason,
      {
        actorId: ctx.actorId,
        spaceId: ctx.spaceId,
        runId: ctx.runId,
        action: ctx.toolName,
        target: ctx.target,
      },
    );

    ctx.persistStep(ctx.step, ctx.stepKind, ctx.sideEffectClass, 'waiting_approval', {
      approvalId: approval.id,
      inputSummaryJson: JSON.stringify(ctx.inputSummary),
      startedAt: ctx.stepStarted,
    });

    if (ctx.pauseOnApproval) {
      return {
        approved: false,
        waiting: true,
        result: {
          stepId: ctx.step.id,
          ok: false,
          status: 'waiting_approval',
          output: '',
          durationMs: Math.max(1, Date.now() - ctx.stepStarted),
          approvalId: approval.id,
          errorCode: 'WAITING_APPROVAL',
          error: `Waiting for approval (${approval.id}): ${ctx.reason}`,
        },
      };
    }

    const decision = await decisionPromise;
    if (!decision.approved) {
      const errMsg = `Blocked by SafetyGuard: ${ctx.reason}${decision.note ? ` (${decision.note})` : ''}`;
      ctx.persistStep(ctx.step, ctx.stepKind, ctx.sideEffectClass, 'failed', {
        approvalId: approval.id,
        errorCode: 'APPROVAL_REJECTED',
        errorMessage: errMsg,
        finishedAt: Date.now(),
      });
      return {
        approved: false,
        result: {
          stepId: ctx.step.id,
          ok: false,
          status: 'failed',
          output: '',
          durationMs: Math.max(1, Date.now() - ctx.stepStarted),
          approvalId: approval.id,
          errorCode: 'APPROVAL_REJECTED',
          error: errMsg,
        },
      };
    }

    const consumed = this.safetyGuard.verifyAndConsumeApproval(approval.id, {
      actorId: ctx.actorId,
      spaceId: ctx.spaceId,
      sessionId: ctx.sessionId,
      runId: ctx.runId,
      action: ctx.toolName,
      target: ctx.target,
      args: ctx.args,
      policyVersion: approval.policy_version ?? undefined,
    });
    if (!consumed.valid) {
      const errMsg = consumed.reason || `Approval '${approval.id}' invalidated`;
      ctx.persistStep(ctx.step, ctx.stepKind, ctx.sideEffectClass, 'failed', {
        approvalId: approval.id,
        errorCode: 'APPROVAL_INVALIDATED',
        errorMessage: errMsg,
        finishedAt: Date.now(),
      });
      return {
        approved: false,
        result: {
          stepId: ctx.step.id,
          ok: false,
          status: 'failed',
          output: '',
          durationMs: Math.max(1, Date.now() - ctx.stepStarted),
          approvalId: approval.id,
          errorCode: 'APPROVAL_INVALIDATED',
          error: errMsg,
        },
      };
    }

    return { approved: true };
  }
}
