import { describe, it, expect, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { execa } from 'execa';
import { makeTempRepo, cleanup } from './helpers/tempRepo.js';
import {
  loadCases,
  appendArbitration,
  latestCaseByHead,
  commitsWithCases,
  RULINGS,
  type CaseRecord,
} from '../src/cases.js';
import { historyPath } from '../src/history.js';

const repos: string[] = [];
afterEach(async () => {
  await Promise.all(repos.splice(0).map(cleanup));
});

async function makeRepo(): Promise<string> {
  const dir = await makeTempRepo();
  repos.push(dir);
  return dir;
}

async function writeHistory(repoDir: string, lines: unknown[]): Promise<void> {
  const filePath = historyPath(repoDir);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8');
}

async function addCommit(repoDir: string, message: string): Promise<string> {
  const file = path.join(repoDir, `file-${Date.now()}.txt`);
  await fs.writeFile(file, message, 'utf8');
  await execa('git', ['-C', repoDir, 'add', '-A']);
  await execa('git', ['-C', repoDir, 'commit', '-q', '-m', message]);
  const { stdout } = await execa('git', ['-C', repoDir, 'rev-parse', 'HEAD']);
  return stdout.trim();
}

// ─── loadCases ────────────────────────────────────────────────────────────────

describe('loadCases', () => {
  it('returns empty array when history.jsonl does not exist', async () => {
    const repo = await makeRepo();
    const cases = await loadCases(repo);
    expect(cases).toEqual([]);
  });

  it('parses normal case lines', async () => {
    const repo = await makeRepo();
    const record: CaseRecord = {
      at: '2026-01-01T00:00:00.000Z',
      head: 'abc123',
      verdict: 'PASS',
      goal: 'add rate limiting',
    };
    await writeHistory(repo, [record]);
    const cases = await loadCases(repo);
    expect(cases).toHaveLength(1);
    expect(cases[0]!.head).toBe('abc123');
    expect(cases[0]!.verdict).toBe('PASS');
    expect(cases[0]!.goal).toBe('add rate limiting');
  });

  it('skips corrupt (non-JSON) lines and continues', async () => {
    const repo = await makeRepo();
    const filePath = historyPath(repo);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(
      filePath,
      [
        JSON.stringify({ head: 'aaa', verdict: 'PASS' }),
        'not json at all }{',
        JSON.stringify({ head: 'bbb', verdict: 'OBJECTION' }),
      ].join('\n') + '\n',
      'utf8',
    );
    const cases = await loadCases(repo);
    expect(cases).toHaveLength(2);
    expect(cases[0]!.head).toBe('aaa');
    expect(cases[1]!.head).toBe('bbb');
  });

  it('skips empty lines gracefully', async () => {
    const repo = await makeRepo();
    const filePath = historyPath(repo);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(
      filePath,
      '\n' + JSON.stringify({ head: 'ccc' }) + '\n\n',
      'utf8',
    );
    const cases = await loadCases(repo);
    expect(cases).toHaveLength(1);
    expect(cases[0]!.head).toBe('ccc');
  });

  it('passes through unknown fields (passthrough schema)', async () => {
    const repo = await makeRepo();
    await writeHistory(repo, [{ head: 'ddd', futureField: 'some-value', verdict: 'PASS' }]);
    const cases = await loadCases(repo);
    expect(cases).toHaveLength(1);
    const rec = cases[0] as Record<string, unknown>;
    expect(rec['futureField']).toBe('some-value');
  });

  it('parses arbitration lines (type: arbitration)', async () => {
    const repo = await makeRepo();
    await writeHistory(repo, [
      { head: 'eee', verdict: 'OBJECTION' },
      { type: 'arbitration', at: '2026-01-02T00:00:00.000Z', head: 'eee', ruling: 'noise' },
    ]);
    const cases = await loadCases(repo);
    expect(cases).toHaveLength(2);
  });

  it('parses all known CaseRecord fields', async () => {
    const repo = await makeRepo();
    const full: CaseRecord = {
      at: '2026-01-01T00:00:00.000Z',
      base: 'base-sha',
      head: 'head-sha',
      verdict: 'PASS',
      error: undefined,
      skippedByUser: false,
      goal: 'a goal',
      intentSource: 'distilled',
      promptCount: 3,
      intentConfirmed: true,
      tier1: true,
      unresolvedCount: 0,
      specChanged: false,
      specBlessed: true,
      specFiles: ['spec.md'],
      audit: false,
    };
    await writeHistory(repo, [full]);
    const cases = await loadCases(repo);
    expect(cases[0]!.goal).toBe('a goal');
    expect(cases[0]!.specFiles).toEqual(['spec.md']);
    expect(cases[0]!.intentConfirmed).toBe(true);
  });
});

// ─── appendArbitration ────────────────────────────────────────────────────────

describe('appendArbitration', () => {
  it('appends a valid arbitration line with type, at, head, ruling', async () => {
    const repo = await makeRepo();
    await appendArbitration(repo, { head: 'abc123', ruling: 'noise' });
    const cases = await loadCases(repo);
    expect(cases).toHaveLength(1);
    const arb = cases[0] as Record<string, unknown>;
    expect(arb['type']).toBe('arbitration');
    expect(arb['head']).toBe('abc123');
    expect(arb['ruling']).toBe('noise');
    expect(typeof arb['at']).toBe('string');
  });

  it('appends optional note when provided', async () => {
    const repo = await makeRepo();
    await appendArbitration(repo, { head: 'def456', ruling: 'real-bug', note: 'confirmed breakage' });
    const cases = await loadCases(repo);
    const arb = cases[0] as Record<string, unknown>;
    expect(arb['note']).toBe('confirmed breakage');
  });

  it('throws on invalid ruling', async () => {
    const repo = await makeRepo();
    await expect(
      appendArbitration(repo, { head: 'abc', ruling: 'invalid-ruling' as never }),
    ).rejects.toThrow();
  });

  it('appends to existing history without overwriting', async () => {
    const repo = await makeRepo();
    await writeHistory(repo, [{ head: 'sha1', verdict: 'OBJECTION' }]);
    await appendArbitration(repo, { head: 'sha1', ruling: 'spec-gap' });
    const cases = await loadCases(repo);
    expect(cases).toHaveLength(2);
    expect(cases[0]!.verdict).toBe('OBJECTION');
    const arb = cases[1] as Record<string, unknown>;
    expect(arb['type']).toBe('arbitration');
    expect(arb['ruling']).toBe('spec-gap');
  });

  it('all four rulings are accepted', async () => {
    const repo = await makeRepo();
    for (const ruling of RULINGS) {
      await appendArbitration(repo, { head: `sha-${ruling}`, ruling });
    }
    const cases = await loadCases(repo);
    expect(cases).toHaveLength(RULINGS.length);
  });
});

// ─── latestCaseByHead ─────────────────────────────────────────────────────────

describe('latestCaseByHead', () => {
  it('returns empty map for empty input', () => {
    const m = latestCaseByHead([]);
    expect(m.size).toBe(0);
  });

  it('last record for the same head wins', () => {
    const records: CaseRecord[] = [
      { head: 'abc', verdict: 'OBJECTION' },
      { head: 'abc', verdict: 'PASS' },
    ];
    const m = latestCaseByHead(records);
    expect(m.get('abc')?.verdict).toBe('PASS');
  });

  it('arbitration folds into the case as .arbitration', () => {
    const records: Array<CaseRecord & { type?: string; ruling?: string; at?: string; note?: string }> = [
      { head: 'abc', verdict: 'OBJECTION' },
      { type: 'arbitration', head: 'abc', ruling: 'noise', at: '2026-01-01T00:00:00.000Z' } as CaseRecord,
    ];
    const m = latestCaseByHead(records);
    const c = m.get('abc');
    expect(c?.verdict).toBe('OBJECTION');
    expect(c?.arbitration?.ruling).toBe('noise');
    expect(c?.arbitration?.at).toBe('2026-01-01T00:00:00.000Z');
  });

  it('orphan arbitration (no prior case) is tolerated — not inserted into map', () => {
    const records: CaseRecord[] = [
      { type: 'arbitration', head: 'orphan', ruling: 'noise' } as CaseRecord,
    ];
    const m = latestCaseByHead(records);
    expect(m.has('orphan')).toBe(false);
  });

  it('arbitration without head is skipped', () => {
    const records: CaseRecord[] = [
      { head: 'abc', verdict: 'PASS' },
      { type: 'arbitration', ruling: 'noise' } as CaseRecord,
    ];
    const m = latestCaseByHead(records);
    // abc has no arbitration
    expect(m.get('abc')?.arbitration).toBeUndefined();
  });

  it('records without head are skipped for the case map', () => {
    const records: CaseRecord[] = [
      { verdict: 'PASS' }, // no head
      { head: 'abc', verdict: 'PASS' },
    ];
    const m = latestCaseByHead(records);
    expect(m.size).toBe(1);
    expect(m.has('abc')).toBe(true);
  });

  it('arbitration note is preserved', () => {
    const records: CaseRecord[] = [
      { head: 'sha1', verdict: 'OBJECTION' },
      { type: 'arbitration', head: 'sha1', ruling: 'real-bug', note: 'definitely broken', at: '2026-01-01T00:00:00.000Z' } as CaseRecord,
    ];
    const m = latestCaseByHead(records);
    expect(m.get('sha1')?.arbitration?.note).toBe('definitely broken');
  });

  it('arbitration survives a later non-arbitration record for the same head (Fix 1)', () => {
    // Scenario: OBJECTION → arbitration → audit-OBJECTION
    // Expected: final case has verdict from audit record AND arbitration from the arbitration record
    const records: CaseRecord[] = [
      { head: 'sha-a', verdict: 'OBJECTION', audit: false },
      { type: 'arbitration', head: 'sha-a', ruling: 'noise', at: '2026-01-02T00:00:00.000Z' } as CaseRecord,
      { head: 'sha-a', verdict: 'OBJECTION', audit: true },
    ];
    const m = latestCaseByHead(records);
    const c = m.get('sha-a');
    // verdict comes from the last non-arbitration record (the audit)
    expect(c?.verdict).toBe('OBJECTION');
    expect(c?.audit).toBe(true);
    // arbitration must still be present (not wiped by the later audit record)
    expect(c?.arbitration?.ruling).toBe('noise');
    expect(c?.arbitration?.at).toBe('2026-01-02T00:00:00.000Z');
  });
});

// ─── commitsWithCases ─────────────────────────────────────────────────────────

describe('commitsWithCases', () => {
  it('returns commits newest first with joined cases', async () => {
    const repo = await makeRepo();
    const sha1 = await addCommit(repo, 'first commit');
    const sha2 = await addCommit(repo, 'second commit');
    const sha3 = await addCommit(repo, 'third commit');
    // write cases for sha1 and sha3
    await writeHistory(repo, [
      { head: sha1, verdict: 'PASS', goal: 'goal1', at: '2026-01-01T00:00:00.000Z' },
      { head: sha3, verdict: 'OBJECTION', goal: 'goal3', at: '2026-01-03T00:00:00.000Z' },
    ]);
    const results = await commitsWithCases(repo, null, 50);
    // newest first
    expect(results[0]!.sha).toBe(sha3);
    expect(results[1]!.sha).toBe(sha2);
    expect(results[2]!.sha).toBe(sha1);
    // cases joined correctly
    expect(results[0]!.case?.verdict).toBe('OBJECTION');
    expect(results[1]!.case).toBeUndefined();
    expect(results[2]!.case?.verdict).toBe('PASS');
  });

  it('returns short SHA and subject for each commit', async () => {
    const repo = await makeRepo();
    await addCommit(repo, 'my feature commit');
    const results = await commitsWithCases(repo, null, 50);
    const newest = results[0]!;
    expect(newest.short).toHaveLength(7);
    expect(newest.subject).toBe('my feature commit');
    expect(typeof newest.at).toBe('string');
    expect(newest.at.length).toBeGreaterThan(0);
  });

  it('respects limit', async () => {
    const repo = await makeRepo();
    await addCommit(repo, 'commit a');
    await addCommit(repo, 'commit b');
    await addCommit(repo, 'commit c');
    const results = await commitsWithCases(repo, null, 2);
    expect(results).toHaveLength(2);
  });

  it('sinceRef filters to commits after that ref', async () => {
    const repo = await makeRepo();
    const sha1 = await addCommit(repo, 'before ref');
    const sha2 = await addCommit(repo, 'after ref');
    const sha3 = await addCommit(repo, 'also after ref');
    // sinceRef = sha1 means we want sha1..HEAD (i.e., sha2 and sha3)
    const results = await commitsWithCases(repo, sha1, 50);
    const shas = results.map((r) => r.sha);
    expect(shas).toContain(sha2);
    expect(shas).toContain(sha3);
    expect(shas).not.toContain(sha1);
  });

  it('returns empty array for sinceRef == HEAD', async () => {
    const repo = await makeRepo();
    const { stdout } = await execa('git', ['-C', repo, 'rev-parse', 'HEAD']);
    const head = stdout.trim();
    const results = await commitsWithCases(repo, head, 50);
    expect(results).toEqual([]);
  });

  it('includes the init commit when sinceRef is null and no extra commits added', async () => {
    const repo = await makeRepo();
    // makeTempRepo creates 1 commit ("init")
    const results = await commitsWithCases(repo, null, 50);
    expect(results.length).toBeGreaterThanOrEqual(1);
    expect(results[0]!.subject).toBe('init');
  });
});
