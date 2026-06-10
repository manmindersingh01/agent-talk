import type { Config } from './config.js';
import type { loadConfig as LoadConfigFn } from './config.js';
import type { State } from './state.js';
import type { loadState as LoadStateFn, saveState as SaveStateFn, currentHead as CurrentHeadFn } from './state.js';
import type { watchCommits as WatchCommitsFn } from './watcher.js';
import type { Watcher } from './watcher.js';
import type { verifyDelta as VerifyDeltaFn, VerifyDeltaOutcome } from './conductor.js';
import { summarizeDiff } from './conductor.js';
import type { AgentName } from './config.js';
import type { AgentAdapter, Contract } from './types.js';
import type { Ui } from './ui.js';
import type { loadIntentSince as LoadIntentSinceFn } from './intent.js';
import type { DistillFn } from './distill.js';
import type { loadBlessed as LoadBlessedFn } from './blessed.js';

/** Timeout for the approval-mode prompt before proceeding unconfirmed. */
export const APPROVAL_TIMEOUT_MS = 60_000;

export interface WatchDeps {
  loadConfig: typeof LoadConfigFn;
  loadState: typeof LoadStateFn;
  saveState: typeof SaveStateFn;
  currentHead: typeof CurrentHeadFn;
  watchCommits: typeof WatchCommitsFn;
  verifyDelta: typeof VerifyDeltaFn;
  makeAdversary: (name: AgentName, onOutput: (line: string) => void) => AgentAdapter;
  ui: Ui;
  /** Output writer for report lines (default: console.log). */
  out: (s: string) => void;
  /** Append a JSON record to the history file. */
  appendHistory: (repoDir: string, record: unknown) => Promise<void>;
  /** Load intent entries newer than sinceIso from the intent log. */
  loadIntentSince: typeof LoadIntentSinceFn;
  /** Ask the user a question with a timeout; resolves null on timeout. */
  askWithTimeout: (question: string, timeoutMs: number) => Promise<string | null>;
  /** Factory: given an agent name, return a DistillFn. Called once per watch session after config loads. */
  makeDistill: (agent: AgentName) => DistillFn;
  /** Load the blessed standing intent (null if absent). */
  loadBlessed: typeof LoadBlessedFn;
}

/**
 * Join prompts with '; ', capped at ~500 chars.
 */
function joinGoal(prompts: string[]): string {
  const joined = prompts.join('; ');
  return joined.length > 500 ? joined.slice(0, 500) : joined;
}

function short(sha: string): string {
  return sha.slice(0, 7);
}

function formatReport(opts: {
  verdict: string;
  goal: string;
  diffStats: string;
  evidence: string;
  elapsedMs: number;
  intentLine: string;
  openLine?: string;
}): string {
  const secs = (opts.elapsedMs / 1000).toFixed(1);
  const lines = [
    '── tribunal report ──────────────────────',
    `verdict   : ${opts.verdict}`,
    `goal      : ${opts.goal}`,
    `diff      : ${opts.diffStats}`,
    `evidence  : ${opts.evidence}`,
    `intent    : ${opts.intentLine}`,
  ];
  if (opts.openLine) {
    lines.push(`open      : ${opts.openLine}`);
  }
  lines.push(`elapsed   : ${secs}s`);
  lines.push('─────────────────────────────────────────');
  return lines.join('\n');
}

