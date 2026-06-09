import { promises as fs } from 'node:fs';
import path from 'node:path';
import { tribunalPaths } from '../protocol.js';
import type { Verdict } from '../protocol.js';
import type { AgentAdapter, Instruction } from '../types.js';

export interface FakeAdapterOptions {
  name?: string;
  /** Relative path -> contents. build() writes these so the worktree has a non-empty diff. */
  filesToWrite?: Record<string, string>;
  /** The verdict verify() will write to tribunal/verdict.json. */
  verdict?: Verdict;
}

export class FakeAdapter implements AgentAdapter {
  readonly name: string;
  private readonly filesToWrite: Record<string, string>;
  private readonly verdict: Verdict;

  constructor(opts: FakeAdapterOptions = {}) {
    this.name = opts.name ?? 'fake';
    this.filesToWrite = opts.filesToWrite ?? { 'app.txt': 'hello from fake build\n' };
    this.verdict = opts.verdict ?? { status: 'PASS' };
  }

  async build(_instruction: Instruction, worktreeDir: string): Promise<void> {
    for (const [rel, contents] of Object.entries(this.filesToWrite)) {
      const abs = path.join(worktreeDir, rel);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, contents, 'utf8');
    }
  }

  async verify(worktreeDir: string): Promise<void> {
    const p = tribunalPaths(worktreeDir);
    await fs.mkdir(p.base, { recursive: true });
    await fs.writeFile(p.verdictFile, JSON.stringify(this.verdict, null, 2), 'utf8');
  }
}
