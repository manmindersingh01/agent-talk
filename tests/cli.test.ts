import { describe, it, expect, vi, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { execa } from 'execa';
import { makeProgram, type RunFn, type AskFn, type StartWatchFn, type LaunchChatFn, type ReadStdinFn, type RunAuditFn, type RunReviewFn, type RunPushFn, type RunShipFn } from '../src/cli.js';
import type { RunOptions, RunOutcome } from '../src/conductor.js';
import { configPath, loadConfig } from '../src/config.js';
import { blessedPath, blessedDirPath } from '../src/blessed.js';
import { intentPath } from '../src/intent.js';
import { TRIBUNAL_BLOCK_BEGIN, TRIBUNAL_BLOCK_END } from '../src/onboard.js';
import { makeTempRepo, cleanup } from './helpers/tempRepo.js';
import { historyPath } from '../src/history.js';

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

    it('init with committed spec.md and ask returning "" blesses spec.md and prints line', async () => {
      // Need a real git repo so trackedFiles (git ls-files) works
      tmpDir = await makeTempRepo();
      // Commit spec.md so it appears in git ls-files
      await fs.writeFile(path.join(tmpDir, 'spec.md'), 'goal: build something\nscope: wide', 'utf8');
      await execa('git', ['-C', tmpDir, 'add', 'spec.md']);
      await execa('git', ['-C', tmpDir, 'commit', '-q', '-m', 'add spec']);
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
      // Tree-blessed file must exist at .tribunal/blessed/spec.md
      const blessedTreeFile = path.join(blessedDirPath(tmpDir), 'spec.md');
      const blessedContent = await fs.readFile(blessedTreeFile, 'utf8');
      expect(blessedContent).toContain('build something');
      // printed each path then blessed N
      expect(logs.join('\n')).toMatch(/  - spec\.md/);
      expect(logs.join('\n')).toMatch(/blessed 1 spec file\(s\) as standing intent/);
    });

    it('init with committed spec.md and ask returning "n" skips blessing and prints skip line', async () => {
      tmpDir = await makeTempRepo();
      await fs.writeFile(path.join(tmpDir, 'spec.md'), 'goal: something', 'utf8');
      await execa('git', ['-C', tmpDir, 'add', 'spec.md']);
      await execa('git', ['-C', tmpDir, 'commit', '-q', '-m', 'add spec']);
      // ask returns '' for worker/mode but 'n' for the spec blessing question
      const fakeAsk: AskFn = async (question) => {
        // The spec question mentions 'bless these'
        if (question.includes('bless these')) return 'n';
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
      // Tree blessed dir must NOT have spec.md
      const blessedTreeFile = path.join(blessedDirPath(tmpDir), 'spec.md');
      await expect(fs.access(blessedTreeFile)).rejects.toThrow();
      expect(logs.join('\n')).toMatch(/skipped blessing/);
    });

    it('init with --bless-spec flag blesses without calling ask for the spec question', async () => {
      tmpDir = await makeTempRepo();
      await fs.writeFile(path.join(tmpDir, 'spec.md'), 'goal: build widget', 'utf8');
      await execa('git', ['-C', tmpDir, 'add', 'spec.md']);
      await execa('git', ['-C', tmpDir, 'commit', '-q', '-m', 'add spec']);
      // ask fn that throws if called for the spec question
      const noSpecAsk: AskFn = async (question) => {
        if (question.includes('bless these')) throw new Error('ask should not be called for spec with --bless-spec');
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
      const blessedTreeFile = path.join(blessedDirPath(tmpDir), 'spec.md');
      const blessedContent = await fs.readFile(blessedTreeFile, 'utf8');
      expect(blessedContent).toContain('build widget');
      expect(logs.join('\n')).toMatch(/blessed 1 spec file\(s\) as standing intent/);
    });

    it('init with --no-bless-spec flag skips blessing without asking', async () => {
      tmpDir = await makeTempRepo();
      await fs.writeFile(path.join(tmpDir, 'spec.md'), 'goal: build widget', 'utf8');
      await execa('git', ['-C', tmpDir, 'add', 'spec.md']);
      await execa('git', ['-C', tmpDir, 'commit', '-q', '-m', 'add spec']);
      const noSpecAsk: AskFn = async (question) => {
        if (question.includes('bless these')) throw new Error('ask should not be called for spec with --no-bless-spec');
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
      const blessedTreeFile = path.join(blessedDirPath(tmpDir), 'spec.md');
      await expect(fs.access(blessedTreeFile)).rejects.toThrow();
      expect(logs.join('\n')).toMatch(/skipped blessing/);
    });

    it('init with no tracked spec files does not ask the spec question', async () => {
      // Use a real git repo but do NOT commit any spec.md
      tmpDir = await makeTempRepo();
      // Write spec.md to disk but do NOT commit it — so ls-files won't see it
      await fs.writeFile(path.join(tmpDir, 'spec.md'), 'goal: something', 'utf8');
      let specQuestionAsked = false;
      const fakeAsk: AskFn = async (question) => {
        if (question.includes('bless these')) specQuestionAsked = true;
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

    it('init with standing intent already present does not ask the spec question', async () => {
      tmpDir = await makeTempRepo();
      // Commit spec.md
      await fs.writeFile(path.join(tmpDir, 'spec.md'), 'goal: something', 'utf8');
      await execa('git', ['-C', tmpDir, 'add', 'spec.md']);
      await execa('git', ['-C', tmpDir, 'commit', '-q', '-m', 'add spec']);
      // Pre-create legacy blessed.md (which loadStandingIntent will find)
      await fs.mkdir(path.join(tmpDir, '.tribunal'), { recursive: true });
      await fs.writeFile(path.join(tmpDir, '.tribunal', 'blessed.md'), 'prior blessing', 'utf8');
      let specQuestionAsked = false;
      const fakeAsk: AskFn = async (question) => {
        if (question.includes('bless these')) specQuestionAsked = true;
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

    it('nested docs/superpowers/specs/a.md discovered with default patterns, blessed on "" answer', async () => {
      tmpDir = await makeTempRepo();
      // Create and commit a nested spec file
      await fs.mkdir(path.join(tmpDir, 'docs', 'superpowers', 'specs'), { recursive: true });
      await fs.writeFile(
        path.join(tmpDir, 'docs', 'superpowers', 'specs', 'a.md'),
        '# Nested spec\ngoal: test nested discovery',
        'utf8',
      );
      await execa('git', ['-C', tmpDir, 'add', '-A']);
      await execa('git', ['-C', tmpDir, 'commit', '-q', '-m', 'add nested spec']);
      const fakeAsk: AskFn = async () => '';
      const logs: string[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation((msg: string) => { logs.push(msg); });
      try {
        const program = makeProgram(undefined, fakeAsk);
        await program.parseAsync(['node', 'tribunal', 'init', '--repo', tmpDir,
          '--worker', 'claude', '--observer', 'codex', '--mode', 'approval']);
      } finally {
        spy.mockRestore();
      }
      // The nested file must be found and blessed in the tree store
      const blessedTreeFile = path.join(blessedDirPath(tmpDir), 'docs/superpowers/specs/a.md');
      const blessedContent = await fs.readFile(blessedTreeFile, 'utf8');
      expect(blessedContent).toContain('Nested spec');
      expect(logs.join('\n')).toMatch(/  - docs\/superpowers\/specs\/a\.md/);
      expect(logs.join('\n')).toMatch(/blessed 1 spec file\(s\) as standing intent/);
    });

    it('--spec-patterns wiki/**/*.md discovers only wiki files and saves patterns to config', async () => {
      tmpDir = await makeTempRepo();
      // Commit a wiki spec file
      await fs.mkdir(path.join(tmpDir, 'wiki'), { recursive: true });
      await fs.writeFile(path.join(tmpDir, 'wiki', 'overview.md'), '# wiki overview', 'utf8');
      // Also commit spec.md — should NOT be discovered under wiki pattern
      await fs.writeFile(path.join(tmpDir, 'spec.md'), '# root spec', 'utf8');
      await execa('git', ['-C', tmpDir, 'add', '-A']);
      await execa('git', ['-C', tmpDir, 'commit', '-q', '-m', 'add wiki + spec']);
      const fakeAsk: AskFn = async () => '';
      const logs: string[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation((msg: string) => { logs.push(msg); });
      try {
        const program = makeProgram(undefined, fakeAsk);
        await program.parseAsync([
          'node', 'tribunal', 'init',
          '--repo', tmpDir,
          '--worker', 'claude', '--observer', 'codex', '--mode', 'approval',
          '--spec-patterns', 'wiki/**/*.md',
        ]);
      } finally {
        spy.mockRestore();
      }
      // Patterns saved to config
      const config = await loadConfig(tmpDir);
      expect(config?.specPatterns).toEqual(['wiki/**/*.md']);
      // wiki file blessed
      const blessedTreeFile = path.join(blessedDirPath(tmpDir), 'wiki/overview.md');
      const blessedContent = await fs.readFile(blessedTreeFile, 'utf8');
      expect(blessedContent).toContain('wiki overview');
      // spec.md NOT listed in discovery output
      expect(logs.join('\n')).not.toContain('spec.md');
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

  // ─── log command ──────────────────────────────────────────────────────────
  describe('log command', () => {
    let tmpRepo: string;

    afterEach(async () => {
      if (tmpRepo) await fs.rm(tmpRepo, { recursive: true, force: true });
    });

    async function addCommit(repoDir: string, message: string): Promise<string> {
      const file = path.join(repoDir, `f-${Date.now()}.txt`);
      await fs.writeFile(file, message, 'utf8');
      await execa('git', ['-C', repoDir, 'add', '-A']);
      await execa('git', ['-C', repoDir, 'commit', '-q', '-m', message]);
      const { stdout } = await execa('git', ['-C', repoDir, 'rev-parse', 'HEAD']);
      return stdout.trim();
    }

    async function writeHistory(repoDir: string, lines: unknown[]): Promise<void> {
      const filePath = historyPath(repoDir);
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8');
    }

    it('prints a badge line per commit and a footer with baseline', async () => {
      tmpRepo = await makeTempRepo();
      const sha1 = await addCommit(tmpRepo, 'feat: first');
      const sha2 = await addCommit(tmpRepo, 'fix: second');

      await writeHistory(tmpRepo, [
        { head: sha1, verdict: 'PASS', intentSource: 'distilled', at: '2026-01-01T00:00:00.000Z' },
        { head: sha2, verdict: 'OBJECTION', intentSource: 'raw', at: '2026-01-02T00:00:00.000Z' },
      ]);
      // write a state.json with baselineRef pointing to sha1
      await fs.mkdir(path.join(tmpRepo, '.tribunal'), { recursive: true });
      await fs.writeFile(
        path.join(tmpRepo, '.tribunal', 'state.json'),
        JSON.stringify({ baselineRef: sha1 }),
        'utf8',
      );

      const logs: string[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation((msg: string) => { logs.push(msg); });
      try {
        const program = makeProgram();
        await program.parseAsync(['node', 'tribunal', 'log', '--repo', tmpRepo]);
      } finally {
        spy.mockRestore();
      }

      const output = logs.join('\n');
      // sha2 is newest — should show ⚠ badge (OBJECTION, no arbitration)
      expect(output).toContain('⚠');
      // sha1 — should show ✅ badge (PASS)
      expect(output).toContain('✅');
      // footer should mention verified baseline
      expect(output).toContain('verified baseline');
    });

    it('shows — badge for commits with no case', async () => {
      tmpRepo = await makeTempRepo();
      await addCommit(tmpRepo, 'undocumented commit');
      // no history.jsonl at all

      const logs: string[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation((msg: string) => { logs.push(msg); });
      try {
        const program = makeProgram();
        await program.parseAsync(['node', 'tribunal', 'log', '--repo', tmpRepo]);
      } finally {
        spy.mockRestore();
      }

      const output = logs.join('\n');
      expect(output).toContain('—');
      expect(output).toContain('(none)');
    });

    it('shows ✖ badge for commits with error', async () => {
      tmpRepo = await makeTempRepo();
      const sha = await addCommit(tmpRepo, 'errored commit');

      await writeHistory(tmpRepo, [
        { head: sha, error: 'some error', at: '2026-01-01T00:00:00.000Z' },
      ]);

      const logs: string[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation((msg: string) => { logs.push(msg); });
      try {
        const program = makeProgram();
        await program.parseAsync(['node', 'tribunal', 'log', '--repo', tmpRepo]);
      } finally {
        spy.mockRestore();
      }

      const output = logs.join('\n');
      expect(output).toContain('✖');
    });

    it('shows s badge for skippedByUser commits', async () => {
      tmpRepo = await makeTempRepo();
      const sha = await addCommit(tmpRepo, 'skipped commit');

      await writeHistory(tmpRepo, [
        { head: sha, skippedByUser: true, at: '2026-01-01T00:00:00.000Z' },
      ]);

      const logs: string[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation((msg: string) => { logs.push(msg); });
      try {
        const program = makeProgram();
        await program.parseAsync(['node', 'tribunal', 'log', '--repo', tmpRepo]);
      } finally {
        spy.mockRestore();
      }

      const output = logs.join('\n');
      expect(output).toContain('s');
    });

    it('shows ⚠* when OBJECTION has been arbitrated', async () => {
      tmpRepo = await makeTempRepo();
      const sha = await addCommit(tmpRepo, 'objected commit');

      await writeHistory(tmpRepo, [
        { head: sha, verdict: 'OBJECTION', at: '2026-01-01T00:00:00.000Z' },
        { type: 'arbitration', head: sha, ruling: 'noise', at: '2026-01-02T00:00:00.000Z' },
      ]);

      const logs: string[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation((msg: string) => { logs.push(msg); });
      try {
        const program = makeProgram();
        await program.parseAsync(['node', 'tribunal', 'log', '--repo', tmpRepo]);
      } finally {
        spy.mockRestore();
      }

      const output = logs.join('\n');
      expect(output).toContain('⚠*');
    });

    it('--limit caps the number of rows', async () => {
      tmpRepo = await makeTempRepo();
      await addCommit(tmpRepo, 'commit one');
      await addCommit(tmpRepo, 'commit two');
      await addCommit(tmpRepo, 'commit three');

      const logs: string[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation((msg: string) => { logs.push(msg); });
      try {
        const program = makeProgram();
        await program.parseAsync(['node', 'tribunal', 'log', '--repo', tmpRepo, '--limit', '2']);
      } finally {
        spy.mockRestore();
      }

      // count non-empty, non-footer lines (the commit rows)
      const commitLines = logs.filter((l) => l.trim().length > 0 && !l.includes('verified baseline'));
      expect(commitLines.length).toBeLessThanOrEqual(2);
    });

    it('footer shows (none) and no count when no state file', async () => {
      tmpRepo = await makeTempRepo();
      await addCommit(tmpRepo, 'some commit');
      // no state.json

      const logs: string[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation((msg: string) => { logs.push(msg); });
      try {
        const program = makeProgram();
        await program.parseAsync(['node', 'tribunal', 'log', '--repo', tmpRepo]);
      } finally {
        spy.mockRestore();
      }

      const output = logs.join('\n');
      expect(output).toContain('verified baseline: (none)');
    });

    it('subject is clipped to 60 characters', async () => {
      tmpRepo = await makeTempRepo();
      const longSubject = 'a'.repeat(80);
      await addCommit(tmpRepo, longSubject);

      const logs: string[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation((msg: string) => { logs.push(msg); });
      try {
        const program = makeProgram();
        await program.parseAsync(['node', 'tribunal', 'log', '--repo', tmpRepo]);
      } finally {
        spy.mockRestore();
      }

      // The full 80-char subject should NOT appear verbatim
      const output = logs.join('\n');
      expect(output).not.toContain(longSubject);
      // The first 60 chars should appear (possibly followed by clip indicator)
      expect(output).toContain('a'.repeat(60));
    });
  });

  // ─── audit command ────────────────────────────────────────────────────────
  describe('audit command', () => {
    it('routes `audit abc123 --repo X` to the injected runAuditImpl with (X, "abc123")', async () => {
      const calls: Array<{ repoDir: string; commitish: string }> = [];
      const fakeRunAudit: RunAuditFn = async (repoDir, commitish, _deps) => {
        calls.push({ repoDir, commitish });
        return { verdict: 'PASS' };
      };
      const program = makeProgram(undefined, undefined, undefined, undefined, undefined, fakeRunAudit);
      await program.parseAsync(['node', 'tribunal', 'audit', 'abc123', '--repo', '/some/repo']);
      expect(calls).toHaveLength(1);
      expect(calls[0]!.repoDir).toBe('/some/repo');
      expect(calls[0]!.commitish).toBe('abc123');
    });

    it('routes `audit a..b --repo X` with the range as the commitish', async () => {
      const calls: Array<{ repoDir: string; commitish: string }> = [];
      const fakeRunAudit: RunAuditFn = async (repoDir, commitish, _deps) => {
        calls.push({ repoDir, commitish });
        return { verdict: 'PASS' };
      };
      const program = makeProgram(undefined, undefined, undefined, undefined, undefined, fakeRunAudit);
      await program.parseAsync(['node', 'tribunal', 'audit', 'abc123..def456', '--repo', '/repo']);
      expect(calls[0]!.commitish).toBe('abc123..def456');
    });
  });

  // ─── review command ───────────────────────────────────────────────────────
  describe('review command', () => {
    it('routes `review --repo X` to the injected runReviewImpl with (X, null)', async () => {
      const calls: Array<{ repoDir: string; sinceRef: string | null }> = [];
      const fakeRunReview: RunReviewFn = async (repoDir, sinceRef, _deps) => {
        calls.push({ repoDir, sinceRef });
      };
      const program = makeProgram(undefined, undefined, undefined, undefined, undefined, undefined, fakeRunReview);
      await program.parseAsync(['node', 'tribunal', 'review', '--repo', '/some/repo']);
      expect(calls).toHaveLength(1);
      expect(calls[0]!.repoDir).toBe('/some/repo');
      expect(calls[0]!.sinceRef).toBeNull();
    });

    it('routes `review --since abc123 --repo X` with sinceRef="abc123"', async () => {
      const calls: Array<{ repoDir: string; sinceRef: string | null }> = [];
      const fakeRunReview: RunReviewFn = async (repoDir, sinceRef, _deps) => {
        calls.push({ repoDir, sinceRef });
      };
      const program = makeProgram(undefined, undefined, undefined, undefined, undefined, undefined, fakeRunReview);
      await program.parseAsync(['node', 'tribunal', 'review', '--repo', '/my/repo', '--since', 'abc123']);
      expect(calls[0]!.sinceRef).toBe('abc123');
      expect(calls[0]!.repoDir).toBe('/my/repo');
    });
  });

  // ─── push command ─────────────────────────────────────────────────────────
  describe('push command', () => {
    afterEach(() => {
      // Always reset exitCode after push tests — the gate sets it to 1 on refusal
      process.exitCode = 0;
    });

    it('routes `push --repo X` to the injected runPushImpl with (X, {remote:"origin", branch:null, force:false})', async () => {
      const calls: Array<{ repoDir: string; opts: { remote: string; branch: string | null; force: boolean } }> = [];
      const fakePush: RunPushFn = async (repoDir, opts, _deps) => {
        calls.push({ repoDir, opts });
        return true;
      };
      const program = makeProgram(undefined, undefined, undefined, undefined, undefined, undefined, undefined, fakePush);
      await program.parseAsync(['node', 'tribunal', 'push', '--repo', '/some/repo']);
      expect(calls).toHaveLength(1);
      expect(calls[0]!.repoDir).toBe('/some/repo');
      expect(calls[0]!.opts.remote).toBe('origin');
      expect(calls[0]!.opts.branch).toBeNull();
      expect(calls[0]!.opts.force).toBe(false);
    });

    it('routes `push --remote upstream --branch feat/x --force` with parsed opts', async () => {
      const calls: Array<{ opts: { remote: string; branch: string | null; force: boolean } }> = [];
      const fakePush: RunPushFn = async (_repoDir, opts, _deps) => {
        calls.push({ opts });
        return true;
      };
      const program = makeProgram(undefined, undefined, undefined, undefined, undefined, undefined, undefined, fakePush);
      await program.parseAsync([
        'node', 'tribunal', 'push',
        '--repo', '/repo',
        '--remote', 'upstream',
        '--branch', 'feat/x',
        '--force',
      ]);
      expect(calls[0]!.opts.remote).toBe('upstream');
      expect(calls[0]!.opts.branch).toBe('feat/x');
      expect(calls[0]!.opts.force).toBe(true);
    });

    it('returns-false sets process.exitCode to 1', async () => {
      const fakePush: RunPushFn = async () => false;
      const program = makeProgram(undefined, undefined, undefined, undefined, undefined, undefined, undefined, fakePush);
      await program.parseAsync(['node', 'tribunal', 'push', '--repo', '/repo']);
      expect(process.exitCode).toBe(1);
      // Reset so the afterEach is explicit but harmless
      process.exitCode = 0;
    });

    it('returns-true does NOT set process.exitCode to 1', async () => {
      process.exitCode = 0;
      const fakePush: RunPushFn = async () => true;
      const program = makeProgram(undefined, undefined, undefined, undefined, undefined, undefined, undefined, fakePush);
      await program.parseAsync(['node', 'tribunal', 'push', '--repo', '/repo']);
      expect(process.exitCode).not.toBe(1);
    });

    it('defaults --remote to "origin" when not specified', async () => {
      const calls: Array<{ opts: { remote: string } }> = [];
      const fakePush: RunPushFn = async (_repoDir, opts, _deps) => {
        calls.push({ opts });
        return true;
      };
      const program = makeProgram(undefined, undefined, undefined, undefined, undefined, undefined, undefined, fakePush);
      await program.parseAsync(['node', 'tribunal', 'push', '--repo', '/repo']);
      expect(calls[0]!.opts.remote).toBe('origin');
    });
  });

  // ─── init auto-commit ────────────────────────────────────────────────────
  describe('init auto-commit', () => {
    let tmpDir: string;
    afterEach(async () => {
      if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true });
    });

    it('--commit-onboarding commits dirty onboarding files, git log contains chore message', async () => {
      tmpDir = await makeTempRepo();
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        const program = makeProgram(undefined, async () => '');
        await program.parseAsync([
          'node', 'tribunal', 'init',
          '--repo', tmpDir,
          '--worker', 'claude', '--observer', 'codex', '--mode', 'approval',
          '--commit-onboarding',
        ]);
      } finally {
        spy.mockRestore();
      }
      // git log should contain the chore commit message
      const { stdout } = await execa('git', ['-C', tmpDir, 'log', '--oneline', '-1']);
      expect(stdout).toContain('chore: add tribunal verification gate');
    });

    it('--commit-onboarding prints the committed sha message', async () => {
      tmpDir = await makeTempRepo();
      const logs: string[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation((msg: string) => { logs.push(msg); });
      try {
        const program = makeProgram(undefined, async () => '');
        await program.parseAsync([
          'node', 'tribunal', 'init',
          '--repo', tmpDir,
          '--worker', 'claude', '--observer', 'codex', '--mode', 'approval',
          '--commit-onboarding',
        ]);
      } finally {
        spy.mockRestore();
      }
      expect(logs.join('\n')).toMatch(/committed onboarding files/);
    });

    it('--no-commit-onboarding skips commit even when files are dirty', async () => {
      tmpDir = await makeTempRepo();
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        const program = makeProgram(undefined, async () => '');
        await program.parseAsync([
          'node', 'tribunal', 'init',
          '--repo', tmpDir,
          '--worker', 'claude', '--observer', 'codex', '--mode', 'approval',
          '--no-commit-onboarding',
        ]);
      } finally {
        spy.mockRestore();
      }
      // git log HEAD should still be the initial 'init' commit, not a chore commit
      const { stdout } = await execa('git', ['-C', tmpDir, 'log', '--oneline', '-1']);
      expect(stdout).not.toContain('chore:');
    });

    it('ask "" commits when prompted', async () => {
      tmpDir = await makeTempRepo();
      const logs: string[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation((msg: string) => { logs.push(msg); });
      try {
        // ask returns '' for all (agent/mode prompts default, commit question defaults to y)
        const fakeAsk: AskFn = async () => '';
        const program = makeProgram(undefined, fakeAsk);
        await program.parseAsync([
          'node', 'tribunal', 'init',
          '--repo', tmpDir,
          '--worker', 'claude', '--observer', 'codex', '--mode', 'approval',
        ]);
      } finally {
        spy.mockRestore();
      }
      const { stdout } = await execa('git', ['-C', tmpDir, 'log', '--oneline', '-1']);
      expect(stdout).toContain('chore: add tribunal verification gate');
    });

    it('fresh repo with no HEAD — prints note to commit manually, no crash', async () => {
      // Create a fresh dir with git init but NO commits (no HEAD yet)
      tmpDir = path.join(os.tmpdir(), `tribunal-nohead-${randomUUID().slice(0, 8)}`);
      await fs.mkdir(tmpDir, { recursive: true });
      await execa('git', ['-C', tmpDir, 'init', '-q', '-b', 'main']);
      await execa('git', ['-C', tmpDir, 'config', 'user.email', 'test@example.com']);
      await execa('git', ['-C', tmpDir, 'config', 'user.name', 'Test']);
      const logs: string[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation((msg: string) => { logs.push(msg); });
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const program = makeProgram(undefined, async () => '');
        // should not throw
        await expect(
          program.parseAsync([
            'node', 'tribunal', 'init',
            '--repo', tmpDir,
            '--worker', 'claude', '--observer', 'codex', '--mode', 'approval',
          ])
        ).resolves.toBeDefined();
      } finally {
        spy.mockRestore();
        warnSpy.mockRestore();
      }
      // Should print a note about committing manually (or similar message)
      expect(logs.join('\n')).toMatch(/commit|manually/i);
    });

    it('.tribunal directory is NOT included in the onboarding commit', async () => {
      tmpDir = await makeTempRepo();
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        const program = makeProgram(undefined, async () => '');
        await program.parseAsync([
          'node', 'tribunal', 'init',
          '--repo', tmpDir,
          '--worker', 'claude', '--observer', 'codex', '--mode', 'approval',
          '--commit-onboarding',
        ]);
      } finally {
        spy.mockRestore();
      }
      // Show files in the chore commit — .tribunal/ files must not appear
      const { stdout } = await execa('git', ['-C', tmpDir, 'show', '--name-only', '--format=', 'HEAD']);
      const committedFiles = stdout.trim().split('\n').filter(Boolean);
      expect(committedFiles.every((f: string) => !f.startsWith('.tribunal'))).toBe(true);
    });
  });

  // ─── log logSrc abbreviation + --limit validation ─────────────────────────
  describe('log logSrc abbreviation', () => {
    let tmpRepo: string;

    afterEach(async () => {
      if (tmpRepo) await fs.rm(tmpRepo, { recursive: true, force: true });
    });

    async function addCommitWithHistory(repoDir: string, sha: string, intentSource: string): Promise<void> {
      const filePath = historyPath(repoDir);
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      const record = { head: sha, verdict: 'PASS', intentSource, at: '2026-01-01T00:00:00.000Z' };
      await fs.appendFile(filePath, JSON.stringify(record) + '\n', 'utf8');
    }

    it('shows "distilled" for intentSource "user-prompts (distilled)"', async () => {
      tmpRepo = await makeTempRepo();
      // Need a helper to add commit
      const file = path.join(tmpRepo, `f-${Date.now()}.txt`);
      await fs.writeFile(file, 'content', 'utf8');
      await execa('git', ['-C', tmpRepo, 'add', '-A']);
      await execa('git', ['-C', tmpRepo, 'commit', '-q', '-m', 'test commit']);
      const { stdout } = await execa('git', ['-C', tmpRepo, 'rev-parse', 'HEAD']);
      const sha = stdout.trim();
      await addCommitWithHistory(tmpRepo, sha, 'user-prompts (distilled)');

      const logs: string[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation((msg: string) => { logs.push(msg); });
      try {
        const program = makeProgram();
        await program.parseAsync(['node', 'tribunal', 'log', '--repo', tmpRepo]);
      } finally {
        spy.mockRestore();
      }
      // The output line for that commit should contain 'distilled' (not the long form)
      const commitLine = logs.find((l) => l.includes(sha.slice(0, 7)));
      expect(commitLine).toBeTruthy();
      expect(commitLine).toContain('distilled');
      expect(commitLine).not.toContain('user-prompts');
    });

    it('shows "raw" for intentSource "user-prompts (raw fallback)"', async () => {
      tmpRepo = await makeTempRepo();
      const file = path.join(tmpRepo, `f-${Date.now()}.txt`);
      await fs.writeFile(file, 'content', 'utf8');
      await execa('git', ['-C', tmpRepo, 'add', '-A']);
      await execa('git', ['-C', tmpRepo, 'commit', '-q', '-m', 'test commit']);
      const { stdout } = await execa('git', ['-C', tmpRepo, 'rev-parse', 'HEAD']);
      const sha = stdout.trim();
      await addCommitWithHistory(tmpRepo, sha, 'user-prompts (raw fallback)');

      const logs: string[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation((msg: string) => { logs.push(msg); });
      try {
        const program = makeProgram();
        await program.parseAsync(['node', 'tribunal', 'log', '--repo', tmpRepo]);
      } finally {
        spy.mockRestore();
      }
      const commitLine = logs.find((l) => l.includes(sha.slice(0, 7)));
      expect(commitLine).toContain('raw');
      expect(commitLine).not.toContain('user-prompts');
    });

    it('shows "commits" for intentSource "commit-messages (fallback)"', async () => {
      tmpRepo = await makeTempRepo();
      const file = path.join(tmpRepo, `f-${Date.now()}.txt`);
      await fs.writeFile(file, 'content', 'utf8');
      await execa('git', ['-C', tmpRepo, 'add', '-A']);
      await execa('git', ['-C', tmpRepo, 'commit', '-q', '-m', 'test commit']);
      const { stdout } = await execa('git', ['-C', tmpRepo, 'rev-parse', 'HEAD']);
      const sha = stdout.trim();
      await addCommitWithHistory(tmpRepo, sha, 'commit-messages (fallback)');

      const logs: string[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation((msg: string) => { logs.push(msg); });
      try {
        const program = makeProgram();
        await program.parseAsync(['node', 'tribunal', 'log', '--repo', tmpRepo]);
      } finally {
        spy.mockRestore();
      }
      const commitLine = logs.find((l) => l.includes(sha.slice(0, 7)));
      expect(commitLine).toContain('commits');
      expect(commitLine).not.toContain('commit-messages');
    });

    it('--limit abc throws with /positive integer/', async () => {
      tmpRepo = await makeTempRepo();
      const program = makeProgram();
      await expect(
        program.parseAsync(['node', 'tribunal', 'log', '--repo', tmpRepo, '--limit', 'abc'])
      ).rejects.toThrow(/positive integer/i);
    });

    it('--limit 0 throws with /positive integer/', async () => {
      tmpRepo = await makeTempRepo();
      const program = makeProgram();
      await expect(
        program.parseAsync(['node', 'tribunal', 'log', '--repo', tmpRepo, '--limit', '0'])
      ).rejects.toThrow(/positive integer/i);
    });
  });

  // ─── ship command ──────────────────────────────────────────────────────────
  describe('ship command', () => {
    afterEach(() => {
      // Always reset exitCode after ship tests — the gate sets it to 1 on refusal
      process.exitCode = 0;
    });

    it('routes `ship --repo X` to the injected runShipImpl with (X, {remote:"origin", branch:null, dryRun:false})', async () => {
      const calls: Array<{ repoDir: string; opts: { remote: string; branch: string | null; dryRun: boolean } }> = [];
      const fakeShip: RunShipFn = async (repoDir, opts, _deps) => {
        calls.push({ repoDir, opts });
        return true;
      };
      const program = makeProgram(undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, fakeShip);
      await program.parseAsync(['node', 'tribunal', 'ship', '--repo', '/some/repo']);
      expect(calls).toHaveLength(1);
      expect(calls[0]!.repoDir).toBe('/some/repo');
      expect(calls[0]!.opts.remote).toBe('origin');
      expect(calls[0]!.opts.branch).toBeNull();
      expect(calls[0]!.opts.dryRun).toBe(false);
    });

    it('routes `ship --remote upstream --branch feat/x --dry-run` with parsed opts', async () => {
      const calls: Array<{ opts: { remote: string; branch: string | null; dryRun: boolean } }> = [];
      const fakeShip: RunShipFn = async (_repoDir, opts, _deps) => {
        calls.push({ opts });
        return true;
      };
      const program = makeProgram(undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, fakeShip);
      await program.parseAsync([
        'node', 'tribunal', 'ship',
        '--repo', '/repo',
        '--remote', 'upstream',
        '--branch', 'feat/x',
        '--dry-run',
      ]);
      expect(calls[0]!.opts.remote).toBe('upstream');
      expect(calls[0]!.opts.branch).toBe('feat/x');
      expect(calls[0]!.opts.dryRun).toBe(true);
    });

    it('returns-false sets process.exitCode to 1', async () => {
      const fakeShip: RunShipFn = async () => false;
      const program = makeProgram(undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, fakeShip);
      await program.parseAsync(['node', 'tribunal', 'ship', '--repo', '/repo']);
      expect(process.exitCode).toBe(1);
      process.exitCode = 0;
    });

    it('returns-true does NOT set process.exitCode to 1', async () => {
      process.exitCode = 0;
      const fakeShip: RunShipFn = async () => true;
      const program = makeProgram(undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, fakeShip);
      await program.parseAsync(['node', 'tribunal', 'ship', '--repo', '/repo']);
      expect(process.exitCode).not.toBe(1);
    });

    it('defaults --remote to "origin" when not specified', async () => {
      const calls: Array<{ opts: { remote: string } }> = [];
      const fakeShip: RunShipFn = async (_repoDir, opts, _deps) => {
        calls.push({ opts });
        return true;
      };
      const program = makeProgram(undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, fakeShip);
      await program.parseAsync(['node', 'tribunal', 'ship', '--repo', '/repo']);
      expect(calls[0]!.opts.remote).toBe('origin');
    });
  });
});
