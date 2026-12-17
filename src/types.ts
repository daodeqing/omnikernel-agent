// Shared domain contracts across Storage, Runtime, Harness, Providers, Genes, Daemon, and Web UI

export type UiMode = 'control' | 'visual';

export type PermissionMode = 'readonly' | 'workspace' | 'auto';

export type SessionStatus =
  | 'idle'
  | 'running'
  | 'awaiting_approval'
  | 'completed'
  | 'error';

export type MessageRole =
  | 'user'
  | 'assistant'
  | 'tool'
  | 'system_note'
  | 'plan';

export type CoreModelRole =
  | 'chat'
  | 'planner'
  | 'executor'
  | 'reviewer'
  | 'visionHelper'
  | 'reasoningHelper'
  | 'judge';

export type ModelRole = CoreModelRole | 'fastDecision';

export type ThemeMode = 'omarchy' | 'system' | 'dark' | 'light';

export type ApprovalStatus = 'pending' | 'approved' | 'rejected';

export type ArtifactCategory =
  | 'web'
  | 'game'
  | 'poster'
  | 'motion'
  | 'blueprint';

export type AppLocale = 'zh-CN' | 'en';

export type SendMode = 'normal' | 'inject' | 'queue';

export type UsageRoleTag = ModelRole | 'arena';

// --- SQLite Entities (docs/ARCHITECTURE_SPECS.md §2) ---

export interface SpaceRecord {
  id: string;
  name: string;
  workspace_path: string;
  memory_bank_md: string;
  project_instructions?: string;
  created_at: number;
  updated_at: number;
}

export interface SessionRecord {
  id: string;
  space_id: string;
  title: string;
  status: SessionStatus;
  active_leaf_id: string | null;
  ui_mode: UiMode;
  permission_mode: PermissionMode;
  model_id: string | null;
  /** null follows the default, 'default' leaves the decision to the model. */
  reasoning_effort?: ReasoningEffort | null;
  pinned_at?: number | null;
  archived_at?: number | null;
  worktree_id?: string | null;
  worktree_path?: string | null;
  created_at: number;
  updated_at: number;
}

export interface SessionInboxItem extends SessionRecord {
  pending_approvals?: number;
  message_count?: number;
  last_message_preview?: string;
}

export interface MessageRecord {
  id: string;
  session_id: string;
  parent_id: string | null;
  branch_label: string | null;
  role: MessageRole;
  content: string;
  tool_calls_json: string | null;
  tool_call_id: string | null;
  model_used: string | null;
  prompt_tokens: number;
  completion_tokens: number;
  cached_tokens: number;
  created_at: number;
}

export interface CheckpointRecord {
  id: string;
  session_id: string;
  message_id: string | null;
  file_path: string;
  /** 0 = new file created, 1 = existed before edit/write */
  existed_before: number;
  previous_content: string | null;
  new_content: string | null;
  created_at: number;
}

export interface ApprovalRecord {
  id: string;
  session_id: string;
  tool_name: string;
  args_json: string;
  risk_reason: string;
  status: ApprovalStatus;
  decision_note: string | null;
  created_at: number;
  resolved_at: number | null;
  actor_id?: string | null;
  space_id?: string | null;
  run_id?: string | null;
  action?: string | null;
  target?: string | null;
  args_hash?: string | null;
  policy_version?: number | null;
  expires_at?: number | null;
  consumed_at?: number | null;
}

export interface ArtifactRecord {
  id: string;
  session_id: string;
  title: string;
  category: ArtifactCategory;
  entry_file: string;
  step_index: number;
  step_caption: string | null;
  snapshot_path: string | null;
  created_at: number;
}

export interface UsageLedgerRecord {
  id: number;
  session_id: string | null;
  provider_id: string;
  model_id: string;
  role_tag: UsageRoleTag | (string & {});
  prompt_tokens: number;
  completion_tokens: number;
  cached_tokens: number;
  estimated_usd: number;
  created_at: number;
  request_id?: string | null;
  run_id?: string | null;
  pricing_version?: string | null;
  micro_usd?: number | null;
  billing_day?: string | null;
}

export interface KvSettingRecord {
  key: string;
  value_json: string;
  updated_at: number;
}

// --- Caller Identity & Scopes (W1) ---

export type PrincipalRole = 'master' | 'mobile_pairing' | 'im_channel';

export interface CallerPrincipal {
  actorId: string;
  role: PrincipalRole;
  scopes: string[];
  tokenId: string;
}

// --- Durable Runs, Steps, Events & Micro-USD Cost Holds (W1) ---

export type DurableRunStatus =
  | 'queued'
  | 'running'
  | 'waiting_input'
  | 'waiting_approval'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'needs_reconcile';

export type DurableStepStatus =
  | 'queued'
  | 'running'
  | 'waiting_input'
  | 'waiting_approval'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'skipped'
  | 'needs_reconcile';

export type SideEffectClass = 'read_only' | 'idempotent' | 'external_side_effect';

export type CostHoldStatus = 'held' | 'settled' | 'released' | 'needs_reconcile';

