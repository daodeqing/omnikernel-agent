import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DocumentParserConfig, UploadSessionRecord } from '../../types.js';
import {
  assertMasterPrincipal,
  type DaemonRouteContext,
  getRequestPrincipal,
  HttpRequestError,
  readJsonBody,
  sendJson,
} from './context.js';

function getSingleHeader(req: IncomingMessage, name: string): string {
  const raw = req.headers[name.toLowerCase()];
  if (Array.isArray(raw)) {
    return (raw[0] || '').trim();
  }
  return typeof raw === 'string' ? raw.trim() : '';
}

function parseOptionalInt(raw: string | null | undefined): number | undefined {
  if (raw === null || raw === undefined || raw.trim() === '') return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n)) {
    throw new HttpRequestError(400, `Invalid integer parameter: ${raw}`);
  }
  return n;
}

function resolveSpaceAndSessionScope(
  ctx: DaemonRouteContext,
  url: URL,
  req: IncomingMessage,
  body?: Record<string, unknown>,
): { spaceId: string; sessionId: string | null } {
  const bodySpace = typeof body?.spaceId === 'string' ? body.spaceId.trim() : '';
  const bodySession = typeof body?.sessionId === 'string' ? body.sessionId.trim() : '';
  const querySpace = (url.searchParams.get('spaceId') || '').trim();
  const querySession = (url.searchParams.get('sessionId') || '').trim();
  const headerSpace = getSingleHeader(req, 'x-space-id');
  const headerSession = getSingleHeader(req, 'x-session-id');

  const requestedSpaceId = bodySpace || querySpace || headerSpace || '';
  const requestedSessionId = bodySession || querySession || headerSession || '';

  if (requestedSessionId) {
    const sess = ctx.db.getSession(requestedSessionId);
    if (!sess) {
      throw new HttpRequestError(404, `Session not found: ${requestedSessionId}`);
    }
    if (requestedSpaceId && sess.space_id !== requestedSpaceId) {
      throw new HttpRequestError(403, 'Forbidden: session belongs to another space');
    }
    return { spaceId: sess.space_id, sessionId: sess.id };
  }

  if (requestedSpaceId) {
    const space = ctx.db.getSpace(requestedSpaceId);
    if (!space) {
      throw new HttpRequestError(404, `Space not found: ${requestedSpaceId}`);
    }
    return { spaceId: space.id, sessionId: null };
  }

  const fallbackSpaceId = ctx.db.listSpaces()[0]?.id || 'default-space';
  return { spaceId: fallbackSpaceId, sessionId: null };
}

function getExplicitSpaceHint(
  url: URL,
  req: IncomingMessage,
  body?: Record<string, unknown>,
): string | undefined {
  const bodySpace = typeof body?.spaceId === 'string' ? body.spaceId.trim() : '';
  const querySpace = (url.searchParams.get('spaceId') || '').trim();
  const headerSpace = getSingleHeader(req, 'x-space-id');
  return bodySpace || querySpace || headerSpace || undefined;
}

function applyUploadHeaders(res: ServerResponse, upload: UploadSessionRecord): void {
  res.setHeader('Upload-Offset', String(upload.received_bytes));
  res.setHeader('Upload-Length', String(upload.expected_size));
  res.setHeader('Upload-Chunk-Size', String(upload.chunk_size));
  res.setHeader('Upload-Status', upload.status);
}

function assertDocumentIntelligenceEnabled(ctx: DaemonRouteContext): void {
  if (!ctx.geneCatalog.isEnabled('document_intelligence')) {
    throw new HttpRequestError(403, 'Capability disabled: document_intelligence');
  }
}

