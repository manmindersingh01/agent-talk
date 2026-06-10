import { Command, Option } from 'commander';
import { createInterface } from 'node:readline/promises';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { execa } from 'execa';
import { run as defaultRun } from './conductor.js';
import type { RunOptions, RunOutcome } from './conductor.js';
import { ClaudeAdapter, DEFAULT_AGENT_TIMEOUT_MS } from './adapters/claude.js';
import { CodexAdapter } from './adapters/codex.js';
import { makeConsoleUi } from './ui.js';
import type { AgentAdapter } from './types.js';
import {
  AgentNameSchema,
  ModeSchema,
  type AgentName,
  type Mode,
  configPath,
  saveConfig,
  ensureTribunalIgnored,
  loadConfig,
} from './config.js';
import { ensureAgentInstructions, ensurePromptHook } from './onboard.js';
import { trackedFiles, changedFiles, fileAtRef, resolveRef, showCommitSummary, createBranch, commitTimeOf, commitSubjects, dirtyPaths, commitPaths } from './worktree.js';
import { matchSpecFiles, DEFAULT_SPEC_PATTERNS } from './specmatch.js';
import { saveBlessedFile, loadStandingIntent, saveBlessed } from './blessed.js';
import { loadState, saveState, currentHead } from './state.js';
import { watchCommits } from './watcher.js';
import { verifyDelta } from './conductor.js';
import { appendHistoryLine } from './history.js';
import { startWatch } from './watch.js';
import type { WatchDeps } from './watch.js';
import { runAudit } from './audit.js';
import type { AuditDeps } from './audit.js';
import { launchChat, makeRealChatDeps, shq } from './chat.js';
import type { ChatDeps } from './chat.js';
import { appendIntent, loadIntentSince } from './intent.js';
import { APPROVAL_TIMEOUT_MS } from './watch.js';
import { makeDistiller } from './distill.js';
import { commitsWithCases, loadCases, appendArbitration, latestCaseByHead } from './cases.js';
import { countCommits } from './worktree.js';
import { runReview } from './review.js';
import type { ReviewDeps } from './review.js';
import { runPush, realPushGit } from './push.js';
import type { PushDeps } from './push.js';
import { runShip } from './ship.js';
import type { ShipDeps } from './ship.js';

export type RunFn = (opts: RunOptions) => Promise<RunOutcome>;
export type StartWatchFn = typeof startWatch;
export type LaunchChatFn = (repoDir: string, tribunalBin: string, deps: ChatDeps) => Promise<void>;
export type RunAuditFn = typeof runAudit;
export type RunReviewFn = typeof runReview;
export type RunPushFn = typeof runPush;
export type RunShipFn = typeof runShip;

/**
 * Injectable stdin reader for the capture-intent hook command.
 * Tests inject a fake; default impl reads process.stdin to end.
 */
export type ReadStdinFn = () => Promise<string>;

/**
 * Injectable asker for interactive prompts — tests inject a fake; default uses stdin/stdout.
 * Convention: the asker returns the raw user input ('' on plain Enter); defaultValue is display-only,
 * applied by the caller.
 */
export type AskFn = (question: string, defaultValue: string) => Promise<string>;

/**
 * Agent factories. Each key maps to a factory that accepts an onOutput sink and
 * returns a fully-constructed adapter. The display name ('claude'/'codex') is
 * captured in the closure so the CLI can wire UI line-streaming per agent.
 */
const AGENTS: Record<string, (onOutput: (line: string) => void) => AgentAdapter> = {
  claude: (onOutput) => new ClaudeAdapter(undefined, onOutput),
  codex: (onOutput) => new CodexAdapter(undefined, onOutput),
};

function makeDefaultAsk(): AskFn {
  return async (question: string, defaultValue: string): Promise<string> => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      return await rl.question(question);
    } finally {
      rl.close();
    }
  };
}

function makeDefaultReadStdin(): ReadStdinFn {
  return async (): Promise<string> => {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks).toString('utf8');
  };
}

/**
 * Default askWithTimeout for the watch command: readline question raced against a timer.
 * On timeout, closes the readline interface so the dangling question doesn't eat a keystroke.
 * Handles the Node.js behavior where rl.question rejects when rl is closed mid-question.
 */
