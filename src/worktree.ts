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

/** Create a worktree at HEAD, OUTSIDE the repo tree (tmpdir) so it never pollutes the repo's own diff. */
export async function createWorktree(repoDir: string, label: string): Promise<Worktree> {
  const safeLabel = label.replace(/[^a-zA-Z0-9_-]/g, '-');
  const id = `${safeLabel}-${randomUUID().slice(0, 8)}`;
  const dir = path.join(os.tmpdir(), 'tribunal-worktrees', id);
  const branch = `tribunal/${id}`;
  await fs.mkdir(path.dirname(dir), { recursive: true });
  await git(repoDir, ['worktree', 'add', '-b', branch, dir, 'HEAD']);
  return { dir, branch };
}

/** Git is the diff source of truth. Empty diff is detected here and treated as an error by the conductor. Call once per worktree lifecycle — the staging index is not reset between calls. */
export async function captureDiff(worktreeDir: string): Promise<Diff> {
  await git(worktreeDir, ['add', '-A']);
  const { stdout } = await git(worktreeDir, ['diff', '--staged']);
  return { patch: stdout, isEmpty: stdout.trim() === '' };
}

export async function removeWorktree(repoDir: string, wt: Worktree): Promise<void> {
  await git(repoDir, ['worktree', 'remove', '--force', wt.dir]);
  try {
    await git(repoDir, ['branch', '-D', wt.branch]);
  } catch {
    // branch may not exist if creation failed midway — best effort
  }
}
