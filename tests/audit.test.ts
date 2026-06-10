/**
 * tests/audit.test.ts — TDD for the audit module.
 *
 * HARD RULE: AuditDeps must NEVER include saveState — enforced by type construction.
 * The interface in src/audit.ts has no saveState member; if it did, TypeScript would
 * error at the fake-deps object literals below (excess-property check). This comment
 * documents intent; the type itself is the enforcement.
 */

import { describe, it, expect, vi } from 'vitest';
import type { AuditDeps } from '../src/audit.js';
import { runAudit } from '../src/audit.js';
import type { VerifyDeltaOutcome } from '../src/conductor.js';
import type { CaseRecord } from '../src/cases.js';
import type { AgentAdapter } from '../src/types.js';
import type { Ui } from '../src/ui.js';

// ---------------------------------------------------------------------------
// Shared fakes
// ---------------------------------------------------------------------------

const BASE_SHA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const HEAD_SHA = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

const PASS_OUTCOME: VerifyDeltaOutcome = {
  skipped: false,
  contract: { goal: 'original goal', acceptanceCriteria: ['crit'] },
  diff: { patch: 'diff --git a/x b/x\n+line', isEmpty: false },
  verdict: { status: 'PASS' },
};

const SKIPPED_OUTCOME: VerifyDeltaOutcome = {
  skipped: true,
  reason: 'empty-delta',
};

const fakeAdapter: AgentAdapter = {
  name: 'codex',
  build: vi.fn(),
  verify: vi.fn(),
};

const fakeUi: Ui = {
  phase: vi.fn(),
  agentLine: vi.fn(),
};

