import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import {
  AgentNameSchema,
  ConfigSchema,
  ModeSchema,
  TRIBUNAL_LOCAL_DIR,
  configPath,
  loadConfig,
  saveConfig,
  ensureTribunalIgnored,
} from '../src/config.js';
import { DEFAULT_SPEC_PATTERNS } from '../src/specmatch.js';

function makeTmpDir(): Promise<string> {
  const dir = path.join(os.tmpdir(), `tribunal-config-test-${randomUUID().slice(0, 8)}`);
  return fs.mkdir(dir, { recursive: true }).then(() => dir);
}

async function removeTmpDir(dir: string): Promise<void> {
  await fs.rm(dir, { recursive: true, force: true });
}

describe('config module', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await makeTmpDir();
  });

  afterEach(async () => {
    await removeTmpDir(tmpDir);
  });

  describe('AgentNameSchema', () => {
    it('accepts claude', () => {
      expect(AgentNameSchema.parse('claude')).toBe('claude');
    });

    it('accepts codex', () => {
      expect(AgentNameSchema.parse('codex')).toBe('codex');
    });

    it('rejects unknown agent names', () => {
      expect(() => AgentNameSchema.parse('gemini')).toThrow();
    });
  });

  describe('ModeSchema', () => {
    it('accepts approval', () => {
      expect(ModeSchema.parse('approval')).toBe('approval');
    });

    it('accepts auto', () => {
      expect(ModeSchema.parse('auto')).toBe('auto');
    });

    it('rejects unknown mode', () => {
      expect(() => ModeSchema.parse('manual')).toThrow();
    });
  });

  describe('ConfigSchema', () => {
    it('accepts valid worker/observer pair', () => {
      expect(ConfigSchema.parse({ worker: 'claude', observer: 'codex' })).toEqual({
        worker: 'claude',
        observer: 'codex',
        mode: 'approval',
        specPatterns: DEFAULT_SPEC_PATTERNS,
      });
    });

    it('rejects missing fields', () => {
      expect(() => ConfigSchema.parse({ worker: 'claude' })).toThrow();
    });

    it('old config without mode field parses and defaults mode to approval', () => {
      const oldConfig = { worker: 'claude', observer: 'codex' };
      const parsed = ConfigSchema.parse(oldConfig);
      expect(parsed.mode).toBe('approval');
    });

    it('round-trip with mode auto', () => {
      const config = { worker: 'claude', observer: 'codex', mode: 'auto' } as const;
      const parsed = ConfigSchema.parse(config);
      expect(parsed).toEqual({ worker: 'claude', observer: 'codex', mode: 'auto', specPatterns: DEFAULT_SPEC_PATTERNS });
    });

    it('fills DEFAULT_SPEC_PATTERNS when no specPatterns or specPath provided', () => {
      const oldConfig = { worker: 'claude', observer: 'codex' };
      const parsed = ConfigSchema.parse(oldConfig);
      expect(parsed.specPatterns).toEqual(DEFAULT_SPEC_PATTERNS);
    });

    it('backward compat: legacy {specPath: "custom.md"} parses → specPatterns: ["custom.md"]', () => {
      const legacy = { worker: 'claude', observer: 'codex', mode: 'approval', specPath: 'custom.md' };
      const parsed = ConfigSchema.parse(legacy);
      expect(parsed.specPatterns).toEqual(['custom.md']);
    });

    it('round-trips a custom specPatterns array', () => {
      const config = { worker: 'claude', observer: 'codex', specPatterns: ['docs/spec.md', 'specs/**/*.md'] };
      const parsed = ConfigSchema.parse(config);
      expect(parsed.specPatterns).toEqual(['docs/spec.md', 'specs/**/*.md']);
    });

    it('rejects empty specPatterns array', () => {
      expect(() => ConfigSchema.parse({ worker: 'claude', observer: 'codex', specPatterns: [] })).toThrow();
    });

    it('rejects specPatterns array with empty string entry', () => {
      expect(() => ConfigSchema.parse({ worker: 'claude', observer: 'codex', specPatterns: [''] })).toThrow();
    });
  });

  describe('TRIBUNAL_LOCAL_DIR', () => {
    it('is the string .tribunal', () => {
      expect(TRIBUNAL_LOCAL_DIR).toBe('.tribunal');
    });
  });

  describe('configPath', () => {
    it('returns <repoDir>/.tribunal/config.json', () => {
      expect(configPath('/some/repo')).toBe('/some/repo/.tribunal/config.json');
    });
  });

  describe('saveConfig / loadConfig round-trip', () => {
    it('saves then loads back the exact config', async () => {
      const config = { worker: 'claude' as const, observer: 'codex' as const, mode: 'approval' as const, specPatterns: ['spec.md'] as [string] };
      await saveConfig(tmpDir, config);
      const loaded = await loadConfig(tmpDir);
      expect(loaded).toEqual(config);
    });

    it('loading an old config without specPatterns fills DEFAULT_SPEC_PATTERNS', async () => {
      // Write a config JSON without specPatterns (old format)
      const dir = path.join(tmpDir, TRIBUNAL_LOCAL_DIR);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'config.json'), JSON.stringify({ worker: 'claude', observer: 'codex', mode: 'approval' }), 'utf8');
      const loaded = await loadConfig(tmpDir);
      expect(loaded?.specPatterns).toEqual(DEFAULT_SPEC_PATTERNS);
    });

    it('loading an old config with specPath migrates to specPatterns', async () => {
      const dir = path.join(tmpDir, TRIBUNAL_LOCAL_DIR);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'config.json'), JSON.stringify({ worker: 'claude', observer: 'codex', mode: 'approval', specPath: 'custom.md' }), 'utf8');
      const loaded = await loadConfig(tmpDir);
      expect(loaded?.specPatterns).toEqual(['custom.md']);
    });

    it('writes pretty-printed JSON', async () => {
      await saveConfig(tmpDir, { worker: 'codex', observer: 'claude', mode: 'approval', specPatterns: DEFAULT_SPEC_PATTERNS });
      const raw = await fs.readFile(configPath(tmpDir), 'utf8');
      // Pretty JSON contains newlines and spaces
      expect(raw).toContain('\n');
    });
  });

  describe('loadConfig', () => {
    it('returns null when config file does not exist', async () => {
      const result = await loadConfig(tmpDir);
      expect(result).toBeNull();
    });

    it('throws on invalid JSON with a message matching /not valid|invalid/i', async () => {
      const dir = path.join(tmpDir, TRIBUNAL_LOCAL_DIR);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'config.json'), '{ not valid json }', 'utf8');
      await expect(loadConfig(tmpDir)).rejects.toThrow(/not valid|invalid/i);
    });

    it('throws on schema-violating JSON (bad agent name)', async () => {
      const dir = path.join(tmpDir, TRIBUNAL_LOCAL_DIR);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(
        path.join(dir, 'config.json'),
        JSON.stringify({ worker: 'gemini', observer: 'claude' }),
        'utf8',
      );
      await expect(loadConfig(tmpDir)).rejects.toThrow();
    });
  });

  describe('ensureTribunalIgnored', () => {
    it('creates .gitignore with .tribunal/ line when no .gitignore exists', async () => {
      const modified = await ensureTribunalIgnored(tmpDir);
      expect(modified).toBe(true);
      const content = await fs.readFile(path.join(tmpDir, '.gitignore'), 'utf8');
      expect(content).toContain('.tribunal/');
    });

    it('appends .tribunal/ to an existing .gitignore that does not contain it', async () => {
      await fs.writeFile(path.join(tmpDir, '.gitignore'), 'node_modules/\n.env\n', 'utf8');
      const modified = await ensureTribunalIgnored(tmpDir);
      expect(modified).toBe(true);
      const content = await fs.readFile(path.join(tmpDir, '.gitignore'), 'utf8');
      expect(content).toContain('.tribunal/');
      expect(content).toContain('node_modules/');
    });

    it('is idempotent: second call returns false and does not modify the file', async () => {
      await ensureTribunalIgnored(tmpDir);
      const contentAfterFirst = await fs.readFile(path.join(tmpDir, '.gitignore'), 'utf8');

      const modified = await ensureTribunalIgnored(tmpDir);
      expect(modified).toBe(false);

      const contentAfterSecond = await fs.readFile(path.join(tmpDir, '.gitignore'), 'utf8');
      expect(contentAfterSecond).toBe(contentAfterFirst);
    });

    it('does not add .tribunal/ if .tribunal (without slash) already present', async () => {
      await fs.writeFile(path.join(tmpDir, '.gitignore'), '.tribunal\n', 'utf8');
      const modified = await ensureTribunalIgnored(tmpDir);
      expect(modified).toBe(false);
    });

    it('does not glue .tribunal/ onto the last line when file has no trailing newline', async () => {
      const gitignorePath = path.join(tmpDir, '.gitignore');
      await fs.writeFile(gitignorePath, 'node_modules/', 'utf8');
      const modified = await ensureTribunalIgnored(tmpDir);
      expect(modified).toBe(true);
      const content = await fs.readFile(gitignorePath, 'utf8');
      expect(content).toBe('node_modules/\n.tribunal/\n');
    });
  });
});
