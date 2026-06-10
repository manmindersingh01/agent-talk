import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { execa } from 'execa';
import { TRIBUNAL_LOCAL_DIR } from './config.js';

export { TRIBUNAL_LOCAL_DIR };

export const StateSchema = z.object({
  baselineRef: z.string().min(1),
  intentCursor: z.string().min(1).optional(),
});
export type State = z.infer<typeof StateSchema>;

export function statePath(repoDir: string): string {
  return path.join(repoDir, TRIBUNAL_LOCAL_DIR, 'state.json');
}

export async function loadState(repoDir: string): Promise<State | null> {
  const filePath = statePath(repoDir);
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
    throw new Error(`state.json is not valid JSON at ${filePath}`, { cause });
  }
  try {
    return StateSchema.parse(json);
  } catch (cause) {
    throw new Error(`state.json has invalid schema at ${filePath}`, { cause });
  }
}

export async function saveState(repoDir: string, state: State): Promise<void> {
  const filePath = statePath(repoDir);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(state, null, 2), 'utf8');
}

export async function currentHead(repoDir: string): Promise<string> {
  const result = await execa('git', ['-C', repoDir, 'rev-parse', 'HEAD']);
  return result.stdout.trim();
}

export async function initBaseline(repoDir: string): Promise<State> {
  const baselineRef = await currentHead(repoDir);
  const state: State = { baselineRef };
  await saveState(repoDir, state);
  return state;
}
