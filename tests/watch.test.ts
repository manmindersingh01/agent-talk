import { describe, it, expect, vi, type Mock } from 'vitest';
import type { WatchDeps } from '../src/watch.js';
import { startWatch, APPROVAL_TIMEOUT_MS } from '../src/watch.js';
import type { Config } from '../src/config.js';
import type { State } from '../src/state.js';
import type { VerifyDeltaOutcome } from '../src/conductor.js';
import type { Watcher } from '../src/watcher.js';
import type { Ui } from '../src/ui.js';
import type { AgentAdapter } from '../src/types.js';
import type { IntentEntry } from '../src/intent.js';
import type { DistillFn, DistillInput } from '../src/distill.js';
import type { AgentName } from '../src/config.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const FAKE_CONFIG: Config = { worker: 'claude', observer: 'codex', mode: 'approval', specPatterns: ['spec.md'] };
const FAKE_CONFIG_AUTO: Config = { worker: 'claude', observer: 'codex', mode: 'auto', specPatterns: ['spec.md'] };
const BASE_SHA = 'aaaaaaaaaa';
const HEAD_SHA = 'bbbbbbbbbb';

const PASS_OUTCOME: VerifyDeltaOutcome = {
  skipped: false,
  contract: { goal: 'test goal', acceptanceCriteria: ['crit'] },
  diff: { patch: 'diff --git a/x b/x\n+line', isEmpty: false },
  verdict: { status: 'PASS' },
};

const OBJECTION_OUTCOME: VerifyDeltaOutcome = {
  skipped: false,
  contract: { goal: 'test goal', acceptanceCriteria: ['crit'] },
  diff: { patch: 'diff --git a/x b/x\n+line', isEmpty: false },
  verdict: { status: 'OBJECTION', objection: { class: 'real-bug', evidence: 'oops' } },
};

function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

