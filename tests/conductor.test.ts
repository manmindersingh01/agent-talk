import { describe, it, expect, afterEach } from 'vitest';
import { makeTempRepo, cleanup } from './helpers/tempRepo.js';
import { run, EmptyDiffError, summarizeDiff } from '../src/conductor.js';
import type { RunEvent, RunPhase } from '../src/conductor.js';
import { FakeAdapter } from '../src/adapters/fake.js';

const repos: string[] = [];
afterEach(async () => { await Promise.all(repos.splice(0).map(cleanup)); });

describe('conductor.run', () => {
  it('runs the full happy path and returns a PASS verdict', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const outcome = await run({
      repoDir: repo,
      instruction: { text: 'add a greeting file' },
      primary: new FakeAdapter({ filesToWrite: { 'greeting.txt': 'hi\n' } }),
      adversary: new FakeAdapter({ verdict: { status: 'PASS' } }),
    });
    expect(outcome.contract.goal).toBe('add a greeting file');
    expect(outcome.diff.isEmpty).toBe(false);
    expect(outcome.diff.patch).toContain('greeting.txt');
    expect(outcome.verdict).toEqual({ status: 'PASS' });
  });

  it('surfaces an OBJECTION verdict from the adversary', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const outcome = await run({
      repoDir: repo,
      instruction: { text: 'do thing' },
      primary: new FakeAdapter({ filesToWrite: { 'x.txt': 'x\n' } }),
      adversary: new FakeAdapter({
        verdict: { status: 'OBJECTION', objection: { class: 'real-bug', evidence: 'missing edge case' } },
      }),
    });
    expect(outcome.verdict.status).toBe('OBJECTION');
  });

  it('throws EmptyDiffError when the primary changes nothing', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    await expect(run({
      repoDir: repo,
      instruction: { text: 'do nothing' },
      primary: new FakeAdapter({ filesToWrite: {} }),
      adversary: new FakeAdapter(),
    })).rejects.toBeInstanceOf(EmptyDiffError);
  });

  it('propagates loadVerdict error when the adversary writes no verdict', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const noopAdversary = new FakeAdapter();
    noopAdversary.verify = async () => {};
    await expect(run({
      repoDir: repo,
      instruction: { text: 'do thing' },
      primary: new FakeAdapter({ filesToWrite: { 'f.txt': 'x\n' } }),
      adversary: noopAdversary,
    })).rejects.toThrow(/No verdict/);
  });

  it('emits phase events in order for happy path with PASS verdict', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const events: RunEvent[] = [];
    const outcome = await run({
      repoDir: repo,
      instruction: { text: 'add a greeting file' },
      primary: new FakeAdapter({ name: 'fake-primary', filesToWrite: { 'greeting.txt': 'hi\n' } }),
      adversary: new FakeAdapter({ name: 'fake-adversary', verdict: { status: 'PASS' } }),
      onEvent: (e) => events.push(e),
    });
    const phases: RunPhase[] = events.map((e) => e.phase);
    expect(phases).toEqual([
      'worktree-build',
      'primary-build',
      'diff-captured',
      'contract-compiled',
      'worktree-verify',
      'adversary-verify',
      'verdict',
      'cleanup',
    ]);
    const diffEvent = events.find((e) => e.phase === 'diff-captured');
    expect(diffEvent?.detail).toMatch(/1 file/);
    const verdictEvent = events.find((e) => e.phase === 'verdict');
    expect(verdictEvent?.detail).toBe('PASS');
    expect(outcome.verdict.status).toBe('PASS');
  });

  it('emits only worktree-build, primary-build, diff-captured, cleanup on EmptyDiffError', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const events: RunEvent[] = [];
    await expect(run({
      repoDir: repo,
      instruction: { text: 'do nothing' },
      primary: new FakeAdapter({ filesToWrite: {} }),
      adversary: new FakeAdapter(),
      onEvent: (e) => events.push(e),
    })).rejects.toBeInstanceOf(EmptyDiffError);
    const phases = events.map((e) => e.phase);
    expect(phases).toContain('worktree-build');
    expect(phases).toContain('primary-build');
    expect(phases).toContain('diff-captured');
    expect(phases).not.toContain('worktree-verify');
    expect(phases).not.toContain('adversary-verify');
    expect(phases).toContain('cleanup');
  });

  it('does not propagate a throwing onEvent — run still completes', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const outcome = await run({
      repoDir: repo,
      instruction: { text: 'add a file' },
      primary: new FakeAdapter({ filesToWrite: { 'f.txt': 'x\n' } }),
      adversary: new FakeAdapter({ verdict: { status: 'PASS' } }),
      onEvent: () => { throw new Error('intentional onEvent error'); },
    });
    expect(outcome.verdict.status).toBe('PASS');
  });
});

describe('summarizeDiff', () => {
  it('returns 0 files for empty patch', () => {
    expect(summarizeDiff('')).toBe('0 files, +0 -0');
  });

  it('counts files and lines for a two-file patch', () => {
    const patch = [
      'diff --git a/foo.ts b/foo.ts',
      'index 000..111 100644',
      '--- a/foo.ts',
      '+++ b/foo.ts',
      '+added line 1',
      '+added line 2',
      '-removed line',
      'diff --git a/bar.ts b/bar.ts',
      'index 000..111 100644',
      '--- a/bar.ts',
      '+++ b/bar.ts',
      '+another added',
    ].join('\n');
    expect(summarizeDiff(patch)).toBe('2 files, +3 -1');
  });

  it('counts a single-file patch', () => {
    const patch = [
      'diff --git a/x.txt b/x.txt',
      '--- a/x.txt',
      '+++ b/x.txt',
      '+hello',
    ].join('\n');
    expect(summarizeDiff(patch)).toBe('1 file, +1 -0');
  });
});
