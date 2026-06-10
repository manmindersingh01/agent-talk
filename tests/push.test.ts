/**
 * tests/push.test.ts — TDD for the push gate module.
 *
 * HARD RULE: PushDeps must NEVER include saveState, saveConfig, saveBlessedFile,
 * or any other state-mutation dep — the interface has no such members. If it did,
 * TypeScript would error at the fake-deps object literals below (excess-property
 * check). This comment documents intent; the type itself is the enforcement.
 */

import { describe, it, expect, vi } from 'vitest';
import type { PushDeps } from '../src/push.js';
import { runPush } from '../src/push.js';
import type { CaseRecord } from '../src/cases.js';
import type { State } from '../src/state.js';

// ---------------------------------------------------------------------------
// Helpers / constants
// ---------------------------------------------------------------------------

const SHA1 = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SHA2 = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const SHA3 = 'cccccccccccccccccccccccccccccccccccccccc';
const BASELINE = 'base000000000000000000000000000000000000';

function makeCase(head: string, verdict: string, arbitration?: CaseRecord['arbitration']): CaseRecord {
  return { head, verdict, at: '2026-01-01T00:00:00.000Z', ...(arbitration ? { arbitration } : {}) };
}

function makeDeps(overrides: Partial<PushDeps> = {}): {
  deps: PushDeps;
  outLines: string[];
  pushCalls: Array<{ remote: string; branch: string }>;
} {
  const outLines: string[] = [];
  const pushCalls: Array<{ remote: string; branch: string }> = [];

  const deps: PushDeps = {
    loadState: vi.fn().mockResolvedValue(null),
    loadCases: vi.fn().mockResolvedValue([]),
    git: {
      currentBranch: vi.fn().mockResolvedValue('main'),
      remoteExists: vi.fn().mockResolvedValue(true),
      unpushed: vi.fn().mockResolvedValue({ shas: [], noUpstream: false }),
      isAncestorOf: vi.fn().mockResolvedValue(false),
      shortSubject: vi.fn().mockImplementation(async (_dir, sha) => `${sha.slice(0, 7)} subject`),
      push: vi.fn().mockImplementation(async (_dir, remote, branch) => {
        pushCalls.push({ remote, branch });
      }),
    },
    out: (s: string) => { outLines.push(s); },
    ...overrides,
  };

  return { deps, outLines, pushCalls };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('runPush', () => {

  // ── missing remote ──────────────────────────────────────────────────────

  it('missing remote: prints help block and returns false without calling push', async () => {
    const { deps, outLines, pushCalls } = makeDeps({
      git: {
        currentBranch: vi.fn().mockResolvedValue('main'),
        remoteExists: vi.fn().mockResolvedValue(false),
        unpushed: vi.fn().mockResolvedValue({ shas: [], noUpstream: false }),
        isAncestorOf: vi.fn().mockResolvedValue(false),
        shortSubject: vi.fn().mockResolvedValue('abc1234 subject'),
        push: vi.fn(),
      },
    });

    const result = await runPush('/repo', { remote: 'origin', branch: null, force: false }, deps);

    expect(result).toBe(false);
    expect(deps.git.push).not.toHaveBeenCalled();
    const combined = outLines.join('\n');
    expect(combined).toContain("no remote 'origin'");
    expect(combined).toContain('git remote add');
    expect(combined).toContain('gh repo create');
  });

  it('missing remote: includes the remote name in the help block', async () => {
    const { deps, outLines } = makeDeps({
      git: {
        currentBranch: vi.fn().mockResolvedValue('main'),
        remoteExists: vi.fn().mockResolvedValue(false),
        unpushed: vi.fn().mockResolvedValue({ shas: [], noUpstream: false }),
        isAncestorOf: vi.fn().mockResolvedValue(false),
        shortSubject: vi.fn().mockResolvedValue('abc1234 subject'),
        push: vi.fn(),
      },
    });

    await runPush('/repo', { remote: 'upstream', branch: null, force: false }, deps);
    expect(outLines.join('\n')).toContain("no remote 'upstream'");
  });

  // ── up-to-date ──────────────────────────────────────────────────────────

  it('up-to-date (empty shas): returns true without calling push', async () => {
    const { deps, pushCalls } = makeDeps({
      git: {
        currentBranch: vi.fn().mockResolvedValue('main'),
        remoteExists: vi.fn().mockResolvedValue(true),
        unpushed: vi.fn().mockResolvedValue({ shas: [], noUpstream: false }),
        isAncestorOf: vi.fn().mockResolvedValue(false),
        shortSubject: vi.fn().mockResolvedValue('abc1234 subject'),
        push: vi.fn(),
      },
    });

    const result = await runPush('/repo', { remote: 'origin', branch: null, force: false }, deps);

    expect(result).toBe(true);
    expect(pushCalls).toHaveLength(0);
  });

  it('up-to-date: emits "nothing to push — up to date"', async () => {
    const { deps, outLines } = makeDeps({
      git: {
        currentBranch: vi.fn().mockResolvedValue('main'),
        remoteExists: vi.fn().mockResolvedValue(true),
        unpushed: vi.fn().mockResolvedValue({ shas: [], noUpstream: false }),
        isAncestorOf: vi.fn().mockResolvedValue(false),
        shortSubject: vi.fn().mockResolvedValue('abc1234 subject'),
        push: vi.fn(),
      },
    });

    await runPush('/repo', { remote: 'origin', branch: null, force: false }, deps);
    expect(outLines.join('\n')).toContain('nothing to push');
  });

  // ── noUpstream note ─────────────────────────────────────────────────────

  it('noUpstream: emits a note about gating all local commits', async () => {
    const { deps, outLines } = makeDeps({
      loadState: vi.fn().mockResolvedValue({ baselineRef: BASELINE }),
      loadCases: vi.fn().mockResolvedValue([makeCase(SHA1, 'PASS')]),
      git: {
        currentBranch: vi.fn().mockResolvedValue('feature'),
        remoteExists: vi.fn().mockResolvedValue(true),
        unpushed: vi.fn().mockResolvedValue({ shas: [SHA1], noUpstream: true }),
        isAncestorOf: vi.fn().mockResolvedValue(false),
        shortSubject: vi.fn().mockResolvedValue('abc1234 subject'),
        push: vi.fn(),
      },
    });

    await runPush('/repo', { remote: 'origin', branch: null, force: false }, deps);
    const combined = outLines.join('\n');
    expect(combined).toMatch(/no upstream origin\/feature yet/);
    expect(combined).toMatch(/gating all 1 local commit/);
  });

  // ── clean push — all covered by baseline ───────────────────────────────

  it('clean push (all ancestors of baseline): calls push and returns true', async () => {
    const { deps, pushCalls, outLines } = makeDeps({
      loadState: vi.fn().mockResolvedValue({ baselineRef: BASELINE } satisfies State),
      loadCases: vi.fn().mockResolvedValue([]),
      git: {
        currentBranch: vi.fn().mockResolvedValue('main'),
        remoteExists: vi.fn().mockResolvedValue(true),
        unpushed: vi.fn().mockResolvedValue({ shas: [SHA1, SHA2], noUpstream: false }),
        // Both shas are ancestors of the baseline
        isAncestorOf: vi.fn().mockResolvedValue(true),
        shortSubject: vi.fn().mockResolvedValue('abc1234 subject'),
        push: vi.fn().mockImplementation(async (_dir, remote, branch) => {
          pushCalls.push({ remote, branch });
        }),
      },
    });

    const result = await runPush('/repo', { remote: 'origin', branch: null, force: false }, deps);

    expect(result).toBe(true);
    expect(pushCalls).toHaveLength(1);
    expect(pushCalls[0]).toEqual({ remote: 'origin', branch: 'main' });
    expect(outLines.join('\n')).toContain('✔ pushed main to origin');
  });

  // ── clean push — PASS case coverage ────────────────────────────────────

  it('PASS-case coverage (not ancestor, has PASS): pushed, returns true', async () => {
    const { deps, pushCalls, outLines } = makeDeps({
      loadState: vi.fn().mockResolvedValue(null),
      loadCases: vi.fn().mockResolvedValue([makeCase(SHA1, 'PASS')]),
      git: {
        currentBranch: vi.fn().mockResolvedValue('main'),
        remoteExists: vi.fn().mockResolvedValue(true),
        unpushed: vi.fn().mockResolvedValue({ shas: [SHA1], noUpstream: false }),
        isAncestorOf: vi.fn().mockResolvedValue(false),
        shortSubject: vi.fn().mockResolvedValue('abc1234 subject'),
        push: vi.fn().mockImplementation(async (_dir, remote, branch) => {
          pushCalls.push({ remote, branch });
        }),
      },
    });

    const result = await runPush('/repo', { remote: 'origin', branch: null, force: false }, deps);

    expect(result).toBe(true);
    expect(pushCalls).toHaveLength(1);
    expect(outLines.join('\n')).toContain('✔ pushed main to origin');
  });

  // ── unarbitrated OBJECTION ──────────────────────────────────────────────

  it('unarbitrated OBJECTION: refused, listed with ⚠, push NOT called, returns false', async () => {
    const { deps, pushCalls, outLines } = makeDeps({
      loadState: vi.fn().mockResolvedValue(null),
      loadCases: vi.fn().mockResolvedValue([makeCase(SHA1, 'OBJECTION')]),
      git: {
        currentBranch: vi.fn().mockResolvedValue('main'),
        remoteExists: vi.fn().mockResolvedValue(true),
        unpushed: vi.fn().mockResolvedValue({ shas: [SHA1], noUpstream: false }),
        isAncestorOf: vi.fn().mockResolvedValue(false),
        shortSubject: vi.fn().mockResolvedValue(`${SHA1.slice(0, 7)} bad change`),
        push: vi.fn(),
      },
    });

    const result = await runPush('/repo', { remote: 'origin', branch: null, force: false }, deps);

    expect(result).toBe(false);
    expect(pushCalls).toHaveLength(0);
    const combined = outLines.join('\n');
    expect(combined).toContain('1 unverified commit');
    expect(combined).toContain('⚠ unarbitrated objection');
    expect(combined).toContain(`${SHA1.slice(0, 7)} bad change`);
    // guidance line
    expect(combined).toContain('tribunal review');
  });

  // ── arbitrated OBJECTION ────────────────────────────────────────────────

  it('arbitrated OBJECTION: pushed, returns true', async () => {
    // latestCaseByHead strips .arbitration from non-arbitration records and
    // folds it back in via a separate type:'arbitration' record — mirror real
    // history.jsonl format here.
    const { deps, pushCalls } = makeDeps({
      loadState: vi.fn().mockResolvedValue(null),
      loadCases: vi.fn().mockResolvedValue([
        { head: SHA1, verdict: 'OBJECTION', at: '2026-01-01T00:00:00.000Z' },
        { type: 'arbitration', head: SHA1, ruling: 'noise', at: '2026-01-02T00:00:00.000Z' },
      ] as CaseRecord[]),
      git: {
        currentBranch: vi.fn().mockResolvedValue('main'),
        remoteExists: vi.fn().mockResolvedValue(true),
        unpushed: vi.fn().mockResolvedValue({ shas: [SHA1], noUpstream: false }),
        isAncestorOf: vi.fn().mockResolvedValue(false),
        shortSubject: vi.fn().mockResolvedValue('abc1234 subject'),
        push: vi.fn().mockImplementation(async (_dir, remote, branch) => {
          pushCalls.push({ remote, branch });
        }),
      },
    });

    const result = await runPush('/repo', { remote: 'origin', branch: null, force: false }, deps);

    expect(result).toBe(true);
    expect(pushCalls).toHaveLength(1);
  });

  // ── never-verified sha ──────────────────────────────────────────────────

  it('never-verified sha: refused with — badge, push NOT called, returns false', async () => {
    const { deps, pushCalls, outLines } = makeDeps({
      loadState: vi.fn().mockResolvedValue(null),
      loadCases: vi.fn().mockResolvedValue([]), // no case at all for SHA1
      git: {
        currentBranch: vi.fn().mockResolvedValue('main'),
        remoteExists: vi.fn().mockResolvedValue(true),
        unpushed: vi.fn().mockResolvedValue({ shas: [SHA1], noUpstream: false }),
        isAncestorOf: vi.fn().mockResolvedValue(false),
        shortSubject: vi.fn().mockResolvedValue(`${SHA1.slice(0, 7)} unverified thing`),
        push: vi.fn(),
      },
    });

    const result = await runPush('/repo', { remote: 'origin', branch: null, force: false }, deps);

    expect(result).toBe(false);
    expect(pushCalls).toHaveLength(0);
    const combined = outLines.join('\n');
    expect(combined).toContain('— never verified');
    expect(combined).toContain(`${SHA1.slice(0, 7)} unverified thing`);
  });

  // ── error-verdict sha ───────────────────────────────────────────────────

  it('error-verdict sha: refused with ✖ error badge', async () => {
    const { deps, outLines } = makeDeps({
      loadState: vi.fn().mockResolvedValue(null),
      loadCases: vi.fn().mockResolvedValue([{ head: SHA1, error: 'agent timeout', at: '2026-01-01T00:00:00.000Z' }]),
      git: {
        currentBranch: vi.fn().mockResolvedValue('main'),
        remoteExists: vi.fn().mockResolvedValue(true),
        unpushed: vi.fn().mockResolvedValue({ shas: [SHA1], noUpstream: false }),
        isAncestorOf: vi.fn().mockResolvedValue(false),
        shortSubject: vi.fn().mockResolvedValue(`${SHA1.slice(0, 7)} errored`),
        push: vi.fn(),
      },
    });

    await runPush('/repo', { remote: 'origin', branch: null, force: false }, deps);

    expect(outLines.join('\n')).toContain('✖ error');
  });

  // ── --force ─────────────────────────────────────────────────────────────

  it('--force: pushes despite violations, emits warning, returns true', async () => {
    const { deps, pushCalls, outLines } = makeDeps({
      loadState: vi.fn().mockResolvedValue(null),
      loadCases: vi.fn().mockResolvedValue([]), // no cases → violations
      git: {
        currentBranch: vi.fn().mockResolvedValue('main'),
        remoteExists: vi.fn().mockResolvedValue(true),
        unpushed: vi.fn().mockResolvedValue({ shas: [SHA1, SHA2], noUpstream: false }),
        isAncestorOf: vi.fn().mockResolvedValue(false),
        shortSubject: vi.fn().mockResolvedValue('abc1234 subject'),
        push: vi.fn().mockImplementation(async (_dir, remote, branch) => {
          pushCalls.push({ remote, branch });
        }),
      },
    });

    const result = await runPush('/repo', { remote: 'origin', branch: null, force: true }, deps);

    expect(result).toBe(true);
    expect(pushCalls).toHaveLength(1);
    const combined = outLines.join('\n');
    // warning about force-pushing despite violations
    expect(combined).toContain('⚠ pushing despite');
    expect(combined).toContain('unverified commit');
    // still pushed
    expect(combined).toContain('✔ pushed main to origin');
  });

  it('--force without violations: clean path (no warning emitted)', async () => {
    const { deps, outLines } = makeDeps({
      loadState: vi.fn().mockResolvedValue({ baselineRef: BASELINE } satisfies State),
      loadCases: vi.fn().mockResolvedValue([]),
      git: {
        currentBranch: vi.fn().mockResolvedValue('main'),
        remoteExists: vi.fn().mockResolvedValue(true),
        unpushed: vi.fn().mockResolvedValue({ shas: [SHA1], noUpstream: false }),
        isAncestorOf: vi.fn().mockResolvedValue(true),
        shortSubject: vi.fn().mockResolvedValue('abc1234 subject'),
        push: vi.fn(),
      },
    });

    await runPush('/repo', { remote: 'origin', branch: null, force: true }, deps);

    // No force-warning should appear when there are no violations
    expect(outLines.join('\n')).not.toContain('⚠ pushing despite');
  });

  // ── branch resolution ───────────────────────────────────────────────────

  it('uses currentBranch when opts.branch is null', async () => {
    const { deps, outLines } = makeDeps({
      loadState: vi.fn().mockResolvedValue({ baselineRef: BASELINE } satisfies State),
      loadCases: vi.fn().mockResolvedValue([]),
      git: {
        currentBranch: vi.fn().mockResolvedValue('feat/cool'),
        remoteExists: vi.fn().mockResolvedValue(true),
        unpushed: vi.fn().mockResolvedValue({ shas: [], noUpstream: false }),
        isAncestorOf: vi.fn().mockResolvedValue(true),
        shortSubject: vi.fn().mockResolvedValue('abc1234 subject'),
        push: vi.fn(),
      },
    });

    await runPush('/repo', { remote: 'origin', branch: null, force: false }, deps);

    // up-to-date, but the branch name should appear
    expect(deps.git.currentBranch).toHaveBeenCalledWith('/repo');
  });

  it('uses opts.branch directly without calling currentBranch', async () => {
    const { deps } = makeDeps({
      loadState: vi.fn().mockResolvedValue({ baselineRef: BASELINE } satisfies State),
      loadCases: vi.fn().mockResolvedValue([]),
      git: {
        currentBranch: vi.fn().mockResolvedValue('main'),
        remoteExists: vi.fn().mockResolvedValue(true),
        unpushed: vi.fn().mockResolvedValue({ shas: [], noUpstream: false }),
        isAncestorOf: vi.fn().mockResolvedValue(true),
        shortSubject: vi.fn().mockResolvedValue('abc1234 subject'),
        push: vi.fn(),
      },
    });

    await runPush('/repo', { remote: 'origin', branch: 'explicit-branch', force: false }, deps);

    expect(deps.git.currentBranch).not.toHaveBeenCalled();
  });

  // ── mixed commits ───────────────────────────────────────────────────────

  it('mixed: one PASS, one never-verified → refused, lists only the violation', async () => {
    const { deps, pushCalls, outLines } = makeDeps({
      loadState: vi.fn().mockResolvedValue(null),
      loadCases: vi.fn().mockResolvedValue([makeCase(SHA1, 'PASS')]),
      git: {
        currentBranch: vi.fn().mockResolvedValue('main'),
        remoteExists: vi.fn().mockResolvedValue(true),
        unpushed: vi.fn().mockResolvedValue({ shas: [SHA1, SHA2], noUpstream: false }),
        isAncestorOf: vi.fn().mockResolvedValue(false),
        shortSubject: vi.fn().mockImplementation(async (_dir, sha) =>
          sha === SHA2 ? `${SHA2.slice(0, 7)} missing coverage` : `${SHA1.slice(0, 7)} ok`
        ),
        push: vi.fn(),
      },
    });

    const result = await runPush('/repo', { remote: 'origin', branch: null, force: false }, deps);

    expect(result).toBe(false);
    expect(pushCalls).toHaveLength(0);
    const combined = outLines.join('\n');
    expect(combined).toContain('1 unverified commit');
    expect(combined).toContain(`${SHA2.slice(0, 7)} missing coverage`);
    // SHA1 was PASS — should NOT appear in violations
    expect(combined).not.toContain(`${SHA1.slice(0, 7)} ok`);
  });

  // ── multiple violations ─────────────────────────────────────────────────

  it('counts violations correctly in the header (2 violations)', async () => {
    const { deps, outLines } = makeDeps({
      loadState: vi.fn().mockResolvedValue(null),
      loadCases: vi.fn().mockResolvedValue([]),
      git: {
        currentBranch: vi.fn().mockResolvedValue('main'),
        remoteExists: vi.fn().mockResolvedValue(true),
        unpushed: vi.fn().mockResolvedValue({ shas: [SHA1, SHA2, SHA3], noUpstream: false }),
        isAncestorOf: vi.fn().mockResolvedValue(false),
        shortSubject: vi.fn().mockResolvedValue('abc1234 subject'),
        push: vi.fn(),
      },
    });

    await runPush('/repo', { remote: 'origin', branch: null, force: false }, deps);

    expect(outLines.join('\n')).toContain('3 unverified commit');
  });

  // ── Fix 5: rev-list error propagation ──────────────────────────────────

  it('rev-list non-upstream error (e.g. "not a git repository") propagates rather than falling back (Fix 5)', async () => {
    const { deps } = makeDeps({
      git: {
        currentBranch: vi.fn().mockResolvedValue('main'),
        remoteExists: vi.fn().mockResolvedValue(true),
        unpushed: vi.fn().mockRejectedValue(new Error('fatal: not a git repository')),
        isAncestorOf: vi.fn().mockResolvedValue(false),
        shortSubject: vi.fn().mockResolvedValue('abc1234 subject'),
        push: vi.fn(),
      },
    });

    await expect(runPush('/repo', { remote: 'origin', branch: null, force: false }, deps))
      .rejects.toThrow('not a git repository');
  });
});
