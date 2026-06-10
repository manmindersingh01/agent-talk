import { promises as fs, type Dirent } from 'node:fs';
import path from 'node:path';
import { TRIBUNAL_LOCAL_DIR } from './config.js';

// ---------------------------------------------------------------------------
// Multi-file blessed store
// ---------------------------------------------------------------------------

/**
 * Directory for per-file blessed content: `.tribunal/blessed/`
 */
export function blessedDirPath(repoDir: string): string {
  return path.join(repoDir, TRIBUNAL_LOCAL_DIR, 'blessed');
}

/**
 * Validate that relPath is safe: must not be absolute and must not contain
 * any `..` path segment. Inputs come from git diff names, but we seal it anyway.
 */
function assertSafeRelPath(relPath: string): void {
  if (path.isAbsolute(relPath)) {
    throw new Error(`relPath must not be absolute: ${relPath}`);
  }
  const segments = relPath.split(/[/\\]/);
  if (segments.includes('..')) {
    throw new Error(`relPath must not contain '..' segments: ${relPath}`);
  }
}

/**
 * Save `content` as a blessed file at `.tribunal/blessed/<relPath>`.
 * Writes a `<!-- blessed from <sourceNote> at <iso> -->` header line.
 * Creates nested directories as needed.
 * Throws if relPath is absolute or contains `..`.
 */
export async function saveBlessedFile(
  repoDir: string,
  relPath: string,
  content: string,
  sourceNote: string,
): Promise<void> {
  assertSafeRelPath(relPath);
  const filePath = path.join(blessedDirPath(repoDir), relPath);
  const timestamp = new Date().toISOString();
  const header = `<!-- blessed from ${sourceNote} at ${timestamp} -->`;
  const full = `${header}\n${content}`;
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, full, 'utf8');
}

/**
 * Strip the first line of `raw` if it starts with `<!-- blessed from`.
 * Returns the remaining content trimmed.
 */
function stripBlessedHeader(raw: string): string {
  const lines = raw.split('\n');
  if (lines.length > 0 && lines[0]!.startsWith('<!-- blessed from')) {
    lines.shift();
  }
  return lines.join('\n').trim();
}

/**
 * Recursively collect all files under `dir`, returning paths relative to `dir`.
 * Returns an empty array if `dir` does not exist.
 */
async function collectFilesUnder(dir: string, prefix = ''): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (cause: unknown) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw cause;
  }
  const results: string[] = [];
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      const nested = await collectFilesUnder(path.join(dir, entry.name), rel);
      results.push(...nested);
    } else {
      results.push(rel);
    }
  }
  return results;
}

/**
 * Load all blessed content as a combined standing intent string.
 *
 * - Legacy `.tribunal/blessed.md` (if present) → first section `## (legacy blessed.md)`
 * - Every file under `.tribunal/blessed/` sorted by relative path → each as `## <relPath>`
 * - Header lines stripped from each file.
 * - If total exceeds `maxChars` → clip and append `\n[standing intent truncated]`.
 * - Nothing blessed at all → returns null.
 */
export async function loadStandingIntent(
  repoDir: string,
  maxChars = 8000,
): Promise<string | null> {
  const sections: string[] = [];

  // Legacy single-file blessed.md
  const legacy = await loadBlessed(repoDir);
  if (legacy !== null) {
    sections.push(`## (legacy blessed.md)\n${legacy}`);
  }

  // Tree files under .tribunal/blessed/
  const blessedDir = blessedDirPath(repoDir);
  const relPaths = (await collectFilesUnder(blessedDir)).sort();
  for (const relPath of relPaths) {
    const filePath = path.join(blessedDir, relPath);
    const raw = await fs.readFile(filePath, 'utf8');
    const content = stripBlessedHeader(raw);
    sections.push(`## ${relPath}\n${content}`);
  }

  if (sections.length === 0) return null;

  let combined = sections.join('\n\n');

  if (combined.length > maxChars) {
    combined = combined.slice(0, maxChars) + '\n[standing intent truncated]';
  }

  return combined;
}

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
