import { promises as fs } from 'node:fs';
import path from 'node:path';
import { TRIBUNAL_LOCAL_DIR } from './config.js';

/**
 * Path to the blessed standing intent file inside repoDir.
 * Resolves to `.tribunal/blessed.md`.
 */
export function blessedPath(repoDir: string): string {
  return path.join(repoDir, TRIBUNAL_LOCAL_DIR, 'blessed.md');
}

/**
 * Load the blessed standing intent from `.tribunal/blessed.md`.
 *
 * - Returns null if the file does not exist (ENOENT).
 * - Strips the first line ONLY if it starts with `<!-- blessed from`.
 * - Returns the content trimmed.
 * - Other errors (permission denied, EISDIR, etc.) propagate.
 */
export async function loadBlessed(repoDir: string): Promise<string | null> {
  const filePath = blessedPath(repoDir);
  let raw: string;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (cause: unknown) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw cause;
  }

  const lines = raw.split('\n');
  // Strip the first line if it starts with <!-- blessed from
  if (lines.length > 0 && lines[0]!.startsWith('<!-- blessed from')) {
    lines.shift();
  }

  const content = lines.join('\n').trim();
  return content;
}

/**
 * Save content as blessed standing intent to `.tribunal/blessed.md`.
 *
 * Writes:
 * ```
 * <!-- blessed from <sourcePath> at <iso timestamp> -->
 * <content>
 * ```
 *
 * Creates `.tribunal/` directory if needed (mkdir -p).
 */
export async function saveBlessed(
  repoDir: string,
  content: string,
  sourcePath: string,
): Promise<void> {
  const filePath = blessedPath(repoDir);
  const timestamp = new Date().toISOString();
  const header = `<!-- blessed from ${sourcePath} at ${timestamp} -->`;
  const full = `${header}\n${content}`;

  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, full, 'utf8');
}
