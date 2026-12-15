import crypto from 'node:crypto';
import type { DocumentService } from '../ecosystem/document-parser.js';
import {
  formatUntrustedWebBlock,
  normalizeCanonicalUrl,
  type WebResearchClient,
} from '../ecosystem/web-research-client.js';
import type { CoreToolExecutor } from '../harness/core-tools.js';
import type { RoleRequestService } from '../providers/role-request-service.js';
import type { OmniDatabase } from '../storage/database.js';
import type { ObjectStore } from '../storage/object-store.js';
import type {
  DocumentChunkRecord,
  PermissionMode,
  ResearchClaim,
  ResearchGap,
  ResearchPlanConfig,
  ResearchReport,
  ResearchRunRecord,
  ResearchRunView,
  ResearchSourceSummary,
  StreamEventType,
  WebFetchOutcome,
} from '../types.js';

const HARD_MAX_ROUNDS = 3;
const HARD_MAX_PAGES = 12;
const HARD_MAX_CONCURRENCY = 2;
const REPOST_SIMILARITY_THRESHOLD = 0.72;

function sha256Hex(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function tokenizeForSimilarity(text: string): Set<string> {
  const cleaned = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const words = cleaned.split(' ').filter((w) => w.length >= 2);
  const shingles = new Set<string>();
  if (words.length < 3) {
    for (const w of words) shingles.add(w);
    return shingles;
  }
  for (let i = 0; i <= words.length - 3; i += 1) {
    shingles.add(`${words[i]} ${words[i + 1]} ${words[i + 2]}`);
  }
  return shingles;
}

function computeJaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersect = 0;
  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
  for (const item of smaller) {
    if (larger.has(item)) intersect += 1;
  }
  const union = a.size + b.size - intersect;
  return union === 0 ? 0 : intersect / union;
}

interface ExtractedSignal {
  sourceKey: string;
  title: string;
  publishedDate: string | 'unknown';
  citationId: string;
  excerpt: string;
  numbers: Array<{ label: string; value: string }>;
  dates: string[];
}

function extractNumbersAndDates(text: string): {
  numbers: Array<{ label: string; value: string }>;
  dates: string[];
} {
  const numbers: Array<{ label: string; value: string }> = [];
  const numRe = /\b([A-Za-z][A-Za-z0-9_-]{2,24}|[\u4e00-\u9fff]{2,8})\s*(?:is|was|=|:|：|为|约|达|to|at)\s*(\$?\d+(?:[.,]\d+)?%?(?:\s*(?:ms|s|GB|MB|KB|MiB|GiB|USD|tokens|pages))?)/gi;
  let m: RegExpExecArray | null;
  while ((m = numRe.exec(text)) !== null) {
    if (m[1] && m[2]) {
      numbers.push({ label: m[1].toLowerCase(), value: m[2].trim().toLowerCase() });
    }
  }
  const dates = [...new Set(text.match(/\b20\d{2}-\d{2}-\d{2}\b/g) ?? [])];
  return { numbers, dates };
}

export class ResearchEngine {
  private readonly db: OmniDatabase;
  private readonly objectStore: ObjectStore;
  private readonly documentService: DocumentService;
  private readonly webClient: WebResearchClient;
  private readonly coreExecutor: CoreToolExecutor;
  private readonly roleRequestService?: RoleRequestService;
  private readonly emitEvent?: (
    sessionId: string,
    type: StreamEventType,
    payload: Record<string, unknown>,
  ) => void;

  private readonly activeAbort = new Map<string, AbortController>();
  private readonly pauseRequested = new Set<string>();

  constructor(deps: {
    db: OmniDatabase;
    objectStore: ObjectStore;
    documentService: DocumentService;
    webClient: WebResearchClient;
    coreExecutor: CoreToolExecutor;
    roleRequestService?: RoleRequestService;
    emitEvent?: (
      sessionId: string,
      type: StreamEventType,
      payload: Record<string, unknown>,
    ) => void;
  }) {
    this.db = deps.db;
    this.objectStore = deps.objectStore;
    this.documentService = deps.documentService;
    this.webClient = deps.webClient;
    this.coreExecutor = deps.coreExecutor;
    this.roleRequestService = deps.roleRequestService;
    this.emitEvent = deps.emitEvent;
  }

  private toView(rec: ResearchRunRecord): ResearchRunView {
    const config = JSON.parse(rec.config_json) as ResearchPlanConfig;
    const report = rec.report_json ? (JSON.parse(rec.report_json) as ResearchReport) : null;
    const run = this.db.getDurableRun(rec.run_id);
    return {
      researchId: rec.research_id,
      runId: rec.run_id,
      sessionId: rec.session_id,
      spaceId: rec.space_id,
      grillId: rec.grill_id,
      topic: rec.topic,
      status: rec.status,
      config,
      report,
      errorMessage: run?.error_message ?? null,
      createdAt: rec.created_at,
      updatedAt: rec.updated_at,
    };
  }

