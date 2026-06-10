import { describe, it, expect, vi } from 'vitest';
import { makeLineBuffer } from '../src/adapters/claude.js';

describe('makeLineBuffer', () => {
  it('reassembles a JSON object split across two chunks', () => {
    const lines: string[] = [];
    const buf = makeLineBuffer((l) => lines.push(l));
    buf.push('{"a"');
    buf.push(':1}\n{"b":2}\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe('{"a":1}');
    expect(lines[1]).toBe('{"b":2}');
  });

  it('skips blank lines and trims whitespace', () => {
    const lines: string[] = [];
    const buf = makeLineBuffer((l) => lines.push(l));
    buf.push('x\n\n y \n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe('x');
    expect(lines[1]).toBe('y');
  });

  it('flushes a trailing line with no terminating newline on end()', () => {
    const lines: string[] = [];
    const buf = makeLineBuffer((l) => lines.push(l));
    buf.push('tail-no-newline');
    buf.end();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toBe('tail-no-newline');
  });

  it('a throwing onLine does not propagate out of push()', () => {
    const throwing = () => { throw new Error('display kaboom'); };
    const buf = makeLineBuffer(throwing);
    expect(() => buf.push('hello\n')).not.toThrow();
  });

  it('does not emit the trailing remainder before end() is called', () => {
    const lines: string[] = [];
    const buf = makeLineBuffer((l) => lines.push(l));
    buf.push('incomplete');
    expect(lines).toHaveLength(0);
    buf.end();
    expect(lines).toHaveLength(1);
  });

  it('emits nothing from end() when there is no pending remainder', () => {
    const lines: string[] = [];
    const buf = makeLineBuffer((l) => lines.push(l));
    buf.push('complete\n');
    buf.end();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toBe('complete');
  });

  it('accepts Buffer inputs as well as strings', () => {
    const lines: string[] = [];
    const buf = makeLineBuffer((l) => lines.push(l));
    buf.push(Buffer.from('from-buffer\n'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toBe('from-buffer');
  });
});
