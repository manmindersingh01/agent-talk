import type { Config } from './config.js';
import type { loadConfig as LoadConfigFn } from './config.js';
import type { State } from './state.js';
import type { loadState as LoadStateFn, saveState as SaveStateFn, currentHead as CurrentHeadFn } from './state.js';
import type { watchCommits as WatchCommitsFn } from './watcher.js';
import type { Watcher } from './watcher.js';
import type { verifyDelta as VerifyDeltaFn, VerifyDeltaOutcome } from './conductor.js';
import { summarizeDiff } from './conductor.js';
import type { AgentName } from './config.js';
import type { AgentAdapter } from './types.js';
import type { Ui } from './ui.js';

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
}): string {
  const secs = (opts.elapsedMs / 1000).toFixed(1);
  return [
    '── tribunal report ──────────────────────',
    `verdict   : ${opts.verdict}`,
    `goal      : ${opts.goal}`,
    `diff      : ${opts.diffStats}`,
    `evidence  : ${opts.evidence}`,
    `elapsed   : ${secs}s`,
    '─────────────────────────────────────────',
  ].join('\n');
}

export async function startWatch(repoDir: string, deps: WatchDeps): Promise<Watcher> {
  const { loadConfig, loadState, saveState, currentHead, watchCommits, verifyDelta, makeAdversary, ui, out, appendHistory } = deps;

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

  out(`watching ${repoDir} — observer=${config.observer}, baseline=${short(state.baselineRef)}`);

  // 3. Start watching commits
  const watcher = await watchCommits(repoDir, async (head: string) => {
    // state is captured by reference; reassign on baseline advance
    const base = state!.baselineRef;
    out(`▸ commit ${short(head)} detected — verifying delta ${short(base)}..${short(head)}`);

    const startedAt = Date.now();
    let outcome: VerifyDeltaOutcome;

    try {
      outcome = await verifyDelta({
        repoDir,
        baseRef: base,
        headRef: head,
        adversary: makeAdversary(config.observer, (line) => ui.agentLine(config.observer, line)),
        onEvent: (e) => ui.phase(e),
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      out(`✖ verification failed: ${message}`);
      await appendHistory(repoDir, {
        at: new Date().toISOString(),
        base,
        head,
        error: message,
      });
      return; // handler must not rethrow — watcher keeps running
    }

    const elapsedMs = Date.now() - startedAt;

    if (outcome.skipped) {
      out(`▸ empty delta — nothing to verify`);
      // Advance baseline: empty delta is trivially verified
      state = { baselineRef: head };
      await saveState(repoDir, state);
      return;
    }

    const { contract, diff, verdict } = outcome;
    const diffStats = summarizeDiff(diff.patch);

    if (verdict.status === 'PASS') {
      out(
        formatReport({
          verdict: 'PASS',
          goal: contract.goal,
          diffStats,
          evidence: '—',
          elapsedMs,
        }),
      );
      // Advance baseline on PASS
      state = { baselineRef: head };
      await saveState(repoDir, state);
      out(`▸ baseline advanced to ${short(head)}`);
      await appendHistory(repoDir, {
        at: new Date().toISOString(),
        base,
        head,
        verdict: 'PASS',
        goal: contract.goal,
        elapsedMs,
      });
    } else {
      const objection = verdict.objection;
      out(
        formatReport({
          verdict: `OBJECTION [${objection.class}]`,
          goal: contract.goal,
          diffStats,
          evidence: objection.evidence,
          elapsedMs,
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
        goal: contract.goal,
        elapsedMs,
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
