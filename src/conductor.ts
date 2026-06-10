import { compileContract } from './contract.js';
import { writeVerifyInputs, loadVerdict } from './protocol.js';
import type { Verdict } from './protocol.js';
import { createWorktree, captureDiff, removeWorktree, captureRangeDiff, commitSubjects } from './worktree.js';
import type { AgentAdapter, Contract, Diff, Instruction } from './types.js';

/** Spec §9: an empty diff is a first-class error (likely a permission/sandbox misconfig), never a PASS. */
export class EmptyDiffError extends Error {
  constructor() {
    super('Primary produced an empty diff (likely a permission/sandbox misconfig)');
    this.name = 'EmptyDiffError';
  }
}

export type RunPhase =
  | 'worktree-build'      // worktree A created       detail: dir
  | 'primary-build'       // primary agent started    detail: agent name
  | 'diff-captured'       // diff captured            detail: e.g. "2 files, +12 -3"
  | 'contract-compiled'   // contract ready           detail: goal
  | 'worktree-verify'     // worktree B created       detail: dir
  | 'adversary-verify'    // adversary started        detail: agent name
  | 'verdict'             // verdict loaded           detail: status
  | 'cleanup';            // worktrees removed

export interface RunEvent { phase: RunPhase; detail?: string; }

export interface RunOptions {
  repoDir: string;
  instruction: Instruction;
  primary: AgentAdapter;
  adversary: AgentAdapter;
  onEvent?: (event: RunEvent) => void;
}

export interface RunOutcome {
  contract: Contract;
  diff: Diff;
  verdict: Verdict;
}

export interface VerifyDeltaOptions {
  repoDir: string;
  baseRef: string;
  headRef: string;
  adversary: AgentAdapter;
  onEvent?: (event: RunEvent) => void;
  /** When provided, skip internal commit-subject compilation and use this contract directly. */
  contract?: Contract;
}

export type VerifyDeltaOutcome =
  | { skipped: true; reason: 'empty-delta' }
  | { skipped: false; contract: Contract; diff: Diff; verdict: Verdict };

/**
 * Summarize a git patch for display purposes.
 * Counts files (lines starting with 'diff --git'), added lines ('+' not '+++'),
 * and removed lines ('-' not '---').
 */
export function summarizeDiff(patch: string): string {
  if (!patch) return '0 files, +0 -0';
  const lines = patch.split('\n');
  let files = 0;
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.startsWith('diff --git')) {
      files++;
    } else if (line.startsWith('+') && !line.startsWith('+++')) {
      added++;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      removed++;
    }
  }
  const fileLabel = files === 1 ? '1 file' : `${files} files`;
  return `${fileLabel}, +${added} -${removed}`;
}

/** Fire-and-forget emit; a throwing onEvent must NOT break the flow. */
function makeEmit(onEvent?: (event: RunEvent) => void) {
  return (phase: RunPhase, detail?: string) => {
    try { onEvent?.({ phase, detail }); } catch { /* swallow */ }
  };
}

export async function run(opts: RunOptions): Promise<RunOutcome> {
  const { repoDir, instruction, primary, adversary } = opts;
  const emit = makeEmit(opts.onEvent);

  const wtA = await createWorktree(repoDir, 'build');
  emit('worktree-build', wtA.dir);
  try {
    emit('primary-build', primary.name);
    await primary.build(instruction, wtA.dir);
    const diff = await captureDiff(wtA.dir);
    emit('diff-captured', summarizeDiff(diff.patch));
    if (diff.isEmpty) throw new EmptyDiffError();

    // Compiled after build only because the skeleton compiler is pure/instruction-only.
    // Sub-plan #3's Tier-1 compiler MUST move before primary.build (spec §5).
    const contract = compileContract(instruction);
    emit('contract-compiled', contract.goal);

    const wtB = await createWorktree(repoDir, 'verify');
    emit('worktree-verify', wtB.dir);
    try {
      await writeVerifyInputs(wtB.dir, contract, diff);
      emit('adversary-verify', adversary.name);
      await adversary.verify(wtB.dir);
      const verdict = await loadVerdict(wtB.dir);
      emit('verdict', verdict.status);
      return { contract, diff, verdict };
    } finally {
      await removeWorktree(repoDir, wtB).catch((e) =>
        console.error('[tribunal] cleanup failed for verify worktree:', e),
      );
    }
  } finally {
    await removeWorktree(repoDir, wtA).catch((e) =>
      console.error('[tribunal] cleanup failed for build worktree:', e),
    );
    emit('cleanup');
  }
}

/**
 * Verify the committed delta between baseRef and headRef using the adversary agent.
 *
 * Behavior:
 * - Diffs committed work (not the staging area) with captureRangeDiff.
 * - Empty diff (e.g. empty commit) → skipped early; no worktree created; emits 'cleanup'.
 * - Contract goal = commit subjects joined with '; '; acceptanceCriteria = subjects array
 *   (placeholder until sub-plan #3's Tier-1 intent compiler — intent will come from the
 *   running summary, not commit messages).
 * - Creates a worktree pinned at headRef for the adversary's isolated view.
 * - Reuses the existing RunEvent phases; no new event types added.
 */
export async function verifyDelta(opts: VerifyDeltaOptions): Promise<VerifyDeltaOutcome> {
  const { repoDir, baseRef, headRef, adversary } = opts;
  const emit = makeEmit(opts.onEvent);

  const diff = await captureRangeDiff(repoDir, baseRef, headRef);
  emit('diff-captured', summarizeDiff(diff.patch));

  if (diff.isEmpty) {
    emit('cleanup');
    return { skipped: true, reason: 'empty-delta' };
  }

  // Build contract: use injected contract when provided (sub-plan #3 Tier-1 path),
  // otherwise fall back to commit subjects.
  let contract: Contract;
  if (opts.contract) {
    contract = opts.contract;
  } else {
    const subjects = await commitSubjects(repoDir, baseRef, headRef);
    const goal = subjects.length > 0 ? subjects.join('; ') : 'verify the delta';
    const acceptanceCriteria = subjects.length > 0 ? subjects : ['verify the delta'];
    contract = { goal, acceptanceCriteria };
  }
  emit('contract-compiled', contract.goal);

  const wt = await createWorktree(repoDir, 'verify', headRef);
  emit('worktree-verify', wt.dir);
  try {
    await writeVerifyInputs(wt.dir, contract, diff);
    emit('adversary-verify', adversary.name);
    await adversary.verify(wt.dir);
    const verdict = await loadVerdict(wt.dir);
    emit('verdict', verdict.status);
    return { skipped: false, contract, diff, verdict };
  } finally {
    await removeWorktree(repoDir, wt).catch((e) =>
      console.error('[tribunal] cleanup failed for verify worktree:', e),
    );
    emit('cleanup');
  }
}
