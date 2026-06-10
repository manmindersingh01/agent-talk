import { compileContract } from './contract.js';
import { writeVerifyInputs, loadVerdict } from './protocol.js';
import type { Verdict } from './protocol.js';
import { createWorktree, captureDiff, removeWorktree } from './worktree.js';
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

export async function run(opts: RunOptions): Promise<RunOutcome> {
  const { repoDir, instruction, primary, adversary } = opts;

  // Fire-and-forget; a throwing onEvent must NOT break the run.
  const emit = (phase: RunPhase, detail?: string) => {
    try { opts.onEvent?.({ phase, detail }); } catch { /* swallow */ }
  };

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
