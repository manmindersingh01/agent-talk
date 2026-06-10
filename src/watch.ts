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
import type { saveBlessedFile as SaveBlessedFileFn, loadStandingIntent as LoadStandingIntentFn } from './blessed.js';
import type { changedFiles as ChangedFilesFn, fileAtRef as FileAtRefFn } from './worktree.js';
import { matchSpecFiles, isSpecFile, looksDocLike } from './specmatch.js';
import { short, formatReport } from './report.js';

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
  /** Load the combined standing intent (legacy + all per-file blessed). */
  loadStandingIntent: typeof LoadStandingIntentFn;
  /** Return list of files changed between two refs (git diff --name-only). */
  changedFiles: typeof ChangedFilesFn;
  /** Return file content at a given ref, or null if absent. */
  fileAtRef: typeof FileAtRefFn;
  /** Save content as a per-file blessed standing intent. */
  saveBlessedFile: typeof SaveBlessedFileFn;
}

/**
 * Join prompts with '; ', capped at ~500 chars.
 */
function joinGoal(prompts: string[]): string {
  const joined = prompts.join('; ');
  return joined.length > 500 ? joined.slice(0, 500) : joined;
}

/**
 * Clip a single criterion string to 500 chars.
 * Used on the raw-fallback path so a distill outage cannot dump pasted logs
 * wholesale into persisted history.
 */
function clipCriterion(s: string): string {
  return s.length > 500 ? s.slice(0, 500) : s;
}


export async function startWatch(repoDir: string, deps: WatchDeps): Promise<Watcher> {
  const {
    loadConfig, loadState, saveState, currentHead, watchCommits, verifyDelta,
    makeAdversary, ui, out, appendHistory, loadIntentSince, askWithTimeout,
    makeDistill, loadStandingIntent, changedFiles, fileAtRef, saveBlessedFile,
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

    // --- Step 1b: Detect spec change for this gate ---
    // Errors are non-fatal: skip spec lifecycle for this gate only.
    let specChanged = false;
    let specFiles: string[] = [];
    let changed: string[] = [];
    try {
      changed = await changedFiles(repoDir, base, head);
      specFiles = matchSpecFiles(config.specPatterns, changed);
      specChanged = specFiles.length > 0;
    } catch {
      out('⚠ could not list changed files — spec lifecycle skipped this gate');
    }

    // Stray heuristic: doc-like files changed outside configured spec patterns.
    // Computed alongside spec detection — NOT inside the bless guardrail.
    const stray = changed.filter((f) => !isSpecFile(config.specPatterns, f) && looksDocLike(f));
    if (stray.length > 0) {
      out(`▸ doc-like file(s) changed outside spec locations — not tracked: ${stray.join(', ')}`);
    }

    // --- Step 2: Draft contract from intent entries ---
    let contract: Contract | null;
    let intentSource: string;
    let promptCount: number;
    let tier1 = false;
    let unresolvedCount = 0;

    if (entries.length > 0) {
      promptCount = entries.length;
      const prompts = entries.map((e) => e.prompt);
      // A broken blessed store must degrade the gate, never abort it.
      let blessed: string | null = null;
      try {
        blessed = await loadStandingIntent(repoDir);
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
        // Clip each criterion to 500 chars so a distill outage cannot dump
        // pasted logs wholesale into persisted history.
        const goal = joinGoal(prompts);
        contract = { goal, acceptanceCriteria: prompts.map(clipCriterion) };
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
        if (specChanged) {
          lines.push(`  note: this commit updates spec file(s): ${specFiles.join(', ')} — blessed on PASS`);
        }
        lines.push(`  Enter=accept · type the correct intent · s=skip this gate > `);
        question = lines.join('\n');
      } else {
        const noContractLines = [`verify ${short(base)}..${short(head)} against: "(commit messages)"`];
        if (specChanged) {
          // Fallback contract is not user-authored — the guardrail will refuse to
          // bless. Tell the truth, and how to fix it, at the decision point.
          noContractLines.push(`  note: this commit updates spec file(s): ${specFiles.join(', ')} — it will NOT be blessed (no captured user intent); type the intent to bless it`);
        }
        noContractLines.push(`  Enter=accept · type the correct intent · s=skip this gate > `);
        question = noContractLines.join('\n');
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
        // Skip this gate entirely — no contract to record (gate not run)
        out(`▸ gate skipped by user — baseline and intent cursor unchanged`);
        await appendHistory(repoDir, {
          at: new Date().toISOString(),
          base,
          head,
          skippedByUser: true,
          intentSource,
          promptCount,
          intentConfirmed: false,
          specChanged,
          specBlessed: false,
          specFiles,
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

    // Guardrail: only user-authored intent justifies auto-blessing a spec update.
    // This is computed AFTER the approval branch so user-override is captured correctly.
    const userAuthoredIntent = intentSource === 'user-prompts (distilled)'
      || intentSource === 'user-prompts (raw fallback)'
      || intentSource === 'user-override';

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
        specChanged,
        specBlessed: false,
        specFiles,
        // Persist the drafted contract (may be null for commit-message fallback path)
        ...(contract !== null ? { contract } : {}),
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

      // Spec lifecycle: bless each changed spec file on PASS iff user-authored intent confirmed it.
      let specBlessed = false;
      if (specChanged && userAuthoredIntent) {
        const blessed: string[] = [];
        for (const f of specFiles) {
          try {
            const content = await fileAtRef(repoDir, head, f);
            if (content !== null && content.trim() !== '') {
              await saveBlessedFile(repoDir, f, content, f);
              blessed.push(f);
            } else {
              out(`▸ ${f} changed but absent/empty at HEAD — not blessed`);
            }
          } catch {
            out(`⚠ failed to bless ${f} — gate outcome unaffected`);
          }
        }
        if (blessed.length > 0) {
          specBlessed = true;
          out(`▸ blessed standing intent: ${blessed.join(', ')}`);
        }
      } else if (specChanged) {
        // Spec changed but no user-authored intent to anchor the bless — flag it.
        out(`⚠ spec file(s) changed but NOT blessed — no captured user intent to verify it against: ${specFiles.join(', ')}`);
      }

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
        specChanged,
        specBlessed,
        specFiles,
        // Persist the contract given to the verifier (undefined when commit-message fallback)
        ...(contract !== null ? { contract } : {}),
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
      if (specChanged) {
        out(`▸ spec file(s) changed but unblessed (objection): ${specFiles.join(', ')}`);
      }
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
        specChanged,
        specBlessed: false,
        specFiles,
        // Persist the contract given to the verifier (undefined when commit-message fallback)
        ...(contract !== null ? { contract } : {}),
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
