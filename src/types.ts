/** A single user instruction to implement and verify. */
export interface Instruction {
  text: string;
}

/**
 * The yardstick the adversary judges against.
 */
export interface Contract {
  goal: string;
  acceptanceCriteria: string[];
  /** Implicit decisions the compiler had to make (Tier-1, optional). */
  assumptions?: string[];
  /** Open questions for the human; context for the verifier, never objection grounds alone (Tier-1, optional). */
  unresolved?: string[];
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
