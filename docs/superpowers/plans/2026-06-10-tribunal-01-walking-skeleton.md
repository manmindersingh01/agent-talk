# Tribunal — Sub-plan #1: Walking Skeleton — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the thinnest end-to-end happy path: `tribunal run "<task>"` drives a primary agent in a git worktree, captures the diff via git, compiles a trivial contract, drives a *different-vendor* adversary in a second worktree handed only `{contract, diff}`, reads and validates the adversary's `verdict.json`, and prints PASS/OBJECTION.

**Architecture:** A small TypeScript/Node library with one orchestration seam — the `AgentAdapter` interface — that every later subsystem hangs off. The conductor pipeline (`run()`) is fully unit-tested with a `FakeAdapter` (no API calls). Git is the diff source of truth; the verdict is an on-disk `tribunal/verdict.json` validated with zod. Real Claude Code / Codex adapters are implemented with an *injectable spawn* so their argv construction is unit-tested without spawning, and a documented manual smoke test exercises the real CLIs.

**Tech Stack:** TypeScript (ESM, NodeNext), Node ≥ 20, vitest (TDD), execa (subprocess), zod (verdict schema), commander (CLI). Real git via execa.

**Scope boundary (deliberate):** This sub-plan implements spec §4 (the adapter seam), §5 (happy-path flow), and §9 (git-as-diff-truth, on-disk verdict, empty-diff-is-an-error). It does **NOT** implement the SQLite state machine (§10), two-phase blind adversary + conductor-run tests (§8), the real two-tier contract (§7), selective gating (§18), or onboarding (§19) — those are later sub-plans. The skeleton's adversary is a simple LLM-judge that writes a verdict; turning it into the real gate is sub-plan #4.

---

## File Structure

```
package.json                 # ESM, deps, scripts
tsconfig.json                # NodeNext, strict
vitest.config.ts             # node env
.gitignore                   # node_modules, dist, .tribunal, tribunal/
src/
  types.ts                   # Instruction, Contract, Diff, AgentAdapter  (pure types, no Verdict)
  protocol.ts                # zod VerdictSchema + Verdict/Objection types + tribunal/ file paths + writeVerifyInputs + loadVerdict
  contract.ts                # compileContract (trivial: criteria = [instruction])
  worktree.ts                # createWorktree, captureDiff, removeWorktree  (real git)
  conductor.ts               # run() pipeline + EmptyDiffError  (the orchestration seam)
  cli.ts                     # makeProgram(runImpl) — commander wiring, injectable run
  bin.ts                     # #! entrypoint -> makeProgram().parseAsync()
  adapters/
    fake.ts                  # FakeAdapter (tests)
    claude.ts                # ClaudeAdapter (real, injectable spawn)
    codex.ts                 # CodexAdapter (real, injectable spawn)
tests/
  helpers/tempRepo.ts        # makeTempRepo / cleanup
  protocol.test.ts
  contract.test.ts
  worktree.test.ts
  fake.test.ts
  conductor.test.ts          # end-to-end with FakeAdapter
  cli.test.ts
  adapters.test.ts           # argv construction + spawn invocation (no real CLI)
```

**Responsibilities are split by concern, not layer:** `protocol.ts` owns the on-disk file contract (the only place that knows the `tribunal/` layout and the verdict schema); `worktree.ts` owns all git; `conductor.ts` owns sequencing only and depends on the others through narrow function signatures. `Verdict`/`Objection` types are owned by `protocol.ts` (inferred from the zod schema) so the runtime validator and the static type can never drift.

---

## Task 1: Project scaffolding + toolchain

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`
- Test: `tests/smoke.test.ts`

- [ ] **Step 1: Write the failing smoke test**

Create `tests/smoke.test.ts`:

```ts
import { describe, it, expect } from 'vitest';

describe('toolchain', () => {
  it('runs typescript tests', () => {
    const x: number = 1 + 1;
    expect(x).toBe(2);
  });
});
```

- [ ] **Step 2: Run it to verify it fails (no toolchain yet)**

Run: `npx vitest run`
Expected: FAIL — `vitest: command not found` / no `package.json`.

- [ ] **Step 3: Create `package.json`**

```json
{
  "name": "tribunal",
  "version": "0.0.1",
  "description": "Local cross-vendor adversarial verification gate for AI coding agents",
  "type": "module",
  "bin": { "tribunal": "dist/bin.js" },
  "scripts": {
    "build": "tsc -p tsconfig.json",
    "dev": "tsx src/bin.ts",
    "test": "vitest run",
    "test:watch": "vitest"
  },
  "engines": { "node": ">=20" },
  "dependencies": {
    "commander": "^12.1.0",
    "execa": "^9.5.1",
    "zod": "^3.23.8"
  },
  "devDependencies": {
    "@types/node": "^22.9.0",
    "tsx": "^4.19.2",
    "typescript": "^5.6.3",
    "vitest": "^2.1.5"
  }
}
```

- [ ] **Step 4: Create `tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "outDir": "dist",
    "rootDir": ".",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "declaration": true,
    "types": ["node"]
  },
  "include": ["src/**/*.ts", "tests/**/*.ts"]
}
```

- [ ] **Step 5: Create `vitest.config.ts`**

```ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    testTimeout: 20000,
  },
});
```

- [ ] **Step 6: Create `.gitignore`**

```
node_modules/
dist/
.tribunal/
tribunal/
*.tsbuildinfo
```

- [ ] **Step 7: Install and run the smoke test**

Run: `npm install && npx vitest run`
Expected: PASS — 1 test passes (`toolchain > runs typescript tests`).

- [ ] **Step 8: Commit**

```bash
git add package.json tsconfig.json vitest.config.ts .gitignore tests/smoke.test.ts package-lock.json
git commit -m "chore: scaffold tribunal (ts, vitest, execa, zod)"
```

---

## Task 2: Core domain types

**Files:**
- Create: `src/types.ts`

(Pure type declarations — no runtime behavior, so no standalone test; exercised by every later task. The compiler is the test.)

- [ ] **Step 1: Create `src/types.ts`**

```ts
/** A single user instruction to implement and verify. */
export interface Instruction {
  text: string;
}

