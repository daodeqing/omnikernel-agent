import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { OmniDatabase } from '../storage/database.js';
import type { WorktreeInfo } from '../types.js';

const execFileAsync = promisify(execFile);

const WORKTREES_KV_KEY = 'worktrees';
const WORKTREES_META_KV_KEY = 'worktrees_meta';
const DEFAULT_MAX_TOTAL_BYTES = 4 * 1024 * 1024 * 1024; // 4 GiB
const DEFAULT_MAX_WORKTREES = 16;
const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const ENV_COPY_WHITELIST = ['.env', '.env.local'] as const;

export interface WorktreeManagerOptions {
  maxTotalBytes?: number;
  maxWorktrees?: number;
  ttlMs?: number;
  worktreeRootDir?: string;
  onEvent?: (sessionId: string, info: WorktreeInfo) => void;
}

export interface CreateWorktreeInput {
  sessionId: string;
  workspaceDir: string;
  baseBranch?: string;
  branchName?: string;
  id?: string;
  copyEnv?: boolean;
  linkNodeModules?: boolean;
}

export interface GcWorktreesOptions {
  maxTotalBytes?: number;
  maxWorktrees?: number;
  ttlMs?: number;
  forceAllIdle?: boolean;
  workspaceDir?: string;
}

export interface GcWorktreesResult {
  pruned: WorktreeInfo[];
  remaining: WorktreeInfo[];
  freedBytes: number;
}

interface WorktreeMetaEntry {
  repoRoot: string;
}

async function runGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-C', cwd, ...args], {
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  });
  return stdout.trim();
}

function computeDirectoryDiskBytes(dirPath: string): number {
  if (!fs.existsSync(dirPath)) {
    return 0;
  }

  let total = 0;
  const stack: string[] = [dirPath];

  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      // Never follow symlinks / NTFS junctions (e.g. linked node_modules)
      if (entry.isSymbolicLink()) {
        continue;
      }
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile()) {
        try {
          total += fs.statSync(fullPath).size;
        } catch {
          // Ignore transient unreadable file
        }
      }
    }
  }

  return total;
}

function inferRepoRootFromWorktreeDir(worktreePath: string): string | null {
  const dotGitPath = path.join(worktreePath, '.git');
  try {
    if (!fs.existsSync(dotGitPath)) {
      return null;
    }
    const stat = fs.statSync(dotGitPath);
    if (!stat.isFile()) {
      return null;
    }
    const content = fs.readFileSync(dotGitPath, 'utf8');
    const match = /^gitdir:\s*(.+)$/im.exec(content);
    if (!match) {
      return null;
    }
    const gitdir = path.resolve(worktreePath, match[1].trim());
    // Typical worktree gitdir: <repoRoot>/.git/worktrees/<name>
    const marker = `${path.sep}.git${path.sep}worktrees${path.sep}`;
    const idx = gitdir.indexOf(marker);
    if (idx !== -1) {
      return gitdir.slice(0, idx);
    }
  } catch {
    // Ignore parse error
  }
  return null;
}

export class WorktreeManager {
  private readonly db: OmniDatabase;
  private readonly worktreeRootDir: string;
  private readonly maxTotalBytes: number;
  private readonly maxWorktrees: number;
  private readonly ttlMs: number;
  private readonly onEvent?: (sessionId: string, info: WorktreeInfo) => void;

  constructor(db: OmniDatabase, dataDir: string, options: WorktreeManagerOptions = {}) {
    this.db = db;
    const baseDataDir = dataDir === ':memory:' ? process.cwd() : path.resolve(dataDir);
    this.worktreeRootDir = path.resolve(
      options.worktreeRootDir || path.join(baseDataDir, 'worktrees'),
    );
    this.maxTotalBytes =
      typeof options.maxTotalBytes === 'number' && options.maxTotalBytes > 0
        ? options.maxTotalBytes
        : DEFAULT_MAX_TOTAL_BYTES;
    this.maxWorktrees =
      typeof options.maxWorktrees === 'number' && options.maxWorktrees >= 1
        ? Math.floor(options.maxWorktrees)
        : DEFAULT_MAX_WORKTREES;
    this.ttlMs =
      typeof options.ttlMs === 'number' && options.ttlMs >= 0
        ? options.ttlMs
        : DEFAULT_TTL_MS;
    this.onEvent = options.onEvent;
  }

