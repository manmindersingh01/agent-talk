/**
 * tests/review.test.ts — TDD for the review module.
 *
 * HARD RULE: ReviewDeps must NEVER include saveState, saveBlessedFile, or any
 * other state-mutation dep — enforced by type construction. The interface in
 * src/review.ts has no such members; if it did, TypeScript would error at the
 * fake-deps object literals below (excess-property check). This comment
 * documents intent; the type itself is the enforcement.
 */

import { describe, it, expect, vi } from 'vitest';
import type { ReviewDeps } from '../src/review.js';
import { runReview } from '../src/review.js';
import type { CommitWithCase } from '../src/cases.js';
import type { CaseRecord } from '../src/cases.js';

// ---------------------------------------------------------------------------
// Shared fakes / helpers
// ---------------------------------------------------------------------------

const SHA1 = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1';
const SHA2 = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const SHA3 = 'cccccccccccccccccccccccccccccccccccccccc';

function makeCommit(sha: string, subject: string, caseRecord?: CaseRecord): CommitWithCase {
  return {
    sha,
    short: sha.slice(0, 7),
    subject,
    at: '2026-01-01T00:00:00.000Z',
    case: caseRecord,
  };
}

/** Build a scripted ask fn from a queue of answers. */
function scriptedAsk(answers: string[]): ReviewDeps['ask'] {
  let i = 0;
  return async (_q: string, _def: string) => {
    const ans = answers[i] ?? '';
    i++;
    return ans;
  };
}

function makeDeps(overrides: Partial<ReviewDeps> = {}): {
  deps: ReviewDeps;
  outLines: string[];
  arbitrationCalls: Array<{ head: string; ruling: string; note?: string }>;
  showCommitCalls: string[];
  runAuditCalls: string[];
  createBranchCalls: Array<{ name: string; sha: string }>;
} {
  const outLines: string[] = [];
  const arbitrationCalls: Array<{ head: string; ruling: string; note?: string }> = [];
  const showCommitCalls: string[] = [];
  const runAuditCalls: string[] = [];
  const createBranchCalls: Array<{ name: string; sha: string }> = [];

  const deps: ReviewDeps = {
    loadState: vi.fn().mockResolvedValue(null),
    commitsWithCases: vi.fn().mockResolvedValue([]),
    appendArbitration: vi.fn().mockImplementation(async (_repoDir, input) => {
      arbitrationCalls.push({ head: input.head, ruling: input.ruling, note: input.note });
    }),
    runAudit: vi.fn().mockImplementation(async (_repoDir: string, sha: string) => {
      runAuditCalls.push(sha);
    }),
    showCommit: vi.fn().mockImplementation(async (_repoDir: string, sha: string) => {
      showCommitCalls.push(sha);
      return `diff output for ${sha}`;
    }),
    createBranch: vi.fn().mockImplementation(async (_repoDir: string, name: string, sha: string) => {
      createBranchCalls.push({ name, sha });
    }),
    reloadCase: vi.fn().mockResolvedValue(undefined),
    ask: scriptedAsk(['']), // default: just Enter
    out: (s: string) => { outLines.push(s); },
    ...overrides,
  };

  return { deps, outLines, arbitrationCalls, showCommitCalls, runAuditCalls, createBranchCalls };
}

// ---------------------------------------------------------------------------
// caught-up path
// ---------------------------------------------------------------------------

