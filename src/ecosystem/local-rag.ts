import fs from 'node:fs';
import path from 'node:path';
import type { RagChunk, RagQueryResult, RagStatus } from '../types.js';

const DEFAULT_SUPPORTED_EXTENSIONS = new Set<string>([
  '.md',
  '.markdown',
  '.txt',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.rs',
  '.py',
  '.json',
  '.toml',
  '.yaml',
  '.yml',
]);

const IGNORED_DIRS = new Set<string>([
  'node_modules',
  '.git',
  'dist',
  'build',
  'target',
  '.next',
  '.omnikernel-data',
  '.ext-cache',
  'worktrees',
  'snapshots',
  'artifacts',
]);

const MAX_FILE_BYTES = 1024 * 1024; // 1 MB per file guard
const DEFAULT_MAX_FILES = 2000;
const MAX_CHUNK_CHARS = 1800;
const MAX_CHUNK_LINES = 45;

export interface RagIndexOptions {
  maxFiles?: number;
  extensions?: string[];
  embeddingBaseUrl?: string;
  embeddingApiKey?: string;
  embeddingModel?: string;
}

interface IndexedChunkRecord {
  chunk: RagChunk;
  termFreq: Map<string, number>;
  tokenCount: number;
  trigrams: Set<string>;
  normalizedText: string;
  embedding?: number[];
}

function normalizeEmbeddingUrl(rawUrl: string): string {
  return rawUrl.trim().replace(/\/+$/, '');
}

function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 1e-12 ? dot / denom : 0;
}

async function fetchOpenAiEmbeddings(
  baseUrl: string,
  apiKey: string | undefined,
  model: string,
  inputs: string[],
): Promise<number[][] | null> {
  if (inputs.length === 0) return [];
  try {
    const cleanBase = normalizeEmbeddingUrl(baseUrl);
    const url = cleanBase.endsWith('/embeddings') ? cleanBase : `${cleanBase}/embeddings`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey?.trim()) {
      headers.Authorization = `Bearer ${apiKey.trim()}`;
    }
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model, input: inputs }),
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: Array<{ embedding?: number[]; index?: number }> };
    if (!Array.isArray(json.data) || json.data.length !== inputs.length) {
      return null;
    }
    const sorted = [...json.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    if (!sorted.every((item) => Array.isArray(item.embedding) && item.embedding.length > 0)) {
      return null;
    }
    return sorted.map((item) => item.embedding as number[]);
  } catch {
    return null;
  }
}

function tokenizeText(text: string): string[] {
  const tokens: string[] = [];
  // Split identifiers including camelCase boundaries
  const rawParts = text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fff]+/g);

  for (const part of rawParts) {
    if (!part) continue;
    tokens.push(part);
    // Add CJK character bigrams for Chinese/Japanese retrieval
    if (/[\u4e00-\u9fff]/.test(part) && part.length >= 2) {
      for (let i = 0; i < part.length - 1; i += 1) {
        tokens.push(part.slice(i, i + 2));
      }
    }
  }
  return tokens;
}

function buildTrigrams(text: string): Set<string> {
  const normalized = text.toLowerCase().replace(/\s+/g, ' ').trim();
  const set = new Set<string>();
  if (normalized.length < 3) {
    if (normalized.length > 0) set.add(normalized);
    return set;
  }
  for (let i = 0; i <= normalized.length - 3; i += 1) {
    set.add(normalized.slice(i, i + 3));
  }
  return set;
}

function inferLanguage(ext: string): string | undefined {
  switch (ext) {
    case '.ts':
    case '.tsx':
      return 'typescript';
    case '.js':
    case '.jsx':
    case '.mjs':
    case '.cjs':
      return 'javascript';
    case '.py':
      return 'python';
    case '.rs':
      return 'rust';
    case '.md':
    case '.markdown':
      return 'markdown';
    case '.json':
      return 'json';
    case '.toml':
      return 'toml';
    case '.yaml':
    case '.yml':
      return 'yaml';
    case '.txt':
      return 'text';
    default:
      return undefined;
  }
}

interface LineEntry {
  text: string;
  startOffset: number;
  endOffset: number;
  lineNumber: number; // 1-based
}

