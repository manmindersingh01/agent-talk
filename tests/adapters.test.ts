import { describe, it, expect } from 'vitest';
import { ClaudeAdapter, DEFAULT_AGENT_TIMEOUT_MS } from '../src/adapters/claude.js';
import { CodexAdapter } from '../src/adapters/codex.js';
import type { Spawn } from '../src/adapters/claude.js';
import { tribunalPaths } from '../src/protocol.js';

interface SpawnCall { file: string; args: string[]; cwd: string; onOutput?: (line: string) => void; timeoutMs?: number; }

function recorder() {
  const calls: SpawnCall[] = [];
  const spawn: Spawn = async (file: string, args: string[], opts: { cwd: string; onOutput?: (line: string) => void; timeoutMs?: number }) => {
    calls.push({ file, args, cwd: opts.cwd, onOutput: opts.onOutput, timeoutMs: opts.timeoutMs });
  };
  return { calls, spawn };
}

describe('ClaudeAdapter', () => {
  it('builds with the documented headless flag triple and the instruction in the prompt', async () => {
    const { calls, spawn } = recorder();
    const a = new ClaudeAdapter(spawn);
    expect(a.name).toBe('claude-code');
    await a.build({ text: 'add rate limiting' }, '/wt');
    const c = calls[0];
    expect(c.file).toBe('claude');
    expect(c.cwd).toBe('/wt');
    expect(c.args).toContain('-p');
    expect(c.args).toContain('--permission-mode');
    expect(c.args).toContain('acceptEdits');
    expect(c.args).not.toContain('--bare');
    expect(c.args).toContain('--output-format');
    expect(c.args).toContain('stream-json');
    expect(c.args).toContain('--verbose');
    expect(c.args).toContain('--allowedTools');
    expect(c.args.join(' ')).toContain('add rate limiting');
  });

  it('verify() points the agent at the contract/diff files and the verdict target', async () => {
    const { calls, spawn } = recorder();
    const a = new ClaudeAdapter(spawn);
    await a.verify('/wt');
    const p = tribunalPaths('/wt');
    const joined = calls[0].args.join(' ');
    expect(joined).toContain(p.contractFile);
    expect(joined).toContain(p.diffFile);
    expect(joined).toContain(p.verdictFile);
  });

  it('passes onOutput through to spawn opts when constructing with onOutput', async () => {
    const { calls, spawn } = recorder();
    const onOutput = (line: string) => { void line; };
    const a = new ClaudeAdapter(spawn, onOutput);
    await a.build({ text: 'do thing' }, '/wt');
    expect(calls[0].onOutput).toBe(onOutput);
  });

  it('passes onOutput through to verify() spawn opts', async () => {
    const { calls, spawn } = recorder();
    const onOutput = (line: string) => { void line; };
    const a = new ClaudeAdapter(spawn, onOutput);
    await a.verify('/wt');
    expect(calls[0].onOutput).toBe(onOutput);
  });

  it('passes DEFAULT_AGENT_TIMEOUT_MS (600000) by default', async () => {
    const { calls, spawn } = recorder();
    const a = new ClaudeAdapter(spawn);
    await a.build({ text: 'do thing' }, '/wt');
    expect(calls[0].timeoutMs).toBe(600_000);
  });

  it('passes a custom timeoutMs when specified', async () => {
    const { calls, spawn } = recorder();
    const a = new ClaudeAdapter(spawn, undefined, 5_000);
    await a.build({ text: 'do thing' }, '/wt');
    expect(calls[0].timeoutMs).toBe(5_000);
  });

  it('passes timeoutMs through to verify() spawn opts', async () => {
    const { calls, spawn } = recorder();
    const a = new ClaudeAdapter(spawn, undefined, 12_000);
    await a.verify('/wt');
    expect(calls[0].timeoutMs).toBe(12_000);
  });

  it('verify() prompt includes unresolved guidance and context-only instruction', async () => {
    const { calls, spawn } = recorder();
    const a = new ClaudeAdapter(spawn);
    await a.verify('/wt');
    const joined = calls[0].args.join(' ');
    expect(joined).toContain('unresolved');
    expect(joined).toContain('context only');
  });
});

describe('CodexAdapter', () => {
  it('uses `exec` with the documented sandbox/approval flags', async () => {
    const { calls, spawn } = recorder();
    const a = new CodexAdapter(spawn);
    expect(a.name).toBe('codex');
    await a.build({ text: 'do thing' }, '/wt');
    const c = calls[0];
    expect(c.file).toBe('codex');
    expect(c.args[0]).toBe('exec');
    expect(c.args).toContain('--sandbox');
    expect(c.args).toContain('workspace-write');
    expect(c.args).not.toContain('--ask-for-approval');
    expect(c.args).toContain('--skip-git-repo-check');
    expect(c.args).toContain('--json');
  });

  it('passes onOutput through to spawn opts when constructing with onOutput', async () => {
    const { calls, spawn } = recorder();
    const onOutput = (line: string) => { void line; };
    const a = new CodexAdapter(spawn, onOutput);
    await a.build({ text: 'do thing' }, '/wt');
    expect(calls[0].onOutput).toBe(onOutput);
  });

  it('passes onOutput through to verify() spawn opts', async () => {
    const { calls, spawn } = recorder();
    const onOutput = (line: string) => { void line; };
    const a = new CodexAdapter(spawn, onOutput);
    await a.verify('/wt');
    expect(calls[0].onOutput).toBe(onOutput);
  });

  it('passes DEFAULT_AGENT_TIMEOUT_MS (600000) by default', async () => {
    const { calls, spawn } = recorder();
    const a = new CodexAdapter(spawn);
    await a.build({ text: 'do thing' }, '/wt');
    expect(calls[0].timeoutMs).toBe(600_000);
  });

  it('passes a custom timeoutMs when specified', async () => {
    const { calls, spawn } = recorder();
    const a = new CodexAdapter(spawn, undefined, 7_000);
    await a.build({ text: 'do thing' }, '/wt');
    expect(calls[0].timeoutMs).toBe(7_000);
  });

  it('passes timeoutMs through to verify() spawn opts', async () => {
    const { calls, spawn } = recorder();
    const a = new CodexAdapter(spawn, undefined, 15_000);
    await a.verify('/wt');
    expect(calls[0].timeoutMs).toBe(15_000);
  });

  it('verify() prompt includes unresolved guidance and context-only instruction', async () => {
    const { calls, spawn } = recorder();
    const a = new CodexAdapter(spawn);
    await a.verify('/wt');
    const joined = calls[0].args.join(' ');
    expect(joined).toContain('unresolved');
    expect(joined).toContain('context only');
  });
});
