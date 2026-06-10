import { describe, it, expect, vi, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { makeProgram, type RunFn, type AskFn, type StartWatchFn, type LaunchChatFn, type ReadStdinFn } from '../src/cli.js';
import type { RunOptions, RunOutcome } from '../src/conductor.js';
import { configPath, loadConfig } from '../src/config.js';
import { blessedPath } from '../src/blessed.js';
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
      expect(config).toEqual({ worker: 'codex', observer: 'claude', mode: 'approval', specPatterns: expect.arrayContaining(['spec.md']) });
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
      expect(config).toEqual({ worker: 'claude', observer: 'codex', mode: 'approval', specPatterns: expect.arrayContaining(['spec.md']) });
      expect(answers).toHaveLength(3); // prompted for worker, observer, and mode (no spec.md → no spec question)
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

    it('init with existing spec.md and ask returning "" blesses spec.md and prints line', async () => {
      tmpDir = await makeTmpDir();
      // Write spec.md
      await fs.writeFile(path.join(tmpDir, 'spec.md'), 'goal: build something\nscope: wide', 'utf8');
      // ask always returns '' (default y for agent/mode prompts and spec question)
      const fakeAsk: AskFn = async () => '';
      const logs: string[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation((msg: string) => { logs.push(msg); });
      try {
        const program = makeProgram(undefined, fakeAsk);
        await program.parseAsync(['node', 'tribunal', 'init', '--repo', tmpDir]);
      } finally {
        spy.mockRestore();
      }
      // blessed.md must exist
      const blessedFile = blessedPath(tmpDir);
      const blessedContent = await fs.readFile(blessedFile, 'utf8');
      expect(blessedContent).toContain('build something');
      // print line
      expect(logs.join('\n')).toMatch(/blessed spec\.md as standing intent/);
    });

    it('init with existing spec.md and ask returning "n" skips blessing and prints skip line', async () => {
      tmpDir = await makeTmpDir();
      await fs.writeFile(path.join(tmpDir, 'spec.md'), 'goal: something', 'utf8');
      // ask returns '' for worker/mode but 'n' for the spec blessing question
      let callCount = 0;
      const fakeAsk: AskFn = async (question) => {
        callCount++;
        // The spec question contains 'bless existing'
        if (question.includes('bless existing')) return 'n';
        return ''; // defaults for worker/observer/mode
      };
      const logs: string[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation((msg: string) => { logs.push(msg); });
      try {
        const program = makeProgram(undefined, fakeAsk);
        await program.parseAsync(['node', 'tribunal', 'init', '--repo', tmpDir]);
      } finally {
        spy.mockRestore();
      }
      // blessed.md must NOT exist
      const blessedFile = blessedPath(tmpDir);
      await expect(fs.access(blessedFile)).rejects.toThrow();
      expect(logs.join('\n')).toMatch(/skipped blessing spec\.md/);
    });

    it('init with --bless-spec flag blesses without calling ask for the spec question', async () => {
      tmpDir = await makeTmpDir();
      await fs.writeFile(path.join(tmpDir, 'spec.md'), 'goal: build widget', 'utf8');
      // ask fn that throws if called for the spec question — worker/mode may still use ask
      // We provide --worker/--observer/--mode so ONLY the spec question would ask
      const noSpecAsk: AskFn = async (question) => {
        if (question.includes('bless existing')) throw new Error('ask should not be called for spec with --bless-spec');
        return '';
      };
      const logs: string[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation((msg: string) => { logs.push(msg); });
      try {
        const program = makeProgram(undefined, noSpecAsk);
        await program.parseAsync([
          'node', 'tribunal', 'init',
          '--repo', tmpDir,
          '--worker', 'claude', '--observer', 'codex', '--mode', 'approval',
          '--bless-spec',
        ]);
      } finally {
        spy.mockRestore();
      }
      const blessedFile = blessedPath(tmpDir);
      const blessedContent = await fs.readFile(blessedFile, 'utf8');
      expect(blessedContent).toContain('build widget');
      expect(logs.join('\n')).toMatch(/blessed spec\.md as standing intent/);
    });

    it('init with --no-bless-spec flag skips blessing without asking', async () => {
      tmpDir = await makeTmpDir();
      await fs.writeFile(path.join(tmpDir, 'spec.md'), 'goal: build widget', 'utf8');
      const noSpecAsk: AskFn = async (question) => {
        if (question.includes('bless existing')) throw new Error('ask should not be called for spec with --no-bless-spec');
        return '';
      };
      const logs: string[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation((msg: string) => { logs.push(msg); });
      try {
        const program = makeProgram(undefined, noSpecAsk);
        await program.parseAsync([
          'node', 'tribunal', 'init',
          '--repo', tmpDir,
          '--worker', 'claude', '--observer', 'codex', '--mode', 'approval',
          '--no-bless-spec',
        ]);
      } finally {
        spy.mockRestore();
      }
      const blessedFile = blessedPath(tmpDir);
      await expect(fs.access(blessedFile)).rejects.toThrow();
      expect(logs.join('\n')).toMatch(/skipped blessing spec\.md/);
    });

    it('init with no spec.md does not ask the spec question', async () => {
      tmpDir = await makeTmpDir();
      // no spec.md written
      let specQuestionAsked = false;
      const fakeAsk: AskFn = async (question) => {
        if (question.includes('bless existing')) specQuestionAsked = true;
        return '';
      };
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        const program = makeProgram(undefined, fakeAsk);
        await program.parseAsync(['node', 'tribunal', 'init', '--repo', tmpDir]);
      } finally {
        spy.mockRestore();
      }
      expect(specQuestionAsked).toBe(false);
    });

    it('init with pre-existing blessed.md does not ask the spec question', async () => {
      tmpDir = await makeTmpDir();
      await fs.writeFile(path.join(tmpDir, 'spec.md'), 'goal: something', 'utf8');
      // Pre-create blessed.md
      await fs.mkdir(path.join(tmpDir, '.tribunal'), { recursive: true });
      await fs.writeFile(path.join(tmpDir, '.tribunal', 'blessed.md'), 'prior blessing', 'utf8');
      let specQuestionAsked = false;
      const fakeAsk: AskFn = async (question) => {
        if (question.includes('bless existing')) specQuestionAsked = true;
        return '';
      };
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        const program = makeProgram(undefined, fakeAsk);
        await program.parseAsync(['node', 'tribunal', 'init', '--repo', tmpDir,
          '--worker', 'claude', '--observer', 'codex', '--mode', 'approval']);
      } finally {
        spy.mockRestore();
      }
      expect(specQuestionAsked).toBe(false);
      // blessed.md should still have old content (not re-blessed)
      const blessedContent = await fs.readFile(path.join(tmpDir, '.tribunal', 'blessed.md'), 'utf8');
      expect(blessedContent).toContain('prior blessing');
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

  describe('approve command', () => {
    let tmpDir: string;

    afterEach(async () => {
      if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true });
    });

    it('happy path: approve reads file and writes blessed.md with correct output', async () => {
      tmpDir = await makeTmpDir();
      // Create a source file to bless
      const sourceFile = path.join(tmpDir, 'spec.md');
      const content = 'goal: add rate limiting\n\nacceptance criteria:\n- should limit requests\n- should return 429';
      await fs.writeFile(sourceFile, content, 'utf8');

      const logs: string[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation((msg: string) => { logs.push(msg); });

      try {
        const program = makeProgram();
        await program.parseAsync(['node', 'tribunal', 'approve', 'spec.md', '--repo', tmpDir]);
      } finally {
        spy.mockRestore();
      }

      // Check that blessed.md was written
      const blessedMd = path.join(tmpDir, '.tribunal', 'blessed.md');
      const blessed = await fs.readFile(blessedMd, 'utf8');
      expect(blessed).toMatch(/<!-- blessed from/);
      expect(blessed).toContain('add rate limiting');

      // Check the console output
      const output = logs.join('\n');
      expect(output).toMatch(/blessed spec\.md as standing intent \(\d+ lines\)/);
    });

    it('approve with missing file rejects with "cannot read <file>"', async () => {
      tmpDir = await makeTmpDir();

      const program = makeProgram();
      await expect(
        program.parseAsync(['node', 'tribunal', 'approve', 'nonexistent.md', '--repo', tmpDir]),
      ).rejects.toThrow(/cannot read nonexistent\.md/i);
    });

    it('approve with empty file rejects with "<file> is empty"', async () => {
      tmpDir = await makeTmpDir();
      const emptyFile = path.join(tmpDir, 'empty.md');
      await fs.writeFile(emptyFile, '', 'utf8');

      const program = makeProgram();
      await expect(
        program.parseAsync(['node', 'tribunal', 'approve', 'empty.md', '--repo', tmpDir]),
      ).rejects.toThrow(/empty\.md is empty/i);
    });

    it('approve with whitespace-only file rejects with "<file> is empty"', async () => {
      tmpDir = await makeTmpDir();
      const whitespaceFile = path.join(tmpDir, 'whitespace.md');
      await fs.writeFile(whitespaceFile, '   \n\n  ', 'utf8');

      const program = makeProgram();
      await expect(
        program.parseAsync(['node', 'tribunal', 'approve', 'whitespace.md', '--repo', tmpDir]),
      ).rejects.toThrow(/whitespace\.md is empty/i);
    });

    it('approve defaults --repo to cwd', async () => {
      tmpDir = await makeTmpDir();
      const sourceFile = path.join(tmpDir, 'spec.md');
      await fs.writeFile(sourceFile, 'content', 'utf8');

      const logs: string[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation((msg: string) => { logs.push(msg); });

      try {
        // Don't provide --repo, should default to cwd
        // We'll change to tmpDir and approve a relative path
        const originalCwd = process.cwd();
        try {
          process.chdir(tmpDir);
          const program = makeProgram();
          await program.parseAsync(['node', 'tribunal', 'approve', 'spec.md']);
        } finally {
          process.chdir(originalCwd);
        }
      } finally {
        spy.mockRestore();
      }

      const blessedMd = path.join(tmpDir, '.tribunal', 'blessed.md');
      const blessed = await fs.readFile(blessedMd, 'utf8');
      expect(blessed).toContain('content');
    });

    it('re-approve replaces previous blessed content', async () => {
      tmpDir = await makeTmpDir();

      const spec1 = path.join(tmpDir, 'spec.md');
      await fs.writeFile(spec1, 'first version', 'utf8');

      const logs: string[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

      try {
        const program = makeProgram();
        await program.parseAsync(['node', 'tribunal', 'approve', 'spec.md', '--repo', tmpDir]);

        // Update the file
        await fs.writeFile(spec1, 'second version\nwith more lines', 'utf8');

        // Approve again
        await program.parseAsync(['node', 'tribunal', 'approve', 'spec.md', '--repo', tmpDir]);
      } finally {
        spy.mockRestore();
      }

      const blessed = await fs.readFile(path.join(tmpDir, '.tribunal', 'blessed.md'), 'utf8');
      expect(blessed).toContain('second version');
      expect(blessed).not.toContain('first version');
    });

    it('prints line count in the blessed message', async () => {
      tmpDir = await makeTmpDir();
      const sourceFile = path.join(tmpDir, 'spec.md');
      const content = 'line 1\nline 2\nline 3';
      await fs.writeFile(sourceFile, content, 'utf8');

      const logs: string[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation((msg: string) => { logs.push(msg); });

      try {
        const program = makeProgram();
        await program.parseAsync(['node', 'tribunal', 'approve', 'spec.md', '--repo', tmpDir]);
      } finally {
        spy.mockRestore();
      }

      const output = logs.join('\n');
      expect(output).toMatch(/blessed spec\.md as standing intent \(3 lines\)/);
    });
  });
});
