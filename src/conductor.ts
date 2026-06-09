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

export interface RunOptions {
  repoDir: string;
  instruction: Instruction;
  primary: AgentAdapter;
  adversary: AgentAdapter;
}

export interface RunOutcome {
  contract: Contract;
  diff: Diff;
  verdict: Verdict;
}

export async function run(opts: RunOptions): Promise<RunOutcome> {
  const { repoDir, instruction, primary, adversary } = opts;

  const wtA = await createWorktree(repoDir, 'build');
  try {
    await primary.build(instruction, wtA.dir);
    const diff = await captureDiff(wtA.dir);
    if (diff.isEmpty) throw new EmptyDiffError();

    // Compiled after build only because the skeleton compiler is pure/instruction-only.
    // Sub-plan #3's Tier-1 compiler MUST move before primary.build (spec §5).
    const contract = compileContract(instruction);

    const wtB = await createWorktree(repoDir, 'verify');
    try {
      await writeVerifyInputs(wtB.dir, contract, diff);
      await adversary.verify(wtB.dir);
      const verdict = await loadVerdict(wtB.dir);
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
  }
}