/**
 * The yardstick the adversary judges against.
 * Skeleton form only — sub-plan #3 adds assumptions[], unresolved[], blast-radius, and Tier-2 evidence.
 */
export interface Contract {
  goal: string;
  acceptanceCriteria: string[];
}

/** A captured git diff. */
export interface Diff {
  patch: string;
  isEmpty: boolean;
}

/**
 * The orchestration seam. Every coding agent (real or fake) implements this.
 * - build(): edit files inside worktreeDir to satisfy the instruction. We read the result via git.
 * - verify(): read tribunal/contract.json + tribunal/diff.patch from worktreeDir, write tribunal/verdict.json.
 */
export interface AgentAdapter {
  readonly name: string;
  build(instruction: Instruction, worktreeDir: string): Promise<void>;
  verify(worktreeDir: string): Promise<void>;
}
```

- [ ] **Step 2: Verify it compiles**

Run: `npx tsc -p tsconfig.json --noEmit`
Expected: PASS — no type errors.

- [ ] **Step 3: Commit**

```bash
git add src/types.ts
git commit -m "feat: core domain types (Instruction, Contract, Diff, AgentAdapter)"
```

---

## Task 3: On-disk protocol (verdict schema + paths + IO)

**Files:**
- Create: `src/protocol.ts`
- Test: `tests/protocol.test.ts`

- [ ] **Step 1: Write the failing test**

Create `tests/protocol.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import {
  tribunalPaths,
  writeVerifyInputs,
  loadVerdict,
  VerdictSchema,
} from '../src/protocol.js';

