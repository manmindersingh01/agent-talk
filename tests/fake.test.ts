import { describe, it, expect } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { FakeAdapter } from '../src/adapters/fake.js';
import { loadVerdict } from '../src/protocol.js';

async function tmpDir(): Promise<string> {
  const dir = path.join(os.tmpdir(), `tribunal-fake-${randomUUID().slice(0, 8)}`);
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

describe('FakeAdapter', () => {
  it('build() writes the configured files', async () => {
    const dir = await tmpDir();
    const fake = new FakeAdapter({ filesToWrite: { 'a/b.txt': 'content' } });
    await fake.build({ text: 'x' }, dir);
    expect(await fs.readFile(path.join(dir, 'a/b.txt'), 'utf8')).toBe('content');
  });

  it('verify() writes the configured PASS verdict', async () => {
    const dir = await tmpDir();
    const fake = new FakeAdapter({ verdict: { status: 'PASS' } });
    await fake.verify(dir);
    expect(await loadVerdict(dir)).toEqual({ status: 'PASS' });
  });

  it('verify() can write an OBJECTION verdict', async () => {
    const dir = await tmpDir();
    const fake = new FakeAdapter({
      verdict: { status: 'OBJECTION', objection: { class: 'real-bug', evidence: 'boom' } },
    });
    await fake.verify(dir);
    const v = await loadVerdict(dir);
    expect(v.status).toBe('OBJECTION');
  });

  it('defaults to writing one file (non-empty diff) and a PASS verdict', async () => {
    const dir = await tmpDir();
    const fake = new FakeAdapter();
    await fake.build({ text: 'x' }, dir);
    await fake.verify(dir);
    const entries = await fs.readdir(dir);
    expect(entries.length).toBeGreaterThan(0);
    expect((await loadVerdict(dir)).status).toBe('PASS');
  });
});