describe('runReview — caught-up path', () => {
  it('prints "all caught up" when no commits after baseline', async () => {
    const last5: CommitWithCase[] = [
      makeCommit(SHA1, 'feat: alpha'),
      makeCommit(SHA2, 'fix: beta'),
    ];

    const { deps, outLines } = makeDeps({
      loadState: vi.fn().mockResolvedValue({ baselineRef: SHA1, intentCursor: 'x' }),
      commitsWithCases: vi.fn()
        .mockResolvedValueOnce([])    // first call: since baseline → empty
        .mockResolvedValueOnce(last5), // second call: last-5 preview
    });

    await runReview('/repo', null, deps);

    expect(outLines.join('\n')).toContain('all caught up');
  });

  it('shows last-5 commit one-liners on caught-up path', async () => {
    const last5: CommitWithCase[] = [
      makeCommit(SHA1, 'feat: alpha'),
      makeCommit(SHA2, 'fix: beta'),
    ];

    const { deps, outLines } = makeDeps({
      loadState: vi.fn().mockResolvedValue({ baselineRef: SHA1, intentCursor: 'x' }),
      commitsWithCases: vi.fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce(last5),
    });

    await runReview('/repo', null, deps);

    const joined = outLines.join('\n');
    expect(joined).toContain('feat: alpha');
    expect(joined).toContain('fix: beta');
  });

  it('caught-up with no state prints "all caught up" (no baselineRef)', async () => {
    const { deps, outLines } = makeDeps({
      loadState: vi.fn().mockResolvedValue(null),
      commitsWithCases: vi.fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([makeCommit(SHA1, 'initial')]),
    });

    await runReview('/repo', null, deps);
    expect(outLines.join('\n')).toContain('all caught up');
  });
});

// ---------------------------------------------------------------------------
// iteration order
// ---------------------------------------------------------------------------

describe('runReview — iteration order', () => {
  it('iterates oldest → newest (SHA1 before SHA2)', async () => {
    // commitsWithCases returns newest-first; review must flip to oldest-first
    const commits: CommitWithCase[] = [
      makeCommit(SHA2, 'fix: newer'),
      makeCommit(SHA1, 'feat: older'),
    ];

    const order: string[] = [];
    const { deps } = makeDeps({
      commitsWithCases: vi.fn().mockResolvedValue(commits),
      // Enter for each commit
      ask: scriptedAsk(['', '']),
      out: (s: string) => {
        // capture header lines that contain the short SHA
        if (s.includes('──')) order.push(s);
      },
    });

    await runReview('/repo', 'some-ref', deps);

    // The first header line should contain SHA1's short (older)
    const olderIdx = order.findIndex((l) => l.includes(SHA1.slice(0, 7)));
    const newerIdx = order.findIndex((l) => l.includes(SHA2.slice(0, 7)));
    expect(olderIdx).toBeLessThan(newerIdx);
  });
});

// ---------------------------------------------------------------------------
// action: Enter advances
// ---------------------------------------------------------------------------

describe('runReview — Enter advances', () => {
  it('pressing Enter moves to the next commit', async () => {
    const commits: CommitWithCase[] = [
      makeCommit(SHA2, 'fix: second'),
      makeCommit(SHA1, 'feat: first'),
    ];

    const printed: string[] = [];
    const { deps } = makeDeps({
      commitsWithCases: vi.fn().mockResolvedValue(commits),
      ask: scriptedAsk(['', '']), // Enter for each commit
      out: (s: string) => { printed.push(s); },
    });

    await runReview('/repo', 'some-ref', deps);

    const joined = printed.join('\n');
    // Both commits should appear
    expect(joined).toContain('feat: first');
    expect(joined).toContain('fix: second');
    // Summary at end
    expect(joined).toContain('reviewed 2 commit(s)');
  });
});

// ---------------------------------------------------------------------------
// action: q quits early
// ---------------------------------------------------------------------------

describe('runReview — q quits early', () => {
  it('pressing q exits after first commit and shows correct summary', async () => {
    const commits: CommitWithCase[] = [
      makeCommit(SHA2, 'fix: second'),
      makeCommit(SHA1, 'feat: first'),
    ];

    const printed: string[] = [];
    const { deps } = makeDeps({
      commitsWithCases: vi.fn().mockResolvedValue(commits),
      ask: scriptedAsk(['q']), // quit after first commit
      out: (s: string) => { printed.push(s); },
    });

    await runReview('/repo', 'some-ref', deps);

    const joined = printed.join('\n');
    // First commit (oldest = SHA1) shown
    expect(joined).toContain('feat: first');
    // Second commit NOT shown (we quit)
    expect(joined).not.toContain('fix: second');
    // Summary says 1 reviewed
    expect(joined).toContain('reviewed 1 commit(s)');
  });
});

