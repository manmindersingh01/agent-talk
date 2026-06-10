import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { execa } from 'execa';
import type { Diff } from './types.js';

export interface Worktree {
  dir: string;
  branch: string;
}

function git(repoDir: string, args: string[]) {
  return execa('git', ['-C', repoDir, ...args]);
}

/** Create a worktree at the given ref (default HEAD), OUTSIDE the repo tree (tmpdir) so it never pollutes the repo's own diff. */
export async function createWorktree(repoDir: string, label: string, ref = 'HEAD'): Promise<Worktree> {
  const safeLabel = label.replace(/[^a-zA-Z0-9_-]/g, '-');
  const id = `${safeLabel}-${randomUUID().slice(0, 8)}`;
  const dir = path.join(os.tmpdir(), 'tribunal-worktrees', id);
  const branch = `tribunal/${id}`;
  await fs.mkdir(path.dirname(dir), { recursive: true });
  await git(repoDir, ['worktree', 'add', '-b', branch, dir, ref]);
  return { dir, branch };
}

/**
 * Capture a diff between two committed refs using `git diff <base>..<head>`.
 * This reads committed work, not the staging area.
 */
export async function captureRangeDiff(repoDir: string, baseRef: string, headRef: string): Promise<Diff> {
  // Safe: execa uses argv[], not a shell; git rejects 'sha..--flag' as an invalid revision rather than parsing it as an option.
  const { stdout } = await git(repoDir, ['diff', `${baseRef}..${headRef}`]);
  return { patch: stdout, isEmpty: stdout.trim() === '' };
}

/**
 * Return the commit subjects (first lines of commit messages) for the range base..head.
 * Note: git log outputs newest-first; we reverse to chronological order.
 */
export async function commitSubjects(repoDir: string, baseRef: string, headRef: string): Promise<string[]> {
  // Safe: execa uses argv[], not a shell; git rejects 'sha..--flag' as an invalid revision rather than parsing it as an option.
  const { stdout } = await git(repoDir, ['log', '--format=%s', `${baseRef}..${headRef}`]);
  const lines = stdout.trim() === '' ? [] : stdout.trim().split('\n').map((s) => s.trim()).filter(Boolean);
  return lines.reverse();
}

/** Git is the diff source of truth. Empty diff is detected here and treated as an error by the conductor. Call once per worktree lifecycle — the staging index is not reset between calls. */
export async function captureDiff(worktreeDir: string): Promise<Diff> {
  await git(worktreeDir, ['add', '-A']);
  const { stdout } = await git(worktreeDir, ['diff', '--staged']);
  return { patch: stdout, isEmpty: stdout.trim() === '' };
}

/**
 * Return the list of file paths changed between baseRef and headRef.
 * Uses `git diff --name-only base..head`. Safe: execa uses argv[], git rejects 'sha..--flag'.
 */
export async function changedFiles(repoDir: string, baseRef: string, headRef: string): Promise<string[]> {
  // Safe: execa uses argv[], not a shell; git rejects 'sha..--flag' as an invalid revision.
  // -c core.quotepath=false: emit raw UTF-8 paths instead of C-quoted escapes,
  // so unicode-named spec files match patterns instead of being silently missed.
  const { stdout } = await git(repoDir, ['-c', 'core.quotepath=false', 'diff', '--name-only', `${baseRef}..${headRef}`]);
  return stdout.split('\n').filter((l) => l.length > 0);
}

/**
 * Return the content of filePath at the given ref, or null if the file does not exist at that ref.
 * Uses `git show ref:filePath`. Never reads from the working tree.
 */
/**
 * Return all files tracked by git in repoDir (`git ls-files`), split by newline,
 * empty strings dropped. Returns an empty array if git is unavailable or repoDir
 * is not inside a git repository.
 */
export async function trackedFiles(repoDir: string): Promise<string[]> {
  try {
    const { stdout } = await git(repoDir, ['-c', 'core.quotepath=false', 'ls-files']);
    return stdout.split('\n').filter((l) => l.length > 0);
  } catch {
    // Not a git repo, git unavailable, or other error — treat as empty list
    return [];
  }
}

export async function fileAtRef(repoDir: string, ref: string, filePath: string): Promise<string | null> {
  try {
    // Safe: execa uses argv[], not a shell; git rejects invalid revision forms.
    const { stdout } = await git(repoDir, ['show', `${ref}:${filePath}`]);
    return stdout;
  } catch {
    // git exits non-zero when the file is absent at that ref
    return null;
  }
}

// ─── commitLog ────────────────────────────────────────────────────────────

export interface CommitLogEntry {
  sha: string;
  short: string;
  subject: string;
  at: string;
}

const UNIT_SEP = '\x1f';

/**
 * Return commits newest-first.
 * sinceRef null → last `limit` commits from HEAD.
 * sinceRef set   → `sinceRef..HEAD` range, capped at `limit`.
 */
