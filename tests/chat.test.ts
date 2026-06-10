import { describe, it, expect, vi } from 'vitest';
import { launchChat, WORKER_CLI, type ChatDeps } from '../src/chat.js';
import type { Config } from '../src/config.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const FAKE_CONFIG: Config = { worker: 'claude', observer: 'codex' };
const REPO_DIR = '/tmp/my-repo';
const TRIBUNAL_BIN = 'node /usr/local/bin/tribunal.js';

function makeDeps(overrides: Partial<ChatDeps> = {}): {
  deps: ChatDeps;
  outLines: string[];
  spawnCalls: string[][];
} {
  const outLines: string[] = [];
  const spawnCalls: string[][] = [];

  const deps: ChatDeps = {
    loadConfig: async (_repoDir: string) => FAKE_CONFIG,
    hasTmux: async () => true,
    spawnTmux: async (args: string[]) => { spawnCalls.push(args); },
    out: (s: string) => { outLines.push(s); },
    insideTmux: () => false,
    ...overrides,
  };

  return { deps, outLines, spawnCalls };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('launchChat', () => {
  it('throws /tribunal init/ when config is missing', async () => {
    const { deps } = makeDeps({
      loadConfig: async () => null,
    });
    await expect(launchChat(REPO_DIR, TRIBUNAL_BIN, deps)).rejects.toThrow(/tribunal init/i);
  });

  it('no tmux: prints header and both commands, does not call spawnTmux', async () => {
    const { deps, outLines, spawnCalls } = makeDeps({
      hasTmux: async () => false,
    });
    await launchChat(REPO_DIR, TRIBUNAL_BIN, deps);

    expect(spawnCalls).toHaveLength(0);

    const joined = outLines.join('\n');
    // Header
    expect(joined).toContain('tmux not found');
    // Worker CLI name present
    expect(joined).toContain(WORKER_CLI['claude']);
    // watch --repo present
    expect(joined).toContain('watch --repo');
  });

  it('no tmux: worker command includes cd repoDir && <workerCmd>', async () => {
    const { deps, outLines } = makeDeps({
      hasTmux: async () => false,
    });
    await launchChat(REPO_DIR, TRIBUNAL_BIN, deps);
    const joined = outLines.join('\n');
    expect(joined).toContain(`cd ${REPO_DIR}`);
    expect(joined).toContain(WORKER_CLI['claude']);
  });

  it('has tmux + not inside: calls spawnTmux once with new-session', async () => {
    const { deps, spawnCalls } = makeDeps();
    await launchChat(REPO_DIR, TRIBUNAL_BIN, deps);

    expect(spawnCalls).toHaveLength(1);
    expect(spawnCalls[0]).toContain('new-session');
  });

  it('has tmux + not inside: argv contains worker CLI name', async () => {
    const { deps, spawnCalls } = makeDeps();
    await launchChat(REPO_DIR, TRIBUNAL_BIN, deps);

    const argv = spawnCalls[0]!.join(' ');
    expect(argv).toContain(WORKER_CLI['claude']);
  });

  it('has tmux + not inside: argv contains split-window', async () => {
    const { deps, spawnCalls } = makeDeps();
    await launchChat(REPO_DIR, TRIBUNAL_BIN, deps);

    expect(spawnCalls[0]).toContain('split-window');
  });

  it('has tmux + not inside: watch command string in argv contains --repo with shell-quoted repoDir', async () => {
    const { deps, spawnCalls } = makeDeps();
    await launchChat(REPO_DIR, TRIBUNAL_BIN, deps);

    const argv = spawnCalls[0]!.join(' ');
    // The watch command should include the quoted repoDir
    expect(argv).toContain(`--repo '${REPO_DIR}'`);
  });

  it('shell-quotes repoDir with spaces and single-quotes correctly', async () => {
    const spawnCalls: string[][] = [];
    const trickyRepo = "/tmp/my repo/it's tricky";
    const { deps } = makeDeps({
      spawnTmux: async (args: string[]) => { spawnCalls.push(args); },
    });
    await launchChat(trickyRepo, TRIBUNAL_BIN, deps);

    const argv = spawnCalls[0]!.join(' ');
    // Expected shell quoting: 'my repo/it'\''s tricky' portion
    // shq("/tmp/my repo/it's tricky") = '/tmp/my repo/it'\''s tricky'
    expect(argv).toContain(`'/tmp/my repo/it'\\''s tricky'`);
  });

  it('shell-quotes tribunalBin with spaces in watch command', async () => {
    const spawnCalls: string[][] = [];
    const binWithSpace = 'node /home/user name/dist/bin.js';
    const { deps } = makeDeps({
      spawnTmux: async (args: string[]) => { spawnCalls.push(args); },
    });
    await launchChat(REPO_DIR, binWithSpace, deps);

    const argv = spawnCalls[0]!.join(' ');
    // tribunalBin should be shell-quoted
    expect(argv).toContain(`'node /home/user name/dist/bin.js'`);
  });

  it('insideTmux: does NOT call spawnTmux with new-session, prints fallback commands', async () => {
    const { deps, outLines, spawnCalls } = makeDeps({
      insideTmux: () => true,
    });
    await launchChat(REPO_DIR, TRIBUNAL_BIN, deps);

    // No new-session spawn
    const hasNewSession = spawnCalls.some((args) => args.includes('new-session'));
    expect(hasNewSession).toBe(false);

    // Should print the fallback commands instead
    const joined = outLines.join('\n');
    expect(joined).toContain(WORKER_CLI['claude']);
    expect(joined).toContain('watch --repo');
  });

  it('has tmux + not inside: argv contains select-pane -L (worker pane selected)', async () => {
    const { deps, spawnCalls } = makeDeps();
    await launchChat(REPO_DIR, TRIBUNAL_BIN, deps);

    expect(spawnCalls[0]).toContain('select-pane');
    expect(spawnCalls[0]).toContain('-L');
  });

  it('uses WORKER_CLI for codex worker', async () => {
    const spawnCalls: string[][] = [];
    const { deps } = makeDeps({
      loadConfig: async () => ({ worker: 'codex', observer: 'claude' }),
      spawnTmux: async (args: string[]) => { spawnCalls.push(args); },
    });
    await launchChat(REPO_DIR, TRIBUNAL_BIN, deps);

    const argv = spawnCalls[0]!.join(' ');
    expect(argv).toContain(WORKER_CLI['codex']);
  });
});
