import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import type { OmniDatabase } from './database.js';
import type {
  BlobRecord,
  DocumentRecord,
  ToolOutputObjectRecord,
  UploadSessionRecord,
} from '../types.js';

export const DEFAULT_UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MiB
export const DEFAULT_MAX_FILE_BYTES = 256 * 1024 * 1024; // 256 MiB
export const DEFAULT_SPACE_QUOTA_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB
export const DEFAULT_MAX_CONCURRENT_UPLOADS = 2;
export const DEFAULT_UPLOAD_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const DEFAULT_MAX_TOOL_OUTPUT_BYTES = 16 * 1024 * 1024; // 16 MiB
export const DEFAULT_MAX_READ_BYTES = 16 * 1024; // 16 KiB per bounded read

export class ObjectStoreError extends Error {
  readonly status: number;
  readonly code: string;
  readonly meta?: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    meta?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ObjectStoreError';
    this.status = status;
    this.code = code;
    this.meta = meta;
  }
}

export interface ObjectStoreOptions {
  dataDir: string;
  chunkSizeBytes?: number;
  maxFileBytes?: number;
  spaceQuotaBytes?: number;
  maxConcurrentUploadsPerSpace?: number;
  uploadTtlMs?: number;
  maxToolOutputBytes?: number;
}

export interface MagicFormatDetection {
  format:
    | 'pdf'
    | 'docx'
    | 'pptx'
    | 'xlsx'
    | 'image'
    | 'text'
    | 'encrypted_ole'
    | 'corrupted_zip'
    | 'binary';
  detail?: string;
}

function sanitizeDisplayName(raw: string): string {
  // Never used as a physical path; sanitized purely for clean display
  const base = path.basename(raw.replace(/\\/g, '/')).replace(/[\r\n\0]/g, '').trim();
  return (base || 'untitled').slice(0, 200);
}

function spaceStorageBucket(spaceId: string): string {
  return crypto.createHash('sha256').update(spaceId).digest('hex').slice(0, 16);
}

/**
 * Inspects file magic bytes and ZIP central directory entry names (streaming-safe: reads only head + tail).
 * Never relies on client-supplied filename extension or MIME type alone.
 */
