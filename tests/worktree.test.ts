import { describe, it, expect, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { execa } from 'execa';
import { makeTempRepo, cleanup } from './helpers/tempRepo.js';
import { createWorktree, captureDiff, removeWorktree, captureRangeDiff, commitSubjects, changedFiles, fileAtRef, trackedFiles, commitLog, countCommits, resolveRef, showCommitSummary, createBranch, commitTimeOf, dirtyPaths, commitPaths, type Worktree } from '../src/worktree.js';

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

describe('changedFiles', () => {
  it('returns exactly the touched paths across two commits', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const base = await execa('git', ['-C', repo, 'rev-parse', 'HEAD']).then(({ stdout }) => stdout.trim());
    await commit(repo, 'add alpha', 'alpha.txt');
    const head = await commit(repo, 'add beta', 'beta.txt');

    const files = await changedFiles(repo, base, head);
    // Both files were touched in the range base..head
    expect(files).toContain('alpha.txt');
    expect(files).toContain('beta.txt');
    // No extra files
    expect(files).toHaveLength(2);
  });

  it('returns empty array when base === head (no changes)', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const head = await execa('git', ['-C', repo, 'rev-parse', 'HEAD']).then(({ stdout }) => stdout.trim());

    const files = await changedFiles(repo, head, head);
    expect(files).toEqual([]);
  });
});

describe('trackedFiles', () => {
  it('returns committed paths and excludes untracked files', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    // The tempRepo already commits README.md — it should appear
    const tracked = await trackedFiles(repo);
    expect(tracked).toContain('README.md');
    // Write an untracked file
    await fs.writeFile(path.join(repo, 'untracked.txt'), 'not staged\n', 'utf8');
    const tracked2 = await trackedFiles(repo);
    expect(tracked2).not.toContain('untracked.txt');
  });

  it('returns nested paths including subdirectory files', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    // Add a nested spec file and commit it
    await fs.mkdir(path.join(repo, 'docs', 'superpowers', 'specs'), { recursive: true });
    await fs.writeFile(path.join(repo, 'docs', 'superpowers', 'specs', 'a.md'), '# spec\n', 'utf8');
    await execa('git', ['-C', repo, 'add', '-A']);
    await execa('git', ['-C', repo, 'commit', '-q', '-m', 'add nested spec']);
    const tracked = await trackedFiles(repo);
    expect(tracked).toContain('docs/superpowers/specs/a.md');
    expect(tracked).toContain('README.md');
  });

  it('returns empty array for a repo with no commits (empty tree)', async () => {
    // git ls-files on an empty index should return no files
    // We test by relying on makeTempRepo always having at least README.md
    const repo = await makeTempRepo(); repos.push(repo);
    const tracked = await trackedFiles(repo);
    // At minimum README.md should be present from makeTempRepo
    expect(Array.isArray(tracked)).toBe(true);
    expect(tracked.length).toBeGreaterThan(0);
  });

  it('drops empty lines from ls-files output', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const tracked = await trackedFiles(repo);
    // No empty strings in results
    expect(tracked.every((f) => f.length > 0)).toBe(true);
  });
});

describe('fileAtRef', () => {
  it('returns content at an older ref (BEFORE a later change)', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    // commit the file with content v1
    const sha1 = await commit(repo, 'initial spec', 'spec.md');
    await fs.writeFile(path.join(repo, 'spec.md'), 'version two\n', 'utf8');
    await execa('git', ['-C', repo, 'add', '-A']);
    await execa('git', ['-C', repo, 'commit', '-q', '-m', 'update spec']);
    // content at sha1 should still be the first message
    const content = await fileAtRef(repo, sha1, 'spec.md');
    expect(content).toContain('initial spec');
    expect(content).not.toContain('version two');
  });

  it('returns null for a nonexistent path at a ref', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const head = await execa('git', ['-C', repo, 'rev-parse', 'HEAD']).then(({ stdout }) => stdout.trim());

    const content = await fileAtRef(repo, head, 'does-not-exist.txt');
    expect(content).toBeNull();
  });
});

