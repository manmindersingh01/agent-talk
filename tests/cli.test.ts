import { describe, it, expect, vi } from 'vitest';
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

  it('prints the objection class and evidence on OBJECTION', async () => {
    const fakeRun: RunFn = async () => ({
      contract: { goal: 'x', acceptanceCriteria: ['x'] },
      diff: { patch: 'p', isEmpty: false },
      verdict: { status: 'OBJECTION', objection: { class: 'real-bug', evidence: 'missing edge case' } },
    });
    const logs: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((msg: string) => { logs.push(msg); });
    try {
      const program = makeProgram(fakeRun);
      await program.parseAsync(['node', 'tribunal', 'run', 'do thing', '--repo', '/tmp/repo']);
    } finally {
      spy.mockRestore();
    }
    expect(logs.join('\n')).toContain('OBJECTION [real-bug]: missing edge case');
  });

  it('selects the agents from --primary and --adversary', async () => {
    const calls: RunOptions[] = [];
    const fakeRun: RunFn = async (opts) => {
      calls.push(opts);
      return {
        contract: { goal: 'x', acceptanceCriteria: ['x'] },
        diff: { patch: 'p', isEmpty: false },
        verdict: { status: 'PASS' },
      };
    };
    const program = makeProgram(fakeRun);
    await program.parseAsync(['node', 'tribunal', 'run', 'do thing', '--repo', '/tmp/repo', '--primary', 'codex', '--adversary', 'claude']);
    expect(calls[0].primary.name).toBe('codex');
    expect(calls[0].adversary.name).toBe('claude-code');
  });

  it('rejects an unknown agent name', async () => {
    const fakeRun: RunFn = async () => {
      throw new Error('should not be called');
    };
    const program = makeProgram(fakeRun);
    await expect(
      program.parseAsync(['node', 'tribunal', 'run', 'do thing', '--primary', 'gemini']),
    ).rejects.toThrow(/Allowed choices/i);
  });

  it('warns when primary and adversary are the same vendor but still runs', async () => {
    const calls: RunOptions[] = [];
    const fakeRun: RunFn = async (opts) => {
      calls.push(opts);
      return {
        contract: { goal: 'x', acceptanceCriteria: ['x'] },
        diff: { patch: 'p', isEmpty: false },
        verdict: { status: 'PASS' },
      };
    };
    const warnings: string[] = [];
    const spy = vi.spyOn(console, 'warn').mockImplementation((msg: string) => { warnings.push(msg); });
    try {
      const program = makeProgram(fakeRun);
      await program.parseAsync(['node', 'tribunal', 'run', 'do thing', '--repo', '/tmp/repo', '--primary', 'claude', '--adversary', 'claude']);
    } finally {
      spy.mockRestore();
    }
    expect(calls).toHaveLength(1);
    expect(calls[0].primary.name).toBe('claude-code');
    expect(calls[0].adversary.name).toBe('claude-code');
    expect(warnings.join('\n')).toContain('same vendor');
  });
});
