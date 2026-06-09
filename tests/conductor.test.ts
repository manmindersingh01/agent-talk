import { describe, it, expect, afterEach } from 'vitest';
import { makeTempRepo, cleanup } from './helpers/tempRepo.js';
import { run, EmptyDiffError } from '../src/conductor.js';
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
});
