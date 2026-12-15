import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  GitDiffFile,
  GitDiffHunk,
  GitDiffHunkLine,
  GitDiffResult,
} from '../types.js';

const execFileAsync = promisify(execFile);

const MAX_UNTRACKED_DIFF_BYTES = 64 * 1024;
const GIT_MAX_BUFFER_BYTES = 16 * 1024 * 1024;

export class GitDiffError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'GitDiffError';
    this.status = status;
  }
}

interface ParsedDiffFile {
  filePath: string;
  statusHint?: GitDiffFile['status'];
  binary: boolean;
  additions: number;
  deletions: number;
  hunks: GitDiffHunk[];
}

interface StatusEntry {
  xy: string;
  x: string;
  y: string;
  repoRelPath: string;
  status: GitDiffFile['status'];
}

async function runGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-C', cwd, ...args], {
    windowsHide: true,
    maxBuffer: GIT_MAX_BUFFER_BYTES,
    encoding: 'utf8',
  });
  return stdout;
}

function safeRealpath(targetPath: string): string {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

function isPathInside(parentDir: string, targetPath: string): boolean {
  const rel = path.relative(parentDir, targetPath);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function resolveNearestExistingRealpath(targetPath: string): string | null {
  let current = targetPath;
  const segments: string[] = [];

  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    segments.unshift(path.basename(current));
    current = parent;
  }

  try {
    const baseReal = fs.realpathSync(current);
    return segments.length > 0 ? path.join(baseReal, ...segments) : baseReal;
  } catch {
    return null;
  }
}

function stripDiffPrefix(raw: string, prefix: 'a/' | 'b/'): string {
  let clean = raw.trim();
  if (clean.startsWith('"') && clean.endsWith('"') && clean.length >= 2) {
    clean = clean.slice(1, -1);
  }
  if (clean.startsWith(prefix)) {
    return clean.slice(prefix.length);
  }
  return clean;
}

function parseDiffHeaderFallbackPath(line: string): string {
  const rest = line.slice('diff --git '.length);
  const splitIdx = rest.indexOf(' b/');
  if (splitIdx !== -1) {
    return stripDiffPrefix(rest.slice(splitIdx + 1), 'b/');
  }
  const parts = rest.split(' ');
  if (parts.length >= 2) {
    return stripDiffPrefix(parts[parts.length - 1], 'b/');
  }
  return stripDiffPrefix(rest, 'a/');
}

function parseUnifiedDiff(diffOutput: string): ParsedDiffFile[] {
  if (!diffOutput) {
    return [];
  }

  const rawLines = diffOutput.split(/\r?\n/);
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }

  const files: ParsedDiffFile[] = [];
  let currentFile: ParsedDiffFile | null = null;
  let currentHunk: GitDiffHunk | null = null;
  let curOld = 0;
  let curNew = 0;
  let oldRemaining = 0;
  let newRemaining = 0;

  const flushHunk = () => {
    if (currentFile && currentHunk) {
      currentFile.hunks.push(currentHunk);
      currentHunk = null;
    }
  };

  const flushFile = () => {
    flushHunk();
    if (currentFile && currentFile.filePath) {
      files.push(currentFile);
    }
    currentFile = null;
  };

  for (const line of rawLines) {
    const insideActiveHunk =
      currentHunk !== null && (oldRemaining > 0 || newRemaining > 0);

    if (!insideActiveHunk && line.startsWith('diff --git ')) {
      flushFile();
      currentFile = {
        filePath: parseDiffHeaderFallbackPath(line),
        binary: false,
        additions: 0,
        deletions: 0,
        hunks: [],
      };
      continue;
    }

    if (!currentFile) {
      continue;
    }

    if (!insideActiveHunk && line.startsWith('\\') && currentHunk === null) {
      const prevHunk = currentFile.hunks[currentFile.hunks.length - 1];
      if (prevHunk) {
        prevHunk.lines.push({ kind: 'meta', text: line });
      }
      continue;
    }

    if (!insideActiveHunk) {
      if (line.startsWith('new file mode ')) {
        currentFile.statusHint = 'added';
        continue;
      }
      if (line.startsWith('deleted file mode ')) {
        currentFile.statusHint = 'deleted';
        continue;
      }
      if (line.startsWith('rename from ')) {
        currentFile.statusHint = 'renamed';
        continue;
      }
      if (line.startsWith('rename to ')) {
        currentFile.statusHint = 'renamed';
        currentFile.filePath = line.slice('rename to '.length).trim();
        continue;
      }
      if (line.startsWith('Binary files ') || line === 'GIT binary patch') {
        currentFile.binary = true;
        const binMatch = /^Binary files (.+) and (.+) differ$/.exec(line);
        if (binMatch) {
          const right = binMatch[2].trim();
          const left = binMatch[1].trim();
          if (right !== '/dev/null') {
            currentFile.filePath = stripDiffPrefix(right, 'b/');
          } else if (left !== '/dev/null') {
            currentFile.filePath = stripDiffPrefix(left, 'a/');
          }
        }
        continue;
      }
      if (line.startsWith('--- ')) {
        const oldPath = line.slice(4).trim();
        if (oldPath !== '/dev/null' && !currentFile.filePath) {
          currentFile.filePath = stripDiffPrefix(oldPath, 'a/');
        } else if (oldPath !== '/dev/null' && currentFile.statusHint === 'deleted') {
          currentFile.filePath = stripDiffPrefix(oldPath, 'a/');
        }
        continue;
      }
      if (line.startsWith('+++ ')) {
        const newPath = line.slice(4).trim();
        if (newPath !== '/dev/null') {
          currentFile.filePath = stripDiffPrefix(newPath, 'b/');
        }
        continue;
      }

      const hunkMatch = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(line);
      if (hunkMatch) {
        flushHunk();
        const oldStart = Number(hunkMatch[1]);
        const oldLines = hunkMatch[2] !== undefined ? Number(hunkMatch[2]) : 1;
        const newStart = Number(hunkMatch[3]);
        const newLines = hunkMatch[4] !== undefined ? Number(hunkMatch[4]) : 1;

        currentHunk = {
          header: line,
          oldStart,
          oldLines,
          newStart,
          newLines,
          lines: [],
        };
        curOld = oldStart;
        curNew = newStart;
        oldRemaining = oldLines;
        newRemaining = newLines;
        continue;
      }

      continue;
    }

    // Inside active hunk
    if (line.startsWith(' ')) {
      currentHunk!.lines.push({
        kind: 'context',
        text: line.slice(1),
        oldLine: curOld,
        newLine: curNew,
      });
      curOld += 1;
      curNew += 1;
      oldRemaining = Math.max(0, oldRemaining - 1);
      newRemaining = Math.max(0, newRemaining - 1);
    } else if (line.startsWith('+')) {
      currentHunk!.lines.push({
        kind: 'add',
        text: line.slice(1),
        newLine: curNew,
      });
      curNew += 1;
      newRemaining = Math.max(0, newRemaining - 1);
      currentFile.additions += 1;
    } else if (line.startsWith('-')) {
      currentHunk!.lines.push({
        kind: 'del',
        text: line.slice(1),
        oldLine: curOld,
      });
      curOld += 1;
      oldRemaining = Math.max(0, oldRemaining - 1);
      currentFile.deletions += 1;
    } else if (line.startsWith('\\')) {
      currentHunk!.lines.push({
        kind: 'meta',
        text: line,
      });
    } else if (line === '') {
      // Defensive handling for empty context lines if stripped by upstream
      currentHunk!.lines.push({
        kind: 'context',
        text: '',
        oldLine: curOld,
        newLine: curNew,
      });
      curOld += 1;
      curNew += 1;
      oldRemaining = Math.max(0, oldRemaining - 1);
      newRemaining = Math.max(0, newRemaining - 1);
    }

    if (oldRemaining === 0 && newRemaining === 0) {
      flushHunk();
    }
  }

  flushFile();
  return files;
}

