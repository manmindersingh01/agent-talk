import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { execa } from 'execa';

/** Create a throwaway git repo with one commit, so `git worktree add HEAD` works. */
export async function makeTempRepo(): Promise<string> {
  const dir = path.join(os.tmpdir(), `tribunal-test-${randomUUID().slice(0, 8)}`);
  await fs.mkdir(dir, { recursive: true });
  const git = (args: string[]) => execa('git', ['-C', dir, ...args]);
  await git(['init', '-q', '-b', 'main']);
  await git(['config', 'user.email', 'test@example.com']);
  await git(['config', 'user.name', 'Test']);
  await fs.writeFile(path.join(dir, 'README.md'), '# temp\n', 'utf8');
  await git(['add', '-A']);
  await git(['commit', '-q', '-m', 'init']);
  return dir;
}

export async function cleanup(dir: string): Promise<void> {
  await fs.rm(dir, { recursive: true, force: true });
}