  createPlan(input: {
    sessionId: string;
    spaceId: string;
    actorId: string;
    topic: string;
    grillId?: string | null;
    queries?: string[];
    allowedDomains?: string[];
    documentIds?: string[];
    maxRounds?: number;
    maxPages?: number;
    concurrency?: number;
    budgetUsd?: number;
  }): ResearchRunView {
    const topic = input.topic.trim();
    if (!topic) {
      throw new Error('Research topic is required');
    }

    const searchCfg = this.webClient.getConfig();
    const globalBudget = this.roleRequestService?.getBudgetStatus();
    const remainingBudget = globalBudget ? Math.max(0, globalBudget.remainingUsd) : 1.0;
    const requestedBudget =
      typeof input.budgetUsd === 'number' && Number.isFinite(input.budgetUsd) && input.budgetUsd >= 0
        ? input.budgetUsd
        : remainingBudget;
    const effectiveBudgetUsd = Math.min(requestedBudget, remainingBudget);

    const maxRounds = Math.min(
      Math.max(Math.floor(input.maxRounds ?? HARD_MAX_ROUNDS), 1),
      HARD_MAX_ROUNDS,
    );
    const maxPages = Math.min(
      Math.max(Math.floor(input.maxPages ?? HARD_MAX_PAGES), 1),
      HARD_MAX_PAGES,
    );
    const concurrency = Math.min(
      Math.max(Math.floor(input.concurrency ?? HARD_MAX_CONCURRENCY), 1),
      HARD_MAX_CONCURRENCY,
    );

    const queries =
      Array.isArray(input.queries) && input.queries.length > 0
        ? [...new Set(input.queries.map((q) => q.trim()).filter(Boolean))].slice(0, 9)
        : [topic];

    const allowedDomains =
      Array.isArray(input.allowedDomains) && input.allowedDomains.length > 0
        ? [...new Set(input.allowedDomains.map((d) => d.trim().toLowerCase()).filter(Boolean))]
        : [...searchCfg.defaultAllowedDomains];

    // Authorize local documentIds within space
    const documentIds: string[] = [];
    if (Array.isArray(input.documentIds)) {
      for (const docId of input.documentIds) {
        const doc = this.db.getDocument(docId);
        if (doc && doc.space_id === input.spaceId && doc.status !== 'deleted') {
          documentIds.push(doc.document_id);
        }
      }
    } else if (searchCfg.mode === 'none') {
      // Default to all active local documents in space when search is unconfigured
      for (const doc of this.db.listDocuments(input.spaceId)) {
        if (doc.status !== 'deleted' && doc.active_version_id) {
          documentIds.push(doc.document_id);
        }
      }
    }

    const researchId = `res_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const runId = `run_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;

    const config: ResearchPlanConfig = {
      topic,
      queries,
      executedQueries: [],
      allowedDomains,
      documentIds,
      maxRounds,
      maxPages,
      concurrency,
      budgetUsd: effectiveBudgetUsd,
      completedRounds: 0,
      fetchedPages: 0,
    };

    this.db.createDurableRun({
      runId,
      kind: 'research',
      recipeId: 'builtin:research-workflow',
      recipeVersion: '1',
      sessionId: input.sessionId,
      spaceId: input.spaceId,
      actorId: input.actorId,
      role: 'planner',
      permissionSummary: `readonly:research(domains=${allowedDomains.join(',') || 'local-only'})`,
      status: 'waiting_input',
      paramsJson: JSON.stringify({ researchId, topic, allowedDomains, queries }),
    });
    this.db.appendRunEvent(runId, 'research.planned', { researchId, config });

    const rec = this.db.createResearchRun({
      researchId,
      runId,
      sessionId: input.sessionId,
      spaceId: input.spaceId,
      grillId: input.grillId ?? null,
      actorId: input.actorId,
      topic,
      status: 'planned',
      configJson: JSON.stringify(config),
    });

    const view = this.toView(rec);
    this.emitEvent?.(input.sessionId, 'research.updated', { research: view });
    return view;
  }

  getResearch(researchId: string): ResearchRunView | undefined {
    const rec = this.db.getResearchRun(researchId);
    return rec ? this.toView(rec) : undefined;
  }

  listResearch(sessionId?: string, spaceId?: string): ResearchRunView[] {
    return this.db.listResearchRuns(sessionId, spaceId).map((r) => this.toView(r));
  }

