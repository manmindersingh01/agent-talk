import { describe, it, expect } from 'vitest';
import { summarizeAgentLine, makeConsoleUi } from '../src/ui.js';
import type { RunEvent } from '../src/conductor.js';

describe('summarizeAgentLine', () => {
  it('returns null for non-JSON lines (dropped after line-buffering; all legitimate agent output is JSONL)', () => {
    const result = summarizeAgentLine('claude', 'some plain text output');
    expect(result).toBeNull();
  });

  it('returns null for long non-JSON lines (no truncated echo)', () => {
    const long = 'x'.repeat(200);
    const result = summarizeAgentLine('claude', long);
    expect(result).toBeNull();
  });

  it('handles claude system init event', () => {
    const raw = JSON.stringify({ type: 'system', subtype: 'init', session_id: 'abc' });
    expect(summarizeAgentLine('claude', raw)).toBe('session started');
  });

  it('handles claude assistant message with text block', () => {
    const raw = JSON.stringify({
      type: 'assistant',
      message: {
        content: [{ type: 'text', text: 'I will now implement the feature by editing files.' }],
      },
    });
    const result = summarizeAgentLine('claude', raw);
    expect(result).toBe('I will now implement the feature by editing files.');
  });

  it('truncates long text blocks to 120 chars', () => {
    const longText = 'a'.repeat(200);
    const raw = JSON.stringify({
      type: 'assistant',
      message: { content: [{ type: 'text', text: longText }] },
    });
    const result = summarizeAgentLine('claude', raw);
    expect(result).toHaveLength(120);
  });

  it('returns null for an assistant message with an empty text block', () => {
    const raw = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text' }] } });
    expect(summarizeAgentLine('claude', raw)).toBeNull();
  });

  it('handles claude assistant message with tool_use block', () => {
    const raw = JSON.stringify({
      type: 'assistant',
      message: {
        content: [{
          type: 'tool_use',
          name: 'Edit',
          input: { file_path: 'src/foo.ts', content: '...' },
        }],
      },
    });
    const result = summarizeAgentLine('claude', raw);
    expect(result).toContain('tool: Edit');
    expect(result).toContain('src/foo.ts');
  });

  it('handles claude tool_use with command instead of file_path', () => {
    const raw = JSON.stringify({
      type: 'assistant',
      message: {
        content: [{
          type: 'tool_use',
          name: 'Bash',
          input: { command: 'npm test' },
        }],
      },
    });
    const result = summarizeAgentLine('claude', raw);
    expect(result).toContain('tool: Bash');
    expect(result).toContain('npm test');
  });

  it('joins multiple content blocks with |', () => {
    const raw = JSON.stringify({
      type: 'assistant',
      message: {
        content: [
          { type: 'text', text: 'thinking...' },
          { type: 'tool_use', name: 'Read', input: { file_path: 'foo.ts' } },
        ],
      },
    });
    const result = summarizeAgentLine('claude', raw);
    expect(result).toContain(' | ');
  });

  it('handles claude result event with cost', () => {
    const raw = JSON.stringify({
      type: 'result',
      duration_ms: 3500,
      total_cost_usd: 0.0042,
    });
    const result = summarizeAgentLine('claude', raw);
    expect(result).toContain('done');
    expect(result).toContain('4s');
    expect(result).toContain('$0.0042');
  });

  it('handles claude result event without cost', () => {
    const raw = JSON.stringify({ type: 'result', duration_ms: 2000 });
    const result = summarizeAgentLine('claude', raw);
    expect(result).toContain('done');
    expect(result).toContain('2s');
    expect(result).not.toContain('$');
  });

  it('handles codex item.completed with agent_message', () => {
    const raw = JSON.stringify({
      type: 'item.completed',
      item: { type: 'agent_message', text: 'I have analyzed the code.' },
    });
    const result = summarizeAgentLine('codex', raw);
    expect(result).toBe('I have analyzed the code.');
  });

  it('handles codex item.completed with command_execution', () => {
    const raw = JSON.stringify({
      type: 'item.completed',
      item: { type: 'command_execution', command: 'npm install' },
    });
    const result = summarizeAgentLine('codex', raw);
    expect(result).toContain('ran: npm install');
  });

  it('handles codex item.completed with file_change', () => {
    const raw = JSON.stringify({
      type: 'item.completed',
      item: { type: 'file_change' },
    });
    const result = summarizeAgentLine('codex', raw);
    expect(result).toContain('edit: file_change');
  });

  it('handles codex turn.completed with usage', () => {
    const raw = JSON.stringify({
      type: 'turn.completed',
      usage: { output_tokens: 512 },
    });
    const result = summarizeAgentLine('codex', raw);
    expect(result).toContain('done');
    expect(result).toContain('512 output tokens');
  });

  it('handles codex turn.completed with unknown usage', () => {
    const raw = JSON.stringify({ type: 'turn.completed', usage: {} });
    const result = summarizeAgentLine('codex', raw);
    expect(result).toContain('? output tokens');
  });

  it('returns null for unrecognized parseable JSON (skip noise)', () => {
    const raw = JSON.stringify({ type: 'unknown_event', data: 'foo' });
    expect(summarizeAgentLine('claude', raw)).toBeNull();
  });

  it('returns null for JSON with no type field', () => {
    const raw = JSON.stringify({ foo: 'bar' });
    expect(summarizeAgentLine('claude', raw)).toBeNull();
  });
});

