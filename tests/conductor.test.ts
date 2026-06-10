import { describe, it, expect, afterEach, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { execa } from 'execa';
import { makeTempRepo, cleanup } from './helpers/tempRepo.js';
import { run, EmptyDiffError, summarizeDiff, verifyDelta } from '../src/conductor.js';
import type { RunEvent, RunPhase, VerifyDeltaOptions } from '../src/conductor.js';
import { FakeAdapter } from '../src/adapters/fake.js';

/** Make a real commit in a repo, write a file, add, commit. Returns full SHA. */
async function commit(repoDir: string, message: string, filename?: string): Promise<string> {
  const file = path.join(repoDir, filename ?? `file-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`);
  await fs.writeFile(file, `${message}\n`, 'utf8');
  await execa('git', ['-C', repoDir, 'add', '-A']);
  await execa('git', ['-C', repoDir, 'commit', '-q', '-m', message]);
  const { stdout } = await execa('git', ['-C', repoDir, 'rev-parse', 'HEAD']);
  return stdout.trim();
}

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

describe('conductor.verifyDelta', () => {
  it('PASS path: returns non-skipped outcome with correct contract, diff, and verdict', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const base = await execa('git', ['-C', repo, 'rev-parse', 'HEAD']).then(({ stdout }) => stdout.trim());
    await commit(repo, 'add greeting', 'greeting.txt');
    const head = await commit(repo, 'fix greeting', 'greeting2.txt');

    const events: RunEvent[] = [];
    const outcome = await verifyDelta({
      repoDir: repo,
      baseRef: base,
      headRef: head,
      adversary: new FakeAdapter({ name: 'fake-adversary', verdict: { status: 'PASS' } }),
      onEvent: (e) => events.push(e),
    });

    expect(outcome.skipped).toBe(false);
    if (outcome.skipped) throw new Error('type narrowing');

    // Contract: goal contains both commit subjects joined with '; '
    expect(outcome.contract.goal).toContain('add greeting');
    expect(outcome.contract.goal).toContain('fix greeting');
    // acceptanceCriteria: one per commit subject
    expect(outcome.contract.acceptanceCriteria).toHaveLength(2);
    expect(outcome.contract.acceptanceCriteria).toContain('add greeting');
    expect(outcome.contract.acceptanceCriteria).toContain('fix greeting');
    // diff.patch contains the filenames
    expect(outcome.diff.patch).toContain('greeting.txt');
    // verdict is PASS
    expect(outcome.verdict.status).toBe('PASS');

    // Events in order
    const phases: RunPhase[] = events.map((e) => e.phase);
    expect(phases).toEqual(['diff-captured', 'contract-compiled', 'worktree-verify', 'adversary-verify', 'verdict', 'cleanup']);
    const diffIdx = phases.indexOf('diff-captured');
    const contractIdx = phases.indexOf('contract-compiled');
    const wtIdx = phases.indexOf('worktree-verify');
    const advIdx = phases.indexOf('adversary-verify');
    const verdictIdx = phases.indexOf('verdict');
    const cleanupIdx = phases.indexOf('cleanup');
    expect(diffIdx).toBeGreaterThanOrEqual(0);
    expect(contractIdx).toBeGreaterThan(diffIdx);
    expect(wtIdx).toBeGreaterThan(contractIdx);
    expect(advIdx).toBeGreaterThan(wtIdx);
    expect(verdictIdx).toBeGreaterThan(advIdx);
    expect(cleanupIdx).toBeGreaterThan(verdictIdx);
  });

  it('OBJECTION path: returns non-skipped outcome with OBJECTION verdict', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const base = await execa('git', ['-C', repo, 'rev-parse', 'HEAD']).then(({ stdout }) => stdout.trim());
    const head = await commit(repo, 'add feature', 'feature.txt');

    const outcome = await verifyDelta({
      repoDir: repo,
      baseRef: base,
      headRef: head,
      adversary: new FakeAdapter({
        verdict: { status: 'OBJECTION', objection: { class: 'real-bug', evidence: 'missing test' } },
      }),
    });

    expect(outcome.skipped).toBe(false);
    if (outcome.skipped) throw new Error('type narrowing');
    expect(outcome.verdict.status).toBe('OBJECTION');
  });

  it('empty delta: returns { skipped: true, reason: "empty-delta" } without creating a worktree', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const head = await execa('git', ['-C', repo, 'rev-parse', 'HEAD']).then(({ stdout }) => stdout.trim());

    const adversary = new FakeAdapter({ verdict: { status: 'PASS' } });
    const verifySpy = vi.spyOn(adversary, 'verify');

    const events: RunEvent[] = [];
    const outcome = await verifyDelta({
      repoDir: repo,
      baseRef: head,
      headRef: head,
      adversary,
      onEvent: (e) => events.push(e),
    });

    expect(outcome).toEqual({ skipped: true, reason: 'empty-delta' });
    // adversary.verify never called
    expect(verifySpy).not.toHaveBeenCalled();
    // events contain cleanup but no worktree-verify
    const phases = events.map((e) => e.phase);
    expect(phases).toContain('cleanup');
    expect(phases).not.toContain('worktree-verify');
  });

  it('propagates invalid-ref errors without emitting cleanup (no worktree was created)', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const events: string[] = [];
    await expect(verifyDelta({
      repoDir: repo,
      baseRef: 'not-a-ref',
      headRef: 'HEAD',
      adversary: new FakeAdapter(),
      onEvent: (e) => events.push(e.phase),
    })).rejects.toThrow();
    expect(events).not.toContain('cleanup');
  });
});