function makeDefaultAskWithTimeout(): (question: string, timeoutMs: number) => Promise<string | null> {
  return (question: string, timeoutMs: number): Promise<string | null> => {
    return new Promise<string | null>((resolve) => {
      const rl = createInterface({ input: process.stdin, output: process.stdout });

      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;

      const settle = (value: string | null) => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        try { rl.close(); } catch { /* ignore */ }
        resolve(value);
      };

      rl.question(question).then(
        (answer) => settle(answer),
        () => settle(null), // rl closed mid-question (timeout path)
      );

      timer = setTimeout(() => settle(null), timeoutMs);
    });
  };
}

async function promptAgent(
  role: string,
  defaultValue: AgentName,
  ask: AskFn,
): Promise<AgentName> {
  const choices = ['claude', 'codex'];
  const prompt = `${role} (${choices.join('|')}) [${defaultValue}]: `;
  for (let attempt = 0; attempt < 3; attempt++) {
    const raw = await ask(prompt, defaultValue);
    const answer = raw.trim() === '' ? defaultValue : raw.trim();
    const result = AgentNameSchema.safeParse(answer);
    if (result.success) return result.data;
    // Last attempt — throw
    if (attempt === 2) {
      throw new Error(`invalid choice '${answer}' for ${role} — must be one of ${choices.join(', ')}`);
    }
    console.log(`  invalid choice '${answer}' — please enter ${choices.join(' or ')}`);
  }
  // unreachable but TypeScript needs it
  throw new Error('unreachable');
}

async function promptMode(
  defaultValue: Mode,
  ask: AskFn,
): Promise<Mode> {
  const choices = ['approval', 'auto'];
  const prompt = `mode (${choices.join('|')}) [${defaultValue}]: `;
  for (let attempt = 0; attempt < 3; attempt++) {
    const raw = await ask(prompt, defaultValue);
    const answer = raw.trim() === '' ? defaultValue : raw.trim();
    const result = ModeSchema.safeParse(answer);
    if (result.success) return result.data;
    if (attempt === 2) {
      throw new Error(`invalid choice '${answer}' for mode — must be one of ${choices.join(', ')}`);
    }
    console.log(`  invalid choice '${answer}' — please enter ${choices.join(' or ')}`);
  }
  throw new Error('unreachable');
}