export async function startWatch(repoDir: string, deps: WatchDeps): Promise<Watcher> {
  const {
    loadConfig, loadState, saveState, currentHead, watchCommits, verifyDelta,
    makeAdversary, ui, out, appendHistory, loadIntentSince, askWithTimeout,
    makeDistill, loadBlessed,
  } = deps;

  // 1. Config check
  const config = await loadConfig(repoDir);
  if (config === null) {
    throw new Error('no .tribunal/config.json — run `tribunal init` first');
  }

  // 2. Baseline: load state or initialize from current HEAD
  let state = await loadState(repoDir);
  if (state === null) {
    const head = await currentHead(repoDir);
    state = { baselineRef: head };
    await saveState(repoDir, state);
  }

  // Build distiller once using worker's CLI (distiller input is only user-authored text,
  // so vendor choice cannot leak worker reasoning to the verifier).
  const distill = makeDistill(config.worker);

  out(`watching ${repoDir} — observer=${config.observer}, baseline=${short(state.baselineRef)}`);

  // 3. Start watching commits
  const watcher = await watchCommits(repoDir, async (head: string) => {
    // state is captured by reference; reassign on baseline advance
    const base = state!.baselineRef;
    out(`▸ commit ${short(head)} detected — verifying delta ${short(base)}..${short(head)}`);

    // --- Step 1: Load intent entries since cursor ---
    const entries = await loadIntentSince(repoDir, state!.intentCursor ?? null);

    // --- Step 2: Draft contract from intent entries ---
    let contract: Contract | null;
    let intentSource: string;
    let promptCount: number;
    let tier1 = false;
    let unresolvedCount = 0;

    if (entries.length > 0) {
      promptCount = entries.length;
      const prompts = entries.map((e) => e.prompt);
      // A broken blessed file must degrade the gate, never abort it.
      let blessed: string | null = null;
      try {
        blessed = await loadBlessed(repoDir);
      } catch {
        out('⚠ could not read blessed intent — distilling without it');
      }
      const tier1Contract = await distill(repoDir, { blessed, prompts });
      if (tier1Contract !== null) {
        contract = tier1Contract;
        intentSource = 'user-prompts (distilled)';
        tier1 = true;
        unresolvedCount = tier1Contract.unresolved?.length ?? 0;
      } else {
        // Graceful fallback: raw-join
        const goal = joinGoal(prompts);
        contract = { goal, acceptanceCriteria: prompts };
        intentSource = 'user-prompts (raw fallback)';
      }
    } else {
      contract = null; // verifyDelta will fall back to commit subjects
      intentSource = 'commit-messages (fallback)';
      promptCount = 0;
    }

    // --- Step 3: Approval gate (only in approval mode) ---
    let intentConfirmed = true;
    if (config.mode === 'approval') {
      let question: string;
      if (contract) {
        const lines: string[] = [
          `verify ${short(base)}..${short(head)} against:`,
          `  goal: ${contract.goal}`,
          `  criteria:`,
        ];
        (contract.acceptanceCriteria ?? []).forEach((c, i) => {
          lines.push(`    ${i + 1}. ${c}`);
        });
        const assumptions = contract.assumptions ?? [];
        if (assumptions.length > 0) {
          lines.push(`  assumptions: ${assumptions.join('; ')}`);
        }
        const unresolved = contract.unresolved ?? [];
        if (unresolved.length > 0) {
          lines.push(`  unresolved: ${unresolved.join('; ')}`);
        }
        lines.push(`  Enter=accept · type the correct intent · s=skip this gate > `);
        question = lines.join('\n');
      } else {
        question = `verify ${short(base)}..${short(head)} against: "(commit messages)"\n  Enter=accept · type the correct intent · s=skip this gate > `;
      }
      const answer = await askWithTimeout(question, APPROVAL_TIMEOUT_MS);

      if (answer === null) {
        // Timeout — proceed unconfirmed
        intentConfirmed = false;
        out(`▸ approval prompt timed out — proceeding unconfirmed`);
      } else if (answer.trim() === '') {
        // Empty = accept
        intentConfirmed = true;
      } else if (answer.trim().toLowerCase() === 's') {
        // Skip this gate entirely
        out(`▸ gate skipped by user — baseline and intent cursor unchanged`);
        await appendHistory(repoDir, {
          at: new Date().toISOString(),
          base,
          head,
          skippedByUser: true,
          intentSource,
          promptCount,
          intentConfirmed: false,
        });
        return;
      } else {
        // User provided replacement intent. promptCount stays = entries consumed
        // (the cursor advances past them on PASS), so the report stays truthful.
        // The distilled draft (if any) is discarded — history must NOT claim a
        // tier1 gate for a verifier that judged the raw override instead.
        const overrideGoal = answer.trim();
        contract = { goal: overrideGoal, acceptanceCriteria: [overrideGoal] };
        intentSource = 'user-override';
        tier1 = false;
        unresolvedCount = 0;
        intentConfirmed = true;
      }
    }

    // --- Step 4: Verify ---
    const startedAt = Date.now();
    let outcome: VerifyDeltaOutcome;

    try {
      outcome = await verifyDelta({
        repoDir,
        baseRef: base,
        headRef: head,
        adversary: makeAdversary(config.observer, (line) => ui.agentLine(config.observer, line)),
        onEvent: (e) => ui.phase(e),
        contract: contract ?? undefined,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      out(`✖ verification failed: ${message}`);
      await appendHistory(repoDir, {
        at: new Date().toISOString(),
        base,
        head,
        error: message,
        intentSource,
        promptCount,
        intentConfirmed,
      });
      return; // handler must not rethrow — watcher keeps running
    }

    const elapsedMs = Date.now() - startedAt;

    // Build intent line for report
    const intentSuffix = !intentConfirmed ? ' [unconfirmed]' : '';
    const intentLine = promptCount > 0
      ? `${intentSource} (${promptCount} prompts)${intentSuffix}`
      : `${intentSource}${intentSuffix}`;

    // --- Step 5: Advance state on success ---
    if (outcome.skipped) {
      out(`▸ empty delta — nothing to verify`);
      // Advance baseline: empty delta is trivially verified
      // Cursor: no entries consumed on empty-delta (entries were loaded but verifyDelta skipped)
      // Spec says advance cursor when entries were consumed; on skipped delta we still consumed them
      // (they were read, base..head is trivially clean). Advance if we had entries.
      const newState = {
        baselineRef: head,
        ...(entries.length > 0 && { intentCursor: entries[entries.length - 1].at }),
        ...(state!.intentCursor !== undefined && entries.length === 0 && { intentCursor: state!.intentCursor }),
      };
      state = newState;
      await saveState(repoDir, state);
      return;
    }

    const { contract: resolvedContract, diff, verdict } = outcome;
    const diffStats = summarizeDiff(diff.patch);

    // Build open (unresolved) line for report — use the drafted contract's unresolved items
    // (the verifier's resolved contract may not carry them back; these are surfaced for the human).
    const draftedUnresolved = contract?.unresolved ?? [];
    const openLine = draftedUnresolved.length > 0 ? draftedUnresolved.join('; ') : undefined;

    if (verdict.status === 'PASS') {
      out(
        formatReport({
          verdict: 'PASS',
          goal: resolvedContract.goal,
          diffStats,
          evidence: '—',
          elapsedMs,
          intentLine,
          openLine,
        }),
      );

      // Advance baseline + cursor on PASS
      // Cursor advances when entries were consumed (user-prompts path) OR when
      // user-override (they superseded loaded entries — advance past all of them).
      const newestConsumedAt = entries.length > 0 ? entries[entries.length - 1].at : undefined;
      const newState: { baselineRef: string; intentCursor?: string } = { baselineRef: head };
      if (newestConsumedAt !== undefined) {
        newState.intentCursor = newestConsumedAt;
      } else if (state!.intentCursor !== undefined) {
        newState.intentCursor = state!.intentCursor;
      }
      state = newState;
      await saveState(repoDir, state);
      out(`▸ baseline advanced to ${short(head)}`);
      await appendHistory(repoDir, {
        at: new Date().toISOString(),
        base,
        head,
        verdict: 'PASS',
        goal: resolvedContract.goal,
        elapsedMs,
        intentSource,
        promptCount,
        intentConfirmed,
        tier1,
        unresolvedCount,
      });
    } else {
      const objection = verdict.objection;
      out(
        formatReport({
          verdict: `OBJECTION [${objection.class}]`,
          goal: resolvedContract.goal,
          diffStats,
          evidence: objection.evidence,
          elapsedMs,
          intentLine,
          openLine,
        }),
      );
      out(`▸ baseline stays at ${short(base)} — objection must be resolved`);
      await appendHistory(repoDir, {
        at: new Date().toISOString(),
        base,
        head,
        verdict: 'OBJECTION',
        objectionClass: objection.class,
        evidence: objection.evidence,
        goal: resolvedContract.goal,
        elapsedMs,
        intentSource,
        promptCount,
        intentConfirmed,
        tier1,
        unresolvedCount,
      });
    }
  }, {
    // Surface poll failures (repo gone, git broken) and any throw that escapes the
    // handler (e.g. saveState/appendHistory after a verdict) — never spin silently.
    onError: (err) => {
      const message = err instanceof Error ? err.message : String(err);
      out(`✖ watch error: ${message}`);
    },
  });

  return watcher;
}
