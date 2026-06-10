import { execa } from 'execa';
import { tribunalPaths } from '../protocol.js';
import type { AgentAdapter, Instruction } from '../types.js';

/** Injectable so argv construction is unit-testable without spawning a real CLI. */
export type Spawn = (file: string, args: string[], opts: { cwd: string; onOutput?: (line: string) => void; timeoutMs?: number }) => Promise<unknown>;

/** Default hard timeout for agent spawns: 10 minutes. Passed to execa as timeout. */
export const DEFAULT_AGENT_TIMEOUT_MS = 600_000;

/** Buffers stream chunks and emits only complete lines; the trailing remainder flushes on end(). */
export function makeLineBuffer(onLine: (line: string) => void): { push(chunk: Buffer | string): void; end(): void } {
  let pending = '';
  const emit = (line: string) => {
    const l = line.trim();
    if (!l) return;
    try {
      onLine(l);
    } catch {
      // display-only; never crash the run
    }
  };
  return {
    push(chunk) {
      pending += chunk.toString();
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) emit(line);
    },
    end() {
      if (pending) emit(pending);
      pending = '';
    },
  };
}

// stdin must be closed: codex exec waits for stdin EOF when stdin is a pipe
// ("stdin is appended as a <stdin> block"), hanging forever. Verified 2026-06-10.
//
// stdout only: both CLIs emit their JSONL event stream on stdout; stderr carries
// vendor diagnostics (codex dumps pages of token-refresh errors + a full model-list)
// that would drown the display. Lines are buffered so chunk-boundary splits
// never print half-JSON fragments.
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

export class ClaudeAdapter implements AgentAdapter {
  readonly name = 'claude-code';
  private readonly timeoutMs: number;
  constructor(
    private readonly spawn: Spawn = realSpawn,
    private readonly onOutput?: (line: string) => void,
    timeoutMs: number = DEFAULT_AGENT_TIMEOUT_MS,
  ) {
    this.timeoutMs = timeoutMs;
  }

  private headlessFlags(): string[] {
    // Spec §11 flag triple: auto-approve edits + tool allow-list, non-interactive via -p.
    // NOTE: --bare (per the original spec) drops the auth context on claude v2.1.170
    // ("Not logged in"), verified 2026-06-10 — so it is deliberately omitted.
    // stream-json requires --verbose in print mode (-p); this makes claude emit JSONL
    // events live instead of one blob at the end.
    return ['--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits', '--allowedTools', 'Bash,Read,Edit'];
  }

  async build(instruction: Instruction, worktreeDir: string): Promise<void> {
    const prompt = `Implement the following task by editing files in this repository:\n\n${instruction.text}`;
    await this.spawn('claude', ['-p', prompt, ...this.headlessFlags()], { cwd: worktreeDir, onOutput: this.onOutput, timeoutMs: this.timeoutMs });
  }

  async verify(worktreeDir: string): Promise<void> {
    await this.spawn('claude', ['-p', verifyPrompt(worktreeDir), ...this.headlessFlags()], { cwd: worktreeDir, onOutput: this.onOutput, timeoutMs: this.timeoutMs });
  }
}
