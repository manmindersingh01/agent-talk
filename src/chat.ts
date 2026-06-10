import { execa } from 'execa';
import { loadConfig as defaultLoadConfig } from './config.js';
import type { AgentName } from './config.js';

export interface ChatDeps {
  loadConfig: typeof defaultLoadConfig;
  /** Returns true if tmux is available on PATH. */
  hasTmux: () => Promise<boolean>;
  /** Spawns tmux with the given args; default inherits stdio so the session attaches. */
  spawnTmux: (args: string[]) => Promise<unknown>;
  /** Output writer for informational lines. */
  out: (s: string) => void;
  /** Returns true when already running inside a tmux session. */
  insideTmux: () => boolean;
}

/**
 * Maps each supported AgentName to the CLI binary that launches that agent's
 * interactive chat session.
 */
export const WORKER_CLI: Record<AgentName, string> = {
  claude: 'claude',
  codex: 'codex',
};

/**
 * Shell-quotes a string so it can be safely embedded inside a tmux command
 * string that tmux will pass to the shell.  Single-quote the whole value and
 * escape any embedded single-quotes with the classic 'foo'\''bar' trick.
 */
function shq(s: string): string {
  return "'" + s.replaceAll("'", "'\\''") + "'";
}

/**
 * Launches a tmux split-pane session:
 *  - Left pane:  the configured worker CLI (claude / codex)
 *  - Right pane: `tribunal watch --repo <repoDir>`
 *
 * If tmux is unavailable, or we are already inside a tmux session (nested
 * session quirks make split-window/-h behave unexpectedly and `new-session`
 * attaches oddly), we print the two commands and exit 0 — the user runs them
 * manually in two terminals.
 */
export async function launchChat(
  repoDir: string,
  tribunalBin: string,
  deps: ChatDeps,
): Promise<void> {
  const { loadConfig, hasTmux, spawnTmux, out, insideTmux } = deps;

  // 1. Config check — same wording style as watch.ts
  const config = await loadConfig(repoDir);
  if (config === null) {
    throw new Error('no .tribunal/config.json — run `tribunal init` first');
  }

  const workerCmd = WORKER_CLI[config.worker];

  // Shell-quoted versions for tmux command strings (tmux passes these to sh -c)
  const quotedRepoDir = shq(repoDir);
  const quotedBin = shq(tribunalBin);
  const watchCmd = `${quotedBin} watch --repo ${quotedRepoDir}`;

  // 2. Fallback path — no tmux, OR already inside tmux.
  //    Inside-tmux case: `tmux new-session` from within a session attaches to a
  //    nested client with confusing terminal state; `split-window` in a brand-new
  //    session context is also problematic.  v1 keeps it simple: print commands.
  if (insideTmux() || !(await hasTmux())) {
    out("tmux not found — run these in two terminals:");
    out(`  1) cd ${repoDir} && ${workerCmd}`);
    out(`  2) ${tribunalBin} watch --repo ${repoDir}`);
    return;
  }

  // 3. Happy path — launch a new tmux session with two panes.
  //
  //    Pane layout:
  //      [left]  worker agent interactive session (selected so user lands here)
  //      [right] tribunal watch (read-only tail of verification output)
  //
  //    remain-on-exit decision:
  //    We set `remain-on-exit on` globally for the session so the worker pane
  //    does not vanish the instant the user's CLI exits (e.g. they /quit claude).
  //    This is simpler and more robust than a `read -p` wrapper because:
  //      - `read -p` inside tmux argv quoting is brittle across shells.
  //      - remain-on-exit works even when the shell is not bash.
  //      - The user can still kill the pane manually with `prefix + x`.
  //    Unit tests assert the `set-option` token appears before the worker cmd.

  // Short random suffix avoids session-name collisions when called multiple times.
  const sessionName = 'tribunal-' + crypto.randomUUID().slice(0, 6);

  // remain-on-exit decision:
  // We pass `remain-on-exit on` as a set-option command BEFORE the worker starts
  // (via -d detach + set-option + split-window pattern) so the worker pane does
  // not vanish the instant the worker CLI exits (e.g. user types /quit in claude).
  // This is simpler and more shell-portable than wrapping in `read -p "..."`:
  //   - `read -p` quoting inside tmux command strings is fragile (varies per shell).
  //   - remain-on-exit survives even if the session shell is not bash.
  //   - User can still close the pane with `prefix + x`.
  //
  // Sequence:
  //   1. new-session -d   — create detached session; first pane starts default shell
  //   2. set-option …     — enable remain-on-exit before anything runs
  //   3. send-keys …      — type the worker command into the left pane
  //   4. split-window -h  — open right pane with tribunal watch
  //   5. select-pane -L   — focus back to left (worker) pane
  //   6. attach-session   — hand the terminal to the user
  await spawnTmux([
    'new-session', '-d', '-s', sessionName, '-c', repoDir,
    ';', 'set-option', '-t', sessionName, 'remain-on-exit', 'on',
    ';', 'send-keys', `-t${sessionName}`, workerCmd, 'Enter',
    ';', 'split-window', '-h', '-c', repoDir, '-t', sessionName, watchCmd,
    ';', 'select-pane', '-L',
    ';', 'attach-session', '-t', sessionName,
  ]);
}

// ---------------------------------------------------------------------------
// Default (real) dependencies — wired in cli.ts
// ---------------------------------------------------------------------------

export function makeRealChatDeps(): ChatDeps {
  return {
    loadConfig: defaultLoadConfig,
    hasTmux: async () => {
      try {
        await execa('tmux', ['-V']);
        return true;
      } catch {
        return false;
      }
    },
    spawnTmux: async (args: string[]) => {
      await execa('tmux', args, { stdio: 'inherit' });
    },
    out: (s: string) => console.log(s),
    insideTmux: () => Boolean(process.env['TMUX']),
  };
}
