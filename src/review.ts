/**
 * src/review.ts — tribunal review: interactive catch-up session.
 *
 * HARD RULE: ReviewDeps has NO saveState, NO saveBlessedFile, NO saveBlessed.
 * Mutation is forbidden by construction — the type system enforces it because
 * ReviewDeps has no such members. Arbitration is the ONLY write path and it
 * is append-only (appendArbitration → history.jsonl). createBranch only
 * creates a git ref — it never touches .tribunal/ state files.
 */

import type { loadState as LoadStateFn } from './state.js';
import type { commitsWithCases as CommitsWithCasesFn, appendArbitration as AppendArbitrationFn } from './cases.js';
import { RULINGS } from './cases.js';
import type { AskFn } from './cli.js';

export interface ReviewDeps {
  loadState: typeof LoadStateFn;
  commitsWithCases: typeof CommitsWithCasesFn;
  appendArbitration: typeof AppendArbitrationFn;
  /** Pre-wired audit closure — re-runs audit on a sha (prints its own report). */
  runAudit: (repoDir: string, sha: string) => Promise<unknown>;
  /** git show --stat + first 100 lines summary for a commit. */
  showCommit: (repoDir: string, sha: string) => Promise<string>;
  /** git branch <name> <sha> — git errors propagate. */
  createBranch: (repoDir: string, name: string, sha: string) => Promise<void>;
  /** Reload the latest case record for a commit after re-audit. */
  reloadCase: (repoDir: string, sha: string) => Promise<import('./cases.js').CaseRecord | undefined>;
  ask: AskFn;
  out: (s: string) => void;
  // NOTE: saveState is intentionally ABSENT — review must never mutate baseline/cursor.
  // NOTE: saveBlessedFile is intentionally ABSENT — review must never mutate blessed state.
  // NOTE: saveBlessed is intentionally ABSENT — review must never mutate blessed state.
}

// ─── helpers ────────────────────────────────────────────────────────────────

function verdictLine(c: import('./cases.js').CommitWithCase): string {
  const rec = c.case;
  if (!rec) return '— unverified';
  if (rec.skippedByUser) return 's skipped';
  if (rec.error) return '✖ error';
  if (rec.verdict === 'PASS') return '✅ PASS';
  if (rec.verdict === 'OBJECTION') {
    const cls = (rec as Record<string, unknown>)['objectionClass'] as string | undefined;
    return cls ? `⚠ OBJECTION [${cls}]` : '⚠ OBJECTION';
  }
  return '— unverified';
}

function buildBlock(c: import('./cases.js').CommitWithCase): string[] {
  const lines: string[] = [];
  lines.push(`── ${c.short}  ${c.subject} ───────────────────────`);

  const vLine = verdictLine(c);
  lines.push(`verdict   : ${vLine}`);
  lines.push(`goal      : ${c.case?.goal ?? '—'}`);

  // evidence only for OBJECTION cases
  const rec = c.case as Record<string, unknown> | undefined;
  if (rec && rec['verdict'] === 'OBJECTION' && rec['evidence']) {
    lines.push(`evidence  : ${String(rec['evidence'])}`);
  }

  // spec flags
  if (c.case?.specBlessed !== undefined) {
    if (c.case.specBlessed && c.case.specFiles && c.case.specFiles.length > 0) {
      lines.push(`spec      : blessed: ${c.case.specFiles.join(', ')}`);
    } else if (!c.case.specBlessed) {
      lines.push(`spec      : changed (unblessed)`);
    }
  }

  // arbitration
  if (c.case?.arbitration) {
    const arb = c.case.arbitration;
    const note = arb.note ? ` (${arb.note})` : '';
    lines.push(`arbitrated: ${arb.ruling}${note}`);
  }

  return lines;
}

// ─── runReview ───────────────────────────────────────────────────────────────

