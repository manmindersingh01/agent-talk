import { describe, it, expect, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { blessedPath, loadBlessed, saveBlessed } from '../src/blessed.js';

function makeTmpDir(): Promise<string> {
  const dir = path.join(os.tmpdir(), `tribunal-blessed-test-${randomUUID().slice(0, 8)}`);
  return fs.mkdir(dir, { recursive: true }).then(() => dir);
}

describe('blessed module', () => {
  let tmpDir: string;

  afterEach(async () => {
    if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true });
  });

  describe('blessedPath', () => {
    it('returns <repoDir>/.tribunal/blessed.md', () => {
      const result = blessedPath('/some/repo');
      expect(result).toBe(path.join('/some/repo', '.tribunal', 'blessed.md'));
    });
  });

  describe('saveBlessed', () => {
    it('creates .tribunal/ directory if missing and writes blessed.md with header', async () => {
      tmpDir = await makeTmpDir();
      const content = 'acceptance criteria\n- do X\n- do Y';
      const sourcePath = '/path/to/spec.md';

      await saveBlessed(tmpDir, content, sourcePath);

      const blessedFile = blessedPath(tmpDir);
      const written = await fs.readFile(blessedFile, 'utf8');

      // Must contain the header comment
      expect(written).toMatch(/^<!-- blessed from/);
      expect(written).toContain(sourcePath);
      expect(written).toContain('acceptance criteria');
    });

    it('includes ISO timestamp in the header comment', async () => {
      tmpDir = await makeTmpDir();
      const before = new Date().toISOString();
      await saveBlessed(tmpDir, 'content', '/file');
      const after = new Date().toISOString();

      const written = await fs.readFile(blessedPath(tmpDir), 'utf8');
      // Extract the timestamp from the comment
      const match = written.match(/<!-- blessed from .* at (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z) -->/);
      expect(match).toBeTruthy();
      const timestamp = match?.[1];
      expect(timestamp).toBeDefined();
      // Timestamp should be between before and after (ISO strings compare lexicographically)
      expect(timestamp! >= before).toBe(true);
      expect(timestamp! <= after).toBe(true);
    });
  });

  describe('loadBlessed', () => {
    it('returns null when blessed.md does not exist', async () => {
      tmpDir = await makeTmpDir();
      const result = await loadBlessed(tmpDir);
      expect(result).toBeNull();
    });

    it('loads blessed.md and strips the header line (if it starts with <!-- blessed from)', async () => {
      tmpDir = await makeTmpDir();
      const content = 'acceptance criteria\n- do X\n- do Y';
      const sourcePath = '/path/to/spec.md';

      await saveBlessed(tmpDir, content, sourcePath);
      const loaded = await loadBlessed(tmpDir);

      // Should not contain the header comment
      expect(loaded).not.toMatch(/<!-- blessed from/);
      // Should contain the content
      expect(loaded).toContain('acceptance criteria');
      expect(loaded).toContain('do X');
    });

    it('trims the result after stripping the header', async () => {
      tmpDir = await makeTmpDir();
      const content = 'criteria';

      await saveBlessed(tmpDir, content, '/src.md');
      const loaded = await loadBlessed(tmpDir);

      // Must not have leading/trailing whitespace
      expect(loaded).toBe('criteria');
    });

    it('round-trip: save + load preserves content', async () => {
      tmpDir = await makeTmpDir();
      const original = 'goal: do the thing\n\nacceptance criteria:\n- X\n- Y';

      await saveBlessed(tmpDir, original, '/src.md');
      const loaded = await loadBlessed(tmpDir);

      expect(loaded).toBe(original);
    });

    it('re-save replaces previous content', async () => {
      tmpDir = await makeTmpDir();

      await saveBlessed(tmpDir, 'first content', '/src1.md');
      const first = await loadBlessed(tmpDir);
      expect(first).toBe('first content');

      await saveBlessed(tmpDir, 'second content', '/src2.md');
      const second = await loadBlessed(tmpDir);
      expect(second).toBe('second content');

      // Header should reference the new source
      const file = await fs.readFile(blessedPath(tmpDir), 'utf8');
      expect(file).toContain('/src2.md');
      expect(file).not.toContain('/src1.md');
    });

    it('propagates errors other than ENOENT', async () => {
      tmpDir = await makeTmpDir();
      // Create a directory where the file should be, so read fails with EISDIR or similar
      const tribunalDir = path.join(tmpDir, '.tribunal');
      await fs.mkdir(tribunalDir, { recursive: true });
      const blessedDir = path.join(tribunalDir, 'blessed.md');
      await fs.mkdir(blessedDir, { recursive: true });

      // Reading a directory as a file should throw
      await expect(loadBlessed(tmpDir)).rejects.toThrow();
    });
  });
});
