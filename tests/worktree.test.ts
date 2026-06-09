import { describe, it, expect, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { makeTempRepo, cleanup } from './helpers/tempRepo.js';
import { createWorktree, captureDiff, removeWorktree } from '../src/worktree.js';

const repos: string[] = [];
afterEach(async () => { await Promise.all(repos.splice(0).map(cleanup)); });

describe('worktree', () => {
  it('creates an isolated worktree at HEAD', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const wt = await createWorktree(repo, 'build');
    expect(await fs.readFile(path.join(wt.dir, 'README.md'), 'utf8')).toContain('# temp');
    await removeWorktree(repo, wt);
  });

  it('captures a non-empty diff after a file is written', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const wt = await createWorktree(repo, 'build');
    await fs.writeFile(path.join(wt.dir, 'new.txt'), 'hello\n', 'utf8');
    const diff = await captureDiff(wt.dir);
    expect(diff.isEmpty).toBe(false);
    expect(diff.patch).toContain('new.txt');
    expect(diff.patch).toContain('hello');
    await removeWorktree(repo, wt);
  });

  it('reports an empty diff when nothing changed', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const wt = await createWorktree(repo, 'build');
    const diff = await captureDiff(wt.dir);
    expect(diff.isEmpty).toBe(true);
    expect(diff.patch.trim()).toBe('');
    await removeWorktree(repo, wt);
  });

  it('removes the worktree directory', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const wt = await createWorktree(repo, 'build');
    await removeWorktree(repo, wt);
    await expect(fs.stat(wt.dir)).rejects.toThrow();
  });
});
