import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { DEFAULT_SPEC_PATTERNS } from './specmatch.js';

/**
 * Per-repo metadata directory (.tribunal/) — stored inside the target repo.
 *
 * NOTE: This is distinct from protocol.ts's TRIBUNAL_DIR ('tribunal/'), which is
 * the worktree exchange directory used for contract.json / diff.patch / verdict.json
 * communication between agents. This constant controls config + state files that
 * belong to the target repo, not to a throwaway worktree.
 */
export const TRIBUNAL_LOCAL_DIR = '.tribunal';

export const AgentNameSchema = z.enum(['claude', 'codex']);
export type AgentName = z.infer<typeof AgentNameSchema>;

export const ModeSchema = z.enum(['approval', 'auto']);
export type Mode = z.infer<typeof ModeSchema>;

const ConfigSchemaInner = z.object({
  worker: AgentNameSchema,
  observer: AgentNameSchema,
  mode: ModeSchema.default('approval'),
  specPatterns: z.array(z.string().min(1)).min(1).default(DEFAULT_SPEC_PATTERNS),
});

/**
 * Backward-compat: if an old config JSON has `specPath` (string) and no
 * `specPatterns`, transform it before validation so old saved configs parse.
 * The legacy `specPath` key never persists on next save.
 */
export const ConfigSchema = z.preprocess((input) => {
  if (
    input !== null &&
    typeof input === 'object' &&
    !Array.isArray(input)
  ) {
    const obj = input as Record<string, unknown>;
    if (typeof obj['specPath'] === 'string' && obj['specPatterns'] === undefined) {
      const { specPath, ...rest } = obj;
      return { ...rest, specPatterns: [specPath] };
    }
  }
  return input;
}, ConfigSchemaInner);

export type Config = z.infer<typeof ConfigSchemaInner>;

export function configPath(repoDir: string): string {
  return path.join(repoDir, TRIBUNAL_LOCAL_DIR, 'config.json');
}

export async function loadConfig(repoDir: string): Promise<Config | null> {
  const filePath = configPath(repoDir);
  let raw: string;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (cause: unknown) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw cause;
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (cause) {
    throw new Error(`config.json is not valid JSON at ${filePath}`, { cause });
  }
  try {
    return ConfigSchema.parse(json);
  } catch (cause) {
    throw new Error(`config.json has invalid schema at ${filePath}`, { cause });
  }
}

export async function saveConfig(repoDir: string, config: Config): Promise<void> {
  const filePath = configPath(repoDir);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(config, null, 2), 'utf8');
}

/**
 * Ensures `.tribunal/` is listed in `<repoDir>/.gitignore`.
 * Creates .gitignore if it doesn't exist.
 * Returns true if the file was modified, false if already present (idempotent).
 */
export async function ensureTribunalIgnored(repoDir: string): Promise<boolean> {
  const gitignorePath = path.join(repoDir, '.gitignore');
  let content = '';
  try {
    content = await fs.readFile(gitignorePath, 'utf8');
  } catch (cause: unknown) {
    if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause;
    // file doesn't exist — we'll create it
  }

  const lines = content.split('\n').map((l) => l.trimEnd());
  const alreadyPresent = lines.some((l) => l === '.tribunal/' || l === '.tribunal');
  if (alreadyPresent) return false;

  const separator = content.length > 0 && !content.endsWith('\n') ? '\n' : '';
  await fs.writeFile(gitignorePath, `${content}${separator}.tribunal/\n`, 'utf8');
  return true;
}