function parsePorcelainStatus(statusOutput: string): StatusEntry[] {
  if (!statusOutput) {
    return [];
  }

  const lines = statusOutput.split(/\r?\n/);
  const entries: StatusEntry[] = [];

  for (const line of lines) {
    if (line.length < 4) {
      continue;
    }
    const xy = line.slice(0, 2);
    const x = xy[0] ?? ' ';
    const y = xy[1] ?? ' ';
    let rawPath = line.slice(3);

    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      const arrowIdx = rawPath.indexOf(' -> ');
      if (arrowIdx !== -1) {
        rawPath = rawPath.slice(arrowIdx + 4);
      }
    }

    if (rawPath.startsWith('"') && rawPath.endsWith('"') && rawPath.length >= 2) {
      rawPath = rawPath.slice(1, -1);
    }

    let status: GitDiffFile['status'] = 'modified';
    if (xy === '??') {
      status = 'untracked';
    } else if (x === 'A' || y === 'A') {
      status = 'added';
    } else if (x === 'D' || y === 'D') {
      status = 'deleted';
    } else if (x === 'R' || y === 'R') {
      status = 'renamed';
    }

    entries.push({
      xy,
      x,
      y,
      repoRelPath: rawPath,
      status,
    });
  }

  return entries;
}

async function buildUntrackedDiffFile(
  absFilePath: string,
  displayPath: string,
): Promise<GitDiffFile> {
  try {
    const stat = await fs.promises.lstat(absFilePath);
    if (!stat.isFile()) {
      return {
        filePath: displayPath,
        status: 'untracked',
        staged: false,
        additions: 0,
        deletions: 0,
        hunks: [],
      };
    }

    if (stat.size >= MAX_UNTRACKED_DIFF_BYTES) {
      return {
        filePath: displayPath,
        status: 'untracked',
        staged: false,
        additions: 0,
        deletions: 0,
        hunks: [
          {
            header: '@@ -0,0 +0,0 @@',
            oldStart: 0,
            oldLines: 0,
            newStart: 0,
            newLines: 0,
            lines: [
              {
                kind: 'meta',
                text: `Untracked file exceeds 64KB preview limit (${stat.size} bytes)`,
              },
            ],
          },
        ],
      };
    }

    const buf = await fs.promises.readFile(absFilePath);
    if (buf.includes(0)) {
      return {
        filePath: displayPath,
        status: 'untracked',
        staged: false,
        additions: 0,
        deletions: 0,
        hunks: [],
        binary: true,
      };
    }

    const text = buf.toString('utf8');
    if (text.length === 0) {
      return {
        filePath: displayPath,
        status: 'untracked',
        staged: false,
        additions: 0,
        deletions: 0,
        hunks: [],
      };
    }

    const normalized = text.endsWith('\n') ? text.slice(0, -1) : text;
    const rawLines = normalized.split(/\r?\n/);
    const hunkLines: GitDiffHunkLine[] = rawLines.map((lineText, idx) => ({
      kind: 'add',
      text: lineText,
      newLine: idx + 1,
    }));

    return {
      filePath: displayPath,
      status: 'untracked',
      staged: false,
      additions: rawLines.length,
      deletions: 0,
      hunks: [
        {
          header: `@@ -0,0 +1,${rawLines.length} @@`,
          oldStart: 0,
          oldLines: 0,
          newStart: 1,
          newLines: rawLines.length,
          lines: hunkLines,
        },
      ],
    };
  } catch {
    return {
      filePath: displayPath,
      status: 'untracked',
      staged: false,
      additions: 0,
      deletions: 0,
      hunks: [],
    };
  }
}

