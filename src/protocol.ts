import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { Contract, Diff } from './types.js';

export const TRIBUNAL_DIR = 'tribunal';

export function tribunalPaths(worktreeDir: string) {
  const base = path.join(worktreeDir, TRIBUNAL_DIR);
  return {
    base,
    contractFile: path.join(base, 'contract.json'),
    diffFile: path.join(base, 'diff.patch'),
    verdictFile: path.join(base, 'verdict.json'),
  };
}

export const ObjectionSchema = z.object({
  class: z.enum(['real-bug', 'spec-gap', 'noise', 'contract-ambiguity']),
  evidence: z.string(),
  failingTest: z.string().optional(),
});
export type Objection = z.infer<typeof ObjectionSchema>;

/** Skeleton alphabet: PASS | OBJECTION. Sub-plan #5 totalizes it (TIMEOUT, REFUSED, CRASHED, ...). */
export const VerdictSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('PASS') }),
  z.object({ status: z.literal('OBJECTION'), objection: ObjectionSchema }),
]);
export type Verdict = z.infer<typeof VerdictSchema>;

/** Note: diff.isEmpty is not persisted — the conductor asserts non-empty before calling this. */
export async function writeVerifyInputs(worktreeDir: string, contract: Contract, diff: Diff): Promise<void> {
  const p = tribunalPaths(worktreeDir);
  await fs.mkdir(p.base, { recursive: true });
  await fs.writeFile(p.contractFile, JSON.stringify(contract, null, 2), 'utf8');
  await fs.writeFile(p.diffFile, diff.patch, 'utf8');
}

export async function loadVerdict(worktreeDir: string): Promise<Verdict> {
  const p = tribunalPaths(worktreeDir);
  let raw: string;
  try {
    raw = await fs.readFile(p.verdictFile, 'utf8');
  } catch (cause) {
    throw new Error(`No verdict written at ${p.verdictFile}`, { cause });
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (cause) {
    throw new Error(`verdict.json is not valid JSON at ${p.verdictFile}`, { cause });
  }
  return VerdictSchema.parse(json);
}
