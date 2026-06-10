import { describe, it, expect, vi } from 'vitest';
import type { WatchDeps } from '../src/watch.js';
import { startWatch } from '../src/watch.js';
import type { Config } from '../src/config.js';
import type { State } from '../src/state.js';
import type { VerifyDeltaOutcome } from '../src/conductor.js';
import type { Watcher } from '../src/watcher.js';
import type { Ui } from '../src/ui.js';
import type { AgentAdapter } from '../src/types.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const FAKE_CONFIG: Config = { worker: 'claude', observer: 'codex', mode: 'approval' };
const BASE_SHA = 'aaaaaaaaaa';
const HEAD_SHA = 'bbbbbbbbbb';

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
