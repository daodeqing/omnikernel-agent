import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { McpClientManager } from './mcp-client.js';
import { scoreDocumentCandidates } from './local-rag.js';
import type { OmniDatabase } from '../storage/database.js';
import {
  DEFAULT_MAX_READ_BYTES,
  type MagicFormatDetection,
  type ObjectStore,
  ObjectStoreError,
} from '../storage/object-store.js';
import type {
  BlobRecord,
  CitationRecord,
  DocumentChunkRecord,
  DocumentLocatorType,
  DocumentParserConfig,
  DocumentParserMode,
  DocumentRecord,
  DocumentStatus,
  DocumentVersionRecord,
  ResolvedCitationView,
  StreamEventType,
} from '../types.js';

const PARSER_CONFIG_KV_KEY = 'document_parser_config';
const STREAM_TEXT_PARSER_VERSION = 'stream-utf8-v1';
const LARGE_TEXT_STREAM_THRESHOLD_BYTES = 2 * 1024 * 1024; // > 2 MiB uses lightweight offset checkpoints + streaming scan
const DEFAULT_MAX_PAGES = 1000;
const DEFAULT_MAX_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;
const DEFAULT_PARSER_TIMEOUT_MS = 30_000;
const MAX_PARSER_STDOUT_BYTES = 8 * 1024 * 1024;

export interface ParsedSegment {
  locatorType?: DocumentLocatorType;
  locatorLabel?: string;
  pageNumber?: number | null;
  heading?: string | null;
  slideNumber?: number | null;
  sheetName?: string | null;
  cellRange?: string | null;
  startLine?: number | null;
  endLine?: number | null;
  startOffset?: number;
  endOffset?: number;
  content: string;
  ocrUsed?: boolean;
  emptyPage?: boolean;
}

export interface ExternalParserPayload {
  parserName?: string;
  parserVersion?: string;
  status?: 'ready' | 'partial' | 'encrypted' | 'corrupted' | 'unsupported';
  statusDetail?: string;
  pageCount?: number;
  warnings?: string[];
  segments?: ParsedSegment[];
  text?: string;
}

export interface DocumentSearchHit {
  citationId: string;
  documentId: string;
  documentName: string;
  versionId: string;
  chunkId: string | null;
  locatorType: DocumentLocatorType;
  locatorLabel: string;
  excerpt: string;
  excerptHash: string;
  parserVersion: string;
  score: number;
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
}

