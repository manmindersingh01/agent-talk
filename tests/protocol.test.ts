import { describe, it, expect } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import {
  tribunalPaths,
  writeVerifyInputs,
  loadVerdict,
  VerdictSchema,
  Tier1ContractSchema,
} from '../src/protocol.js';
import type { Contract } from '../src/types.js';

async function tmpDir(): Promise<string> {
  const dir = path.join(os.tmpdir(), `tribunal-proto-${randomUUID().slice(0, 8)}`);
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

describe('protocol', () => {
  it('computes tribunal/ paths under a worktree', () => {
    const p = tribunalPaths('/wt');
    expect(p.contractFile).toBe(path.join('/wt', 'tribunal', 'contract.json'));
    expect(p.diffFile).toBe(path.join('/wt', 'tribunal', 'diff.patch'));
    expect(p.verdictFile).toBe(path.join('/wt', 'tribunal', 'verdict.json'));
  });

  it('writes contract.json and diff.patch for the adversary', async () => {
    const dir = await tmpDir();
    await writeVerifyInputs(dir, { goal: 'g', acceptanceCriteria: ['g'] }, { patch: 'DIFF', isEmpty: false });
    const p = tribunalPaths(dir);
    expect(JSON.parse(await fs.readFile(p.contractFile, 'utf8')).goal).toBe('g');
    expect(await fs.readFile(p.diffFile, 'utf8')).toBe('DIFF');
  });

  it('loads and validates a PASS verdict', async () => {
    const dir = await tmpDir();
    const p = tribunalPaths(dir);
    await fs.mkdir(p.base, { recursive: true });
    await fs.writeFile(p.verdictFile, JSON.stringify({ status: 'PASS' }), 'utf8');
    expect(await loadVerdict(dir)).toEqual({ status: 'PASS' });
  });

  it('throws when no verdict file exists', async () => {
    const dir = await tmpDir();
    await expect(loadVerdict(dir)).rejects.toThrow(/No verdict/);
  });

  it('throws when verdict.json is corrupt JSON', async () => {
    const dir = await tmpDir();
    const p = tribunalPaths(dir);
    await fs.mkdir(p.base, { recursive: true });
    await fs.writeFile(p.verdictFile, '{bad json', 'utf8');
    await expect(loadVerdict(dir)).rejects.toThrow(/not valid JSON/);
  });

  it('rejects a verdict with an unknown status', () => {
    expect(() => VerdictSchema.parse({ status: 'MAYBE' })).toThrow();
  });

  it('requires objection details when status is OBJECTION', () => {
    expect(() => VerdictSchema.parse({ status: 'OBJECTION' })).toThrow();
    expect(VerdictSchema.parse({
      status: 'OBJECTION',
      objection: { class: 'real-bug', evidence: 'x' },
    })).toBeTruthy();
  });
});

describe('Tier1ContractSchema', () => {
  it('fills defaults for assumptions and unresolved when omitted', () => {
    const result = Tier1ContractSchema.parse({ goal: 'add auth', acceptanceCriteria: ['login works'] });
    expect(result.assumptions).toEqual([]);
    expect(result.unresolved).toEqual([]);
  });

  it('rejects an empty acceptanceCriteria array', () => {
    expect(() => Tier1ContractSchema.parse({ goal: 'g', acceptanceCriteria: [] })).toThrow();
  });

  it('rejects an empty goal string', () => {
    expect(() => Tier1ContractSchema.parse({ goal: '', acceptanceCriteria: ['x'] })).toThrow();
  });

  it('accepts the full shape with assumptions and unresolved', () => {
    const result = Tier1ContractSchema.parse({
      goal: 'add rate limiting',
      acceptanceCriteria: ['429 on exceeded quota'],
      assumptions: ['Redis is available'],
      unresolved: ['What is the per-user limit?'],
    });
    expect(result.goal).toBe('add rate limiting');
    expect(result.assumptions).toEqual(['Redis is available']);
    expect(result.unresolved).toEqual(['What is the per-user limit?']);
  });

  it('result is structurally assignable to Contract', () => {
    const tier1 = Tier1ContractSchema.parse({ goal: 'g', acceptanceCriteria: ['c'] });
    // Type-level: Tier1Contract must be assignable to Contract.
    const _contract: Contract = tier1;
    expect(_contract.goal).toBe('g');
  });
});
