import { describe, it, expect } from 'vitest';
import { makeProgram, type RunFn } from '../src/cli.js';
import type { RunOptions, RunOutcome } from '../src/conductor.js';

describe('cli', () => {
  it('parses `run <instruction> --repo` and calls the injected run impl', async () => {
    const calls: RunOptions[] = [];
    const fakeRun: RunFn = async (opts) => {
      calls.push(opts);
      const outcome: RunOutcome = {
        contract: { goal: 'x', acceptanceCriteria: ['x'] },
        diff: { patch: 'p', isEmpty: false },
        verdict: { status: 'PASS' },
      };
      return outcome;
    };
    const program = makeProgram(fakeRun);
    await program.parseAsync(['node', 'tribunal', 'run', 'add rate limiting', '--repo', '/tmp/repo']);
    expect(calls).toHaveLength(1);
    expect(calls[0].instruction.text).toBe('add rate limiting');
    expect(calls[0].repoDir).toBe('/tmp/repo');
    expect(calls[0].primary.name).toBe('claude-code');
    expect(calls[0].adversary.name).toBe('codex');
  });
});
