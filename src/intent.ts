import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { TRIBUNAL_LOCAL_DIR } from './config.js';

export const IntentEntrySchema = z.object({
  at: z.string().min(1),
  prompt: z.string().min(1),
});
export type IntentEntry = z.infer<typeof IntentEntrySchema>;

/** Absolute path to the JSONL intent file inside repoDir. */
export function intentPath(repoDir: string): string {
  return path.join(repoDir, TRIBUNAL_LOCAL_DIR, 'intent.jsonl');
}

/**
 * Append one intent entry (serialized as a single JSON line + newline) to
 * `.tribunal/intent.jsonl`, creating the directory and file if needed.
 * Mirrors the append pattern in history.ts.
 */
export async function appendIntent(repoDir: string, entry: IntentEntry): Promise<void> {
  const filePath = intentPath(repoDir);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.appendFile(filePath, JSON.stringify(entry) + '\n', 'utf8');
}

/**
 * Load all intent entries newer than sinceIso from `.tribunal/intent.jsonl`.
 *
 * - Missing file → returns [].
 * - Lines that fail JSON.parse or zod schema → SKIP silently (corrupt tolerance).
 * - ISO strings compare lexicographically, so `entry.at > sinceIso` is correct
 *   for filtering by wall-clock time as long as dates are ISO 8601 UTC strings
 *   (which toISOString() always produces). The boundary is strictly-greater:
 *   an entry whose at equals sinceIso is EXCLUDED.
 * - Returns entries in file order.
 */
export async function loadIntentSince(
  repoDir: string,
  sinceIso: string | null,
): Promise<IntentEntry[]> {
  const filePath = intentPath(repoDir);
  let raw: string;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (cause: unknown) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw cause;
  }

  const entries: IntentEntry[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') continue;

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      // corrupt line — skip silently
      continue;
    }

    const result = IntentEntrySchema.safeParse(parsed);
    if (!result.success) {
      // schema-violating line — skip silently
      continue;
    }

    // ISO strings compare lexicographically — strictly-greater filter
    if (sinceIso !== null && result.data.at <= sinceIso) {
      continue;
    }

    entries.push(result.data);
  }

  return entries;
}