function splitLinesWithOffsets(content: string): LineEntry[] {
  const entries: LineEntry[] = [];
  let offset = 0;
  let lineNumber = 1;
  const rawLines = content.split('\n');

  for (let i = 0; i < rawLines.length; i += 1) {
    const rawLine = rawLines[i];
    const hasNext = i < rawLines.length - 1;
    const endOffset = offset + rawLine.length;
    entries.push({
      text: rawLine.replace(/\r$/, ''),
      startOffset: offset,
      endOffset,
      lineNumber,
    });
    offset = endOffset + (hasNext ? 1 : 0);
    lineNumber += 1;
  }
  return entries;
}

function isStructuralBoundary(lineText: string, isMarkdown: boolean): boolean {
  const trimmed = lineText.trim();
  if (isMarkdown) {
    return /^#{1,6}\s+/.test(trimmed);
  }
  return /^(?:export\s+(?:async\s+)?(?:function|class|interface|type|const|enum)|(?:async\s+)?function\s+|class\s+|interface\s+|def\s+|fn\s+|impl\s+|struct\s+|\[[^\]]+\])/.test(
    trimmed,
  );
}

function chunkDocument(
  relPath: string,
  absPath: string,
  content: string,
  ext: string,
): RagChunk[] {
  const lines = splitLinesWithOffsets(content);
  if (lines.length === 0) {
    return [];
  }

  const isMarkdown = ext === '.md' || ext === '.markdown';
  const language = inferLanguage(ext);
  const chunks: RagChunk[] = [];

  let currentHeading: string | undefined;
  let chunkStartIdx = 0;
  let chunkChars = 0;

  const flushChunk = (endIdxInclusive: number) => {
    if (endIdxInclusive < chunkStartIdx) return;
    const slice = lines.slice(chunkStartIdx, endIdxInclusive + 1);
    const chunkContent = slice.map((l) => l.text).join('\n').trim();
    if (!chunkContent) {
      chunkStartIdx = endIdxInclusive + 1;
      chunkChars = 0;
      return;
    }

    const startLine = slice[0].lineNumber;
    const endLine = slice[slice.length - 1].lineNumber;
    const startOffset = slice[0].startOffset;
    const endOffset = slice[slice.length - 1].endOffset;
    const chunkIndex = chunks.length;

    chunks.push({
      id: `${relPath}#${chunkIndex}`,
      documentPath: relPath,
      documentTitle: path.basename(relPath),
      chunkIndex,
      content: chunkContent,
      score: 0,
      startOffset,
      endOffset,
      metadata: {
        startLine,
        endLine,
        citation: `${relPath}:L${startLine}-L${endLine}`,
        ...(currentHeading ? { heading: currentHeading } : {}),
        ...(language ? { language } : {}),
        absolutePath: absPath,
      },
    });

    chunkStartIdx = endIdxInclusive + 1;
    chunkChars = 0;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const lineCount = i - chunkStartIdx;
    const headingMatch = isMarkdown ? /^#{1,6}\s+(.+)$/.exec(line.text.trim()) : null;
    const structuralBreak = i > chunkStartIdx && isStructuralBoundary(line.text, isMarkdown);

    const shouldBreakForHeading = Boolean(headingMatch && i > chunkStartIdx);
    const shouldBreakForCodeStructure = Boolean(
      !isMarkdown && structuralBreak && lineCount >= 8,
    );
    const shouldBreakForSize =
      lineCount >= MAX_CHUNK_LINES || (chunkChars + line.text.length > MAX_CHUNK_CHARS && lineCount >= 6);

    if (shouldBreakForHeading || shouldBreakForCodeStructure || shouldBreakForSize) {
      flushChunk(i - 1);
    }

    if (headingMatch) {
      currentHeading = headingMatch[1].trim();
    }
    chunkChars += line.text.length + 1;
  }

  flushChunk(lines.length - 1);
  return chunks;
}

export class LocalRagEngine {
  readonly dataDir: string;

  private state: RagStatus['state'] = 'dormant';
  private documentsCount = 0;
  private memoryMb = 0;
  private lastIndexedAt?: number;
  private embeddingConfig?: { baseUrl: string; apiKey?: string; model: string };

  private records: IndexedChunkRecord[] = [];
  private invertedIndex = new Map<string, Map<number, number>>();
  private docFreq = new Map<string, number>();
  private avgDocLen = 0;

  constructor(dataDir: string) {
    this.dataDir = dataDir === ':memory:' ? ':memory:' : path.resolve(dataDir);
  }

