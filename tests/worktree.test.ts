import { describe, it, expect, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { makeTempRepo, cleanup } from './helpers/tempRepo.js';
import { createWorktree, captureDiff, removeWorktree, type Worktree } from '../src/worktree.js';

const repos: string[] = [];
const worktrees: Array<{ repo: string; wt: Worktree }> = [];

afterEach(async () => {
  for (const { repo, wt } of worktrees.splice(0)) {
    await removeWorktree(repo, wt).catch(() => {});
  }
  await Promise.all(repos.splice(0).map(cleanup));
});

async function trackedWorktree(repo: string, label: string): Promise<Worktree> {
  const wt = await createWorktree(repo, label);
  worktrees.push({ repo, wt });
  return wt;
}

describe('worktree', () => {
  it('creates an isolated worktree at HEAD', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const wt = await trackedWorktree(repo, 'build');
    expect(await fs.readFile(path.join(wt.dir, 'README.md'), 'utf8')).toContain('# temp');
  });

  it('captures a non-empty diff after a file is written', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const wt = await trackedWorktree(repo, 'build');
    await fs.writeFile(path.join(wt.dir, 'new.txt'), 'hello\n', 'utf8');
    const diff = await captureDiff(wt.dir);
    expect(diff.isEmpty).toBe(false);
    expect(diff.patch).toContain('new.txt');
    expect(diff.patch).toContain('hello');
  });

  it('reports an empty diff when nothing changed', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const wt = await trackedWorktree(repo, 'build');
    const diff = await captureDiff(wt.dir);
    expect(diff.isEmpty).toBe(true);
    expect(diff.patch.trim()).toBe('');
  });

  it('removes the worktree directory', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const wt = await trackedWorktree(repo, 'build');
    await removeWorktree(repo, wt);
    await expect(fs.stat(wt.dir)).rejects.toThrow();
  });
});