export async function commitLog(
  repoDir: string,
  sinceRef: string | null,
  limit: number,
): Promise<CommitLogEntry[]> {
  const args = ['log', `--format=%H${UNIT_SEP}%h${UNIT_SEP}%s${UNIT_SEP}%cI`, `-n`, String(limit)];
  if (sinceRef !== null) {
    args.push(`${sinceRef}..HEAD`);
  }
  const { stdout } = await git(repoDir, args);
  if (stdout.trim() === '') return [];

  return stdout
    .trim()
    .split('\n')
    .map((line) => {
      const parts = line.split(UNIT_SEP);
      return {
        sha: parts[0] ?? '',
        short: parts[1] ?? '',
        subject: parts[2] ?? '',
        at: parts[3] ?? '',
      };
    })
    .filter((e) => e.sha.length > 0);
}

// ─── countCommits ─────────────────────────────────────────────────────────

/**
 * Count commits reachable from `head` that are not reachable from `base`.
 * Equivalent to `git rev-list --count base..head`.
 */
export async function countCommits(
  repoDir: string,
  base: string,
  head: string,
): Promise<number> {
  const { stdout } = await git(repoDir, ['rev-list', '--count', `${base}..${head}`]);
  return parseInt(stdout.trim(), 10);
}

/**
 * Resolve a git ref to its full 40-char commit SHA.
 * Uses `git rev-parse --verify <ref>^{commit}` so non-commit objects are rejected.
 * Throws `unknown commit: <ref>` on failure.
 */
export async function resolveRef(repoDir: string, ref: string): Promise<string> {
  try {
    const { stdout } = await git(repoDir, ['rev-parse', '--verify', `${ref}^{commit}`]);
    return stdout.trim();
  } catch {
    throw new Error(`unknown commit: ${ref}`);
  }
}

export async function removeWorktree(repoDir: string, wt: Worktree): Promise<void> {
  await git(repoDir, ['worktree', 'remove', '--force', wt.dir]);
  try {
    await git(repoDir, ['branch', '-D', wt.branch]);
  } catch {
    // branch may not exist if creation failed midway — best effort
  }
}

// ─── showCommitSummary ────────────────────────────────────────────────────

/**
 * Return `git show --stat --format=medium <sha>` output clipped to the first
 * 100 lines. When the output is truncated, a note is appended.
 */
export async function showCommitSummary(repoDir: string, sha: string): Promise<string> {
  const { stdout } = await git(repoDir, ['show', '--stat', '--format=medium', sha]);
  const lines = stdout.split('\n');
  const LIMIT = 100;
  if (lines.length <= LIMIT) {
    return stdout;
  }
  return lines.slice(0, LIMIT).join('\n') + '\n[output truncated]';
}

// ─── createBranch ─────────────────────────────────────────────────────────

/**
 * Create a new git branch pointing at the given sha.
 * Uses `git branch <name> <sha>`. Git's own error propagates on failure
 * (e.g. branch already exists, invalid name, unknown sha).
 */
export async function createBranch(repoDir: string, name: string, sha: string): Promise<void> {
  await git(repoDir, ['branch', '--', name, sha]);
}

// ─── commitTimeOf ──────────────────────────────────────────────────────────

/**
 * Return the committer timestamp of a commit as a trimmed ISO 8601 string.
 * Uses `git show -s --format=%cI <sha>`.
 * Throws if the sha is unknown.
 */
export async function commitTimeOf(repoDir: string, sha: string): Promise<string> {
  const { stdout } = await git(repoDir, ['show', '-s', '--format=%cI', sha]);
  return stdout.trim();
}

// ─── dirtyPaths ────────────────────────────────────────────────────────────

/**
 * Of the given relative paths, return those that are untracked OR modified
 * (staged or unstaged). Uses `git status --porcelain -- <paths...>`.
 */
export async function dirtyPaths(repoDir: string, paths: string[]): Promise<string[]> {
  if (paths.length === 0) return [];
  const { stdout } = await git(repoDir, ['status', '--porcelain', '--', ...paths]);
  const dirty: string[] = [];
  for (const line of stdout.split('\n')) {
    if (line.trim() === '') continue;
    // porcelain format: XY path (first 3 chars are status, rest is path)
    const p = line.slice(3).trim();
    if (p) dirty.push(p);
  }
  return dirty;
}

// ─── commitPaths ───────────────────────────────────────────────────────────

/**
 * Stage the given relative paths and create a commit with the given message.
 * Returns the short (7-char) SHA of the new commit.
 */
export async function commitPaths(repoDir: string, paths: string[], message: string): Promise<string> {
  await git(repoDir, ['add', '--', ...paths]);
  await git(repoDir, ['commit', '-m', message]);
  const { stdout } = await git(repoDir, ['rev-parse', '--short', 'HEAD']);
  return stdout.trim();
}