  /**
   * Modifies unexecuted plan fields (remaining queries, allowedDomains, bounds, documentIds).
   * Never mutates already-executed queries or already-fetched evidence versions.
   */
  updatePlan(
    researchId: string,
    patch: {
      queries?: string[];
      allowedDomains?: string[];
      documentIds?: string[];
      maxRounds?: number;
      maxPages?: number;
      concurrency?: number;
      budgetUsd?: number;
    },
  ): ResearchRunView {
    const rec = this.db.getResearchRun(researchId);
    if (!rec) {
      throw new Error(`Research run not found: ${researchId}`);
    }
    if (rec.status === 'completed' || rec.status === 'cancelled') {
      throw new Error(`Cannot modify research plan in '${rec.status}' state`);
    }
    const config = JSON.parse(rec.config_json) as ResearchPlanConfig;

    if (Array.isArray(patch.queries)) {
      config.queries = [...new Set(patch.queries.map((q) => q.trim()).filter(Boolean))].slice(0, 9);
    }
    if (Array.isArray(patch.allowedDomains)) {
      config.allowedDomains = [
        ...new Set(patch.allowedDomains.map((d) => d.trim().toLowerCase()).filter(Boolean)),
      ];
    }
    if (Array.isArray(patch.documentIds)) {
      config.documentIds = patch.documentIds.filter((docId) => {
        const doc = this.db.getDocument(docId);
        return Boolean(doc && doc.space_id === rec.space_id && doc.status !== 'deleted');
      });
    }
    if (typeof patch.maxRounds === 'number' && patch.maxRounds >= 1) {
      config.maxRounds = Math.min(Math.floor(patch.maxRounds), HARD_MAX_ROUNDS);
    }
    if (typeof patch.maxPages === 'number' && patch.maxPages >= 1) {
      config.maxPages = Math.min(Math.floor(patch.maxPages), HARD_MAX_PAGES);
    }
    if (typeof patch.concurrency === 'number' && patch.concurrency >= 1) {
      config.concurrency = Math.min(Math.floor(patch.concurrency), HARD_MAX_CONCURRENCY);
    }
    if (typeof patch.budgetUsd === 'number' && Number.isFinite(patch.budgetUsd) && patch.budgetUsd >= 0) {
      const globalBudget = this.roleRequestService?.getBudgetStatus();
      const rem = globalBudget ? Math.max(0, globalBudget.remainingUsd) : patch.budgetUsd;
      config.budgetUsd = Math.min(patch.budgetUsd, rem);
    }

    const updated = this.db.updateResearchRun(researchId, {
      configJson: JSON.stringify(config),
    })!;
    this.db.appendRunEvent(rec.run_id, 'research.plan_updated', { researchId, config });

    const view = this.toView(updated);
    this.emitEvent?.(rec.session_id, 'research.updated', { research: view });
    return view;
  }

  pauseResearch(researchId: string): ResearchRunView {
    const rec = this.db.getResearchRun(researchId);
    if (!rec) {
      throw new Error(`Research run not found: ${researchId}`);
    }
    this.pauseRequested.add(researchId);
    const updated = this.db.updateResearchRun(researchId, { status: 'paused' })!;
    this.db.updateDurableRunWithEvent(
      rec.run_id,
      { status: 'waiting_input' },
      { type: 'research.paused', payload: { researchId } },
    );
    const view = this.toView(updated);
    this.emitEvent?.(rec.session_id, 'research.updated', { research: view });
    return view;
  }

  cancelResearch(researchId: string): ResearchRunView {
    const rec = this.db.getResearchRun(researchId);
    if (!rec) {
      throw new Error(`Research run not found: ${researchId}`);
    }
    this.pauseRequested.delete(researchId);
    const ac = this.activeAbort.get(researchId);
    if (ac) {
      ac.abort();
      this.activeAbort.delete(researchId);
    }
    const updated = this.db.updateResearchRun(researchId, { status: 'cancelled' })!;
    this.db.updateDurableRunWithEvent(
      rec.run_id,
      {
        status: 'cancelled',
        cancelRequested: true,
        finishedAt: Date.now(),
      },
      { type: 'research.cancelled', payload: { researchId } },
    );
    const view = this.toView(updated);
    this.emitEvent?.(rec.session_id, 'research.updated', { research: view });
    return view;
  }

