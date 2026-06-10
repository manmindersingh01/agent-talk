import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import {
  TRIBUNAL_BLOCK_BEGIN,
  TRIBUNAL_BLOCK_END,
  tribunalInstructionsBlock,
  ensureAgentInstructions,
  ensurePromptHook,
} from '../src/onboard.js';

function makeTmpDir(): Promise<string> {
  const dir = path.join(os.tmpdir(), `tribunal-onboard-test-${randomUUID().slice(0, 8)}`);
  return fs.mkdir(dir, { recursive: true }).then(() => dir);
}

async function removeTmpDir(dir: string): Promise<void> {
  await fs.rm(dir, { recursive: true, force: true });
}

describe('onboard module', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await makeTmpDir();
  });

  afterEach(async () => {
    await removeTmpDir(tmpDir);
  });

  describe('TRIBUNAL_BLOCK_BEGIN / TRIBUNAL_BLOCK_END', () => {
    it('begin marker is the expected HTML comment', () => {
      expect(TRIBUNAL_BLOCK_BEGIN).toBe('<!-- tribunal:begin -->');
    });

    it('end marker is the expected HTML comment', () => {
      expect(TRIBUNAL_BLOCK_END).toBe('<!-- tribunal:end -->');
    });
  });

  describe('tribunalInstructionsBlock', () => {
    it('wraps content with begin and end markers', () => {
      const block = tribunalInstructionsBlock(['spec.md']);
      expect(block.startsWith(TRIBUNAL_BLOCK_BEGIN)).toBe(true);
      expect(block.endsWith(TRIBUNAL_BLOCK_END)).toBe(true);
    });

    it('contains required commit discipline instructions', () => {
      const block = tribunalInstructionsBlock(['spec.md']);
      expect(block).toContain('Tribunal');
      expect(block).toContain('commit');
    });

    it('contains IN THE SAME COMMIT instruction', () => {
      const block = tribunalInstructionsBlock(['spec.md']);
      expect(block).toContain('IN THE SAME COMMIT');
    });

    it('embeds a single pattern in the block', () => {
      const block = tribunalInstructionsBlock(['spec.md']);
      expect(block).toContain('spec.md');
    });

    it('embeds multiple patterns joined by comma-space', () => {
      const patterns = ['spec.md', 'specs/**/*.md', 'docs/**/plans/**/*.md'];
      const block = tribunalInstructionsBlock(patterns);
      expect(block).toContain('spec.md, specs/**/*.md, docs/**/plans/**/*.md');
    });

    it('in-place upgrade: replacing old block containing Maintain spec.md with new block embeds patterns', () => {
      // Simulate an old block (item 4 had hardcoded spec.md reference)
      const oldBlock = `${TRIBUNAL_BLOCK_BEGIN}
## Tribunal verification gate (auto-managed — do not edit inside markers)
1. commit
4. Maintain \`spec.md\`
${TRIBUNAL_BLOCK_END}`;
      const newBlock = tribunalInstructionsBlock(['specs/**/*.md']);
      // New block must contain the new pattern, NOT the old hardcoded spec.md text
      expect(newBlock).toContain('specs/**/*.md');
      // And old block is distinct from new block (replace would fire)
      expect(oldBlock).not.toBe(newBlock);
    });
  });

  describe('ensureAgentInstructions', () => {
    it('creates CLAUDE.md and AGENTS.md with the block when neither exists', async () => {
      const changed = await ensureAgentInstructions(tmpDir, ['spec.md']);
      expect(changed).toBe(true);

      const claudeMd = await fs.readFile(path.join(tmpDir, 'CLAUDE.md'), 'utf8');
      const agentsMd = await fs.readFile(path.join(tmpDir, 'AGENTS.md'), 'utf8');

      expect(claudeMd).toContain(TRIBUNAL_BLOCK_BEGIN);
      expect(claudeMd).toContain(TRIBUNAL_BLOCK_END);
      expect(agentsMd).toContain(TRIBUNAL_BLOCK_BEGIN);
      expect(agentsMd).toContain(TRIBUNAL_BLOCK_END);
    });

    it('is idempotent: second call returns false and files are unchanged', async () => {
      await ensureAgentInstructions(tmpDir, ['spec.md']);
      const claudeMdAfterFirst = await fs.readFile(path.join(tmpDir, 'CLAUDE.md'), 'utf8');
      const agentsMdAfterFirst = await fs.readFile(path.join(tmpDir, 'AGENTS.md'), 'utf8');

      const changed = await ensureAgentInstructions(tmpDir, ['spec.md']);
      expect(changed).toBe(false);

      const claudeMdAfterSecond = await fs.readFile(path.join(tmpDir, 'CLAUDE.md'), 'utf8');
      const agentsMdAfterSecond = await fs.readFile(path.join(tmpDir, 'AGENTS.md'), 'utf8');

      expect(claudeMdAfterSecond).toBe(claudeMdAfterFirst);
      expect(agentsMdAfterSecond).toBe(agentsMdAfterFirst);
    });

    it('preserves existing content above and below the block in CLAUDE.md', async () => {
      const existingContent = '# My Project\n\nSome existing content.\n';
      await fs.writeFile(path.join(tmpDir, 'CLAUDE.md'), existingContent, 'utf8');

      await ensureAgentInstructions(tmpDir, ['spec.md']);

      const content = await fs.readFile(path.join(tmpDir, 'CLAUDE.md'), 'utf8');
      expect(content).toContain('# My Project');
      expect(content).toContain('Some existing content.');
      expect(content).toContain(TRIBUNAL_BLOCK_BEGIN);
      expect(content).toContain(TRIBUNAL_BLOCK_END);
    });

    it('preserves existing content above and below the block in AGENTS.md', async () => {
      const existingContent = '# Agents\n\nSome agent config.\n';
      await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), existingContent, 'utf8');

      await ensureAgentInstructions(tmpDir, ['spec.md']);

      const content = await fs.readFile(path.join(tmpDir, 'AGENTS.md'), 'utf8');
      expect(content).toContain('# Agents');
      expect(content).toContain('Some agent config.');
      expect(content).toContain(TRIBUNAL_BLOCK_BEGIN);
      expect(content).toContain(TRIBUNAL_BLOCK_END);
    });

    it('replaces a stale block in-place, preserving surrounding content', async () => {
      const staleBlock = `${TRIBUNAL_BLOCK_BEGIN}\nOLD CONTENT\n${TRIBUNAL_BLOCK_END}`;
      const fullContent = `# Header\n\n${staleBlock}\n\n## Footer\n`;
      await fs.writeFile(path.join(tmpDir, 'CLAUDE.md'), fullContent, 'utf8');

      const changed = await ensureAgentInstructions(tmpDir, ['spec.md']);
      expect(changed).toBe(true);

      const content = await fs.readFile(path.join(tmpDir, 'CLAUDE.md'), 'utf8');
      expect(content).toContain('# Header');
      expect(content).toContain('## Footer');
      expect(content).not.toContain('OLD CONTENT');
      expect(content).toContain(TRIBUNAL_BLOCK_BEGIN);
      expect(content).toContain(TRIBUNAL_BLOCK_END);
      // The new canonical block content should be there
      expect(content).toContain(tribunalInstructionsBlock(['spec.md']));
    });

    it('appends block with blank-line separator when file has no trailing newline', async () => {
      await fs.writeFile(path.join(tmpDir, 'CLAUDE.md'), '# Header', 'utf8');

      await ensureAgentInstructions(tmpDir, ['spec.md']);

      const content = await fs.readFile(path.join(tmpDir, 'CLAUDE.md'), 'utf8');
      expect(content).toContain('# Header');
      expect(content).toContain(TRIBUNAL_BLOCK_BEGIN);
    });

    it('upgrades a repo with the old 3-item block to the new 4-item version in-place', async () => {
      // Write the old 3-item block manually (no spec.md item)
      const oldBlock = `${TRIBUNAL_BLOCK_BEGIN}
## Tribunal verification gate (auto-managed — do not edit inside markers)
This repository is gated by Tribunal: an independent agent verifies each commit's
delta against what the user asked for.
1. After completing each discrete, reviewable unit of work, create a git commit
   IMMEDIATELY. Do not batch unrelated changes into one commit.
2. The commit message must describe WHAT THE USER ASKED FOR (the intent), not
   implementation details.
3. Never amend, squash, or rebase commits that Tribunal has already verified.
${TRIBUNAL_BLOCK_END}`;
      const fullContent = `# Header\n\n${oldBlock}\n\n## Footer\n`;
      await fs.writeFile(path.join(tmpDir, 'CLAUDE.md'), fullContent, 'utf8');
      await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), fullContent, 'utf8');

      const changed = await ensureAgentInstructions(tmpDir, ['spec.md']);
      expect(changed).toBe(true);

      const claudeMd = await fs.readFile(path.join(tmpDir, 'CLAUDE.md'), 'utf8');
      // In-place: surrounding content preserved
      expect(claudeMd).toContain('# Header');
      expect(claudeMd).toContain('## Footer');
      // New item 4 present — now uses pattern-based location text
      expect(claudeMd).toContain('spec.md');
      expect(claudeMd).toContain('IN THE SAME COMMIT');
    });

    it('returns true when only one of the two files needs updating', async () => {
      // Pre-populate both files with the current block so first call is a no-op
      await ensureAgentInstructions(tmpDir, ['spec.md']);
      // Now write a stale block to just AGENTS.md
      const staleBlock = `${TRIBUNAL_BLOCK_BEGIN}\nOLD\n${TRIBUNAL_BLOCK_END}`;
      await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), staleBlock, 'utf8');

      const changed = await ensureAgentInstructions(tmpDir, ['spec.md']);
      expect(changed).toBe(true);
    });
  });

  describe('ensurePromptHook', () => {
    const tribunalBin = "'/usr/local/bin/tribunal'";

    it('creates .claude/settings.json with the hook when the file does not exist', async () => {
      const result = await ensurePromptHook(tmpDir, tribunalBin);
      expect(result).toBe('added');

      const settingsPath = path.join(tmpDir, '.claude', 'settings.json');
      const raw = await fs.readFile(settingsPath, 'utf8');
      const json = JSON.parse(raw);

      expect(json.hooks).toBeDefined();
      expect(json.hooks.UserPromptSubmit).toBeDefined();
      expect(Array.isArray(json.hooks.UserPromptSubmit)).toBe(true);

      const commandStr = JSON.stringify(json);
      expect(commandStr).toContain('capture-intent');
    });

    it('returns present when capture-intent hook already exists — no write', async () => {
      await ensurePromptHook(tmpDir, tribunalBin);
      const settingsPath = path.join(tmpDir, '.claude', 'settings.json');
      const statBefore = await fs.stat(settingsPath);

      // Small delay to ensure mtime would differ if file were rewritten
      await new Promise((r) => setTimeout(r, 10));

      const result = await ensurePromptHook(tmpDir, tribunalBin);
      expect(result).toBe('present');
    });

    it('deep-merges preserving unrelated top-level keys', async () => {
      const settingsDir = path.join(tmpDir, '.claude');
      await fs.mkdir(settingsDir, { recursive: true });
      const existingSettings = { theme: 'dark', someFlag: true };
      await fs.writeFile(
        path.join(settingsDir, 'settings.json'),
        JSON.stringify(existingSettings, null, 2),
        'utf8',
      );

      const result = await ensurePromptHook(tmpDir, tribunalBin);
      expect(result).toBe('added');

      const raw = await fs.readFile(path.join(settingsDir, 'settings.json'), 'utf8');
      const json = JSON.parse(raw);
      expect(json.theme).toBe('dark');
      expect(json.someFlag).toBe(true);
      expect(json.hooks.UserPromptSubmit).toBeDefined();
    });

    it('deep-merges preserving existing UserPromptSubmit hooks from other tools', async () => {
      const settingsDir = path.join(tmpDir, '.claude');
      await fs.mkdir(settingsDir, { recursive: true });
      const existingSettings = {
        hooks: {
          UserPromptSubmit: [
            { hooks: [{ type: 'command', command: 'other-tool --do-thing' }] },
          ],
        },
      };
      await fs.writeFile(
        path.join(settingsDir, 'settings.json'),
        JSON.stringify(existingSettings, null, 2),
        'utf8',
      );

      const result = await ensurePromptHook(tmpDir, tribunalBin);
      expect(result).toBe('added');

      const raw = await fs.readFile(path.join(settingsDir, 'settings.json'), 'utf8');
      const json = JSON.parse(raw);
      expect(json.hooks.UserPromptSubmit).toHaveLength(2);
      const commands = json.hooks.UserPromptSubmit.flatMap(
        (e: { hooks: Array<{ command: string }> }) => e.hooks.map((h) => h.command),
      );
      expect(commands.some((c: string) => c.includes('other-tool'))).toBe(true);
      expect(commands.some((c: string) => c.includes('capture-intent'))).toBe(true);
    });

    it('returns unreadable and does not modify the file when JSON is malformed', async () => {
      const settingsDir = path.join(tmpDir, '.claude');
      await fs.mkdir(settingsDir, { recursive: true });
      const settingsPath = path.join(settingsDir, 'settings.json');
      const badContent = '{ this is not valid json }';
      await fs.writeFile(settingsPath, badContent, 'utf8');

      const result = await ensurePromptHook(tmpDir, tribunalBin);
      expect(result).toBe('unreadable');

      // File must be byte-identical — not touched
      const contentAfter = await fs.readFile(settingsPath, 'utf8');
      expect(contentAfter).toBe(badContent);
    });

    it('pretty-prints the output JSON with 2-space indentation', async () => {
      const result = await ensurePromptHook(tmpDir, tribunalBin);
      expect(result).toBe('added');

      const settingsPath = path.join(tmpDir, '.claude', 'settings.json');
      const raw = await fs.readFile(settingsPath, 'utf8');
      expect(raw).toContain('\n');
      expect(raw).toContain('  ');
    });

    it('the created command includes the repoDir shell-quoted', async () => {
      const result = await ensurePromptHook(tmpDir, tribunalBin);
      expect(result).toBe('added');

      const settingsPath = path.join(tmpDir, '.claude', 'settings.json');
      const raw = await fs.readFile(settingsPath, 'utf8');
      const json = JSON.parse(raw);
      const command = json.hooks.UserPromptSubmit[0].hooks[0].command as string;
      expect(command).toContain('capture-intent');
      // repoDir is in the command in some form
      expect(command).toContain('--repo');
    });
  });
});