export async function handleAttachmentRoutes(
  ctx: DaemonRouteContext,
  method: string,
  pathname: string,
  segments: string[],
  url: URL,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  // POST /api/uploads
  if (method === 'POST' && pathname === '/api/uploads') {
    const principal = assertMasterPrincipal(req, 'POST /api/uploads');
    assertDocumentIntelligenceEnabled(ctx);
    const body = await readJsonBody(req);
    const { spaceId, sessionId } = resolveSpaceAndSessionScope(ctx, url, req, body);
    const filename =
      typeof body.filename === 'string'
        ? body.filename.trim()
        : typeof body.name === 'string'
          ? body.name.trim()
          : '';
    if (!filename) {
      throw new HttpRequestError(400, 'filename is required');
    }
    const expectedSize =
      typeof body.expectedSize === 'number'
        ? body.expectedSize
        : typeof body.size === 'number'
          ? body.size
          : Number.NaN;
    if (!Number.isInteger(expectedSize) || expectedSize < 0) {
      throw new HttpRequestError(400, 'expectedSize must be a non-negative integer');
    }
    const mimeType =
      typeof body.mimeType === 'string' && body.mimeType.trim()
        ? body.mimeType.trim()
        : 'application/octet-stream';
    const expectedSha256 =
      typeof body.expectedSha256 === 'string' && body.expectedSha256.trim()
        ? body.expectedSha256.trim()
        : typeof body.sha256 === 'string' && body.sha256.trim()
          ? body.sha256.trim()
          : null;
    const rawTtl =
      typeof body.ttlMs === 'number' && Number.isFinite(body.ttlMs) && body.ttlMs > 0
        ? Math.min(7 * 24 * 60 * 60 * 1000, Math.max(100, Math.floor(body.ttlMs)))
        : undefined;

    const upload = ctx.objectStore.createUpload({
      spaceId,
      sessionId,
      actorId: principal.actorId,
      filename,
      mimeType,
      expectedSize,
      expectedSha256,
      ...(rawTtl !== undefined ? { ttlMs: rawTtl } : {}),
    });

    applyUploadHeaders(res, upload);
    sendJson(res, 201, { upload });
    return true;
  }

  // /api/uploads/:id and /api/uploads/:id/complete
  if (segments.length >= 3 && segments[1] === 'uploads') {
    const uploadId = segments[2];

    if (segments.length === 3 && (method === 'HEAD' || method === 'GET')) {
      const spaceId = getExplicitSpaceHint(url, req);
      const upload = ctx.objectStore.getUploadForSpace(uploadId, spaceId);
      applyUploadHeaders(res, upload);
      if (method === 'HEAD') {
        res.writeHead(200, { 'Cache-Control': 'no-store' });
        res.end();
      } else {
        sendJson(res, 200, { upload });
      }
      return true;
    }

    if (segments.length === 3 && method === 'PATCH') {
      assertMasterPrincipal(req, 'PATCH /api/uploads/:id');
      assertDocumentIntelligenceEnabled(ctx);
      const rawOffset = getSingleHeader(req, 'upload-offset');
      if (!rawOffset) {
        throw new HttpRequestError(400, 'Upload-Offset header is required');
      }
      const offset = Number(rawOffset);
      if (!Number.isInteger(offset) || offset < 0) {
        throw new HttpRequestError(400, 'Upload-Offset must be a non-negative integer');
      }
      const rawLength = getSingleHeader(req, 'content-length');
      const declaredLength =
        rawLength && /^\d+$/.test(rawLength) ? Number(rawLength) : undefined;
      const spaceId = getExplicitSpaceHint(url, req);

      const upload = await ctx.objectStore.appendUploadChunk({
        uploadId,
        spaceId,
        offset,
        stream: req,
        declaredLength,
      });

      applyUploadHeaders(res, upload);
      sendJson(res, 200, { upload });
      return true;
    }

    if (segments.length === 4 && segments[3] === 'complete' && method === 'POST') {
      assertMasterPrincipal(req, 'POST /api/uploads/:id/complete');
      assertDocumentIntelligenceEnabled(ctx);
      const body = await readJsonBody(req);
      const spaceId = getExplicitSpaceHint(url, req, body);
      const expectedSha256 =
        typeof body.expectedSha256 === 'string' && body.expectedSha256.trim()
          ? body.expectedSha256.trim()
          : typeof body.sha256 === 'string' && body.sha256.trim()
            ? body.sha256.trim()
            : getSingleHeader(req, 'upload-sha256') || null;

      const completed = await ctx.objectStore.completeUpload({
        uploadId,
        spaceId,
        expectedSha256,
      });

      const ingested = await ctx.documentService.ingestBlobVersion({
        document: completed.document,
        blob: completed.blob,
        magic: completed.magic,
      });

      applyUploadHeaders(res, completed.upload);
      sendJson(res, 200, {
        upload: completed.upload,
        blob: completed.blob,
        document: ingested.document,
        version: ingested.version,
      });
      return true;
    }

    if (segments.length === 3 && method === 'DELETE') {
      assertMasterPrincipal(req, 'DELETE /api/uploads/:id');
      const spaceId = getExplicitSpaceHint(url, req);
      const upload = await ctx.objectStore.cancelUpload(uploadId, spaceId);
      sendJson(res, 200, { ok: true, upload });
      return true;
    }
  }

  // GET /api/documents/parser-config
  if (method === 'GET' && pathname === '/api/documents/parser-config') {
    sendJson(res, 200, { config: ctx.documentService.getParserConfig() });
    return true;
  }

  // PUT /api/documents/parser-config
  if (method === 'PUT' && pathname === '/api/documents/parser-config') {
    assertMasterPrincipal(req, 'PUT /api/documents/parser-config');
    const body = await readJsonBody(req);
    const config = ctx.documentService.saveParserConfig(body as Partial<DocumentParserConfig>);
    sendJson(res, 200, { config });
    return true;
  }

  // GET /api/documents
  if (method === 'GET' && pathname === '/api/documents') {
    const { spaceId } = resolveSpaceAndSessionScope(ctx, url, req);
    const includeDeleted = url.searchParams.get('includeDeleted') === '1';
    const documents = ctx.db.listDocuments(spaceId, includeDeleted);
    const usedBytes = ctx.db.getSpaceStorageUsageBytes(spaceId);
    const limits = ctx.objectStore.getLimits();
    sendJson(res, 200, {
      spaceId,
      documents,
      quota: {
        usedBytes,
        quotaBytes: limits.spaceQuotaBytes,
        maxFileBytes: limits.maxFileBytes,
        chunkSizeBytes: limits.chunkSizeBytes,
      },
    });
    return true;
  }

  // /api/documents/:id/...
  if (segments.length >= 3 && segments[1] === 'documents') {
    const documentId = segments[2];

    // GET /api/documents/:id
    if (method === 'GET' && segments.length === 3) {
      const { spaceId } = resolveSpaceAndSessionScope(ctx, url, req);
      const doc = ctx.db.getDocument(documentId);
      if (!doc) {
        throw new HttpRequestError(404, `Document not found: ${documentId}`);
      }
      if (doc.space_id !== spaceId) {
        throw new HttpRequestError(403, `Forbidden: document ${documentId} belongs to another space`);
      }
      const versions = ctx.db.listDocumentVersions(documentId);
      const activeChunks = doc.active_version_id
        ? ctx.db.listDocumentChunks(doc.active_version_id, 5000).length
        : 0;
      sendJson(res, 200, { document: doc, versions, chunksCount: activeChunks });
      return true;
    }

    // POST /api/documents/:id/reparse
    if (method === 'POST' && segments.length === 4 && segments[3] === 'reparse') {
      assertMasterPrincipal(req, 'POST /api/documents/:id/reparse');
      assertDocumentIntelligenceEnabled(ctx);
      const body = await readJsonBody(req);
      const { spaceId } = resolveSpaceAndSessionScope(ctx, url, req, body);
      const result = await ctx.documentService.reparseDocument(documentId, spaceId);
      sendJson(res, 200, result);
      return true;
    }

    // POST /api/documents/:id/find
    if (method === 'POST' && segments.length === 4 && segments[3] === 'find') {
      const body = await readJsonBody(req);
      const { spaceId, sessionId } = resolveSpaceAndSessionScope(ctx, url, req, body);
      const query = typeof body.query === 'string' ? body.query.trim() : '';
      if (!query) {
        throw new HttpRequestError(400, 'query is required');
      }
      const versionId =
        typeof body.versionId === 'string' && body.versionId.trim()
          ? body.versionId.trim()
          : undefined;
      const limit =
        typeof body.limit === 'number' && Number.isFinite(body.limit) ? body.limit : undefined;
      const result = await ctx.documentService.findInDocuments({
        spaceId,
        sessionId,
        documentId,
        versionId,
        query,
        limit,
      });
      sendJson(res, 200, result);
      return true;
    }

    // GET /api/documents/:id/read
    if (method === 'GET' && segments.length === 4 && segments[3] === 'read') {
      const { spaceId, sessionId } = resolveSpaceAndSessionScope(ctx, url, req);
      const result = await ctx.documentService.readDocumentRange({
        spaceId,
        sessionId,
        documentId,
        versionId: url.searchParams.get('versionId')?.trim() || undefined,
        chunkId: url.searchParams.get('chunkId')?.trim() || undefined,
        page: parseOptionalInt(url.searchParams.get('page')),
        slide: parseOptionalInt(url.searchParams.get('slide')),
        sheet: url.searchParams.get('sheet')?.trim() || undefined,
        cellRange: url.searchParams.get('cellRange')?.trim() || undefined,
        startLine: parseOptionalInt(url.searchParams.get('startLine')),
        endLine: parseOptionalInt(url.searchParams.get('endLine')),
        startByte: parseOptionalInt(url.searchParams.get('startByte')),
        maxBytes: parseOptionalInt(url.searchParams.get('maxBytes')),
      });
      sendJson(res, 200, result);
      return true;
    }

    // DELETE /api/documents/:id
    if (method === 'DELETE' && segments.length === 3) {
      assertMasterPrincipal(req, 'DELETE /api/documents/:id');
      const { spaceId } = resolveSpaceAndSessionScope(ctx, url, req);
      const result = ctx.documentService.deleteDocument(documentId, spaceId);
      sendJson(res, 200, result);
      return true;
    }
  }

  // GET /api/citations/:id
  if (method === 'GET' && segments.length === 3 && segments[1] === 'citations') {
    const citationId = segments[2];
    const { spaceId } = resolveSpaceAndSessionScope(ctx, url, req);
    const resolved = await ctx.documentService.resolveCitation(citationId, spaceId);
    sendJson(res, 200, resolved);
    return true;
  }

  // GET /api/sessions/:id/citations & /api/sessions/:id/attachments
  if (method === 'GET' && segments.length === 4 && segments[1] === 'sessions') {
    const sessionId = segments[2];
    if (segments[3] === 'citations') {
      if (!ctx.db.getSession(sessionId)) {
        throw new HttpRequestError(404, `Session not found: ${sessionId}`);
      }
      sendJson(res, 200, { citations: ctx.db.listSessionCitations(sessionId) });
      return true;
    }
    if (segments[3] === 'attachments') {
      if (!ctx.db.getSession(sessionId)) {
        throw new HttpRequestError(404, `Session not found: ${sessionId}`);
      }
      sendJson(res, 200, { attachments: ctx.db.listSessionAttachments(sessionId) });
      return true;
    }
  }

  // GET /api/tool-outputs/:id/read
  if (
    method === 'GET' &&
    segments.length === 4 &&
    segments[1] === 'tool-outputs' &&
    segments[3] === 'read'
  ) {
    const outputId = segments[2];
    const { spaceId, sessionId } = resolveSpaceAndSessionScope(ctx, url, req);
    const principal = getRequestPrincipal(req);
    void principal;
    const result = await ctx.documentService.readToolOutputRange({
      outputId,
      spaceId,
      ...(sessionId ? { sessionId } : {}),
      startLine: parseOptionalInt(url.searchParams.get('startLine')),
      endLine: parseOptionalInt(url.searchParams.get('endLine')),
      tailLines: parseOptionalInt(url.searchParams.get('tailLines')),
      startByte: parseOptionalInt(url.searchParams.get('startByte')),
      query: url.searchParams.get('query')?.trim() || undefined,
      maxBytes: parseOptionalInt(url.searchParams.get('maxBytes')),
    });
    sendJson(res, 200, result);
    return true;
  }

  return false;
}