describe('conductor.verifyDelta with injected contract', () => {
  it('uses the injected contract (skips commit-subject compilation) and emits contract-compiled with its goal', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const base = await execa('git', ['-C', repo, 'rev-parse', 'HEAD']).then(({ stdout }) => stdout.trim());
    await commit(repo, 'add something', 'something.txt');
    const head = await execa('git', ['-C', repo, 'rev-parse', 'HEAD']).then(({ stdout }) => stdout.trim());

    const injectedContract = {
      goal: 'user-supplied goal from prompts',
      acceptanceCriteria: ['do the thing', 'do it well'],
    };

    const events: RunEvent[] = [];
    const outcome = await verifyDelta({
      repoDir: repo,
      baseRef: base,
      headRef: head,
      adversary: new FakeAdapter({ name: 'fake-adversary', verdict: { status: 'PASS' } }),
      contract: injectedContract,
      onEvent: (e) => events.push(e),
    });

    expect(outcome.skipped).toBe(false);
    if (outcome.skipped) throw new Error('type narrowing');

    // The returned contract is the injected one, not from commit subjects
    expect(outcome.contract.goal).toBe('user-supplied goal from prompts');
    expect(outcome.contract.acceptanceCriteria).toEqual(['do the thing', 'do it well']);

    // contract-compiled event fired with injected goal
    const contractEvent = events.find((e) => e.phase === 'contract-compiled');
    expect(contractEvent).toBeDefined();
    expect(contractEvent?.detail).toBe('user-supplied goal from prompts');
  });

  it('falls back to commit subjects when no contract is injected', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const base = await execa('git', ['-C', repo, 'rev-parse', 'HEAD']).then(({ stdout }) => stdout.trim());
    await commit(repo, 'the commit subject', 'file.txt');
    const head = await execa('git', ['-C', repo, 'rev-parse', 'HEAD']).then(({ stdout }) => stdout.trim());

    const outcome = await verifyDelta({
      repoDir: repo,
      baseRef: base,
      headRef: head,
      adversary: new FakeAdapter({ name: 'fake-adversary', verdict: { status: 'PASS' } }),
      // no contract injected
    });

    expect(outcome.skipped).toBe(false);
    if (outcome.skipped) throw new Error('type narrowing');
    expect(outcome.contract.goal).toContain('the commit subject');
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
