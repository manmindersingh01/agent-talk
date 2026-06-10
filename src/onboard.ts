import { promises as fs } from 'node:fs';
import path from 'node:path';
import { shq } from './chat.js';

export const TRIBUNAL_BLOCK_BEGIN = '<!-- tribunal:begin -->';
export const TRIBUNAL_BLOCK_END = '<!-- tribunal:end -->';

export function tribunalInstructionsBlock(specPatterns: string[]): string {
  const locations = specPatterns.join(', ');
  return `${TRIBUNAL_BLOCK_BEGIN}
## Tribunal verification gate (auto-managed — do not edit inside markers)
This repository is gated by Tribunal: an independent agent verifies each commit's
delta against what the user asked for.
1. After completing each discrete, reviewable unit of work, create a git commit
   IMMEDIATELY. Do not batch unrelated changes into one commit.
2. The commit message must describe WHAT THE USER ASKED FOR (the intent), not
   implementation details.
3. Never amend, squash, or rebase commits that Tribunal has already verified.
4. Maintain the project's specs/plans under these locations: ${locations}.
   If no spec exists yet, create \`spec.md\` from the user's first instruction
   (goal, scope, conventions). Update the relevant spec IN THE SAME COMMIT
   whenever the user's direction changes or new conventions emerge. Keep specs
   short and current — they are the project's standing intent.
${TRIBUNAL_BLOCK_END}`;
}

/**
 * Upsert the tribunal instructions block into a single markdown file.
 * - Missing file → create with just the block.
 * - Block present → replace in-place between/including the markers.
 * - Block absent → append (blank-line separated; handle missing trailing newline).
 * Returns true if the file was written, false if already up-to-date.
 */
async function upsertBlock(filePath: string, specPatterns: string[]): Promise<boolean> {
  const block = tribunalInstructionsBlock(specPatterns);

  let content: string | null = null;
  try {
    content = await fs.readFile(filePath, 'utf8');
  } catch (cause: unknown) {
    if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause;
    // File does not exist — create it with just the block
  }

  if (content === null) {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, block + '\n', 'utf8');
    return true;
  }

  // Block already present? Replace in-place using a regex that matches everything
  // from TRIBUNAL_BLOCK_BEGIN through TRIBUNAL_BLOCK_END (including their lines).
  const beginEscaped = TRIBUNAL_BLOCK_BEGIN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const endEscaped = TRIBUNAL_BLOCK_END.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const blockRegex = new RegExp(`${beginEscaped}[\\s\\S]*?${endEscaped}`);

  if (blockRegex.test(content)) {
    const replaced = content.replace(blockRegex, block);
    if (replaced === content) return false; // already up-to-date
    await fs.writeFile(filePath, replaced, 'utf8');
    return true;
  }

  // Block absent — append with blank-line separator
  const separator = content.length > 0 && !content.endsWith('\n') ? '\n\n' : '\n';
  await fs.writeFile(filePath, `${content}${separator}${block}\n`, 'utf8');
  return true;
}

/**
 * Ensure both CLAUDE.md and AGENTS.md in repoDir contain the tribunal
 * instructions block. Creates missing files; replaces stale blocks in-place;
 * appends to existing files that lack the block.
 * Returns true if either file was modified. Idempotent: second call returns false.
 */
export async function ensureAgentInstructions(repoDir: string, specPatterns: string[]): Promise<boolean> {
  const [claudeChanged, agentsChanged] = await Promise.all([
    upsertBlock(path.join(repoDir, 'CLAUDE.md'), specPatterns),
    upsertBlock(path.join(repoDir, 'AGENTS.md'), specPatterns),
  ]);
  return claudeChanged || agentsChanged;
}

/**
 * Ensure the tribunal capture-intent hook is registered in
 * `<repoDir>/.claude/settings.json`.
 *
 * Returns:
 *   'added'      — hook was not present and has been written.
 *   'present'    — a capture-intent command already exists; no write.
 *   'unreadable' — existing file contains invalid JSON; file not touched.
 *
 * tribunalBin must be a PRE-QUOTED shell-ready command string (same contract as
 * chat.ts: each word shell-quoted individually).
 */
export async function ensurePromptHook(
  repoDir: string,
  tribunalBin: string,
): Promise<'added' | 'present' | 'unreadable'> {
  const settingsPath = path.join(repoDir, '.claude', 'settings.json');
  const command = `${tribunalBin} capture-intent --repo ${shq(repoDir)}`;

  let existing: Record<string, unknown> = {};

  try {
    const raw = await fs.readFile(settingsPath, 'utf8');
    try {
      existing = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return 'unreadable';
    }
  } catch (cause: unknown) {
    if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause;
    // File does not exist — start from empty object
  }

  // Check whether any existing UserPromptSubmit command contains 'capture-intent'
  const existingHooks = existing['hooks'] as Record<string, unknown> | undefined;
  const existingUPS = existingHooks?.['UserPromptSubmit'];
  if (Array.isArray(existingUPS)) {
    const alreadyPresent = existingUPS.some((entry: unknown) => {
      if (typeof entry !== 'object' || entry === null) return false;
      const hooks = (entry as Record<string, unknown>)['hooks'];
      if (!Array.isArray(hooks)) return false;
      return hooks.some((h: unknown) => {
        if (typeof h !== 'object' || h === null) return false;
        const cmd = (h as Record<string, unknown>)['command'];
        return typeof cmd === 'string' && cmd.includes('capture-intent');
      });
    });
    if (alreadyPresent) return 'present';
  }

  // Deep-merge: build the updated settings object
  const newEntry = { hooks: [{ type: 'command', command }] };

  const currentHooksObj = (typeof existing['hooks'] === 'object' && existing['hooks'] !== null
    ? existing['hooks']
    : {}) as Record<string, unknown>;

  const currentUPS = Array.isArray(currentHooksObj['UserPromptSubmit'])
    ? (currentHooksObj['UserPromptSubmit'] as unknown[])
    : [];

  const updatedSettings: Record<string, unknown> = {
    ...existing,
    hooks: {
      ...currentHooksObj,
      UserPromptSubmit: [...currentUPS, newEntry],
    },
  };

  await fs.mkdir(path.dirname(settingsPath), { recursive: true });
  await fs.writeFile(settingsPath, JSON.stringify(updatedSettings, null, 2), 'utf8');
  return 'added';
}
