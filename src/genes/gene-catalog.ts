import type { OmniDatabase } from '../storage/database.js';
import type { GeneDefinition } from '../types.js';

const GENES_KV_KEY = 'genes';

interface PersistedGeneState {
  enabled: boolean;
  config?: Record<string, unknown>;
}

const DEFAULT_GENES: GeneDefinition[] = [
  // --- Phase 1 Core & High-Frequency Genes ---
  {
    id: 'tool_search',
    name: 'Zero-Schema ToolSearch',
    description: 'Lazy zero-schema tool discovery bus; loads full JSON schemas on demand (<= 5 tools) to keep cold start < 1,400 tokens.',
    sourceClient: 'Claude Code',
    category: 'kernel',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['tool_search'],
    phase: 1,
  },
  {
    id: 'session_fork',
    name: 'Session Tree /fork',
    description: 'True id/parent_id conversation tree with instant /fork branching and zero sibling context sediment.',
    sourceClient: 'Pi',
    category: 'kernel',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['fork_session'],
    phase: 1,
  },
  {
    id: 'editable_handoff',
    name: 'Editable Handoff',
    description: 'Draft human-editable structured Markdown handoff briefs to launch clean threads across any provider.',
    sourceClient: 'Amp',
    category: 'workflow',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['draft_handoff'],
    phase: 1,
  },
  {
    id: 'codex_steering',
    name: 'Mid-Turn Steering & Queue',
    description: 'Enter injects gentle mid-turn steering without aborting; Tab queues follow-up instructions for automatic next-turn execution.',
    sourceClient: 'Codex',
    category: 'workflow',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    phase: 1,
  },
  {
    id: 'safety_guard',
    name: 'Cowork Safety Guard',
    description: 'Hard intercepts destructive commands (rm -rf, Remove-Item -Recurse) and out-of-workspace writes into the approval queue with automatic checkpoints.',
    sourceClient: 'Claude Code',
    category: 'safety',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    phase: 1,
  },
  {
    id: 'pii_redactor',
    name: 'Reversible PII Redactor',
    description: 'Redacts API keys, Bearer tokens, PEM keys, phones, and emails before outbound requests and restores them in real-time streams.',
    sourceClient: 'Msty',
    category: 'safety',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    phase: 1,
  },
  {
    id: 'split_arena',
    name: 'Split Arena & Monitor Judge',
    description: 'Concurrent 2-4 model comparison with blind Candidate A/B/C/D mode and optional Monitor Judge scoring.',
    sourceClient: 'Msty',
    category: 'routing',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['run_split_arena'],
    phase: 1,
  },
  {
    id: 'cross_review',
    name: 'Heterogeneous Cross Review',
    description: 'Summons an independent reviewer model (/review) to audit checkpoint diffs and report structured findings.',
    sourceClient: 'Codex / Amp Oracle',
    category: 'routing',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['cross_model_review'],
    phase: 1,
  },
  {
    id: 'visual_sandbox',
    name: 'Visual Sandbox & Headless Snapshots',
    description: 'Live sandboxed HTML/app canvas with 0-token headless browser screenshots (SVG fallback) and step filmstrip.',
    sourceClient: 'Claude SEP-1865 / Antigravity',
    category: 'visual',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['create_artifact', 'capture_screenshot'],
    phase: 1,
  },
  {
    id: 'omarchy_theme_sync',
    name: 'Omarchy Live Theme Sync',
    description: 'Watches ~/.config/omarchy/current/theme/colors.toml and pushes sub-50ms CSS token updates via WebSocket.',
    sourceClient: 'Omarchy / Hyprland',
    category: 'visual',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    phase: 1,
  },

  // --- Phase 2 Isolation, Self-Evolution & Deterministic Hooks ---
  {
    id: 'worktree_isolation',
    name: 'Lazy Git Worktree Isolation',
    description: 'Creates isolated Git worktrees on demand with zero-copy node_modules junctions/symlinks and automatic disk quota GC.',
    sourceClient: 'Codex / Orca',
    category: 'workflow',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['create_worktree'],
    phase: 2,
  },
  {
    id: 'ts_extensions',
    name: 'In-Process TS Extensions (/reload)',
    description: 'Hot-reloadable in-process TypeScript extensions with tool and event hook registration mid-session.',
    sourceClient: 'Pi',
    category: 'ecosystem',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['reload_extensions'],
    phase: 2,
  },
  {
    id: 'deterministic_hooks',
    name: '3-Layer Deterministic Hooks',
    description: 'PreToolUse, PostToolUse, and TurnEnd rigid enforcement hooks (shell, HTTP, script, builtin).',
    sourceClient: 'Claude Code',
    category: 'safety',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    phase: 2,
  },
  {
    id: 'yaml_recipes',
    name: 'YAML Declarative Recipes',
    description: 'Git-versioned YAML workflow recipes supporting parameterized steps, shell gates, and parallel branches.',
    sourceClient: 'Goose',
    category: 'workflow',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['run_recipe'],
    phase: 2,
  },
  {
    id: 'script_mode',
    name: 'Isolated Script Mode Sandbox',
    description: 'Zero-network VM script batching to chain multiple tool invocations without multi-turn round-trip token tax.',
    sourceClient: 'Factory / Pi',
    category: 'kernel',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['run_script_mode'],
    phase: 2,
  },

  // --- Phase 3 Open Ecosystem & On-Demand Heavy Capabilities ---
  {
    id: 'acp_workers',
    name: 'ACP External CLI Workers',
    description: 'Adapter slots for external Claude Code, Codex, and OpenCode CLIs via Agent Client Protocol.',
    sourceClient: 'Zed / Devin',
    category: 'ecosystem',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['acp_dispatch'],
    phase: 3,
  },
  {
    id: 'lsp_ondemand',
    name: 'On-Demand Auto-Sleep LSP',
    description: 'Wakes language server diagnostics on demand and auto-sleeps after 3 minutes of inactivity to save memory.',
    sourceClient: 'OpenCode',
    category: 'ecosystem',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['lsp_diagnose'],
    phase: 3,
  },
  {
    id: 'local_rag',
    name: 'Transparent Local Chunked RAG',
    description: 'Dormant zero-memory local BM25/chunked Markdown & PDF retrieval debugger with citation inspection.',
    sourceClient: 'Msty / Cherry',
    category: 'ecosystem',
    enabled: true,
    lazy: true,
    tokenCost: 0,
    tools: ['rag_search'],
    phase: 3,
  },
];