function makeDeps(overrides: Partial<AuditDeps> = {}): {
  deps: AuditDeps;
  historyRecords: unknown[];
  outLines: string[];
} {
  const historyRecords: unknown[] = [];
  const outLines: string[] = [];

  const deps: AuditDeps = {
    loadConfig: vi.fn().mockResolvedValue({ worker: 'claude', observer: 'codex', mode: 'auto', specPatterns: ['spec.md'] }),
    loadCases: vi.fn().mockResolvedValue([]),
    verifyDelta: vi.fn().mockResolvedValue(PASS_OUTCOME),
    makeAdversary: vi.fn().mockReturnValue(fakeAdapter),
    ui: fakeUi,
    out: (s: string) => { outLines.push(s); },
    appendHistory: vi.fn().mockImplementation(async (_repoDir: string, record: unknown) => {
      historyRecords.push(record);
    }),
    resolveRef: vi.fn().mockImplementation(async (_repoDir: string, ref: string) => {
      if (ref === `${BASE_SHA}^`) return BASE_SHA;
      if (ref === HEAD_SHA || ref === 'abc123' || ref === BASE_SHA) return HEAD_SHA;
      throw new Error(`unknown commit: ${ref}`);
    }),
    ...overrides,
  };

  return { deps, historyRecords, outLines };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('runAudit', () => {
  it('single sha: resolves base as sha^ and head as sha', async () => {
    const resolveRef = vi.fn()
      .mockResolvedValueOnce(HEAD_SHA)   // HEAD_SHA when resolving the sha itself
      .mockResolvedValueOnce(BASE_SHA);   // BASE_SHA when resolving sha^

    const { deps } = makeDeps({ resolveRef });
    await runAudit('/repo', 'abc123', deps);

    // First call: resolve the commitish itself
    expect(resolveRef).toHaveBeenNthCalledWith(1, '/repo', 'abc123');
    // Second call: resolve sha^
    expect(resolveRef).toHaveBeenNthCalledWith(2, '/repo', `${HEAD_SHA}^`);
  });

  it('range "a..b" resolves both sides independently', async () => {
    const resolveRef = vi.fn()
      .mockResolvedValueOnce(BASE_SHA)   // resolving 'a'
      .mockResolvedValueOnce(HEAD_SHA);   // resolving 'b'

    const { deps } = makeDeps({ resolveRef });
    await runAudit('/repo', `${BASE_SHA}..${HEAD_SHA}`, deps);

    expect(resolveRef).toHaveBeenCalledTimes(2);
    expect(resolveRef).toHaveBeenNthCalledWith(1, '/repo', BASE_SHA);
    expect(resolveRef).toHaveBeenNthCalledWith(2, '/repo', HEAD_SHA);
  });

  it('contract reuse: when prior case has a goal, verifyDelta receives it + label "re-audit (original intent)"', async () => {
    const priorCase: CaseRecord = {
      head: HEAD_SHA,
      base: BASE_SHA,
      goal: 'the original goal from history',
      verdict: 'PASS',
    };
    const resolveRef = vi.fn()
      .mockResolvedValueOnce(HEAD_SHA)
      .mockResolvedValueOnce(BASE_SHA);
    const loadCases = vi.fn().mockResolvedValue([priorCase]);
    const verifyDelta = vi.fn().mockResolvedValue(PASS_OUTCOME);

    const { deps, outLines } = makeDeps({ resolveRef, loadCases, verifyDelta });
    await runAudit('/repo', 'abc123', deps);

    // verifyDelta must have received the prior case's goal as contract
    const callArg = (verifyDelta as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
    expect(callArg.contract).toEqual({
      goal: 'the original goal from history',
      acceptanceCriteria: ['the original goal from history'],
    });

    // Label must be "re-audit (original intent)"
    expect(outLines.some((l) => l.includes('re-audit (original intent)'))).toBe(true);
  });

  it('no-case fallback: verifyDelta receives undefined contract, label is "re-audit (commit messages)"', async () => {
    const resolveRef = vi.fn()
      .mockResolvedValueOnce(HEAD_SHA)
      .mockResolvedValueOnce(BASE_SHA);
    const loadCases = vi.fn().mockResolvedValue([]); // no prior cases
    const verifyDelta = vi.fn().mockResolvedValue(PASS_OUTCOME);

    const { deps, outLines } = makeDeps({ resolveRef, loadCases, verifyDelta });
    await runAudit('/repo', 'abc123', deps);

    const callArg = (verifyDelta as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
    expect(callArg.contract).toBeUndefined();
    expect(outLines.some((l) => l.includes('re-audit (commit messages)'))).toBe(true);
  });

  it('appends history record with audit:true flag', async () => {
    const resolveRef = vi.fn()
      .mockResolvedValueOnce(HEAD_SHA)
      .mockResolvedValueOnce(BASE_SHA);
    const { deps, historyRecords } = makeDeps({ resolveRef });
    await runAudit('/repo', 'abc123', deps);

    expect(historyRecords).toHaveLength(1);
    const record = historyRecords[0] as Record<string, unknown>;
    expect(record['audit']).toBe(true);
    expect(record['head']).toBe(HEAD_SHA);
    expect(record['base']).toBe(BASE_SHA);
    expect(typeof record['at']).toBe('string');
    expect(typeof record['elapsedMs']).toBe('number');
  });

  it('skipped path: appends history with skipped:true and prints "empty delta — nothing to audit"', async () => {
    const resolveRef = vi.fn()
      .mockResolvedValueOnce(HEAD_SHA)
      .mockResolvedValueOnce(BASE_SHA);
    const verifyDelta = vi.fn().mockResolvedValue(SKIPPED_OUTCOME);
    const { deps, historyRecords, outLines } = makeDeps({ resolveRef, verifyDelta });

    const result = await runAudit('/repo', 'abc123', deps);

    expect('skipped' in result && (result as { skipped: true }).skipped).toBe(true);
    expect(outLines.some((l) => l.includes('empty delta') && l.includes('nothing to audit'))).toBe(true);
    const record = historyRecords[0] as Record<string, unknown>;
    expect(record['audit']).toBe(true);
    expect(record['skipped']).toBe(true);
  });

  it('resolveRef throw surfaces as a rejected promise', async () => {
    const resolveRef = vi.fn().mockRejectedValue(new Error('unknown commit: badref'));
    const { deps } = makeDeps({ resolveRef });

    await expect(runAudit('/repo', 'badref', deps)).rejects.toThrow('unknown commit: badref');
  });

  it('history record includes goal and intentSource', async () => {
    const priorCase: CaseRecord = {
      head: HEAD_SHA,
      goal: 'the goal',
    };
    const resolveRef = vi.fn()
      .mockResolvedValueOnce(HEAD_SHA)
      .mockResolvedValueOnce(BASE_SHA);
    const loadCases = vi.fn().mockResolvedValue([priorCase]);

    const { deps, historyRecords } = makeDeps({ resolveRef, loadCases });
    await runAudit('/repo', 'abc123', deps);

    const record = historyRecords[0] as Record<string, unknown>;
    expect(record['goal']).toBe('the goal');
    expect(record['intentSource']).toBe('re-audit (original intent)');
  });

  it('history record on no-case path has intentSource "re-audit (commit messages)" and no goal', async () => {
    const resolveRef = vi.fn()
      .mockResolvedValueOnce(HEAD_SHA)
      .mockResolvedValueOnce(BASE_SHA);
    const loadCases = vi.fn().mockResolvedValue([]);

    const { deps, historyRecords } = makeDeps({ resolveRef, loadCases });
    await runAudit('/repo', 'abc123', deps);

    const record = historyRecords[0] as Record<string, unknown>;
    expect(record['intentSource']).toBe('re-audit (commit messages)');
    expect(record['goal']).toBeUndefined();
  });

  it('OBJECTION history record includes objectionClass and evidence (Fix 2)', async () => {
    const OBJECTION_OUTCOME: VerifyDeltaOutcome = {
      skipped: false,
      contract: { goal: 'the goal', acceptanceCriteria: ['crit'] },
      diff: { patch: 'diff --git a/x b/x\n+line', isEmpty: false },
      verdict: {
        status: 'OBJECTION',
        objection: { class: 'real-bug', evidence: 'null pointer dereference on line 42' },
      },
    };

    const resolveRef = vi.fn()
      .mockResolvedValueOnce(HEAD_SHA)
      .mockResolvedValueOnce(BASE_SHA);
    const verifyDelta = vi.fn().mockResolvedValue(OBJECTION_OUTCOME);
    const { deps, historyRecords } = makeDeps({ resolveRef, verifyDelta });

    await runAudit('/repo', 'abc123', deps);

    expect(historyRecords).toHaveLength(1);
    const record = historyRecords[0] as Record<string, unknown>;
    expect(record['verdict']).toBe('OBJECTION');
    expect(record['objectionClass']).toBe('real-bug');
    expect(record['evidence']).toBe('null pointer dereference on line 42');
  });

  it('triple-dot range "a...b" is normalised to "a..b" — both refs resolved (Fix 6)', async () => {
    const resolveRef = vi.fn()
      .mockResolvedValueOnce(BASE_SHA)
      .mockResolvedValueOnce(HEAD_SHA);

    const { deps } = makeDeps({ resolveRef });
    await runAudit('/repo', `${BASE_SHA}...${HEAD_SHA}`, deps);

    expect(resolveRef).toHaveBeenCalledTimes(2);
    expect(resolveRef).toHaveBeenNthCalledWith(1, '/repo', BASE_SHA);
    expect(resolveRef).toHaveBeenNthCalledWith(2, '/repo', HEAD_SHA);
  });
});
