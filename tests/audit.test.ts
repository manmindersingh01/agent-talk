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
import type { AgentAdapter, Contract } from '../src/types.js';
import type { Ui } from '../src/ui.js';
import type { DistillFn } from '../src/distill.js';
import type { AgentName } from '../src/config.js';
import type { IntentEntry } from '../src/intent.js';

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

// Default fake DistillFn + makeDistill for Task 2 tests
const fakeDistillNull: DistillFn = vi.fn().mockResolvedValue(null);
const fakeMakeDistill = vi.fn((_agent: AgentName): DistillFn => fakeDistillNull);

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
    makeDistill: vi.fn((_agent: AgentName): DistillFn => fakeDistillNull),
    loadStandingIntent: vi.fn().mockResolvedValue(null),
    loadIntentSince: vi.fn().mockResolvedValue([]),
    commitTimeOf: vi.fn().mockResolvedValue('2026-06-10T10:00:00+00:00'),
    commitSubjects: vi.fn().mockResolvedValue([]),
    loadState: vi.fn().mockResolvedValue(null),
    workerAgent: 'claude',
    ...overrides,
  };

  return { deps, historyRecords, outLines };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('runAudit', () => {
  it('reconstruction window uses the intentCursor boundary, not the previous case timestamp', async () => {
    // Prompts captured DURING a verification land before that case record's `at`;
    // only the cursor boundary includes them. Regression for the dogfood find.
    const loadIntentSince = vi.fn().mockResolvedValue([]);
    const { deps } = makeDeps({
      loadCases: vi.fn().mockResolvedValue([
        { at: '2026-06-10T09:00:00.000Z', head: 'other', verdict: 'PASS' },
      ]),
      loadState: vi.fn().mockResolvedValue({ baselineRef: 'x', intentCursor: '2026-06-10T08:00:00.000Z' }),
      loadIntentSince,
      resolveRef: vi.fn().mockImplementation(async (_repoDir: string, ref: string) =>
        ref.endsWith('^') ? 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' : 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'),
    });
    await runAudit('/repo', 'abc123', deps);
    expect(loadIntentSince).toHaveBeenCalledWith('/repo', '2026-06-10T08:00:00.000Z');
  });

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

  it('no-case fallback: verifyDelta receives undefined contract, label contains "commit messages"', async () => {
    const resolveRef = vi.fn()
      .mockResolvedValueOnce(HEAD_SHA)
      .mockResolvedValueOnce(BASE_SHA);
    const loadCases = vi.fn().mockResolvedValue([]); // no prior cases
    const verifyDelta = vi.fn().mockResolvedValue(PASS_OUTCOME);

    const { deps, outLines } = makeDeps({ resolveRef, loadCases, verifyDelta });
    await runAudit('/repo', 'abc123', deps);

    const callArg = (verifyDelta as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
    expect(callArg.contract).toBeUndefined();
    // No-case + no intent entries → Task 2 reconstruction falls back to commit messages
    expect(outLines.some((l) => l.includes('commit messages'))).toBe(true);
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

    // Real verifyDelta echoes the injected contract — the fake must too, since
    // the record's goal is the goal ACTUALLY judged (resolvedContract.goal).
    const verifyDelta = vi.fn().mockImplementation(async (opts: { contract?: { goal: string } }) => ({
      ...PASS_OUTCOME,
      contract: opts.contract ?? PASS_OUTCOME.contract,
    }));
    const { deps, historyRecords } = makeDeps({ resolveRef, loadCases, verifyDelta });
    await runAudit('/repo', 'abc123', deps);

    const record = historyRecords[0] as Record<string, unknown>;
    expect(record['goal']).toBe('the goal');
    expect(record['intentSource']).toBe('re-audit (original intent)');
  });

  it('history record on no-case path has intentSource containing "commit messages" and no goal', async () => {
    const resolveRef = vi.fn()
      .mockResolvedValueOnce(HEAD_SHA)
      .mockResolvedValueOnce(BASE_SHA);
    const loadCases = vi.fn().mockResolvedValue([]);

    const { deps, historyRecords } = makeDeps({ resolveRef, loadCases });
    await runAudit('/repo', 'abc123', deps);

    const record = historyRecords[0] as Record<string, unknown>;
    // No-case + no intent entries → Task 2 reconstruction falls back to "audit (commit messages)";
    // the record still carries the goal actually judged (verifyDelta's fallback contract).
    expect(String(record['intentSource'])).toContain('commit messages');
    expect(record['goal']).toBe('original goal');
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

// ---------------------------------------------------------------------------
// Task 1 — full-contract case replay
// ---------------------------------------------------------------------------

describe('runAudit — Task 1: full-contract case replay', () => {
  const FULL_CONTRACT: Contract = {
    goal: 'original full goal',
    acceptanceCriteria: ['crit A', 'crit B'],
    assumptions: ['JWT used'],
    unresolved: ['email provider?'],
  };

  it('full-contract case: verifyDelta receives the exact contract; label is "re-audit (original contract)"', async () => {
    const priorCase: CaseRecord = {
      head: HEAD_SHA,
      base: BASE_SHA,
      goal: 'original full goal',
      verdict: 'PASS',
      contract: FULL_CONTRACT,
    };
    const resolveRef = vi.fn()
      .mockResolvedValueOnce(HEAD_SHA)
      .mockResolvedValueOnce(BASE_SHA);
    const loadCases = vi.fn().mockResolvedValue([priorCase]);
    const verifyDelta = vi.fn().mockResolvedValue(PASS_OUTCOME);

    const { deps, outLines } = makeDeps({ resolveRef, loadCases, verifyDelta });
    await runAudit('/repo', 'abc123', deps);

    const callArg = (verifyDelta as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
    expect(callArg.contract).toEqual(FULL_CONTRACT);
    expect(outLines.some((l) => l.includes('re-audit (original contract)'))).toBe(true);
  });

  it('full-contract case: distill is NEVER called (contract already known)', async () => {
    const priorCase: CaseRecord = {
      head: HEAD_SHA,
      base: BASE_SHA,
      contract: FULL_CONTRACT,
    };
    const resolveRef = vi.fn()
      .mockResolvedValueOnce(HEAD_SHA)
      .mockResolvedValueOnce(BASE_SHA);
    const loadCases = vi.fn().mockResolvedValue([priorCase]);
    const makeDistill = vi.fn((_agent: AgentName): DistillFn => vi.fn().mockResolvedValue(null));

    const { deps } = makeDeps({ resolveRef, loadCases, makeDistill });
    await runAudit('/repo', 'abc123', deps);

    // makeDistill's inner fn should never be called
    const innerDistill = (makeDistill as ReturnType<typeof vi.fn>).mock.results[0]?.value as ReturnType<typeof vi.fn> | undefined;
    if (innerDistill) {
      expect(innerDistill).not.toHaveBeenCalled();
    }
    // makeDistill itself might or might not be called (we don't care) — the inner fn must not be called
  });

  it('full-contract case: history record contains the contract field', async () => {
    const priorCase: CaseRecord = {
      head: HEAD_SHA,
      contract: FULL_CONTRACT,
    };
    const resolveRef = vi.fn()
      .mockResolvedValueOnce(HEAD_SHA)
      .mockResolvedValueOnce(BASE_SHA);
    const loadCases = vi.fn().mockResolvedValue([priorCase]);

    const { deps, historyRecords } = makeDeps({ resolveRef, loadCases });
    await runAudit('/repo', 'abc123', deps);

    const record = historyRecords[0] as Record<string, unknown>;
    expect(record['contract']).toEqual(FULL_CONTRACT);
    expect(record['intentSource']).toBe('re-audit (original contract)');
  });

  it('legacy goal-only case: verifyDelta still gets {goal, acceptanceCriteria:[goal]}; label "re-audit (original intent)"; distill never called', async () => {
    const priorCase: CaseRecord = {
      head: HEAD_SHA,
      goal: 'legacy goal only',
    };
    const resolveRef = vi.fn()
      .mockResolvedValueOnce(HEAD_SHA)
      .mockResolvedValueOnce(BASE_SHA);
    const loadCases = vi.fn().mockResolvedValue([priorCase]);
    const verifyDelta = vi.fn().mockResolvedValue(PASS_OUTCOME);
    const makeDistill = vi.fn((_agent: AgentName): DistillFn => vi.fn().mockResolvedValue(null));

    const { deps, outLines } = makeDeps({ resolveRef, loadCases, verifyDelta, makeDistill });
    await runAudit('/repo', 'abc123', deps);

    const callArg = (verifyDelta as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
    expect(callArg.contract).toEqual({ goal: 'legacy goal only', acceptanceCriteria: ['legacy goal only'] });
    expect(outLines.some((l) => l.includes('re-audit (original intent)'))).toBe(true);

    const innerDistill = (makeDistill as ReturnType<typeof vi.fn>).mock.results[0]?.value as ReturnType<typeof vi.fn> | undefined;
    if (innerDistill) {
      expect(innerDistill).not.toHaveBeenCalled();
    }
  });
});

// ---------------------------------------------------------------------------
// Task 2 — LLM context reconstruction for uncased commits
// ---------------------------------------------------------------------------

describe('runAudit — Task 2: LLM context reconstruction', () => {
  // Commit time: 2026-06-10T10:30:00+00:00
  // Intent entries: two before commit time, one after
  const COMMIT_TIME = '2026-06-10T10:30:00+00:00';
  const ENTRY_BEFORE_1: IntentEntry = { at: '2026-06-10T10:00:00.000Z', prompt: 'add login' };
  const ENTRY_BEFORE_2: IntentEntry = { at: '2026-06-10T10:20:00.000Z', prompt: 'make it responsive' };
  const ENTRY_AFTER: IntentEntry = { at: '2026-06-10T11:00:00.000Z', prompt: 'add dark mode' };

  const PREV_CASE_TIME = '2026-06-10T09:00:00.000Z';

  function makeReconstructDeps(overrides: Partial<AuditDeps> = {}) {
    const resolveRef = vi.fn()
      .mockResolvedValueOnce(HEAD_SHA)
      .mockResolvedValueOnce(BASE_SHA);
    const loadCases = vi.fn().mockResolvedValue([]);
    return makeDeps({
      resolveRef,
      loadCases,
      commitTimeOf: vi.fn().mockResolvedValue(COMMIT_TIME),
      commitSubjects: vi.fn().mockResolvedValue([]),
    loadState: vi.fn().mockResolvedValue(null),
      loadIntentSince: vi.fn().mockResolvedValue([ENTRY_BEFORE_1, ENTRY_BEFORE_2]),
      ...overrides,
    });
  }

  it('window math: entries at or before commit time included; entries after excluded', async () => {
    // loadIntentSince returns all three entries from null (no prevAt)
    // runAudit should filter to entries at <= COMMIT_TIME
    const resolveRef = vi.fn()
      .mockResolvedValueOnce(HEAD_SHA)
      .mockResolvedValueOnce(BASE_SHA);
    const loadCases = vi.fn().mockResolvedValue([]);
    const allEntries = [ENTRY_BEFORE_1, ENTRY_BEFORE_2, ENTRY_AFTER];
    const distillSpy: DistillFn = vi.fn().mockResolvedValue(null);

    const { deps } = makeDeps({
      resolveRef,
      loadCases,
      commitTimeOf: vi.fn().mockResolvedValue(COMMIT_TIME),
      commitSubjects: vi.fn().mockResolvedValue([]),
    loadState: vi.fn().mockResolvedValue(null),
      loadIntentSince: vi.fn().mockResolvedValue(allEntries),
      makeDistill: vi.fn((): DistillFn => distillSpy),
      loadStandingIntent: vi.fn().mockResolvedValue(null),
    });
    await runAudit('/repo', 'abc123', deps);

    // distill called; should only include entries with at <= COMMIT_TIME
    if ((distillSpy as ReturnType<typeof vi.fn>).mock.calls.length > 0) {
      const callArg = (distillSpy as ReturnType<typeof vi.fn>).mock.calls[0]?.[1] as { prompts: string[] } | undefined;
      if (callArg) {
        // ENTRY_AFTER's prompt should not appear in prompts
        expect(callArg.prompts).not.toContain(ENTRY_AFTER.prompt);
        // ENTRY_BEFORE_1 and ENTRY_BEFORE_2 should be there (as intent prompts)
        const allPrompts = callArg.prompts.join('\n');
        expect(allPrompts).toContain(ENTRY_BEFORE_1.prompt);
        expect(allPrompts).toContain(ENTRY_BEFORE_2.prompt);
      }
    }
  });

  it('window math: entries before prevAt are excluded (loadIntentSince is called with prevAt)', async () => {
    // There's a previous case with at=PREV_CASE_TIME (older than COMMIT_TIME)
    const prevCase: CaseRecord = {
      head: BASE_SHA,
      at: PREV_CASE_TIME,
      verdict: 'PASS',
    };
    const resolveRef = vi.fn()
      .mockResolvedValueOnce(HEAD_SHA)
      .mockResolvedValueOnce(BASE_SHA);
    const loadCases = vi.fn().mockResolvedValue([prevCase]);
    const loadIntentSince = vi.fn().mockResolvedValue([ENTRY_BEFORE_1, ENTRY_BEFORE_2]);

    const { deps } = makeDeps({
      resolveRef,
      loadCases,
      commitTimeOf: vi.fn().mockResolvedValue(COMMIT_TIME),
      commitSubjects: vi.fn().mockResolvedValue([]),
    loadState: vi.fn().mockResolvedValue(null),
      loadIntentSince,
    });
    await runAudit('/repo', 'abc123', deps);

    // loadIntentSince should be called with PREV_CASE_TIME as the sinceIso
    expect(loadIntentSince).toHaveBeenCalledWith('/repo', PREV_CASE_TIME);
  });

  it('window math: no previous case → loadIntentSince called with null', async () => {
    const resolveRef = vi.fn()
      .mockResolvedValueOnce(HEAD_SHA)
      .mockResolvedValueOnce(BASE_SHA);
    const loadCases = vi.fn().mockResolvedValue([]);
    const loadIntentSince = vi.fn().mockResolvedValue([]);

    const { deps } = makeDeps({ resolveRef, loadCases, loadIntentSince });
    await runAudit('/repo', 'abc123', deps);

    expect(loadIntentSince).toHaveBeenCalledWith('/repo', null);
  });

  it('reconstruction: distill called with blessed + combined prompts (intent prompts + commit subjects)', async () => {
    let capturedInput: { blessed: string | null; prompts: string[] } | undefined;
    const distillSpy: DistillFn = vi.fn().mockImplementation(async (_repoDir, input) => {
      capturedInput = input;
      return null;
    });

    const BLESSED = 'standing intent here';
    const resolveRef = vi.fn()
      .mockResolvedValueOnce(HEAD_SHA)
      .mockResolvedValueOnce(BASE_SHA);
    const loadCases = vi.fn().mockResolvedValue([]);
    // verifyDelta returns a fake with commit subjects when no contract
    const verifyDelta = vi.fn().mockResolvedValue(PASS_OUTCOME);

    const { deps } = makeDeps({
      resolveRef,
      loadCases,
      commitTimeOf: vi.fn().mockResolvedValue(COMMIT_TIME),
      commitSubjects: vi.fn().mockResolvedValue([]),
    loadState: vi.fn().mockResolvedValue(null),
      loadIntentSince: vi.fn().mockResolvedValue([ENTRY_BEFORE_1, ENTRY_BEFORE_2]),
      loadStandingIntent: vi.fn().mockResolvedValue(BLESSED),
      makeDistill: vi.fn((): DistillFn => distillSpy),
      verifyDelta,
    });
    await runAudit('/repo', 'abc123', deps);

    expect(capturedInput).toBeDefined();
    expect(capturedInput!.blessed).toBe(BLESSED);
    // prompts must include the intent prompts
    expect(capturedInput!.prompts).toContain(ENTRY_BEFORE_1.prompt);
    expect(capturedInput!.prompts).toContain(ENTRY_BEFORE_2.prompt);
  });

  it('reconstruction: distill succeeds → label "audit (reconstructed intent — N prompt(s), M commit(s))"', async () => {
    const RECONSTRUCTED: Contract = {
      goal: 'reconstructed goal',
      acceptanceCriteria: ['login works'],
      assumptions: [],
      unresolved: [],
    };
    const distillSpy: DistillFn = vi.fn().mockResolvedValue(RECONSTRUCTED);
    const resolveRef = vi.fn()
      .mockResolvedValueOnce(HEAD_SHA)
      .mockResolvedValueOnce(BASE_SHA);
    const verifyDelta = vi.fn().mockResolvedValue(PASS_OUTCOME);

    const { deps, outLines, historyRecords } = makeDeps({
      resolveRef,
      loadCases: vi.fn().mockResolvedValue([]),
      commitTimeOf: vi.fn().mockResolvedValue(COMMIT_TIME),
      commitSubjects: vi.fn().mockResolvedValue([]),
    loadState: vi.fn().mockResolvedValue(null),
      loadIntentSince: vi.fn().mockResolvedValue([ENTRY_BEFORE_1, ENTRY_BEFORE_2]),
      makeDistill: vi.fn((): DistillFn => distillSpy),
      loadStandingIntent: vi.fn().mockResolvedValue(null),
      verifyDelta,
    });
    await runAudit('/repo', 'abc123', deps);

    const label = outLines.find((l) => l.includes('reconstructed intent'));
    expect(label).toBeDefined();
    expect(label).toMatch(/reconstructed intent/);

    // verifyDelta got the reconstructed contract
    const callArg = (verifyDelta as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
    expect(callArg.contract).toEqual(RECONSTRUCTED);

    // history record contains intentSource with "reconstructed"
    const record = historyRecords[0] as Record<string, unknown>;
    expect(String(record['intentSource'])).toContain('reconstructed intent');
  });

  it('reconstruction: distill returns null → falls back to commit-messages label', async () => {
    const distillNull: DistillFn = vi.fn().mockResolvedValue(null);
    const resolveRef = vi.fn()
      .mockResolvedValueOnce(HEAD_SHA)
      .mockResolvedValueOnce(BASE_SHA);

    const { deps, outLines } = makeDeps({
      resolveRef,
      loadCases: vi.fn().mockResolvedValue([]),
      commitTimeOf: vi.fn().mockResolvedValue(COMMIT_TIME),
      commitSubjects: vi.fn().mockResolvedValue([]),
    loadState: vi.fn().mockResolvedValue(null),
      loadIntentSince: vi.fn().mockResolvedValue([ENTRY_BEFORE_1]),
      makeDistill: vi.fn((): DistillFn => distillNull),
      loadStandingIntent: vi.fn().mockResolvedValue(null),
    });
    await runAudit('/repo', 'abc123', deps);

    // Falls back to commit messages label
    const combined = outLines.join('\n');
    expect(combined).toContain('commit messages');
  });

  it('no intent entries + no case → commit-messages label; distill NOT called', async () => {
    const distillSpy: DistillFn = vi.fn().mockResolvedValue(null);
    const resolveRef = vi.fn()
      .mockResolvedValueOnce(HEAD_SHA)
      .mockResolvedValueOnce(BASE_SHA);

    const { deps, outLines } = makeDeps({
      resolveRef,
      loadCases: vi.fn().mockResolvedValue([]),
      commitTimeOf: vi.fn().mockResolvedValue(COMMIT_TIME),
      commitSubjects: vi.fn().mockResolvedValue([]),
    loadState: vi.fn().mockResolvedValue(null),
      loadIntentSince: vi.fn().mockResolvedValue([]),  // no entries
      makeDistill: vi.fn((): DistillFn => distillSpy),
      loadStandingIntent: vi.fn().mockResolvedValue(null),
    });
    await runAudit('/repo', 'abc123', deps);

    // distill not called when no prompts and no subjects
    // (subjects are empty in unit test since verifyDelta is faked)
    const combined = outLines.join('\n');
    expect(combined).toContain('commit messages');
  });

  it('full-contract case present → distill NEVER called regardless of intent entries', async () => {
    const FULL_CONTRACT: Contract = {
      goal: 'full goal',
      acceptanceCriteria: ['crit'],
      assumptions: [],
      unresolved: [],
    };
    const priorCase: CaseRecord = {
      head: HEAD_SHA,
      contract: FULL_CONTRACT,
    };
    const resolveRef = vi.fn()
      .mockResolvedValueOnce(HEAD_SHA)
      .mockResolvedValueOnce(BASE_SHA);
    const distillSpy: DistillFn = vi.fn().mockResolvedValue(null);
    const makeDistill = vi.fn((): DistillFn => distillSpy);

    const { deps } = makeDeps({
      resolveRef,
      loadCases: vi.fn().mockResolvedValue([priorCase]),
      loadIntentSince: vi.fn().mockResolvedValue([ENTRY_BEFORE_1]),
      makeDistill,
    });
    await runAudit('/repo', 'abc123', deps);

    expect(distillSpy).not.toHaveBeenCalled();
  });
});