// ---------------------------------------------------------------------------
// action: d (diff)
// ---------------------------------------------------------------------------

describe('runReview — d calls showCommit then re-prompts', () => {
  it('d shows diff then loops back to same commit (Enter to advance)', async () => {
    const commits: CommitWithCase[] = [
      makeCommit(SHA1, 'feat: only one'),
    ];

    const { deps, outLines, showCommitCalls } = makeDeps({
      commitsWithCases: vi.fn().mockResolvedValue(commits),
      ask: scriptedAsk(['d', '']), // diff then Enter
    });

    await runReview('/repo', 'some-ref', deps);

    // showCommit should have been called with SHA1
    expect(showCommitCalls).toContain(SHA1);
    // diff output was printed
    expect(outLines.join('\n')).toContain(`diff output for ${SHA1}`);
    // summary shows 1 reviewed
    expect(outLines.join('\n')).toContain('reviewed 1 commit(s)');
  });
});

// ---------------------------------------------------------------------------
// action: a (re-audit)
// ---------------------------------------------------------------------------

describe('runReview — a calls runAudit with the sha', () => {
  it('a invokes runAudit with the correct sha then re-prompts', async () => {
    const commits: CommitWithCase[] = [
      makeCommit(SHA1, 'feat: audit me'),
    ];

    const { deps, outLines, runAuditCalls } = makeDeps({
      commitsWithCases: vi.fn().mockResolvedValue(commits),
      ask: scriptedAsk(['a', '']), // audit then Enter
    });

    await runReview('/repo', 'some-ref', deps);

    expect(runAuditCalls).toContain(SHA1);
    expect(outLines.join('\n')).toContain('reviewed 1 commit(s)');
  });
});

// ---------------------------------------------------------------------------
// action: v (arbitrate)
// ---------------------------------------------------------------------------

describe('runReview — v arbitrates OBJECTION', () => {
  it('v on OBJECTION records arbitration after 2 bad ruling attempts then good', async () => {
    const commits: CommitWithCase[] = [
      makeCommit(SHA1, 'feat: objected', {
        verdict: 'OBJECTION',
        goal: 'do something',
      }),
    ];

    const { deps, outLines, arbitrationCalls } = makeDeps({
      commitsWithCases: vi.fn().mockResolvedValue(commits),
      // v → bad ruling → bad ruling → good ruling → note → Enter
      ask: scriptedAsk(['v', 'bad-ruling', 'also-bad', 'noise', '', '']),
    });

    await runReview('/repo', 'some-ref', deps);

    // arbitration was appended
    expect(arbitrationCalls).toHaveLength(1);
    expect(arbitrationCalls[0]!.ruling).toBe('noise');
    expect(arbitrationCalls[0]!.head).toBe(SHA1);
    // confirmed output
    expect(outLines.join('\n')).toContain('recorded: noise');
  });

  it('v on non-OBJECTION prints "nothing to arbitrate" and re-prompts', async () => {
    const commits: CommitWithCase[] = [
      makeCommit(SHA1, 'feat: pass', {
        verdict: 'PASS',
        goal: 'something',
      }),
    ];

    const { deps, outLines, arbitrationCalls } = makeDeps({
      commitsWithCases: vi.fn().mockResolvedValue(commits),
      ask: scriptedAsk(['v', '']), // v → nothing to arbitrate → Enter
    });

    await runReview('/repo', 'some-ref', deps);

    expect(arbitrationCalls).toHaveLength(0);
    expect(outLines.join('\n')).toContain('nothing to arbitrate');
  });

  it('v on commit with no case prints "nothing to arbitrate"', async () => {
    const commits: CommitWithCase[] = [
      makeCommit(SHA1, 'unverified commit'), // no case
    ];

    const { deps, outLines, arbitrationCalls } = makeDeps({
      commitsWithCases: vi.fn().mockResolvedValue(commits),
      ask: scriptedAsk(['v', '']),
    });

    await runReview('/repo', 'some-ref', deps);

    expect(arbitrationCalls).toHaveLength(0);
    expect(outLines.join('\n')).toContain('nothing to arbitrate');
  });

  it('v ruling validation: 3 bad attempts throws', async () => {
    const commits: CommitWithCase[] = [
      makeCommit(SHA1, 'feat: objected', { verdict: 'OBJECTION' }),
    ];

    const { deps } = makeDeps({
      commitsWithCases: vi.fn().mockResolvedValue(commits),
      ask: scriptedAsk(['v', 'bad1', 'bad2', 'bad3']),
    });

    await expect(runReview('/repo', 'some-ref', deps)).rejects.toThrow(/invalid ruling/i);
  });
});

