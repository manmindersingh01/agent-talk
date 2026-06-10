import { describe, it, expect, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { blessedPath, loadBlessed, saveBlessed, blessedDirPath, saveBlessedFile, loadStandingIntent } from '../src/blessed.js';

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

  describe('blessedDirPath', () => {
    it('returns <repoDir>/.tribunal/blessed/', () => {
      expect(blessedDirPath('/some/repo')).toBe(path.join('/some/repo', '.tribunal', 'blessed'));
    });
  });

  describe('saveBlessedFile', () => {
    it('writes nested file with header and creates directories', async () => {
      tmpDir = await makeTmpDir();
      await saveBlessedFile(tmpDir, 'docs/spec.md', 'spec content', 'HEAD~1');

      const written = await fs.readFile(path.join(blessedDirPath(tmpDir), 'docs', 'spec.md'), 'utf8');
      expect(written).toMatch(/^<!-- blessed from HEAD~1 at/);
      expect(written).toContain('spec content');
    });

    it('includes ISO timestamp in header', async () => {
      tmpDir = await makeTmpDir();
      const before = new Date().toISOString();
      await saveBlessedFile(tmpDir, 'spec.md', 'content', 'abc123');
      const after = new Date().toISOString();

      const written = await fs.readFile(path.join(blessedDirPath(tmpDir), 'spec.md'), 'utf8');
      const match = written.match(/<!-- blessed from .* at (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z) -->/);
      expect(match).toBeTruthy();
      const ts = match![1]!;
      expect(ts >= before).toBe(true);
      expect(ts <= after).toBe(true);
    });

    it('round-trip: header stripped on read back', async () => {
      tmpDir = await makeTmpDir();
      await saveBlessedFile(tmpDir, 'spec.md', 'my content', 'abc');
      const written = await fs.readFile(path.join(blessedDirPath(tmpDir), 'spec.md'), 'utf8');
      const lines = written.split('\n');
      // Strip first line if it is a header
      if (lines[0]!.startsWith('<!-- blessed from')) lines.shift();
      const content = lines.join('\n').trim();
      expect(content).toBe('my content');
    });

    it('throws for absolute relPath', async () => {
      tmpDir = await makeTmpDir();
      await expect(saveBlessedFile(tmpDir, '/abs.md', 'c', 'src')).rejects.toThrow();
    });

    it('throws for relPath containing .. segment', async () => {
      tmpDir = await makeTmpDir();
      await expect(saveBlessedFile(tmpDir, '../x.md', 'c', 'src')).rejects.toThrow();
    });

    it('throws for relPath with embedded .. segment', async () => {
      tmpDir = await makeTmpDir();
      await expect(saveBlessedFile(tmpDir, 'a/../../x.md', 'c', 'src')).rejects.toThrow();
    });
  });

  describe('loadStandingIntent', () => {
    it('returns null when nothing is blessed', async () => {
      tmpDir = await makeTmpDir();
      const result = await loadStandingIntent(tmpDir);
      expect(result).toBeNull();
    });

    it('returns legacy blessed.md content as first section when present', async () => {
      tmpDir = await makeTmpDir();
      await saveBlessed(tmpDir, 'legacy content', '/legacy.md');
      const result = await loadStandingIntent(tmpDir);
      expect(result).toContain('## (legacy blessed.md)');
      expect(result).toContain('legacy content');
    });

    it('combines legacy blessed.md + tree files in path order with headers', async () => {
      tmpDir = await makeTmpDir();
      await saveBlessed(tmpDir, 'legacy intent', '/old.md');
      await saveBlessedFile(tmpDir, 'a/spec.md', 'spec A content', 'ref1');
      await saveBlessedFile(tmpDir, 'b/spec.md', 'spec B content', 'ref2');

      const result = await loadStandingIntent(tmpDir);
      expect(result).not.toBeNull();
      // legacy section first
      expect(result!.indexOf('## (legacy blessed.md)')).toBeLessThan(result!.indexOf('## a/spec.md'));
      // a/spec.md before b/spec.md (sorted)
      expect(result!.indexOf('## a/spec.md')).toBeLessThan(result!.indexOf('## b/spec.md'));
      // content present, no header lines from the files themselves
      expect(result).toContain('spec A content');
      expect(result).toContain('spec B content');
      expect(result!.match(/<!-- blessed from/g)).toBeNull();
    });

    it('strips header line from each tree file', async () => {
      tmpDir = await makeTmpDir();
      await saveBlessedFile(tmpDir, 'spec.md', 'clean content', 'ref');
      const result = await loadStandingIntent(tmpDir);
      expect(result).not.toContain('<!-- blessed from');
      expect(result).toContain('clean content');
    });

    it('truncates at maxChars and appends truncation note', async () => {
      tmpDir = await makeTmpDir();
      const longContent = 'x'.repeat(200);
      await saveBlessedFile(tmpDir, 'spec.md', longContent, 'ref');

      const result = await loadStandingIntent(tmpDir, 50);
      expect(result).not.toBeNull();
      expect(result!.endsWith('\n[standing intent truncated]')).toBe(true);
      expect(result!.length).toBeLessThanOrEqual(50 + '\n[standing intent truncated]'.length);
    });

    it('returns just tree files (no legacy) when only saveBlessedFile used', async () => {
      tmpDir = await makeTmpDir();
      await saveBlessedFile(tmpDir, 'docs/spec.md', 'doc spec content', 'ref');
      const result = await loadStandingIntent(tmpDir);
      expect(result).toContain('## docs/spec.md');
      expect(result).toContain('doc spec content');
      expect(result).not.toContain('## (legacy blessed.md)');
    });
  });
});