  private loadWorktrees(): WorktreeInfo[] {
    const raw = this.db.getSetting<WorktreeInfo[]>(WORKTREES_KV_KEY, []);
    return Array.isArray(raw) ? raw : [];
  }

  private saveWorktrees(items: WorktreeInfo[]): void {
    this.db.setSetting(WORKTREES_KV_KEY, items);
  }

  private loadMeta(): Record<string, WorktreeMetaEntry> {
    const raw = this.db.getSetting<Record<string, WorktreeMetaEntry>>(WORKTREES_META_KV_KEY, {});
    return raw && typeof raw === 'object' ? raw : {};
  }

  private saveMeta(meta: Record<string, WorktreeMetaEntry>): void {
    this.db.setSetting(WORKTREES_META_KV_KEY, meta);
  }

  listWorktrees(sessionId?: string): WorktreeInfo[] {
    const all = this.loadWorktrees();
    const filtered = sessionId ? all.filter((w) => w.sessionId === sessionId) : all;
    return filtered.map((w) => ({ ...w }));
  }

  getWorktree(idOrSessionId: string): WorktreeInfo | undefined {
    const all = this.loadWorktrees();
    const byId = all.find((w) => w.id === idOrSessionId);
    if (byId) {
      return { ...byId };
    }
    const bySession = all.find(
      (w) => w.sessionId === idOrSessionId && w.status !== 'pruned',
    );
    return bySession ? { ...bySession } : undefined;
  }

  async ensureWorktree(input: CreateWorktreeInput): Promise<WorktreeInfo> {
    const existing = this.loadWorktrees().find(
      (w) =>
        w.sessionId === input.sessionId &&
        w.status !== 'pruned' &&
        fs.existsSync(w.worktreePath),
    );
    if (existing) {
      return this.touchWorktree(existing.id) ?? existing;
    }
    return this.createWorktree(input);
  }

