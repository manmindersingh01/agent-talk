/** A single user instruction to implement and verify. */
export interface Instruction {
  text: string;
}

/**
 * The yardstick the adversary judges against.
 * Skeleton form only — sub-plan #3 adds assumptions[], unresolved[], blast-radius, and Tier-2 evidence.
 */
export interface Contract {
  goal: string;
  acceptanceCriteria: string[];
}

/** A captured git diff. */
export interface Diff {
  patch: string;
  isEmpty: boolean;
}

/**
 * The orchestration seam. Every coding agent (real or fake) implements this.
 * - build(): edit files inside worktreeDir to satisfy the instruction. We read the result via git.
 * - verify(): read tribunal/contract.json + tribunal/diff.patch from worktreeDir, write tribunal/verdict.json.
 */
export interface AgentAdapter {
  readonly name: string;
  build(instruction: Instruction, worktreeDir: string): Promise<void>;
  verify(worktreeDir: string): Promise<void>;
}