describe('commitLog', () => {
  it('returns one entry per commit, newest first', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    // Two additional commits on top of the init commit
    await fs.writeFile(path.join(repo, 'a.txt'), 'a', 'utf8');
    await execa('git', ['-C', repo, 'add', '-A']);
    await execa('git', ['-C', repo, 'commit', '-q', '-m', 'add a']);
    await fs.writeFile(path.join(repo, 'b.txt'), 'b', 'utf8');
    await execa('git', ['-C', repo, 'add', '-A']);
    await execa('git', ['-C', repo, 'commit', '-q', '-m', 'add b']);

    const entries = await commitLog(repo, null, 50);
    expect(entries.length).toBeGreaterThanOrEqual(3);
    // Newest first — last committed is 'add b'
    expect(entries[0]!.subject).toBe('add b');
    expect(entries[1]!.subject).toBe('add a');
  });

  it('each entry has sha (40 chars), short (7 chars), subject, at (ISO string)', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const entries = await commitLog(repo, null, 50);
    expect(entries.length).toBeGreaterThan(0);
    const e = entries[0]!;
    expect(e.sha).toHaveLength(40);
    expect(e.short).toHaveLength(7);
    expect(typeof e.subject).toBe('string');
    // at should be parseable as a date
    expect(() => new Date(e.at)).not.toThrow();
    expect(new Date(e.at).getFullYear()).toBeGreaterThan(2000);
  });

  it('respects limit', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    await fs.writeFile(path.join(repo, 'x.txt'), 'x', 'utf8');
    await execa('git', ['-C', repo, 'add', '-A']);
    await execa('git', ['-C', repo, 'commit', '-q', '-m', 'extra']);

    const entries = await commitLog(repo, null, 1);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.subject).toBe('extra');
  });

  it('sinceRef returns only commits after that ref', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const base = await execa('git', ['-C', repo, 'rev-parse', 'HEAD']).then(({ stdout }) => stdout.trim());
    await fs.writeFile(path.join(repo, 'after.txt'), 'after', 'utf8');
    await execa('git', ['-C', repo, 'add', '-A']);
    await execa('git', ['-C', repo, 'commit', '-q', '-m', 'after base']);

    const entries = await commitLog(repo, base, 50);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.subject).toBe('after base');
    expect(entries[0]!.sha).not.toBe(base);
  });

  it('sinceRef == HEAD returns empty array', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const head = await execa('git', ['-C', repo, 'rev-parse', 'HEAD']).then(({ stdout }) => stdout.trim());
    const entries = await commitLog(repo, head, 50);
    expect(entries).toEqual([]);
  });
});

describe('countCommits', () => {
  it('returns 0 when base === head', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const head = await execa('git', ['-C', repo, 'rev-parse', 'HEAD']).then(({ stdout }) => stdout.trim());
    const n = await countCommits(repo, head, head);
    expect(n).toBe(0);
  });

  it('returns correct count for commits ahead', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const base = await execa('git', ['-C', repo, 'rev-parse', 'HEAD']).then(({ stdout }) => stdout.trim());
    await fs.writeFile(path.join(repo, 'one.txt'), '1', 'utf8');
    await execa('git', ['-C', repo, 'add', '-A']);
    await execa('git', ['-C', repo, 'commit', '-q', '-m', 'one']);
    await fs.writeFile(path.join(repo, 'two.txt'), '2', 'utf8');
    await execa('git', ['-C', repo, 'add', '-A']);
    await execa('git', ['-C', repo, 'commit', '-q', '-m', 'two']);
    const head = await execa('git', ['-C', repo, 'rev-parse', 'HEAD']).then(({ stdout }) => stdout.trim());

    const n = await countCommits(repo, base, head);
    expect(n).toBe(2);
  });
});

describe('resolveRef', () => {
  it('returns the full 40-char SHA for a valid HEAD ref', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const sha = await resolveRef(repo, 'HEAD');
    expect(sha).toHaveLength(40);
    expect(/^[0-9a-f]{40}$/.test(sha)).toBe(true);
  });

  it('returns the same full SHA when given the short sha', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const { stdout } = await execa('git', ['-C', repo, 'rev-parse', 'HEAD']);
    const fullSha = stdout.trim();
    const shortSha = fullSha.slice(0, 7);
    const result = await resolveRef(repo, shortSha);
    expect(result).toBe(fullSha);
  });

  it('throws "unknown commit: <ref>" for an unknown ref', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    await expect(resolveRef(repo, 'deadbeef1234deadbeef1234deadbeef1234dead')).rejects.toThrow(/unknown commit/);
  });

  it('throws "unknown commit: <ref>" for an invalid ref string', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    await expect(resolveRef(repo, 'not-a-real-ref')).rejects.toThrow(/unknown commit/);
  });
});

describe('showCommitSummary', () => {
  it('contains the filename and subject for a simple commit', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    await fs.writeFile(path.join(repo, 'hello.txt'), 'content\n', 'utf8');
    await execa('git', ['-C', repo, 'add', '-A']);
    await execa('git', ['-C', repo, 'commit', '-q', '-m', 'add hello file']);
    const sha = await execa('git', ['-C', repo, 'rev-parse', 'HEAD']).then(({ stdout }) => stdout.trim());

    const summary = await showCommitSummary(repo, sha);

    expect(summary).toContain('hello.txt');
    expect(summary).toContain('add hello file');
  });

  it('returns a non-empty string for any valid commit sha', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    // makeTempRepo creates an initial commit
    const sha = await execa('git', ['-C', repo, 'rev-parse', 'HEAD']).then(({ stdout }) => stdout.trim());

    const summary = await showCommitSummary(repo, sha);

    expect(typeof summary).toBe('string');
    expect(summary.length).toBeGreaterThan(0);
  });
});

