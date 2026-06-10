import { describe, it, expect, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { intentPath, appendIntent, loadIntentSince } from '../src/intent.js';

function makeTmpDir(): Promise<string> {
  const dir = path.join(os.tmpdir(), `tribunal-intent-test-${randomUUID().slice(0, 8)}`);
  return fs.mkdir(dir, { recursive: true }).then(() => dir);
}

describe('intent', () => {
  let tmpDir: string;

  afterEach(async () => {
    if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('append→load round-trip preserves both entries in file order', async () => {
    tmpDir = await makeTmpDir();
    const e1 = { at: '2026-01-01T00:00:00.000Z', prompt: 'add rate limiting' };
    const e2 = { at: '2026-01-02T00:00:00.000Z', prompt: 'fix the login bug' };
    await appendIntent(tmpDir, e1);
    await appendIntent(tmpDir, e2);
    const entries = await loadIntentSince(tmpDir, null);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toEqual(e1);
    expect(entries[1]).toEqual(e2);
  });

  it('missing file returns []', async () => {
    tmpDir = await makeTmpDir();
    const entries = await loadIntentSince(tmpDir, null);
    expect(entries).toEqual([]);
  });

  it('sinceIso filter: entry at exactly sinceIso is EXCLUDED (strictly-greater)', async () => {
    tmpDir = await makeTmpDir();
    const e1 = { at: '2026-01-01T00:00:00.000Z', prompt: 'old task' };
    const e2 = { at: '2026-01-02T00:00:00.000Z', prompt: 'new task' };
    const e3 = { at: '2026-01-03T00:00:00.000Z', prompt: 'newer task' };
    await appendIntent(tmpDir, e1);
    await appendIntent(tmpDir, e2);
    await appendIntent(tmpDir, e3);

    // boundary: exactly e2.at is excluded; only e3 returned
    const entries = await loadIntentSince(tmpDir, e2.at);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toEqual(e3);
  });

  it('skips corrupt middle line, keeps valid neighbors', async () => {
    tmpDir = await makeTmpDir();
    const filePath = intentPath(tmpDir);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    // Write: valid, corrupt JSON, valid
    const e1 = { at: '2026-01-01T00:00:00.000Z', prompt: 'first' };
    const e3 = { at: '2026-01-03T00:00:00.000Z', prompt: 'third' };
    await fs.writeFile(
      filePath,
      `${JSON.stringify(e1)}\nnot-valid-json{{{!\n${JSON.stringify(e3)}\n`,
      'utf8',
    );
    const entries = await loadIntentSince(tmpDir, null);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toEqual(e1);
    expect(entries[1]).toEqual(e3);
  });

  it('skips schema-violating line (missing prompt field), keeps valid neighbors', async () => {
    tmpDir = await makeTmpDir();
    const filePath = intentPath(tmpDir);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const e1 = { at: '2026-01-01T00:00:00.000Z', prompt: 'first' };
    const bad = { at: 'x' }; // missing prompt
    const e3 = { at: '2026-01-03T00:00:00.000Z', prompt: 'third' };
    await fs.writeFile(
      filePath,
      `${JSON.stringify(e1)}\n${JSON.stringify(bad)}\n${JSON.stringify(e3)}\n`,
      'utf8',
    );
    const entries = await loadIntentSince(tmpDir, null);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toEqual(e1);
    expect(entries[1]).toEqual(e3);
  });
});
