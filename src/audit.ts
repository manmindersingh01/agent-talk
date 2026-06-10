/**
 * src/audit.ts — tribunal audit: re-run the observer on any commit.
 *
 * HARD RULE: this module NEVER imports or calls saveState / saveBlessedFile.
 * State mutation is forbidden by construction — the type system enforces it
 * because AuditDeps has no such members.
 */

import type { loadConfig as LoadConfigFn } from './config.js';
import type { loadCases as LoadCasesFn } from './cases.js';
import type { verifyDelta as VerifyDeltaFn } from './conductor.js';
import { summarizeDiff } from './conductor.js';
import { latestCaseByHead } from './cases.js';
import type { AgentName } from './config.js';
import type { AgentAdapter, Contract } from './types.js';
import type { Ui } from './ui.js';
import type { resolveRef as ResolveRefFn, commitTimeOf as CommitTimeOfFn } from './worktree.js';
import { short, formatReport } from './report.js';
import type { DistillFn } from './distill.js';
import type { loadStandingIntent as LoadStandingIntentFn } from './blessed.js';
import type { loadIntentSince as LoadIntentSinceFn, IntentEntry } from './intent.js';
import type { loadState as LoadStateFn } from './state.js';
import type { CaseRecord } from './cases.js';

export interface AuditDeps {
  loadConfig: typeof LoadConfigFn;
  loadCases: typeof LoadCasesFn;
  verifyDelta: typeof VerifyDeltaFn;
  makeAdversary: (name: AgentName, onOutput: (line: string) => void) => AgentAdapter;
  ui: Ui;
  out: (s: string) => void;
  appendHistory: (repoDir: string, record: unknown) => Promise<void>;
  /** Resolve a git ref to its full 40-char SHA; throw with clear message on unknown. */
  resolveRef: typeof ResolveRefFn;
  /** Factory: given an agent name, return a DistillFn for context reconstruction. */
  makeDistill: (agent: AgentName) => DistillFn;
  /** Load the combined standing intent (legacy + all per-file blessed). */
  loadStandingIntent: typeof LoadStandingIntentFn;
  /** Load intent entries newer than sinceIso from the intent log. */
  loadIntentSince: typeof LoadIntentSinceFn;
  /** Return the committer timestamp of a commit as a trimmed ISO 8601 string. */
  commitTimeOf: typeof CommitTimeOfFn;
  /** Commit subjects for a range — feeds reconstruction alongside intent prompts. */
  commitSubjects: (repoDir: string, baseRef: string, headRef: string) => Promise<string[]>;
  /** READ-ONLY state access — the intentCursor is the true consumed-intent boundary. */
  loadState: typeof LoadStateFn;
  /** The worker agent name (used for distillation). */
  workerAgent: AgentName;
  // NOTE: saveState is intentionally ABSENT — audit must never mutate baseline/cursor.
  // NOTE: saveBlessedFile is intentionally ABSENT — audit must never mutate blessed state.
}

export type AuditResult = { verdict: string } | { skipped: true };

/**
 * Re-run the observer on a committed range without touching any mutable state.
 *
 * Range resolution:
 *   - commitish contains '..' → split into base/head; resolveRef each side.
 *   - else → head = resolveRef(commitish); base = resolveRef(`${head}^`).
 *     (root commit → resolveRef will throw with clear message.)
 *
 * Contract resolution order:
 *   1. case.contract (full — spread into Contract; label 're-audit (original contract)')
 *   2. case.goal only (legacy; label 're-audit (original intent)')
 *   3. Task-2 reconstruction: blessed + intent window + commit subjects → distiller
 *      (label 'audit (reconstructed intent — N prompt(s), M commit(s))')
 *      distill null → 'audit (commit messages)'.
 *   4. No intent + no case → 'audit (commit messages)'.
 */
