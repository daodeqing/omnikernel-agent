import { containsCredential } from './credential-guard';
import type { BootstrapPayload, CheckpointRecord, MessageRecord } from '../../../src/types';

export interface CachedTreeEntry {
  sessionId: string;
  activeLeafId: string | null;
  nodes: MessageRecord[];
  checkpoints: CheckpointRecord[];
  updatedAt: number;
}

export interface CachedDraftEntry {
  sessionId: string;
  content: string;
  updatedAt: number;
}

const DB_NAME = 'omnikernel-cache-v1';
const DB_VERSION = 2;
const STORE_BOOTSTRAP = 'bootstrap';
const STORE_TREES = 'trees';
const STORE_DRAFTS = 'drafts';

const memoryFallback = {
  bootstrap: null as BootstrapPayload | null,
  trees: new Map<string, CachedTreeEntry>(),
  drafts: new Map<string, CachedDraftEntry>(),
};

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        // The original startup snapshot contained gateway credentials. Preserve trees and drafts.
        if (db.objectStoreNames.contains(STORE_BOOTSTRAP)) db.deleteObjectStore(STORE_BOOTSTRAP);
        if (!db.objectStoreNames.contains(STORE_BOOTSTRAP)) {
          db.createObjectStore(STORE_BOOTSTRAP, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_TREES)) {
          db.createObjectStore(STORE_TREES, { keyPath: 'sessionId' });
        }
        if (!db.objectStoreNames.contains(STORE_DRAFTS)) {
          db.createObjectStore(STORE_DRAFTS, { keyPath: 'sessionId' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

async function idbGet<T>(storeName: string, key: string): Promise<T | null> {
  const db = await openCacheDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const req = store.get(key);
      req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPut(storeName: string, value: unknown): Promise<void> {
  const db = await openCacheDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(value);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function getCachedBootstrap(): Promise<BootstrapPayload | null> {
  if (memoryFallback.bootstrap) return memoryFallback.bootstrap;
  const row = await idbGet<{ id: string; data: BootstrapPayload }>(STORE_BOOTSTRAP, 'latest');
  if (row?.data) {
    memoryFallback.bootstrap = row.data;
    return row.data;
  }
  return null;
}

export async function setCachedBootstrap(payload: BootstrapPayload): Promise<void> {
  const data = {
    ...payload,
    spaces: payload.spaces.map(space => ({ ...space, memory_bank_md: '', project_instructions: '' })),
    approvals: [], // Pending actions are live state, never restore stale authorization buttons.
    settings: {
      ...payload.settings, conversation: undefined,
      desktop: payload.settings.desktop && { ...payload.settings.desktop, independentFolder: '', localName: '' },
      gateways: payload.settings.gateways.map((ep) => ({ ...ep, apiKeys: [], lastError: undefined })),
    },
  };
  memoryFallback.bootstrap = data;
  await idbPut(STORE_BOOTSTRAP, { id: 'latest', data, updatedAt: Date.now() });
}

export async function getCachedTree(sessionId: string): Promise<CachedTreeEntry | null> {
  const mem = memoryFallback.trees.get(sessionId);
  if (mem) return mem;
  const row = await idbGet<CachedTreeEntry>(STORE_TREES, sessionId);
  if (row) {
    memoryFallback.trees.set(sessionId, row);
    return row;
  }
  return null;
}

export async function setCachedTree(entry: Omit<CachedTreeEntry, 'updatedAt'>): Promise<void> {
  const full: CachedTreeEntry = { ...entry, updatedAt: Date.now() };
  memoryFallback.trees.set(entry.sessionId, full);
  await idbPut(STORE_TREES, full);
}

export async function getCachedDraft(sessionId: string): Promise<string> {
  const mem = memoryFallback.drafts.get(sessionId);
  if (mem) return mem.content;
  const row = await idbGet<CachedDraftEntry>(STORE_DRAFTS, sessionId);
  if (row && containsCredential(row.content)) {
    await setCachedDraft(sessionId, '');
    return '';
  }
  if (row) {
    memoryFallback.drafts.set(sessionId, row);
    return row.content;
  }
  return '';
}

export async function setCachedDraft(sessionId: string, content: string): Promise<void> {
  const entry: CachedDraftEntry = { sessionId, content: containsCredential(content) ? '' : content, updatedAt: Date.now() };
  memoryFallback.drafts.set(sessionId, entry);
  await idbPut(STORE_DRAFTS, entry);
}
