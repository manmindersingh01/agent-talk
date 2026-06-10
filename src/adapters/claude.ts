import { execa } from 'execa';
import { tribunalPaths } from '../protocol.js';
import type { AgentAdapter, Instruction } from '../types.js';

/** Injectable so argv construction is unit-testable without spawning a real CLI. */
export type Spawn = (file: string, args: string[], opts: { cwd: string }) => Promise<unknown>;
// stdin must be closed: codex exec waits for stdin EOF when stdin is a pipe
// ("stdin is appended as a <stdin> block"), hanging forever. Verified 2026-06-10.
const realSpawn: Spawn = (file, args, opts) => execa(file, args, { cwd: opts.cwd, stdin: 'ignore' });

function verifyPrompt(worktreeDir: string): string {
  const p = tribunalPaths(worktreeDir);
  return [
    'You are an adversarial verifier. Do NOT trust the implementation.',
    `Read the contract at ${p.contractFile} and the diff at ${p.diffFile}.`,
    'Decide whether the diff satisfies every acceptance criterion in the contract.',
    `Write your verdict as JSON to ${p.verdictFile} with EXACTLY this shape:`,
    '{"status":"PASS"}',
    'OR',
    '{"status":"OBJECTION","objection":{"class":"real-bug|spec-gap|noise|contract-ambiguity","evidence":"<why>","failingTest":"<optional>"}}',
  ].join('\n');
}

export class ClaudeAdapter implements AgentAdapter {
  readonly name = 'claude-code';
  constructor(private readonly spawn: Spawn = realSpawn) {}

  private headlessFlags(): string[] {
    // Spec §11 flag triple: auto-approve edits + tool allow-list, non-interactive via -p.
    // NOTE: --bare (per the original spec) drops the auth context on claude v2.1.170
    // ("Not logged in"), verified 2026-06-10 — so it is deliberately omitted.
    return ['--output-format', 'json', '--permission-mode', 'acceptEdits', '--allowedTools', 'Bash,Read,Edit'];
  }

  async build(instruction: Instruction, worktreeDir: string): Promise<void> {
    const prompt = `Implement the following task by editing files in this repository:\n\n${instruction.text}`;
    await this.spawn('claude', ['-p', prompt, ...this.headlessFlags()], { cwd: worktreeDir });
  }

  async verify(worktreeDir: string): Promise<void> {
    await this.spawn('claude', ['-p', verifyPrompt(worktreeDir), ...this.headlessFlags()], { cwd: worktreeDir });
  }
}