export class GeneCatalog {
  private readonly db: OmniDatabase;
  private readonly catalog: Map<string, GeneDefinition> = new Map();

  constructor(db: OmniDatabase) {
    this.db = db;
    this.initCatalog();
  }

  private initCatalog(): void {
    const persisted = this.db.getSetting<Record<string, PersistedGeneState>>(GENES_KV_KEY, {});
    for (const def of DEFAULT_GENES) {
      const saved = persisted[def.id];
      this.catalog.set(def.id, {
        ...def,
        enabled: saved ? Boolean(saved.enabled) : def.enabled,
        ...(saved?.config ? { config: { ...saved.config } } : def.config ? { config: { ...def.config } } : {}),
      });
    }
    // Persist merged state if first run or new genes added
    this.persistState();
  }

  private persistState(): void {
    const serialized: Record<string, PersistedGeneState> = {};
    for (const [id, gene] of this.catalog.entries()) {
      serialized[id] = {
        enabled: gene.enabled,
        ...(gene.config ? { config: gene.config } : {}),
      };
    }
    this.db.setSetting(GENES_KV_KEY, serialized);
  }

  listGenes(): GeneDefinition[] {
    return [...this.catalog.values()].map((g) => ({
      ...g,
      ...(g.tools ? { tools: [...g.tools] } : {}),
      ...(g.config ? { config: { ...g.config } } : {}),
    }));
  }

  getGene(id: string): GeneDefinition | undefined {
    const gene = this.catalog.get(id);
    if (!gene) return undefined;
    return {
      ...gene,
      ...(gene.tools ? { tools: [...gene.tools] } : {}),
      ...(gene.config ? { config: { ...gene.config } } : {}),
    };
  }

  isEnabled(id: string): boolean {
    return this.catalog.get(id)?.enabled ?? false;
  }

  setGeneEnabled(id: string, enabled: boolean): GeneDefinition | undefined {
    const existing = this.catalog.get(id);
    if (!existing) return undefined;
    const updated: GeneDefinition = {
      ...existing,
      enabled: Boolean(enabled),
    };
    this.catalog.set(id, updated);
    this.persistState();
    return this.getGene(id);
  }

  updateGeneConfig(id: string, cfg: Record<string, unknown>): GeneDefinition | undefined {
    const existing = this.catalog.get(id);
    if (!existing) return undefined;
    const updated: GeneDefinition = {
      ...existing,
      config: {
        ...(existing.config ?? {}),
        ...cfg,
      },
    };
    this.catalog.set(id, updated);
    this.persistState();
    return this.getGene(id);
  }
}
