import { describe, it, expect } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeDistiller, DISTILL_TIMEOUT_MS } from '../src/distill.js';
import type { Spawn } from '../src/adapters/claude.js';

// ---------------------------------------------------------------------------
// Recorder-spawn helpers — no real CLIs invoked
// ---------------------------------------------------------------------------

interface SpawnCall {
  file: string;
  args: string[];
  cwd: string;
  timeoutMs?: number;
}

/** Simple recorder: captures spawn calls and returns immediately. */
function recorder(): { calls: SpawnCall[]; spawn: Spawn } {
  const calls: SpawnCall[] = [];
  const spawn: Spawn = async (file, args, opts) => {
    calls.push({ file, args, cwd: opts.cwd, timeoutMs: opts.timeoutMs });
  };
  return { calls, spawn };
}

/** Recorder that also writes a file into the cwd before resolving. */
function writerSpawn(content: string): { calls: SpawnCall[]; spawn: Spawn } {
  const calls: SpawnCall[] = [];
  const spawn: Spawn = async (file, args, opts) => {
    calls.push({ file, args, cwd: opts.cwd, timeoutMs: opts.timeoutMs });
    await fs.writeFile(path.join(opts.cwd, 'contract-draft.json'), content, 'utf8');
  };
  return { calls, spawn };
}

/** Recorder that rejects (simulates spawn/timeout failure). */
function rejectingSpawn(msg = 'spawn failed'): Spawn {
  return async () => {
    throw new Error(msg);
  };
}

/** A minimal valid draft JSON the distiller should accept. */
const VALID_DRAFT = JSON.stringify({
  goal: 'Add rate limiting to the API',
  acceptanceCriteria: ['Requests above 100/min are rejected with 429'],
  assumptions: ['Uses in-memory counter'],
  unresolved: [],
});

// ---------------------------------------------------------------------------
// 1. claude argv
// ---------------------------------------------------------------------------

describe('makeDistiller — claude argv', () => {
  it('spawns "claude" with -p, stream-json, Write allowlist', async () => {
    const { calls, spawn } = recorder();
    const distill = makeDistiller('claude', { spawn });
    await distill('/repo', { blessed: null, prompts: ['add rate limiting'] });
    expect(calls).toHaveLength(1);
    const c = calls[0];
    expect(c.file).toBe('claude');
    expect(c.args).toContain('-p');
    expect(c.args).toContain('stream-json');
    expect(c.args).toContain('Write');
  });

  it('prompt contains the target file path', async () => {
    const { calls, spawn } = recorder();
    const distill = makeDistiller('claude', { spawn });
    await distill('/repo', { blessed: null, prompts: ['add rate limiting'] });
    const prompt = calls[0].args[calls[0].args.indexOf('-p') + 1];
    expect(prompt).toContain('contract-draft.json');
  });

  it('cwd is under os.tmpdir()', async () => {
    const { calls, spawn } = recorder();
    const distill = makeDistiller('claude', { spawn });
    await distill('/repo', { blessed: null, prompts: ['x'] });
    expect(calls[0].cwd.startsWith(os.tmpdir())).toBe(true);
  });

  it('uses DISTILL_TIMEOUT_MS by default', async () => {
    const { calls, spawn } = recorder();
    const distill = makeDistiller('claude', { spawn });
    await distill('/repo', { blessed: null, prompts: ['x'] });
    expect(calls[0].timeoutMs).toBe(DISTILL_TIMEOUT_MS);
  });

  it('passes a custom timeoutMs through', async () => {
    const { calls, spawn } = recorder();
    const distill = makeDistiller('claude', { spawn, timeoutMs: 5_000 });
    await distill('/repo', { blessed: null, prompts: ['x'] });
    expect(calls[0].timeoutMs).toBe(5_000);
  });

  it('prompt does NOT contain STANDING PROJECT INTENT when blessed is null', async () => {
    const { calls, spawn } = recorder();
    const distill = makeDistiller('claude', { spawn });
    await distill('/repo', { blessed: null, prompts: ['do the thing'] });
    const prompt = calls[0].args[calls[0].args.indexOf('-p') + 1];
    expect(prompt).not.toContain('STANDING PROJECT INTENT');
  });
});

// ---------------------------------------------------------------------------
// 2. codex argv
// ---------------------------------------------------------------------------

describe('makeDistiller — codex argv', () => {
  it('spawns "codex" with exec as first arg and sandbox workspace-write', async () => {
    const { calls, spawn } = recorder();
    const distill = makeDistiller('codex', { spawn });
    await distill('/repo', { blessed: null, prompts: ['add rate limiting'] });
    expect(calls).toHaveLength(1);
    const c = calls[0];
    expect(c.file).toBe('codex');
    expect(c.args[0]).toBe('exec');
    expect(c.args).toContain('--sandbox');
    expect(c.args).toContain('workspace-write');
  });

  it('prompt contains the target file path', async () => {
    const { calls, spawn } = recorder();
    const distill = makeDistiller('codex', { spawn });
    await distill('/repo', { blessed: null, prompts: ['x'] });
    // For codex: exec <prompt> [flags], so the prompt is args[1]
    expect(calls[0].args[1]).toContain('contract-draft.json');
  });
});

// ---------------------------------------------------------------------------
// 3. blessed present → STANDING header + content in prompt
// ---------------------------------------------------------------------------

