import type { Contract, Instruction } from './types.js';

/**
 * Skeleton compiler: the contract is just the instruction restated.
 * Sub-plan #3 replaces this with Tier-1 intent (criteria, assumptions, unresolved, blast-radius).
 */
export function compileContract(instruction: Instruction): Contract {
  const goal = instruction.text.trim();
  if (!goal) {
    throw new Error('Cannot compile a contract from an empty instruction');
  }
  return { goal, acceptanceCriteria: [goal] };
}