  private persistWebPageAsDocument(
    spaceId: string,
    sessionId: string,
    outcome: WebFetchOutcome,
  ): {
    documentId: string;
    versionId: string;
    chunks: DocumentChunkRecord[];
  } {
    const textBody = outcome.text || '';
    const rawBuf = Buffer.from(textBody, 'utf8');
    const sha256 = sha256Hex(textBody);
    const blobId = `blob_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

    // Store via ObjectStore tool-output-style immutable blob or directly in blobs table
    const storedToolObj = this.objectStore.storeToolOutput({
      spaceId,
      sessionId,
      toolCallId: `web_${crypto.randomUUID().slice(0, 8)}`,
      toolName: 'web_fetch',
      content: formatUntrustedWebBlock({
        url: outcome.originalUrl,
        canonicalUrl: outcome.canonicalUrl,
        fetchedAt: outcome.fetchedAt,
        publishedDate: outcome.publishedDate,
        injectionSignals: outcome.injectionSignals,
        content: textBody,
      }),
    });

    const documentId = `doc_web_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const versionId = `ver_web_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const displayName = `${outcome.title || outcome.canonicalUrl} (${outcome.domain})`.slice(0, 180);

    this.db.createDocument({
      documentId,
      spaceId,
      sessionId,
      displayName,
      mimeType: outcome.mimeType || 'text/html',
      detectedFormat: 'web_page',
      status: 'ready',
      statusDetail: `URL: ${outcome.canonicalUrl} | Published: ${outcome.publishedDate} | Fetched: ${new Date(outcome.fetchedAt).toISOString()}`,
      byteSize: rawBuf.length,
    });

    const warnings: string[] = [
      `Original URL: ${outcome.originalUrl}`,
      `Canonical URL: ${outcome.canonicalUrl}`,
      `Published Date: ${outcome.publishedDate}`,
      `Fetched At: ${new Date(outcome.fetchedAt).toISOString()}`,
      ...(outcome.injectionSignals.length > 0
        ? [`Untrusted prompt-injection signals quarantined: ${outcome.injectionSignals.join(', ')}`]
        : []),
    ];

    const paragraphs =
      outcome.paragraphs && outcome.paragraphs.length > 0
        ? outcome.paragraphs
        : textBody
            .split(/\n+/)
            .map((p) => p.trim())
            .filter(Boolean);

    this.db.createDocumentVersion({
      versionId,
      documentId,
      spaceId,
      blobId: storedToolObj.blob_id || blobId,
      parserName: 'web-research-fetcher',
      parserVersion: 'web-fetch-v1',
      parserMode: 'stream_text',
      status: 'ready',
      statusDetail: `Canonical: ${outcome.canonicalUrl}`,
      pageCount: null,
      charCount: textBody.length,
      chunkCount: paragraphs.length,
      warnings,
    });

    let cursor = 0;
    const chunkInputs = paragraphs.map((para, idx) => {
      const startOffset = cursor;
      const endOffset = startOffset + para.length;
      cursor = endOffset + 2;
      return {
        chunkId: `chk_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
        versionId,
        documentId,
        spaceId,
        chunkIndex: idx,
        locatorType: 'web_paragraph' as const,
        locatorLabel: `Paragraph ${idx + 1} · ${outcome.canonicalUrl}`,
        startLine: idx + 1,
        endLine: idx + 1,
        startOffset,
        endOffset,
        excerptHash: sha256Hex(para),
        content: para,
        ocrUsed: false,
      };
    });

    this.db.insertDocumentChunksBatch(chunkInputs);
    this.db.updateDocument(documentId, {
      activeVersionId: versionId,
      status: 'ready',
    });

    const chunks = this.db.listDocumentChunks(versionId);
    void sha256;
    return { documentId, versionId, chunks };
  }

  /**
   * Verifies every citationId on every claim exists in SQLite within the space AND its excerpt hash
   * matches the persisted chunk content. Never trusts model-fabricated citation IDs.
   */
  private verifyClaimCitations(spaceId: string, claims: ResearchClaim[]): boolean {
    let allOk = true;
    for (const claim of claims) {
      const notes: string[] = [];
      if (claim.status === 'insufficient') {
        claim.citationVerified = claim.citationIds.length === 0;
        claim.verificationNotes = ['Marked as insufficient evidence; no fabricated citations'];
        continue;
      }
      if (claim.citationIds.length === 0) {
        claim.citationVerified = false;
        notes.push('Missing required citationId');
        allOk = false;
      } else {
        let claimOk = true;
        for (const cid of claim.citationIds) {
          const cit = this.db.getCitation(cid);
          if (!cit) {
            claimOk = false;
            notes.push(`Citation ${cid} does not exist`);
            continue;
          }
          if (cit.space_id !== spaceId) {
            claimOk = false;
            notes.push(`Citation ${cid} belongs to a different space`);
            continue;
          }
          if (cit.chunk_id) {
            const chunks = this.db.listDocumentChunks(cit.version_id);
            const matched = chunks.find((c) => c.chunk_id === cit.chunk_id);
            if (!matched) {
              claimOk = false;
              notes.push(`Chunk ${cit.chunk_id} missing for citation ${cid}`);
              continue;
            }
            const excerptMatches =
              matched.excerpt_hash === cit.excerpt_hash ||
              matched.content.includes(cit.excerpt.slice(0, Math.min(80, cit.excerpt.length)));
            if (!excerptMatches) {
              claimOk = false;
              notes.push(`Excerpt mismatch for citation ${cid}`);
              continue;
            }
          }
          notes.push(`Verified ${cid} (${cit.locator_label})`);
        }
        claim.citationVerified = claimOk;
        if (!claimOk) allOk = false;
      }
      claim.verificationNotes = notes;
    }
    return allOk;
  }

  /**
   * Runs or resumes a planned/paused research workflow with bounded rounds/pages/concurrency.
   */
  async executeResearch(
    researchId: string,
    options?: { pauseAfterRound?: number },
  ): Promise<ResearchRunView> {
    const rec = this.db.getResearchRun(researchId);
    if (!rec) {
      throw new Error(`Research run not found: ${researchId}`);
    }
    if (rec.status === 'cancelled') {
      throw new Error(`Research run '${researchId}' was cancelled`);
    }

    this.pauseRequested.delete(researchId);
    const ac = new AbortController();
    this.activeAbort.set(researchId, ac);

    const config = JSON.parse(rec.config_json) as ResearchPlanConfig;
    const prevReport = rec.report_json ? (JSON.parse(rec.report_json) as ResearchReport) : null;
    const searchCfg = this.webClient.getConfig();

    const sources: ResearchSourceSummary[] = prevReport ? [...prevReport.sources] : [];
    const gaps: ResearchGap[] = prevReport ? [...prevReport.gaps] : [];
    const queriesIssued = new Set<string>(prevReport?.queriesIssued ?? config.executedQueries ?? []);
    const seenCanonicalUrls = new Set<string>(
      sources.map((s) => s.canonicalUrl).filter((u): u is string => Boolean(u)),
    );
    const sourceShingles = new Map<string, Set<string>>();
    const repostLinks: Array<{ sourceKey: string; repostedFrom: string; similarity: number }> =
      prevReport ? [...prevReport.repostLinks] : [];

    // Rehydrate shingles for already-fetched sources when resuming after pause
    for (const src of sources) {
      const chunks = this.db.listDocumentChunks(src.versionId);
      const joined = chunks.map((c) => c.content).join(' ');
      sourceShingles.set(src.sourceKey, tokenizeForSimilarity(joined));
    }

    this.db.updateResearchRun(researchId, { status: 'running' });
    this.db.updateDurableRunWithEvent(rec.run_id, { status: 'running', startedAt: Date.now() });
    this.emitEvent?.(rec.session_id, 'research.updated', {
      research: this.getResearch(researchId),
    });

    try {
      // 1. Collect local authorized documents first (zero external requests)
      for (const docId of config.documentIds) {
        if (ac.signal.aborted) break;
        if (sources.some((s) => s.documentId === docId)) continue;
        const doc = this.db.getDocument(docId);
        if (!doc || doc.space_id !== rec.space_id || doc.status === 'deleted' || !doc.active_version_id) {
          gaps.push({
            reason: 'local_document_unavailable',
            detail: `Local document '${docId}' is unavailable or deleted`,
          });
          continue;
        }
        const chunks = this.db.listDocumentChunks(doc.active_version_id);
        const joined = chunks.map((c) => c.content).join('\n');
        const sourceKey = `local:${doc.document_id}`;
        sourceShingles.set(sourceKey, tokenizeForSimilarity(joined));
        sources.push({
          sourceKey,
          kind: 'local_document',
          title: doc.display_name,
          fetchedAt: doc.updated_at,
          publishedDate: 'unknown',
          documentId: doc.document_id,
          versionId: doc.active_version_id,
          contentHash: sha256Hex(joined),
          paragraphCount: chunks.length,
          injectionSignals: [],
          untrusted: true,
        });
      }

      // 2. Bounded search + controlled fetch rounds (max 3 rounds, max 12 pages, concurrency <= 2)
      const pendingQueries = config.queries.filter((q) => !queriesIssued.has(q));
      let roundCursor = config.completedRounds;

      for (let qi = 0; qi < pendingQueries.length; qi += 1) {
        if (ac.signal.aborted) break;
        if (roundCursor >= config.maxRounds) break;
        if (config.fetchedPages >= config.maxPages) break;

        // Check global daily budget before each round
        if (this.roleRequestService?.getBudgetStatus().exceeded) {
          gaps.push({
            reason: 'budget_exceeded',
            detail: 'Stopped further research rounds because daily budget ceiling was reached',
          });
          break;
        }

        const query = pendingQueries[qi];
        roundCursor += 1;
        config.completedRounds = roundCursor;
        queriesIssued.add(query);
        if (!config.executedQueries.includes(query)) {
          config.executedQueries.push(query);
        }

        this.db.upsertRunStepWithEvent({
          runId: rec.run_id,
          stepId: `research_round_${roundCursor}`,
          attempt: 1,
          title: `Research Round ${roundCursor}: ${query.slice(0, 60)}`,
          kind: 'program',
          sideEffectClass: 'read_only',
          status: 'running',
          inputSummaryJson: JSON.stringify({ query, allowedDomains: config.allowedDomains }),
          startedAt: Date.now(),
        });

        let searchHits: Array<{ url: string; canonicalUrl: string; title: string; snippet: string; publishedDate?: string | null }> = [];
        try {
          const sr = await this.webClient.search({
            query,
            allowedDomains: config.allowedDomains,
            limit: Math.min(8, config.maxPages - config.fetchedPages + 4),
            signal: ac.signal,
          });
          if (sr.mode === 'none') {
            if (sources.length === 0) {
              gaps.push({
                query,
                reason: 'search_unconfigured',
                detail: sr.notice || 'No web search provider configured',
              });
            }
          } else {
            searchHits = sr.results;
            if (sr.filteredOutCount > 0) {
              gaps.push({
                query,
                reason: 'domain_filtered',
                detail: `${sr.filteredOutCount} search result(s) excluded by allowedDomains (${config.allowedDomains.join(', ')})`,
              });
            }
          }
        } catch (err) {
          gaps.push({
            query,
            reason: 'search_error',
            detail: err instanceof Error ? err.message : String(err),
          });
        }

        // Fetch candidate URLs with concurrency <= config.concurrency (max 2)
        const remainingBudgetPages = Math.max(0, config.maxPages - config.fetchedPages);
        const candidateQueue = searchHits.slice(0, remainingBudgetPages + 4);
        let queueIdx = 0;

        const worker = async () => {
          while (queueIdx < candidateQueue.length) {
            if (ac.signal.aborted || this.pauseRequested.has(researchId)) return;
            if (config.fetchedPages >= config.maxPages) return;
            const current = candidateQueue[queueIdx++];
            if (!current) return;

            const normUrl = normalizeCanonicalUrl(current.url);
            if (seenCanonicalUrls.has(normUrl)) {
              continue;
            }
            seenCanonicalUrls.add(normUrl);

            const outcome = await this.webClient.fetchPage({
              url: current.url,
              allowedDomains: config.allowedDomains,
              signal: ac.signal,
            });

            if (!outcome.ok) {
              // NEVER fabricate citations from search snippets when full text is unreachable/blocked!
              gaps.push({
                url: current.url,
                query,
                reason: outcome.blockedReason || 'fetch_failed',
                detail:
                  outcome.error ||
                  `Full text unreachable (${outcome.blockedReason || 'error'}); snippet cannot be cited as full-text evidence`,
              });
              continue;
            }

            if (outcome.canonicalUrl !== normUrl && seenCanonicalUrls.has(outcome.canonicalUrl)) {
              continue;
            }
            seenCanonicalUrls.add(outcome.canonicalUrl);
            config.fetchedPages += 1;

            // Persist fetched content as versioned W2 document + paragraph chunks
            const persisted = this.persistWebPageAsDocument(rec.space_id, rec.session_id, outcome);
            const sourceKey = `web:${persisted.documentId}`;
            const shingles = tokenizeForSimilarity(outcome.text || '');

            // Content deduplication & repost detection
            let duplicateOf: string | undefined;
            let repostedFrom: string | undefined;
            let similarityScore: number | undefined;
            for (const existingSrc of sources) {
              if (existingSrc.contentHash === outcome.contentHash) {
                duplicateOf = existingSrc.sourceKey;
                repostedFrom = existingSrc.sourceKey;
                similarityScore = 1.0;
                break;
              }
              const otherShingles = sourceShingles.get(existingSrc.sourceKey);
              if (otherShingles) {
                const sim = computeJaccardSimilarity(shingles, otherShingles);
                if (sim >= REPOST_SIMILARITY_THRESHOLD) {
                  repostedFrom = existingSrc.sourceKey;
                  similarityScore = Number(sim.toFixed(3));
                  break;
                }
              }
            }
            sourceShingles.set(sourceKey, shingles);

            const resolvedPublishedDate =
              outcome.publishedDate !== 'unknown'
                ? outcome.publishedDate
                : current.publishedDate || 'unknown';

            const summary: ResearchSourceSummary = {
              sourceKey,
              kind: 'web',
              originalUrl: outcome.originalUrl,
              canonicalUrl: outcome.canonicalUrl,
              domain: outcome.domain,
              title: outcome.title || current.title,
              fetchedAt: outcome.fetchedAt,
              publishedDate: resolvedPublishedDate,
              documentId: persisted.documentId,
              versionId: persisted.versionId,
              contentHash: outcome.contentHash || sha256Hex(outcome.text || ''),
              paragraphCount: persisted.chunks.length,
              ...(duplicateOf ? { duplicateOf } : {}),
              ...(repostedFrom ? { repostedFrom } : {}),
              ...(similarityScore !== undefined ? { similarityScore } : {}),
              injectionSignals: outcome.injectionSignals,
              untrusted: true,
            };
            sources.push(summary);
            if (repostedFrom && similarityScore !== undefined) {
              repostLinks.push({
                sourceKey,
                repostedFrom,
                similarity: similarityScore,
              });
            }
          }
        };

        const workers = Array.from({ length: Math.min(config.concurrency, HARD_MAX_CONCURRENCY) }, () =>
          worker(),
        );
        await Promise.all(workers);

        this.db.upsertRunStepWithEvent({
          runId: rec.run_id,
          stepId: `research_round_${roundCursor}`,
          attempt: 1,
          title: `Research Round ${roundCursor}: ${query.slice(0, 60)}`,
          kind: 'program',
          sideEffectClass: 'read_only',
          status: 'succeeded',
          outputText: `Sources=${sources.length}, Gaps=${gaps.length}`,
          finishedAt: Date.now(),
        });

        // Persist intermediate checkpoint after each round
        const partialReport = this.buildReport({
          researchId,
          spaceId: rec.space_id,
          sessionId: rec.session_id,
          topic: rec.topic,
          searchProviderMode: searchCfg.mode,
          queriesIssued: [...queriesIssued],
          allowedDomains: config.allowedDomains,
          sources,
          repostLinks,
          gaps,
        });

        const shouldPause =
          this.pauseRequested.has(researchId) ||
          (typeof options?.pauseAfterRound === 'number' && roundCursor >= options.pauseAfterRound);

        if (shouldPause && qi + 1 < pendingQueries.length && roundCursor < config.maxRounds) {
          this.db.updateResearchRun(researchId, {
            status: 'paused',
            configJson: JSON.stringify(config),
            reportJson: JSON.stringify(partialReport),
          });
          this.db.updateDurableRunWithEvent(rec.run_id, { status: 'waiting_input' });
          const pausedView = this.getResearch(researchId)!;
          this.emitEvent?.(rec.session_id, 'research.updated', { research: pausedView });
          return pausedView;
        }
      }

      if (ac.signal.aborted) {
        return this.getResearch(researchId)!;
      }

      // 3. Finalize claim-to-evidence synthesis & strict citation integrity verification
      const finalReport = this.buildReport({
        researchId,
        spaceId: rec.space_id,
        sessionId: rec.session_id,
        topic: rec.topic,
        searchProviderMode: searchCfg.mode,
        queriesIssued: [...queriesIssued],
        allowedDomains: config.allowedDomains,
        sources,
        repostLinks,
        gaps,
      });

      this.db.updateResearchRun(researchId, {
        status: 'completed',
        configJson: JSON.stringify(config),
        reportJson: JSON.stringify(finalReport),
      });
      this.db.updateDurableRunWithEvent(
        rec.run_id,
        {
          status: 'succeeded',
          resultJson: JSON.stringify({
            researchId,
            sourcesCount: finalReport.sources.length,
            claimsCount: finalReport.claims.length,
            gapsCount: finalReport.gaps.length,
            allCitationsVerified: finalReport.allCitationsVerified,
          }),
          finishedAt: Date.now(),
        },
        {
          type: 'research.completed',
          payload: {
            researchId,
            sourcesCount: finalReport.sources.length,
            gapsCount: finalReport.gaps.length,
            allCitationsVerified: finalReport.allCitationsVerified,
          },
        },
      );

      const finalView = this.getResearch(researchId)!;
      this.emitEvent?.(rec.session_id, 'research.updated', { research: finalView });
      return finalView;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.db.updateResearchRun(researchId, { status: 'failed' });
      this.db.updateDurableRunWithEvent(rec.run_id, {
        status: 'failed',
        errorMessage: msg,
        finishedAt: Date.now(),
      });
      throw err;
    } finally {
      this.activeAbort.delete(researchId);
    }
  }

  private buildReport(input: {
    researchId: string;
    spaceId: string;
    sessionId: string;
    topic: string;
    searchProviderMode: 'none' | 'searxng' | 'mcp';
    queriesIssued: string[];
    allowedDomains: string[];
    sources: ResearchSourceSummary[];
    repostLinks: Array<{ sourceKey: string; repostedFrom: string; similarity: number }>;
    gaps: ResearchGap[];
  }): ResearchReport {
    const claims: ResearchClaim[] = [];
    const primarySources = input.sources.filter((s) => !s.repostedFrom && !s.duplicateOf);
    const signals: ExtractedSignal[] = [];

    const topicTokens = input.topic
      .toLowerCase()
      .split(/[^a-z0-9\u4e00-\u9fff]+/)
      .filter((t) => t.length >= 2);

    // Create grounded citations & direct_support claims from each unique primary source
    for (const src of primarySources) {
      const chunks = this.db.listDocumentChunks(src.versionId);
      if (chunks.length === 0) continue;

      // Pick the most relevant paragraph chunk (never raw untrusted instruction lines if cleaner chunks exist)
      const ranked = chunks
        .map((chk) => {
          const lower = chk.content.toLowerCase();
          let score = 0;
          for (const tok of topicTokens) {
            if (lower.includes(tok)) score += 10;
          }
          if (/\b20\d{2}-\d{2}-\d{2}\b/.test(chk.content)) score += 5;
          if (/\d/.test(chk.content)) score += 3;
          return { chk, score };
        })
        .sort((a, b) => b.score - a.score || a.chk.chunk_index - b.chk.chunk_index);

      const best = ranked[0]?.chk ?? chunks[0];
      const citation = this.db.createCitation({
        citationId: `cite_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
        spaceId: input.spaceId,
        sessionId: input.sessionId,
        documentId: src.documentId,
        versionId: src.versionId,
        chunkId: best.chunk_id,
        locatorType: best.locator_type,
        locatorLabel: best.locator_label,
        excerpt: best.content.slice(0, 360),
        excerptHash: best.excerpt_hash,
        parserVersion: src.kind === 'web' ? 'web-fetch-v1' : 'stream-utf8-v1',
      });
      this.emitEvent?.(input.sessionId, 'citation.created', { citation });

      const extracted = extractNumbersAndDates(best.content);
      signals.push({
        sourceKey: src.sourceKey,
        title: src.title,
        publishedDate: src.publishedDate,
        citationId: citation.citation_id,
        excerpt: best.content.slice(0, 220),
        numbers: extracted.numbers,
        dates: extracted.dates,
      });

      claims.push({
        claimId: `clm_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`,
        statement: `[${src.title}${src.publishedDate !== 'unknown' ? ` · ${src.publishedDate}` : ''}] ${best.content.slice(0, 220)}`,
        status: 'direct_support',
        citationIds: [citation.citation_id],
        citationVerified: false,
        verificationNotes: [],
        humanReviewRequired: true,
        publishedDates: [src.publishedDate],
      });
    }

    // Detect conflicting facts / conflicting publication dates across primary sources
    const conflictPairs = new Set<string>();
    for (let i = 0; i < signals.length; i += 1) {
      for (let j = i + 1; j < signals.length; j += 1) {
        const a = signals[i];
        const b = signals[j];
        const pairKey = `${a.sourceKey}|${b.sourceKey}`;
        if (conflictPairs.has(pairKey)) continue;

        let conflictDetail = '';
        // 1) Check conflicting quantitative values for same label
        for (const na of a.numbers) {
          const nb = b.numbers.find((x) => x.label === na.label && x.value !== na.value);
          if (nb) {
            conflictDetail = `Metric '${na.label}' differs: "${na.value}" (${a.title}, ${a.publishedDate}) vs "${nb.value}" (${b.title}, ${b.publishedDate})`;
            break;
          }
        }
        // 2) Check conflicting dates mentioned inside content or conflicting published dates with differing statements
        if (!conflictDetail) {
          const dateA = a.dates[0] || (a.publishedDate !== 'unknown' ? a.publishedDate : '');
          const dateB = b.dates[0] || (b.publishedDate !== 'unknown' ? b.publishedDate : '');
          if (dateA && dateB && dateA !== dateB) {
            conflictDetail = `Conflicting dates across sources: ${dateA} (${a.title}) vs ${dateB} (${b.title})`;
          }
        }

        if (conflictDetail) {
          conflictPairs.add(pairKey);
          claims.push({
            claimId: `clm_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`,
            statement: `Source conflict detected between "${a.title}" and "${b.title}"`,
            status: 'conflict',
            citationIds: [a.citationId, b.citationId],
            citationVerified: false,
            verificationNotes: [],
            humanReviewRequired: true,
            conflictDetails: conflictDetail,
            publishedDates: [a.publishedDate, b.publishedDate],
          });
        }
      }
    }

    // Add explicit inference claim when multiple unique sources corroborate
    if (signals.length >= 2) {
      claims.push({
        claimId: `clm_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`,
        statement: `Cross-source synthesis (${signals.length} unique primary sources, ${input.repostLinks.length} repost(s) deduplicated): review direct excerpts and any flagged date/metric conflicts above before finalizing decisions.`,
        status: 'inference',
        citationIds: signals.slice(0, 3).map((s) => s.citationId),
        citationVerified: false,
        verificationNotes: [],
        humanReviewRequired: true,
        publishedDates: signals.slice(0, 3).map((s) => s.publishedDate),
      });
    }

    // Add explicit insufficient-evidence claim when gaps exist or no sources were verified
    if (input.gaps.length > 0 || signals.length === 0) {
      claims.push({
        claimId: `clm_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`,
        statement:
          signals.length === 0
            ? `Insufficient full-text evidence retrieved for "${input.topic}" (${input.gaps.length} gap(s) recorded).`
            : `${input.gaps.length} link(s) or query target(s) could not be fetched or verified in full text and are excluded from citations.`,
        status: 'insufficient',
        citationIds: [],
        citationVerified: true,
        verificationNotes: [],
        humanReviewRequired: true,
      });
    }

    const allCitationsVerified = this.verifyClaimCitations(input.spaceId, claims);

    const mdLines: string[] = [
      `# Research Report: ${input.topic}`,
      '',
      `- **Search Provider**: \`${input.searchProviderMode}\``,
      `- **Allowed Domains**: ${input.allowedDomains.length > 0 ? input.allowedDomains.map((d) => `\`${d}\``).join(', ') : '(local-only / unrestricted)'}`,
      `- **Queries Issued**: ${input.queriesIssued.join(' | ') || '(none)'}`,
      `- **Unique Primary Sources**: ${primarySources.length} (Total retrieved: ${input.sources.length}, Reposts/Duplicates: ${input.repostLinks.length})`,
      `- **Citation Integrity Check**: ${allCitationsVerified ? 'ALL VERIFIED' : 'ATTENTION REQUIRED'} (semantic agreement requires human review)`,
      '',
      '## Claims & Evidence',
    ];

    for (const c of claims) {
      const citeTags = c.citationIds.map((id) => `[cite:${id}]`).join(' ');
      mdLines.push(
        `- **[${c.status.toUpperCase()}]** ${c.statement}${citeTags ? ` ${citeTags}` : ''}${c.conflictDetails ? `\n  - Conflict: ${c.conflictDetails}` : ''}`,
      );
    }

    if (input.sources.length > 0) {
      mdLines.push('', '## Sources');
      for (const s of input.sources) {
        const repostTag = s.repostedFrom
          ? ` *(repost of ${s.repostedFrom}, sim=${s.similarityScore})*`
          : '';
        const injTag =
          s.injectionSignals.length > 0
            ? ` *(prompt-injection quarantined: ${s.injectionSignals.join(', ')})*`
            : '';
        mdLines.push(
          `- **${s.title}** — ${s.canonicalUrl || s.documentId} | Published: \`${s.publishedDate}\` | Version: \`${s.versionId}\`${repostTag}${injTag}`,
        );
      }
    }

    if (input.gaps.length > 0) {
      mdLines.push('', '## Evidence Gaps & Unreachable Links');
      for (const g of input.gaps) {
        mdLines.push(`- **[${g.reason}]** ${g.url || g.query || ''}: ${g.detail}`);
      }
    }

    return {
      researchId: input.researchId,
      topic: input.topic,
      generatedAt: Date.now(),
      searchProviderMode: input.searchProviderMode,
      queriesIssued: input.queriesIssued,
      allowedDomains: input.allowedDomains,
      sources: input.sources,
      deduplicatedCount: input.sources.length - primarySources.length,
      repostLinks: input.repostLinks,
      claims,
      gaps: input.gaps,
      allCitationsVerified,
      markdown: mdLines.join('\n'),
    };
  }

  /**
   * Explicitly exports a completed research report to a workspace file through CoreToolExecutor,
   * guaranteeing SafetyGuard policy checks, approval enforcement, and Checkpoint Undo!
   */
  async exportReport(input: {
    researchId: string;
    filePath: string;
    workspaceDir: string;
    permissionMode: PermissionMode;
    actorId: string;
    approvalId?: string;
  }) {
    const view = this.getResearch(input.researchId);
    if (!view) {
      throw new Error(`Research run not found: ${input.researchId}`);
    }
    if (!view.report) {
      throw new Error(`Research run '${input.researchId}' has no report to export yet`);
    }
    const cleanPath = input.filePath.trim();
    if (!cleanPath) {
      throw new Error('filePath is required for report export');
    }

    return this.coreExecutor.execute(
      {
        id: `export_${crypto.randomUUID().slice(0, 8)}`,
        name: 'write_file',
        arguments: {
          path: cleanPath,
          content: view.report.markdown,
        },
      },
      {
        sessionId: view.sessionId,
        spaceId: view.spaceId,
        runId: view.runId,
        actorId: input.actorId,
        workspaceDir: input.workspaceDir,
        permissionMode: input.permissionMode,
        invocationSource: 'manual',
        ...(input.approvalId ? { approvalId: input.approvalId } : {}),
      },
    );
  }
}
