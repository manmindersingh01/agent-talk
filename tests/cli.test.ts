import { describe, it, expect, vi, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { makeProgram, type RunFn, type AskFn, type StartWatchFn, type LaunchChatFn, type ReadStdinFn } from '../src/cli.js';
import type { RunOptions, RunOutcome } from '../src/conductor.js';
import { configPath, loadConfig } from '../src/config.js';
import { intentPath } from '../src/intent.js';
import { TRIBUNAL_BLOCK_BEGIN, TRIBUNAL_BLOCK_END } from '../src/onboard.js';

function makeTmpDir(): Promise<string> {
  const dir = path.join(os.tmpdir(), `tribunal-cli-test-${randomUUID().slice(0, 8)}`);
  return fs.mkdir(dir, { recursive: true }).then(() => dir);
}

describe('cli', () => {
  it('parses `run <instruction> --repo` and calls the injected run impl', async () => {
    const calls: RunOptions[] = [];
    const fakeRun: RunFn = async (opts) => {
      calls.push(opts);
      const outcome: RunOutcome = {
        contract: { goal: 'x', acceptanceCriteria: ['x'] },
        diff: { patch: 'p', isEmpty: false },
        verdict: { status: 'PASS' },
      };
      return outcome;
    };
    const program = makeProgram(fakeRun);
    await program.parseAsync(['node', 'tribunal', 'run', 'add rate limiting', '--repo', '/tmp/repo']);
    expect(calls).toHaveLength(1);
    expect(calls[0].instruction.text).toBe('add rate limiting');
    expect(calls[0].repoDir).toBe('/tmp/repo');
    expect(calls[0].primary.name).toBe('claude-code');
    expect(calls[0].adversary.name).toBe('codex');
  });

  it('prints the objection class and evidence on OBJECTION', async () => {
    const fakeRun: RunFn = async () => ({
      contract: { goal: 'x', acceptanceCriteria: ['x'] },
      diff: { patch: 'p', isEmpty: false },
      verdict: { status: 'OBJECTION', objection: { class: 'real-bug', evidence: 'missing edge case' } },
    });
    const logs: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((msg: string) => { logs.push(msg); });
    try {
      const program = makeProgram(fakeRun);
      await program.parseAsync(['node', 'tribunal', 'run', 'do thing', '--repo', '/tmp/repo']);
    } finally {
      spy.mockRestore();
    }
    expect(logs.join('\n')).toContain('OBJECTION [real-bug]: missing edge case');
  });

  it('selects the agents from --primary and --adversary', async () => {
    const calls: RunOptions[] = [];
    const fakeRun: RunFn = async (opts) => {
      calls.push(opts);
      return {
        contract: { goal: 'x', acceptanceCriteria: ['x'] },
        diff: { patch: 'p', isEmpty: false },
        verdict: { status: 'PASS' },
      };
    };
    const program = makeProgram(fakeRun);
    await program.parseAsync(['node', 'tribunal', 'run', 'do thing', '--repo', '/tmp/repo', '--primary', 'codex', '--adversary', 'claude']);
    expect(calls[0].primary.name).toBe('codex');
    expect(calls[0].adversary.name).toBe('claude-code');
  });

  it('rejects an unknown agent name', async () => {
    const fakeRun: RunFn = async () => {
      throw new Error('should not be called');
    };
    const program = makeProgram(fakeRun);
    await expect(
      program.parseAsync(['node', 'tribunal', 'run', 'do thing', '--primary', 'gemini']),
    ).rejects.toThrow(/Allowed choices/i);
  });

  it('warns when primary and adversary are the same vendor but still runs', async () => {
    const calls: RunOptions[] = [];
    const fakeRun: RunFn = async (opts) => {
      calls.push(opts);
      return {
        contract: { goal: 'x', acceptanceCriteria: ['x'] },
        diff: { patch: 'p', isEmpty: false },
        verdict: { status: 'PASS' },
      };
    };
    const warnings: string[] = [];
    const spy = vi.spyOn(console, 'warn').mockImplementation((msg: string) => { warnings.push(msg); });
    try {
      const program = makeProgram(fakeRun);
      await program.parseAsync(['node', 'tribunal', 'run', 'do thing', '--repo', '/tmp/repo', '--primary', 'claude', '--adversary', 'claude']);
    } finally {
      spy.mockRestore();
    }
    expect(calls).toHaveLength(1);
    expect(calls[0].primary.name).toBe('claude-code');
    expect(calls[0].adversary.name).toBe('claude-code');
    expect(warnings.join('\n')).toContain('same vendor');
  });

  describe('init command', () => {
    let tmpDir: string;
    afterEach(async () => {
      if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true });
    });

    it('writes config when --worker and --observer flags are provided (no prompts)', async () => {
      tmpDir = await makeTmpDir();
      // ask fn that throws if called — flags should bypass prompting
      const noAsk: AskFn = async () => { throw new Error('ask should not be called when flags provided'); };
      const logs: string[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation((msg: string) => { logs.push(msg); });
      try {
        const program = makeProgram(undefined, noAsk);
        await program.parseAsync(['node', 'tribunal', 'init', '--repo', tmpDir, '--worker', 'codex', '--observer', 'claude', '--mode', 'approval']);
      } finally {
        spy.mockRestore();
      }
      const config = await loadConfig(tmpDir);
      expect(config).toEqual({ worker: 'codex', observer: 'claude', mode: 'approval' });
      // gitignore should be updated
      const gitignore = await fs.readFile(path.join(tmpDir, '.gitignore'), 'utf8');
      expect(gitignore).toContain('.tribunal/');
      // independence line: different vendors
      expect(logs.join('\n')).toMatch(/independent vendors/i);
    });

    it('prints config saved message with the correct path', async () => {
      tmpDir = await makeTmpDir();
      const noAsk: AskFn = async () => { throw new Error('should not be called'); };
      const logs: string[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation((msg: string) => { logs.push(msg); });
      try {
        const program = makeProgram(undefined, noAsk);
        await program.parseAsync(['node', 'tribunal', 'init', '--repo', tmpDir, '--worker', 'claude', '--observer', 'codex', '--mode', 'approval']);
      } finally {
        spy.mockRestore();
      }
      expect(logs.join('\n')).toContain(configPath(tmpDir));
    });

    it('uses default worker=claude and observer=codex when ask returns empty string', async () => {
      tmpDir = await makeTmpDir();
      const answers: string[] = [];
      // empty string answer → default
      const fakeAsk: AskFn = async (_q, _def) => {
        answers.push(_q);
        return '';
      };
      const logs: string[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation((msg: string) => { logs.push(msg); });
      try {
        const program = makeProgram(undefined, fakeAsk);
        await program.parseAsync(['node', 'tribunal', 'init', '--repo', tmpDir]);
      } finally {
        spy.mockRestore();
      }
      const config = await loadConfig(tmpDir);
      expect(config).toEqual({ worker: 'claude', observer: 'codex', mode: 'approval' });
      expect(answers).toHaveLength(3); // prompted for worker, observer, and mode
    });

    it('prints same vendor warning when worker and observer are the same', async () => {
      tmpDir = await makeTmpDir();
      const noAsk: AskFn = async () => { throw new Error('should not be called'); };
      const warnings: string[] = [];
      const spy = vi.spyOn(console, 'warn').mockImplementation((msg: string) => { warnings.push(msg); });
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        const program = makeProgram(undefined, noAsk);
        await program.parseAsync(['node', 'tribunal', 'init', '--repo', tmpDir, '--worker', 'claude', '--observer', 'claude', '--mode', 'approval']);
      } finally {
        spy.mockRestore();
        logSpy.mockRestore();
      }
      expect(warnings.join('\n')).toMatch(/same vendor/i);
    });

    it('rejects after 3 invalid answers from ask and throws', async () => {
      tmpDir = await makeTmpDir();
      // always returns 'gemini' — invalid every time
      const badAsk: AskFn = async () => 'gemini';
      const program = makeProgram(undefined, badAsk);
      await expect(
        program.parseAsync(['node', 'tribunal', 'init', '--repo', tmpDir]),
      ).rejects.toThrow(/invalid|choice/i);
    });

    it('saves mode auto when --mode auto flag is provided', async () => {
      tmpDir = await makeTmpDir();
      const noAsk: AskFn = async () => { throw new Error('ask should not be called when flags provided'); };
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        const program = makeProgram(undefined, noAsk);
        await program.parseAsync(['node', 'tribunal', 'init', '--repo', tmpDir, '--worker', 'claude', '--observer', 'codex', '--mode', 'auto']);
      } finally {
        spy.mockRestore();
      }
      const config = await loadConfig(tmpDir);
      expect(config?.mode).toBe('auto');
    });

    it('saves mode approval (default) when --mode flag is absent and ask returns empty string', async () => {
      tmpDir = await makeTmpDir();
      // ask returns '' for all three prompts (worker, observer, mode)
      const fakeAsk: AskFn = async () => '';
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        const program = makeProgram(undefined, fakeAsk);
        await program.parseAsync(['node', 'tribunal', 'init', '--repo', tmpDir]);
      } finally {
        spy.mockRestore();
      }
      const config = await loadConfig(tmpDir);
      expect(config?.mode).toBe('approval');
    });

    it('writes CLAUDE.md and AGENTS.md with tribunal block after init', async () => {
      tmpDir = await makeTmpDir();
      const noAsk: AskFn = async () => { throw new Error('should not be called'); };
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        const program = makeProgram(undefined, noAsk);
        await program.parseAsync(['node', 'tribunal', 'init', '--repo', tmpDir, '--worker', 'claude', '--observer', 'codex', '--mode', 'approval']);
      } finally {
        spy.mockRestore();
      }
      const claudeMd = await fs.readFile(path.join(tmpDir, 'CLAUDE.md'), 'utf8');
      const agentsMd = await fs.readFile(path.join(tmpDir, 'AGENTS.md'), 'utf8');
      expect(claudeMd).toContain(TRIBUNAL_BLOCK_BEGIN);
      expect(claudeMd).toContain(TRIBUNAL_BLOCK_END);
      expect(agentsMd).toContain(TRIBUNAL_BLOCK_BEGIN);
      expect(agentsMd).toContain(TRIBUNAL_BLOCK_END);
    });

    it('creates .claude/settings.json with capture-intent hook after init', async () => {
      tmpDir = await makeTmpDir();
      const noAsk: AskFn = async () => { throw new Error('should not be called'); };
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        const program = makeProgram(undefined, noAsk);
        await program.parseAsync(['node', 'tribunal', 'init', '--repo', tmpDir, '--worker', 'claude', '--observer', 'codex', '--mode', 'approval']);
      } finally {
        spy.mockRestore();
      }
      const settingsPath = path.join(tmpDir, '.claude', 'settings.json');
      const raw = await fs.readFile(settingsPath, 'utf8');
      const json = JSON.parse(raw);
      const commandStr = JSON.stringify(json);
      expect(commandStr).toContain('capture-intent');
    });
  });

  describe('watch command', () => {
    let tmpDir: string;
    afterEach(async () => {
      if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true });
    });

    it('throws / rejects with a helpful message when no config exists', async () => {
      tmpDir = await makeTmpDir();
      // Inject a startWatch that just throws like the real one would
      const fakeStartWatch: StartWatchFn = async (_repoDir, _deps) => {
        throw new Error('no .tribunal/config.json — run `tribunal init` first');
      };
      const program = makeProgram(undefined, undefined, fakeStartWatch);
      await expect(
        program.parseAsync(['node', 'tribunal', 'watch', '--repo', tmpDir]),
      ).rejects.toThrow(/tribunal init/i);
    });
  });

  describe('chat command', () => {
    it('routes `chat --repo X` to the injected launchChatImpl with the correct repoDir', async () => {
      const calls: Array<{ repoDir: string; tribunalBin: string }> = [];
      const fakeLaunchChat: LaunchChatFn = async (repoDir, tribunalBin, _deps) => {
        calls.push({ repoDir, tribunalBin });
      };
      const program = makeProgram(undefined, undefined, undefined, fakeLaunchChat);
      await program.parseAsync(['node', 'tribunal', 'chat', '--repo', '/some/repo']);
      expect(calls).toHaveLength(1);
      expect(calls[0]!.repoDir).toBe('/some/repo');
    });

    it('passes tribunalBin derived from process.execPath and process.argv[1]', async () => {
      const calls: Array<{ repoDir: string; tribunalBin: string }> = [];
      const fakeLaunchChat: LaunchChatFn = async (repoDir, tribunalBin, _deps) => {
        calls.push({ repoDir, tribunalBin });
      };
      const program = makeProgram(undefined, undefined, undefined, fakeLaunchChat);
      await program.parseAsync(['node', 'tribunal', 'chat', '--repo', '/my/repo']);
      // tribunalBin must be a non-empty string containing the executable path
      expect(calls[0]!.tribunalBin).toBeTruthy();
      expect(calls[0]!.tribunalBin).toContain(process.execPath);
    });
  });

  describe('capture-intent command', () => {
    let tmpDir: string;

    afterEach(async () => {
      if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true });
    });

    it('happy path: valid stdin writes the prompt to intent.jsonl with a valid ISO at', async () => {
      tmpDir = await makeTmpDir();
      const fakeStdin: ReadStdinFn = async () =>
        JSON.stringify({ prompt: 'add rate limiting', session_id: 'x' });
      const program = makeProgram(undefined, undefined, undefined, undefined, fakeStdin);
      await program.parseAsync(['node', 'tribunal', 'capture-intent', '--repo', tmpDir]);
      const filePath = intentPath(tmpDir);
      const raw = await fs.readFile(filePath, 'utf8');
      const line = JSON.parse(raw.trim());
      expect(line.prompt).toBe('add rate limiting');
      // at must be a valid ISO string
      expect(() => new Date(line.at).toISOString()).not.toThrow();
      expect(new Date(line.at).toISOString()).toBe(line.at);
    });

    it('garbage stdin: no file created, parseAsync resolves without throwing', async () => {
      tmpDir = await makeTmpDir();
      const fakeStdin: ReadStdinFn = async () => 'not json';
      const program = makeProgram(undefined, undefined, undefined, undefined, fakeStdin);
      // must resolve, not throw
      await expect(
        program.parseAsync(['node', 'tribunal', 'capture-intent', '--repo', tmpDir]),
      ).resolves.toBeDefined();
      // no file written
      const filePath = intentPath(tmpDir);
      await expect(fs.access(filePath)).rejects.toThrow();
    });

    it('whitespace-only prompt: no write', async () => {
      tmpDir = await makeTmpDir();
      const fakeStdin: ReadStdinFn = async () => JSON.stringify({ prompt: '   ' });
      const program = makeProgram(undefined, undefined, undefined, undefined, fakeStdin);
      await program.parseAsync(['node', 'tribunal', 'capture-intent', '--repo', tmpDir]);
      const filePath = intentPath(tmpDir);
      await expect(fs.access(filePath)).rejects.toThrow();
    });

    it('capture-intent does not appear in --help output (hidden command)', async () => {
      const logs: string[] = [];
      const spy = vi.spyOn(process.stdout, 'write').mockImplementation((msg: unknown) => {
        logs.push(String(msg));
        return true;
      });
      try {
        const program = makeProgram();
        try {
          await program.parseAsync(['node', 'tribunal', '--help']);
        } catch {
          // exitOverride throws on --help
        }
      } finally {
        spy.mockRestore();
      }
      expect(logs.join('')).not.toContain('capture-intent');
    });
  });
});