export async function runAudit(
  repoDir: string,
  commitish: string,
  deps: AuditDeps,
): Promise<AuditResult> {
  const {
    loadConfig, loadCases, verifyDelta, makeAdversary, ui, out, appendHistory, resolveRef,
    makeDistill, loadStandingIntent, loadIntentSince, commitTimeOf, commitSubjects, loadState, workerAgent,
  } = deps;

  // 1. Config check
  const config = await loadConfig(repoDir);
  if (config === null) {
    throw new Error('no .tribunal/config.json — run `tribunal init` first');
  }

  // 2. Resolve base and head refs
  let base: string;
  let head: string;

  // Normalise triple-dot to double-dot before splitting
  const normalised = commitish.replace(/\.\.\./, '..');

  if (normalised.includes('..')) {
    const [rawBase, rawHead] = normalised.split('..') as [string, string];
    base = await resolveRef(repoDir, rawBase);
    head = await resolveRef(repoDir, rawHead);
  } else {
    head = await resolveRef(repoDir, commitish);
    base = await resolveRef(repoDir, `${head}^`);
  }

  // 3. Look up prior case for contract reuse
  const cases = await loadCases(repoDir);
  const caseMap = latestCaseByHead(cases);
  const priorCase = caseMap.get(head);

  let contract: Contract | undefined;
  let label: string;

  if (priorCase?.contract) {
    // Task 1: full-contract replay — spread the stored contract into a proper Contract
    contract = {
      goal: priorCase.contract.goal ?? '',
      acceptanceCriteria: priorCase.contract.acceptanceCriteria ?? [],
      ...(priorCase.contract.assumptions !== undefined ? { assumptions: priorCase.contract.assumptions } : {}),
      ...(priorCase.contract.unresolved !== undefined ? { unresolved: priorCase.contract.unresolved } : {}),
    };
    label = 're-audit (original contract)';
  } else if (priorCase?.goal) {
    // Legacy: goal-only record
    contract = {
      goal: priorCase.goal,
      acceptanceCriteria: [priorCase.goal],
    };
    label = 're-audit (original intent)';
  } else {
    // Task 2: No case → attempt LLM reconstruction
    const reconstructed = await reconstructContract(repoDir, base, head, cases, {
      makeDistill, loadStandingIntent, loadIntentSince, commitTimeOf, commitSubjects, loadState, workerAgent,
    });
    contract = reconstructed.contract;
    label = reconstructed.label;
  }

  out(`▸ re-auditing ${short(base)}..${short(head)} against: ${label}`);

  // 4. Verify
  const startedAt = Date.now();
  const outcome = await verifyDelta({
    repoDir,
    baseRef: base,
    headRef: head,
    adversary: makeAdversary(config.observer, (line) => ui.agentLine(config.observer, line)),
    onEvent: (e) => ui.phase(e),
    contract,
  });
  const elapsedMs = Date.now() - startedAt;

  // 5. Handle skipped (empty delta)
  if (outcome.skipped) {
    out('empty delta — nothing to audit');
    await appendHistory(repoDir, {
      at: new Date().toISOString(),
      base,
      head,
      skipped: true,
      elapsedMs,
      intentSource: label,
      ...(contract?.goal ? { goal: contract.goal } : priorCase?.goal ? { goal: priorCase.goal } : {}),
      ...(contract !== undefined ? { contract } : {}),
      audit: true,
    });
    return { skipped: true };
  }

  // 6. Print report in the same format as watch
  const { contract: resolvedContract, diff, verdict } = outcome;
  const diffStats = summarizeDiff(diff.patch);

  if (verdict.status === 'PASS') {
    out(
      formatReport({
        verdict: 'PASS',
        goal: resolvedContract.goal,
        diffStats,
        evidence: '—',
        elapsedMs,
        intentLine: label,
      }),
    );
  } else {
    const objection = verdict.objection;
    out(
      formatReport({
        verdict: `OBJECTION [${objection.class}]`,
        goal: resolvedContract.goal,
        diffStats,
        evidence: objection.evidence,
        elapsedMs,
        intentLine: label,
      }),
    );
  }

  // 7. Append history — audit:true, NO saveState, NO saveBlessedFile
  const historyRecord: Record<string, unknown> = {
    at: new Date().toISOString(),
    base,
    head,
    verdict: verdict.status,
    goal: resolvedContract.goal,
    ...(contract !== undefined ? { contract } : {}),
    elapsedMs,
    intentSource: label,
    audit: true,
  };
  if (verdict.status === 'OBJECTION') {
    const objection = verdict.objection;
    historyRecord['objectionClass'] = objection.class;
    historyRecord['evidence'] = objection.evidence;
  }
  await appendHistory(repoDir, historyRecord);

  return { verdict: verdict.status };
}