  async createWorktree(input: CreateWorktreeInput): Promise<WorktreeInfo> {
    const resolvedWorkspace = path.resolve(input.workspaceDir);
    let repoRoot: string;
    try {
      repoRoot = await runGit(resolvedWorkspace, ['rev-parse', '--show-toplevel']);
    } catch {
      throw new Error(`Not a git repository: ${resolvedWorkspace}`);
    }

    try {
      await runGit(repoRoot, ['rev-parse', '--verify', 'HEAD']);
    } catch {
      throw new Error(
        `Repository at ${repoRoot} has no commits (HEAD not found); commit files before creating a worktree`,
      );
    }

    let baseBranch = input.baseBranch?.trim() || '';
    if (!baseBranch) {
      try {
        const abbrev = await runGit(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
        baseBranch = abbrev && abbrev !== 'HEAD' ? abbrev : await runGit(repoRoot, ['rev-parse', '--short', 'HEAD']);
      } catch {
        baseBranch = 'HEAD';
      }
    }

    const id =
      input.id?.trim().replace(/[^A-Za-z0-9_-]/g, '_') ||
      crypto.randomUUID().slice(0, 8);
    const branchName = input.branchName?.trim() || `omnikernel-wt-${id}`;
    const worktreePath = path.join(this.worktreeRootDir, id);

    fs.mkdirSync(this.worktreeRootDir, { recursive: true });
    if (fs.existsSync(worktreePath)) {
      throw new Error(`Worktree directory already exists: ${worktreePath}`);
    }

    await runGit(repoRoot, [
      'worktree',
      'add',
      '-b',
      branchName,
      worktreePath,
      baseBranch,
    ]);

    let linkedNodeModules = false;
    let linkType: WorktreeInfo['linkType'] = 'none';

    if (input.linkNodeModules !== false) {
      const candidateNodeModules = [
        path.join(repoRoot, 'node_modules'),
        path.join(resolvedWorkspace, 'node_modules'),
      ];
      const srcNodeModules = candidateNodeModules.find(
        (candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isDirectory(),
      );
      const dstNodeModules = path.join(worktreePath, 'node_modules');

      if (srcNodeModules && !fs.existsSync(dstNodeModules)) {
        const symlinkType = process.platform === 'win32' ? 'junction' : 'dir';
        fs.symlinkSync(srcNodeModules, dstNodeModules, symlinkType);
        linkedNodeModules = true;
        linkType = process.platform === 'win32' ? 'junction' : 'symlink';
      }

      // Also link web/node_modules if present in monorepo layout
      const srcWebModules = path.join(repoRoot, 'web', 'node_modules');
      const dstWebDir = path.join(worktreePath, 'web');
      const dstWebModules = path.join(dstWebDir, 'node_modules');
      if (
        fs.existsSync(srcWebModules) &&
        fs.existsSync(dstWebDir) &&
        !fs.existsSync(dstWebModules)
      ) {
        try {
          const symlinkType = process.platform === 'win32' ? 'junction' : 'dir';
          fs.symlinkSync(srcWebModules, dstWebModules, symlinkType);
        } catch {
          // Best-effort secondary link
        }
      }
    }

    if (input.copyEnv !== false) {
      const envSourceDirs =
        repoRoot === resolvedWorkspace ? [repoRoot] : [repoRoot, resolvedWorkspace];
      for (const envName of ENV_COPY_WHITELIST) {
        const dstEnv = path.join(worktreePath, envName);
        if (fs.existsSync(dstEnv)) {
          continue;
        }
        for (const srcDir of envSourceDirs) {
          const srcEnv = path.join(srcDir, envName);
          if (fs.existsSync(srcEnv) && fs.statSync(srcEnv).isFile()) {
            fs.copyFileSync(srcEnv, dstEnv);
            break;
          }
        }
      }
    }

    const now = Date.now();
    const diskUsageBytes = computeDirectoryDiskBytes(worktreePath);
    const info: WorktreeInfo = {
      id,
      sessionId: input.sessionId,
      branchName,
      worktreePath,
      baseBranch,
      linkedNodeModules,
      linkType,
      diskUsageBytes,
      createdAt: now,
      lastAccessedAt: now,
      status: 'active',
    };

    const existing = this.loadWorktrees().filter((w) => w.id !== id);
    existing.push(info);
    this.saveWorktrees(existing);

    const meta = this.loadMeta();
    meta[id] = { repoRoot };
    this.saveMeta(meta);

    this.onEvent?.(input.sessionId, info);
    return { ...info };
  }

  touchWorktree(id: string): WorktreeInfo | undefined {
    const all = this.loadWorktrees();
    const idx = all.findIndex((w) => w.id === id);
    if (idx === -1) {
      return undefined;
    }

    const current = all[idx];
    const updated: WorktreeInfo = {
      ...current,
      lastAccessedAt: Date.now(),
      diskUsageBytes: computeDirectoryDiskBytes(current.worktreePath),
    };
    all[idx] = updated;
    this.saveWorktrees(all);
    return { ...updated };
  }

  setWorktreeStatus(id: string, status: 'active' | 'idle'): WorktreeInfo | undefined {
    const all = this.loadWorktrees();
    const idx = all.findIndex((w) => w.id === id);
    if (idx === -1) {
      return undefined;
    }

    const updated: WorktreeInfo = {
      ...all[idx],
      status,
      lastAccessedAt: Date.now(),
    };
    all[idx] = updated;
    this.saveWorktrees(all);
    this.onEvent?.(updated.sessionId, updated);
    return { ...updated };
  }

  private async destroyWorktreeOnDisk(
    info: WorktreeInfo,
    repoRootHint?: string | null,
    deleteBranch = true,
  ): Promise<void> {
    const meta = this.loadMeta();
    const repoRoot =
      repoRootHint ||
      meta[info.id]?.repoRoot ||
      inferRepoRootFromWorktreeDir(info.worktreePath);

    if (repoRoot && fs.existsSync(repoRoot)) {
      try {
        await runGit(repoRoot, ['worktree', 'remove', '--force', info.worktreePath]);
      } catch {
        // Fall back to direct removal + git worktree prune
      }
      try {
        await runGit(repoRoot, ['worktree', 'prune']);
      } catch {
        // Ignore prune failure
      }
      if (deleteBranch && info.branchName.startsWith('omnikernel-wt-')) {
        try {
          await runGit(repoRoot, ['branch', '-D', info.branchName]);
        } catch {
          // Ignore branch deletion failure (e.g., checked out or missing)
        }
      }
    }

    if (fs.existsSync(info.worktreePath)) {
      fs.rmSync(info.worktreePath, { recursive: true, force: true });
    }
  }

  async removeWorktree(
    id: string,
    options: { workspaceDir?: string; deleteBranch?: boolean } = {},
  ): Promise<boolean> {
    const all = this.loadWorktrees();
    const idx = all.findIndex((w) => w.id === id);
    if (idx === -1) {
      return false;
    }

    const target = all[idx];
    let repoHint: string | null = null;
    if (options.workspaceDir) {
      try {
        repoHint = await runGit(path.resolve(options.workspaceDir), [
          'rev-parse',
          '--show-toplevel',
        ]);
      } catch {
        repoHint = null;
      }
    }

    await this.destroyWorktreeOnDisk(target, repoHint, options.deleteBranch ?? true);

    const prunedRecord: WorktreeInfo = { ...target, status: 'pruned' };
    all.splice(idx, 1);
    this.saveWorktrees(all);

    const meta = this.loadMeta();
    delete meta[id];
    this.saveMeta(meta);

    this.onEvent?.(target.sessionId, prunedRecord);
    return true;
  }

  async gcWorktrees(options: GcWorktreesOptions = {}): Promise<GcWorktreesResult> {
    const effectiveMaxBytes =
      typeof options.maxTotalBytes === 'number' && options.maxTotalBytes >= 0
        ? options.maxTotalBytes
        : this.maxTotalBytes;
    const effectiveMaxWorktrees =
      typeof options.maxWorktrees === 'number' && options.maxWorktrees >= 0
        ? Math.floor(options.maxWorktrees)
        : this.maxWorktrees;
    const effectiveTtlMs =
      typeof options.ttlMs === 'number' && options.ttlMs >= 0
        ? options.ttlMs
        : this.ttlMs;

    let repoHint: string | null = null;
    if (options.workspaceDir) {
      try {
        repoHint = await runGit(path.resolve(options.workspaceDir), [
          'rev-parse',
          '--show-toplevel',
        ]);
      } catch {
        repoHint = null;
      }
    }

    const now = Date.now();
    const meta = this.loadMeta();
    const entries = this.loadWorktrees().map((w) => ({
      ...w,
      diskUsageBytes: computeDirectoryDiskBytes(w.worktreePath),
    }));

    const pruned: WorktreeInfo[] = [];
    const surviving: WorktreeInfo[] = [];
    let freedBytes = 0;

    // Pass 1: missing paths, TTL expired, or forceAllIdle
    for (const item of entries) {
      const missingOnDisk = !fs.existsSync(item.worktreePath);
      const expired = now - item.lastAccessedAt > effectiveTtlMs;
      const idleEvict = Boolean(options.forceAllIdle && item.status === 'idle');

      if (missingOnDisk || expired || idleEvict || item.status === 'pruned') {
        const bytes = item.diskUsageBytes ?? 0;
        await this.destroyWorktreeOnDisk(item, repoHint);
        const prunedItem: WorktreeInfo = { ...item, status: 'pruned' };
        pruned.push(prunedItem);
        freedBytes += bytes;
        delete meta[item.id];
        this.onEvent?.(item.sessionId, prunedItem);
      } else {
        surviving.push(item);
      }
    }

    // Pass 2: enforce maxWorktrees & maxTotalBytes (LRU order, idle preferred first)
    const getTotalBytes = (list: WorktreeInfo[]): number =>
      list.reduce((sum, w) => sum + (w.diskUsageBytes ?? 0), 0);

    if (
      surviving.length > effectiveMaxWorktrees ||
      getTotalBytes(surviving) > effectiveMaxBytes
    ) {
      surviving.sort((a, b) => {
        if (a.status !== b.status) {
          return a.status === 'idle' ? -1 : 1;
        }
        return a.lastAccessedAt - b.lastAccessedAt;
      });

      while (
        surviving.length > 0 &&
        (surviving.length > effectiveMaxWorktrees ||
          getTotalBytes(surviving) > effectiveMaxBytes)
      ) {
        const victim = surviving.shift()!;
        const bytes = victim.diskUsageBytes ?? 0;
        await this.destroyWorktreeOnDisk(victim, repoHint);
        const prunedItem: WorktreeInfo = { ...victim, status: 'pruned' };
        pruned.push(prunedItem);
        freedBytes += bytes;
        delete meta[victim.id];
        this.onEvent?.(victim.sessionId, prunedItem);
      }
    }

    this.saveWorktrees(surviving);
    this.saveMeta(meta);

    return {
      pruned,
      remaining: surviving.map((w) => ({ ...w })),
      freedBytes,
    };
  }

  async mergeWorktreeToBase(
    id: string,
    repoPathHint?: string,
    commitMessage?: string,
  ): Promise<{
    ok: boolean;
    mergedBranch: string;
    baseBranch: string;
    summary: string;
  }> {
    const worktrees = this.loadWorktrees();
    const target = worktrees.find((w) => w.id === id);
    if (!target) {
      throw new Error(`Worktree not found: ${id}`);
    }
    if (!fs.existsSync(target.worktreePath)) {
      throw new Error(`Worktree directory missing: ${target.worktreePath}`);
    }

    const meta = this.loadMeta();
    let baseRepoDir = repoPathHint
      ? path.resolve(repoPathHint)
      : meta[target.id]?.repoRoot || inferRepoRootFromWorktreeDir(target.worktreePath);

    if (!baseRepoDir || !fs.existsSync(baseRepoDir)) {
      try {
        const commonDirRaw = await runGit(target.worktreePath, ['rev-parse', '--git-common-dir']);
        const resolvedCommon = path.isAbsolute(commonDirRaw)
          ? commonDirRaw
          : path.resolve(target.worktreePath, commonDirRaw);
        baseRepoDir = path.dirname(resolvedCommon);
      } catch {
        throw new Error(`Unable to locate base repository for worktree ${target.id}`);
      }
    }

    const baseDirtyStatus = await runGit(baseRepoDir, ['status', '--porcelain']);
    if (baseDirtyStatus.length > 0) {
      throw new Error(
        'Main repository has uncommitted changes; commit or stash them before merging worktree.',
      );
    }

    const dirtyStatus = await runGit(target.worktreePath, ['status', '--porcelain']);
    let committedWorktreeChanges = false;
    if (dirtyStatus.length > 0) {
      const candidateFilesRaw = await runGit(target.worktreePath, [
        'ls-files',
        '--modified',
        '--deleted',
        '--others',
        '--exclude-standard',
      ]);
      const safePaths = candidateFilesRaw
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((relPath) => {
          if (!relPath) return false;
          const norm = relPath.replace(/\\/g, '/');
          const base = path.posix.basename(norm);
          if (base === '.env' || base.startsWith('.env.') || base.endsWith('.secret')) {
            return false;
          }
          if (norm === 'node_modules' || norm.startsWith('node_modules/') || norm.includes('/node_modules/')) {
            return false;
          }
          return true;
        });

      if (safePaths.length > 0) {
        await runGit(target.worktreePath, ['add', '-A', '--', ...safePaths]);
      }
      const afterExcludeDirty = await runGit(target.worktreePath, [
        'diff',
        '--cached',
        '--name-only',
      ]);
      if (afterExcludeDirty.length > 0) {
        const existingName = await runGit(target.worktreePath, ['config', 'user.name']).catch(
          () => '',
        );
        const existingEmail = await runGit(target.worktreePath, ['config', 'user.email']).catch(
          () => '',
        );
        const commitArgs = [
          ...(existingName ? [] : ['-c', 'user.name=OmniKernel Agent']),
          ...(existingEmail ? [] : ['-c', 'user.email=agent@omnikernel.local']),
          'commit',
          '-m',
          commitMessage?.trim() || `Worktree changes (${target.branchName})`,
        ];
        await runGit(target.worktreePath, commitArgs);
        committedWorktreeChanges = true;
      }
    }

    const aheadCountRaw = await runGit(baseRepoDir, [
      'rev-list',
      '--count',
      `${target.baseBranch}..${target.branchName}`,
    ]).catch(() => '1');
    const aheadCount = Number(aheadCountRaw) || 0;
    if (aheadCount === 0 && !committedWorktreeChanges) {
      target.lastAccessedAt = Date.now();
      this.saveWorktrees(worktrees);
      return {
        ok: true,
        mergedBranch: target.branchName,
        baseBranch: target.baseBranch,
        summary: `Branch ${target.branchName} has no new changes compared to ${target.baseBranch}.`,
      };
    }

    const originalBaseBranch = await runGit(baseRepoDir, ['rev-parse', '--abbrev-ref', 'HEAD']);
    let switchedBranch = false;
    if (originalBaseBranch !== target.baseBranch && target.baseBranch && target.baseBranch !== 'HEAD') {
      await runGit(baseRepoDir, ['checkout', target.baseBranch]);
      switchedBranch = true;
    }

    try {
      const existingName = await runGit(baseRepoDir, ['config', 'user.name']).catch(() => '');
      const existingEmail = await runGit(baseRepoDir, ['config', 'user.email']).catch(() => '');
      await runGit(baseRepoDir, [
        ...(existingName ? [] : ['-c', 'user.name=OmniKernel Agent']),
        ...(existingEmail ? [] : ['-c', 'user.email=agent@omnikernel.local']),
        'merge',
        '--no-ff',
        target.branchName,
        '-m',
        `Merge ${target.branchName} into ${target.baseBranch}`,
      ]);
    } catch (err) {
      await runGit(baseRepoDir, ['merge', '--abort']).catch(() => '');
      if (switchedBranch && originalBaseBranch && originalBaseBranch !== 'HEAD') {
        await runGit(baseRepoDir, ['checkout', originalBaseBranch]).catch(() => '');
      }
      throw new Error(
        `Git merge conflict merging ${target.branchName} into ${target.baseBranch}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }

    target.lastAccessedAt = Date.now();
    this.saveWorktrees(worktrees);
    this.onEvent?.(target.sessionId, target);

    return {
      ok: true,
      mergedBranch: target.branchName,
      baseBranch: target.baseBranch,
      summary: `Merged ${target.branchName} (${Math.max(1, aheadCount)} commit(s)) into ${target.baseBranch}.`,
    };
  }

  getDiskStats(): {
    totalBytes: number;
    count: number;
    maxTotalBytes: number;
    maxWorktrees: number;
  } {
    const all = this.loadWorktrees();
    let totalBytes = 0;
    for (const w of all) {
      totalBytes += computeDirectoryDiskBytes(w.worktreePath);
    }
    return {
      totalBytes,
      count: all.length,
      maxTotalBytes: this.maxTotalBytes,
      maxWorktrees: this.maxWorktrees,
    };
  }
}