// ---------------------------------------------------------------------------
// action: b (branch)
// ---------------------------------------------------------------------------

describe('runReview — b creates branch', () => {
  it('b validates name, calls createBranch, prints hint line', async () => {
    const commits: CommitWithCase[] = [
      makeCommit(SHA1, 'feat: branchable'),
    ];

    const { deps, outLines, createBranchCalls } = makeDeps({
      commitsWithCases: vi.fn().mockResolvedValue(commits),
      ask: scriptedAsk(['b', 'my-feature-branch', '']), // branch → name → Enter
    });

    await runReview('/repo', 'some-ref', deps);

    expect(createBranchCalls).toHaveLength(1);
    expect(createBranchCalls[0]!.name).toBe('my-feature-branch');
    expect(createBranchCalls[0]!.sha).toBe(SHA1);
    // hint line
    expect(outLines.join('\n')).toContain('created branch my-feature-branch');
    expect(outLines.join('\n')).toContain('git checkout my-feature-branch');
  });

  it('b rejects empty branch name and re-asks up to 3 times then skips action', async () => {
    const commits: CommitWithCase[] = [
      makeCommit(SHA1, 'feat: anything'),
    ];

    const { deps, outLines, createBranchCalls } = makeDeps({
      commitsWithCases: vi.fn().mockResolvedValue(commits),
      ask: scriptedAsk(['b', '', '', '', '']), // branch → 3 empty names → skip → Enter
    });

    await runReview('/repo', 'some-ref', deps);

    // createBranch not called since all names were invalid
    expect(createBranchCalls).toHaveLength(0);
    // still got to summary
    expect(outLines.join('\n')).toContain('reviewed 1 commit(s)');
  });

  it('b rejects name containing spaces', async () => {
    const commits: CommitWithCase[] = [
      makeCommit(SHA1, 'feat: anything'),
    ];

    const { deps, createBranchCalls } = makeDeps({
      commitsWithCases: vi.fn().mockResolvedValue(commits),
      ask: scriptedAsk(['b', 'has spaces', '', '', '', '']),
    });

    await runReview('/repo', 'some-ref', deps);

    expect(createBranchCalls).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// action: unknown
// ---------------------------------------------------------------------------

describe('runReview — unknown action', () => {
  it('unknown input prints "unknown action" and re-prompts', async () => {
    const commits: CommitWithCase[] = [
      makeCommit(SHA1, 'feat: test'),
    ];

    const { deps, outLines } = makeDeps({
      commitsWithCases: vi.fn().mockResolvedValue(commits),
      ask: scriptedAsk(['z', '']), // unknown then Enter
    });

    await runReview('/repo', 'some-ref', deps);

    expect(outLines.join('\n')).toContain('unknown action');
  });

  it('actions are case-insensitive (D, A, V, B, Q)', async () => {
    const commits: CommitWithCase[] = [
      makeCommit(SHA1, 'feat: test'),
    ];

    const { deps, showCommitCalls } = makeDeps({
      commitsWithCases: vi.fn().mockResolvedValue(commits),
      ask: scriptedAsk(['D', '']), // uppercase D → showCommit
    });

    await runReview('/repo', 'some-ref', deps);

    expect(showCommitCalls).toContain(SHA1);
  });
});

// ---------------------------------------------------------------------------
// summary counts
// ---------------------------------------------------------------------------

describe('runReview — summary counts', () => {
  it('summary includes correct arbitrated and re-audited counts', async () => {
    const commits: CommitWithCase[] = [
      makeCommit(SHA2, 'feat: newer objection', { verdict: 'OBJECTION', goal: 'x' }),
      makeCommit(SHA1, 'feat: older to audit'),
    ];

    const { deps, outLines } = makeDeps({
      commitsWithCases: vi.fn().mockResolvedValue(commits),
      // SHA1 (oldest): a=audit, Enter to advance
      // SHA2: v=arbitrate, ruling=noise, note='', Enter to advance
      ask: scriptedAsk(['a', '', 'v', 'noise', '', '']),
    });

    await runReview('/repo', 'some-ref', deps);

    const summary = outLines.find((l) => l.includes('reviewed')) ?? '';
    expect(summary).toContain('reviewed 2 commit(s)');
    expect(summary).toContain('1 arbitrated');
    expect(summary).toContain('1 re-audited');
  });

  it('summary shows 0 arbitrated and 0 re-audited when no actions taken', async () => {
    const commits: CommitWithCase[] = [
      makeCommit(SHA1, 'feat: pass'),
    ];

    const { deps, outLines } = makeDeps({
      commitsWithCases: vi.fn().mockResolvedValue(commits),
      ask: scriptedAsk(['']),
    });

    await runReview('/repo', 'some-ref', deps);

    const summary = outLines.find((l) => l.includes('reviewed')) ?? '';
    expect(summary).toContain('reviewed 1 commit(s)');
    expect(summary).toContain('0 arbitrated');
    expect(summary).toContain('0 re-audited');
  });
});

// ---------------------------------------------------------------------------
// mini-report block contents
// ---------------------------------------------------------------------------

describe('runReview — mini-report block', () => {
  it('prints verdict ✅ PASS for PASS case', async () => {
    const commits: CommitWithCase[] = [
      makeCommit(SHA1, 'feat: passing', { verdict: 'PASS', goal: 'the goal' }),
    ];

    const { deps, outLines } = makeDeps({
      commitsWithCases: vi.fn().mockResolvedValue(commits),
      ask: scriptedAsk(['']),
    });

    await runReview('/repo', 'some-ref', deps);

    const joined = outLines.join('\n');
    expect(joined).toContain('✅ PASS');
    expect(joined).toContain('the goal');
  });

  it('prints ⚠ OBJECTION with evidence for OBJECTION case', async () => {
    const commits: CommitWithCase[] = [
      makeCommit(SHA1, 'feat: objected', {
        verdict: 'OBJECTION',
        goal: 'do things',
      }),
    ];

    const { deps, outLines } = makeDeps({
      commitsWithCases: vi.fn().mockResolvedValue(commits),
      ask: scriptedAsk(['']),
    });

    await runReview('/repo', 'some-ref', deps);

    expect(outLines.join('\n')).toContain('⚠ OBJECTION');
  });

  it('prints — unverified for commit with no case', async () => {
    const commits: CommitWithCase[] = [
      makeCommit(SHA1, 'untracked'),
    ];

    const { deps, outLines } = makeDeps({
      commitsWithCases: vi.fn().mockResolvedValue(commits),
      ask: scriptedAsk(['']),
    });

    await runReview('/repo', 'some-ref', deps);

    expect(outLines.join('\n')).toContain('— unverified');
  });

  it('shows arbitration ruling in block when present', async () => {
    const commits: CommitWithCase[] = [
      makeCommit(SHA1, 'feat: arb', {
        verdict: 'OBJECTION',
        goal: 'x',
        arbitration: { ruling: 'spec-gap', at: '2026-01-01T00:00:00.000Z' },
      }),
    ];

    const { deps, outLines } = makeDeps({
      commitsWithCases: vi.fn().mockResolvedValue(commits),
      ask: scriptedAsk(['']),
    });

    await runReview('/repo', 'some-ref', deps);

    expect(outLines.join('\n')).toContain('spec-gap');
  });

  it('shows skipped badge for skippedByUser case', async () => {
    const commits: CommitWithCase[] = [
      makeCommit(SHA1, 'feat: skipped', { skippedByUser: true }),
    ];

    const { deps, outLines } = makeDeps({
      commitsWithCases: vi.fn().mockResolvedValue(commits),
      ask: scriptedAsk(['']),
    });

    await runReview('/repo', 'some-ref', deps);

    expect(outLines.join('\n')).toContain('s skipped');
  });

  it('shows ✖ error for error case', async () => {
    const commits: CommitWithCase[] = [
      makeCommit(SHA1, 'feat: errored', { error: 'something went wrong' }),
    ];

    const { deps, outLines } = makeDeps({
      commitsWithCases: vi.fn().mockResolvedValue(commits),
      ask: scriptedAsk(['']),
    });

    await runReview('/repo', 'some-ref', deps);

    expect(outLines.join('\n')).toContain('✖ error');
  });
});

// ---------------------------------------------------------------------------
// --since ref wiring
// ---------------------------------------------------------------------------

describe('runReview — since ref wiring', () => {
  it('passes sinceRef directly to commitsWithCases when provided', async () => {
    const commitsWithCasesFn = vi.fn().mockResolvedValue([]);
    const loadStateFn = vi.fn().mockResolvedValue(null);

    const { deps } = makeDeps({
      loadState: loadStateFn,
      commitsWithCases: commitsWithCasesFn,
    });

    // When sinceRef is provided but result is empty, still hits caught-up path
    commitsWithCasesFn.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    await runReview('/repo', 'abc123', deps);

    // First call must be with 'abc123', not the baseline
    expect(commitsWithCasesFn).toHaveBeenCalledWith('/repo', 'abc123');
    // loadState should NOT have been called to resolve baseline
    expect(loadStateFn).not.toHaveBeenCalled();
  });

  it('uses baseline from state when sinceRef is null', async () => {
    const commitsWithCasesFn = vi.fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    const loadStateFn = vi.fn().mockResolvedValue({ baselineRef: SHA1, intentCursor: 'x' });

    const { deps } = makeDeps({
      loadState: loadStateFn,
      commitsWithCases: commitsWithCasesFn,
    });

    await runReview('/repo', null, deps);

    // loadState called
    expect(loadStateFn).toHaveBeenCalledWith('/repo');
    // first commitsWithCases call uses the baseline
    expect(commitsWithCasesFn).toHaveBeenCalledWith('/repo', SHA1);
  });
});

// ---------------------------------------------------------------------------
// Fix 4: resilience — audit/branch errors don't crash session
// ---------------------------------------------------------------------------

describe('runReview — action error resilience (Fix 4)', () => {
  it('runAudit throwing: session survives and re-prompts to next commit (Enter)', async () => {
    const commits: CommitWithCase[] = [
      makeCommit(SHA1, 'feat: audit-me'),
    ];

    const { deps, outLines } = makeDeps({
      commitsWithCases: vi.fn().mockResolvedValue(commits),
      runAudit: vi.fn().mockRejectedValue(new Error('agent exploded')),
      // a → audit (throws) → Enter to advance
      ask: scriptedAsk(['a', '']),
    });

    // session must NOT throw
    await expect(runReview('/repo', 'some-ref', deps)).resolves.toBeUndefined();

    const joined = outLines.join('\n');
    // error message surfaced
    expect(joined).toContain('agent exploded');
    // session completed normally
    expect(joined).toContain('reviewed 1 commit(s)');
  });

  it('createBranch throwing: session survives and re-prompts to next commit (Enter)', async () => {
    const commits: CommitWithCase[] = [
      makeCommit(SHA1, 'feat: branch-me'),
    ];

    const { deps, outLines } = makeDeps({
      commitsWithCases: vi.fn().mockResolvedValue(commits),
      createBranch: vi.fn().mockRejectedValue(new Error('branch already exists')),
      // b → name → branch (throws) → Enter to advance
      ask: scriptedAsk(['b', 'my-branch', '']),
    });

    await expect(runReview('/repo', 'some-ref', deps)).resolves.toBeUndefined();

    const joined = outLines.join('\n');
    expect(joined).toContain('branch already exists');
    expect(joined).toContain('reviewed 1 commit(s)');
  });
});

// ---------------------------------------------------------------------------
// reloadCase after 'a' action
// ---------------------------------------------------------------------------

describe('runReview — reloadCase refreshes verdict after re-audit', () => {
  it('after "a" action, reloaded OBJECTION case allows "v" arbitration', async () => {
    // Initial case: PASS (so 'v' would say "nothing to arbitrate")
    // After reloadCase: OBJECTION (re-audit found an issue)
    const reloadedCase: CaseRecord = { verdict: 'OBJECTION', goal: 'updated goal' };

    const commits: CommitWithCase[] = [
      makeCommit(SHA1, 'feat: test reload', { verdict: 'PASS', goal: 'original goal' }),
    ];

    const { deps, outLines, arbitrationCalls } = makeDeps({
      commitsWithCases: vi.fn().mockResolvedValue(commits),
      reloadCase: vi.fn().mockResolvedValue(reloadedCase),
      // a → audit; v → arbitrate with 'noise'; note ''; Enter to advance
      ask: scriptedAsk(['a', 'v', 'noise', '', '']),
    });

    await runReview('/repo', 'some-ref', deps);

    // arbitration was recorded (reloaded case was OBJECTION → v succeeded)
    expect(arbitrationCalls).toHaveLength(1);
    expect(arbitrationCalls[0]!.ruling).toBe('noise');
  });

  it('after "a" action, reloaded PASS case prevents arbitration with "nothing to arbitrate"', async () => {
    // Initial case: OBJECTION; after reload: PASS (re-audit cleared it)
    const reloadedCase: CaseRecord = { verdict: 'PASS', goal: 'clean now' };

    const commits: CommitWithCase[] = [
      makeCommit(SHA1, 'feat: cleared', { verdict: 'OBJECTION', goal: 'original' }),
    ];

    const { deps, outLines, arbitrationCalls } = makeDeps({
      commitsWithCases: vi.fn().mockResolvedValue(commits),
      reloadCase: vi.fn().mockResolvedValue(reloadedCase),
      // a → audit; v → nothing to arbitrate; Enter to advance
      ask: scriptedAsk(['a', 'v', '']),
    });

    await runReview('/repo', 'some-ref', deps);

    expect(arbitrationCalls).toHaveLength(0);
    expect(outLines.join('\n')).toContain('nothing to arbitrate');
  });

  it('reloadCase returning undefined keeps original case', async () => {
    const commits: CommitWithCase[] = [
      makeCommit(SHA1, 'feat: no reload', { verdict: 'OBJECTION', goal: 'original' }),
    ];

    const { deps, arbitrationCalls } = makeDeps({
      commitsWithCases: vi.fn().mockResolvedValue(commits),
      reloadCase: vi.fn().mockResolvedValue(undefined),
      // a → audit; v → arbitrate (original case still OBJECTION)
      ask: scriptedAsk(['a', 'v', 'noise', '', '']),
    });

    await runReview('/repo', 'some-ref', deps);

    // Original OBJECTION case preserved → arbitration still works
    expect(arbitrationCalls).toHaveLength(1);
  });
});
