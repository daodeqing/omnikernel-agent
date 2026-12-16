import type { RoleRequestService } from '../providers/role-request-service.js';
import type { GatewayPool } from '../providers/gateway-pool.js';
import type { OmniDatabase } from '../storage/database.js';
import type { SessionTree } from '../storage/session-tree.js';
import type {
  HandoffDraft,
  MessageRecord,
  PlanProposal,
  SessionRecord,
} from '../types.js';

export class HandoffManager {
  private readonly db: OmniDatabase;
  private readonly sessionTree: SessionTree;
  private readonly gatewayPool: GatewayPool;
  private readonly roleRequestService: RoleRequestService;

  constructor(deps: {
    db: OmniDatabase;
    sessionTree: SessionTree;
    gatewayPool: GatewayPool;
    roleRequestService: RoleRequestService;
  }) {
    this.db = deps.db;
    this.sessionTree = deps.sessionTree;
    this.gatewayPool = deps.gatewayPool;
    this.roleRequestService = deps.roleRequestService;
  }

  async draftHandoff(
    sessionId: string,
    suggestedTargetModelId?: string,
  ): Promise<HandoffDraft> {
    const session = this.db.getSession(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const space = this.db.getSpace(session.space_id);
    const chain = this.sessionTree.getAncestryChain(sessionId);
    const checkpoints = this.db.listCheckpoints(sessionId);
    const plans = this.db.getSetting<PlanProposal[]>(`plans:${sessionId}`, []);

    const firstUser = chain.find((m) => m.role === 'user' && m.content.trim().length > 0);
    const goal = firstUser
      ? firstUser.content.replace(/\s+/g, ' ').trim().slice(0, 400)
      : session.title;

    const keyFilesSet = new Set<string>();
    const completedChanges: string[] = [];
    const seenChange = new Set<string>();

    for (const cp of checkpoints) {
      if (cp.file_path) {
        keyFilesSet.add(cp.file_path);
        const action = cp.existed_before ? 'Updated' : 'Created';
        const line = `${action} \`${cp.file_path}\``;
        if (!seenChange.has(line)) {
          seenChange.add(line);
          completedChanges.push(line);
        }
      }
    }

    for (const msg of chain) {
      if (msg.tool_calls_json) {
        try {
          const calls = JSON.parse(msg.tool_calls_json) as Array<{
            name?: string;
            arguments?: Record<string, unknown>;
          }>;
          if (Array.isArray(calls)) {
            for (const call of calls) {
              const p = call?.arguments?.path;
              if (typeof p === 'string' && p.trim()) {
                keyFilesSet.add(p.trim());
              }
            }
          }
        } catch {
          // ignore malformed tool_calls_json
        }
      }
    }

    if (completedChanges.length === 0) {
      const assistantMsgs = chain
        .filter((m) => m.role === 'assistant' && m.content.trim().length > 0)
        .slice(-3);
      for (const msg of assistantMsgs) {
        const snippet = msg.content.replace(/\s+/g, ' ').trim().slice(0, 180);
        if (snippet) {
          completedChanges.push(snippet);
        }
      }
    }

    const constraints: string[] = [];
    const memoryEnabled = this.db.getSetting<{ conversation?: { memoryTools?: boolean } }>(
      'settings', {},
    ).conversation?.memoryTools !== false;
    if (memoryEnabled && space?.memory_bank_md) {
      const lines = space.memory_bank_md
        .split(/\r?\n/)
        .map((l) => l.replace(/^[-*#>\s]+/, '').trim())
        .filter((l) => l.length > 0)
        .slice(0, 5);
      constraints.push(...lines);
    }
    for (const msg of chain) {
      if (msg.role === 'system_note' && !msg.content.startsWith('Branched:')) {
        const snippet = msg.content.replace(/\s+/g, ' ').trim().slice(0, 180);
        if (snippet && constraints.length < 6) {
          constraints.push(snippet);
        }
      }
    }

    const nextSteps: string[] = [];
    const latestPlan = plans[plans.length - 1];
    if (latestPlan) {
      for (const step of latestPlan.steps) {
        if (step.status !== 'completed' && step.status !== 'skipped') {
          nextSteps.push(
            step.annotation
              ? `${step.title} (note: ${step.annotation})`
              : step.title,
          );
        }
      }
    }

    if (nextSteps.length === 0) {
      const lastUser = [...chain].reverse().find((m) => m.role === 'user');
      if (lastUser && lastUser.id !== firstUser?.id) {
        nextSteps.push(
          `Continue addressing: ${lastUser.content.replace(/\s+/g, ' ').trim().slice(0, 200)}`,
        );
      } else {
        nextSteps.push('Continue implementation from current workspace state');
        nextSteps.push('Run verification checks (typecheck, build, tests)');
      }
    }

    const keyFiles = [...keyFilesSet];

    let markdown = [
      `# Handoff Brief: ${session.title}`,
      '',
      '## Goal',
      goal,
      '',
      '## Completed Changes',
      ...(completedChanges.length > 0
        ? completedChanges.map((item) => `- ${item}`)
        : ['- Initial session context established']),
      '',
      '## Key Files',
      ...(keyFiles.length > 0
        ? keyFiles.map((file) => `- \`${file}\``)
        : ['- (none modified yet)']),
      '',
      '## Constraints',
      ...(constraints.length > 0
        ? constraints.map((c) => `- ${c}`)
        : ['- Keep changes minimal, verified, and aligned with workspace conventions']),
      '',
      '## Next Steps',
      ...nextSteps.map((step) => `- ${step}`),
    ].join('\n');

    // Optional model-assisted refinement when an enabled gateway has known probed models
    const enabledProbed = this.gatewayPool
      .getGateways()
      .find((g) => g.enabled && !g.lastError && Array.isArray(g.models) && g.models.length > 0);

    const chosen = suggestedTargetModelId || session.model_id ||
      this.db.getSetting<{ chat?: { modelId?: string } }>('model_routing', {}).chat?.modelId;
    if (enabledProbed && chosen && chain.length > 0) {
      try {
        const { response: refined } = await this.roleRequestService.executeRoleRequest({
          role: 'chat', sessionId, modelId: chosen, sessionModelId: session.model_id, maxTokens: 1024,
          stream: true,
          temperature: 0.2,
          signal: AbortSignal.timeout(2500),
          messages: [
            {
              role: 'system',
              content:
                'Refine this editable handoff brief cleanly. Preserve exact headings: ## Goal, ## Completed Changes, ## Key Files, ## Constraints, ## Next Steps.',
            },
            {
              role: 'user',
              content: markdown,
            },
          ],
        });
        if (
          refined.content.includes('## Goal') &&
          refined.content.includes('## Next Steps')
        ) {
          markdown = refined.content.trim();
        }
      } catch {
        // Offline or timeout: deterministic extraction remains intact
      }
    }

    return {
      sourceSessionId: sessionId,
      sourceLeafId: session.active_leaf_id,
      sourceModelId: session.model_id,
      ...(suggestedTargetModelId ? { suggestedTargetModelId } : {}),
      goal,
      completedChanges,
      keyFiles,
      nextSteps,
      constraints,
      markdown,
      estimatedTokens: Math.ceil(markdown.length / 3.5),
      createdAt: Date.now(),
    };
  }

  commitHandoff(input: {
    sourceSessionId: string;
    markdown: string;
    targetModelId?: string;
    targetSpaceId?: string;
    title?: string;
  }): { session: SessionRecord; initialMessage: MessageRecord } {
    const sourceSession = this.db.getSession(input.sourceSessionId);
    const spaceId = input.targetSpaceId || sourceSession?.space_id || 'default-space';
    const title =
      input.title?.trim() ||
      `Handoff: ${sourceSession?.title || 'Continued Session'}`;

    const session = this.db.createSession({
      spaceId,
      title,
      uiMode: sourceSession?.ui_mode || 'control',
      permissionMode: sourceSession?.permission_mode || 'workspace',
      modelId: input.targetModelId ?? sourceSession?.model_id ?? null,
    });

    const initialMessage = this.sessionTree.appendMessage({
      sessionId: session.id,
      parentId: null,
      branchLabel: 'handoff',
      role: 'system_note',
      content: input.markdown,
      modelUsed: input.targetModelId ?? null,
    });

    return { session, initialMessage };
  }
}
