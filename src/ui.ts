/**
 * Display layer for Tribunal CLI progress.
 * Pure functions — fully unit-testable.
 *
 * IMPORTANT: summarizeAgentLine is display-only. JSONL interpretation here is NEVER
 * used for control flow. The verdict comes only from disk (loadVerdict in protocol.ts).
 */
import type { RunEvent } from './conductor.js';

// ---------------------------------------------------------------------------
// ANSI helpers — plain pass-through when color=false
// ---------------------------------------------------------------------------
function ansi(code: string, s: string, enabled: boolean): string {
  return enabled ? `\x1b[${code}m${s}\x1b[0m` : s;
}
function dim(s: string, c: boolean) { return ansi('2', s, c); }
function bold(s: string, c: boolean) { return ansi('1', s, c); }
function cyan(s: string, c: boolean) { return ansi('36', s, c); }
function green(s: string, c: boolean) { return ansi('32', s, c); }
function yellow(s: string, c: boolean) { return ansi('33', s, c); }

// ---------------------------------------------------------------------------
// JSONL summarizer — exported for unit tests
// ---------------------------------------------------------------------------

/** Summarize a single raw line from a streaming agent.
 * Returns the body string to display, or null to skip the line entirely.
 * After line-buffering, every legitimate agent line is JSONL (claude stream-json
 * stdout, codex --json stdout); anything unparseable is cross-stream junk and is dropped.
 */
/** Collapse internal whitespace (agent messages may embed newlines) and truncate for one display line. */
function clip(s: string, max = 120): string {
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length > max ? flat.slice(0, max) : flat;
}

export function summarizeAgentLine(agent: string, raw: string): string | null {
  // Non-JSON lines are dropped — they are vendor diagnostic noise that escaped stdout.
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (typeof parsed !== 'object' || parsed === null) return null;
  const obj = parsed as Record<string, unknown>;
  const type = obj['type'];
  if (typeof type !== 'string') return null;

  // ---- Claude JSONL shapes ----
  if (type === 'system' && obj['subtype'] === 'init') {
    return 'session started';
  }

  if (type === 'assistant') {
    const message = obj['message'];
    if (typeof message !== 'object' || message === null) return null;
    const content = (message as Record<string, unknown>)['content'];
    if (!Array.isArray(content)) return null;
    const parts: string[] = [];
    for (const block of content) {
      if (typeof block !== 'object' || block === null) continue;
      const b = block as Record<string, unknown>;
      if (b['type'] === 'text') {
        const text = String(b['text'] ?? '');
        if (text) {
          parts.push(clip(text));
        }
      } else if (b['type'] === 'tool_use') {
        const name = String(b['name'] ?? '');
        const input = (b['input'] ?? {}) as Record<string, unknown>;
        const target = String(input['file_path'] ?? input['command'] ?? '');
        const body = clip(`tool: ${name} ${target}`);
        parts.push(body);
      }
    }
    if (parts.length === 0) return null;
    return parts.join(' | ');
  }

  if (type === 'result') {
    const duration_ms = typeof obj['duration_ms'] === 'number' ? obj['duration_ms'] : 0;
    const cost = typeof obj['total_cost_usd'] === 'number' ? obj['total_cost_usd'] : null;
    const secs = Math.round(duration_ms / 1000);
    const costStr = cost !== null ? `, $${cost.toFixed(4)}` : '';
    return `done (${secs}s${costStr})`;
  }

  // ---- Codex JSONL shapes ----
  if (type === 'item.completed') {
    const item = obj['item'];
    if (typeof item !== 'object' || item === null) return null;
    const it = item as Record<string, unknown>;
    const itype = String(it['type'] ?? '');
    if (itype === 'agent_message') {
      const text = String(it['text'] ?? '');
      return clip(text);
    }
    if (itype === 'command_execution') {
      const cmd = String(it['command'] ?? '');
      return clip(`ran: ${cmd}`);
    }
    // file_change, patch_apply, or any other item type
    return `edit: ${itype}`;
  }

  if (type === 'turn.completed') {
    const usage = obj['usage'];
    const tokens = (typeof usage === 'object' && usage !== null)
      ? (usage as Record<string, unknown>)['output_tokens'] ?? '?'
      : '?';
    return `done (${tokens} output tokens)`;
  }

  // Anything else parseable → skip noise
  return null;
}

// ---------------------------------------------------------------------------
// Ui interface + makeConsoleUi
// ---------------------------------------------------------------------------

export interface Ui {
  /** Prints a phase progress line to the output. */
  phase(event: RunEvent): void;
  /** Prints a summarized agent activity line, or nothing if the line is noise. */
  agentLine(agent: string, raw: string): void;
}

export function makeConsoleUi(opts?: { color?: boolean; out?: (s: string) => void }): Ui {
  const color = opts?.color ?? process.stdout.isTTY === true;
  const out = opts?.out ?? ((s: string) => console.log(s));
  const startedAt = Date.now();

  function elapsed(): string {
    const secs = Math.round((Date.now() - startedAt) / 1000);
    return `[${secs}s]`;
  }

  function phaseLine(body: string): void {
    out(`${dim(elapsed(), color)} ${cyan('▸', color)} ${body}`);
  }

  return {
    phase(event: RunEvent): void {
      const { phase, detail } = event;
      switch (phase) {
        case 'worktree-build':
          phaseLine(bold('build worktree ready', color));
          break;
        case 'primary-build':
          phaseLine(`${bold(detail ?? 'agent', color)} implementing…`);
          break;
        case 'diff-captured':
          phaseLine(`diff captured (${detail ?? ''})`);
          break;
        case 'contract-compiled':
          // skip — too noisy
          break;
        case 'worktree-verify':
          phaseLine(bold('verify worktree ready', color));
          break;
        case 'adversary-verify':
          phaseLine(`${bold(detail ?? 'agent', color)} verifying ${dim('(blind to the chat, sees only contract + diff)', color)}…`);
          break;
        case 'verdict':
          phaseLine(`verdict: ${green(detail ?? '', color)}`);
          break;
        case 'cleanup':
          phaseLine(yellow('worktrees cleaned', color));
          break;
        default: {
          // TypeScript exhaustiveness guard
          const _: never = phase;
          void _;
        }
      }
    },

    agentLine(agent: string, raw: string): void {
      const summary = summarizeAgentLine(agent, raw);
      if (summary === null) return;
      out(`${dim(`  [${agent}]`, color)} ${summary}`);
    },
  };
}
