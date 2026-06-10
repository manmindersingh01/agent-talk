import { promises as fs } from 'node:fs';
import path from 'node:path';
import { TRIBUNAL_LOCAL_DIR } from './config.js';

/** Absolute path to the JSONL case-history file inside repoDir. */
export function historyPath(repoDir: string): string {
  return path.join(repoDir, TRIBUNAL_LOCAL_DIR, 'history.jsonl');
}

/**
 * Append one JSON record (serialized as a single line + newline) to
 * `.tribunal/history.jsonl`, creating the directory and file if needed.
 * Spec §20: the history file is the case-file seed; one line per delta event.
 */
export async function appendHistoryLine(repoDir: string, record: unknown): Promise<void> {
  const filePath = historyPath(repoDir);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.appendFile(filePath, JSON.stringify(record) + '\n', 'utf8');
}