export async function runReview(
  repoDir: string,
  sinceRef: string | null,
  deps: ReviewDeps,
): Promise<void> {
  const { loadState, commitsWithCases, appendArbitration, runAudit, showCommit, createBranch, reloadCase, ask, out } = deps;

  // 1. Resolve the commit window
  let windowRef: string | null;
  if (sinceRef !== null) {
    windowRef = sinceRef;
  } else {
    const state = await loadState(repoDir);
    windowRef = state?.baselineRef ?? null;
  }

  const DEFAULT_LIMIT = 50;
  const commits = await commitsWithCases(repoDir, windowRef);

  // Hint when the window is capped: limit default reached and no sinceRef was given
  if (commits.length === DEFAULT_LIMIT && sinceRef === null) {
    out(`(showing newest ${DEFAULT_LIMIT} — use --since to widen)`);
  }

  if (commits.length === 0) {
    out('all caught up — nothing new since the verified baseline');
    // Show last 5 as preview
    const preview = await commitsWithCases(repoDir, null, 5);
    for (const c of preview) {
      out(`  ${c.short}  ${c.subject}`);
    }
    return;
  }

  // 2. Iterate oldest → newest (reverse the newest-first array)
  const ordered = [...commits].reverse();

  let arbitratedCount = 0;
  let reauditedCount = 0;
  let reviewedCount = 0;

  outer: for (const c of ordered) {
    reviewedCount++;

    // Print mini-report block
    const blockLines = buildBlock(c);
    for (const line of blockLines) {
      out(line);
    }

    // Action prompt loop
    while (true) {
      const raw = await ask('[Enter]=next  d=diff  a=re-audit  v=arbitrate  b=branch here  q=quit > ', '');
      const action = raw.trim().toLowerCase();

      if (action === '' || action === '\n') {
        // next commit
        break;
      }

      if (action === 'q') {
        break outer;
      }

      if (action === 'd') {
        const diffOutput = await showCommit(repoDir, c.sha);
        out(diffOutput);
        continue;
      }

      if (action === 'a') {
        try {
          await runAudit(repoDir, c.sha);
          reauditedCount++;
          // Reload the case so next 'v' and block render use the fresh verdict
          const fresh = await reloadCase(repoDir, c.sha);
          if (fresh !== undefined) {
            c.case = fresh;
          }
        } catch (err: unknown) {
          out(`✖ re-audit failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        continue;
      }

      if (action === 'v') {
        const isObjection = c.case?.verdict === 'OBJECTION';
        if (!isObjection) {
          const vl = verdictLine(c);
          out(`nothing to arbitrate — verdict is ${vl}`);
          continue;
        }

        // 3-attempt ruling validation
        let ruling: string | null = null;
        for (let attempt = 0; attempt < 3; attempt++) {
          const rawRuling = await ask('ruling (real-bug|spec-gap|noise|contract-ambiguity): ', '');
          const trimmed = rawRuling.trim();
          if ((RULINGS as readonly string[]).includes(trimmed)) {
            ruling = trimmed;
            break;
          }
          if (attempt === 2) {
            throw new Error(`invalid ruling '${trimmed}' — must be one of ${RULINGS.join(', ')}`);
          }
          out(`invalid ruling '${trimmed}' — must be one of ${RULINGS.join(', ')}`);
        }

        if (ruling === null) {
          // should not reach here
          continue;
        }

        const rawNote = await ask('note (optional): ', '');
        const note = rawNote.trim() || undefined;

        await appendArbitration(repoDir, {
          head: c.sha,
          ruling: ruling as import('./cases.js').Ruling,
          note,
        });
        arbitratedCount++;
        out(`recorded: ${ruling}`);
        continue;
      }

      if (action === 'b') {
        // Validate branch name: non-empty, no spaces, up to 3 attempts
        let branchName: string | null = null;
        for (let attempt = 0; attempt < 3; attempt++) {
          const rawName = await ask('branch name: ', '');
          const trimmed = rawName.trim();
          if (trimmed.length > 0 && !trimmed.includes(' ')) {
            branchName = trimmed;
            break;
          }
          out(`invalid branch name — must be non-empty and contain no spaces`);
        }

        if (branchName === null) {
          out('skipping branch action — no valid name provided');
          continue;
        }

        try {
          await createBranch(repoDir, branchName, c.sha);
          out(`created branch ${branchName} at ${c.short} — checkout with: git checkout ${branchName}`);
        } catch (err: unknown) {
          out(`✖ branch failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        continue;
      }

      out('unknown action');
    }
  }

  out(`reviewed ${reviewedCount} commit(s) — ${arbitratedCount} arbitrated, ${reauditedCount} re-audited`);
}
