import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { execa } from 'execa';
import { watchCommits } from '../src/watcher.js';
import { makeTempRepo, cleanup } from './helpers/tempRepo.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Make a commit in the repo and return its full SHA. */
async function commit(repoDir: string, message: string): Promise<string> {
  const file = path.join(repoDir, `change-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`);
  await fs.writeFile(file, message, 'utf8');
  await execa('git', ['-C', repoDir, 'add', '-A']);
  await execa('git', ['-C', repoDir, 'commit', '-q', '-m', message]);
  const { stdout } = await execa('git', ['-C', repoDir, 'rev-parse', 'HEAD']);
  return stdout.trim();
}

/** Poll a condition with short sleeps until it is truthy or we timeout. */
async function until(cond: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`until() timed out after ${timeoutMs}ms`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** Simple sleep — use sparingly, only where until() cannot express the intent. */
function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

// ---------------------------------------------------------------------------
// Deferred promise utility — lets a test control when an async call resolves.
// ---------------------------------------------------------------------------
function deferred<T = void>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void } {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// ---------------------------------------------------------------------------

describe('watchCommits', () => {
  let repoDir: string;

  beforeEach(async () => {
    repoDir = await makeTempRepo();
  });

  afterEach(async () => {
    await cleanup(repoDir);
  });

  // -------------------------------------------------------------------------
  // Test 1: pre-existing commits don't fire the callback
  // -------------------------------------------------------------------------
  it('does not fire for commits that already existed at start', async () => {
    const calls: string[] = [];
    const watcher = await watchCommits(repoDir, async (sha) => { calls.push(sha); }, { intervalMs: 50 });
    await sleep(200);
    watcher.stop();
    expect(calls).toHaveLength(0);
  });

  // -------------------------------------------------------------------------
  // Test 2: a new commit fires the callback once with the correct SHA
  // -------------------------------------------------------------------------
  it('fires once with the new SHA when a commit is made', async () => {
    const calls: string[] = [];
    const watcher = await watchCommits(repoDir, async (sha) => { calls.push(sha); }, { intervalMs: 50 });

    const newSha = await commit(repoDir, 'new commit');

    await until(() => calls.length >= 1);
    watcher.stop();

    expect(calls).toHaveLength(1);
    expect(calls[0]).toBe(newSha);
  });

  // -------------------------------------------------------------------------
  // Test 3: serialization — concurrent invocations never happen; intermediate
  // commits collapse (A starts, B and C land, A completes → only C fires next)
  // -------------------------------------------------------------------------
  it('serializes invocations and collapses intermediate commits', async () => {
    const { promise: gate, resolve: openGate } = deferred<void>();

    const calls: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;

    const watcher = await watchCommits(
      repoDir,
      async (sha) => {
        inFlight++;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        calls.push(sha);
        // First call blocks on gate; subsequent calls return immediately
        if (calls.length === 1) await gate;
        inFlight--;
      },
      { intervalMs: 50 },
    );

    // Make commit A — this should start the in-flight callback
    const shaA = await commit(repoDir, 'commit A');
    await until(() => calls.length === 1); // callback started

    // While in flight: make B then C
    await commit(repoDir, 'commit B');
    const shaC = await commit(repoDir, 'commit C');

    // Give the watcher a couple of poll intervals to observe B and C
    await sleep(150);

    // Unblock the first invocation
    openGate(undefined);

    // After A finishes, exactly one more invocation fires for C (B collapsed)
    await until(() => calls.length === 2);
    await sleep(150); // ensure no third call sneaks in
    watcher.stop();

    expect(calls[0]).toBe(shaA);
    expect(calls[1]).toBe(shaC);
    expect(calls).toHaveLength(2); // B was collapsed
    expect(maxInFlight).toBe(1);   // never concurrent
  });

  // -------------------------------------------------------------------------
  // Test 4: stop() prevents future callbacks
  // -------------------------------------------------------------------------
  it('stops firing after stop() is called', async () => {
    const calls: string[] = [];
    const watcher = await watchCommits(repoDir, async (sha) => { calls.push(sha); }, { intervalMs: 50 });
    watcher.stop();

    await commit(repoDir, 'post-stop commit');
    await sleep(200);

    expect(calls).toHaveLength(0);
  });

  // -------------------------------------------------------------------------
  // Test 4b: stop() during an in-flight invocation suppresses the pending
  // collapsed dispatch — nothing fires after stop, even queued work
  // -------------------------------------------------------------------------
  it('does not fire the pending collapsed commit when stopped mid-flight', async () => {
    const { promise: gate, resolve: openGate } = deferred<void>();
    const calls: string[] = [];

    const watcher = await watchCommits(
      repoDir,
      async (sha) => {
        calls.push(sha);
        if (calls.length === 1) await gate;
      },
      { intervalMs: 50 },
    );

    await commit(repoDir, 'commit A');
    await until(() => calls.length === 1); // A's callback is in flight

    await commit(repoDir, 'commit B');
    await sleep(150); // let a poll observe B → pendingHead set

    watcher.stop();
    openGate(undefined); // A's callback finishes AFTER stop

    await sleep(200);
    expect(calls).toHaveLength(1); // B never fired
  });

  // -------------------------------------------------------------------------
  // Test 5: onCommit rejection routes to onError; polling continues
  // -------------------------------------------------------------------------
  it('routes onCommit rejection to onError and keeps polling for later commits', async () => {
    const errors: unknown[] = [];
    const calls: string[] = [];
    let callCount = 0;

    const watcher = await watchCommits(
      repoDir,
      async (sha) => {
        callCount++;
        if (callCount === 1) {
          // First invocation rejects
          throw new Error('deliberate failure');
        }
        calls.push(sha);
      },
      {
        intervalMs: 50,
        onError: (err) => errors.push(err),
      },
    );

    // First commit triggers the rejection
    await commit(repoDir, 'failing commit');
    await until(() => errors.length >= 1);

    // Second commit should still be delivered
    const sha2 = await commit(repoDir, 'subsequent commit');
    await until(() => calls.length >= 1);

    watcher.stop();

    expect(errors).toHaveLength(1);
    expect((errors[0] as Error).message).toBe('deliberate failure');
    expect(calls[0]).toBe(sha2);
  });
});