// ---------------------------------------------------------------------------
// Task 2: LLM context reconstruction helper
// ---------------------------------------------------------------------------

interface ReconstructDeps {
  loadState: typeof LoadStateFn;
  makeDistill: (agent: AgentName) => DistillFn;
  loadStandingIntent: typeof LoadStandingIntentFn;
  loadIntentSince: typeof LoadIntentSinceFn;
  commitTimeOf: typeof CommitTimeOfFn;
  commitSubjects: (repoDir: string, baseRef: string, headRef: string) => Promise<string[]>;
  workerAgent: AgentName;
}

interface ReconstructResult {
  contract: Contract | undefined;
  label: string;
}

async function reconstructContract(
  repoDir: string,
  base: string,
  head: string,
  cases: CaseRecord[],
  deps: ReconstructDeps,
): Promise<ReconstructResult> {
  const { makeDistill, loadStandingIntent, loadIntentSince, commitTimeOf, commitSubjects, loadState, workerAgent } = deps;

  // Get the commit time of head
  let commitTime: string;
  try {
    commitTime = await commitTimeOf(repoDir, head);
  } catch {
    // Cannot determine commit time — fall back to commit messages
    return { contract: undefined, label: 'audit (commit messages)' };
  }

  // The true consumed-intent boundary is the watch cursor (state.intentCursor):
  // prompts captured DURING a verification land before that case's record `at`,
  // so the case-timestamp heuristic would wrongly exclude them. Cursor first;
  // fall back to the newest case `at` older than the commit only without state.
  let prevAt: string | null = null;
  try {
    prevAt = (await loadState(repoDir))?.intentCursor ?? null;
  } catch {
    prevAt = null;
  }
  if (prevAt === null) for (const c of cases) {
    // Skip arbitration lines and records without `at`
    const raw = c as Record<string, unknown>;
    if (raw['type'] === 'arbitration') continue;
    const at = c.at;
    if (!at) continue;
    // We want entries with at < commitTime (strictly before the commit)
    if (at < commitTime) {
      if (prevAt === null || at > prevAt) {
        prevAt = at;
      }
    }
  }

  // Load intent entries since prevAt (or all if no previous case)
  let allEntries: IntentEntry[];
  try {
    allEntries = await loadIntentSince(repoDir, prevAt);
  } catch {
    allEntries = [];
  }

  // Filter to entries at or before commitTime
  const windowEntries = allEntries.filter((e) => e.at <= commitTime);
  const windowPrompts = windowEntries.map((e) => e.prompt);

  // Combined reconstruction context: the user's prompts from the commit's time
  // window PLUS the range's commit subjects (labeled so the distiller can weigh them).
  let subjects: string[] = [];
  try {
    subjects = await commitSubjects(repoDir, base, head);
  } catch {
    // range unreadable — proceed with prompts only
  }
  const prompts = [...windowPrompts, ...subjects.map((sub) => `commit: ${sub}`)];

  if (prompts.length === 0) {
    return { contract: undefined, label: 'audit (commit messages)' };
  }

  // Try distillation
  let blessed: string | null = null;
  try {
    blessed = await loadStandingIntent(repoDir);
  } catch {
    // degraded — continue without blessed
  }

  const distill = makeDistill(workerAgent);
  let tier1: Contract | null = null;
  try {
    tier1 = await distill(repoDir, { blessed, prompts });
  } catch {
    // distill failure → fallback
  }

  if (tier1 !== null) {
    const label = `audit (reconstructed intent — ${windowEntries.length} prompt(s), ${subjects.length} commit(s))`;
    return { contract: tier1, label };
  }

  // Distill returned null — fall back to commit messages
  return { contract: undefined, label: 'audit (commit messages)' };
}
