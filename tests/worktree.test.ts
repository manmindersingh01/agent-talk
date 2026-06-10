import { describe, it, expect, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { execa } from 'execa';
import { makeTempRepo, cleanup } from './helpers/tempRepo.js';
import { createWorktree, captureDiff, removeWorktree, captureRangeDiff, commitSubjects, type Worktree } from '../src/worktree.js';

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

/** Make a real commit in a repo, write a file, add, commit. Returns full SHA. */
async function commit(repoDir: string, message: string, filename?: string): Promise<string> {
  const file = path.join(repoDir, filename ?? `file-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`);
  await fs.writeFile(file, `${message}\n`, 'utf8');
  await execa('git', ['-C', repoDir, 'add', '-A']);
  await execa('git', ['-C', repoDir, 'commit', '-q', '-m', message]);
  const { stdout } = await execa('git', ['-C', repoDir, 'rev-parse', 'HEAD']);
  return stdout.trim();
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

  it('createWorktree at an older ref does not contain files added in newer commits', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const oldRef = await execa('git', ['-C', repo, 'rev-parse', 'HEAD']).then(({ stdout }) => stdout.trim());
    // Add a new commit with a new file
    await commit(repo, 'add new feature', 'new-feature.txt');
    // Create a worktree at the OLD ref — new-feature.txt should not be there
    const wt = await createWorktree(repo, 'verify', oldRef);
    worktrees.push({ repo, wt });
    await expect(fs.stat(path.join(wt.dir, 'new-feature.txt'))).rejects.toThrow();
    // README.md (from the old ref) is still there
    expect(await fs.readFile(path.join(wt.dir, 'README.md'), 'utf8')).toContain('# temp');
  });
});

describe('captureRangeDiff', () => {
  it('captures committed changes between two refs', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const base = await execa('git', ['-C', repo, 'rev-parse', 'HEAD']).then(({ stdout }) => stdout.trim());
    await commit(repo, 'add alpha', 'alpha.txt');
    const head = await commit(repo, 'add beta', 'beta.txt');

    const diff = await captureRangeDiff(repo, base, head);
    expect(diff.isEmpty).toBe(false);
    expect(diff.patch).toContain('alpha.txt');
    expect(diff.patch).toContain('beta.txt');
  });

  it('returns empty diff when base === head', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const head = await execa('git', ['-C', repo, 'rev-parse', 'HEAD']).then(({ stdout }) => stdout.trim());
    const diff = await captureRangeDiff(repo, head, head);
    expect(diff.isEmpty).toBe(true);
    expect(diff.patch.trim()).toBe('');
  });
});

describe('commitSubjects', () => {
  it('returns commit subjects between two refs', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const base = await execa('git', ['-C', repo, 'rev-parse', 'HEAD']).then(({ stdout }) => stdout.trim());
    await commit(repo, 'add greeting', 'greeting.txt');
    const head = await commit(repo, 'fix greeting', 'greeting2.txt');

    const subjects = await commitSubjects(repo, base, head);
    expect(subjects).toEqual(['add greeting', 'fix greeting']);
  });

  it('returns empty array when base === head', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const head = await execa('git', ['-C', repo, 'rev-parse', 'HEAD']).then(({ stdout }) => stdout.trim());
    const subjects = await commitSubjects(repo, head, head);
    expect(subjects).toEqual([]);
  });
});