export function detectMagicFormat(filePath: string, totalSize: number): MagicFormatDetection {
  const fd = fs.openSync(filePath, 'r');
  try {
    const headLen = Math.min(totalSize, 64 * 1024);
    const head = Buffer.alloc(headLen);
    if (headLen > 0) {
      fs.readSync(fd, head, 0, headLen, 0);
    }

    if (headLen === 0) {
      return { format: 'text', detail: 'Empty UTF-8 file' };
    }

    // PDF magic: %PDF-
    if (headLen >= 5 && head.subarray(0, 5).toString('ascii') === '%PDF-') {
      return { format: 'pdf' };
    }

    // OLE2 compound file (often password-encrypted OOXML or legacy Office)
    if (
      headLen >= 8 &&
      head[0] === 0xd0 &&
      head[1] === 0xcf &&
      head[2] === 0x11 &&
      head[3] === 0xe0 &&
      head[4] === 0xa1 &&
      head[5] === 0xb1 &&
      head[6] === 0x1a &&
      head[7] === 0xe1
    ) {
      return { format: 'encrypted_ole', detail: 'Encrypted Office / OLE2 compound container detected' };
    }

    // Images
    if (
      (headLen >= 8 &&
        head[0] === 0x89 &&
        head[1] === 0x50 &&
        head[2] === 0x4e &&
        head[3] === 0x47) ||
      (headLen >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) ||
      (headLen >= 6 &&
        (head.subarray(0, 6).toString('ascii') === 'GIF87a' ||
          head.subarray(0, 6).toString('ascii') === 'GIF89a')) ||
      (headLen >= 12 &&
        head.subarray(0, 4).toString('ascii') === 'RIFF' &&
        head.subarray(8, 12).toString('ascii') === 'WEBP')
    ) {
      return { format: 'image' };
    }

    // ZIP / OOXML container (PK\x03\x04)
    if (headLen >= 4 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) {
      const tailLen = Math.min(totalSize, 64 * 1024);
      const tail = Buffer.alloc(tailLen);
      fs.readSync(fd, tail, 0, tailLen, Math.max(0, totalSize - tailLen));
      const hasEocd = tail.includes(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
      if (!hasEocd) {
        return { format: 'corrupted_zip', detail: 'Truncated or corrupted ZIP/OOXML archive (missing EOCD)' };
      }
      const probeText = `${head.toString('latin1')}\n${tail.toString('latin1')}`;
      if (probeText.includes('word/document.xml') || probeText.includes('word/')) {
        return { format: 'docx' };
      }
      if (probeText.includes('ppt/presentation.xml') || probeText.includes('ppt/slides/')) {
        return { format: 'pptx' };
      }
      if (probeText.includes('xl/workbook.xml') || probeText.includes('xl/worksheets/')) {
        return { format: 'xlsx' };
      }
      return { format: 'binary', detail: 'Generic ZIP archive (unsupported document container)' };
    }

    // Check UTF-8 text: disallow NUL bytes and excessive non-text control chars
    let badControl = 0;
    for (let i = 0; i < headLen; i += 1) {
      const b = head[i];
      if (b === 0) {
        return { format: 'binary', detail: 'Binary content detected (NUL byte)' };
      }
      if (b < 0x09 || (b > 0x0d && b < 0x20)) {
        badControl += 1;
      }
    }
    if (badControl / headLen > 0.05) {
      return { format: 'binary', detail: 'Non-text binary byte distribution' };
    }
    return { format: 'text' };
  } finally {
    fs.closeSync(fd);
  }
}

export class ObjectStore {
  private readonly db: OmniDatabase;
  private readonly dataDir: string;
  private readonly objectsRoot: string;
  private readonly uploadsDir: string;
  private readonly blobsDir: string;
  private readonly chunkSizeBytes: number;
  private readonly maxFileBytes: number;
  private readonly spaceQuotaBytes: number;
  private readonly maxConcurrentUploadsPerSpace: number;
  private readonly uploadTtlMs: number;
  private readonly maxToolOutputBytes: number;
  private readonly uploadLocks = new Map<string, Promise<void>>();

  constructor(db: OmniDatabase, opts: ObjectStoreOptions) {
    this.db = db;
    this.dataDir = path.resolve(opts.dataDir);
    this.objectsRoot = path.join(this.dataDir, 'objects');
    this.uploadsDir = path.join(this.objectsRoot, 'uploads');
    this.blobsDir = path.join(this.objectsRoot, 'blobs');
    this.chunkSizeBytes = opts.chunkSizeBytes ?? DEFAULT_UPLOAD_CHUNK_BYTES;
    this.maxFileBytes = opts.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    this.spaceQuotaBytes = opts.spaceQuotaBytes ?? DEFAULT_SPACE_QUOTA_BYTES;
    this.maxConcurrentUploadsPerSpace =
      opts.maxConcurrentUploadsPerSpace ?? DEFAULT_MAX_CONCURRENT_UPLOADS;
    this.uploadTtlMs = opts.uploadTtlMs ?? DEFAULT_UPLOAD_TTL_MS;
    this.maxToolOutputBytes = opts.maxToolOutputBytes ?? DEFAULT_MAX_TOOL_OUTPUT_BYTES;

    fs.mkdirSync(this.uploadsDir, { recursive: true });
    fs.mkdirSync(this.blobsDir, { recursive: true });
  }

  getLimits() {
    return {
      chunkSizeBytes: this.chunkSizeBytes,
      maxFileBytes: this.maxFileBytes,
      spaceQuotaBytes: this.spaceQuotaBytes,
      maxConcurrentUploadsPerSpace: this.maxConcurrentUploadsPerSpace,
      uploadTtlMs: this.uploadTtlMs,
      maxToolOutputBytes: this.maxToolOutputBytes,
    };
  }

  private getPartPath(uploadId: string): string {
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(uploadId)) {
      throw new ObjectStoreError(400, 'INVALID_UPLOAD_ID', 'Invalid upload ID');
    }
    return path.join(this.uploadsDir, `${uploadId}.part`);
  }

  resolveBlobPath(blob: Pick<BlobRecord, 'storage_rel_path'>): string {
    const resolved = path.resolve(this.objectsRoot, blob.storage_rel_path);
    const rel = path.relative(this.objectsRoot, resolved);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new ObjectStoreError(403, 'BLOB_PATH_ESCAPE', 'Invalid blob storage path');
    }
    return resolved;
  }

  private async withUploadLock<T>(uploadId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.uploadLocks.get(uploadId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((r) => {
      release = r;
    });
    const chained = prev.then(() => next);
    this.uploadLocks.set(uploadId, chained);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.uploadLocks.get(uploadId) === chained) {
        this.uploadLocks.delete(uploadId);
      }
    }
  }

  pruneExpiredUploads(now = Date.now()): number {
    const expired = this.db.listExpiredUploads(now);
    let cleaned = 0;
    for (const u of expired) {
      try {
        const partPath = this.getPartPath(u.upload_id);
        if (fs.existsSync(partPath)) {
          fs.unlinkSync(partPath);
        }
      } catch {
        // ignore
      }
      this.db.updateUploadSession(u.upload_id, {
        status: 'expired',
        errorMessage: 'Upload session expired and partial data was cleaned up',
      });
      cleaned += 1;
    }
    return cleaned;
  }

  createUpload(input: {
    spaceId: string;
    sessionId?: string | null;
    actorId: string;
    filename: string;
    mimeType?: string;
    expectedSize: number;
    expectedSha256?: string | null;
    ttlMs?: number;
  }): UploadSessionRecord {
    this.pruneExpiredUploads();

    if (!Number.isInteger(input.expectedSize) || input.expectedSize < 0) {
      throw new ObjectStoreError(400, 'INVALID_SIZE', 'expectedSize must be a non-negative integer');
    }
    if (input.expectedSize > this.maxFileBytes) {
      throw new ObjectStoreError(
        413,
        'FILE_TOO_LARGE',
        `File size ${input.expectedSize} exceeds limit ${this.maxFileBytes} bytes`,
        { maxFileBytes: this.maxFileBytes },
      );
    }

    const activeCount = this.db.countActiveUploadsForSpace(input.spaceId);
    if (activeCount >= this.maxConcurrentUploadsPerSpace) {
      throw new ObjectStoreError(
        429,
        'TOO_MANY_CONCURRENT_UPLOADS',
        `Space already has ${activeCount} active upload(s) (max ${this.maxConcurrentUploadsPerSpace})`,
      );
    }

    const usedBytes = this.db.getSpaceStorageUsageBytes(input.spaceId);
    if (usedBytes + input.expectedSize > this.spaceQuotaBytes) {
      throw new ObjectStoreError(
        413,
        'SPACE_QUOTA_EXCEEDED',
        `Space storage quota exceeded (${usedBytes + input.expectedSize} > ${this.spaceQuotaBytes} bytes)`,
        { usedBytes, quotaBytes: this.spaceQuotaBytes },
      );
    }

    const uploadId = `upl_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const safeName = sanitizeDisplayName(input.filename);
    const cleanSha = input.expectedSha256?.trim().toLowerCase() || null;
    if (cleanSha && !/^[a-f0-9]{64}$/.test(cleanSha)) {
      throw new ObjectStoreError(400, 'INVALID_SHA256', 'expectedSha256 must be a 64-char hex digest');
    }

    const partPath = this.getPartPath(uploadId);
    fs.writeFileSync(partPath, Buffer.alloc(0));

    return this.db.createUploadSession({
      uploadId,
      spaceId: input.spaceId,
      sessionId: input.sessionId ?? null,
      actorId: input.actorId,
      filename: safeName,
      mimeType: (input.mimeType || 'application/octet-stream').trim().slice(0, 128),
      expectedSize: input.expectedSize,
      chunkSize: this.chunkSizeBytes,
      expectedSha256: cleanSha,
      expiresAt: Date.now() + (input.ttlMs ?? this.uploadTtlMs),
    });
  }

  getUploadForSpace(uploadId: string, spaceId?: string): UploadSessionRecord {
    const rec = this.db.getUploadSession(uploadId);
    if (!rec) {
      throw new ObjectStoreError(404, 'UPLOAD_NOT_FOUND', `Upload not found: ${uploadId}`);
    }
    if (spaceId && rec.space_id !== spaceId) {
      throw new ObjectStoreError(403, 'CROSS_SPACE_FORBIDDEN', 'Upload belongs to another space');
    }
    // Reconcile persisted offset with actual .part file on disk after unexpected crash/power-loss
    if (rec.status === 'uploading') {
      const partPath = this.getPartPath(uploadId);
      if (fs.existsSync(partPath)) {
        const diskSize = fs.statSync(partPath).size;
        if (diskSize !== rec.received_bytes) {
          const reconciled = Math.min(diskSize, rec.expected_size);
          if (diskSize > reconciled) {
            fs.truncateSync(partPath, reconciled);
          }
          return this.db.updateUploadSession(uploadId, { receivedBytes: reconciled }) ?? rec;
        }
      }
    }
    return rec;
  }

  async appendUploadChunk(input: {
    uploadId: string;
    spaceId?: string;
    offset: number;
    stream: Readable;
    declaredLength?: number;
  }): Promise<UploadSessionRecord> {
    return this.withUploadLock(input.uploadId, async () => {
      const upload = this.getUploadForSpace(input.uploadId, input.spaceId);
      if (upload.status !== 'uploading') {
        throw new ObjectStoreError(
          409,
          'UPLOAD_NOT_ACTIVE',
          `Upload ${input.uploadId} is in '${upload.status}' state`,
          { status: upload.status, expectedOffset: upload.received_bytes },
        );
      }
      if (Date.now() > upload.expires_at) {
        this.pruneExpiredUploads();
        throw new ObjectStoreError(410, 'UPLOAD_EXPIRED', `Upload ${input.uploadId} has expired`);
      }
      if (!Number.isInteger(input.offset) || input.offset < 0) {
        throw new ObjectStoreError(400, 'INVALID_OFFSET', 'Upload-Offset must be a non-negative integer');
      }
      if (input.offset !== upload.received_bytes) {
        throw new ObjectStoreError(
          409,
          'OFFSET_MISMATCH',
          `Upload-Offset mismatch: expected ${upload.received_bytes}, received ${input.offset}`,
          { expectedOffset: upload.received_bytes, receivedOffset: input.offset },
        );
      }

      const maxAllowedChunk = Math.max(this.chunkSizeBytes, 64 * 1024);
      if (input.declaredLength !== undefined) {
        if (input.declaredLength > maxAllowedChunk) {
          throw new ObjectStoreError(
            413,
            'CHUNK_TOO_LARGE',
            `Chunk size ${input.declaredLength} exceeds limit ${maxAllowedChunk}`,
          );
        }
        if (upload.received_bytes + input.declaredLength > upload.expected_size) {
          throw new ObjectStoreError(
            413,
            'UPLOAD_OVERFLOW',
            `Chunk exceeds expected upload size ${upload.expected_size}`,
          );
        }
      }

      const partPath = this.getPartPath(upload.upload_id);
      // Open file at exact offset (r+ preserves prior bytes; truncate to received_bytes first if stale tail)
      const fd = fs.openSync(partPath, fs.existsSync(partPath) ? 'r+' : 'w+');
      const diskSize = fs.fstatSync(fd).size;
      if (diskSize !== upload.received_bytes) {
        fs.ftruncateSync(fd, upload.received_bytes);
      }
      fs.closeSync(fd);

      let written = 0;
      const ws = fs.createWriteStream(partPath, {
        flags: 'r+',
        start: upload.received_bytes,
        highWaterMark: 64 * 1024,
      });

      let streamErr: Error | null = null;
      const writeFinished = new Promise<void>((resolve, reject) => {
        ws.once('error', (err) => reject(err));
        ws.once('finish', () => resolve());
      });

      try {
        for await (const rawChunk of input.stream) {
          const buf = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
          if (written + buf.length > maxAllowedChunk) {
            streamErr = new ObjectStoreError(
              413,
              'CHUNK_TOO_LARGE',
              `Streamed chunk exceeds max chunk size ${maxAllowedChunk}`,
            );
            break;
          }
          if (upload.received_bytes + written + buf.length > upload.expected_size) {
            streamErr = new ObjectStoreError(
              413,
              'UPLOAD_OVERFLOW',
              `Streamed bytes exceed expected upload size ${upload.expected_size}`,
            );
            break;
          }
          written += buf.length;
          if (!ws.write(buf)) {
            await new Promise<void>((resolve, reject) => {
              const onDrain = () => {
                ws.off('error', onErr);
                resolve();
              };
              const onErr = (err: Error) => {
                ws.off('drain', onDrain);
                reject(err);
              };
              ws.once('drain', onDrain);
              ws.once('error', onErr);
            });
          }
        }
      } catch (err) {
        streamErr = err instanceof Error ? err : new Error(String(err));
      }

      if (streamErr) {
        ws.destroy();
        // Roll back partial failed write to the last committed offset so resumable client can retry cleanly!
        try {
          if (fs.existsSync(partPath)) {
            fs.truncateSync(partPath, upload.received_bytes);
          }
        } catch {
          // ignore
        }
        throw streamErr;
      }

      ws.end();
      await writeFinished;

      const nextOffset = upload.received_bytes + written;
      return this.db.updateUploadSession(upload.upload_id, { receivedBytes: nextOffset })!;
    });
  }

  async completeUpload(input: {
    uploadId: string;
    spaceId?: string;
    expectedSha256?: string | null;
  }): Promise<{
    upload: UploadSessionRecord;
    blob: BlobRecord;
    document: DocumentRecord;
    magic: MagicFormatDetection;
  }> {
    return this.withUploadLock(input.uploadId, async () => {
      const upload = this.getUploadForSpace(input.uploadId, input.spaceId);
      if (upload.status === 'completed' && upload.blob_id && upload.document_id) {
        const blob = this.db.getBlob(upload.blob_id)!;
        const document = this.db.getDocument(upload.document_id)!;
        const magic = detectMagicFormat(this.resolveBlobPath(blob), blob.byte_size);
        return { upload, blob, document, magic };
      }
      if (upload.status !== 'uploading') {
        throw new ObjectStoreError(
          409,
          'UPLOAD_NOT_ACTIVE',
          `Upload ${upload.upload_id} cannot complete from status '${upload.status}'`,
        );
      }

      const partPath = this.getPartPath(upload.upload_id);
      if (!fs.existsSync(partPath)) {
        throw new ObjectStoreError(404, 'PART_MISSING', 'Upload partial file missing on disk');
      }

      // Stream file to verify exact byte size & SHA-256 with bounded 64 KiB RAM buffer
      const hash = crypto.createHash('sha256');
      let actualBytes = 0;
      await new Promise<void>((resolve, reject) => {
        const rs = fs.createReadStream(partPath, { highWaterMark: 64 * 1024 });
        rs.on('data', (chunk) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          actualBytes += buf.length;
          hash.update(buf);
        });
        rs.on('error', reject);
        rs.on('end', resolve);
      });

      if (actualBytes !== upload.expected_size) {
        throw new ObjectStoreError(
          400,
          'SIZE_MISMATCH',
          `Upload incomplete: expected ${upload.expected_size} bytes, got ${actualBytes} bytes`,
          { expectedSize: upload.expected_size, actualBytes },
        );
      }

      const actualSha = hash.digest('hex');
      const targetSha = (input.expectedSha256 ?? upload.expected_sha256)?.trim().toLowerCase() || null;
      if (targetSha && actualSha !== targetSha) {
        try {
          fs.unlinkSync(partPath);
        } catch {
          // ignore
        }
        this.db.updateUploadSession(upload.upload_id, {
          status: 'cancelled',
          errorMessage: `SHA-256 mismatch (expected ${targetSha}, got ${actualSha})`,
        });
        throw new ObjectStoreError(
          400,
          'SHA256_MISMATCH',
          `SHA-256 checksum mismatch: expected ${targetSha}, got ${actualSha}`,
          { expectedSha256: targetSha, actualSha256: actualSha },
        );
      }

      const magic = detectMagicFormat(partPath, actualBytes);
      const blobId = `blob_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
      const bucket = spaceStorageBucket(upload.space_id);
      const bucketDir = path.join(this.blobsDir, bucket);
      fs.mkdirSync(bucketDir, { recursive: true });
      const relPath = path.posix.join('blobs', bucket, `${blobId}.bin`);
      const finalBlobPath = path.join(this.objectsRoot, relPath);
      fs.renameSync(partPath, finalBlobPath);

      const blob = this.db.createBlob({
        blobId,
        spaceId: upload.space_id,
        sha256: actualSha,
        byteSize: actualBytes,
        mimeType: upload.mime_type,
        detectedFormat: magic.format,
        storageRelPath: relPath,
        kind: 'attachment',
      });

      const documentId = `doc_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
      const document = this.db.createDocument({
        documentId,
        spaceId: upload.space_id,
        sessionId: upload.session_id,
        displayName: upload.filename,
        mimeType: upload.mime_type,
        detectedFormat: magic.format,
        status: 'parsing',
        statusDetail: magic.detail ?? null,
        byteSize: actualBytes,
      });

      const completedUpload = this.db.updateUploadSession(upload.upload_id, {
        receivedBytes: actualBytes,
        status: 'completed',
        blobId: blob.blob_id,
        documentId: document.document_id,
      })!;

      return { upload: completedUpload, blob, document, magic };
    });
  }

  async cancelUpload(uploadId: string, spaceId?: string): Promise<UploadSessionRecord> {
    return this.withUploadLock(uploadId, async () => {
      const upload = this.getUploadForSpace(uploadId, spaceId);
      const partPath = this.getPartPath(uploadId);
      if (fs.existsSync(partPath)) {
        try {
          fs.unlinkSync(partPath);
        } catch {
          // ignore
        }
      }
      return (
        this.db.updateUploadSession(uploadId, {
          status: 'cancelled',
          errorMessage: 'Cancelled by caller',
        }) ?? upload
      );
    });
  }

  deleteBlobFile(blob: BlobRecord): void {
    try {
      const abs = this.resolveBlobPath(blob);
      if (fs.existsSync(abs)) {
        fs.unlinkSync(abs);
      }
    } catch {
      // ignore
    }
    this.db.deleteBlobRecord(blob.blob_id);
  }

  /**
   * Stores a large tool output as a space/session-scoped immutable blob so full megabytes
   * never flood WS frames, JSONL transcripts, or model context.
   */
  storeToolOutput(input: {
    spaceId: string;
    sessionId: string;
    toolCallId: string;
    toolName: string;
    content: string;
  }): ToolOutputObjectRecord {
    const rawBuf = Buffer.from(input.content, 'utf8');
    const capped =
      rawBuf.length > this.maxToolOutputBytes
        ? rawBuf.subarray(0, this.maxToolOutputBytes)
        : rawBuf;
    const sha256 = crypto.createHash('sha256').update(capped).digest('hex');

    let lineCount = capped.length > 0 ? 1 : 0;
    for (let i = 0; i < capped.length; i += 1) {
      if (capped[i] === 0x0a) lineCount += 1;
    }

    const blobId = `blob_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const bucket = spaceStorageBucket(input.spaceId);
    const bucketDir = path.join(this.blobsDir, bucket);
    fs.mkdirSync(bucketDir, { recursive: true });
    const relPath = path.posix.join('blobs', bucket, `${blobId}.bin`);
    fs.writeFileSync(path.join(this.objectsRoot, relPath), capped);

    this.db.createBlob({
      blobId,
      spaceId: input.spaceId,
      sha256,
      byteSize: capped.length,
      mimeType: 'text/plain; charset=utf-8',
      detectedFormat: 'text',
      storageRelPath: relPath,
      kind: 'tool_output',
    });

    const headText = capped.subarray(0, Math.min(capped.length, 1200)).toString('utf8');
    const tailStart = Math.max(0, capped.length - 1200);
    const tailText = capped.subarray(tailStart).toString('utf8');
    const outputId = `out_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;

    return this.db.createToolOutputObject({
      outputId,
      spaceId: input.spaceId,
      sessionId: input.sessionId,
      toolCallId: input.toolCallId,
      toolName: input.toolName,
      blobId,
      byteSize: capped.length,
      lineCount,
      sha256,
      previewHead: headText,
      previewTail: tailText,
    });
  }

  /**
   * Bounded O(1)-memory byte-range reader for any blob on disk.
   */
  readBlobByteRange(
    blob: BlobRecord,
    opts: { startByte?: number; maxBytes?: number } = {},
  ): {
    text: string;
    startByte: number;
    endByte: number;
    totalBytes: number;
    hasMore: boolean;
  } {
    const absPath = this.resolveBlobPath(blob);
    if (!fs.existsSync(absPath)) {
      throw new ObjectStoreError(404, 'BLOB_FILE_MISSING', 'Blob file no longer exists on disk');
    }
    const stat = fs.statSync(absPath);
    const totalBytes = stat.size;
    const startByte = Math.max(0, Math.min(totalBytes, Math.floor(opts.startByte ?? 0)));
    const maxBytes = Math.max(256, Math.min(64 * 1024, Math.floor(opts.maxBytes ?? DEFAULT_MAX_READ_BYTES)));
    const toRead = Math.min(maxBytes, Math.max(0, totalBytes - startByte));
    const buf = Buffer.alloc(toRead);
    if (toRead > 0) {
      const fd = fs.openSync(absPath, 'r');
      try {
        fs.readSync(fd, buf, 0, toRead, startByte);
      } finally {
        fs.closeSync(fd);
      }
    }
    const endByte = startByte + toRead;
    return {
      text: buf.toString('utf8'),
      startByte,
      endByte,
      totalBytes,
      hasMore: endByte < totalBytes,
    };
  }

  /**
   * Streaming bounded line/tail/query reader over a text blob (O(1) memory even on 64 MiB files).
   */
  async readBlobTextRange(
    blob: BlobRecord,
    opts: {
      startLine?: number;
      endLine?: number;
      tailLines?: number;
      query?: string;
      maxBytes?: number;
    } = {},
  ): Promise<{
    text: string;
    startLine: number;
    endLine: number;
    totalLines: number;
    totalBytes: number;
    truncated: boolean;
    matches?: Array<{ line: number; text: string; byteOffset: number }>;
  }> {
    const absPath = this.resolveBlobPath(blob);
    if (!fs.existsSync(absPath)) {
      throw new ObjectStoreError(404, 'BLOB_FILE_MISSING', 'Blob file no longer exists on disk');
    }
    const maxBytes = Math.max(512, Math.min(64 * 1024, Math.floor(opts.maxBytes ?? DEFAULT_MAX_READ_BYTES)));
    const totalBytes = fs.statSync(absPath).size;

    const decoder = new StringDecoder('utf8');
    let carry = '';
    let lineNo = 0;
    let byteCursor = 0;
    let totalLines = 0;

    const wantQuery = opts.query?.trim().toLowerCase() || '';
    const wantTail =
      typeof opts.tailLines === 'number' && opts.tailLines > 0
        ? Math.min(200, Math.floor(opts.tailLines))
        : 0;
    const reqStartLine = Math.max(1, Math.floor(opts.startLine ?? 1));
    const reqEndLine =
      typeof opts.endLine === 'number' && opts.endLine >= reqStartLine
        ? Math.floor(opts.endLine)
        : reqStartLine + 199;

    const collectedLines: Array<{ line: number; text: string }> = [];
    let collectedBytes = 0;
    let truncated = false;
    const tailRing: Array<{ line: number; text: string }> = [];
    const matches: Array<{ line: number; text: string; byteOffset: number }> = [];

    const processLine = (rawLine: string, lineByteLen: number) => {
      lineNo += 1;
      totalLines = lineNo;
      const cleanLine = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
      const lineStartOffset = byteCursor;
      byteCursor += lineByteLen;

      if (wantQuery) {
        if (matches.length < 25 && cleanLine.toLowerCase().includes(wantQuery)) {
          matches.push({
            line: lineNo,
            text: cleanLine.slice(0, 400),
            byteOffset: lineStartOffset,
          });
        }
        return;
      }

      if (wantTail > 0) {
        tailRing.push({ line: lineNo, text: cleanLine });
        if (tailRing.length > wantTail) {
          tailRing.shift();
        }
        return;
      }

      if (lineNo >= reqStartLine && lineNo <= reqEndLine) {
        const pieceBytes = Buffer.byteLength(cleanLine, 'utf8') + 1;
        if (collectedBytes + pieceBytes <= maxBytes) {
          collectedLines.push({ line: lineNo, text: cleanLine });
          collectedBytes += pieceBytes;
        } else {
          truncated = true;
        }
      }
    };

    await new Promise<void>((resolve, reject) => {
      const rs = fs.createReadStream(absPath, { highWaterMark: 64 * 1024 });
      rs.on('data', (chunk) => {
        const text = decoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        const combined = carry + text;
        const parts = combined.split('\n');
        carry = parts.pop() ?? '';
        for (const p of parts) {
          processLine(p, Buffer.byteLength(p, 'utf8') + 1);
        }
      });
      rs.on('error', reject);
      rs.on('end', () => {
        const rem = carry + decoder.end();
        if (rem.length > 0 || totalLines === 0) {
          processLine(rem, Buffer.byteLength(rem, 'utf8'));
        }
        resolve();
      });
    });

    if (wantQuery) {
      const formatted = matches.map((m) => `L${m.line}: ${m.text}`).join('\n');
      return {
        text: formatted,
        startLine: matches[0]?.line ?? 0,
        endLine: matches[matches.length - 1]?.line ?? 0,
        totalLines,
        totalBytes,
        truncated: matches.length >= 25,
        matches,
      };
    }

    if (wantTail > 0) {
      let out = '';
      let startL = tailRing[0]?.line ?? 0;
      const endL = tailRing[tailRing.length - 1]?.line ?? 0;
      const kept: string[] = [];
      let used = 0;
      for (let i = tailRing.length - 1; i >= 0; i -= 1) {
        const entry = tailRing[i];
        const b = Buffer.byteLength(entry.text, 'utf8') + 1;
        if (used + b > maxBytes) {
          truncated = true;
          break;
        }
        kept.unshift(entry.text);
        startL = entry.line;
        used += b;
      }
      out = kept.join('\n');
      return {
        text: out,
        startLine: startL,
        endLine: endL,
        totalLines,
        totalBytes,
        truncated,
      };
    }

    return {
      text: collectedLines.map((l) => l.text).join('\n'),
      startLine: collectedLines[0]?.line ?? reqStartLine,
      endLine: collectedLines[collectedLines.length - 1]?.line ?? reqStartLine,
      totalLines,
      totalBytes,
      truncated,
    };
  }
}
