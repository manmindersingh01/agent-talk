/**
 * Shared report formatting utilities used by both watch.ts and audit.ts.
 * Pure functions — no I/O.
 */

/** Return the first 7 characters of a SHA. */
export function short(sha: string): string {
  return sha.slice(0, 7);
}

export interface FormatReportOpts {
  verdict: string;
  goal: string;
  diffStats: string;
  evidence: string;
  elapsedMs: number;
  intentLine: string;
  openLine?: string;
}

export function formatReport(opts: FormatReportOpts): string {
  const secs = (opts.elapsedMs / 1000).toFixed(1);
  const lines = [
    '── tribunal report ──────────────────────',
    `verdict   : ${opts.verdict}`,
    `goal      : ${opts.goal}`,
    `diff      : ${opts.diffStats}`,
    `evidence  : ${opts.evidence}`,
    `intent    : ${opts.intentLine}`,
  ];
  if (opts.openLine) {
    lines.push(`open      : ${opts.openLine}`);
  }
  lines.push(`elapsed   : ${secs}s`);
  lines.push('─────────────────────────────────────────');
  return lines.join('\n');
}