describe('makeConsoleUi', () => {
  function captureUi() {
    const lines: string[] = [];
    const ui = makeConsoleUi({ color: false, out: (s) => lines.push(s) });
    return { lines, ui };
  }

  it('renders worktree-build phase line', () => {
    const { lines, ui } = captureUi();
    const event: RunEvent = { phase: 'worktree-build', detail: '/tmp/wt-abc' };
    ui.phase(event);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('▸');
    expect(lines[0]).toContain('build worktree ready');
    expect(lines[0]).toMatch(/\[\d+s\]/);
  });

  it('renders primary-build with agent name', () => {
    const { lines, ui } = captureUi();
    ui.phase({ phase: 'primary-build', detail: 'claude-code' });
    expect(lines[0]).toContain('claude-code');
    expect(lines[0]).toContain('implementing');
  });

  it('renders diff-captured with detail', () => {
    const { lines, ui } = captureUi();
    ui.phase({ phase: 'diff-captured', detail: '3 files, +12 -4' });
    expect(lines[0]).toContain('diff captured');
    expect(lines[0]).toContain('3 files, +12 -4');
  });

  it('skips contract-compiled (no-op)', () => {
    const { lines, ui } = captureUi();
    ui.phase({ phase: 'contract-compiled', detail: 'add a feature' });
    expect(lines).toHaveLength(0);
  });

  it('renders worktree-verify phase line', () => {
    const { lines, ui } = captureUi();
    ui.phase({ phase: 'worktree-verify' });
    expect(lines[0]).toContain('verify worktree ready');
  });

  it('renders adversary-verify with agent name', () => {
    const { lines, ui } = captureUi();
    ui.phase({ phase: 'adversary-verify', detail: 'codex' });
    expect(lines[0]).toContain('codex');
    expect(lines[0]).toContain('verifying');
    expect(lines[0]).toContain('blind to the chat');
  });

  it('renders verdict with detail', () => {
    const { lines, ui } = captureUi();
    ui.phase({ phase: 'verdict', detail: 'PASS' });
    expect(lines[0]).toContain('verdict:');
    expect(lines[0]).toContain('PASS');
  });

  it('renders cleanup line', () => {
    const { lines, ui } = captureUi();
    ui.phase({ phase: 'cleanup' });
    expect(lines[0]).toContain('worktrees cleaned');
  });

  it('agentLine prints prefix and summarized body', () => {
    const { lines, ui } = captureUi();
    const raw = JSON.stringify({ type: 'system', subtype: 'init' });
    ui.agentLine('claude', raw);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('[claude]');
    expect(lines[0]).toContain('session started');
  });

  it('agentLine prints nothing for null summary', () => {
    const { lines, ui } = captureUi();
    const raw = JSON.stringify({ type: 'some_noise' });
    ui.agentLine('claude', raw);
    expect(lines).toHaveLength(0);
  });

  it('agentLine drops plain non-JSON lines (dropped after line-buffering; all legitimate agent output is JSONL)', () => {
    const { lines, ui } = captureUi();
    ui.agentLine('codex', 'plain output text');
    expect(lines).toHaveLength(0);
  });
});