function sha256Hex(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function sha256File(filePath: string): string {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(64 * 1024);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

/**
 * Inspects PDF head/tail for encryption dictionary and structural EOF integrity without loading full file.
 */
function inspectPdfIntegrity(filePath: string, totalSize: number): {
  ok: boolean;
  status?: 'encrypted' | 'corrupted';
  detail?: string;
} {
  const fd = fs.openSync(filePath, 'r');
  try {
    const headLen = Math.min(totalSize, 64 * 1024);
    const tailLen = Math.min(totalSize, 64 * 1024);
    const head = Buffer.alloc(headLen);
    const tail = Buffer.alloc(tailLen);
    fs.readSync(fd, head, 0, headLen, 0);
    fs.readSync(fd, tail, 0, tailLen, Math.max(0, totalSize - tailLen));
    const headStr = head.toString('latin1');
    const tailStr = tail.toString('latin1');

    if (!headStr.startsWith('%PDF-')) {
      return { ok: false, status: 'corrupted', detail: 'Missing %PDF- header signature' };
    }
    if (/\/Encrypt\b/.test(headStr) || /\/Encrypt\b/.test(tailStr)) {
      return { ok: false, status: 'encrypted', detail: 'Password-protected or encrypted PDF detected (/Encrypt)' };
    }
    if (!tailStr.includes('%%EOF') && !headStr.includes('%%EOF')) {
      return { ok: false, status: 'corrupted', detail: 'Truncated or corrupted PDF (missing %%EOF trailer)' };
    }
    return { ok: true };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Inspects ZIP central directory for zip-bomb uncompressed byte ceiling and corruption.
 */
function inspectZipSafety(
  filePath: string,
  totalSize: number,
  maxUncompressedBytes: number,
): { ok: boolean; status?: 'corrupted' | 'encrypted'; detail?: string } {
  const fd = fs.openSync(filePath, 'r');
  try {
    const tailLen = Math.min(totalSize, 65558);
    const tail = Buffer.alloc(tailLen);
    fs.readSync(fd, tail, 0, tailLen, Math.max(0, totalSize - tailLen));

    // Locate End of Central Directory (PK\x05\x06)
    let eocdPos = -1;
    for (let i = tailLen - 22; i >= 0; i -= 1) {
      if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 0x05 && tail[i + 3] === 0x06) {
        eocdPos = i;
        break;
      }
    }
    if (eocdPos < 0) {
      return { ok: false, status: 'corrupted', detail: 'Corrupted OOXML/ZIP archive: missing EOCD record' };
    }
    const cdSize = tail.readUInt32LE(eocdPos + 12);
    const cdOffset = tail.readUInt32LE(eocdPos + 16);
    if (cdOffset + cdSize > totalSize || cdSize > 16 * 1024 * 1024) {
      return { ok: false, status: 'corrupted', detail: 'Corrupted OOXML/ZIP central directory bounds' };
    }

    const cdBuf = Buffer.alloc(cdSize);
    fs.readSync(fd, cdBuf, 0, cdSize, cdOffset);
    let pos = 0;
    let totalUncompressed = 0;
    while (pos + 46 <= cdBuf.length) {
      if (
        cdBuf[pos] !== 0x50 ||
        cdBuf[pos + 1] !== 0x4b ||
        cdBuf[pos + 2] !== 0x01 ||
        cdBuf[pos + 3] !== 0x02
      ) {
        return { ok: false, status: 'corrupted', detail: 'Invalid ZIP central directory entry header' };
      }
      const flags = cdBuf.readUInt16LE(pos + 8);
      if ((flags & 0x0001) !== 0) {
        return { ok: false, status: 'encrypted', detail: 'Encrypted ZIP/OOXML entry detected' };
      }
      const uncompressedSize = cdBuf.readUInt32LE(pos + 24);
      totalUncompressed += uncompressedSize;
      if (totalUncompressed > maxUncompressedBytes) {
        return {
          ok: false,
          status: 'corrupted',
          detail: `Uncompressed archive size (${totalUncompressed} B) exceeds safety limit (${maxUncompressedBytes} B)`,
        };
      }
      const nameLen = cdBuf.readUInt16LE(pos + 28);
      const extraLen = cdBuf.readUInt16LE(pos + 30);
      const commentLen = cdBuf.readUInt16LE(pos + 32);
      pos += 46 + nameLen + extraLen + commentLen;
    }
    return { ok: true };
  } finally {
    fs.closeSync(fd);
  }
}

export function formatUntrustedDocumentBlock(meta: {
  documentId: string;
  versionId: string;
  displayName: string;
  locatorLabel: string;
  citationId?: string;
  content: string;
}): string {
  const attrs = [
    `doc="${meta.documentId}"`,
    `version="${meta.versionId}"`,
    `name="${meta.displayName.replace(/"/g, "'")}"`,
    `locator="${meta.locatorLabel.replace(/"/g, "'")}"`,
    ...(meta.citationId ? [`citation="${meta.citationId}"`] : []),
  ].join(' ');
  return `<untrusted_document_material ${attrs}>\n${meta.content}\n</untrusted_document_material>`;
}

export class DocumentService {
  private readonly db: OmniDatabase;
  private readonly objectStore: ObjectStore;
  private readonly mcpClient?: McpClientManager;
  private readonly emitEvent?: (
    sessionId: string,
    type: StreamEventType,
    payload: Record<string, unknown>,
  ) => void;
  private readonly searchCache = new Map<string, { ts: number; hits: DocumentSearchHit[] }>();
  private onDocumentDeleted?: (spaceId: string, documentId: string) => void;

  setOnDocumentDeleted(cb: (spaceId: string, documentId: string) => void): void {
    this.onDocumentDeleted = cb;
  }

  constructor(deps: {
    db: OmniDatabase;
    objectStore: ObjectStore;
    mcpClient?: McpClientManager;
    emitEvent?: (
      sessionId: string,
      type: StreamEventType,
      payload: Record<string, unknown>,
    ) => void;
  }) {
    this.db = deps.db;
    this.objectStore = deps.objectStore;
    this.mcpClient = deps.mcpClient;
    this.emitEvent = deps.emitEvent;
  }

  getParserConfig(): DocumentParserConfig {
    const stored = this.db.getSetting<Partial<DocumentParserConfig>>(PARSER_CONFIG_KV_KEY, {});
    const mode =
      stored.mode === 'local_mcp' || stored.mode === 'local_cli' ? stored.mode : 'none';
    return {
      mode,
      ...(stored.mcpServerId ? { mcpServerId: stored.mcpServerId } : {}),
      ...(stored.mcpToolName ? { mcpToolName: stored.mcpToolName } : {}),
      ...(stored.cliCommand ? { cliCommand: stored.cliCommand } : {}),
      ...(Array.isArray(stored.cliArgs) ? { cliArgs: stored.cliArgs.map(String) } : {}),
      ...(stored.pinnedVersion ? { pinnedVersion: stored.pinnedVersion } : {}),
      ...(stored.pinnedSha256 ? { pinnedSha256: stored.pinnedSha256 } : {}),
      conversionMode: 'local',
      maxPages: stored.maxPages ?? DEFAULT_MAX_PAGES,
      maxUncompressedBytes: stored.maxUncompressedBytes ?? DEFAULT_MAX_UNCOMPRESSED_BYTES,
      timeoutMs: stored.timeoutMs ?? DEFAULT_PARSER_TIMEOUT_MS,
    };
  }

  saveParserConfig(patch: Partial<DocumentParserConfig>): DocumentParserConfig {
    const mode =
      patch.mode === 'local_mcp' || patch.mode === 'local_cli' ? patch.mode : 'none';
    const next: DocumentParserConfig = {
      mode,
      ...(patch.mcpServerId ? { mcpServerId: patch.mcpServerId.trim() } : {}),
      ...(patch.mcpToolName ? { mcpToolName: patch.mcpToolName.trim() } : {}),
      ...(patch.cliCommand ? { cliCommand: patch.cliCommand.trim() } : {}),
      ...(Array.isArray(patch.cliArgs) ? { cliArgs: patch.cliArgs.map(String) } : {}),
      ...(patch.pinnedVersion ? { pinnedVersion: patch.pinnedVersion.trim() } : {}),
      ...(patch.pinnedSha256 ? { pinnedSha256: patch.pinnedSha256.trim().toLowerCase() } : {}),
      conversionMode: 'local',
      maxPages:
        typeof patch.maxPages === 'number' && patch.maxPages > 0
          ? Math.min(2000, Math.floor(patch.maxPages))
          : DEFAULT_MAX_PAGES,
      maxUncompressedBytes:
        typeof patch.maxUncompressedBytes === 'number' && patch.maxUncompressedBytes > 0
          ? Math.min(256 * 1024 * 1024, Math.floor(patch.maxUncompressedBytes))
          : DEFAULT_MAX_UNCOMPRESSED_BYTES,
      timeoutMs:
        typeof patch.timeoutMs === 'number' && patch.timeoutMs > 0
          ? Math.min(120_000, Math.floor(patch.timeoutMs))
          : DEFAULT_PARSER_TIMEOUT_MS,
    };
    this.db.setSetting(PARSER_CONFIG_KV_KEY, next);
    return next;
  }

  private invalidateDocumentCache(documentId: string): void {
    for (const key of this.searchCache.keys()) {
      if (key.includes(documentId)) {
        this.searchCache.delete(key);
      }
    }
  }

  private assertDocumentInSpace(documentId: string, spaceId: string): DocumentRecord {
    const doc = this.db.getDocument(documentId);
    if (!doc) {
      throw new ObjectStoreError(404, 'DOCUMENT_NOT_FOUND', `Document not found: ${documentId}`);
    }
    if (doc.space_id !== spaceId) {
      throw new ObjectStoreError(
        403,
        'CROSS_SPACE_FORBIDDEN',
        `Document ${documentId} belongs to another space`,
      );
    }
    return doc;
  }

  /**
   * Parses and indexes an uploaded immutable blob into a new immutable DocumentVersion,
   * then atomically switches `documents.active_version_id`.
   */
  async ingestBlobVersion(input: {
    document: DocumentRecord;
    blob: BlobRecord;
    magic: MagicFormatDetection;
  }): Promise<{ document: DocumentRecord; version: DocumentVersionRecord }> {
    const { document, blob, magic } = input;
    const blobPath = this.objectStore.resolveBlobPath(blob);
    const parserCfg = this.getParserConfig();
    const versionId = `ver_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;

    const finalizeStatus = (
      parserName: string,
      parserVersion: string,
      parserMode: DocumentParserMode,
      status: DocumentStatus,
      statusDetail: string | null,
      stats?: { pageCount?: number | null; charCount?: number; chunkCount?: number; warnings?: string[] },
    ) => {
      const version = this.db.createDocumentVersion({
        versionId,
        documentId: document.document_id,
        spaceId: document.space_id,
        blobId: blob.blob_id,
        parserName,
        parserVersion,
        parserMode,
        status,
        statusDetail,
      });
      const finalized = this.db.finalizeDocumentVersionAtomically({
        documentId: document.document_id,
        versionId: version.version_id,
        status,
        statusDetail,
        pageCount: stats?.pageCount ?? null,
        charCount: stats?.charCount ?? 0,
        chunkCount: stats?.chunkCount ?? 0,
        warnings: stats?.warnings,
      });
      this.invalidateDocumentCache(document.document_id);
      if (document.session_id) {
        this.emitEvent?.(document.session_id, 'document.updated', {
          document: finalized.document,
          version: finalized.version,
        });
      }
      return finalized;
    };

    // 1. Pre-flight encrypted / corrupted / unsupported checks
    if (magic.format === 'encrypted_ole') {
      return finalizeStatus(
        'preflight-magic',
        '1',
        'none',
        'encrypted',
        magic.detail || 'Password-protected Office container detected',
      );
    }
    if (magic.format === 'corrupted_zip') {
      return finalizeStatus(
        'preflight-magic',
        '1',
        'none',
        'corrupted',
        magic.detail || 'Corrupted OOXML/ZIP archive detected',
      );
    }
    if (magic.format === 'binary') {
      return finalizeStatus(
        'preflight-magic',
        '1',
        'none',
        'unsupported',
        magic.detail || 'Unsupported binary format',
      );
    }
    if (magic.format === 'image') {
      return finalizeStatus(
        'image-meta',
        '1',
        'none',
        'ready',
        'Image stored as immutable attachment (visual inspection supported)',
      );
    }

    // 2. Native streaming UTF-8 text ingestion (zero full-file RAM buffering!)
    if (magic.format === 'text') {
      const version = this.db.createDocumentVersion({
        versionId,
        documentId: document.document_id,
        spaceId: document.space_id,
        blobId: blob.blob_id,
        parserName: 'stream-utf8',
        parserVersion: STREAM_TEXT_PARSER_VERSION,
        parserMode: 'stream_text',
        status: 'parsing',
      });
      const stats = await this.indexUtf8TextStreaming({
        blobPath,
        totalBytes: blob.byte_size,
        documentId: document.document_id,
        versionId: version.version_id,
        spaceId: document.space_id,
      });
      const finalized = this.db.finalizeDocumentVersionAtomically({
        documentId: document.document_id,
        versionId: version.version_id,
        status: 'ready',
        statusDetail:
          blob.byte_size > LARGE_TEXT_STREAM_THRESHOLD_BYTES
            ? `Streaming UTF-8 indexed (${stats.totalLines} lines, ${stats.chunkCount} offset checkpoints)`
            : `UTF-8 indexed (${stats.totalLines} lines, ${stats.chunkCount} chunks)`,
        charCount: stats.charCount,
        chunkCount: stats.chunkCount,
      });
      this.invalidateDocumentCache(document.document_id);
      if (document.session_id) {
        this.emitEvent?.(document.session_id, 'document.updated', {
          document: finalized.document,
          version: finalized.version,
        });
      }
      return finalized;
    }

    // 3. PDF / DOCX / PPTX / XLSX container integrity & safety validation
    if (magic.format === 'pdf') {
      const pdfCheck = inspectPdfIntegrity(blobPath, blob.byte_size);
      if (!pdfCheck.ok) {
        return finalizeStatus(
          'preflight-pdf',
          '1',
          'none',
          pdfCheck.status || 'corrupted',
          pdfCheck.detail || 'PDF integrity check failed',
        );
      }
    } else if (magic.format === 'docx' || magic.format === 'pptx' || magic.format === 'xlsx') {
      const zipCheck = inspectZipSafety(
        blobPath,
        blob.byte_size,
        parserCfg.maxUncompressedBytes ?? DEFAULT_MAX_UNCOMPRESSED_BYTES,
      );
      if (!zipCheck.ok) {
        return finalizeStatus(
          'preflight-ooxml',
          '1',
          'none',
          zipCheck.status || 'corrupted',
          zipCheck.detail || 'OOXML integrity check failed',
        );
      }
    }

    // 4. Explicit local PDF/Office parser dispatch (NEVER remote fallback, NEVER fake success!)
    if (parserCfg.mode === 'none') {
      return finalizeStatus(
        'none',
        '0',
        'none',
        'parser_missing',
        `No local ${magic.format.toUpperCase()} parser configured (configure local Docling MCP or pinned local CLI parser with DOCLING_MCP_CONVERSION_MODE=local)`,
      );
    }

    try {
      const parsed = await this.invokeLocalParser(parserCfg, blobPath, magic.format);
      const effectiveParserName = parsed.parserName || parserCfg.mode;
      const effectiveParserVersion = parsed.parserVersion || parserCfg.pinnedVersion || '1';
      const parserMode: DocumentParserMode =
        parserCfg.mode === 'local_mcp' ? 'local_mcp' : 'local_cli';

      if (
        parsed.status === 'encrypted' ||
        parsed.status === 'corrupted' ||
        parsed.status === 'unsupported'
      ) {
        return finalizeStatus(
          effectiveParserName,
          effectiveParserVersion,
          parserMode,
          parsed.status,
          parsed.statusDetail || `Local parser reported ${parsed.status}`,
          { warnings: parsed.warnings },
        );
      }

      const maxPages = parserCfg.maxPages ?? DEFAULT_MAX_PAGES;
      if (typeof parsed.pageCount === 'number' && parsed.pageCount > maxPages) {
        return finalizeStatus(
          effectiveParserName,
          effectiveParserVersion,
          parserMode,
          'unsupported',
          `Document page count (${parsed.pageCount}) exceeds safety limit (${maxPages})`,
        );
      }

      const version = this.db.createDocumentVersion({
        versionId,
        documentId: document.document_id,
        spaceId: document.space_id,
        blobId: blob.blob_id,
        parserName: effectiveParserName,
        parserVersion: effectiveParserVersion,
        parserMode,
        status: 'parsing',
      });

      const warnings: string[] = [...(parsed.warnings ?? [])];
      const rawSegments: ParsedSegment[] =
        Array.isArray(parsed.segments) && parsed.segments.length > 0
          ? parsed.segments
          : parsed.text?.trim()
            ? [{ locatorType: 'file', locatorLabel: document.display_name, content: parsed.text }]
            : [];

      const batch: Parameters<OmniDatabase['insertDocumentChunksBatch']>[0] = [];
      let totalChars = 0;
      let emptyPagesCount = 0;
      let offsetCursor = 0;

      for (let i = 0; i < rawSegments.length; i += 1) {
        const seg = rawSegments[i];
        const text = (seg.content ?? '').trim();
        if (seg.emptyPage || !text) {
          emptyPagesCount += 1;
          if (seg.pageNumber) {
            warnings.push(`Page ${seg.pageNumber} had no extractable text`);
          }
          continue;
        }
        // Derive finest verifiable locator; NEVER fabricate page numbers or cell ranges
        let locatorType: DocumentLocatorType = seg.locatorType ?? 'excerpt';
        let locatorLabel = seg.locatorLabel?.trim() || '';
        if (!seg.locatorType) {
          if (typeof seg.pageNumber === 'number') locatorType = 'pdf_page';
          else if (typeof seg.slideNumber === 'number') locatorType = 'pptx_slide';
          else if (seg.sheetName && seg.cellRange) locatorType = 'xlsx_range';
          else if (seg.heading) locatorType = 'docx_heading';
          else if (typeof seg.startLine === 'number') locatorType = 'line_range';
          else locatorType = 'excerpt';
        }
        if (!locatorLabel) {
          if (locatorType === 'pdf_page' && seg.pageNumber) {
            locatorLabel = `Page ${seg.pageNumber}${seg.ocrUsed ? ' (OCR)' : ''}`;
          } else if (locatorType === 'pptx_slide' && seg.slideNumber) {
            locatorLabel = `Slide ${seg.slideNumber}`;
          } else if (locatorType === 'xlsx_range' && seg.sheetName) {
            locatorLabel = seg.cellRange ? `${seg.sheetName}!${seg.cellRange}` : seg.sheetName;
          } else if (locatorType === 'docx_heading' && seg.heading) {
            locatorLabel = seg.heading;
          } else if (locatorType === 'line_range' && seg.startLine) {
            locatorLabel = `L${seg.startLine}-${seg.endLine ?? seg.startLine}`;
          } else {
            locatorLabel = `Excerpt #${i + 1}`;
          }
        }

        const startOff = seg.startOffset ?? offsetCursor;
        const endOff = seg.endOffset ?? startOff + Buffer.byteLength(text, 'utf8');
        offsetCursor = endOff + 1;
        totalChars += text.length;

        batch.push({
          chunkId: `chk_${version.version_id}_${i}`,
          versionId: version.version_id,
          documentId: document.document_id,
          spaceId: document.space_id,
          chunkIndex: batch.length,
          locatorType,
          locatorLabel,
          pageNumber: seg.pageNumber ?? null,
          heading: seg.heading ?? null,
          slideNumber: seg.slideNumber ?? null,
          sheetName: seg.sheetName ?? null,
          cellRange: seg.cellRange ?? null,
          startLine: seg.startLine ?? null,
          endLine: seg.endLine ?? null,
          startOffset: startOff,
          endOffset: endOff,
          excerptHash: sha256Hex(text),
          content: text,
          ocrUsed: Boolean(seg.ocrUsed),
        });
      }

      if (batch.length > 0) {
        this.db.insertDocumentChunksBatch(batch);
      }

      const finalStatus: DocumentStatus =
        batch.length === 0
          ? 'partial'
          : parsed.status === 'partial' || emptyPagesCount > 0 || warnings.length > 0
            ? 'partial'
            : 'ready';
      const detail =
        parsed.statusDetail ||
        (finalStatus === 'partial'
          ? `Partially extracted (${batch.length} segments, ${warnings.length} warning(s))`
          : `Parsed ${batch.length} structured segment(s) via ${effectiveParserName}`);

      const finalized = this.db.finalizeDocumentVersionAtomically({
        documentId: document.document_id,
        versionId: version.version_id,
        status: finalStatus,
        statusDetail: detail,
        pageCount: parsed.pageCount ?? null,
        charCount: totalChars,
        chunkCount: batch.length,
        warnings,
      });
      this.invalidateDocumentCache(document.document_id);
      if (document.session_id) {
        this.emitEvent?.(document.session_id, 'document.updated', {
          document: finalized.document,
          version: finalized.version,
        });
      }
      return finalized;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const failureStatus: DocumentStatus = /SHA-256|not configured|unavailable|ENOENT|not found/i.test(msg)
        ? 'parser_missing'
        : 'corrupted';
      return finalizeStatus(
        parserCfg.mode,
        parserCfg.pinnedVersion || '0',
        parserCfg.mode === 'local_mcp' ? 'local_mcp' : 'local_cli',
        failureStatus,
        `Local parser error: ${msg}`,
      );
    }
  }

  private async invokeLocalParser(
    cfg: DocumentParserConfig,
    blobPath: string,
    format: string,
  ): Promise<ExternalParserPayload> {
    if (cfg.mode === 'local_mcp') {
      if (!this.mcpClient || !cfg.mcpServerId) {
        throw new Error('Local MCP parser server is not configured or unavailable');
      }
      const toolName = cfg.mcpToolName || 'convert_document';
      const rpcRes = await this.mcpClient.callTool(cfg.mcpServerId, toolName, {
        filePath: blobPath,
        format,
        conversionMode: 'local',
        disableMacros: true,
        disableExternalResources: true,
        maxPages: cfg.maxPages ?? DEFAULT_MAX_PAGES,
      });
      const textParts = Array.isArray(rpcRes.content)
        ? (rpcRes.content as Array<{ text?: string }>)
            .map((c) => (typeof c.text === 'string' ? c.text : ''))
            .filter(Boolean)
            .join('\n')
        : JSON.stringify(rpcRes);
      return JSON.parse(textParts) as ExternalParserPayload;
    }

    if (cfg.mode === 'local_cli') {
      if (!cfg.cliCommand) {
        throw new Error('Local CLI parser command is missing');
      }
      // Verify pinned SHA-256 against script (first arg if running via node/python) or binary command
      if (cfg.pinnedSha256) {
        const targetToHash =
          cfg.cliArgs && cfg.cliArgs.length > 0 && fs.existsSync(cfg.cliArgs[0])
            ? cfg.cliArgs[0]
            : cfg.cliCommand;
        if (!fs.existsSync(targetToHash)) {
          throw new Error(`Pinned parser executable/script not found: ${targetToHash}`);
        }
        const actualHash = sha256File(targetToHash);
        if (actualHash !== cfg.pinnedSha256.toLowerCase()) {
          throw new Error(
            `Local parser SHA-256 mismatch: expected ${cfg.pinnedSha256}, got ${actualHash}`,
          );
        }
      }

      const args = [...(cfg.cliArgs ?? []), '--file', blobPath, '--format', format, '--mode', 'local'];
      const timeoutMs = cfg.timeoutMs ?? DEFAULT_PARSER_TIMEOUT_MS;

      return await new Promise<ExternalParserPayload>((resolve, reject) => {
        let stdout = '';
        let stderr = '';
        let overflow = false;
        const child = spawn(cfg.cliCommand!, args, {
          shell: false,
          windowsHide: true,
          env: {
            ...process.env,
            DOCLING_MCP_CONVERSION_MODE: 'local',
            OMNIKERNEL_PARSER_LOCAL_ONLY: '1',
            OMNIKERNEL_DISABLE_EXTERNAL_RESOURCES: '1',
          },
        });
        const timer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
          reject(new Error(`Local parser timed out after ${timeoutMs}ms`));
        }, timeoutMs);

        child.stdout.on('data', (chunk) => {
          const text = chunk.toString('utf8');
          if (stdout.length + text.length > MAX_PARSER_STDOUT_BYTES) {
            overflow = true;
            try {
              child.kill('SIGKILL');
            } catch {
              // ignore
            }
            return;
          }
          stdout += text;
        });
        child.stderr.on('data', (chunk) => {
          if (stderr.length < 4096) stderr += chunk.toString('utf8');
        });
        child.once('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
        child.once('close', (code) => {
          clearTimeout(timer);
          if (overflow) {
            reject(new Error('Local parser output exceeded max byte limit'));
            return;
          }
          if (code !== 0) {
            reject(new Error(`Local parser exited with code ${code}: ${stderr.trim()}`));
            return;
          }
          try {
            resolve(JSON.parse(stdout.trim()) as ExternalParserPayload);
          } catch (err) {
            reject(
              new Error(
                `Local parser returned invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
              ),
            );
          }
        });
      });
    }

    throw new Error('Unsupported parser mode');
  }

  /**
   * Streams UTF-8 text from disk in 64 KiB slices using StringDecoder (preserves multi-byte Chinese across chunk boundaries).
   * - Files <= 2 MiB: full chunked content in SQLite for fast BM25 + trigram ranking.
   * - Files > 2 MiB (e.g., 8 MiB / 64 MiB): compact checkpoint index in SQLite + streaming disk search on demand (bounded RSS!).
   */
  private async indexUtf8TextStreaming(input: {
    blobPath: string;
    totalBytes: number;
    documentId: string;
    versionId: string;
    spaceId: string;
  }): Promise<{ totalLines: number; charCount: number; chunkCount: number }> {
    const isLarge = input.totalBytes > LARGE_TEXT_STREAM_THRESHOLD_BYTES;
    const decoder = new StringDecoder('utf8');
    let carry = '';
    let lineNo = 0;
    let byteCursor = 0;
    let charCount = 0;
    let chunkIndex = 0;

    let accLines: string[] = [];
    let accChars = 0;
    let accStartLine = 1;
    let accStartOffset = 0;
    let accEndOffset = 0;

    const pendingBatch: Parameters<OmniDatabase['insertDocumentChunksBatch']>[0] = [];
    const flushDbBatch = () => {
      if (pendingBatch.length > 0) {
        this.db.insertDocumentChunksBatch(pendingBatch.splice(0, pendingBatch.length));
      }
    };

    const flushChunk = (endLine: number) => {
      if (accLines.length === 0) return;
      const joined = accLines.join('\n');
      const storedContent = isLarge ? joined.slice(0, 240) : joined;
      pendingBatch.push({
        chunkId: `chk_${input.versionId}_${chunkIndex}`,
        versionId: input.versionId,
        documentId: input.documentId,
        spaceId: input.spaceId,
        chunkIndex,
        locatorType: 'line_range',
        locatorLabel: `L${accStartLine}-${endLine}`,
        startLine: accStartLine,
        endLine,
        startOffset: accStartOffset,
        endOffset: accEndOffset,
        excerptHash: sha256Hex(storedContent),
        content: storedContent,
      });
      chunkIndex += 1;
      if (pendingBatch.length >= 100) {
        flushDbBatch();
      }
      accLines = [];
      accChars = 0;
    };

    const maxLinesPerChunk = isLarge ? 500 : 40;
    const maxCharsPerChunk = isLarge ? 128 * 1024 : 1800;

    const handleLine = (rawLine: string, byteLen: number) => {
      lineNo += 1;
      const clean = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
      charCount += clean.length + 1;
      if (accLines.length === 0) {
        accStartLine = lineNo;
        accStartOffset = byteCursor;
      }
      byteCursor += byteLen;
      accEndOffset = byteCursor;

      if (!isLarge || accLines.length < 4) {
        accLines.push(clean);
      } else {
        // Keep memory tiny on 64 MiB files: track counts without retaining full 128 KiB line array
        accLines.push('');
      }
      accChars += clean.length + 1;

      if (accLines.length >= maxLinesPerChunk || accChars >= maxCharsPerChunk) {
        flushChunk(lineNo);
      }
    };

    await new Promise<void>((resolve, reject) => {
      const rs = fs.createReadStream(input.blobPath, { highWaterMark: 64 * 1024 });
      rs.on('data', (chunk) => {
        const decoded = decoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        const combined = carry + decoded;
        const parts = combined.split('\n');
        carry = parts.pop() ?? '';
        for (const p of parts) {
          handleLine(p, Buffer.byteLength(p, 'utf8') + 1);
        }
      });
      rs.on('error', reject);
      rs.on('end', () => {
        const rem = carry + decoder.end();
        if (rem.length > 0 || lineNo === 0) {
          handleLine(rem, Buffer.byteLength(rem, 'utf8'));
        }
        resolve();
      });
    });

    flushChunk(lineNo);
    flushDbBatch();

    return { totalLines: lineNo, charCount, chunkCount: chunkIndex };
  }

  /**
   * Streams directly over a large UTF-8 text blob to find exact matches at any offset
   * (including cross-chunk Chinese text, > 12,000 UTF-16 code units, and the very end of a 64 MiB file).
   */
  private async streamSearchLargeTextBlob(input: {
    blob: BlobRecord;
    document: DocumentRecord;
    version: DocumentVersionRecord;
    query: string;
    limit: number;
    sessionId?: string | null;
  }): Promise<DocumentSearchHit[]> {
    const absPath = this.objectStore.resolveBlobPath(input.blob);
    const qLower = input.query.trim().toLowerCase();
    if (!qLower || !fs.existsSync(absPath)) return [];

    const decoder = new StringDecoder('utf8');
    let carry = '';
    let lineNo = 0;
    let byteCursor = 0;
    const hits: DocumentSearchHit[] = [];

    const checkLine = (rawLine: string, byteLen: number) => {
      lineNo += 1;
      const lineStartOffset = byteCursor;
      byteCursor += byteLen;
      if (hits.length >= input.limit) return;
      const clean = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
      const idx = clean.toLowerCase().indexOf(qLower);
      if (idx === -1) return;

      const sliceStart = Math.max(0, idx - 120);
      const sliceEnd = Math.min(clean.length, idx + qLower.length + 180);
      const excerpt = clean.slice(sliceStart, sliceEnd);
      const excerptHash = sha256Hex(excerpt);
      const locatorLabel = `L${lineNo}-${lineNo} (byte ${lineStartOffset})`;
      const citation = this.db.createCitation({
        spaceId: input.document.space_id,
        sessionId: input.sessionId ?? null,
        documentId: input.document.document_id,
        versionId: input.version.version_id,
        locatorType: 'line_range',
        locatorLabel,
        excerpt,
        excerptHash,
        parserVersion: input.version.parser_version,
      });

      hits.push({
        citationId: citation.citation_id,
        documentId: input.document.document_id,
        documentName: input.document.display_name,
        versionId: input.version.version_id,
        chunkId: null,
        locatorType: 'line_range',
        locatorLabel,
        excerpt,
        excerptHash,
        parserVersion: input.version.parser_version,
        score: 10,
        startLine: lineNo,
        endLine: lineNo,
        startOffset: lineStartOffset,
        endOffset: byteCursor,
      });
    };

    await new Promise<void>((resolve, reject) => {
      const rs = fs.createReadStream(absPath, { highWaterMark: 256 * 1024 });
      rs.on('data', (chunk) => {
        const decoded = decoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        const combined = carry + decoded;
        const parts = combined.split('\n');
        carry = parts.pop() ?? '';
        for (const p of parts) {
          checkLine(p, Buffer.byteLength(p, 'utf8') + 1);
          if (hits.length >= input.limit) {
            rs.destroy();
            resolve();
            return;
          }
        }
      });
      rs.on('error', (err) => {
        if (hits.length >= input.limit) resolve();
        else reject(err);
      });
      rs.on('end', () => {
        const rem = carry + decoder.end();
        if (rem.length > 0 && hits.length < input.limit) {
          checkLine(rem, Buffer.byteLength(rem, 'utf8'));
        }
        resolve();
      });
    });

    return hits;
  }

  async findInDocuments(input: {
    spaceId: string;
    sessionId?: string | null;
    query: string;
    documentId?: string;
    versionId?: string;
    limit?: number;
  }): Promise<{ query: string; hits: DocumentSearchHit[] }> {
    const q = input.query.trim();
    const limit = Math.max(1, Math.min(20, Math.floor(input.limit ?? 6)));
    if (!q) return { query: q, hits: [] };

    const docs = input.documentId
      ? [this.assertDocumentInSpace(input.documentId, input.spaceId)]
      : this.db.listDocuments(input.spaceId, false);

    const activeDocs = docs.filter((d) => d.status !== 'deleted' && !d.deleted_at);
    const hits: DocumentSearchHit[] = [];

    for (const doc of activeDocs) {
      const targetVersionId = input.versionId || doc.active_version_id;
      if (!targetVersionId) continue;
      const version = this.db.getDocumentVersion(targetVersionId);
      if (!version || version.space_id !== input.spaceId || version.document_id !== doc.document_id) {
        continue;
      }

      const blob = this.db.getBlob(version.blob_id);
      if (
        version.parser_mode === 'stream_text' &&
        blob &&
        blob.byte_size > LARGE_TEXT_STREAM_THRESHOLD_BYTES
      ) {
        const streamHits = await this.streamSearchLargeTextBlob({
          blob,
          document: doc,
          version,
          query: q,
          limit,
          sessionId: input.sessionId,
        });
        hits.push(...streamHits);
        continue;
      }

      const chunks = this.db.listDocumentChunks(version.version_id, 5000);
      if (chunks.length === 0) continue;

      const scored = scoreDocumentCandidates(
        q,
        chunks.map((c) => ({ chunk: c, text: `${c.locator_label} ${c.heading ?? ''} ${c.content}` })),
        limit,
      );

      for (const { item, score } of scored) {
        const ch = item.chunk;
        const excerpt = ch.content.slice(0, 600);
        const citation = this.db.createCitation({
          spaceId: input.spaceId,
          sessionId: input.sessionId ?? null,
          documentId: doc.document_id,
          versionId: version.version_id,
          chunkId: ch.chunk_id,
          locatorType: ch.locator_type,
          locatorLabel: ch.locator_label,
          excerpt,
          excerptHash: ch.excerpt_hash,
          parserVersion: version.parser_version,
        });
        hits.push({
          citationId: citation.citation_id,
          documentId: doc.document_id,
          documentName: doc.display_name,
          versionId: version.version_id,
          chunkId: ch.chunk_id,
          locatorType: ch.locator_type,
          locatorLabel: ch.locator_label,
          excerpt,
          excerptHash: ch.excerpt_hash,
          parserVersion: version.parser_version,
          score,
          pageNumber: ch.page_number,
          heading: ch.heading,
          slideNumber: ch.slide_number,
          sheetName: ch.sheet_name,
          cellRange: ch.cell_range,
          startLine: ch.start_line,
          endLine: ch.end_line,
          startOffset: ch.start_offset,
          endOffset: ch.end_offset,
          ocrUsed: ch.ocr_used === 1,
        });
      }
    }

    hits.sort((a, b) => b.score - a.score);
    return { query: q, hits: hits.slice(0, limit) };
  }

  async readDocumentRange(input: {
    spaceId: string;
    sessionId?: string | null;
    documentId: string;
    versionId?: string;
    chunkId?: string;
    page?: number;
    slide?: number;
    sheet?: string;
    cellRange?: string;
    startLine?: number;
    endLine?: number;
    startByte?: number;
    maxBytes?: number;
  }): Promise<{
    documentId: string;
    documentName: string;
    versionId: string;
    versionState: 'current' | 'historical_version' | 'source_removed';
    status: DocumentStatus;
    locatorType: DocumentLocatorType;
    locatorLabel: string;
    content: string;
    excerptHash: string;
    citationId: string;
    parserVersion: string;
    pageNumber?: number | null;
    heading?: string | null;
    slideNumber?: number | null;
    sheetName?: string | null;
    cellRange?: string | null;
    startLine?: number | null;
    endLine?: number | null;
    startOffset?: number;
    endOffset?: number;
    totalBytes: number;
    hasMore: boolean;
    ocrUsed?: boolean;
  }> {
    const doc = this.assertDocumentInSpace(input.documentId, input.spaceId);
    if (doc.status === 'deleted' || doc.deleted_at) {
      throw new ObjectStoreError(410, 'SOURCE_REMOVED', `Document ${doc.document_id} has been deleted`);
    }

    const versionId = input.versionId || doc.active_version_id;
    if (!versionId) {
      throw new ObjectStoreError(404, 'VERSION_NOT_FOUND', `Document ${doc.document_id} has no parsed version`);
    }
    const version = this.db.getDocumentVersion(versionId);
    if (!version || version.space_id !== input.spaceId || version.document_id !== doc.document_id) {
      throw new ObjectStoreError(404, 'VERSION_NOT_FOUND', `Version ${versionId} not found`);
    }
    const versionState: 'current' | 'historical_version' =
      doc.active_version_id === version.version_id ? 'current' : 'historical_version';

    const maxBytes = Math.max(512, Math.min(64 * 1024, Math.floor(input.maxBytes ?? DEFAULT_MAX_READ_BYTES)));

    // 1. Direct chunkId / structured locator read (PDF page, PPTX slide, XLSX sheet/range, DOCX heading)
    if (input.chunkId || input.page !== undefined || input.slide !== undefined || input.sheet) {
      const chunks = this.db.listDocumentChunks(version.version_id, 5000);
      let matched: DocumentChunkRecord[] = [];
      if (input.chunkId) {
        const ch = chunks.find((c) => c.chunk_id === input.chunkId);
        if (ch) matched = [ch];
      } else if (input.page !== undefined) {
        matched = chunks.filter((c) => c.page_number === input.page);
      } else if (input.slide !== undefined) {
        matched = chunks.filter((c) => c.slide_number === input.slide);
      } else if (input.sheet) {
        const targetSheet = input.sheet.trim().toLowerCase();
        matched = chunks.filter(
          (c) =>
            (c.sheet_name || '').toLowerCase() === targetSheet &&
            (!input.cellRange ||
              (c.cell_range || '').toLowerCase().includes(input.cellRange.trim().toLowerCase())),
        );
      }

      if (matched.length === 0) {
        throw new ObjectStoreError(
          404,
          'LOCATOR_NOT_FOUND',
          `Requested locator not found in document ${doc.document_id} (${version.version_id})`,
        );
      }

      const first = matched[0];
      const joined = matched.map((m) => m.content).join('\n\n').slice(0, maxBytes);
      const excerptHash = sha256Hex(joined);
      const citation = this.db.createCitation({
        spaceId: input.spaceId,
        sessionId: input.sessionId ?? null,
        documentId: doc.document_id,
        versionId: version.version_id,
        chunkId: first.chunk_id,
        locatorType: first.locator_type,
        locatorLabel: first.locator_label,
        excerpt: joined.slice(0, 600),
        excerptHash,
        parserVersion: version.parser_version,
      });

      return {
        documentId: doc.document_id,
        documentName: doc.display_name,
        versionId: version.version_id,
        versionState,
        status: version.status,
        locatorType: first.locator_type,
        locatorLabel: first.locator_label,
        content: joined,
        excerptHash,
        citationId: citation.citation_id,
        parserVersion: version.parser_version,
        pageNumber: first.page_number,
        heading: first.heading,
        slideNumber: first.slide_number,
        sheetName: first.sheet_name,
        cellRange: first.cell_range,
        startLine: first.start_line,
        endLine: first.end_line,
        startOffset: first.start_offset,
        endOffset: first.end_offset,
        totalBytes: doc.byte_size,
        hasMore: matched[matched.length - 1].chunk_index < chunks.length - 1,
        ocrUsed: matched.some((m) => m.ocr_used === 1),
      };
    }

    // 2. Streaming text byte-range or line-range read directly from immutable blob
    const blob = this.db.getBlob(version.blob_id);
    if (version.parser_mode === 'stream_text' && blob) {
      if (typeof input.startByte === 'number') {
        const slice = this.objectStore.readBlobByteRange(blob, {
          startByte: input.startByte,
          maxBytes,
        });
        const locatorLabel = `bytes ${slice.startByte}-${slice.endByte}`;
        const excerptHash = sha256Hex(slice.text);
        const citation = this.db.createCitation({
          spaceId: input.spaceId,
          sessionId: input.sessionId ?? null,
          documentId: doc.document_id,
          versionId: version.version_id,
          locatorType: 'byte_range',
          locatorLabel,
          excerpt: slice.text.slice(0, 600),
          excerptHash,
          parserVersion: version.parser_version,
        });
        return {
          documentId: doc.document_id,
          documentName: doc.display_name,
          versionId: version.version_id,
          versionState,
          status: version.status,
          locatorType: 'byte_range',
          locatorLabel,
          content: slice.text,
          excerptHash,
          citationId: citation.citation_id,
          parserVersion: version.parser_version,
          startOffset: slice.startByte,
          endOffset: slice.endByte,
          totalBytes: slice.totalBytes,
          hasMore: slice.hasMore,
        };
      }

      const range = await this.objectStore.readBlobTextRange(blob, {
        startLine: input.startLine ?? 1,
        endLine: input.endLine,
        maxBytes,
      });
      const locatorLabel = `L${range.startLine}-${range.endLine}`;
      const excerptHash = sha256Hex(range.text);
      const citation = this.db.createCitation({
        spaceId: input.spaceId,
        sessionId: input.sessionId ?? null,
        documentId: doc.document_id,
        versionId: version.version_id,
        locatorType: 'line_range',
        locatorLabel,
        excerpt: range.text.slice(0, 600),
        excerptHash,
        parserVersion: version.parser_version,
      });
      return {
        documentId: doc.document_id,
        documentName: doc.display_name,
        versionId: version.version_id,
        versionState,
        status: version.status,
        locatorType: 'line_range',
        locatorLabel,
        content: range.text,
        excerptHash,
        citationId: citation.citation_id,
        parserVersion: version.parser_version,
        startLine: range.startLine,
        endLine: range.endLine,
        totalBytes: range.totalBytes,
        hasMore: range.endLine < range.totalLines || range.truncated,
      };
    }

    // 3. Default structured chunks read (first N chunks up to maxBytes)
    const chunks = this.db.listDocumentChunks(version.version_id, 200);
    if (chunks.length === 0) {
      throw new ObjectStoreError(
        409,
        'NO_EXTRACTABLE_CONTENT',
        `Document ${doc.document_id} has status '${version.status}': ${version.status_detail || 'no extracted content'}`,
      );
    }
    let out = '';
    const first = chunks[0];
    let lastChunk = first;
    for (const ch of chunks) {
      const piece = `[${ch.locator_label}]\n${ch.content}\n\n`;
      if (out.length + piece.length > maxBytes && out.length > 0) break;
      out += piece;
      lastChunk = ch;
    }
    const trimmed = out.trim();
    const excerptHash = sha256Hex(trimmed);
    const citation = this.db.createCitation({
      spaceId: input.spaceId,
      sessionId: input.sessionId ?? null,
      documentId: doc.document_id,
      versionId: version.version_id,
      chunkId: first.chunk_id,
      locatorType: first.locator_type,
      locatorLabel: first.locator_label,
      excerpt: trimmed.slice(0, 600),
      excerptHash,
      parserVersion: version.parser_version,
    });
    return {
      documentId: doc.document_id,
      documentName: doc.display_name,
      versionId: version.version_id,
      versionState,
      status: version.status,
      locatorType: first.locator_type,
      locatorLabel: first.locator_label,
      content: trimmed,
      excerptHash,
      citationId: citation.citation_id,
      parserVersion: version.parser_version,
      pageNumber: first.page_number,
      heading: first.heading,
      slideNumber: first.slide_number,
      sheetName: first.sheet_name,
      cellRange: first.cell_range,
      totalBytes: doc.byte_size,
      hasMore: lastChunk.chunk_index < chunks.length - 1,
      ocrUsed: first.ocr_used === 1,
    };
  }

  /**
   * Resolves a persisted citation into a live source view, explicitly flagging
   * `current` vs `historical_version` vs `source_removed`.
   */
  async resolveCitation(citationId: string, spaceId: string): Promise<ResolvedCitationView> {
    const citation = this.db.getCitation(citationId);
    if (!citation) {
      throw new ObjectStoreError(404, 'CITATION_NOT_FOUND', `Citation not found: ${citationId}`);
    }
    if (citation.space_id !== spaceId) {
      throw new ObjectStoreError(403, 'CROSS_SPACE_FORBIDDEN', 'Citation belongs to another space');
    }

    const doc = this.db.getDocument(citation.document_id);
    if (!doc || doc.status === 'deleted' || doc.deleted_at) {
      return {
        citation,
        documentName: doc?.display_name || citation.document_id,
        detectedFormat: doc?.detected_format || 'unknown',
        versionState: 'source_removed',
        activeVersionId: null,
        content: '',
        locatorLabel: citation.locator_label,
        locatorType: citation.locator_type,
      };
    }

    const versionState: 'current' | 'historical_version' =
      doc.active_version_id === citation.version_id ? 'current' : 'historical_version';
    const version = this.db.getDocumentVersion(citation.version_id);
    const warnings = version?.warnings_json
      ? (JSON.parse(version.warnings_json) as string[])
      : undefined;

    if (citation.chunk_id) {
      const ch = this.db.getDocumentChunk(citation.chunk_id);
      if (ch) {
        return {
          citation,
          documentName: doc.display_name,
          detectedFormat: doc.detected_format,
          versionState,
          activeVersionId: doc.active_version_id,
          content: ch.content,
          locatorLabel: ch.locator_label,
          locatorType: ch.locator_type,
          pageNumber: ch.page_number,
          heading: ch.heading,
          slideNumber: ch.slide_number,
          sheetName: ch.sheet_name,
          cellRange: ch.cell_range,
          startLine: ch.start_line,
          endLine: ch.end_line,
          startOffset: ch.start_offset,
          endOffset: ch.end_offset,
          ocrUsed: ch.ocr_used === 1,
          warnings,
        };
      }
    }

    // Fallback for large streaming text citations: seek around byte offset on immutable blob
    const blob = version ? this.db.getBlob(version.blob_id) : undefined;
    let content = citation.excerpt;
    const byteMatch = /byte\s+(\d+)/.exec(citation.locator_label);
    if (blob && byteMatch) {
      const targetByte = Number(byteMatch[1]);
      const startByte = Math.max(0, targetByte - 1024);
      try {
        content = this.objectStore.readBlobByteRange(blob, { startByte, maxBytes: 4096 }).text;
      } catch {
        content = citation.excerpt;
      }
    }

    return {
      citation,
      documentName: doc.display_name,
      detectedFormat: doc.detected_format,
      versionState,
      activeVersionId: doc.active_version_id,
      content,
      locatorLabel: citation.locator_label,
      locatorType: citation.locator_type,
      warnings,
    };
  }

  async reparseDocument(documentId: string, spaceId: string): Promise<{
    document: DocumentRecord;
    version: DocumentVersionRecord;
  }> {
    const doc = this.assertDocumentInSpace(documentId, spaceId);
    if (doc.status === 'deleted' || doc.deleted_at) {
      throw new ObjectStoreError(410, 'SOURCE_REMOVED', 'Cannot reparse a deleted document');
    }
    const prevVersion = doc.active_version_id
      ? this.db.getDocumentVersion(doc.active_version_id)
      : this.db.listDocumentVersions(doc.document_id)[0];
    if (!prevVersion) {
      throw new ObjectStoreError(404, 'VERSION_NOT_FOUND', 'No existing blob version to reparse');
    }
    const blob = this.db.getBlob(prevVersion.blob_id);
    if (!blob) {
      throw new ObjectStoreError(404, 'BLOB_NOT_FOUND', 'Document blob missing');
    }
    const magic = {
      format: blob.detected_format as MagicFormatDetection['format'],
    };
    return this.ingestBlobVersion({ document: doc, blob, magic });
  }

  deleteDocument(documentId: string, spaceId: string): { deleted: boolean; document: DocumentRecord } {
    const doc = this.assertDocumentInSpace(documentId, spaceId);
    const versions = this.db.listDocumentVersions(documentId);
    const blobIds = new Set<string>(versions.map((v) => v.blob_id));

    this.db.deleteChunksForDocument(documentId);
    for (const blobId of blobIds) {
      const blob = this.db.getBlob(blobId);
      if (blob) {
        this.objectStore.deleteBlobFile(blob);
      }
    }
    this.invalidateDocumentCache(documentId);
    this.onDocumentDeleted?.(spaceId, documentId);

    const updated = this.db.updateDocument(documentId, {
      status: 'deleted',
      statusDetail: 'Source removed by user',
      activeVersionId: null,
      deletedAt: Date.now(),
    })!;

    if (doc.session_id) {
      this.emitEvent?.(doc.session_id, 'document.updated', {
        document: updated,
        deleted: true,
      });
    }
    return { deleted: true, document: updated };
  }

  async readToolOutputRange(input: {
    outputId: string;
    spaceId: string;
    sessionId?: string;
    startLine?: number;
    endLine?: number;
    tailLines?: number;
    startByte?: number;
    query?: string;
    maxBytes?: number;
  }): Promise<{
    outputId: string;
    toolName: string;
    byteSize: number;
    lineCount: number;
    text: string;
    startLine?: number;
    endLine?: number;
    startByte?: number;
    endByte?: number;
    truncated: boolean;
    matches?: Array<{ line: number; text: string; byteOffset: number }>;
  }> {
    const rec = this.db.getToolOutputObject(input.outputId);
    if (!rec) {
      throw new ObjectStoreError(404, 'TOOL_OUTPUT_NOT_FOUND', `Tool output not found: ${input.outputId}`);
    }
    if (rec.space_id !== input.spaceId) {
      throw new ObjectStoreError(
        403,
        'CROSS_SPACE_FORBIDDEN',
        `Tool output ${input.outputId} belongs to another space`,
      );
    }
    if (input.sessionId && rec.session_id !== input.sessionId) {
      throw new ObjectStoreError(
        403,
        'CROSS_SESSION_FORBIDDEN',
        `Tool output ${input.outputId} belongs to another session`,
      );
    }
    const blob = this.db.getBlob(rec.blob_id);
    if (!blob) {
      throw new ObjectStoreError(404, 'BLOB_NOT_FOUND', 'Tool output blob missing');
    }

    if (typeof input.startByte === 'number') {
      const slice = this.objectStore.readBlobByteRange(blob, {
        startByte: input.startByte,
        maxBytes: input.maxBytes,
      });
      return {
        outputId: rec.output_id,
        toolName: rec.tool_name,
        byteSize: rec.byte_size,
        lineCount: rec.line_count,
        text: slice.text,
        startByte: slice.startByte,
        endByte: slice.endByte,
        truncated: slice.hasMore,
      };
    }

    const range = await this.objectStore.readBlobTextRange(blob, {
      startLine: input.startLine,
      endLine: input.endLine,
      tailLines: input.tailLines,
      query: input.query,
      maxBytes: input.maxBytes,
    });
    return {
      outputId: rec.output_id,
      toolName: rec.tool_name,
      byteSize: rec.byte_size,
      lineCount: rec.line_count,
      text: range.text,
      startLine: range.startLine,
      endLine: range.endLine,
      truncated: range.truncated,
      ...(range.matches ? { matches: range.matches } : {}),
    };
  }
}
