import { promises as fs } from 'node:fs';
import { z } from 'zod';
import { historyPath, appendHistoryLine } from './history.js';
import { commitLog } from './worktree.js';

// ─── Ruling ────────────────────────────────────────────────────────────────

export const RULINGS = ['real-bug', 'spec-gap', 'noise', 'contract-ambiguity'] as const;
export type Ruling = (typeof RULINGS)[number];

// ─── Arbitration ───────────────────────────────────────────────────────────

export interface Arbitration {
  ruling: Ruling;
  note?: string;
  at: string;
}

// ─── CaseRecord ────────────────────────────────────────────────────────────

export interface CaseRecord {
  at?: string;
  base?: string;
  head?: string;
  verdict?: string;
  error?: string;
  skippedByUser?: boolean;
  goal?: string;
  intentSource?: string;
  promptCount?: number;
  intentConfirmed?: boolean;
  tier1?: boolean;
  unresolvedCount?: number;
  specChanged?: boolean;
  specBlessed?: boolean;
  specFiles?: string[];
  audit?: boolean;
  arbitration?: Arbitration;
  /** Full contract used during the watch/audit gate — replayed verbatim on re-audit. */
  contract?: {
    goal?: string;
    acceptanceCriteria?: string[];
    assumptions?: string[];
    unresolved?: string[];
  };
  /** Internal: used to detect arbitration lines during fold */
  type?: string;
  /** Internal: ruling on arbitration line */
  ruling?: string;
  /** Internal: note on arbitration line */
  note?: string;
}

// Permissive zod schema — all fields optional, unknown fields pass through.
const CaseRecordSchema = z
  .object({
    at: z.string().optional(),
    base: z.string().optional(),
    head: z.string().optional(),
    verdict: z.string().optional(),
    error: z.string().optional(),
    skippedByUser: z.boolean().optional(),
    goal: z.string().optional(),
    intentSource: z.string().optional(),
    promptCount: z.number().optional(),
    intentConfirmed: z.boolean().optional(),
    tier1: z.boolean().optional(),
    unresolvedCount: z.number().optional(),
    specChanged: z.boolean().optional(),
    specBlessed: z.boolean().optional(),
    specFiles: z.array(z.string()).optional(),
    audit: z.boolean().optional(),
    contract: z
      .object({
        goal: z.string().optional(),
        acceptanceCriteria: z.array(z.string()).optional(),
        assumptions: z.array(z.string()).optional(),
        unresolved: z.array(z.string()).optional(),
      })
      .optional(),
    // Arbitration lines also land here
    type: z.string().optional(),
    ruling: z.string().optional(),
    note: z.string().optional(),
  })
  .passthrough();

// ─── loadCases ─────────────────────────────────────────────────────────────

/**
 * Read .tribunal/history.jsonl, returning all parsed records.
 * Missing file → []. Corrupt lines are skipped silently.
 */
export async function loadCases(repoDir: string): Promise<CaseRecord[]> {
  const filePath = historyPath(repoDir);
  let raw: string;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (cause: unknown) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw cause;
  }

  const records: CaseRecord[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      // corrupt line — skip
      continue;
    }
    const result = CaseRecordSchema.safeParse(parsed);
    if (result.success) {
      records.push(result.data as CaseRecord);
    }
    // if safeParse fails (shouldn't with passthrough), skip
  }
  return records;
}

// ─── appendArbitration ─────────────────────────────────────────────────────

/**
 * Validate ruling and append an arbitration record to history.jsonl.
 * Throws if ruling is not one of the four allowed values.
 */
export async function appendArbitration(
  repoDir: string,
  input: { head: string; ruling: Ruling; note?: string },
): Promise<void> {
  if (!(RULINGS as readonly string[]).includes(input.ruling)) {
    throw new Error(
      `invalid ruling '${String(input.ruling)}' — must be one of ${RULINGS.join(', ')}`,
    );
  }
  const record: Record<string, unknown> = {
    type: 'arbitration',
    at: new Date().toISOString(),
    head: input.head,
    ruling: input.ruling,
  };
  if (input.note !== undefined) {
    record['note'] = input.note;
  }
  await appendHistoryLine(repoDir, record);
}

// ─── latestCaseByHead ──────────────────────────────────────────────────────

/**
 * Walk records in file order and build a map of head → CaseRecord.
 *
 * Two-pass approach so arbitrations survive later non-arbitration records:
 *   Pass 1: build map from non-arbitration records only — later wins.
 *   Pass 2: walk ALL arbitration records in file order and attach
 *           {ruling, note, at} onto the existing map entry (orphans ignored).
 *
 * A human ruling therefore survives any number of later audit/watch records.
 */
export function latestCaseByHead(cases: CaseRecord[]): Map<string, CaseRecord> {
  const map = new Map<string, CaseRecord>();

  // Pass 1: build map from non-arbitration records (later wins)
  for (const record of cases) {
    const raw = record as Record<string, unknown>;
    if (raw['type'] === 'arbitration') continue;
    const head = record.head;
    if (!head) continue;
    // Strip arbitration key before storing so it doesn't bleed through
    const { arbitration: _existing, ...rest } = record;
    void _existing;
    map.set(head, rest as CaseRecord);
  }

  // Pass 2: fold ALL arbitration records onto their map entries
  for (const record of cases) {
    const raw = record as Record<string, unknown>;
    if (raw['type'] !== 'arbitration') continue;
    const head = typeof raw['head'] === 'string' ? raw['head'] : undefined;
    if (!head) continue;
    const existing = map.get(head);
    if (!existing) continue; // orphan — ignore
    existing.arbitration = {
      ruling: raw['ruling'] as Ruling,
      note: typeof raw['note'] === 'string' ? raw['note'] : undefined,
      at: typeof raw['at'] === 'string' ? raw['at'] : '',
    };
  }

  return map;
}

// ─── CommitWithCase ────────────────────────────────────────────────────────

export interface CommitWithCase {
  sha: string;
  short: string;
  subject: string;
  at: string;
  case?: CaseRecord;
}

// ─── commitsWithCases ──────────────────────────────────────────────────────

/**
 * Return commits (newest first) joined with their case records.
 * sinceRef null → last `limit` commits.
 */
export async function commitsWithCases(
  repoDir: string,
  sinceRef: string | null,
  limit = 50,
): Promise<CommitWithCase[]> {
  const [logEntries, allCases] = await Promise.all([
    commitLog(repoDir, sinceRef, limit),
    loadCases(repoDir),
  ]);

  const caseMap = latestCaseByHead(allCases);

  return logEntries.map((entry) => ({
    sha: entry.sha,
    short: entry.short,
    subject: entry.subject,
    at: entry.at,
    case: caseMap.get(entry.sha),
  }));
}