async function tmpDir(): Promise<string> {
  const dir = path.join(os.tmpdir(), `tribunal-proto-${randomUUID().slice(0, 8)}`);
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

describe('protocol', () => {
  it('computes tribunal/ paths under a worktree', () => {
    const p = tribunalPaths('/wt');
    expect(p.contractFile).toBe(path.join('/wt', 'tribunal', 'contract.json'));
    expect(p.diffFile).toBe(path.join('/wt', 'tribunal', 'diff.patch'));
    expect(p.verdictFile).toBe(path.join('/wt', 'tribunal', 'verdict.json'));
  });

  it('writes contract.json and diff.patch for the adversary', async () => {
    const dir = await tmpDir();
    await writeVerifyInputs(dir, { goal: 'g', acceptanceCriteria: ['g'] }, { patch: 'DIFF', isEmpty: false });
    const p = tribunalPaths(dir);
    expect(JSON.parse(await fs.readFile(p.contractFile, 'utf8')).goal).toBe('g');
    expect(await fs.readFile(p.diffFile, 'utf8')).toBe('DIFF');
  });

  it('loads and validates a PASS verdict', async () => {
    const dir = await tmpDir();
    const p = tribunalPaths(dir);
    await fs.mkdir(p.base, { recursive: true });
    await fs.writeFile(p.verdictFile, JSON.stringify({ status: 'PASS' }), 'utf8');
    expect(await loadVerdict(dir)).toEqual({ status: 'PASS' });
  });

  it('throws when no verdict file exists', async () => {
    const dir = await tmpDir();
    await expect(loadVerdict(dir)).rejects.toThrow(/No verdict/);
  });

  it('rejects a verdict with an unknown status', () => {
    expect(() => VerdictSchema.parse({ status: 'MAYBE' })).toThrow();
  });

  it('requires objection details when status is OBJECTION', () => {
    expect(() => VerdictSchema.parse({ status: 'OBJECTION' })).toThrow();
    expect(VerdictSchema.parse({
      status: 'OBJECTION',
      objection: { class: 'real-bug', evidence: 'x' },
    })).toBeTruthy();
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run tests/protocol.test.ts`
Expected: FAIL — cannot resolve `../src/protocol.js`.

- [ ] **Step 3: Create `src/protocol.ts`**

```ts
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { Contract, Diff } from './types.js';

export const TRIBUNAL_DIR = 'tribunal';

export function tribunalPaths(worktreeDir: string) {
  const base = path.join(worktreeDir, TRIBUNAL_DIR);
  return {
    base,
    contractFile: path.join(base, 'contract.json'),
    diffFile: path.join(base, 'diff.patch'),
    verdictFile: path.join(base, 'verdict.json'),
  };
}

export const ObjectionSchema = z.object({
  class: z.enum(['real-bug', 'spec-gap', 'noise', 'contract-ambiguity']),
  evidence: z.string(),
  failingTest: z.string().optional(),
});
export type Objection = z.infer<typeof ObjectionSchema>;

/** Skeleton alphabet: PASS | OBJECTION. Sub-plan #5 totalizes it (TIMEOUT, REFUSED, CRASHED, ...). */
export const VerdictSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('PASS') }),
  z.object({ status: z.literal('OBJECTION'), objection: ObjectionSchema }),
]);
export type Verdict = z.infer<typeof VerdictSchema>;

export async function writeVerifyInputs(worktreeDir: string, contract: Contract, diff: Diff): Promise<void> {
  const p = tribunalPaths(worktreeDir);
  await fs.mkdir(p.base, { recursive: true });
  await fs.writeFile(p.contractFile, JSON.stringify(contract, null, 2), 'utf8');
  await fs.writeFile(p.diffFile, diff.patch, 'utf8');
}

export async function loadVerdict(worktreeDir: string): Promise<Verdict> {
  const p = tribunalPaths(worktreeDir);
  let raw: string;
  try {
    raw = await fs.readFile(p.verdictFile, 'utf8');
  } catch {
    throw new Error(`No verdict written at ${p.verdictFile}`);
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new Error(`verdict.json is not valid JSON at ${p.verdictFile}`);
  }
  return VerdictSchema.parse(json);
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/protocol.test.ts`
Expected: PASS — all 6 protocol tests pass.

- [ ] **Step 5: Commit**

```bash
git add src/protocol.ts tests/protocol.test.ts
git commit -m "feat: on-disk protocol — verdict schema, tribunal/ paths, verify IO"
```

---

## Task 4: Trivial contract compiler

**Files:**
- Create: `src/contract.ts`
- Test: `tests/contract.test.ts`

- [ ] **Step 1: Write the failing test**

Create `tests/contract.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { compileContract } from '../src/contract.js';

describe('compileContract', () => {
  it('uses the instruction as goal and sole acceptance criterion', () => {
    const c = compileContract({ text: 'add rate limiting to the API' });
    expect(c.goal).toBe('add rate limiting to the API');
    expect(c.acceptanceCriteria).toEqual(['add rate limiting to the API']);
  });

  it('trims surrounding whitespace', () => {
    expect(compileContract({ text: '  do thing  ' }).goal).toBe('do thing');
  });

  it('throws on an empty instruction', () => {
    expect(() => compileContract({ text: '   ' })).toThrow(/empty instruction/);
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run tests/contract.test.ts`
Expected: FAIL — cannot resolve `../src/contract.js`.

- [ ] **Step 3: Create `src/contract.ts`**

```ts
import type { Contract, Instruction } from './types.js';

/**
 * Skeleton compiler: the contract is just the instruction restated.
 * Sub-plan #3 replaces this with Tier-1 intent (criteria, assumptions, unresolved, blast-radius).
 */
export function compileContract(instruction: Instruction): Contract {
  const goal = instruction.text.trim();
  if (!goal) {
    throw new Error('Cannot compile a contract from an empty instruction');
  }
  return { goal, acceptanceCriteria: [goal] };
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/contract.test.ts`
Expected: PASS — 3 tests pass.

- [ ] **Step 5: Commit**

```bash
git add src/contract.ts tests/contract.test.ts
git commit -m "feat: trivial contract compiler (skeleton)"
```

---

## Task 5: Git worktree helpers

**Files:**
- Create: `src/worktree.ts`, `tests/helpers/tempRepo.ts`
- Test: `tests/worktree.test.ts`

- [ ] **Step 1: Create the temp-repo test helper**

Create `tests/helpers/tempRepo.ts`:

```ts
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
```

- [ ] **Step 2: Write the failing test**

Create `tests/worktree.test.ts`:

```ts
import { describe, it, expect, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { makeTempRepo, cleanup } from './helpers/tempRepo.js';
import { createWorktree, captureDiff, removeWorktree } from '../src/worktree.js';

const repos: string[] = [];
afterEach(async () => { await Promise.all(repos.splice(0).map(cleanup)); });

describe('worktree', () => {
  it('creates an isolated worktree at HEAD', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const wt = await createWorktree(repo, 'build');
    expect(await fs.readFile(path.join(wt.dir, 'README.md'), 'utf8')).toContain('# temp');
    await removeWorktree(repo, wt);
  });

  it('captures a non-empty diff after a file is written', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const wt = await createWorktree(repo, 'build');
    await fs.writeFile(path.join(wt.dir, 'new.txt'), 'hello\n', 'utf8');
    const diff = await captureDiff(wt.dir);
    expect(diff.isEmpty).toBe(false);
    expect(diff.patch).toContain('new.txt');
    expect(diff.patch).toContain('hello');
    await removeWorktree(repo, wt);
  });

  it('reports an empty diff when nothing changed', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const wt = await createWorktree(repo, 'build');
    const diff = await captureDiff(wt.dir);
    expect(diff.isEmpty).toBe(true);
    expect(diff.patch.trim()).toBe('');
    await removeWorktree(repo, wt);
  });

  it('removes the worktree directory', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const wt = await createWorktree(repo, 'build');
    await removeWorktree(repo, wt);
    await expect(fs.stat(wt.dir)).rejects.toThrow();
  });
});
```

- [ ] **Step 3: Run it to verify it fails**

Run: `npx vitest run tests/worktree.test.ts`
Expected: FAIL — cannot resolve `../src/worktree.js`.

- [ ] **Step 4: Create `src/worktree.ts`**

```ts
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { execa } from 'execa';
import type { Diff } from './types.js';

export interface Worktree {
  dir: string;
  branch: string;
}

function git(repoDir: string, args: string[]) {
  return execa('git', ['-C', repoDir, ...args]);
}

/** Create a worktree at HEAD, OUTSIDE the repo tree (tmpdir) so it never pollutes the repo's own diff. */
export async function createWorktree(repoDir: string, label: string): Promise<Worktree> {
  const id = `${label}-${randomUUID().slice(0, 8)}`;
  const dir = path.join(os.tmpdir(), 'tribunal-worktrees', id);
  const branch = `tribunal/${id}`;
  await fs.mkdir(path.dirname(dir), { recursive: true });
  await git(repoDir, ['worktree', 'add', '-b', branch, dir, 'HEAD']);
  return { dir, branch };
}

/** Git is the diff source of truth. Empty diff is detected here and treated as an error by the conductor. */
export async function captureDiff(worktreeDir: string): Promise<Diff> {
  await execa('git', ['-C', worktreeDir, 'add', '-A']);
  const { stdout } = await execa('git', ['-C', worktreeDir, 'diff', '--staged']);
  return { patch: stdout, isEmpty: stdout.trim() === '' };
}

export async function removeWorktree(repoDir: string, wt: Worktree): Promise<void> {
  await git(repoDir, ['worktree', 'remove', '--force', wt.dir]);
  try {
    await git(repoDir, ['branch', '-D', wt.branch]);
  } catch {
    // branch may not exist if creation failed midway — best effort
  }
}
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npx vitest run tests/worktree.test.ts`
Expected: PASS — 4 tests pass.

- [ ] **Step 6: Commit**

```bash
git add src/worktree.ts tests/helpers/tempRepo.ts tests/worktree.test.ts
git commit -m "feat: git worktree helpers (create, capture diff, remove)"
```

---

## Task 6: FakeAdapter (test double)

**Files:**
- Create: `src/adapters/fake.ts`
- Test: `tests/fake.test.ts`

- [ ] **Step 1: Write the failing test**

Create `tests/fake.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { FakeAdapter } from '../src/adapters/fake.js';
import { loadVerdict } from '../src/protocol.js';

async function tmpDir(): Promise<string> {
  const dir = path.join(os.tmpdir(), `tribunal-fake-${randomUUID().slice(0, 8)}`);
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

describe('FakeAdapter', () => {
  it('build() writes the configured files', async () => {
    const dir = await tmpDir();
    const fake = new FakeAdapter({ filesToWrite: { 'a/b.txt': 'content' } });
    await fake.build({ text: 'x' }, dir);
    expect(await fs.readFile(path.join(dir, 'a/b.txt'), 'utf8')).toBe('content');
  });

  it('verify() writes the configured PASS verdict', async () => {
    const dir = await tmpDir();
    const fake = new FakeAdapter({ verdict: { status: 'PASS' } });
    await fake.verify(dir);
    expect(await loadVerdict(dir)).toEqual({ status: 'PASS' });
  });

  it('verify() can write an OBJECTION verdict', async () => {
    const dir = await tmpDir();
    const fake = new FakeAdapter({
      verdict: { status: 'OBJECTION', objection: { class: 'real-bug', evidence: 'boom' } },
    });
    await fake.verify(dir);
    const v = await loadVerdict(dir);
    expect(v.status).toBe('OBJECTION');
  });

  it('defaults to writing one file (non-empty diff) and a PASS verdict', async () => {
    const dir = await tmpDir();
    const fake = new FakeAdapter();
    await fake.build({ text: 'x' }, dir);
    await fake.verify(dir);
    const entries = await fs.readdir(dir);
    expect(entries.length).toBeGreaterThan(0);
    expect((await loadVerdict(dir)).status).toBe('PASS');
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run tests/fake.test.ts`
Expected: FAIL — cannot resolve `../src/adapters/fake.js`.

- [ ] **Step 3: Create `src/adapters/fake.ts`**

```ts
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
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/fake.test.ts`
Expected: PASS — 4 tests pass.

- [ ] **Step 5: Commit**

```bash
git add src/adapters/fake.ts tests/fake.test.ts
git commit -m "test: FakeAdapter for unit-testing the conductor without API calls"
```

---

## Task 7: Conductor pipeline (the orchestration seam)

**Files:**
- Create: `src/conductor.ts`
- Test: `tests/conductor.test.ts`

- [ ] **Step 1: Write the failing test (end-to-end with fakes)**

Create `tests/conductor.test.ts`:

```ts
import { describe, it, expect, afterEach } from 'vitest';
import { makeTempRepo, cleanup } from './helpers/tempRepo.js';
import { run, EmptyDiffError } from '../src/conductor.js';
import { FakeAdapter } from '../src/adapters/fake.js';

const repos: string[] = [];
afterEach(async () => { await Promise.all(repos.splice(0).map(cleanup)); });

describe('conductor.run', () => {
  it('runs the full happy path and returns a PASS verdict', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const outcome = await run({
      repoDir: repo,
      instruction: { text: 'add a greeting file' },
      primary: new FakeAdapter({ filesToWrite: { 'greeting.txt': 'hi\n' } }),
      adversary: new FakeAdapter({ verdict: { status: 'PASS' } }),
    });
    expect(outcome.contract.goal).toBe('add a greeting file');
    expect(outcome.diff.isEmpty).toBe(false);
    expect(outcome.diff.patch).toContain('greeting.txt');
    expect(outcome.verdict).toEqual({ status: 'PASS' });
  });

  it('surfaces an OBJECTION verdict from the adversary', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    const outcome = await run({
      repoDir: repo,
      instruction: { text: 'do thing' },
      primary: new FakeAdapter({ filesToWrite: { 'x.txt': 'x\n' } }),
      adversary: new FakeAdapter({
        verdict: { status: 'OBJECTION', objection: { class: 'real-bug', evidence: 'missing edge case' } },
      }),
    });
    expect(outcome.verdict.status).toBe('OBJECTION');
  });

  it('throws EmptyDiffError when the primary changes nothing', async () => {
    const repo = await makeTempRepo(); repos.push(repo);
    await expect(run({
      repoDir: repo,
      instruction: { text: 'do nothing' },
      primary: new FakeAdapter({ filesToWrite: {} }),
      adversary: new FakeAdapter(),
    })).rejects.toBeInstanceOf(EmptyDiffError);
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run tests/conductor.test.ts`
Expected: FAIL — cannot resolve `../src/conductor.js`.

- [ ] **Step 3: Create `src/conductor.ts`**

```ts
import { compileContract } from './contract.js';
import { writeVerifyInputs, loadVerdict } from './protocol.js';
import type { Verdict } from './protocol.js';
import { createWorktree, captureDiff, removeWorktree } from './worktree.js';
import type { AgentAdapter, Contract, Diff, Instruction } from './types.js';

/** Spec §9: an empty diff is a first-class error (likely a permission/sandbox misconfig), never a PASS. */
export class EmptyDiffError extends Error {
  constructor() {
    super('Primary produced an empty diff (likely a permission/sandbox misconfig)');
    this.name = 'EmptyDiffError';
  }
}

export interface RunOptions {
  repoDir: string;
  instruction: Instruction;
  primary: AgentAdapter;
  adversary: AgentAdapter;
}

export interface RunOutcome {
  contract: Contract;
  diff: Diff;
  verdict: Verdict;
}

export async function run(opts: RunOptions): Promise<RunOutcome> {
  const { repoDir, instruction, primary, adversary } = opts;

  const wtA = await createWorktree(repoDir, 'build');
  try {
    await primary.build(instruction, wtA.dir);
    const diff = await captureDiff(wtA.dir);
    if (diff.isEmpty) throw new EmptyDiffError();

    const contract = compileContract(instruction);

    const wtB = await createWorktree(repoDir, 'verify');
    try {
      await writeVerifyInputs(wtB.dir, contract, diff);
      await adversary.verify(wtB.dir);
      const verdict = await loadVerdict(wtB.dir);
      return { contract, diff, verdict };
    } finally {
      await removeWorktree(repoDir, wtB);
    }
  } finally {
    await removeWorktree(repoDir, wtA);
  }
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/conductor.test.ts`
Expected: PASS — 3 tests pass.

- [ ] **Step 5: Run the full suite**

Run: `npm test`
Expected: PASS — all tests across all files green.

- [ ] **Step 6: Commit**

```bash
git add src/conductor.ts tests/conductor.test.ts
git commit -m "feat: conductor pipeline — worktree -> diff -> contract -> verify -> verdict"
```

---

## Task 8: CLI wiring

**Files:**
- Create: `src/cli.ts`, `src/bin.ts`
- Test: `tests/cli.test.ts`

- [ ] **Step 1: Write the failing test**

Create `tests/cli.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { makeProgram, type RunFn } from '../src/cli.js';
import type { RunOptions, RunOutcome } from '../src/conductor.js';

describe('cli', () => {
  it('parses `run <instruction> --repo` and calls the injected run impl', async () => {
    const calls: RunOptions[] = [];
    const fakeRun: RunFn = async (opts) => {
      calls.push(opts);
      const outcome: RunOutcome = {
        contract: { goal: 'x', acceptanceCriteria: ['x'] },
        diff: { patch: 'p', isEmpty: false },
        verdict: { status: 'PASS' },
      };
      return outcome;
    };
    const program = makeProgram(fakeRun);
    await program.parseAsync(['node', 'tribunal', 'run', 'add rate limiting', '--repo', '/tmp/repo']);
    expect(calls).toHaveLength(1);
    expect(calls[0].instruction.text).toBe('add rate limiting');
    expect(calls[0].repoDir).toBe('/tmp/repo');
    expect(calls[0].primary.name).toBe('claude-code');
    expect(calls[0].adversary.name).toBe('codex');
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run tests/cli.test.ts`
Expected: FAIL — cannot resolve `../src/cli.js`.

- [ ] **Step 3: Create `src/cli.ts`**

```ts
import { Command } from 'commander';
import { run as defaultRun } from './conductor.js';
import type { RunOptions, RunOutcome } from './conductor.js';
import { ClaudeAdapter } from './adapters/claude.js';
import { CodexAdapter } from './adapters/codex.js';

export type RunFn = (opts: RunOptions) => Promise<RunOutcome>;

export function makeProgram(runImpl: RunFn = defaultRun): Command {
  const program = new Command();
  program
    .name('tribunal')
    .description('Local cross-vendor adversarial verification gate')
    .exitOverride(); // throw instead of process.exit, so tests can drive it

  program
    .command('run')
    .description('Implement an instruction with the primary agent, then verify it with a different-vendor adversary')
    .argument('<instruction>', 'the task to implement and verify')
    .option('--repo <dir>', 'target repo directory', process.cwd())
    .action(async (instruction: string, options: { repo: string }) => {
      const outcome = await runImpl({
        repoDir: options.repo,
        instruction: { text: instruction },
        primary: new ClaudeAdapter(),
        adversary: new CodexAdapter(),
      });
      if (outcome.verdict.status === 'PASS') {
        console.log('✅ VERIFIED — ready to review');
      } else {
        const o = outcome.verdict.objection;
        console.log(`⚠️  OBJECTION [${o.class}]: ${o.evidence}`);
      }
    });

  return program;
}
```

- [ ] **Step 4: Create `src/bin.ts`**

```ts
#!/usr/bin/env node
import { makeProgram } from './cli.js';

makeProgram()
  .parseAsync()
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npx vitest run tests/cli.test.ts`
Expected: PASS — 1 test passes. (Depends on Task 9's adapter files existing; if running tasks in order, complete Task 9 first or stub the adapter classes. See note below.)

> **Ordering note:** `cli.ts` imports `ClaudeAdapter`/`CodexAdapter` from Task 9. If executing strictly in order, create the two adapter files from Task 9 *before* running this step. The test only reads their `.name`, so the adapters need only be constructible.

- [ ] **Step 6: Commit**

```bash
git add src/cli.ts src/bin.ts tests/cli.test.ts
git commit -m "feat: tribunal CLI (`run` command) with injectable run impl"
```

---

## Task 9: Real adapters (Claude Code + Codex) with injectable spawn

**Files:**
- Create: `src/adapters/claude.ts`, `src/adapters/codex.ts`
- Test: `tests/adapters.test.ts`

- [ ] **Step 1: Write the failing test (argv construction + spawn invocation, no real CLI)**

Create `tests/adapters.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { ClaudeAdapter } from '../src/adapters/claude.js';
import { CodexAdapter } from '../src/adapters/codex.js';
import { tribunalPaths } from '../src/protocol.js';

interface SpawnCall { file: string; args: string[]; cwd: string; }

function recorder() {
  const calls: SpawnCall[] = [];
  const spawn = async (file: string, args: string[], opts: { cwd: string }) => {
    calls.push({ file, args, cwd: opts.cwd });
  };
  return { calls, spawn };
}

describe('ClaudeAdapter', () => {
  it('builds with the documented headless flag triple and the instruction in the prompt', async () => {
    const { calls, spawn } = recorder();
    const a = new ClaudeAdapter(spawn);
    expect(a.name).toBe('claude-code');
    await a.build({ text: 'add rate limiting' }, '/wt');
    const c = calls[0];
    expect(c.file).toBe('claude');
    expect(c.cwd).toBe('/wt');
    expect(c.args).toContain('-p');
    expect(c.args).toContain('--permission-mode');
    expect(c.args).toContain('acceptEdits');
    expect(c.args).toContain('--bare');
    expect(c.args.join(' ')).toContain('add rate limiting');
  });

  it('verify() points the agent at the contract/diff files and the verdict target', async () => {
    const { calls, spawn } = recorder();
    const a = new ClaudeAdapter(spawn);
    await a.verify('/wt');
    const p = tribunalPaths('/wt');
    const joined = calls[0].args.join(' ');
    expect(joined).toContain(p.contractFile);
    expect(joined).toContain(p.diffFile);
    expect(joined).toContain(p.verdictFile);
  });
});

describe('CodexAdapter', () => {
  it('uses `exec` with the documented sandbox/approval flags', async () => {
    const { calls, spawn } = recorder();
    const a = new CodexAdapter(spawn);
    expect(a.name).toBe('codex');
    await a.build({ text: 'do thing' }, '/wt');
    const c = calls[0];
    expect(c.file).toBe('codex');
    expect(c.args[0]).toBe('exec');
    expect(c.args).toContain('--sandbox');
    expect(c.args).toContain('workspace-write');
    expect(c.args).toContain('--ask-for-approval');
    expect(c.args).toContain('never');
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run tests/adapters.test.ts`
Expected: FAIL — cannot resolve `../src/adapters/claude.js`.

- [ ] **Step 3: Create `src/adapters/claude.ts`**

```ts
import { execa } from 'execa';
import { tribunalPaths } from '../protocol.js';
import type { AgentAdapter, Instruction } from '../types.js';

/** Injectable so argv construction is unit-testable without spawning a real CLI. */
export type Spawn = (file: string, args: string[], opts: { cwd: string }) => Promise<unknown>;
const realSpawn: Spawn = (file, args, opts) => execa(file, args, { cwd: opts.cwd });

function verifyPrompt(worktreeDir: string): string {
  const p = tribunalPaths(worktreeDir);
  return [
    'You are an adversarial verifier. Do NOT trust the implementation.',
    `Read the contract at ${p.contractFile} and the diff at ${p.diffFile}.`,
    'Decide whether the diff satisfies every acceptance criterion in the contract.',
    `Write your verdict as JSON to ${p.verdictFile} with EXACTLY this shape:`,
    '{"status":"PASS"}',
    'OR',
    '{"status":"OBJECTION","objection":{"class":"real-bug|spec-gap|noise|contract-ambiguity","evidence":"<why>","failingTest":"<optional>"}}',
  ].join('\n');
}

export class ClaudeAdapter implements AgentAdapter {
  readonly name = 'claude-code';
  constructor(private readonly spawn: Spawn = realSpawn) {}

  private headlessFlags(): string[] {
    // Spec §11 flag triple: auto-approve edits + tool allow-list + non-interactive --bare.
    return ['--output-format', 'json', '--permission-mode', 'acceptEdits', '--allowedTools', 'Bash,Read,Edit', '--bare'];
  }

  async build(instruction: Instruction, worktreeDir: string): Promise<void> {
    const prompt = `Implement the following task by editing files in this repository:\n\n${instruction.text}`;
    await this.spawn('claude', ['-p', prompt, ...this.headlessFlags()], { cwd: worktreeDir });
  }

  async verify(worktreeDir: string): Promise<void> {
    await this.spawn('claude', ['-p', verifyPrompt(worktreeDir), ...this.headlessFlags()], { cwd: worktreeDir });
  }
}
```

- [ ] **Step 4: Create `src/adapters/codex.ts`**

```ts
import { execa } from 'execa';
import { tribunalPaths } from '../protocol.js';
import type { AgentAdapter, Instruction } from '../types.js';
import type { Spawn } from './claude.js';

const realSpawn: Spawn = (file, args, opts) => execa(file, args, { cwd: opts.cwd });

function verifyPrompt(worktreeDir: string): string {
  const p = tribunalPaths(worktreeDir);
  return [
    'You are an adversarial verifier. Do NOT trust the implementation.',
    `Read the contract at ${p.contractFile} and the diff at ${p.diffFile}.`,
    'Decide whether the diff satisfies every acceptance criterion in the contract.',
    `Write your verdict as JSON to ${p.verdictFile} with EXACTLY this shape:`,
    '{"status":"PASS"}',
    'OR',
    '{"status":"OBJECTION","objection":{"class":"real-bug|spec-gap|noise|contract-ambiguity","evidence":"<why>","failingTest":"<optional>"}}',
  ].join('\n');
}

export class CodexAdapter implements AgentAdapter {
  readonly name = 'codex';
  constructor(private readonly spawn: Spawn = realSpawn) {}

  private flags(): string[] {
    // Spec §11: codex needs sandbox + approval axes set, and skip-git-repo-check for worktrees.
    return ['--json', '--sandbox', 'workspace-write', '--ask-for-approval', 'never', '--skip-git-repo-check'];
  }

  async build(instruction: Instruction, worktreeDir: string): Promise<void> {
    const prompt = `Implement the following task by editing files in this repository:\n\n${instruction.text}`;
    await this.spawn('codex', ['exec', prompt, ...this.flags()], { cwd: worktreeDir });
  }

  async verify(worktreeDir: string): Promise<void> {
    await this.spawn('codex', ['exec', verifyPrompt(worktreeDir), ...this.flags()], { cwd: worktreeDir });
  }
}
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npx vitest run tests/adapters.test.ts`
Expected: PASS — 3 tests pass.

- [ ] **Step 6: Run the full suite + typecheck**

Run: `npm test && npx tsc -p tsconfig.json --noEmit`
Expected: PASS — all tests green, no type errors.

- [ ] **Step 7: Commit**

```bash
git add src/adapters/claude.ts src/adapters/codex.ts tests/adapters.test.ts
git commit -m "feat: real Claude Code + Codex adapters with injectable spawn"
```

---

## Task 10: Manual end-to-end smoke (real CLIs) + README

**Files:**
- Create: `README.md`
- Modify: none (documentation + manual verification)

This task proves the *real* headless-driving path on an actual repo. It is **manual** (needs the two CLIs installed + credentials; burns tokens) and is **not** part of `npm test`.

- [ ] **Step 1: Build the binary**

Run: `npm run build`
Expected: PASS — `dist/bin.js` and friends emitted, no errors.

- [ ] **Step 2: Create `README.md`**

````markdown
# Tribunal (walking skeleton)

Local cross-vendor adversarial verification gate. This is sub-plan #1: the end-to-end happy path.

## Install (dev)

```bash
npm install
npm run build
```

## Unit tests (no API tokens)

```bash
npm test
```

## Manual smoke test (real CLIs — needs `claude` and `codex` installed + auth)

```bash
# 1. A throwaway target repo with one commit
mkdir /tmp/demo && cd /tmp/demo && git init -q && echo "# demo" > README.md && git add -A && git commit -qm init

# 2. Run the gate from the tribunal project dir
cd /path/to/tribunal
node dist/bin.js run "add a hello() function in hello.js that returns the string hi" --repo /tmp/demo
```

Expected: the primary (Claude Code) writes code in an isolated worktree, the adversary (Codex)
reads the contract + diff and writes a verdict, and you see `✅ VERIFIED — ready to review`
or `⚠️  OBJECTION [...]`.

## Scope

Skeleton only. NOT YET: SQLite state machine, two-phase blind adversary with conductor-run
tests, real two-tier contract, selective gating, onboarding. See
`docs/superpowers/specs/2026-06-10-cross-vendor-verification-gate-design.md`.
````

- [ ] **Step 3: Run the manual smoke test**

Run the commands in the README's "Manual smoke test" section against `/tmp/demo`.
Expected: a worktree is created, `claude` runs headless and edits files, `codex` runs headless and writes `tribunal/verdict.json`, and the CLI prints `✅ VERIFIED — ready to review`. Worktrees are removed afterward (`git -C /tmp/demo worktree list` shows only the main tree).

> **If it hangs:** a process alive past a reasonable wall-clock = blocked on an approval prompt = a flag-triple bug (spec §11). Note which CLI hung; hardening timeouts + INFRA-vs-OBJECTION classification is sub-plan #2. **Do not** paper over it by parsing stdout.
> **If the diff is empty:** the agent ran read-only — a missing sandbox/permission flag. That correctly raises `EmptyDiffError`.

- [ ] **Step 4: Commit**

```bash
git add README.md dist
git commit -m "docs: README + manual end-to-end smoke for the walking skeleton"
```

> Note: if you prefer not to commit `dist/`, remove it from the commit and rely on `npm run build`. The repo's `.gitignore` already ignores `dist/`; committing it here is optional for a runnable artifact.

---

## Self-Review (completed during planning)

**Spec coverage (this sub-plan's declared scope §4, §5, §9):**
- §4 adapter seam → `AgentAdapter` (Task 2), Fake/Claude/Codex (Tasks 6, 9). ✓
- §5 happy-path flow (worktree → build → diff → contract → verify → verdict) → `conductor.run` (Task 7). ✓
- §9 git-as-diff-truth → `captureDiff` (Task 5); on-disk verdict → `protocol.loadVerdict` (Task 3); empty-diff-is-error → `EmptyDiffError` (Task 7). ✓
- Out-of-scope items (§7 real contract, §8 two-phase, §10 state machine, §12 guard, §18 gating, §19 onboarding) are explicitly deferred to later sub-plans and called out in code comments. ✓

**Placeholder scan:** No TBD/TODO; every code step contains complete, runnable code; every test step has real assertions and exact `Expected:` output. ✓

**Type consistency:** `AgentAdapter.build(instruction, worktreeDir)` / `verify(worktreeDir)` signatures are identical across `types.ts`, `FakeAdapter`, `ClaudeAdapter`, `CodexAdapter`. `Verdict`/`Objection` are owned solely by `protocol.ts` (inferred from the zod schema) and imported everywhere, so the validator and the static type cannot drift. `RunOptions`/`RunOutcome` are defined once in `conductor.ts` and re-imported by `cli.ts`. `Spawn` is defined once in `claude.ts` and re-imported by `codex.ts`. ✓

**Known cross-task ordering:** `cli.ts` (Task 8) imports the adapters from Task 9 — flagged inline in Task 8 Step 5. Execute Task 9's two adapter files before running Task 8's test if going strictly in order.