  getStatus(): RagStatus {
    const hasEmbeddings = this.records.some((r) => Array.isArray(r.embedding) && r.embedding.length > 0);
    return {
      state: this.state,
      documentsCount: this.documentsCount,
      chunksCount: this.records.length,
      memoryMb: this.memoryMb,
      mode: hasEmbeddings && this.embeddingConfig ? 'hybrid' : 'bm25',
      ...(hasEmbeddings && this.embeddingConfig ? { embeddingModel: this.embeddingConfig.model } : {}),
      ...(this.lastIndexedAt !== undefined ? { lastIndexedAt: this.lastIndexedAt } : {}),
    };
  }

  async indexDirectory(dirPath: string, options: RagIndexOptions = {}): Promise<RagStatus> {
    const rootDir = path.resolve(dirPath);
    if (!fs.existsSync(rootDir) || !fs.statSync(rootDir).isDirectory()) {
      this.state = 'error';
      throw new Error(`Directory not found for RAG indexing: ${rootDir}`);
    }

    this.state = 'indexing';

    const allowedExts =
      options.extensions && options.extensions.length > 0
        ? new Set(options.extensions.map((e) => (e.startsWith('.') ? e.toLowerCase() : `.${e.toLowerCase()}`)))
        : DEFAULT_SUPPORTED_EXTENSIONS;
    const maxFiles =
      typeof options.maxFiles === 'number' && options.maxFiles > 0
        ? Math.floor(options.maxFiles)
        : DEFAULT_MAX_FILES;

    const files: string[] = [];
    const stack: string[] = [rootDir];

    while (stack.length > 0 && files.length < maxFiles) {
      const current = stack.pop()!;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(current, { withFileTypes: true }).sort((a, b) =>
          a.name.localeCompare(b.name),
        );
      } catch {
        continue;
      }

      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const fullPath = path.join(current, entry.name);
        if (entry.isDirectory()) {
          if (!IGNORED_DIRS.has(entry.name)) {
            stack.push(fullPath);
          }
        } else if (entry.isFile()) {
          const ext = path.extname(entry.name).toLowerCase();
          if (allowedExts.has(ext)) {
            files.push(fullPath);
            if (files.length >= maxFiles) break;
          }
        }
      }
    }

    const nextRecords: IndexedChunkRecord[] = [];
    const nextInverted = new Map<string, Map<number, number>>();
    const nextDocFreq = new Map<string, number>();
    let totalTokens = 0;
    let indexedDocs = 0;
    let rawCharBytes = 0;

    for (const absFile of files) {
      let stat: fs.Stats;
      try {
        stat = fs.statSync(absFile);
      } catch {
        continue;
      }
      if (stat.size > MAX_FILE_BYTES) {
        continue;
      }

      let content: string;
      try {
        content = fs.readFileSync(absFile, 'utf8');
      } catch {
        continue;
      }

      const relPath = path.relative(rootDir, absFile).split(path.sep).join('/');
      const ext = path.extname(absFile).toLowerCase();
      const docChunks = chunkDocument(relPath, absFile, content, ext);
      if (docChunks.length === 0) {
        continue;
      }

      indexedDocs += 1;
      for (const chunk of docChunks) {
        const chunkIdx = nextRecords.length;
        const combinedForTokens = `${relPath} ${chunk.metadata?.heading ?? ''} ${chunk.content}`;
        const tokens = tokenizeText(combinedForTokens);
        const termFreq = new Map<string, number>();

        for (const tok of tokens) {
          termFreq.set(tok, (termFreq.get(tok) ?? 0) + 1);
        }

        for (const [term, freq] of termFreq.entries()) {
          nextDocFreq.set(term, (nextDocFreq.get(term) ?? 0) + 1);
          let postings = nextInverted.get(term);
          if (!postings) {
            postings = new Map<number, number>();
            nextInverted.set(term, postings);
          }
          postings.set(chunkIdx, freq);
        }

        const normalizedText = chunk.content.toLowerCase();
        const trigrams = buildTrigrams(chunk.content);
        totalTokens += tokens.length;
        rawCharBytes += Buffer.byteLength(chunk.content, 'utf8');

        nextRecords.push({
          chunk,
          termFreq,
          tokenCount: Math.max(1, tokens.length),
          trigrams,
          normalizedText,
        });
      }
    }

    let nextEmbeddingConfig: { baseUrl: string; apiKey?: string; model: string } | undefined;
    const embedUrl = options.embeddingBaseUrl?.trim();
    const embedModel = options.embeddingModel?.trim();
    if (embedUrl && embedModel && nextRecords.length > 0) {
      let embeddedCount = 0;
      const batchSize = 32;
      for (let i = 0; i < nextRecords.length; i += batchSize) {
        const batch = nextRecords.slice(i, i + batchSize);
        const inputs = batch.map(
          (r) => `${r.chunk.documentPath}\n${r.chunk.content.slice(0, 1600)}`,
        );
        const vectors = await fetchOpenAiEmbeddings(embedUrl, options.embeddingApiKey, embedModel, inputs);
        if (!vectors) {
          break;
        }
        for (let j = 0; j < vectors.length; j += 1) {
          batch[j].embedding = vectors[j];
          embeddedCount += 1;
        }
      }
      if (embeddedCount > 0) {
        nextEmbeddingConfig = {
          baseUrl: embedUrl,
          ...(options.embeddingApiKey?.trim() ? { apiKey: options.embeddingApiKey.trim() } : {}),
          model: embedModel,
        };
      }
    }

    this.embeddingConfig = nextEmbeddingConfig;
    this.records = nextRecords;
    this.invertedIndex = nextInverted;
    this.docFreq = nextDocFreq;
    this.documentsCount = indexedDocs;
    this.avgDocLen = nextRecords.length > 0 ? totalTokens / nextRecords.length : 0;
    this.lastIndexedAt = Date.now();
    // Estimate memory footprint of stored chunks, postings, trigrams, and optional embeddings
    const embeddingBytes = nextEmbeddingConfig ? nextRecords.length * 4096 : 0;
    const estimatedBytes = rawCharBytes * 3.5 + nextRecords.length * 512 + embeddingBytes;
    this.memoryMb =
      nextRecords.length === 0 ? 0 : Math.max(0.01, Number((estimatedBytes / (1024 * 1024)).toFixed(2)));
    this.state = 'ready';

    return this.getStatus();
  }

  private scoreBm25Candidates(trimmedQuery: string): Map<number, { bm25: number; rerankScore: number }> {
    const queryTokens = tokenizeText(trimmedQuery);
    const uniqueQueryTokens = Array.from(new Set(queryTokens));
    const queryTrigrams = buildTrigrams(trimmedQuery);
    const normalizedQuery = trimmedQuery.toLowerCase();
    const N = this.records.length;
    const k1 = 1.5;
    const b = 0.75;

    const bm25Scores = new Map<number, number>();
    let maxBm25 = 0;

    for (const term of uniqueQueryTokens) {
      const postings = this.invertedIndex.get(term);
      if (!postings) continue;
      const df = this.docFreq.get(term) ?? 0;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));

      for (const [docIdx, tf] of postings.entries()) {
        const docLen = this.records[docIdx].tokenCount;
        const normFactor = 1 - b + b * (docLen / Math.max(1, this.avgDocLen));
        const termScore = idf * ((tf * (k1 + 1)) / (tf + k1 * normFactor));
        const next = (bm25Scores.get(docIdx) ?? 0) + termScore;
        bm25Scores.set(docIdx, next);
        if (next > maxBm25) {
          maxBm25 = next;
        }
      }
    }

    const candidateIndices = new Set<number>(bm25Scores.keys());
    for (let i = 0; i < this.records.length; i += 1) {
      if (!candidateIndices.has(i) && this.records[i].normalizedText.includes(normalizedQuery)) {
        candidateIndices.add(i);
      }
    }

    const out = new Map<number, { bm25: number; rerankScore: number }>();
    for (const docIdx of candidateIndices) {
      const rec = this.records[docIdx];
      const bm25 = bm25Scores.get(docIdx) ?? 0;
      const normBm25 = maxBm25 > 0 ? bm25 / maxBm25 : 0;

      let trigramHits = 0;
      for (const tri of queryTrigrams) {
        if (rec.trigrams.has(tri)) {
          trigramHits += 1;
        }
      }
      const trigramScore = queryTrigrams.size > 0 ? trigramHits / queryTrigrams.size : 0;

      const exactPhraseBoost = rec.normalizedText.includes(normalizedQuery) ? 1 : 0;
      const pathOrHeadingBoost =
        rec.chunk.documentPath.toLowerCase().includes(normalizedQuery) ||
        String(rec.chunk.metadata?.heading ?? '').toLowerCase().includes(normalizedQuery)
          ? 1
          : 0;

      const rerankScore = Number(
        Math.min(
          1,
          normBm25 * 0.6 + trigramScore * 0.25 + exactPhraseBoost * 0.1 + pathOrHeadingBoost * 0.05,
        ).toFixed(4),
      );
      const finalScore = Number((bm25 + exactPhraseBoost * 0.5).toFixed(4));
      if (finalScore > 0 || rerankScore > 0) {
        out.set(docIdx, { bm25: finalScore, rerankScore });
      }
    }

    return out;
  }

  query(queryText: string, topK = 5): RagQueryResult {
    const startedAt = Date.now();
    const trimmedQuery = queryText.trim();
    const limit = Math.max(1, Math.min(50, Math.floor(topK)));

    if (this.state === 'dormant' || this.records.length === 0 || !trimmedQuery) {
      return {
        query: queryText,
        chunks: [],
        totalChunksSearched: this.records.length,
        latencyMs: Date.now() - startedAt,
        mode: 'bm25',
      };
    }

    const scoreMap = this.scoreBm25Candidates(trimmedQuery);
    const scored: RagChunk[] = [];
    for (const [docIdx, scores] of scoreMap.entries()) {
      const rec = this.records[docIdx];
      scored.push({
        ...rec.chunk,
        metadata: rec.chunk.metadata ? { ...rec.chunk.metadata } : undefined,
        score: scores.bm25,
        rerankScore: scores.rerankScore,
      });
    }

    scored.sort((a, b) => {
      const diff = (b.rerankScore ?? 0) - (a.rerankScore ?? 0);
      if (Math.abs(diff) > 1e-6) return diff;
      return b.score - a.score;
    });

    return {
      query: queryText,
      chunks: scored.slice(0, limit),
      totalChunksSearched: this.records.length,
      latencyMs: Date.now() - startedAt,
      mode: 'bm25',
    };
  }

  async queryAsync(queryText: string, topK = 5): Promise<RagQueryResult> {
    const startedAt = Date.now();
    const trimmedQuery = queryText.trim();
    const limit = Math.max(1, Math.min(50, Math.floor(topK)));

    if (this.state === 'dormant' || this.records.length === 0 || !trimmedQuery) {
      return {
        query: queryText,
        chunks: [],
        totalChunksSearched: this.records.length,
        latencyMs: Date.now() - startedAt,
        mode: this.embeddingConfig ? 'hybrid' : 'bm25',
        ...(this.embeddingConfig ? { embeddingModel: this.embeddingConfig.model } : {}),
      };
    }

    const bm25Map = this.scoreBm25Candidates(trimmedQuery);
    const hasVectors =
      Boolean(this.embeddingConfig) && this.records.some((r) => Array.isArray(r.embedding));

    if (hasVectors && this.embeddingConfig) {
      const queryVectors = await fetchOpenAiEmbeddings(
        this.embeddingConfig.baseUrl,
        this.embeddingConfig.apiKey,
        this.embeddingConfig.model,
        [trimmedQuery],
      );
      const qVec = queryVectors?.[0];
      if (qVec) {
        const bm25Ranked = [...bm25Map.entries()]
          .sort((a, b) => b[1].rerankScore - a[1].rerankScore)
          .map(([idx]) => idx);
        const bm25RankMap = new Map<number, number>();
        bm25Ranked.forEach((docIdx, rank) => bm25RankMap.set(docIdx, rank + 1));

        const vecPairs: Array<{ docIdx: number; sim: number }> = [];
        for (let i = 0; i < this.records.length; i += 1) {
          const emb = this.records[i].embedding;
          if (!emb) continue;
          const sim = cosineSimilarity(qVec, emb);
          if (sim > 0) {
            vecPairs.push({ docIdx: i, sim });
          }
        }
        vecPairs.sort((a, b) => b.sim - a.sim);
        const vecRankMap = new Map<number, { rank: number; sim: number }>();
        vecPairs.forEach((pair, rank) => vecRankMap.set(pair.docIdx, { rank: rank + 1, sim: pair.sim }));

        const allCandidates = new Set<number>([...bm25RankMap.keys(), ...vecPairs.slice(0, limit * 4).map((p) => p.docIdx)]);
        const rrfChunks: RagChunk[] = [];
        for (const docIdx of allCandidates) {
          const rBm25 = bm25RankMap.get(docIdx);
          const vInfo = vecRankMap.get(docIdx);
          const rrfScore =
            (rBm25 ? 1 / (60 + rBm25) : 0) + (vInfo ? 1 / (60 + vInfo.rank) : 0);
          const rec = this.records[docIdx];
          rrfChunks.push({
            ...rec.chunk,
            metadata: {
              ...(rec.chunk.metadata ?? {}),
              ...(vInfo ? { vectorSimilarity: Number(vInfo.sim.toFixed(4)) } : {}),
            },
            score: Number(rrfScore.toFixed(6)),
            rerankScore: Number(Math.min(1, rrfScore * 30).toFixed(4)),
          });
        }
        rrfChunks.sort((a, b) => b.score - a.score);
        return {
          query: queryText,
          chunks: rrfChunks.slice(0, limit),
          totalChunksSearched: this.records.length,
          latencyMs: Date.now() - startedAt,
          mode: 'hybrid',
          embeddingModel: this.embeddingConfig.model,
        };
      }
    }

    return this.query(trimmedQuery, limit);
  }

  listChunks(limit = 50, offset = 0): RagChunk[] {
    const safeOffset = Math.max(0, Math.floor(offset));
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    return this.records.slice(safeOffset, safeOffset + safeLimit).map((r) => ({
      ...r.chunk,
      metadata: r.chunk.metadata ? { ...r.chunk.metadata } : undefined,
    }));
  }

  sleep(): RagStatus {
    this.records = [];
    this.invertedIndex.clear();
    this.docFreq.clear();
    this.embeddingConfig = undefined;
    this.avgDocLen = 0;
    this.documentsCount = 0;
    this.memoryMb = 0;
    this.lastIndexedAt = undefined;
    this.state = 'dormant';
    return this.getStatus();
  }
}