/** Builds a WatchDeps where watchCommits captures the handler for manual invocation. */
function makeDeps(overrides: Partial<WatchDeps> = {}): {
  deps: WatchDeps;
  invokeHandler: (head: string) => Promise<void>;
  outLines: string[];
  historyRecords: unknown[];
} {
  const outLines: string[] = [];
  const historyRecords: unknown[] = [];

  // watchCommits: capture the handler and return a stopped watcher
  let capturedHandler: ((head: string) => Promise<void>) | null = null;
  const fakeWatchCommits = async (
    _repoDir: string,
    handler: (head: string) => Promise<void>,
  ): Promise<Watcher> => {
    capturedHandler = handler;
    return { stop() {} };
  };

  const fakeUi: Ui = {
    phase: vi.fn(),
    agentLine: vi.fn(),
  };

  const fakeAdapter: AgentAdapter = {
    name: 'codex',
    build: vi.fn(),
    verify: vi.fn(),
  };

  // Default fake makeDistill: returns a DistillFn that returns null (raw fallback)
  const fakeDistillNull: DistillFn = vi.fn().mockResolvedValue(null);
  const fakeMakeDistill = vi.fn((_agent: AgentName): DistillFn => fakeDistillNull);

  const deps: WatchDeps = {
    loadConfig: async (_repoDir: string) => FAKE_CONFIG,
    loadState: async (_repoDir: string) => ({ baselineRef: BASE_SHA }),
    saveState: vi.fn().mockResolvedValue(undefined),
    currentHead: async (_repoDir: string) => BASE_SHA,
    watchCommits: fakeWatchCommits,
    verifyDelta: vi.fn(),
    makeAdversary: (_name, _onOutput) => fakeAdapter,
    ui: fakeUi,
    out: (s: string) => { outLines.push(s); },
    appendHistory: async (_repoDir: string, record: unknown) => { historyRecords.push(record); },
    loadIntentSince: vi.fn().mockResolvedValue([]),
    askWithTimeout: vi.fn().mockResolvedValue(''),
    makeDistill: fakeMakeDistill,
    loadBlessed: vi.fn().mockResolvedValue(null),
    changedFiles: vi.fn().mockResolvedValue([]),
    fileAtRef: vi.fn().mockResolvedValue(null),
    saveBlessed: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };

  const invokeHandler = async (head: string): Promise<void> => {
    if (!capturedHandler) throw new Error('watchCommits handler not captured yet');
    return capturedHandler(head);
  };

  return { deps, invokeHandler, outLines, historyRecords };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('startWatch', () => {
  it('throws with /tribunal init/ when config is missing', async () => {
    const { deps } = makeDeps({
      loadConfig: async () => null,
    });
    await expect(startWatch('/repo', deps)).rejects.toThrow(/tribunal init/i);
  });

  it('prints watching line with repo, observer, and baseline sha', async () => {
    const { deps, outLines } = makeDeps();
    await startWatch('/repo', deps);
    const watchLine = outLines.find((l) => l.includes('watching'));
    expect(watchLine).toBeDefined();
    expect(watchLine).toContain('/repo');
    expect(watchLine).toContain('codex'); // observer name
    expect(watchLine).toContain(shortSha(BASE_SHA));
  });

  it('initializes baseline from currentHead when loadState returns null', async () => {
    const saveState = vi.fn().mockResolvedValue(undefined);
    const { deps, outLines } = makeDeps({
      loadState: async () => null,
      currentHead: async () => BASE_SHA,
      saveState,
    });
    await startWatch('/repo', deps);
    expect(saveState).toHaveBeenCalledWith('/repo', { baselineRef: BASE_SHA });
    const watchLine = outLines.find((l) => l.includes('watching'));
    expect(watchLine).toContain(shortSha(BASE_SHA));
  });

  it('PASS outcome: saveState called with new head, report contains PASS, history appended', async () => {
    const saveState = vi.fn().mockResolvedValue(undefined);
    const historyRecords: unknown[] = [];
    const passOutcome: VerifyDeltaOutcome = {
      skipped: false,
      contract: { goal: 'add feature', acceptanceCriteria: ['it works'] },
      diff: { patch: 'diff --git...', isEmpty: false },
      verdict: { status: 'PASS' },
    };
    const { deps, invokeHandler, outLines } = makeDeps({
      saveState,
      verifyDelta: vi.fn().mockResolvedValue(passOutcome),
      appendHistory: async (_repoDir, record) => { historyRecords.push(record); },
    });

    await startWatch('/repo', deps);
    await invokeHandler(HEAD_SHA);

    // saveState called with new head
    expect(saveState).toHaveBeenCalledWith('/repo', { baselineRef: HEAD_SHA });

    // report block in output
    const report = outLines.join('\n');
    expect(report).toContain('PASS');
    expect(report).toContain('add feature');

    // baseline advanced message
    const advancedLine = outLines.find((l) => l.includes('baseline advanced'));
    expect(advancedLine).toBeDefined();
    expect(advancedLine).toContain(shortSha(HEAD_SHA));

    // history appended
    expect(historyRecords).toHaveLength(1);
    const rec = historyRecords[0] as Record<string, unknown>;
    expect(rec['verdict']).toBe('PASS');
    expect(rec['head']).toBe(HEAD_SHA);
    expect(rec['base']).toBe(BASE_SHA);
  });

  it('OBJECTION outcome: baseline unchanged, report contains class and evidence, history appended', async () => {
    const saveState = vi.fn().mockResolvedValue(undefined);
    const historyRecords: unknown[] = [];
    const objectionOutcome: VerifyDeltaOutcome = {
      skipped: false,
      contract: { goal: 'fix bug', acceptanceCriteria: ['no regressions'] },
      diff: { patch: 'diff --git...', isEmpty: false },
      verdict: {
        status: 'OBJECTION',
        objection: { class: 'real-bug', evidence: 'null pointer on empty input' },
      },
    };
    const { deps, invokeHandler, outLines } = makeDeps({
      saveState,
      verifyDelta: vi.fn().mockResolvedValue(objectionOutcome),
      appendHistory: async (_repoDir, record) => { historyRecords.push(record); },
    });

    await startWatch('/repo', deps);
    await invokeHandler(HEAD_SHA);

    // saveState must NOT be called for OBJECTION (baseline not advanced)
    expect(saveState).not.toHaveBeenCalledWith('/repo', { baselineRef: HEAD_SHA });

    // report block
    const report = outLines.join('\n');
    expect(report).toContain('OBJECTION');
    expect(report).toContain('real-bug');
    expect(report).toContain('null pointer on empty input');

    // baseline stays message
    const staysLine = outLines.find((l) => l.includes('baseline stays'));
    expect(staysLine).toBeDefined();

    // history appended
    expect(historyRecords).toHaveLength(1);
    const rec = historyRecords[0] as Record<string, unknown>;
    expect(rec['verdict']).toBe('OBJECTION');
  });

  it('skipped outcome: baseline advanced to head, out mentions empty delta', async () => {
    const saveState = vi.fn().mockResolvedValue(undefined);
    const skippedOutcome: VerifyDeltaOutcome = { skipped: true, reason: 'empty-delta' };
    const { deps, invokeHandler, outLines } = makeDeps({
      saveState,
      verifyDelta: vi.fn().mockResolvedValue(skippedOutcome),
    });

    await startWatch('/repo', deps);
    await invokeHandler(HEAD_SHA);

    // baseline advances even on skip (empty delta is trivially verified)
    expect(saveState).toHaveBeenCalledWith('/repo', { baselineRef: HEAD_SHA });

    const skipLine = outLines.find((l) => l.includes('empty delta') || l.includes('nothing to verify'));
    expect(skipLine).toBeDefined();
  });

  it('verifyDelta rejection: out contains "verification failed", baseline unchanged, watcher continues', async () => {
    const saveState = vi.fn().mockResolvedValue(undefined);
    const historyRecords: unknown[] = [];
    const boom = new Error('agent timed out');

    const { deps, invokeHandler, outLines } = makeDeps({
      saveState,
      verifyDelta: vi.fn().mockRejectedValue(boom),
      appendHistory: async (_repoDir, record) => { historyRecords.push(record); },
    });

    await startWatch('/repo', deps);

    // Should not throw — handler swallows the error
    await expect(invokeHandler(HEAD_SHA)).resolves.not.toThrow();

    // Error surfaced in output
    const errLine = outLines.find((l) => l.includes('verification failed'));
    expect(errLine).toBeDefined();
    expect(errLine).toContain('agent timed out');

    // Baseline NOT advanced
    expect(saveState).not.toHaveBeenCalledWith('/repo', { baselineRef: HEAD_SHA });

    // Error history appended
    expect(historyRecords).toHaveLength(1);
    const rec = historyRecords[0] as Record<string, unknown>;
    expect(rec['error']).toBeDefined();
  });

  it('returns the Watcher from watchCommits', async () => {
    const fakeWatcher: Watcher = { stop: vi.fn() };
    const { deps } = makeDeps({
      watchCommits: async (_repoDir, _handler) => fakeWatcher,
    });
    const watcher = await startWatch('/repo', deps);
    expect(watcher).toBe(fakeWatcher);
  });

  it('report block contains diff stats from summarizeDiff', async () => {
    const patch = [
      'diff --git a/foo.ts b/foo.ts',
      'index 000..111 100644',
      '--- a/foo.ts',
      '+++ b/foo.ts',
      '+added line',
      '-removed line',
    ].join('\n');
    const passOutcome: VerifyDeltaOutcome = {
      skipped: false,
      contract: { goal: 'test goal', acceptanceCriteria: ['crit'] },
      diff: { patch, isEmpty: false },
      verdict: { status: 'PASS' },
    };
    const { deps, invokeHandler, outLines } = makeDeps({
      verifyDelta: vi.fn().mockResolvedValue(passOutcome),
    });
    await startWatch('/repo', deps);
    await invokeHandler(HEAD_SHA);
    const report = outLines.join('\n');
    // diff stats appear in the report
    expect(report).toMatch(/1 file/);
  });
});

// ---------------------------------------------------------------------------
// Intent-capture + approval-mode tests (Task 3)
// ---------------------------------------------------------------------------

describe('startWatch — intent capture + approval gate', () => {
  const ENTRY_A: IntentEntry = { at: '2026-06-10T10:00:00.000Z', prompt: 'add the login page' };
  const ENTRY_B: IntentEntry = { at: '2026-06-10T10:05:00.000Z', prompt: 'make it responsive' };

  it('auto mode + prompts present: contract has goal from prompts; askWithTimeout never called; PASS advances intentCursor', async () => {
    const verifyDelta = vi.fn().mockResolvedValue(PASS_OUTCOME);
    const askWithTimeout = vi.fn();
    const saveState = vi.fn().mockResolvedValue(undefined);

    const { deps, invokeHandler, outLines, historyRecords } = makeDeps({
      loadConfig: async () => FAKE_CONFIG_AUTO,
      loadState: async () => ({ baselineRef: BASE_SHA }),
      loadIntentSince: vi.fn().mockResolvedValue([ENTRY_A, ENTRY_B]),
      verifyDelta,
      saveState,
      askWithTimeout,
    });

    await startWatch('/repo', deps);
    await invokeHandler(HEAD_SHA);

    // askWithTimeout never called in auto mode
    expect(askWithTimeout).not.toHaveBeenCalled();

    // verifyDelta called with a contract compiled from prompts
    expect(verifyDelta).toHaveBeenCalledOnce();
    const callOpts = (verifyDelta as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(callOpts.contract).toBeDefined();
    expect(callOpts.contract.goal).toContain('add the login page');
    expect(callOpts.contract.goal).toContain('make it responsive');
    expect(callOpts.contract.acceptanceCriteria).toContain('add the login page');
    expect(callOpts.contract.acceptanceCriteria).toContain('make it responsive');

    // PASS → intentCursor advanced to newest entry
    expect(saveState).toHaveBeenCalledWith('/repo', {
      baselineRef: HEAD_SHA,
      intentCursor: ENTRY_B.at,
    });

    // report contains intent source
    const report = outLines.join('\n');
    expect(report).toMatch(/user-prompts.*2 prompts/);

    // history contains intentSource + promptCount + intentConfirmed
    const rec = historyRecords[0] as Record<string, unknown>;
    // Default makeDistill returns null → raw fallback label
    expect(rec['intentSource']).toMatch(/user-prompts/);
    expect(rec['promptCount']).toBe(2);
    expect(rec['intentConfirmed']).toBe(true);
  });

  it('auto mode + no prompts: verifyDelta called WITHOUT contract (undefined); report contains fallback; cursor unchanged', async () => {
    const verifyDelta = vi.fn().mockResolvedValue(PASS_OUTCOME);
    const saveState = vi.fn().mockResolvedValue(undefined);

    const { deps, invokeHandler, outLines, historyRecords } = makeDeps({
      loadConfig: async () => FAKE_CONFIG_AUTO,
      loadState: async () => ({ baselineRef: BASE_SHA }),
      loadIntentSince: vi.fn().mockResolvedValue([]),
      verifyDelta,
      saveState,
    });

    await startWatch('/repo', deps);
    await invokeHandler(HEAD_SHA);

    // verifyDelta called without contract
    const callOpts = (verifyDelta as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(callOpts.contract).toBeUndefined();

    // saveState: cursor NOT set (no entries consumed)
    expect(saveState).toHaveBeenCalledWith('/repo', { baselineRef: HEAD_SHA });

    // report mentions fallback
    const report = outLines.join('\n');
    expect(report).toMatch(/fallback/i);

    const rec = historyRecords[0] as Record<string, unknown>;
    expect(rec['intentSource']).toContain('fallback');
    expect(rec['promptCount']).toBe(0);
  });

  it('approval mode + accept (empty answer ""): proceeds confirmed; no skip', async () => {
    const verifyDelta = vi.fn().mockResolvedValue(PASS_OUTCOME);
    const saveState = vi.fn().mockResolvedValue(undefined);

    const { deps, invokeHandler, historyRecords } = makeDeps({
      loadConfig: async () => FAKE_CONFIG,
      loadState: async () => ({ baselineRef: BASE_SHA }),
      loadIntentSince: vi.fn().mockResolvedValue([ENTRY_A]),
      verifyDelta,
      saveState,
      askWithTimeout: vi.fn().mockResolvedValue(''),
    });

    await startWatch('/repo', deps);
    await invokeHandler(HEAD_SHA);

    expect(verifyDelta).toHaveBeenCalledOnce();
    // cursor advanced on PASS
    expect(saveState).toHaveBeenCalledWith('/repo', {
      baselineRef: HEAD_SHA,
      intentCursor: ENTRY_A.at,
    });

    const rec = historyRecords[0] as Record<string, unknown>;
    expect(rec['intentConfirmed']).toBe(true);
  });

  it('approval mode + override text: contract.goal replaced; intentSource = user-override; cursor advances on PASS', async () => {
    const verifyDelta = vi.fn().mockResolvedValue(PASS_OUTCOME);
    const saveState = vi.fn().mockResolvedValue(undefined);

    const { deps, invokeHandler, historyRecords } = makeDeps({
      loadConfig: async () => FAKE_CONFIG,
      loadState: async () => ({ baselineRef: BASE_SHA }),
      loadIntentSince: vi.fn().mockResolvedValue([ENTRY_A, ENTRY_B]),
      verifyDelta,
      saveState,
      askWithTimeout: vi.fn().mockResolvedValue('do X instead'),
    });

    await startWatch('/repo', deps);
    await invokeHandler(HEAD_SHA);

    const callOpts = (verifyDelta as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(callOpts.contract.goal).toBe('do X instead');
    expect(callOpts.contract.acceptanceCriteria).toEqual(['do X instead']);

    // Cursor advanced past loaded entries on PASS (user-override supersedes them)
    expect(saveState).toHaveBeenCalledWith('/repo', {
      baselineRef: HEAD_SHA,
      intentCursor: ENTRY_B.at,
    });

    const rec = historyRecords[0] as Record<string, unknown>;
    expect(rec['intentSource']).toBe('user-override');
    expect(rec['intentConfirmed']).toBe(true);
  });

  it('override after SUCCESSFUL distillation: history must not claim a tier1 gate', async () => {
    const verifyDelta = vi.fn().mockResolvedValue(PASS_OUTCOME);
    const distilled = {
      goal: 'distilled goal',
      acceptanceCriteria: ['c1', 'c2'],
      assumptions: [],
      unresolved: ['q1', 'q2'],
    };
    const distillFn: DistillFn = vi.fn().mockResolvedValue(distilled);

    const { deps, invokeHandler, historyRecords } = makeDeps({
      loadConfig: async () => FAKE_CONFIG,
      loadState: async () => ({ baselineRef: BASE_SHA }),
      loadIntentSince: vi.fn().mockResolvedValue([ENTRY_A]),
      makeDistill: vi.fn(() => distillFn),
      verifyDelta,
      askWithTimeout: vi.fn().mockResolvedValue('do Y instead'),
    });

    await startWatch('/repo', deps);
    await invokeHandler(HEAD_SHA);

    // The verifier judged the override, not the distilled draft —
    // history must reflect that or the eval corpus is polluted.
    const callOpts = (verifyDelta as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(callOpts.contract.goal).toBe('do Y instead');
    const rec = historyRecords[0] as Record<string, unknown>;
    expect(rec['intentSource']).toBe('user-override');
    expect(rec['tier1']).toBe(false);
    expect(rec['unresolvedCount']).toBe(0);
  });

  it('a throwing loadBlessed degrades to distill-without-blessed instead of aborting the gate', async () => {
    const verifyDelta = vi.fn().mockResolvedValue(PASS_OUTCOME);
    const distillFn: DistillFn = vi.fn().mockResolvedValue(null);
    const { deps, invokeHandler, outLines } = makeDeps({
      loadConfig: async () => ({ ...FAKE_CONFIG, mode: 'auto' as const }),
      loadState: async () => ({ baselineRef: BASE_SHA }),
      loadIntentSince: vi.fn().mockResolvedValue([ENTRY_A]),
      loadBlessed: vi.fn().mockRejectedValue(new Error('EISDIR')),
      makeDistill: vi.fn(() => distillFn),
      verifyDelta,
    });

    await startWatch('/repo', deps);
    await invokeHandler(HEAD_SHA);

    expect(distillFn).toHaveBeenCalledWith('/repo', expect.objectContaining({ blessed: null }));
    expect(verifyDelta).toHaveBeenCalled();
    expect(outLines.join('\n')).toContain('could not read blessed intent');
  });

  it('approval mode + skip ("s"): verifyDelta never called; baseline+cursor unchanged; history has skippedByUser', async () => {
    const verifyDelta = vi.fn();
    const saveState = vi.fn().mockResolvedValue(undefined);
    const historyRecords: unknown[] = [];

    const { deps, invokeHandler, outLines } = makeDeps({
      loadConfig: async () => FAKE_CONFIG,
      loadState: async () => ({ baselineRef: BASE_SHA }),
      loadIntentSince: vi.fn().mockResolvedValue([ENTRY_A]),
      verifyDelta,
      saveState,
      askWithTimeout: vi.fn().mockResolvedValue('s'),
      appendHistory: async (_repoDir: string, record: unknown) => { historyRecords.push(record); },
    });

    await startWatch('/repo', deps);
    await invokeHandler(HEAD_SHA);

    expect(verifyDelta).not.toHaveBeenCalled();
    // saveState NOT called at all on the skip path (baseline + cursor unchanged)
    expect(saveState).not.toHaveBeenCalled();

    const skipLine = outLines.find((l) => l.includes('skipped'));
    expect(skipLine).toBeDefined();

    expect(historyRecords).toHaveLength(1);
    const rec = historyRecords[0] as Record<string, unknown>;
    expect(rec['skippedByUser']).toBe(true);
  });

  it('approval mode + timeout (null): proceeds; report contains [unconfirmed]; history intentConfirmed false', async () => {
    const verifyDelta = vi.fn().mockResolvedValue(PASS_OUTCOME);
    const saveState = vi.fn().mockResolvedValue(undefined);

    const { deps, invokeHandler, outLines, historyRecords } = makeDeps({
      loadConfig: async () => FAKE_CONFIG,
      loadState: async () => ({ baselineRef: BASE_SHA }),
      loadIntentSince: vi.fn().mockResolvedValue([ENTRY_A]),
      verifyDelta,
      saveState,
      askWithTimeout: vi.fn().mockResolvedValue(null),
    });

    await startWatch('/repo', deps);
    await invokeHandler(HEAD_SHA);

    // verifyDelta still called despite timeout
    expect(verifyDelta).toHaveBeenCalledOnce();

    // report mentions [unconfirmed]
    const report = outLines.join('\n');
    expect(report).toContain('[unconfirmed]');

    const rec = historyRecords[0] as Record<string, unknown>;
    expect(rec['intentConfirmed']).toBe(false);
  });

  it('OBJECTION with prompts: cursor unchanged after objection', async () => {
    const verifyDelta = vi.fn().mockResolvedValue(OBJECTION_OUTCOME);
    const saveState = vi.fn().mockResolvedValue(undefined);

    const { deps, invokeHandler } = makeDeps({
      loadConfig: async () => FAKE_CONFIG_AUTO,
      loadState: async () => ({ baselineRef: BASE_SHA, intentCursor: '2026-06-10T09:00:00.000Z' }),
      loadIntentSince: vi.fn().mockResolvedValue([ENTRY_A]),
      verifyDelta,
      saveState,
    });

    await startWatch('/repo', deps);
    await invokeHandler(HEAD_SHA);

    // saveState NOT called with HEAD as baseline (objection)
    expect(saveState).not.toHaveBeenCalledWith('/repo', expect.objectContaining({ baselineRef: HEAD_SHA }));
    // cursor NOT advanced
    expect(saveState).not.toHaveBeenCalledWith(
      '/repo',
      expect.objectContaining({ intentCursor: ENTRY_A.at }),
    );
  });

  it('APPROVAL_TIMEOUT_MS is exported and equals 60000', () => {
    expect(APPROVAL_TIMEOUT_MS).toBe(60_000);
  });

  it('report intent line omits prompt count when 0 (fallback path)', async () => {
    const verifyDelta = vi.fn().mockResolvedValue(PASS_OUTCOME);

    const { deps, invokeHandler, outLines } = makeDeps({
      loadConfig: async () => FAKE_CONFIG_AUTO,
      loadIntentSince: vi.fn().mockResolvedValue([]),
      verifyDelta,
    });

    await startWatch('/repo', deps);
    await invokeHandler(HEAD_SHA);

    const report = outLines.join('\n');
    // The intent line should contain the fallback label but NOT "0 prompts"
    expect(report).toMatch(/intent\s*:/);
    expect(report).not.toMatch(/0 prompts/);
  });

  it('loadIntentSince called with state.intentCursor as sinceIso', async () => {
    const existingCursor = '2026-06-10T09:00:00.000Z';
    const loadIntentSince = vi.fn().mockResolvedValue([]);
    const verifyDelta = vi.fn().mockResolvedValue(PASS_OUTCOME);

    const { deps, invokeHandler } = makeDeps({
      loadConfig: async () => FAKE_CONFIG_AUTO,
      loadState: async () => ({ baselineRef: BASE_SHA, intentCursor: existingCursor }),
      loadIntentSince,
      verifyDelta,
    });

    await startWatch('/repo', deps);
    await invokeHandler(HEAD_SHA);

    expect(loadIntentSince).toHaveBeenCalledWith('/repo', existingCursor);
  });

  it('loadIntentSince called with null when state has no intentCursor', async () => {
    const loadIntentSince = vi.fn().mockResolvedValue([]);
    const verifyDelta = vi.fn().mockResolvedValue(PASS_OUTCOME);

    const { deps, invokeHandler } = makeDeps({
      loadConfig: async () => FAKE_CONFIG_AUTO,
      loadState: async () => ({ baselineRef: BASE_SHA }),
      loadIntentSince,
      verifyDelta,
    });

    await startWatch('/repo', deps);
    await invokeHandler(HEAD_SHA);

    expect(loadIntentSince).toHaveBeenCalledWith('/repo', null);
  });
});

// ---------------------------------------------------------------------------
// Task 4: distiller + blessed intent wiring
// ---------------------------------------------------------------------------

describe('startWatch — distiller + blessed intent (Task 4)', () => {
  const ENTRY_A: IntentEntry = { at: '2026-06-10T10:00:00.000Z', prompt: 'add authentication' };
  const ENTRY_B: IntentEntry = { at: '2026-06-10T10:05:00.000Z', prompt: 'add password reset' };

  const TIER1_CONTRACT_WITH_UNRESOLVED = {
    goal: 'add auth with password reset',
    acceptanceCriteria: ['login works', 'password reset works'],
    assumptions: ['JWT tokens used'],
    unresolved: ['Which email provider?', 'Token expiry time?'],
  };

  const TIER1_CONTRACT_NO_UNRESOLVED = {
    goal: 'add auth feature',
    acceptanceCriteria: ['login works'],
    assumptions: ['JWT tokens used'],
    unresolved: [],
  };

  // Test 1: distilled path — tier1 contract flows to verifyDelta; report has correct label; history tier1+unresolvedCount
  it('distilled path: verifyDelta receives tier1 contract; report contains "user-prompts (distilled)"; history tier1=true unresolvedCount=2', async () => {
    const tier1Distill: DistillFn = vi.fn().mockResolvedValue(TIER1_CONTRACT_WITH_UNRESOLVED);
    const fakeMakeDistill = vi.fn((_agent: AgentName): DistillFn => tier1Distill);
    const verifyDelta = vi.fn().mockResolvedValue(PASS_OUTCOME);
    const historyRecords: unknown[] = [];

    const { deps, invokeHandler, outLines } = makeDeps({
      loadConfig: async () => FAKE_CONFIG_AUTO,
      loadIntentSince: vi.fn().mockResolvedValue([ENTRY_A, ENTRY_B]),
      verifyDelta,
      makeDistill: fakeMakeDistill,
      loadBlessed: vi.fn().mockResolvedValue(null),
      appendHistory: async (_repoDir, record) => { historyRecords.push(record); },
    });

    await startWatch('/repo', deps);
    await invokeHandler(HEAD_SHA);

    // verifyDelta receives the tier1 contract exactly
    const callOpts = (verifyDelta as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(callOpts.contract).toEqual(TIER1_CONTRACT_WITH_UNRESOLVED);

    // report contains distilled label
    const report = outLines.join('\n');
    expect(report).toContain('user-prompts (distilled)');

    // report contains open unresolved line
    expect(report).toMatch(/open\s*:.*Which email provider\?/);

    // history fields
    expect(historyRecords).toHaveLength(1);
    const rec = historyRecords[0] as Record<string, unknown>;
    expect(rec['intentSource']).toBe('user-prompts (distilled)');
    expect(rec['tier1']).toBe(true);
    expect(rec['unresolvedCount']).toBe(2);
  });

  // Test 2: distill returns null → raw-join contract; report has "user-prompts (raw fallback)"; history tier1=false
  it('distill null: raw-join contract passed to verifyDelta; report "user-prompts (raw fallback)"; history tier1=false', async () => {
    const nullDistill: DistillFn = vi.fn().mockResolvedValue(null);
    const fakeMakeDistill = vi.fn((_agent: AgentName): DistillFn => nullDistill);
    const verifyDelta = vi.fn().mockResolvedValue(PASS_OUTCOME);
    const historyRecords: unknown[] = [];

    const { deps, invokeHandler, outLines } = makeDeps({
      loadConfig: async () => FAKE_CONFIG_AUTO,
      loadIntentSince: vi.fn().mockResolvedValue([ENTRY_A, ENTRY_B]),
      verifyDelta,
      makeDistill: fakeMakeDistill,
      loadBlessed: vi.fn().mockResolvedValue(null),
      appendHistory: async (_repoDir, record) => { historyRecords.push(record); },
    });

    await startWatch('/repo', deps);
    await invokeHandler(HEAD_SHA);

    // verifyDelta gets a raw-join contract (goal is joined prompts)
    const callOpts = (verifyDelta as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(callOpts.contract).toBeDefined();
    expect(callOpts.contract.goal).toContain('add authentication');
    expect(callOpts.contract.goal).toContain('add password reset');
    expect(callOpts.contract.acceptanceCriteria).toContain('add authentication');

    const report = outLines.join('\n');
    expect(report).toContain('user-prompts (raw fallback)');

    const rec = historyRecords[0] as Record<string, unknown>;
    expect(rec['intentSource']).toBe('user-prompts (raw fallback)');
    expect(rec['tier1']).toBe(false);
    expect(rec['unresolvedCount']).toBe(0);
  });

  // Test 3: blessed content flows into DistillInput
  it('blessed content flows into distill input: DistillInput receives {blessed, prompts}', async () => {
    let capturedInput: DistillInput | undefined;
    const spyDistill: DistillFn = vi.fn().mockImplementation(async (_repoDir: string, input: DistillInput) => {
      capturedInput = input;
      return TIER1_CONTRACT_NO_UNRESOLVED;
    });
    const fakeMakeDistill = vi.fn((_agent: AgentName): DistillFn => spyDistill);
    const verifyDelta = vi.fn().mockResolvedValue(PASS_OUTCOME);

    const { deps, invokeHandler } = makeDeps({
      loadConfig: async () => FAKE_CONFIG_AUTO,
      loadIntentSince: vi.fn().mockResolvedValue([ENTRY_A, ENTRY_B]),
      verifyDelta,
      makeDistill: fakeMakeDistill,
      loadBlessed: vi.fn().mockResolvedValue('SPEC'),
    });

    await startWatch('/repo', deps);
    await invokeHandler(HEAD_SHA);

    expect(capturedInput).toBeDefined();
    expect(capturedInput!.blessed).toBe('SPEC');
    expect(capturedInput!.prompts).toEqual([ENTRY_A.prompt, ENTRY_B.prompt]);
  });

  // Test 4: no entries → distill NEVER called; commit-message fallback label
  it('no entries: distill never called; commit-messages (fallback) label in report; history tier1=false unresolvedCount=0', async () => {
    const tier1Distill: DistillFn = vi.fn().mockResolvedValue(TIER1_CONTRACT_NO_UNRESOLVED);
    const fakeMakeDistill = vi.fn((_agent: AgentName): DistillFn => tier1Distill);
    const verifyDelta = vi.fn().mockResolvedValue(PASS_OUTCOME);
    const historyRecords: unknown[] = [];

    const { deps, invokeHandler, outLines } = makeDeps({
      loadConfig: async () => FAKE_CONFIG_AUTO,
      loadIntentSince: vi.fn().mockResolvedValue([]),
      verifyDelta,
      makeDistill: fakeMakeDistill,
      loadBlessed: vi.fn().mockResolvedValue('some spec'),
      appendHistory: async (_repoDir, record) => { historyRecords.push(record); },
    });

    await startWatch('/repo', deps);
    await invokeHandler(HEAD_SHA);

    // distill NEVER called (blessed alone does not trigger distillation)
    expect(tier1Distill).not.toHaveBeenCalled();

    const report = outLines.join('\n');
    expect(report).toMatch(/commit-messages.*fallback/i);

    const rec = historyRecords[0] as Record<string, unknown>;
    expect(rec['tier1']).toBe(false);
    expect(rec['unresolvedCount']).toBe(0);
  });

  // Test 5: approval mode — question string contains 'criteria:' and unresolved line
  it('approval mode: question string contains "criteria:" and unresolved line; existing accept/override/skip/timeout semantics intact', async () => {
    const tier1Distill: DistillFn = vi.fn().mockResolvedValue(TIER1_CONTRACT_WITH_UNRESOLVED);
    const fakeMakeDistill = vi.fn((_agent: AgentName): DistillFn => tier1Distill);
    const verifyDelta = vi.fn().mockResolvedValue(PASS_OUTCOME);
    const askWithTimeout = vi.fn().mockResolvedValue('');

    const { deps, invokeHandler } = makeDeps({
      loadConfig: async () => FAKE_CONFIG,
      loadIntentSince: vi.fn().mockResolvedValue([ENTRY_A, ENTRY_B]),
      verifyDelta,
      makeDistill: fakeMakeDistill,
      loadBlessed: vi.fn().mockResolvedValue(null),
      askWithTimeout,
    });

    await startWatch('/repo', deps);
    await invokeHandler(HEAD_SHA);

    expect(askWithTimeout).toHaveBeenCalledOnce();
    const question: string = (askWithTimeout as ReturnType<typeof vi.fn>).mock.calls[0][0];

    // Compact draft render contains required structural elements
    expect(question).toContain('goal:');
    expect(question).toContain('criteria:');
    expect(question).toContain('unresolved:');
    expect(question).toContain('Which email provider?');

    // Accept '' semantics: verifyDelta still called
    expect(verifyDelta).toHaveBeenCalledOnce();
  });

  // Test 6: makeDistill receives config.worker
  it('makeDistill is called with config.worker (claude)', async () => {
    const fakeMakeDistill = vi.fn((_agent: AgentName): DistillFn => vi.fn().mockResolvedValue(null));
    const verifyDelta = vi.fn().mockResolvedValue(PASS_OUTCOME);

    const { deps, invokeHandler } = makeDeps({
      // FAKE_CONFIG has worker: 'claude'
      loadConfig: async () => FAKE_CONFIG,
      loadIntentSince: vi.fn().mockResolvedValue([ENTRY_A]),
      verifyDelta,
      makeDistill: fakeMakeDistill,
      loadBlessed: vi.fn().mockResolvedValue(null),
      askWithTimeout: vi.fn().mockResolvedValue(''),
    });

    await startWatch('/repo', deps);
    await invokeHandler(HEAD_SHA);

    expect(fakeMakeDistill).toHaveBeenCalledWith('claude');
  });
});

// ---------------------------------------------------------------------------
// Task 5: Spec lifecycle — bless-on-PASS with de-taint guardrail
// ---------------------------------------------------------------------------

describe('startWatch — spec lifecycle (Task 5)', () => {
  const ENTRY_A: IntentEntry = { at: '2026-06-10T10:00:00.000Z', prompt: 'add login page' };
  const SPEC_CONTENT = '# Project Spec\n\ngoal: build login page\n';

  // Test 1: PASS + distilled intent + specChanged → saveBlessed called; out has blessed line; history specChanged/specBlessed true
  it('PASS + distilled intent + specChanged → saveBlessed called; out has blessed line; history specBlessed true', async () => {
    const saveBlessed = vi.fn().mockResolvedValue(undefined);
    const fileAtRef = vi.fn().mockResolvedValue(SPEC_CONTENT);
    const distillFn: DistillFn = vi.fn().mockResolvedValue({
      goal: 'add login page', acceptanceCriteria: ['login works'], assumptions: [], unresolved: [],
    });

    const { deps, invokeHandler, outLines, historyRecords } = makeDeps({
      loadConfig: async () => FAKE_CONFIG_AUTO,
      loadIntentSince: vi.fn().mockResolvedValue([ENTRY_A]),
      verifyDelta: vi.fn().mockResolvedValue(PASS_OUTCOME),
      makeDistill: vi.fn(() => distillFn),
      changedFiles: vi.fn().mockResolvedValue(['spec.md']),
      fileAtRef,
      saveBlessed,
    });

    await startWatch('/repo', deps);
    await invokeHandler(HEAD_SHA);

    // saveBlessed called with correct args
    expect(saveBlessed).toHaveBeenCalledOnce();
    expect(saveBlessed).toHaveBeenCalledWith('/repo', SPEC_CONTENT, 'spec.md');

    // out contains blessed line
    expect(outLines.join('\n')).toContain('updated and blessed');

    // history flags
    const rec = historyRecords[0] as Record<string, unknown>;
    expect(rec['specChanged']).toBe(true);
    expect(rec['specBlessed']).toBe(true);
  });

  // Test 2: PASS + commit-message fallback + specChanged → saveBlessed NEVER called; out has NOT blessed warning; history specBlessed false
  it('PASS + commit-message fallback + specChanged → saveBlessed never called; out has NOT blessed warning; history specBlessed false', async () => {
    const saveBlessed = vi.fn().mockResolvedValue(undefined);

    const { deps, invokeHandler, outLines, historyRecords } = makeDeps({
      loadConfig: async () => FAKE_CONFIG_AUTO,
      loadIntentSince: vi.fn().mockResolvedValue([]), // no intent entries → commit-message fallback
      verifyDelta: vi.fn().mockResolvedValue(PASS_OUTCOME),
      changedFiles: vi.fn().mockResolvedValue(['spec.md']),
      fileAtRef: vi.fn().mockResolvedValue(SPEC_CONTENT),
      saveBlessed,
    });

    await startWatch('/repo', deps);
    await invokeHandler(HEAD_SHA);

    expect(saveBlessed).not.toHaveBeenCalled();
    expect(outLines.join('\n')).toContain('NOT blessed');

    const rec = historyRecords[0] as Record<string, unknown>;
    expect(rec['specChanged']).toBe(true);
    expect(rec['specBlessed']).toBe(false);
  });

  // Test 3: PASS + user-override + specChanged → blessed (user-authored)
  it('PASS + user-override + specChanged → saveBlessed called (user-authored)', async () => {
    const saveBlessed = vi.fn().mockResolvedValue(undefined);
    const fileAtRef = vi.fn().mockResolvedValue(SPEC_CONTENT);

    const { deps, invokeHandler } = makeDeps({
      loadConfig: async () => FAKE_CONFIG, // approval mode so override is possible
      loadIntentSince: vi.fn().mockResolvedValue([ENTRY_A]),
      verifyDelta: vi.fn().mockResolvedValue(PASS_OUTCOME),
      askWithTimeout: vi.fn().mockResolvedValue('my override intent'),
      changedFiles: vi.fn().mockResolvedValue(['spec.md']),
      fileAtRef,
      saveBlessed,
    });

    await startWatch('/repo', deps);
    await invokeHandler(HEAD_SHA);

    expect(saveBlessed).toHaveBeenCalledOnce();
    expect(saveBlessed).toHaveBeenCalledWith('/repo', SPEC_CONTENT, 'spec.md');
  });

  // Test 4: OBJECTION + specChanged → saveBlessed never called; out has unblessed (objection)
  it('OBJECTION + specChanged → saveBlessed never called; out contains "unblessed (objection)"', async () => {
    const saveBlessed = vi.fn().mockResolvedValue(undefined);
    const distillFn: DistillFn = vi.fn().mockResolvedValue({
      goal: 'add login page', acceptanceCriteria: ['login works'], assumptions: [], unresolved: [],
    });

    const { deps, invokeHandler, outLines, historyRecords } = makeDeps({
      loadConfig: async () => FAKE_CONFIG_AUTO,
      loadIntentSince: vi.fn().mockResolvedValue([ENTRY_A]),
      verifyDelta: vi.fn().mockResolvedValue(OBJECTION_OUTCOME),
      makeDistill: vi.fn(() => distillFn),
      changedFiles: vi.fn().mockResolvedValue(['spec.md']),
      fileAtRef: vi.fn().mockResolvedValue(SPEC_CONTENT),
      saveBlessed,
    });

    await startWatch('/repo', deps);
    await invokeHandler(HEAD_SHA);

    expect(saveBlessed).not.toHaveBeenCalled();
    expect(outLines.join('\n')).toContain('unblessed (objection)');

    const rec = historyRecords[0] as Record<string, unknown>;
    expect(rec['specChanged']).toBe(true);
    expect(rec['specBlessed']).toBe(false);
  });

  // Test 5: No spec change → no spec out lines; saveBlessed never; history specChanged false
  it('no spec change → no spec-related out lines; saveBlessed never called; history specChanged false', async () => {
    const saveBlessed = vi.fn().mockResolvedValue(undefined);
    const distillFn: DistillFn = vi.fn().mockResolvedValue({
      goal: 'task', acceptanceCriteria: [], assumptions: [], unresolved: [],
    });

    const { deps, invokeHandler, outLines, historyRecords } = makeDeps({
      loadConfig: async () => FAKE_CONFIG_AUTO,
      loadIntentSince: vi.fn().mockResolvedValue([ENTRY_A]),
      verifyDelta: vi.fn().mockResolvedValue(PASS_OUTCOME),
      makeDistill: vi.fn(() => distillFn),
      changedFiles: vi.fn().mockResolvedValue([]), // spec.md NOT in changed files
      fileAtRef: vi.fn().mockResolvedValue(null),
      saveBlessed,
    });

    await startWatch('/repo', deps);
    await invokeHandler(HEAD_SHA);

    expect(saveBlessed).not.toHaveBeenCalled();
    expect(outLines.join('\n')).not.toContain('spec.md');

    const rec = historyRecords[0] as Record<string, unknown>;
    expect(rec['specChanged']).toBe(false);
    expect(rec['specBlessed']).toBe(false);
  });

  // Test 6: fileAtRef → null (spec deleted in the commit) → not blessed, no crash, history specBlessed false
  it('fileAtRef returns null (spec deleted in commit) → not blessed, no crash, history specBlessed false', async () => {
    const saveBlessed = vi.fn().mockResolvedValue(undefined);
    const distillFn: DistillFn = vi.fn().mockResolvedValue({
      goal: 'delete spec', acceptanceCriteria: [], assumptions: [], unresolved: [],
    });

    const { deps, invokeHandler, historyRecords } = makeDeps({
      loadConfig: async () => FAKE_CONFIG_AUTO,
      loadIntentSince: vi.fn().mockResolvedValue([ENTRY_A]),
      verifyDelta: vi.fn().mockResolvedValue(PASS_OUTCOME),
      makeDistill: vi.fn(() => distillFn),
      changedFiles: vi.fn().mockResolvedValue(['spec.md']),
      fileAtRef: vi.fn().mockResolvedValue(null), // file absent at head
      saveBlessed,
    });

    await startWatch('/repo', deps);
    await expect(invokeHandler(HEAD_SHA)).resolves.not.toThrow();

    expect(saveBlessed).not.toHaveBeenCalled();

    const rec = historyRecords[0] as Record<string, unknown>;
    expect(rec['specChanged']).toBe(true);
    expect(rec['specBlessed']).toBe(false);
  });

  // Test 7: changedFiles throws → gate still verifies normally; out contains 'spec lifecycle skipped'
  it('changedFiles throws → gate still completes; out contains "spec lifecycle skipped"', async () => {
    const verifyDelta = vi.fn().mockResolvedValue(PASS_OUTCOME);
    const saveBlessed = vi.fn().mockResolvedValue(undefined);
    const distillFn: DistillFn = vi.fn().mockResolvedValue({
      goal: 'task', acceptanceCriteria: [], assumptions: [], unresolved: [],
    });

    const { deps, invokeHandler, outLines, historyRecords } = makeDeps({
      loadConfig: async () => FAKE_CONFIG_AUTO,
      loadIntentSince: vi.fn().mockResolvedValue([ENTRY_A]),
      verifyDelta,
      makeDistill: vi.fn(() => distillFn),
      changedFiles: vi.fn().mockRejectedValue(new Error('git error')),
      saveBlessed,
    });

    await startWatch('/repo', deps);
    await expect(invokeHandler(HEAD_SHA)).resolves.not.toThrow();

    // verification still ran
    expect(verifyDelta).toHaveBeenCalledOnce();
    // no bless attempted
    expect(saveBlessed).not.toHaveBeenCalled();
    // warning in output
    expect(outLines.join('\n')).toContain('spec lifecycle skipped');

    // history still recorded normally
    const rec = historyRecords[0] as Record<string, unknown>;
    expect(rec['specChanged']).toBe(false);
    expect(rec['specBlessed']).toBe(false);
  });

  // Test 8: Approval mode + specChanged → question contains 'it will be blessed on PASS'
  it('approval mode + specChanged → question contains "it will be blessed on PASS"', async () => {
    const askWithTimeout = vi.fn().mockResolvedValue('');
    const distillFn: DistillFn = vi.fn().mockResolvedValue({
      goal: 'add feature', acceptanceCriteria: ['works'], assumptions: [], unresolved: [],
    });

    const { deps, invokeHandler } = makeDeps({
      loadConfig: async () => FAKE_CONFIG, // approval mode
      loadIntentSince: vi.fn().mockResolvedValue([ENTRY_A]),
      verifyDelta: vi.fn().mockResolvedValue(PASS_OUTCOME),
      makeDistill: vi.fn(() => distillFn),
      changedFiles: vi.fn().mockResolvedValue(['spec.md']),
      fileAtRef: vi.fn().mockResolvedValue(SPEC_CONTENT),
      saveBlessed: vi.fn().mockResolvedValue(undefined),
      askWithTimeout,
    });

    await startWatch('/repo', deps);
    await invokeHandler(HEAD_SHA);

    expect(askWithTimeout).toHaveBeenCalledOnce();
    const question: string = (askWithTimeout as Mock).mock.calls[0][0];
    expect(question).toContain('it will be blessed on PASS');
  });
});