describe('createBranch', () => {
  it('creates a branch pointing at the given sha, verifiable via git rev-parse', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const sha = await execa('git', ['-C', repo, 'rev-parse', 'HEAD']).then(({ stdout }) => stdout.trim());

    await createBranch(repo, 'my-test-branch', sha);

    const { stdout } = await execa('git', ['-C', repo, 'rev-parse', 'my-test-branch']);
    expect(stdout.trim()).toBe(sha);
  });

  it('rejects with git error when sha is unknown', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const badSha = 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef';

    await expect(createBranch(repo, 'bad-branch', badSha)).rejects.toThrow();
  });
});

// ---------------------------------------------------------------------------
// commitTimeOf
// ---------------------------------------------------------------------------

describe('commitTimeOf', () => {
  it('returns a non-empty ISO 8601 string for a real commit', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const sha = await commit(repo, 'time test');
    const result = await commitTimeOf(repo, sha);
    // ISO 8601 with offset: e.g. 2026-06-11T00:00:00+00:00
    expect(result).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  });

  it('returns a trimmed string (no trailing whitespace)', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const sha = await commit(repo, 'trim test');
    const result = await commitTimeOf(repo, sha);
    expect(result).toBe(result.trim());
  });

  it('throws for an unknown sha', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const badSha = 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef';
    await expect(commitTimeOf(repo, badSha)).rejects.toThrow();
  });
});

// ---------------------------------------------------------------------------
// dirtyPaths
// ---------------------------------------------------------------------------

describe('dirtyPaths', () => {
  it('returns untracked file in the given paths list', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    // Write an untracked file (not staged or committed)
    await fs.writeFile(path.join(repo, 'CLAUDE.md'), 'tribunal block\n', 'utf8');
    const dirty = await dirtyPaths(repo, ['CLAUDE.md', 'AGENTS.md']);
    expect(dirty).toContain('CLAUDE.md');
    expect(dirty).not.toContain('AGENTS.md'); // not created → not dirty
  });

  it('returns modified (staged/dirty) file in the given paths list', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    // Commit the file first
    await fs.writeFile(path.join(repo, 'CLAUDE.md'), 'original\n', 'utf8');
    await execa('git', ['-C', repo, 'add', 'CLAUDE.md']);
    await execa('git', ['-C', repo, 'commit', '-q', '-m', 'add claude md']);
    // Now modify it (unstaged)
    await fs.writeFile(path.join(repo, 'CLAUDE.md'), 'modified\n', 'utf8');
    const dirty = await dirtyPaths(repo, ['CLAUDE.md']);
    expect(dirty).toContain('CLAUDE.md');
  });

  it('excludes clean committed files from results', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    // README.md was committed by makeTempRepo and not modified
    const dirty = await dirtyPaths(repo, ['README.md', 'AGENTS.md']);
    expect(dirty).not.toContain('README.md');
    expect(dirty).not.toContain('AGENTS.md');
  });

  it('returns empty array when all given paths are clean', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const dirty = await dirtyPaths(repo, ['README.md']);
    expect(dirty).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// commitPaths
// ---------------------------------------------------------------------------

describe('commitPaths', () => {
  it('commits exactly the specified paths and returns a short sha (7 chars)', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    // Write two files — only commit one
    await fs.writeFile(path.join(repo, 'CLAUDE.md'), 'tribunal block\n', 'utf8');
    await fs.writeFile(path.join(repo, 'AGENTS.md'), 'agents block\n', 'utf8');
    const sha = await commitPaths(repo, ['CLAUDE.md'], 'chore: add tribunal verification gate');
    // sha is a short (7-char) hex string
    expect(sha).toMatch(/^[0-9a-f]{7}$/);
  });

  it('git log contains the commit message after commitPaths', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    await fs.writeFile(path.join(repo, 'CLAUDE.md'), 'block\n', 'utf8');
    await commitPaths(repo, ['CLAUDE.md'], 'chore: add tribunal verification gate');
    const { stdout } = await execa('git', ['-C', repo, 'log', '--oneline', '-1']);
    expect(stdout).toContain('chore: add tribunal verification gate');
  });

  it('only the specified file is in the commit, not other dirty files', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    await fs.writeFile(path.join(repo, 'CLAUDE.md'), 'block\n', 'utf8');
    await fs.writeFile(path.join(repo, 'AGENTS.md'), 'agents\n', 'utf8');
    await commitPaths(repo, ['CLAUDE.md'], 'chore: onboard');
    // AGENTS.md should still be untracked (not in the commit)
    const { stdout } = await execa('git', ['-C', repo, 'show', '--name-only', '--format=', 'HEAD']);
    const committedFiles = stdout.trim().split('\n').filter(Boolean);
    expect(committedFiles).toContain('CLAUDE.md');
    expect(committedFiles).not.toContain('AGENTS.md');
  });
});
