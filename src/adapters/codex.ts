import { execa } from 'execa';
import { tribunalPaths } from '../protocol.js';
import type { AgentAdapter, Instruction } from '../types.js';
import type { Spawn } from './claude.js';

// stdin must be closed — see the note on realSpawn in claude.ts (codex hangs on open stdin).
//
// NOTE: chunk-boundary line splitting is imperfect (a single line may arrive split
// across two data events) — acceptable for display-only output, never used for control flow.
const realSpawn: Spawn = (file, args, opts) => {
  const child = execa(file, args, { cwd: opts.cwd, stdin: 'ignore', buffer: !opts.onOutput });
  if (opts.onOutput) {
    const feed = (chunk: Buffer | string) => {
      for (const line of chunk.toString().split('\n')) {
        const l = line.trim();
        if (l) {
          try {
            opts.onOutput!(l);
          } catch {
            // display-only; never crash the run
          }
        }
      }
    };
    child.stdout?.on('data', feed);
    child.stderr?.on('data', feed);
  }
  return child;
};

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

export class CodexAdapter implements AgentAdapter {
  readonly name = 'codex';
  constructor(
    private readonly spawn: Spawn = realSpawn,
    private readonly onOutput?: (line: string) => void,
  ) {}

  private flags(): string[] {
    // Spec §11: sandbox + non-interactive + skip-git-repo-check for worktrees.
    // NOTE: --ask-for-approval was removed by codex-cli 0.139.0 (exec mode is
    // non-interactive by design there), verified 2026-06-10 — so it is omitted.
    return ['--json', '--sandbox', 'workspace-write', '--skip-git-repo-check'];
  }

  async build(instruction: Instruction, worktreeDir: string): Promise<void> {
    const prompt = `Implement the following task by editing files in this repository:\n\n${instruction.text}`;
    await this.spawn('codex', ['exec', prompt, ...this.flags()], { cwd: worktreeDir, onOutput: this.onOutput });
  }

  async verify(worktreeDir: string): Promise<void> {
    await this.spawn('codex', ['exec', verifyPrompt(worktreeDir), ...this.flags()], { cwd: worktreeDir, onOutput: this.onOutput });
  }
}