/**
 * Reusable local BM25 + CJK bigram + trigram reranker shared by Wave 2 document search.
 * Purely local (zero outbound embedding calls) and does not raise workspace scanner limits.
 */
export function scoreDocumentCandidates<T extends { text: string }>(
  queryText: string,
  candidates: T[],
  topK = 8,
): Array<{ item: T; score: number }> {
  const q = queryText.trim();
  if (!q || candidates.length === 0) return [];

  const qTokens = tokenizeText(q);
  const qTrigrams = buildTrigrams(q);
  const qLower = q.toLowerCase();
  const n = candidates.length;

  const parsed = candidates.map((item) => {
    const tokens = tokenizeText(item.text);
    const tf = new Map<string, number>();
    for (const tok of tokens) {
      tf.set(tok, (tf.get(tok) ?? 0) + 1);
    }
    return {
      item,
      tf,
      len: Math.max(1, tokens.length),
      lower: item.text.toLowerCase(),
      trigrams: buildTrigrams(item.text.slice(0, 4000)),
    };
  });

  const df = new Map<string, number>();
  let totalLen = 0;
  for (const doc of parsed) {
    totalLen += doc.len;
    for (const term of doc.tf.keys()) {
      df.set(term, (df.get(term) ?? 0) + 1);
    }
  }
  const avgLen = Math.max(1, totalLen / n);
  const k1 = 1.5;
  const b = 0.75;

  const scored: Array<{ item: T; score: number }> = [];
  for (const doc of parsed) {
    let bm25 = 0;
    for (const qt of qTokens) {
      const freq = doc.tf.get(qt) ?? 0;
      if (freq === 0) continue;
      const docFreq = df.get(qt) ?? 0;
      const idf = Math.log(1 + (n - docFreq + 0.5) / (docFreq + 0.5));
      bm25 += idf * ((freq * (k1 + 1)) / (freq + k1 * (1 - b + b * (doc.len / avgLen))));
    }

    let triOverlap = 0;
    if (qTrigrams.size > 0) {
      for (const tg of qTrigrams) {
        if (doc.trigrams.has(tg)) triOverlap += 1;
      }
    }
    const triScore = qTrigrams.size > 0 ? triOverlap / qTrigrams.size : 0;
    const exactBonus = doc.lower.includes(qLower) ? 4.0 : 0;
    const total = bm25 + triScore * 2.0 + exactBonus;
    if (total > 0) {
      scored.push({ item: doc.item, score: Number(total.toFixed(4)) });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, Math.max(1, Math.min(50, topK)));
}