describe('makeDistiller — blessed intent', () => {
  it('prompt contains STANDING PROJECT INTENT and the blessed text when blessed is provided', async () => {
    const { calls, spawn } = recorder();
    const distill = makeDistiller('claude', { spawn });
    await distill('/repo', { blessed: 'This is the holy intent.', prompts: ['x'] });
    const prompt = calls[0].args[calls[0].args.indexOf('-p') + 1];
    expect(prompt).toContain('STANDING PROJECT INTENT');
    expect(prompt).toContain('This is the holy intent.');
  });
});

// ---------------------------------------------------------------------------
// 4. Happy path: fake spawn writes valid draft → returns parsed contract
// ---------------------------------------------------------------------------

describe('makeDistiller — happy path', () => {
  it('returns the parsed contract when the agent writes a valid draft', async () => {
    const { spawn } = writerSpawn(VALID_DRAFT);
    const distill = makeDistiller('claude', { spawn });
    const result = await distill('/repo', { blessed: null, prompts: ['add rate limiting'] });
    expect(result).not.toBeNull();
    expect(result!.goal).toBe('Add rate limiting to the API');
    expect(result!.acceptanceCriteria).toHaveLength(1);
    expect(result!.assumptions).toEqual(['Uses in-memory counter']);
    expect(result!.unresolved).toEqual([]);
  });

  it('defaults fill for missing assumptions/unresolved arrays', async () => {
    const minimal = JSON.stringify({ goal: 'Do X', acceptanceCriteria: ['X is done'] });
    const { spawn } = writerSpawn(minimal);
    const distill = makeDistiller('claude', { spawn });
    const result = await distill('/repo', { blessed: null, prompts: ['x'] });
    expect(result).not.toBeNull();
    expect(result!.assumptions).toEqual([]);
    expect(result!.unresolved).toEqual([]);
  });

  it('cleans up the tmp directory on success', async () => {
    const { calls, spawn } = writerSpawn(VALID_DRAFT);
    const distill = makeDistiller('claude', { spawn });
    await distill('/repo', { blessed: null, prompts: ['x'] });
    const tmpDir = calls[0].cwd;
    await expect(fs.stat(tmpDir)).rejects.toThrow();
  });
});

// ---------------------------------------------------------------------------
// 5. Fake spawn writes invalid JSON → null
// ---------------------------------------------------------------------------

describe('makeDistiller — invalid JSON', () => {
  it('returns null and cleans up when agent writes garbage JSON', async () => {
    const { calls, spawn } = writerSpawn('not json at all!!');
    const distill = makeDistiller('claude', { spawn });
    const result = await distill('/repo', { blessed: null, prompts: ['x'] });
    expect(result).toBeNull();
    const tmpDir = calls[0].cwd;
    await expect(fs.stat(tmpDir)).rejects.toThrow();
  });
});

// ---------------------------------------------------------------------------
// 6. Fake spawn writes schema-violating JSON → null
// ---------------------------------------------------------------------------

describe('makeDistiller — schema violation', () => {
  it('returns null when JSON has empty goal (fails min(1))', async () => {
    const bad = JSON.stringify({ goal: '', acceptanceCriteria: ['something'] });
    const { calls, spawn } = writerSpawn(bad);
    const distill = makeDistiller('claude', { spawn });
    const result = await distill('/repo', { blessed: null, prompts: ['x'] });
    expect(result).toBeNull();
    const tmpDir = calls[0].cwd;
    await expect(fs.stat(tmpDir)).rejects.toThrow();
  });

  it('returns null when acceptanceCriteria is empty (fails min(1))', async () => {
    const bad = JSON.stringify({ goal: 'Do something', acceptanceCriteria: [] });
    const { calls, spawn } = writerSpawn(bad);
    const distill = makeDistiller('claude', { spawn });
    const result = await distill('/repo', { blessed: null, prompts: ['x'] });
    expect(result).toBeNull();
    const tmpDir = calls[0].cwd;
    await expect(fs.stat(tmpDir)).rejects.toThrow();
  });
});

// ---------------------------------------------------------------------------
// 7. Fake spawn rejects → null
// ---------------------------------------------------------------------------

describe('makeDistiller — spawn rejects', () => {
  it('returns null and cleans up the tmp dir when spawn throws', async () => {
    let capturedCwd: string | undefined;
    const spawn: Spawn = async (_file, _args, opts) => {
      capturedCwd = opts.cwd;
      throw new Error('ETIMEDOUT');
    };
    const distill = makeDistiller('claude', { spawn });
    const result = await distill('/repo', { blessed: null, prompts: ['x'] });
    expect(result).toBeNull();
    expect(capturedCwd).toBeDefined();
    await expect(fs.stat(capturedCwd!)).rejects.toThrow();
  });
});

// ---------------------------------------------------------------------------
// 8. Fake spawn writes nothing → null
// ---------------------------------------------------------------------------

describe('makeDistiller — no file written', () => {
  it('returns null and cleans up when the agent writes nothing', async () => {
    const { calls, spawn } = recorder(); // writes nothing
    const distill = makeDistiller('claude', { spawn });
    const result = await distill('/repo', { blessed: null, prompts: ['x'] });
    expect(result).toBeNull();
    const tmpDir = calls[0].cwd;
    await expect(fs.stat(tmpDir)).rejects.toThrow();
  });
});