export async function getWorkspaceGitDiff(workspacePath: string): Promise<GitDiffResult> {
  const resolvedWorkspace = path.resolve(workspacePath);
  const nonRepoResult = (error?: string): GitDiffResult => ({
    isGitRepo: false,
    workspacePath: resolvedWorkspace,
    clean: true,
    files: [],
    totalAdditions: 0,
    totalDeletions: 0,
    ...(error ? { error } : {}),
  });

  if (!fs.existsSync(resolvedWorkspace)) {
    return nonRepoResult();
  }

  try {
    if (!fs.statSync(resolvedWorkspace).isDirectory()) {
      return nonRepoResult();
    }
  } catch {
    return nonRepoResult();
  }

  try {
    const insideRaw = await runGit(resolvedWorkspace, ['rev-parse', '--is-inside-work-tree']);
    if (insideRaw.trim() !== 'true') {
      return nonRepoResult();
    }
  } catch {
    return nonRepoResult();
  }

  let branch: string | undefined;
  try {
    const rawBranch = (await runGit(resolvedWorkspace, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
    if (rawBranch) {
      branch = rawBranch;
    }
  } catch {
    try {
      const symBranch = (await runGit(resolvedWorkspace, ['symbolic-ref', '--short', 'HEAD'])).trim();
      if (symBranch) {
        branch = symBranch;
      }
    } catch {
      branch = undefined;
    }
  }

  let gitRoot = resolvedWorkspace;
  try {
    const topLevel = (await runGit(resolvedWorkspace, ['rev-parse', '--show-toplevel'])).trim();
    if (topLevel) {
      gitRoot = topLevel;
    }
  } catch {
    // Keep resolvedWorkspace
  }

  const realRoot = safeRealpath(gitRoot);
  const realWs = safeRealpath(resolvedWorkspace);
  const subPrefix = isPathInside(realRoot, realWs)
    ? path.relative(realRoot, realWs).split(path.sep).join('/')
    : '';

  const toWorkspaceRel = (repoRelPath: string): string => {
    const posix = repoRelPath.replace(/\\/g, '/');
    if (!subPrefix) {
      return posix;
    }
    if (posix === subPrefix) {
      return '.';
    }
    if (posix.startsWith(`${subPrefix}/`)) {
      return posix.slice(subPrefix.length + 1);
    }
    return posix;
  };

  try {
    const [statusOut, unstagedOut, stagedOut] = await Promise.all([
      runGit(resolvedWorkspace, [
        '-c',
        'core.quotepath=false',
        'status',
        '--porcelain=v1',
        '-uall',
        '--',
        '.',
      ]),
      runGit(resolvedWorkspace, [
        '-c',
        'core.quotepath=false',
        '-c',
        'diff.noprefix=false',
        '-c',
        'diff.mnemonicPrefix=false',
        'diff',
        '--unified=3',
        '--no-color',
        '--',
        '.',
      ]),
      runGit(resolvedWorkspace, [
        '-c',
        'core.quotepath=false',
        '-c',
        'diff.noprefix=false',
        '-c',
        'diff.mnemonicPrefix=false',
        'diff',
        '--cached',
        '--unified=3',
        '--no-color',
        '--',
        '.',
      ]),
    ]);

    const statusEntries = parsePorcelainStatus(statusOut);
    const unstagedParsed = parseUnifiedDiff(unstagedOut);
    const stagedParsed = parseUnifiedDiff(stagedOut);

    const unstagedMap = new Map<string, ParsedDiffFile>();
    for (const item of unstagedParsed) {
      unstagedMap.set(toWorkspaceRel(item.filePath), item);
    }

    const stagedMap = new Map<string, ParsedDiffFile>();
    for (const item of stagedParsed) {
      stagedMap.set(toWorkspaceRel(item.filePath), item);
    }

    const files: GitDiffFile[] = [];
    const seenPaths = new Set<string>();

    for (const entry of statusEntries) {
      const displayPath = toWorkspaceRel(entry.repoRelPath);
      if (seenPaths.has(displayPath)) {
        continue;
      }
      seenPaths.add(displayPath);

      if (entry.status === 'untracked') {
        const absFilePath = path.resolve(realRoot, entry.repoRelPath);
        if (isPathInside(realWs, absFilePath)) {
          files.push(await buildUntrackedDiffFile(absFilePath, displayPath));
        }
        continue;
      }

      const stagedDiff = stagedMap.get(displayPath);
      const unstagedDiff = unstagedMap.get(displayPath);

      const hunks: GitDiffHunk[] = [
        ...(stagedDiff?.hunks ?? []),
        ...(unstagedDiff?.hunks ?? []),
      ];
      const additions = (stagedDiff?.additions ?? 0) + (unstagedDiff?.additions ?? 0);
      const deletions = (stagedDiff?.deletions ?? 0) + (unstagedDiff?.deletions ?? 0);
      const binary = Boolean(stagedDiff?.binary || unstagedDiff?.binary);
      const hasStaged = entry.x !== ' ' && entry.x !== '?';

      files.push({
        filePath: displayPath,
        status: entry.status,
        staged: hasStaged,
        additions,
        deletions,
        hunks,
        ...(binary ? { binary: true } : {}),
      });
    }

    // Defensive pass: include any diff entries not already yielded by status
    for (const [displayPath, stagedDiff] of stagedMap.entries()) {
      if (seenPaths.has(displayPath)) continue;
      seenPaths.add(displayPath);
      const unstagedDiff = unstagedMap.get(displayPath);
      files.push({
        filePath: displayPath,
        status: stagedDiff.statusHint ?? unstagedDiff?.statusHint ?? 'modified',
        staged: true,
        additions: stagedDiff.additions + (unstagedDiff?.additions ?? 0),
        deletions: stagedDiff.deletions + (unstagedDiff?.deletions ?? 0),
        hunks: [...stagedDiff.hunks, ...(unstagedDiff?.hunks ?? [])],
        ...(stagedDiff.binary || unstagedDiff?.binary ? { binary: true } : {}),
      });
    }
    for (const [displayPath, unstagedDiff] of unstagedMap.entries()) {
      if (seenPaths.has(displayPath)) continue;
      seenPaths.add(displayPath);
      files.push({
        filePath: displayPath,
        status: unstagedDiff.statusHint ?? 'modified',
        staged: false,
        additions: unstagedDiff.additions,
        deletions: unstagedDiff.deletions,
        hunks: unstagedDiff.hunks,
        ...(unstagedDiff.binary ? { binary: true } : {}),
      });
    }

    const totalAdditions = files.reduce((sum, f) => sum + f.additions, 0);
    const totalDeletions = files.reduce((sum, f) => sum + f.deletions, 0);

    return {
      isGitRepo: true,
      ...(branch ? { branch } : {}),
      workspacePath: resolvedWorkspace,
      clean: files.length === 0,
      files,
      totalAdditions,
      totalDeletions,
    };
  } catch (error) {
    return {
      isGitRepo: true,
      ...(branch ? { branch } : {}),
      workspacePath: resolvedWorkspace,
      clean: true,
      files: [],
      totalAdditions: 0,
      totalDeletions: 0,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function revertWorkspaceGitFile(
  workspacePath: string,
  filePath: string,
): Promise<{ ok: boolean; filePath: string; action: 'checkout' | 'removed' }> {
  const resolvedWorkspace = path.resolve(workspacePath);
  if (!fs.existsSync(resolvedWorkspace) || !fs.statSync(resolvedWorkspace).isDirectory()) {
    throw new GitDiffError(404, `Workspace directory not found: ${resolvedWorkspace}`);
  }

  const trimmed = typeof filePath === 'string' ? filePath.trim() : '';
  if (!trimmed || trimmed.includes('\0')) {
    throw new GitDiffError(400, 'Invalid filePath');
  }

  if (path.isAbsolute(trimmed) || /^[A-Za-z]:/.test(trimmed)) {
    throw new GitDiffError(400, 'filePath must be relative to the workspace');
  }

  const rawSegments = trimmed.split(/[\\/]+/).filter(Boolean);
  if (rawSegments.length === 0 || rawSegments.some((seg) => seg === '..')) {
    throw new GitDiffError(400, 'Path traversal outside workspace is forbidden');
  }

  const resolvedTarget = path.resolve(resolvedWorkspace, trimmed);
  const rel = path.relative(resolvedWorkspace, resolvedTarget);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new GitDiffError(400, 'Path traversal outside workspace is forbidden');
  }

  const realWorkspace = safeRealpath(resolvedWorkspace);
  const realTarget = resolveNearestExistingRealpath(resolvedTarget);
  if (realTarget && !isPathInside(realWorkspace, realTarget)) {
    throw new GitDiffError(400, 'Symlink target escapes workspace boundary');
  }

  try {
    const insideRaw = await runGit(resolvedWorkspace, ['rev-parse', '--is-inside-work-tree']);
    if (insideRaw.trim() !== 'true') {
      throw new GitDiffError(400, 'Workspace is not a Git repository');
    }
  } catch (err) {
    if (err instanceof GitDiffError) throw err;
    throw new GitDiffError(400, 'Workspace is not a Git repository');
  }

  const relPosix = rel.split(path.sep).join('/');

  let isTracked = false;
  try {
    await runGit(resolvedWorkspace, ['ls-files', '--error-unmatch', '--', relPosix]);
    isTracked = true;
  } catch {
    isTracked = false;
  }

  if (isTracked) {
    const stagedDiff = (
      await runGit(resolvedWorkspace, ['diff', '--cached', '--name-only', '--', relPosix]).catch(
        () => '',
      )
    ).trim();

    if (stagedDiff.length > 0) {
      let existsInHead = false;
      try {
        await runGit(resolvedWorkspace, ['rev-parse', '--verify', 'HEAD']);
        const headTree = (
          await runGit(resolvedWorkspace, ['ls-tree', '-r', '--name-only', 'HEAD', '--', relPosix])
        ).trim();
        existsInHead = headTree.length > 0;
      } catch {
        existsInHead = false;
      }

      if (existsInHead) {
        await runGit(resolvedWorkspace, ['checkout', 'HEAD', '--', relPosix]);
        return { ok: true, filePath: relPosix, action: 'checkout' };
      }

      await runGit(resolvedWorkspace, ['rm', '-f', '--', relPosix]);
      return { ok: true, filePath: relPosix, action: 'removed' };
    }

    await runGit(resolvedWorkspace, ['checkout', '--', relPosix]);
    return { ok: true, filePath: relPosix, action: 'checkout' };
  }

  if (!fs.existsSync(resolvedTarget)) {
    throw new GitDiffError(404, `Untracked file not found: ${relPosix}`);
  }

  const stat = await fs.promises.lstat(resolvedTarget);
  if (stat.isDirectory()) {
    throw new GitDiffError(400, `Cannot revert directory: ${relPosix}`);
  }

  await fs.promises.unlink(resolvedTarget);
  return { ok: true, filePath: relPosix, action: 'removed' };
}
