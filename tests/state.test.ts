import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { execa } from 'execa';
import {
  StateSchema,
  TRIBUNAL_LOCAL_DIR,
  statePath,
  loadState,
  saveState,
  currentHead,
  initBaseline,
} from '../src/state.js';
import { makeTempRepo, cleanup } from './helpers/tempRepo.js';

describe('state module', () => {
  describe('StateSchema', () => {
    it('accepts valid state with baselineRef', () => {
      const state = { baselineRef: 'abc123def456' };
      expect(StateSchema.parse(state)).toEqual(state);
    });

    it('rejects state with empty baselineRef', () => {
      expect(() => StateSchema.parse({ baselineRef: '' })).toThrow();
    });

    it('rejects state with missing baselineRef', () => {
      expect(() => StateSchema.parse({})).toThrow();
    });
  });

  describe('statePath', () => {
    it('returns <repoDir>/.tribunal/state.json', () => {
      expect(statePath('/some/repo')).toBe('/some/repo/.tribunal/state.json');
    });
  });

  describe('saveState / loadState round-trip', () => {
    let repoDir: string;

    beforeEach(async () => {
      repoDir = await makeTempRepo();
    });

    afterEach(async () => {
      await cleanup(repoDir);
    });

    it('saves then loads back the exact state', async () => {
      const state = { baselineRef: 'abc123def456' };
      await saveState(repoDir, state);
      const loaded = await loadState(repoDir);
      expect(loaded).toEqual(state);
    });

    it('writes pretty-printed JSON', async () => {
      await saveState(repoDir, { baselineRef: 'abc123def456' });
      const raw = await fs.readFile(statePath(repoDir), 'utf8');
      expect(raw).toContain('\n');
    });
  });

  describe('StateSchema intentCursor', () => {
    it('accepts state with intentCursor present', () => {
      const state = { baselineRef: 'abc123def456', intentCursor: '2026-06-10T00:00:00.000Z' };
      expect(StateSchema.parse(state)).toEqual(state);
    });

    it('accepts state without intentCursor (backward compat)', () => {
      const state = { baselineRef: 'abc123def456' };
      expect(StateSchema.parse(state)).toEqual(state);
    });

    it('rejects state with empty intentCursor', () => {
      expect(() => StateSchema.parse({ baselineRef: 'abc', intentCursor: '' })).toThrow();
    });
  });

  describe('loadState', () => {
    it('returns null when state file does not exist', async () => {
      const repoDir = await makeTempRepo();
      try {
        const result = await loadState(repoDir);
        expect(result).toBeNull();
      } finally {
        await cleanup(repoDir);
      }
    });

    it('throws on invalid JSON', async () => {
      const repoDir = await makeTempRepo();
      const dir = path.join(repoDir, TRIBUNAL_LOCAL_DIR);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'state.json'), '{ not valid json }', 'utf8');
      await expect(loadState(repoDir)).rejects.toThrow(/not valid|invalid/i);
      await cleanup(repoDir);
    });

    it('throws on schema violation (missing baselineRef)', async () => {
      const repoDir = await makeTempRepo();
      const dir = path.join(repoDir, TRIBUNAL_LOCAL_DIR);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'state.json'), JSON.stringify({}), 'utf8');
      await expect(loadState(repoDir)).rejects.toThrow(/invalid schema/i);
      await cleanup(repoDir);
    });

    it('throws on schema violation (empty baselineRef)', async () => {
      const repoDir = await makeTempRepo();
      const dir = path.join(repoDir, TRIBUNAL_LOCAL_DIR);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(
        path.join(dir, 'state.json'),
        JSON.stringify({ baselineRef: '' }),
        'utf8',
      );
      await expect(loadState(repoDir)).rejects.toThrow(/invalid schema/i);
      await cleanup(repoDir);
    });

    it('loads old state file without intentCursor (backward compat)', async () => {
      const repoDir = await makeTempRepo();
      const dir = path.join(repoDir, TRIBUNAL_LOCAL_DIR);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(
        path.join(dir, 'state.json'),
        JSON.stringify({ baselineRef: 'deadbeef1234' }),
        'utf8',
      );
      const loaded = await loadState(repoDir);
      expect(loaded).toEqual({ baselineRef: 'deadbeef1234' });
      expect(loaded?.intentCursor).toBeUndefined();
      await cleanup(repoDir);
    });

    it('loads state file with intentCursor', async () => {
      const repoDir = await makeTempRepo();
      const dir = path.join(repoDir, TRIBUNAL_LOCAL_DIR);
      await fs.mkdir(dir, { recursive: true });
      const iso = '2026-06-10T12:00:00.000Z';
      await fs.writeFile(
        path.join(dir, 'state.json'),
        JSON.stringify({ baselineRef: 'deadbeef1234', intentCursor: iso }),
        'utf8',
      );
      const loaded = await loadState(repoDir);
      expect(loaded?.intentCursor).toBe(iso);
      await cleanup(repoDir);
    });
  });

  describe('currentHead', () => {
    let repoDir: string;

    beforeEach(async () => {
      repoDir = await makeTempRepo();
    });

    afterEach(async () => {
      await cleanup(repoDir);
    });

    it('returns the current HEAD SHA of the temp repo', async () => {
      const head = await currentHead(repoDir);
      // The temp repo has a valid SHA after init
      expect(head).toMatch(/^[a-f0-9]{40}$/);
      // Verify it matches git rev-parse HEAD
      const gitHead = await execa('git', ['-C', repoDir, 'rev-parse', 'HEAD']);
      expect(head).toBe(gitHead.stdout.trim());
    });
  });

  describe('initBaseline', () => {
    let repoDir: string;

    beforeEach(async () => {
      repoDir = await makeTempRepo();
    });

    afterEach(async () => {
      await cleanup(repoDir);
    });

    it('sets baselineRef to currentHead and saves state', async () => {
      const state = await initBaseline(repoDir);
      expect(state.baselineRef).toMatch(/^[a-f0-9]{40}$/);
      // Verify it was saved
      const loaded = await loadState(repoDir);
      expect(loaded).toEqual(state);
    });

    it('baselineRef equals the repo HEAD', async () => {
      const state = await initBaseline(repoDir);
      const head = await currentHead(repoDir);
      expect(state.baselineRef).toBe(head);
    });

    it('creates state.json in .tribunal/ directory', async () => {
      await initBaseline(repoDir);
      const stateFile = statePath(repoDir);
      const exists = await fs
        .access(stateFile)
        .then(() => true)
        .catch(() => false);
      expect(exists).toBe(true);
    });
  });
});
