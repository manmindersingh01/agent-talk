import { describe, it, expect } from 'vitest';
import { compileContract } from '../src/contract.js';

describe('compileContract', () => {
  it('uses the instruction as goal and sole acceptance criterion', () => {
    const c = compileContract({ text: 'add rate limiting to the API' });
    expect(c.goal).toBe('add rate limiting to the API');
    expect(c.acceptanceCriteria).toEqual(['add rate limiting to the API']);
  });

  it('trims surrounding whitespace', () => {
    expect(compileContract({ text: '  do thing  ' }).goal).toBe('do thing');
  });

  it('throws on an empty instruction', () => {
    expect(() => compileContract({ text: '   ' })).toThrow(/empty instruction/);
  });
});