export interface DurableRunRecord {
  run_id: string;
  parent_run_id: string | null;
  kind: 'recipe' | 'chat' | 'replay' | 'grill' | 'research' | 'schedule' | 'swarm' | 'browser';
  recipe_id: string | null;
  recipe_version: string | null;
  session_id: string | null;
  space_id: string | null;
  actor_id: string;
  role: string | null;
  permission_summary: string | null;
  status: DurableRunStatus;
  params_json: string | null;
  result_json: string | null;
  error_message: string | null;
  lease_owner: string | null;
  lease_expires_at: number | null;
  version: number;
  cancel_requested: number;
  last_seq: number;
  started_at: number | null;
  finished_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface DurableRunStepRecord {
  id: number;
  run_id: string;
  step_id: string;
  attempt: number;
  title: string;
  kind: 'model' | 'shell' | 'program' | 'approval' | 'wait' | 'browser_inspect' | 'swarm_task';
  side_effect_class: SideEffectClass;
  status: DurableStepStatus;
  model_role: string | null;
  gateway_id: string | null;
  model_id: string | null;
  request_id: string | null;
  approval_id: string | null;
  input_summary_json: string | null;
  output_text: string | null;
  output_data_json: string | null;
  evidence_json: string | null;
  prompt_tokens: number;
  completion_tokens: number;
  cached_tokens: number;
  micro_usd: number;
  error_code: string | null;
  error_message: string | null;
  started_at: number | null;
  finished_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface DurableRunEventRecord {
  id: number;
  run_id: string;
  seq: number;
  session_id: string | null;
  type: string;
  payload_json: string;
  created_at: number;
}

export interface CostHoldRecord {
  request_id: string;
  session_id: string | null;
  run_id: string | null;
  step_id: string | null;
  billing_day: string;
  provider_id: string;
  model_id: string;
  role_tag: string;
  pricing_version: string;
  reserved_micro_usd: number;
  actual_micro_usd: number | null;
  status: CostHoldStatus;
  failure_reason: string | null;
  created_at: number;
  settled_at: number | null;
  updated_at: number;
}

export interface DurableRunDetail {
  run: DurableRunRecord;
  steps: DurableRunStepRecord[];
  costHolds: CostHoldRecord[];
}

// --- WebSocket Resumable Stream Protocol (docs/ARCHITECTURE_SPECS.md §3.3) ---

export type StreamEventType =
  | 'run.started'
  | 'run.updated'
  | 'run.step.updated'
  | 'text.delta'
  | 'thinking.delta'
  | 'tool.started'
  | 'tool.output'
  | 'tool.finished'
  | 'approval.requested'
  | 'approval.resolved'
  | 'plan.proposed'
  | 'artifact.updated'
  | 'document.updated'
  | 'citation.created'
  | 'grill.updated'
  | 'research.updated'
  | 'memory.updated'
  | 'skill.updated'
  | 'schedule.updated'
  | 'swarm.updated'
  | 'browser.updated'
  | 'browser.dsl.step'
  | 'browser.takeover'
  | 'browser.emergency_stopped'
  | 'pty.output'
  | 'pty.updated'
  | 'pty.takeover'
  | 'pty.exited'
  | 'live_pilot.updated'
  | 'live_pilot.dsl.step'
  | 'live_pilot.takeover'
  | 'live_pilot.emergency_stopped'
  | 'voice.updated'
  | 'im.draft_created'
  | 'im.updated'
  | 'a2a.task_updated'
  | 'mcp_app.updated'
  | 'metrics.tokens'
  | 'queue.updated'
  | 'theme.omarchy_updated'
  | 'run.finished'
  | 'run.error'
  | 'extension.reloaded'
  | 'hook.blocked'
  | 'worktree.updated'
  | 'arena.started'
  | 'arena.delta'
  | 'arena.candidate_done';

export interface StreamEvent {
  seq: number;
  sessionId: string;
  timestamp: number;
  type: StreamEventType;
  payload: Record<string, unknown>;
}

// --- Omarchy Theme Sync ---

export interface OmarchyPalette {
  source: 'omarchy' | 'fallback' | 'builtin' | (string & {});
  themeName: string;
  tokens: Record<string, string>;
  rawColors: Record<string, string>;
  updatedAt: number;
}

// --- Gateways & Explicit Multi-Model Routing ---

export type GatewayProtocol = 'openai' | 'responses' | 'anthropic';

export interface GatewayEndpoint {
  id: string;
  name: string;
  baseUrl: string;
  protocol?: GatewayProtocol;
  apiKeys: string[];
  /** Only present on public DTOs. Empty keys plus this count retains the same endpoint’s stored keys. */
  savedKeyCount?: number;
  /** Forget API keys on daemon exit. Never write these keys to the settings database. */
  sessionKeys?: boolean;
  enabled: boolean;
  models?: string[];
  latencyMs?: number;
  lastError?: string;
  /** Explicitly declares local residency / TTL support (e.g. LM Studio / Ollama). Never inferred for plain 8317 gateways. */
  ttlProvider?: 'none' | 'lmstudio' | 'ollama';
  defaultTtlSeconds?: number;
}

export interface ModelRouteTarget {
  gatewayId?: string;
  modelId: string;
}

export type ModelRoutingConfig = Record<CoreModelRole, ModelRouteTarget> & {
  fastDecision?: ModelRouteTarget;
};

// --- Genes, Planning, Arena, Handoff, Review ---

export interface GeneDefinition {
  id: string;
  name: string;
  description: string;
  sourceClient: string;
  category: 'kernel' | 'workflow' | 'routing' | 'safety' | 'visual' | 'ecosystem' | (string & {});
  enabled: boolean;
  lazy: boolean;
  tokenCost: number;
  tools?: string[];
  locked?: boolean;
  kind?: 'tool' | 'runtime' | 'core';
  phase?: 1 | 2 | 3;
  config?: Record<string, unknown>;
}

export interface PlanStep {
  id: string;
  index: number;
  title: string;
  description?: string;
  targetFiles?: string[];
  annotation?: string;
  status?: 'pending' | 'approved' | 'revised' | 'completed' | 'skipped';
}

export interface PlanProposal {
  id: string;
  sessionId: string;
  title: string;
  summary?: string;
  steps: PlanStep[];
  status: 'draft' | 'awaiting_approval' | 'approved' | 'rejected' | 'revised';
  plannerModelId?: string;
  createdAt: number;
  updatedAt?: number;
}

export interface ArenaRunRequest {
  prompt: string;
  modelIds: string[];
  blind: boolean;
  judgeModelId?: string;
  sessionId?: string;
  systemPrompt?: string;
}

export interface ArenaCandidateResult {
  candidateId: string;
  label: string;
  modelId: string;
  gatewayId?: string;
  content: string;
  reasoningContent?: string;
  promptTokens: number;
  completionTokens: number;
  cachedTokens?: number;
  latencyMs: number;
  estimatedUsd?: number;
  error?: string;
}

export interface ArenaJudgeScore {
  candidateId: string;
  modelId: string;
  accuracy: number;
  hallucinationRisk: 'low' | 'medium' | 'high' | (string & {});
  codeQuality: number;
  overallScore: number;
  notes: string;
}

export interface ArenaJudgeReport {
  judgeModelId: string;
  winnerCandidateId: string;
  summary: string;
  scores: ArenaJudgeScore[];
  createdAt: number;
}

export interface ArenaRunResult {
  runId: string;
  prompt: string;
  blind: boolean;
  candidates: ArenaCandidateResult[];
  judgeReport?: ArenaJudgeReport;
  createdAt: number;
}

export interface HandoffDraft {
  sourceSessionId: string;
  sourceLeafId?: string | null;
  sourceModelId?: string | null;
  suggestedTargetModelId?: string;
  goal: string;
  completedChanges: string[];
  keyFiles: string[];
  nextSteps: string[];
  constraints?: string[];
  markdown: string;
  estimatedTokens: number;
  createdAt: number;
}

export interface CrossReviewFinding {
  severity: 'critical' | 'warning' | 'info';
  filePath?: string;
  line?: number;
  message: string;
  suggestion?: string;
}

export interface CrossReviewResult {
  sessionId: string;
  reviewerModelId: string;
  targetModelId?: string | null;
  verdict: 'approve' | 'request_changes' | 'comment';
  summary: string;
  findings: CrossReviewFinding[];
  reviewedFiles: string[];
  diffSummary?: string;
  promptTokens?: number;
  completionTokens?: number;
  createdAt: number;
}

// --- Microkernel Tools & Cold-Start Budget ---

export interface ToolParameterProperty {
  type: string;
  description?: string;
  enum?: string[];
  items?: Record<string, unknown>;
}

export interface ToolJsonSchema {
  type: 'object';
  properties: Record<string, ToolParameterProperty | Record<string, unknown>>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: ToolJsonSchema;
  core?: boolean;
  geneId?: string;
  category?: string;
  keywords?: string[];
  schemaTokens?: number;
  requiresApproval?: boolean;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  rawArguments?: string;
}

export interface ToolResult {
  toolCallId: string;
  name: string;
  ok: boolean;
  output: string;
  error?: string;
  exitCode?: number;
  durationMs?: number;
  checkpointId?: string;
  approvalId?: string;
  blocked?: boolean;
  artifactId?: string;
  metadata?: Record<string, unknown>;
}

export interface ProviderFixedAudit {
  format: 'openai' | 'anthropic';
  templateVersion: string;
  payloadHash: string;
  systemBytes: number;
  toolsBytes: number;
  systemTokens: number;
  toolsTokens: number;
  totalTokens: number;
  toolCount: number;
  toolNames: string[];
  countingMethod: 'measured' | 'estimated';
  tokenizerName: string;
  verified: boolean;
  withinBudget: boolean;
  strictVerified: boolean;
  status: 'verified_pass' | 'estimated_pass' | 'unverified_estimate' | 'over_budget';
}

export interface ColdStartBreakdown {
  systemPromptTokens: number;
  coreToolsTokens: number;
  totalTokens: number;
  lazyToolsTokens: number;
  /** Hard microkernel cold-start ceiling (1400 tokens) */
  budgetLimit: number;
  withinBudget: boolean;
  countingMethod?: 'measured' | 'estimated';
  tokenizerName?: string;
  templateVersion?: string;
  strictVerified?: boolean;
  providers?: {
    openai: ProviderFixedAudit;
    anthropic: ProviderFixedAudit;
  };
}

export interface QueuedMessage {
  id: string;
  sessionId: string;
  content: string;
  mode: 'inject' | 'queue';
  roleOverride?: ModelRole;
  modelOverride?: string;
  createdAt: number;
  status?: 'queued' | 'injected' | 'dispatched' | 'cancelled';
}

export interface BudgetStatus {
  dailyBudgetUsd: number;
  todaySpendUsd: number;
  remainingUsd: number;
  exceeded: boolean;
  todayPromptTokens: number;
  todayCompletionTokens: number;
  todayCachedTokens: number;
  cacheHitRate: number;
  heldMicroUsd?: number;
  needsReconcileMicroUsd?: number;
  todaySettledMicroUsd?: number;
  dailyBudgetMicroUsd?: number;
  billingDay?: string;
  pricingVersion?: string;
}

export interface AttachmentInput {
  name: string;
  mimeType: string;
  size: number;
  dataUrl?: string;
  textContent?: string;
  /** Wave 2 persistent upload/document references */
  attachmentId?: string;
  documentId?: string;
  versionId?: string;
  uploadId?: string;
  uploadProgress?: number;
  uploadStage?: 'uploading' | 'parsing' | 'ready' | 'error';
  status?: DocumentStatus;
  detectedFormat?: string;
  errorMessage?: string;
}

export type ReasoningEffort = 'default' | 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type StyleWeight = 'less' | 'default' | 'more';
export interface ConversationPreferences {
  plannerEffort?: ReasoningEffort | 'inherit';
  executorEffort?: ReasoningEffort | 'inherit';
  warmth?: StyleWeight;
  enthusiasm?: StyleWeight;
  emoji?: StyleWeight;
  headings?: StyleWeight;
  visualAnswers?: StyleWeight;
  verbosity?: StyleWeight;
  reasoningSummary?: 'off' | 'auto';
  persistent?: boolean;
  speed?: import('./inference-speed.js').RequestSpeed;
  style: 'default' | 'concise' | 'stepByStep' | 'technical';
  instructions: string;
  instructionsEnabled: boolean;
  reasoningEffort: ReasoningEffort;
  maxOutputTokens: number;
  compactAtTokens: number;
  busySendMode: 'inject' | 'queue';
  reviewAgentChanges: boolean;
  memoryTools: boolean;
  sideQuestionContext: boolean;
  swarmConcurrency: number;
  swarmTurns: number;
}

export interface DesktopFonts {
  chatFontSize: number;
  interfaceSize?: number;
  codeSize?: number;
  interfaceFont?: 'system' | 'sans' | 'serif' | 'mono';
  contentFont?: 'system' | 'sans' | 'serif' | 'mono';
  codeFont?: 'system' | 'consolas' | 'jetbrains' | 'cascadia';
  interfaceWeight?: 'normal' | 'medium' | 'bold';
}

export type SendKey = 'enter' | 'multiline' | 'modified-enter';

export interface DesktopPreferences extends DesktopFonts {
  sendKey?: SendKey;
  followLanguage?: boolean;
  lightFonts?: Partial<DesktopFonts>;
  darkFonts?: Partial<DesktopFonts>;
  motion?: 'system' | 'reduce' | 'full';
  pointerCursor?: boolean;
  spellcheck?: boolean;
  smartPunctuation?: boolean;
  translucentSidebar?: boolean;
  diffMarkers?: boolean;
  contextMeter?: boolean;
  plainText?: boolean;
  predictions?: boolean;
  homeSuggestions?: boolean;
  fullView?: boolean;
  fileLocation?: 'app' | 'manager';
  readAloud?: boolean;
  readingSpeed?: number;
  readingVoice?: string;
  completionWhen?: 'always' | 'unfocused';
  alertSound?: 'off' | 'chime' | 'bell';
  alertVolume?: number;
  notifyQuestion?: boolean;
  contrast?: number;
  splitPalette?: boolean;
  lightColors?: DesktopColors;
  darkColors?: DesktopColors;
  reasoningLevels?: ReasoningEffort[];
  startup?: 'last' | 'new' | 'projects';
  autoArchiveDays?: 0 | 7 | 30 | 90;
  showPreviews?: boolean;
  independentFolder?: string;
  terminalShell?: 'default' | 'powershell' | 'cmd' | 'sh' | 'bash';
  localName?: string;
  shortcuts?: import('./desktop-shortcuts.js').DesktopBindings;
  highContrast: boolean;
  broadcast: boolean;
  blockKeyPaste: boolean;
  wideChat: boolean;
  followReplies: boolean;
  collapseCode: boolean;
  showThinking: boolean;
  notifyApproval: boolean;
  notifyCompletion: boolean;
  systemNotices: boolean;
}

export interface DesktopColors {
  accent?: string;
  background?: string;
  foreground?: string;
}

export interface AppSettings {
  desktop?: DesktopPreferences;
  conversation?: ConversationPreferences;
  locale?: AppLocale;
  themeMode: ThemeMode;
  uiMode: UiMode;
  defaultPermissionMode: PermissionMode;
  dailyBudgetUsd: number;
  strictBudget?: boolean;
  defaultStrictHonesty?: boolean;
  piiRedaction: boolean;
  telemetry: false;
  allowLanRemote: boolean;
  localPlaygroundEnabled?: boolean;
  customPricing?: import('./model-pricing.js').CustomPricingMap;
  gateways: GatewayEndpoint[];
  modelRouting: ModelRoutingConfig;
}

export interface BootstrapPayload {
  terminalFamily?: 'windows' | 'posix';
  spaces: SpaceRecord[];
  sessions: SessionInboxItem[];
  genes: GeneDefinition[];
  settings: AppSettings;
  omarchyPalette: OmarchyPalette;
  budget: BudgetStatus;
  coldStart: ColdStartBreakdown;
  approvals: ApprovalRecord[];
}

// --- Phase 2: Hooks, Worktrees, In-Process Extensions, Recipes, Script Mode ---

export type HookLayer = 'PreToolUse' | 'PostToolUse' | 'TurnEnd';

export interface HookDefinition {
  id: string;
  name: string;
  layer: HookLayer;
  matcher?: string;
  type: 'shell' | 'http' | 'builtin' | 'script';
  target: string;
  enabled: boolean;
  timeoutMs?: number;
  failOpen?: boolean;
}

export interface HookContext {
  layer: HookLayer;
  sessionId: string;
  spaceId?: string;
  workspaceDir: string;
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  toolResult?: ToolResult;
  turnOutput?: string;
  metadata?: Record<string, unknown>;
}

export interface HookDecision {
  allow: boolean;
  reason?: string;
  modifiedArgs?: Record<string, unknown>;
  injectedNote?: string;
  hookId?: string;
}

export interface WorktreeInfo {
  id: string;
  sessionId: string;
  branchName: string;
  worktreePath: string;
  baseBranch: string;
  linkedNodeModules: boolean;
  linkType?: 'symlink' | 'junction' | 'none';
  diskUsageBytes?: number;
  createdAt: number;
  lastAccessedAt: number;
  status: 'active' | 'idle' | 'pruned';
}

export interface ExtensionSummary {
  id: string;
  name: string;
  filePath: string;
  version?: string;
  description?: string;
  enabled: boolean;
  loadedAt: number;
  toolsRegistered: string[];
  hooksRegistered: string[];
  error?: string;
}

export interface RecipeParameterSpec {
  description?: string;
  type?: 'string' | 'number' | 'boolean' | 'object' | 'array';
  default?: unknown;
  required?: boolean;
}

export interface RecipeBrowserInspectSpec {
  url: string;
  viewports?: Array<{ width: number; height: number; label?: string }>;
  checkOverflow?: boolean;
  expectedText?: string;
}

export interface RecipeStep {
  id: string;
  title: string;
  prompt?: string;
  shell?: string;
  program?: string;
  argv?: Array<string | number | boolean>;
  stdin?: string;
  browserInspect?: RecipeBrowserInspectSpec;
  modelRole?: ModelRole;
  timeoutMs?: number;
  maxTokens?: number;
  outputSchema?: Record<string, unknown>;
  sideEffectClass?: SideEffectClass;
  parallel?: boolean;
  dependsOn?: string[];
}

export interface RecipeSummary {
  id: string;
  name: string;
  description?: string;
  filePath: string;
  version?: string;
  timeoutMs?: number;
  parameters?: Record<string, RecipeParameterSpec>;
  steps: RecipeStep[];
}

export interface RecipeStepResult {
  stepId: string;
  ok: boolean;
  status?: DurableStepStatus;
  output: string;
  outputData?: unknown;
  durationMs: number;
  modelRole?: string;
  gatewayId?: string;
  modelId?: string;
  requestId?: string;
  approvalId?: string;
  promptTokens?: number;
  completionTokens?: number;
  cachedTokens?: number;
  microUsd?: number;
  errorCode?: string;
  error?: string;
}

export interface RecipeRunResult {
  recipeId: string;
  recipeVersion?: string;
  runId: string;
  ok: boolean;
  status?: DurableRunStatus;
  steps: RecipeStepResult[];
  startedAt: number;
  finishedAt: number;
  error?: string;
}

export interface ScriptRunResult {
  ok: boolean;
  result: unknown;
  logs: string[];
  toolCallsCount: number;
  durationMs: number;
  error?: string;
}

// --- Phase 3: ACP External Workers, On-Demand LSP, Transparent Local RAG ---

export interface AcpWorkerInfo {
  id: string;
  name: string;
  provider: 'claude-code' | 'codex' | 'opencode' | 'custom' | (string & {});
  protocol?: 'acp' | 'cli';
  command: string;
  args?: string[];
  available: boolean;
  version?: string;
  status: 'idle' | 'running' | 'unavailable' | 'error';
  activeSessionId?: string;
  lastCheckedAt?: number;
}

export interface LspDiagnostic {
  filePath: string;
  line: number;
  column: number;
  endLine?: number;
  endColumn?: number;
  severity: 'error' | 'warning' | 'info' | 'hint';
  message: string;
  source?: string;
  code?: string | number;
}

export interface LspStatus {
  active: boolean;
  state: 'sleeping' | 'starting' | 'ready' | 'error';
  servers: Array<{
    language: string;
    command: string;
    pid?: number;
    memoryMb?: number;
    lastUsedAt: number;
    idleSleepMs: number;
  }>;
  totalMemoryMb: number;
}

export interface RagChunk {
  id: string;
  documentPath: string;
  documentTitle?: string;
  chunkIndex: number;
  content: string;
  score: number;
  rerankScore?: number;
  startOffset?: number;
  endOffset?: number;
  metadata?: Record<string, unknown>;
}

export interface RagQueryResult {
  query: string;
  chunks: RagChunk[];
  totalChunksSearched: number;
  latencyMs: number;
  mode?: 'bm25' | 'hybrid';
  embeddingModel?: string;
}

export interface RagStatus {
  state: 'dormant' | 'indexing' | 'ready' | 'error';
  documentsCount: number;
  chunksCount: number;
  memoryMb: number;
  lastIndexedAt?: number;
  mode?: 'bm25' | 'hybrid';
  embeddingModel?: string;
}

// --- Workspace Git Diff & Revert ---

export interface GitDiffHunkLine {
  kind: 'context' | 'add' | 'del' | 'meta';
  text: string;
  oldLine?: number;
  newLine?: number;
}

export interface GitDiffHunk {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: GitDiffHunkLine[];
}

export interface GitDiffFile {
  filePath: string;
  status: 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked';
  staged: boolean;
  additions: number;
  deletions: number;
  hunks: GitDiffHunk[];
  binary?: boolean;
}

export interface GitDiffResult {
  isGitRepo: boolean;
  branch?: string;
  workspacePath: string;
  clean: boolean;
  files: GitDiffFile[];
  totalAdditions: number;
  totalDeletions: number;
  error?: string;
}

// --- External MCP Servers & Workspace File Explorer ---

export type McpTransport = 'stdio' | 'http';

export interface McpToolSummary {
  name: string;
  description?: string;
  registeredName: string;
  inputSchema?: ToolJsonSchema;
}

export interface McpServerRecord {
  id: string;
  name: string;
  transport: McpTransport;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  enabled: boolean;
  status: 'disconnected' | 'connecting' | 'connected' | 'error';
  toolsCount: number;
  tools?: McpToolSummary[];
  lastError?: string;
  lastConnectedAt?: number;
  configHash?: string;
  trustedConfigHash?: string;
  supportsElicitation?: boolean;
  supportsUiResources?: boolean;
  uiResources?: McpUiResource[];
}

export interface WorkspaceFileEntry {
  name: string;
  path: string;
  type: 'file' | 'dir';
  size?: number;
}

export interface WorkspaceFileContent {
  path: string;
  content: string;
  size: number;
  truncated: boolean;
  binary?: boolean;
}

// --- Wave 2: Streaming Uploads, Versioned Documents, Citations & Large Tool Outputs ---

export type UploadStatus = 'uploading' | 'completed' | 'cancelled' | 'expired';

export type DocumentStatus =
  | 'uploading'
  | 'parsing'
  | 'ready'
  | 'partial'
  | 'unsupported'
  | 'encrypted'
  | 'corrupted'
  | 'parser_missing'
  | 'deleted';

export type DocumentLocatorType =
  | 'line_range'
  | 'byte_range'
  | 'pdf_page'
  | 'docx_heading'
  | 'pptx_slide'
  | 'xlsx_range'
  | 'web_paragraph'
  | 'excerpt'
  | 'file';

export type DocumentParserMode =
  | 'stream_text'
  | 'local_mcp'
  | 'local_cli'
  | 'fixture_adapter'
  | 'none';

export interface UploadSessionRecord {
  upload_id: string;
  space_id: string;
  session_id: string | null;
  actor_id: string;
  filename: string;
  mime_type: string;
  expected_size: number;
  received_bytes: number;
  chunk_size: number;
  expected_sha256: string | null;
  status: UploadStatus;
  blob_id: string | null;
  document_id: string | null;
  version_id: string | null;
  error_message: string | null;
  expires_at: number;
  created_at: number;
  updated_at: number;
}

export interface BlobRecord {
  blob_id: string;
  space_id: string;
  sha256: string;
  byte_size: number;
  mime_type: string;
  detected_format: string;
  storage_rel_path: string;
  kind: 'attachment' | 'tool_output';
  created_at: number;
}

export interface DocumentRecord {
  document_id: string;
  space_id: string;
  session_id: string | null;
  display_name: string;
  mime_type: string;
  detected_format: string;
  active_version_id: string | null;
  status: DocumentStatus;
  status_detail: string | null;
  byte_size: number;
  deleted_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface DocumentVersionRecord {
  version_id: string;
  document_id: string;
  space_id: string;
  blob_id: string;
  version_number: number;
  parser_name: string;
  parser_version: string;
  parser_mode: DocumentParserMode;
  status: DocumentStatus;
  status_detail: string | null;
  page_count: number | null;
  char_count: number;
  chunk_count: number;
  warnings_json: string | null;
  created_at: number;
}

export interface DocumentChunkRecord {
  chunk_id: string;
  version_id: string;
  document_id: string;
  space_id: string;
  chunk_index: number;
  locator_type: DocumentLocatorType;
  locator_label: string;
  page_number: number | null;
  heading: string | null;
  slide_number: number | null;
  sheet_name: string | null;
  cell_range: string | null;
  start_line: number | null;
  end_line: number | null;
  start_offset: number;
  end_offset: number;
  excerpt_hash: string;
  content: string;
  ocr_used: number;
  created_at: number;
}

export interface MessageAttachmentRecord {
  id: string;
  message_id: string;
  session_id: string;
  space_id: string;
  document_id: string;
  version_id: string | null;
  display_name: string;
  mime_type: string;
  byte_size: number;
  created_at: number;
}

export interface CitationRecord {
  citation_id: string;
  space_id: string;
  session_id: string | null;
  message_id: string | null;
  document_id: string;
  version_id: string;
  chunk_id: string | null;
  locator_type: DocumentLocatorType;
  locator_label: string;
  excerpt: string;
  excerpt_hash: string;
  parser_version: string;
  created_at: number;
}

export interface ResolvedCitationView {
  citation: CitationRecord;
  documentName: string;
  detectedFormat: string;
  versionState: 'current' | 'historical_version' | 'source_removed';
  activeVersionId: string | null;
  content: string;
  locatorLabel: string;
  locatorType: DocumentLocatorType;
  pageNumber?: number | null;
  heading?: string | null;
  slideNumber?: number | null;
  sheetName?: string | null;
  cellRange?: string | null;
  startLine?: number | null;
  endLine?: number | null;
  startOffset?: number;
  endOffset?: number;
  ocrUsed?: boolean;
  warnings?: string[];
}

export interface ToolOutputObjectRecord {
  output_id: string;
  space_id: string;
  session_id: string;
  tool_call_id: string;
  tool_name: string;
  blob_id: string;
  byte_size: number;
  line_count: number;
  sha256: string;
  preview_head: string;
  preview_tail: string;
  created_at: number;
}

export interface DocumentParserConfig {
  mode: 'none' | 'local_mcp' | 'local_cli';
  mcpServerId?: string;
  mcpToolName?: string;
  cliCommand?: string;
  cliArgs?: string[];
  pinnedVersion?: string;
  pinnedSha256?: string;
  conversionMode: 'local';
  maxPages?: number;
  maxUncompressedBytes?: number;
  timeoutMs?: number;
}

// --- Wave 3: Declarative Skills, /grill-me Decision Interview, Controlled Web Research, Long-Term Memories ---

export type SkillScope = 'builtin' | 'project' | 'user';
export type SkillTrustStatus = 'trusted' | 'untrusted' | 'trust_stale';

export interface SkillRootConfig {
  id: string;
  scope: 'project' | 'user';
  path: string;
  spaceId?: string;
  enabled: boolean;
}

export interface SkillResourceRef {
  kind: 'reference' | 'asset' | 'script';
  relPath: string;
  byteSize: number;
  sha256: string;
  executable: false;
}

export interface SkillIndexEntry {
  skillKey: string;
  name: string;
  description: string;
  scope: SkillScope;
  rootDir: string;
  skillDir: string;
  contentHash: string;
  trustedHash: string | null;
  trustStatus: SkillTrustStatus;
  hasConflict: boolean;
  conflictsWith: string[];
  declaredAllowedTools: string[];
  references: SkillResourceRef[];
  assets: SkillResourceRef[];
  scripts: SkillResourceRef[];
  scriptsExecutable: false;
  lineCount: number;
  byteSize: number;
  updatedAt: number;
}

export interface SkillScanRejection {
  rootDir: string;
  entryPath: string;
  reason: string;
  code:
    | 'symlink_escape'
    | 'frontmatter_missing'
    | 'frontmatter_too_large'
    | 'invalid_yaml'
    | 'invalid_name'
    | 'name_dir_mismatch'
    | 'invalid_description'
    | 'file_too_large';
}

export interface SkillTrustRecord {
  skill_key: string;
  name: string;
  scope: SkillScope;
  root_dir: string;
  skill_dir: string;
  content_hash: string;
  trusted_hash: string | null;
  trusted_at: number | null;
  trusted_by: string | null;
  updated_at: number;
}

export type GrillQuestionStatus = 'pending' | 'answered' | 'skipped' | 'needs_reconfirm';
export type GrillSessionStatus = 'waiting_input' | 'completed' | 'rejected' | 'cancelled';

export interface GrillQuestionOption {
  id: string;
  label: string;
  tradeoff?: string;
}

export interface GrillQuestion {
  id: string;
  round: number;
  dependsOn: string[];
  prompt: string;
  recommendation: string;
  tradeoff: string;
  options: GrillQuestionOption[];
  allowFreeText: true;
  status: GrillQuestionStatus;
  answer?: string;
  selectedOptionId?: string;
  answeredAt?: number;
  invalidatedBy?: string;
}

export interface GrillFact {
  id: string;
  source: 'workspace' | 'document' | 'config';
  summary: string;
  ref?: string;
}

export interface GrillBrief {
  goals: string[];
  nonGoals: string[];
  constraints: string[];
  acceptanceCriteria: string[];
  openQuestions: string[];
  recommendedDomains: string[];
  recommendedQueries: string[];
}

export interface GrillSessionState {
  grillId: string;
  runId: string;
  sessionId: string;
  spaceId: string;
  planId: string | null;
  topic: string;
  status: GrillSessionStatus;
  currentRound: number;
  formTransport: 'local_form' | 'mcp_elicitation';
  mcpElicitationSupported: boolean;
  autoExecutionAuthorized: false;
  facts: GrillFact[];
  questions: GrillQuestion[];
  activeQuestionIds: string[];
  brief: GrillBrief | null;
  rejectionReason?: string;
  createdAt: number;
  updatedAt: number;
}

export interface GrillSessionRecord {
  grill_id: string;
  run_id: string | null;
  session_id: string;
  space_id: string;
  actor_id: string;
  topic: string;
  status: GrillSessionStatus;
  current_round: number;
  plan_id: string | null;
  facts_json: string;
  state_json: string;
  created_at: number;
  updated_at: number;
}

export interface WebSearchConfig {
  mode: 'none' | 'searxng' | 'mcp';
  searxngUrl?: string;
  mcpServerId?: string;
  mcpToolName?: string;
  defaultAllowedDomains: string[];
  authorizedLocalTestOrigins: string[];
  maxFetchBytes: number;
  fetchTimeoutMs: number;
  maxRedirects: number;
}

export interface WebSearchResultItem {
  title: string;
  url: string;
  canonicalUrl: string;
  domain: string;
  snippet: string;
  engine?: string;
  publishedDate?: string | null;
}

export interface WebFetchOutcome {
  ok: boolean;
  originalUrl: string;
  finalUrl: string;
  canonicalUrl: string;
  domain: string;
  statusCode?: number;
  mimeType?: string;
  fetchedAt: number;
  publishedDate: string | 'unknown';
  title?: string;
  text?: string;
  paragraphs?: string[];
  byteSize?: number;
  contentHash?: string;
  redirectChain: string[];
  blockedReason?:
    | 'invalid_url'
    | 'disallowed_scheme'
    | 'ssrf_blocked'
    | 'domain_not_allowed'
    | 'blocked_redirect'
    | 'too_many_redirects'
    | 'mime_not_allowed'
    | 'size_limit_exceeded'
    | 'timeout'
    | 'http_error'
    | 'network_error';
  error?: string;
  injectionSignals: string[];
}

export type ResearchRunStatus =
  | 'planned'
  | 'running'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type ResearchClaimStatus =
  | 'direct_support'
  | 'conflict'
  | 'inference'
  | 'insufficient';

export interface ResearchPlanConfig {
  topic: string;
  queries: string[];
  executedQueries: string[];
  allowedDomains: string[];
  documentIds: string[];
  maxRounds: number;
  maxPages: number;
  concurrency: number;
  budgetUsd: number;
  completedRounds: number;
  fetchedPages: number;
}

export interface ResearchSourceSummary {
  sourceKey: string;
  kind: 'web' | 'local_document';
  originalUrl?: string;
  canonicalUrl?: string;
  domain?: string;
  title: string;
  fetchedAt: number;
  publishedDate: string | 'unknown';
  documentId: string;
  versionId: string;
  contentHash: string;
  paragraphCount: number;
  duplicateOf?: string;
  repostedFrom?: string;
  similarityScore?: number;
  injectionSignals: string[];
  untrusted: true;
}

export interface ResearchGap {
  url?: string;
  query?: string;
  reason: string;
  detail: string;
}

export interface ResearchClaim {
  claimId: string;
  statement: string;
  status: ResearchClaimStatus;
  citationIds: string[];
  citationVerified: boolean;
  verificationNotes: string[];
  humanReviewRequired: true;
  conflictDetails?: string;
  publishedDates?: string[];
}

export interface ResearchReport {
  researchId: string;
  topic: string;
  generatedAt: number;
  searchProviderMode: 'none' | 'searxng' | 'mcp';
  queriesIssued: string[];
  allowedDomains: string[];
  sources: ResearchSourceSummary[];
  deduplicatedCount: number;
  repostLinks: Array<{ sourceKey: string; repostedFrom: string; similarity: number }>;
  claims: ResearchClaim[];
  gaps: ResearchGap[];
  allCitationsVerified: boolean;
  markdown: string;
}

export interface ResearchRunView {
  researchId: string;
  runId: string;
  sessionId: string;
  spaceId: string;
  grillId: string | null;
  topic: string;
  status: ResearchRunStatus;
  config: ResearchPlanConfig;
  report: ResearchReport | null;
  errorMessage?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ResearchRunRecord {
  research_id: string;
  run_id: string;
  session_id: string;
  space_id: string;
  grill_id: string | null;
  actor_id: string;
  topic: string;
  status: ResearchRunStatus;
  config_json: string;
  report_json: string | null;
  created_at: number;
  updated_at: number;
}

export type MemoryScope = 'space' | 'branch' | 'worktree';
export type MemoryStatus =
  | 'candidate'
  | 'confirmed'
  | 'disabled'
  | 'forgotten'
  | 'superseded'
  | 'expired';
export type MemorySourceType = 'manual' | 'research' | 'grill' | 'document' | 'session';

export interface MemoryRecord {
  memory_id: string;
  space_id: string;
  session_id: string | null;
  scope: MemoryScope;
  branch_ref: string | null;
  title: string;
  content: string;
  tags: string[];
  source_type: MemorySourceType;
  source_id: string | null;
  source_version_id: string | null;
  source_citation_id: string | null;
  status: MemoryStatus;
  confirmed_at: number | null;
  confirmed_by: string | null;
  expires_at: number | null;
  supersedes_id: string | null;
  created_at: number;
  updated_at: number;
}

// --- Wave 4: Local Scheduler, Read-Only /swarm, Isolated Browser & Freefall Streaming DSL ---

export type ScheduleKind = 'once' | 'daily';
export type ScheduleMisfirePolicy = 'skip' | 'coalesce_once';
export type ScheduleExecutionStatus =
  | 'claimed'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'awaiting_approval'
  | 'skipped'
  | 'coalesced';

export interface ScheduleOccurrencePreview {
  utcMs: number;
  isoUtc: string;
  localSlotKey: string;
  localDisplay: string;
}

export interface ScheduleRecord {
  schedule_id: string;
  space_id: string;
  session_id: string | null;
  actor_id: string;
  name: string;
  recipe_id: string;
  params_json: string;
  template_hash: string;
  approved_template_hash: string | null;
  approved_by: string | null;
  approved_at: number | null;
  schedule_kind: ScheduleKind;
  timezone: string;
  once_local_iso: string | null;
  daily_time: string | null;
  misfire_policy: ScheduleMisfirePolicy;
  paused: number;
  expires_at: number | null;
  next_run_utc: number | null;
  next_local_slot_key: string | null;
  last_run_utc: number | null;
  missed_count: number;
  version: number;
  lease_owner: string | null;
  lease_expires_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface ScheduleExecutionRecord {
  execution_id: string;
  schedule_id: string;
  scheduled_for_utc: number;
  local_slot_key: string;
  run_id: string | null;
  status: ScheduleExecutionStatus;
  approval_id: string | null;
  summary: string | null;
  result_json: string | null;
  missed_slots: number;
  inbox_acknowledged: number;
  scheduler_instance_id: string;
  lease_owner: string | null;
  lease_expires_at: number | null;
  version: number;
  created_at: number;
  updated_at: number;
}

export interface ScheduleView extends ScheduleRecord {
  nextOccurrences: ScheduleOccurrencePreview[];
  templateApproved: boolean;
  templateChanged: boolean;
  readOnlyVerified: boolean;
  daemonRuntimeOnlyNote: string;
  recentExecutions: ScheduleExecutionRecord[];
}

export interface InboxReviewItem {
  id: string;
  kind: 'schedule_execution' | 'swarm_patch' | 'approval' | 'im_draft';
  title: string;
  status: string;
  summary: string;
  sessionId: string | null;
  spaceId: string | null;
  scheduleId?: string;
  executionId?: string;
  swarmId?: string;
  patchId?: string;
  approvalId?: string;
  imDraftId?: string;
  imPlatform?: ImPlatform;
  runId?: string | null;
  createdAt: number;
}

export type SwarmStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'budget_exhausted'
  | 'timed_out';

export type SwarmTaskStatus =
  | 'pending'
  | 'claimed'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'timed_out';

export type SwarmPatchStatus =
  | 'pending_review'
  | 'applied'
  | 'rejected'
  | 'blocked_shared_dep';

export interface SwarmTaskResult {
  conclusion: string;
  sources: string[];
  costMicroUsd: number;
  openQuestions: string[];
  candidatePatchIds: string[];
}

export interface SwarmRunRecord {
  swarm_id: string;
  parent_run_id: string;
  session_id: string;
  space_id: string;
  actor_id: string;
  goal: string;
  depth: number;
  max_concurrency: number;
  max_turns_per_agent: number;
  budget_micro_usd: number;
  spent_micro_usd: number;
  held_micro_usd: number;
  deadline_at: number;
  status: SwarmStatus;
  cancel_requested: number;
  summary_json: string | null;
  created_at: number;
  updated_at: number;
}

export interface SwarmTaskRecord {
  task_id: string;
  swarm_id: string;
  child_session_id: string | null;
  title: string;
  prompt: string;
  depends_on_json: string;
  model_role: ModelRole;
  model_id: string | null;
  gateway_id: string | null;
  allowed_tools_json: string;
  input_refs_json: string;
  max_turns: number;
  deadline_at: number;
  status: SwarmTaskStatus;
  lease_owner: string | null;
  lease_expires_at: number | null;
  version: number;
  turns_used: number;
  spent_micro_usd: number;
  result_json: string | null;
  error_message: string | null;
  created_at: number;
  updated_at: number;
}

export interface SwarmCandidatePatchRecord {
  patch_id: string;
  swarm_id: string;
  task_id: string;
  session_id: string;
  space_id: string;
  file_path: string;
  unified_diff: string;
  proposed_content: string | null;
  rationale: string | null;
  status: SwarmPatchStatus;
  checkpoint_id: string | null;
  created_at: number;
  updated_at: number;
}

export interface SwarmRunView {
  swarm: SwarmRunRecord;
  tasks: SwarmTaskRecord[];
  patches: SwarmCandidatePatchRecord[];
  activeWorkers: number;
}

export type BrowserAdapterMode = 'playwright_core' | 'playwright_mcp' | 'unavailable';

export type BrowserSessionState =
  | 'idle'
  | 'ready'
  | 'running_dsl'
  | 'human_takeover'
  | 'awaiting_submit_approval'
  | 'emergency_stopped'
  | 'closed';

export type BrowserActionKind =
  | 'navigate'
  | 'inspect'
  | 'pick'
  | 'click'
  | 'type'
  | 'press'
  | 'scroll'
  | 'submit'
  | 'done';

export type BrowserSafetyClass =
  | 'read_only'
  | 'safe_interactive'
  | 'high_risk_submit'
  | 'credential_sensitive'
  | 'forbidden';

export interface BrowserFrameInfo {
  frameId: string;
  name: string;
  url: string;
  origin: string;
  crossOrigin: boolean;
  inspectable: boolean;
}

export interface BrowserElementRef {
  refId: string;
  tabId: string;
  frameId: string;
  docVersion: number;
  role: string;
  name: string;
  tagName: string;
  idAttr?: string;
  dataTestId?: string;
  uniqueMatchCount: number;
  isSensitiveInput: boolean;
  isSubmitLike: boolean;
  disabled: boolean;
  boundingBox?: { x: number; y: number; width: number; height: number } | null;
  localStyles?: Record<string, string>;
  sourceHints?: {
    component?: string;
    sourceFile?: string;
    sourceLine?: number;
    selectorHint?: string;
    workspaceCandidates?: string[];
  };
}

export interface BrowserPageSnapshot {
  browserSessionId: string;
  tabId: string;
  frameId: string;
  docVersion: number;
  url: string;
  title: string;
  viewport: { width: number; height: number };
  scrollWidth: number;
  clientWidth: number;
  hasHorizontalOverflow: boolean;
  frames: BrowserFrameInfo[];
  elements: BrowserElementRef[];
  credentialFieldFocused: boolean;
  domHash: string;
  capturedAt: number;
}

export interface BrowserEvidenceRecord {
  evidence_id: string;
  browser_session_id: string;
  session_id: string;
  space_id: string;
  action_kind: string;
  phase: 'before' | 'after' | 'inspect' | 'blocked';
  url: string;
  tab_id: string;
  frame_id: string;
  doc_version: number;
  viewport_width: number;
  viewport_height: number;
  dom_summary_json: string;
  screenshot_path: string | null;
  screenshot_suppressed: number;
  suppression_reason: string | null;
  created_at: number;
}

export type BrowserDslAction =
  | { verb: 'click'; refId: string; rawLine: string }
  | { verb: 'type'; refId: string; text: string; rawLine: string }
  | { verb: 'press'; key: string; refId?: string; rawLine: string }
  | { verb: 'scroll'; direction: 'up' | 'down' | 'left' | 'right'; pixels: number; rawLine: string }
  | { verb: 'done'; summary: string; rawLine: string };

export interface FastDecisionClassification {
  safetyClass: BrowserSafetyClass;
  allowImmediate: boolean;
  requiresApproval: boolean;
  reason: string;
  classifierSource: 'deterministic' | 'fast_decision_model' | 'default_route_fallback';
  modelUsed?: string;
  roleUsed?: ModelRole;
  fallbackUsed?: boolean;
  costMicroUsd?: number;
}

export interface BrowserDslStepReport {
  lineIndex: number;
  rawLine: string;
  parsed?: BrowserDslAction;
  classification: FastDecisionClassification;
  status:
    | 'executed'
    | 'awaiting_approval'
    | 'blocked_stale_ref'
    | 'blocked_ambiguous_ref'
    | 'blocked_forbidden'
    | 'aborted_takeover'
    | 'aborted_emergency_stop'
    | 'done'
    | 'error';
  approvalId?: string;
  docVersionBefore: number;
  docVersionAfter: number;
  pageChanged: boolean;
  receivedAtMs: number;
  executedAtMs: number;
  error?: string;
}

export interface BrowserDslStreamResult {
  browserSessionId: string;
  ok: boolean;
  aborted: boolean;
  abortReason?: string;
  awaitingApprovalId?: string;
  steps: BrowserDslStepReport[];
  streamStartedAtMs: number;
  streamFinishedAtMs: number;
  firstLineExecutedBeforeStreamEnd: boolean;
  queueLengthAfter: number;
}

export interface BrowserSessionView {
  browserSessionId: string;
  sessionId: string;
  spaceId: string;
  adapterMode: BrowserAdapterMode;
  state: BrowserSessionState;
  tabId: string;
  frameId: string;
  docVersion: number;
  currentUrl: string;
  title: string;
  viewport: { width: number; height: number };
  allowedOrigins: string[];
  authorizedActions: BrowserActionKind[];
  isolatedContext: true;
  daemonTokenExposed: false;
  credentialInputActive: boolean;
  queuedActionCount: number;
  takeoverReason?: string;
  takeoverCount: number;
  screenshotsDuringTakeover: number;
  agentInputsDuringTakeover: number;
  screenshotsDuringCredentialInput: number;
  submitAttemptCount: number;
  submitExecutedCount: number;
  pendingApprovalId?: string | null;
  lastPickedElement?: BrowserElementRef | null;
  lastSnapshot?: BrowserPageSnapshot | null;
  createdAt: number;
  updatedAt: number;
}

// --- Wave 5: Reconnectable Interactive PTY, LivePilot Desktop Sidecar & Pluggable Voice Input ---

export type PtyBackendKind = 'rust_portable_pty' | 'python_pty_helper' | 'controlled_pipe';
export type PtySessionStatus = 'alive' | 'exited' | 'history_only';
export type PtyChunkDirection = 'output' | 'input' | 'system';

export interface PtySessionRecord {
  pty_id: string;
  session_id: string;
  space_id: string;
  actor_id: string;
  cwd: string;
  shell: string;
  cols: number;
  rows: number;
  backend: PtyBackendKind;
  status: PtySessionStatus;
  exit_code: number | null;
  daemon_instance_id: string;
  human_takeover: number;
  takeover_reason: string | null;
  password_prompt_active: number;
  last_seq: number;
  created_at: number;
  updated_at: number;
  closed_at: number | null;
}

export interface PtyChunkRecord {
  id: number;
  pty_id: string;
  seq: number;
  direction: PtyChunkDirection;
  text: string;
  redacted: number;
  created_at: number;
}

export interface PtySessionView {
  ptyId: string;
  sessionId: string;
  spaceId: string;
  cwd: string;
  shell: string;
  cols: number;
  rows: number;
  backend: PtyBackendKind;
  status: PtySessionStatus;
  processAlive: boolean;
  historyOnly: boolean;
  daemonRestarted: boolean;
  exitCode: number | null;
  humanTakeover: boolean;
  takeoverReason: string | null;
  passwordPromptActive: boolean;
  queuedAgentInputCount: number;
  lastSeq: number;
  createdAt: number;
  updatedAt: number;
  closedAt: number | null;
}

export interface PtyReconnectResult {
  session: PtySessionView;
  chunks: PtyChunkRecord[];
  replayed: true;
  wroteToPty: false;
  processAlive: boolean;
  historyOnly: boolean;
  daemonRestarted: boolean;
  lastSeq: number;
}

export type LivePilotDisplayServer =
  | 'windows_uia'
  | 'macos_cocoa'
  | 'wayland'
  | 'x11'
  | 'headless';

export interface DesktopWindow {
  id: string;
  app: string;
  title: string;
}

export interface DesktopControl {
  id: string;
  kind: 'append' | 'toggle' | 'invoke' | 'read';
  label: string;
  value: string;
}

export interface DesktopSnapshot {
  controls: DesktopControl[];
  expiresAt: number;
  shareWithAgent: boolean;
  proposal: {
    id: string;
    control: DesktopControl;
    text?: string;
    fromAgent: boolean;
    expiresAt: number;
  } | null;
}

export type LivePilotEffectiveMode =
  | 'selected_window'
  | 'full_native'
  | 'observe_only'
  | 'isolated_virtual_desktop'
  | 'capability_unavailable';

export type LivePilotSessionState =
  | 'ready'
  | 'observe_only'
  | 'running_dsl'
  | 'human_takeover'
  | 'paused_focus_lost'
  | 'paused_screen_locked'
  | 'paused_password_field'
  | 'awaiting_approval'
  | 'emergency_stopped'
  | 'stopped';

export interface LivePilotCapabilities {
  platform: 'win32' | 'darwin' | 'linux' | 'other';
  displayServer: LivePilotDisplayServer;
  nativeObserveAvailable: boolean;
  nativeInputAvailable: boolean;
  permissions: {
    accessibility: 'granted' | 'denied' | 'unavailable';
    screenRecording: 'granted' | 'denied' | 'unavailable';
    portalScreenCast?: 'available' | 'unavailable';
    portalRemoteDesktop?: 'available' | 'unavailable';
    uia?: 'available' | 'unavailable';
  };
  effectiveMode: LivePilotEffectiveMode;
  isolatedVirtualDesktop: {
    available: boolean;
    adapterId: string | null;
    label: string;
  };
  blindCoordinateClickingAllowed: false;
  sidecarConnected: boolean;
  reason: string;
}

export interface LivePilotAuditRecord {
  audit_id: string;
  pilot_session_id: string;
  session_id: string;
  space_id: string;
  action_raw: string;
  safety_class: string;
  status: string;
  approval_id: string | null;
  desktop_mode: string;
  window_id: string | null;
  before_summary_redacted: string;
  after_summary_redacted: string;
  pii_redacted_count: number;
  model_role: string | null;
  model_id: string | null;
  cost_micro_usd: number;
  created_at: number;
}

export interface LivePilotSessionView {
  reviewPending?: boolean;
  pilotSessionId: string;
  sessionId: string;
  spaceId: string;
  state: LivePilotSessionState;
  effectiveMode: LivePilotEffectiveMode;
  desktopTarget: 'native' | 'isolated_virtual_desktop';
  desktopAdapterId: string | null;
  isIsolatedVirtualDesktop: boolean;
  lockedWindowId: string;
  lockedWindowTitle: string;
  activeWindowId: string;
  windowFocused: boolean;
  screenLocked: boolean;
  passwordFieldFocused: boolean;
  canObserve: boolean;
  canInput: boolean;
  blindCoordinateClickingAllowed: false;
  countdownAutoSendAllowed: false;
  queuedActionCount: number;
  takeoverCount: number;
  clearedQueueTotal: number;
  screenshotsCaptured: number;
  screenshotsSuppressed: number;
  screenshotsDuringBlockedState: number;
  highRiskAttemptCount: number;
  highRiskExecutedCount: number;
  pendingApprovalId: string | null;
  degradedReason: string | null;
  capabilities: LivePilotCapabilities;
  createdAt: number;
  updatedAt: number;
}

export type VoiceProviderMode = 'web_speech' | 'whisper_cpp' | 'openai_stt';

export interface VoiceInputConfig {
  provider: VoiceProviderMode;
  language: string;
  whisperBinaryPath: string;
  whisperModelPath: string;
  sttGatewayId: string;
  sttModelId: string;
  autoSend: false;
}

export interface VoiceInputStatus {
  enabled: boolean;
  /** Reject pending recordings when the selected destination changes. */
  configVersion: string;
  config: VoiceInputConfig;
  adapters: {
    webSpeech: { supportedInBrowser: true; zeroCost: true };
    whisperCpp: { available: boolean; binaryPath: string | null; modelConfigured: boolean };
    openaiStt: { configured: boolean; gatewayId: string | null; modelId: string };
  };
  activeSessions: number;
  residualAudioFiles: number;
}

// --- Wave 6: Repo Symbol Map (Pack 12) & Local Model Residency / TTL (Pack 22) ---

export type RepoSymbolKind =
  | 'function'
  | 'class'
  | 'interface'
  | 'type'
  | 'method'
  | 'const'
  | 'enum'
  | 'export';

export interface RepoSymbolEntry {
  symbolId: string;
  name: string;
  disambiguatedLabel: string;
  kind: RepoSymbolKind;
  filePath: string;
  line: number;
  column: number;
  container?: string;
  signature: string;
  exported: boolean;
  unsavedOverlay?: boolean;
  referenceCount: number;
  referencedByFiles: string[];
  score: number;
}

export interface RepoMapResult {
  workspaceDir: string;
  engine: 'lsp_ast' | 'regex_fallback';
  degraded: boolean;
  callGraphAvailable: boolean;
  degradedReason?: string;
  tokenBudget: number;
  estimatedTokens: number;
  totalFilesScanned: number;
  totalSymbolsFound: number;
  symbols: RepoSymbolEntry[];
  formatted: string;
  generatedAt: number;
}

export type LocalModelResidencyState = 'loading' | 'ready' | 'queued' | 'idle_evicted';

export interface LocalModelInstanceView {
  instanceKey: string;
  gatewayId: string;
  gatewayName: string;
  provider: 'lmstudio' | 'ollama';
  modelId: string;
  upstreamInstanceId?: string;
  state: LocalModelResidencyState;
  owner: 'omnikernel' | 'external';
  ttlSeconds: number;
  loadCount: number;
  reuseCount: number;
  waitQueueLength: number;
  loadedAt: number;
  lastUsedAt: number;
  evictAt: number | null;
  idleRemainingSec: number | null;
}

export interface LocalModelGatewayView {
  gatewayId: string;
  gatewayName: string;
  baseUrl: string;
  provider: 'lmstudio' | 'ollama';
  supportsResidencyControl: true;
  defaultTtlSeconds: number;
  reachable: boolean;
  instances: LocalModelInstanceView[];
  error?: string;
}

export interface LocalModelLifecycleStatus {
  enabled: boolean;
  supportedGateways: LocalModelGatewayView[];
  hiddenUnsupportedGatewayIds: string[];
  ownedInstanceCount: number;
  externalInstanceCount: number;
}

// --- Wave 7: IM External Task Entry (Pack 28), A2A v1.0 Bridge (Pack 21), MCP Apps (Pack 29) ---

export type ImPlatform = 'telegram' | 'discord' | 'webhook';

export interface ImAllowedSender {
  senderId: string;
  displayName?: string;
  pairedAt: number;
}

export interface ImChannelConfig {
  apiBaseUrl?: string;
  botToken?: string;
  webhookUrl?: string;
  webhookSecret?: string;
  pollIntervalMs?: number;
  lastUpdateId?: number;
}

export interface ImChannelRecord {
  channel_id: string;
  platform: ImPlatform;
  name: string;
  enabled: boolean;
  config: ImChannelConfig;
  pairing_code: string | null;
  pairing_expires_at: number | null;
  allowed_senders: ImAllowedSender[];
  status: 'idle' | 'polling' | 'error' | 'disabled';
  last_error: string | null;
  created_at: number;
  updated_at: number;
}

export type ImInboxDraftStatus = 'pending_review' | 'accepted' | 'rejected' | 'replied';

export interface ImInboxDraftRecord {
  draft_id: string;
  channel_id: string;
  event_id: string;
  sender_id: string;
  sender_name: string | null;
  platform: ImPlatform;
  session_id: string | null;
  space_id: string;
  title: string;
  content: string;
  status: ImInboxDraftStatus;
  outbound_reply_preview: string | null;
  outbound_confirmed: boolean;
  outbound_sent_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface A2aEndpointRecord {
  endpoint_id: string;
  name: string;
  base_url: string;
  agent_card_url: string | null;
  auth_header_name: string;
  has_auth_token: boolean;
  enabled: boolean;
  created_at: number;
  updated_at: number;
}

export type A2aTaskStatus =
  | 'submitted'
  | 'working'
  | 'input-required'
  | 'completed'
  | 'failed'
  | 'rejected'
  | 'canceled'
  | 'needs_reconcile';

export interface A2aTaskRecord {
  task_id: string;
  endpoint_id: string;
  remote_task_id: string | null;
  context_id: string;
  session_id: string;
  space_id: string;
  status: A2aTaskStatus;
  prompt: string;
  input_prompt: string | null;
  last_message: string | null;
  error_message: string | null;
  created_at: number;
  updated_at: number;
}

export interface A2aArtifactRecord {
  artifact_id: string;
  task_id: string;
  context_id: string;
  name: string;
  mime_type: string;
  content: string;
  created_at: number;
}

export interface McpUiResource {
  serverId: string;
  uri: string;
  name: string;
  description?: string;
  mimeType: string;
  readOnly: true;
  textFallback?: string;
}

export interface McpAppInstanceView {
  instanceId: string;
  serverId: string;
  resourceUri: string;
  sessionId: string;
  renderMode: 'sandboxed_iframe' | 'text_fallback';
  fallbackReason?: string;
  iframeUrl: string | null;
  textContent: string;
  nonce: string | null;
  csp: string | null;
  filterState: Record<string, unknown>;
  createdAt: number;
}
