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
import type { resolveRef as ResolveRefFn } from './worktree.js';
import { short, formatReport } from './report.js';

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
 * Contract reuse:
 *   - If history has a prior case for head with a goal → use that goal as contract
 *     (label: 're-audit (original intent)').
 *   - No case / no goal → pass undefined contract so verifyDelta falls back to
 *     commit subjects (label: 're-audit (commit messages)').
 */
export async function runAudit(
  repoDir: string,
  commitish: string,
  deps: AuditDeps,
): Promise<AuditResult> {
  const { loadConfig, loadCases, verifyDelta, makeAdversary, ui, out, appendHistory, resolveRef } = deps;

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

  if (priorCase?.goal) {
    contract = {
      goal: priorCase.goal,
      acceptanceCriteria: [priorCase.goal],
    };
    label = 're-audit (original intent)';
  } else {
    contract = undefined;
    label = 're-audit (commit messages)';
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
      ...(priorCase?.goal ? { goal: priorCase.goal } : {}),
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
    ...(priorCase?.goal ? { goal: priorCase.goal } : {}),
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
