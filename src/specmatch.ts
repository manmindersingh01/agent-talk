import picomatch from 'picomatch';
import path from 'node:path';

export const DEFAULT_SPEC_PATTERNS = [
  'spec.md',
  'specs/**/*.md',
  'docs/**/specs/**/*.md',
  'docs/**/plans/**/*.md',
];

/**
 * Returns true if `file` matches any of the given glob patterns.
 * Uses picomatch with { dot: false } so dotfile directories are excluded.
 */
export function isSpecFile(patterns: string[], file: string): boolean {
  return patterns.some((pattern) => picomatch(pattern, { dot: false })(file));
}

/**
 * Returns the subset of `files` that match any of the given glob patterns.
 */
export function matchSpecFiles(patterns: string[], files: string[]): string[] {
  return files.filter((file) => isSpecFile(patterns, file));
}

/**
 * Returns true if the file looks like a spec or plan document —
 * basename matches /spec|plan/i AND extension is .md.
 * Used as a heuristic to flag stray doc-like files outside configured patterns.
 */
export function looksDocLike(file: string): boolean {
  const basename = path.basename(file, '.md');
  if (!file.endsWith('.md')) return false;
  return /spec|plan/i.test(basename);
}