export function makeProgram(
  runImpl: RunFn = defaultRun,
  ask: AskFn = makeDefaultAsk(),
  startWatchImpl: StartWatchFn = startWatch,
  launchChatImpl: LaunchChatFn = launchChat,
  readStdin: ReadStdinFn = makeDefaultReadStdin(),
  runAuditImpl: RunAuditFn = runAudit,
  runReviewImpl: RunReviewFn = runReview,
  runPushImpl: RunPushFn = runPush,
  runShipImpl: RunShipFn = runShip,
): Command {
  const program = new Command();
  program
    .name('tribunal')
    .description('Local cross-vendor adversarial verification gate')
    .exitOverride(); // throw instead of process.exit, so tests can drive it

  program
    .command('run')
    .description('Implement an instruction with the primary agent, then verify it with a different-vendor adversary')
    .argument('<instruction>', 'the task to implement and verify')
    .option('--repo <dir>', 'target repo directory', process.cwd())
    .addOption(new Option('--primary <agent>', 'agent that implements the task').choices(Object.keys(AGENTS)).default('claude'))
    .addOption(new Option('--adversary <agent>', 'agent that verifies the diff').choices(Object.keys(AGENTS)).default('codex'))
    .action(async (instruction: string, options: { repo: string; primary: string; adversary: string }) => {
      if (options.primary === options.adversary) {
        // Spec §12 preview: same vendor on both sides = zero independence. The full
        // model-family diversity guard (resolved provider/model lineage) is a later sub-plan.
        console.warn('⚠️  primary and adversary are the same vendor — independence is zero; this gate is weak');
      }

      const ui = makeConsoleUi();
      const outcome = await runImpl({
        repoDir: options.repo,
        instruction: { text: instruction },
        primary: AGENTS[options.primary]((line) => ui.agentLine(options.primary, line)),
        adversary: AGENTS[options.adversary]((line) => ui.agentLine(options.adversary, line)),
        onEvent: (e) => ui.phase(e),
      });
      if (outcome.verdict.status === 'PASS') {
        console.log('✅ VERIFIED — ready to review');
      } else {
        const o = outcome.verdict.objection;
        console.log(`⚠️  OBJECTION [${o.class}]: ${o.evidence}`);
      }
    });

  program
    .command('init')
    .description('Initialise .tribunal/config.json in the target repo with worker/observer profiles')
    .option('--repo <dir>', 'target repo directory', process.cwd())
    .addOption(new Option('--worker <agent>', 'agent that implements changes').choices(['claude', 'codex']))
    .addOption(new Option('--observer <agent>', 'agent that verifies changes').choices(['claude', 'codex']))
    .addOption(new Option('--mode <mode>', 'autonomy mode').choices(['approval', 'auto']))
    .option('--bless-spec', 'bless existing spec files as standing intent without prompting')
    .option('--no-bless-spec', 'skip blessing existing spec files without prompting')
    .option('--spec-patterns <patterns>', 'comma-separated glob patterns for spec/plan files')
    .option('--commit-onboarding', 'commit onboarding files after init (default: ask)')
    .option('--no-commit-onboarding', 'skip committing onboarding files after init')
    .action(async (options: { repo: string; worker?: string; observer?: string; mode?: string; blessSpec?: boolean; specPatterns?: string; commitOnboarding?: boolean }) => {
      const repoDir = options.repo;

      // Resolve worker: flag → prompt
      const worker: AgentName = options.worker
        ? AgentNameSchema.parse(options.worker)
        : await promptAgent('worker', 'claude', ask);

      // Resolve observer: flag → prompt
      const observer: AgentName = options.observer
        ? AgentNameSchema.parse(options.observer)
        : await promptAgent('observer', 'codex', ask);

      // Resolve mode: flag → prompt
      const mode: Mode = options.mode
        ? ModeSchema.parse(options.mode)
        : await promptMode('approval', ask);

      // Resolve spec patterns: flag → defaults
      const parsedPatterns = options.specPatterns
        ? options.specPatterns.split(',').map((p) => p.trim()).filter((p) => p.length > 0)
        : DEFAULT_SPEC_PATTERNS;
      // Guard: '--spec-patterns ,' would persist an empty array that bricks `watch`
      // at config-load time with an opaque schema error.
      if (parsedPatterns.length === 0) {
        throw new Error('--spec-patterns produced no patterns — provide at least one glob (e.g. "specs/**/*.md")');
      }
      const specPatterns: string[] = parsedPatterns;

      // Independence check
      if (worker !== observer) {
        console.log(`✅ worker=${worker} observer=${observer} — independent vendors`);
      } else {
        console.warn(`⚠️  worker and observer are the same vendor — independence is zero; this gate is weak`);
      }

      await saveConfig(repoDir, { worker, observer, mode, specPatterns });

      const modified = await ensureTribunalIgnored(repoDir);
      if (modified) {
        console.log('added .tribunal/ to .gitignore');
      }

      const instructionsChanged = await ensureAgentInstructions(repoDir, specPatterns);
      if (instructionsChanged) {
        console.log('added tribunal block to CLAUDE.md + AGENTS.md');
      }

      // tribunalBin: derive from the currently-running process (same as chat command)
      const tribunalBin = `${shq(process.execPath)} ${shq(process.argv[1] ?? '')}`;
      const hookResult = await ensurePromptHook(repoDir, tribunalBin);
      if (hookResult === 'added') {
        console.log('registered prompt-capture hook in .claude/settings.json');
      } else if (hookResult === 'unreadable') {
        const command = `${tribunalBin} capture-intent --repo ${shq(repoDir)}`;
        console.warn(
          `⚠️  .claude/settings.json contains invalid JSON — could not register the prompt-capture hook automatically.\n` +
          `   Add it manually: ${command}`,
        );
      }

      console.log(`config saved to ${configPath(repoDir)}`);

      // Spec-blessing onboarding: discover tracked spec files, bless if not yet blessed
      const tracked = await trackedFiles(repoDir);
      const found = matchSpecFiles(specPatterns, tracked);

      // Filter to files that exist on disk and are non-empty
      const foundWithContent: Array<{ relPath: string; content: string }> = [];
      for (const relPath of found) {
        try {
          const raw = await fs.readFile(path.join(repoDir, relPath), 'utf8');
          if (raw.trim().length > 0) {
            foundWithContent.push({ relPath, content: raw.trim() });
          }
        } catch (cause: unknown) {
          if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause;
          // file deleted after commit — skip
        }
      }

      // Only offer blessing if there are files AND no standing intent yet
      const standingIntent = await loadStandingIntent(repoDir);
      if (foundWithContent.length > 0 && standingIntent === null) {
        let shouldBless: boolean;
        if (options.blessSpec === true) {
          shouldBless = true;
        } else if (options.blessSpec === false) {
          shouldBless = false;
        } else {
          // Print the discovered paths then ask
          for (const { relPath } of foundWithContent) {
            console.log(`  - ${relPath}`);
          }
          const answer = await ask(
            `bless these ${foundWithContent.length} existing spec files as standing intent? (y/n) [y]: `,
            'y',
          );
          shouldBless = answer === '' || answer.toLowerCase() === 'y';
        }

        if (shouldBless) {
          for (const { relPath, content } of foundWithContent) {
            await saveBlessedFile(repoDir, relPath, content, relPath);
          }
          console.log(`blessed ${foundWithContent.length} spec file(s) as standing intent`);
        } else {
          console.log(`skipped blessing ${foundWithContent.length} spec file(s)`);
        }
      }

      // Auto-commit onboarding files
      const onboardingCandidates = ['CLAUDE.md', 'AGENTS.md', '.claude/settings.json', '.gitignore'];
      try {
        // Check if repo has a HEAD (i.e. at least one commit)
        await resolveRef(repoDir, 'HEAD');

        // Which of the candidates are dirty (untracked or modified)?
        const dirty = await dirtyPaths(repoDir, onboardingCandidates);

        if (dirty.length > 0) {
          let shouldCommit: boolean;
          if (options.commitOnboarding === true) {
            shouldCommit = true;
          } else if (options.commitOnboarding === false) {
            shouldCommit = false;
          } else {
            const answer = await ask(
              `commit tribunal onboarding files (${dirty.join(', ')})? (y/n) [y]: `,
              'y',
            );
            shouldCommit = answer === '' || answer.toLowerCase() === 'y';
          }

          if (shouldCommit) {
            try {
              const sha = await commitPaths(
                repoDir,
                dirty,
                'chore: add tribunal verification gate',
              );
              console.log(`committed onboarding files (${sha}) — they won't pollute your first gated diff`);
            } catch (commitErr: unknown) {
              console.warn(
                `⚠️  could not commit onboarding files: ${commitErr instanceof Error ? commitErr.message : String(commitErr)}`,
              );
            }
          }
        }
      } catch {
        // No HEAD (fresh repo with no commits) — skip commit, note to user
        console.log('note: commit these onboarding files manually after your first commit');
      }
    });

  program
    .command('watch')
    .description('Watch for new commits and verify each delta with the configured observer')
    .option('--repo <dir>', 'target repo directory', process.cwd())
    .action(async (options: { repo: string }) => {
      const repoDir = options.repo;
      const ui = makeConsoleUi();

      const deps: WatchDeps = {
        loadConfig,
        loadState,
        saveState,
        currentHead,
        watchCommits,
        verifyDelta,
        makeAdversary: (name, onOutput) => {
          const factory = AGENTS[name];
          if (!factory) throw new Error(`unknown agent: ${name}`);
          return factory(onOutput);
        },
        ui,
        out: (s: string) => console.log(s),
        appendHistory: appendHistoryLine,
        loadIntentSince,
        askWithTimeout: makeDefaultAskWithTimeout(),
        // Distiller input is only user-authored text — vendor choice cannot leak worker
        // reasoning to the verifier. Worker's CLI is guaranteed installed.
        makeDistill: (agent) => makeDistiller(agent),
        loadStandingIntent,
        changedFiles,
        fileAtRef,
        saveBlessedFile,
      };

      const watcher = await startWatchImpl(repoDir, deps);

      // The watcher's poll timer is unref'd and a pending promise does NOT hold
      // node's event loop open — only live handles do. This ref'd interval is
      // what actually keeps the daemon alive until Ctrl-C.
      const keepAlive = setInterval(() => { /* heartbeat */ }, 60_000);

      // Clean exit on Ctrl-C
      process.once('SIGINT', () => {
        watcher.stop();
        clearInterval(keepAlive);
        process.exit(0);
      });

      await new Promise<never>(() => { /* never resolves */ });
    });

  program
    .command('chat')
    .description('Launch a tmux split: worker agent pane (left) + tribunal watch pane (right)')
    .option('--repo <dir>', 'target repo directory', process.cwd())
    .action(async (options: { repo: string }) => {
      const repoDir = options.repo;
      // tribunalBin: derive from the currently-running process so this works for
      // both `node dist/bin.js` (production) and `tsx src/bin.ts` (dev).
      // Each word is shell-quoted individually — launchChat embeds the string
      // verbatim in a tmux command that a shell will parse.
      const tribunalBin = `${shq(process.execPath)} ${shq(process.argv[1] ?? '')}`;
      await launchChatImpl(repoDir, tribunalBin, makeRealChatDeps());
    });

  // Hidden command: invoked by the Claude Code UserPromptSubmit hook.
  // Reads hook JSON from stdin, extracts the user's prompt, and appends it to
  // .tribunal/intent.jsonl. FAILURE-PROOF: any error whatsoever (unreadable stdin,
  // invalid JSON, missing/empty prompt, fs error) → return silently without writing.
  // A hook that throws/exits non-zero can disrupt the user's chat session.
  program
    .command('capture-intent', { hidden: true })
    .option('--repo <dir>', 'target repo directory', process.cwd())
    .action(async (options: { repo: string }) => {
      try {
        const raw = await readStdin();
        let payload: unknown;
        try {
          payload = JSON.parse(raw);
        } catch {
          return;
        }
        if (typeof payload !== 'object' || payload === null) return;
        const prompt = (payload as Record<string, unknown>)['prompt'];
        if (typeof prompt !== 'string') return;
        const trimmed = prompt.trim();
        if (trimmed === '') return;
        await appendIntent(options.repo, { at: new Date().toISOString(), prompt: trimmed });
      } catch {
        // swallow all errors silently — hooks must never break the user's session
      }
    });

  program
    .command('approve')
    .description('Bless a spec or summary file as standing intent')
    .argument('<file>', 'path to the file to bless')
    .option('--repo <dir>', 'target repo directory', process.cwd())
    .action(async (file: string, options: { repo: string }) => {
      const repoDir = options.repo;
      const resolvedPath = path.resolve(repoDir, file);

      // Read the file
      let content: string;
      try {
        content = await fs.readFile(resolvedPath, 'utf8');
      } catch (cause: unknown) {
        const error = cause as NodeJS.ErrnoException;
        if (error.code === 'ENOENT') {
          throw new Error(`cannot read ${file}`);
        }
        throw cause;
      }

      // Check if content is empty or whitespace-only
      const trimmedContent = content.trim();
      if (trimmedContent === '') {
        throw new Error(`${file} is empty — nothing to bless`);
      }

      // Save the blessed content
      await saveBlessed(repoDir, trimmedContent, resolvedPath);

      // Calculate line count (count newlines + 1 if content exists)
      const lineCount = trimmedContent.split('\n').length;

      console.log(`blessed ${file} as standing intent (${lineCount} lines)`);
    });

  // ── log ────────────────────────────────────────────────────────────────

  program
    .command('log')
    .description('Show recent commits with their gate provenance badges')
    .option('--repo <dir>', 'target repo directory', process.cwd())
    .option('--since <ref>', 'show commits since this ref (git revision)')
    .option('--limit <n>', 'maximum number of commits to show (default 50)', (v) => {
      const n = parseInt(v, 10);
      if (isNaN(n) || n < 1) throw new Error('--limit must be a positive integer');
      return n;
    }, 50)
    .action(async (options: { repo: string; since?: string; limit: number }) => {
      const repoDir = options.repo;
      const sinceRef = options.since ?? null;
      const limit = options.limit;

      const commits = await commitsWithCases(repoDir, sinceRef, limit);

      for (const c of commits) {
        const badge = logBadge(c.case);
        const src = logSrc(c.case?.intentSource);
        const subj = c.subject.length > 60 ? c.subject.slice(0, 60) : c.subject;
        console.log(`${c.short}  ${badge}  ${src}  ${subj}`);
      }

      // Footer
      console.log('');
      const state = await loadState(repoDir);
      if (state === null) {
        console.log('verified baseline: (none)');
      } else {
        const baseShort = state.baselineRef.slice(0, 7);
        let ahead: number;
        try {
          ahead = await countCommits(repoDir, state.baselineRef, 'HEAD');
        } catch {
          ahead = 0;
        }
        console.log(`verified baseline: ${baseShort} — ${ahead} commit(s) ahead`);
      }
    });

  // ── audit ──────────────────────────────────────────────────────────────

  program
    .command('audit')
    .description('Re-run the observer on any commit or range without touching baseline/cursor/blessed state')
    .argument('<commitish>', 'commit SHA, short SHA, or range (a..b)')
    .option('--repo <dir>', 'target repo directory', process.cwd())
    .action(async (commitish: string, options: { repo: string }) => {
      const repoDir = options.repo;
      const ui = makeConsoleUi();

      // Load config to get workerAgent; if config missing, audit will throw anyway.
      const cfg = await loadConfig(repoDir);
      const workerAgent = cfg?.worker ?? 'claude';

      const deps: AuditDeps = {
        loadConfig,
        loadCases,
        verifyDelta,
        makeAdversary: (name, onOutput) => {
          const factory = AGENTS[name];
          if (!factory) throw new Error(`unknown agent: ${name}`);
          return factory(onOutput);
        },
        ui,
        out: (s: string) => console.log(s),
        appendHistory: appendHistoryLine,
        resolveRef,
        makeDistill: (agent) => makeDistiller(agent),
        loadStandingIntent,
        loadIntentSince,
        commitTimeOf,
        commitSubjects,
        loadState,
        workerAgent,
      };

      await runAuditImpl(repoDir, commitish, deps);
    });

  // ── review ─────────────────────────────────────────────────────────────

  program
    .command('review')
    .description('Interactive catch-up session: review commits, re-audit, arbitrate objections, or branch')
    .option('--repo <dir>', 'target repo directory', process.cwd())
    .option('--since <ref>', 'show commits since this ref (git revision); default: since verified baseline')
    .action(async (options: { repo: string; since?: string }) => {
      const repoDir = options.repo;
      const sinceRef = options.since ?? null;
      const ui = makeConsoleUi();

      // Build an audit closure pre-wired with real deps so the 'a' action
      // in the review session can re-audit any commit.
      // Load config upfront for workerAgent (review will error anyway if config missing).
      const reviewCfg = await loadConfig(repoDir);
      const reviewWorkerAgent = reviewCfg?.worker ?? 'claude';

      const auditDeps: AuditDeps = {
        loadConfig,
        loadCases,
        verifyDelta,
        makeAdversary: (name, onOutput) => {
          const factory = AGENTS[name];
          if (!factory) throw new Error(`unknown agent: ${name}`);
          return factory(onOutput);
        },
        ui,
        out: (s: string) => console.log(s),
        appendHistory: appendHistoryLine,
        resolveRef,
        makeDistill: (agent) => makeDistiller(agent),
        loadStandingIntent,
        loadIntentSince,
        commitTimeOf,
        commitSubjects,
        loadState,
        workerAgent: reviewWorkerAgent,
      };

      // Session-scoped line-queue ask. rl.question() DISCARDS lines that arrive
      // while no question is pending — piped/scripted stdin delivers all lines at
      // once, so everything after answer #1 would be silently lost. Queueing the
      // 'line' events serves both TTY (lines arrive on Enter) and pipes correctly.
      const sessionRl = createInterface({ input: process.stdin, output: process.stdout });
      const lineQueue: string[] = [];
      const lineWaiters: Array<(s: string) => void> = [];
      let stdinClosed = false;
      sessionRl.on('line', (l) => {
        const w = lineWaiters.shift();
        if (w) w(l);
        else lineQueue.push(l);
      });
      sessionRl.on('close', () => {
        stdinClosed = true;
        while (lineWaiters.length > 0) lineWaiters.shift()!(''); // EOF → wind down as Enter
      });
      const sessionAsk: AskFn = async (question: string) => {
        process.stdout.write(question);
        const buffered = lineQueue.shift();
        if (buffered !== undefined) return buffered;
        if (stdinClosed) return '';
        return new Promise<string>((resolve) => lineWaiters.push(resolve));
      };

      const deps: ReviewDeps = {
        loadState,
        commitsWithCases,
        appendArbitration,
        runAudit: (dir: string, sha: string) => runAuditImpl(dir, sha, auditDeps),
        showCommit: showCommitSummary,
        createBranch,
        reloadCase: async (dir: string, sha: string) => {
          const cases = await loadCases(dir);
          const caseMap = latestCaseByHead(cases);
          return caseMap.get(sha);
        },
        ask: sessionAsk,
        out: (s: string) => console.log(s),
      };

      try {
        await runReviewImpl(repoDir, sinceRef, deps);
      } finally {
        sessionRl.close();
      }
    });

  // ── push ───────────────────────────────────────────────────────────────

  program
    .command('push')
    .description('Gate `git push` — refuses unverified work unless --force is set')
    .option('--repo <dir>', 'target repo directory', process.cwd())
    .option('--remote <r>', 'git remote name', 'origin')
    .option('--branch <b>', 'branch to push (default: current branch)')
    .option('--force', 'push despite unverified commits (with warning)', false)
    .action(async (options: { repo: string; remote: string; branch?: string; force: boolean }) => {
      const repoDir = options.repo;

      const deps: PushDeps = {
        loadState,
        loadCases,
        git: realPushGit,
        out: (s: string) => console.log(s),
      };

      const pushed = await runPushImpl(
        repoDir,
        { remote: options.remote, branch: options.branch ?? null, force: options.force },
        deps,
      );

      if (!pushed) {
        process.exitCode = 1;
      }
    });

  // ── ship ───────────────────────────────────────────────────────────────

  program
    .command('ship')
    .description('Gate then hand off to the worker agent for interactive publish (push / PR)')
    .option('--repo <dir>', 'target repo directory', process.cwd())
    .option('--remote <r>', 'git remote name', 'origin')
    .option('--branch <b>', 'branch to ship (default: current branch)')
    .option('--dry-run', 'print the publish brief without spawning the agent', false)
    .action(async (options: { repo: string; remote: string; branch?: string; dryRun: boolean }) => {
      const repoDir = options.repo;

      const deps: ShipDeps = {
        loadConfig,
        loadState,
        loadCases,
        git: {
          ...realPushGit,
          async remoteUrl(dir: string, remote: string): Promise<string | null> {
            try {
              const { stdout } = await execa('git', ['-C', dir, 'remote', 'get-url', remote]);
              return stdout.trim() || null;
            } catch {
              return null;
            }
          },
        },
        hasGh: async (): Promise<boolean> => {
          try {
            await execa('gh', ['--version']);
            return true;
          } catch {
            return false;
          }
        },
        spawnInteractive: async (file: string, args: string[], cwd: string): Promise<unknown> => {
          return execa(file, args, { cwd, stdio: 'inherit' });
        },
        out: (s: string) => console.log(s),
      };

      const shipped = await runShipImpl(
        repoDir,
        { remote: options.remote, branch: options.branch ?? null, dryRun: options.dryRun },
        deps,
      );

      if (!shipped) {
        process.exitCode = 1;
      }
    });

  return program;
}

// ── log helpers (module-level, testable) ────────────────────────────────────

import type { CaseRecord } from './cases.js';

/** Return the display badge for a case. */
function logBadge(c: CaseRecord | undefined): string {
  if (!c) return '—';
  if (c.skippedByUser) return 's';
  if (c.error) return '✖';
  if (c.verdict === 'PASS') return '✅';
  if (c.verdict === 'OBJECTION') return c.arbitration ? '⚠*' : '⚠';
  return '—';
}

/** Map intentSource to a short abbreviation. */
function logSrc(intentSource: string | undefined): string {
  if (!intentSource) return '';
  switch (intentSource) {
    case 'distilled': return 'distilled';
    case 'raw': return 'raw';
    case 'commits': return 'commits';
    case 'override': return 'override';
    case 'user-prompts (distilled)': return 'distilled';
    case 'user-prompts (raw fallback)': return 'raw';
    case 'commit-messages (fallback)': return 'commits';
    case 'user-override': return 'override';
    default:
      if (intentSource.startsWith('re-audit') || intentSource.startsWith('audit')) return 'audit';
      return intentSource.split(/\s+/)[0] ?? '';
  }
}
