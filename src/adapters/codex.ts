import { execa } from 'execa';
import { tribunalPaths } from '../protocol.js';
import type { AgentAdapter, Instruction } from '../types.js';
import { makeLineBuffer, DEFAULT_AGENT_TIMEOUT_MS } from './claude.js';
import type { Spawn } from './claude.js';

// stdin must be closed — see the note on realSpawn in claude.ts (codex hangs on open stdin).
//
// stdout only: codex emits JSONL events on stdout; stderr carries diagnostics
// (token-refresh errors, a full model-list dump) that would drown the display.
// Lines are buffered via makeLineBuffer to prevent chunk-boundary JSON fragments.
const realSpawn: Spawn = (file, args, opts) => {
  const child = execa(file, args, {
    cwd: opts.cwd,
    stdin: 'ignore',
    buffer: !opts.onOutput,
    timeout: opts.timeoutMs,
  });
  if (opts.onOutput) {
    const buf = makeLineBuffer(opts.onOutput);
    child.stdout?.on('data', (c: Buffer) => buf.push(c));
    child.stdout?.on('end', () => buf.end());
  }
  return child;
};

function verifyPrompt(worktreeDir: string): string {
  const p = tribunalPaths(worktreeDir);
  return [
    'You are an adversarial verifier. Do NOT trust the implementation.',
    `Read the contract at ${p.contractFile} and the diff at ${p.diffFile}.`,
    'Decide whether the diff satisfies every acceptance criterion in the contract.',
    'The contract may include "assumptions" (decisions made on the user\'s behalf) and "unresolved"',
    '(open questions). Treat unresolved items as context only — do NOT object solely because an',
    'unresolved question is unaddressed. Object only when the diff contradicts the goal or a criterion.',
    `Write your verdict as JSON to ${p.verdictFile} with EXACTLY this shape:`,
    '{"status":"PASS"}',
    'OR',
    '{"status":"OBJECTION","objection":{"class":"real-bug|spec-gap|noise|contract-ambiguity","evidence":"<why>","failingTest":"<optional>"}}',
  ].join('\n');
}

export class CodexAdapter implements AgentAdapter {
  readonly name = 'codex';
  private readonly timeoutMs: number;
  constructor(
    private readonly spawn: Spawn = realSpawn,
    private readonly onOutput?: (line: string) => void,
    timeoutMs: number = DEFAULT_AGENT_TIMEOUT_MS,
  ) {
    this.timeoutMs = timeoutMs;
  }

  private flags(): string[] {
    // Spec §11: sandbox + non-interactive + skip-git-repo-check for worktrees.
    // NOTE: --ask-for-approval was removed by codex-cli 0.139.0 (exec mode is
    // non-interactive by design there), verified 2026-06-10 — so it is omitted.
    return ['--json', '--sandbox', 'workspace-write', '--skip-git-repo-check'];
  }

  async build(instruction: Instruction, worktreeDir: string): Promise<void> {
    const prompt = `Implement the following task by editing files in this repository:\n\n${instruction.text}`;
    await this.spawn('codex', ['exec', prompt, ...this.flags()], { cwd: worktreeDir, onOutput: this.onOutput, timeoutMs: this.timeoutMs });
  }

  async verify(worktreeDir: string): Promise<void> {
    await this.spawn('codex', ['exec', verifyPrompt(worktreeDir), ...this.flags()], { cwd: worktreeDir, onOutput: this.onOutput, timeoutMs: this.timeoutMs });
  }
}
