import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Spawn } from './adapters/claude.js';
import { Tier1ContractSchema } from './protocol.js';
import type { Tier1Contract } from './protocol.js';
import type { AgentName } from './config.js';

export interface DistillInput {
  blessed: string | null;
  prompts: string[];
}

export type DistillFn = (repoDir: string, input: DistillInput) => Promise<Tier1Contract | null>;

/** Hard timeout for the distiller LLM call. Shorter than DEFAULT_AGENT_TIMEOUT_MS
 *  because the distiller only writes a small JSON file (no repo edits). */
export const DISTILL_TIMEOUT_MS = 120_000;

/** Build the prompt instructing the agent to compile a contract JSON file. */
function buildPrompt(targetPath: string, input: DistillInput): string {
  const parts: string[] = [
    'You are compiling a verification contract from a user\'s instructions to a coding agent.',
    '',
  ];

  if (input.blessed) {
    parts.push('STANDING PROJECT INTENT (user-approved):');
    parts.push(input.blessed);
    parts.push('');
  }

  parts.push('USER INSTRUCTIONS (chronological):');
  input.prompts.forEach((p, i) => {
    parts.push(`${i + 1}. ${p}`);
  });
  parts.push('');

  parts.push([
    'Rules:',
    '- Later instructions supersede earlier conflicting ones.',
    '- DROP conversational chatter (acknowledgements like "looks good", questions about the code, pleasantries) — they are not requirements.',
    '- acceptanceCriteria are testable statements of WHAT was asked, never implementation detail.',
    '- Genuine ambiguities a reasonable developer would need answered → entries in "unresolved" phrased as questions.',
    input.blessed
      ? '- Criteria must stay consistent with the standing intent when present.'
      : null,
  ].filter(Boolean).join('\n'));
  parts.push('');

  parts.push(
    `Output instruction: write ONLY a JSON object with EXACTLY the keys goal (string), acceptanceCriteria (string[]), assumptions (string[]), unresolved (string[]) to the file ${targetPath}. No other output files.`,
  );

  return parts.join('\n');
}

/** Build CLI args for claude headless (Write-only tool allowlist — the distiller needs no repo access). */
function claudeArgs(prompt: string): string[] {
  // Duplicating the flag knowledge from adapters/claude.ts is deliberate for now —
  // the consolidation is a later sub-plan.
  // Write-only: the distiller needs no repo access — it only writes one JSON file.
  return [
    '-p', prompt,
    '--output-format', 'stream-json',
    '--verbose',
    '--permission-mode', 'acceptEdits',
    '--allowedTools', 'Write',
  ];
}

/** Build CLI args for codex headless. */
function codexArgs(prompt: string): string[] {
  // Duplicating the flag knowledge from adapters/codex.ts is deliberate for now —
  // the consolidation is a later sub-plan.
  return ['exec', prompt, '--json', '--sandbox', 'workspace-write', '--skip-git-repo-check'];
}

/**
 * Returns a DistillFn that:
 * 1. Creates a tmp directory.
 * 2. Builds a prompt instructing the agent to write contract-draft.json into that dir.
 * 3. Spawns the configured agent CLI headless with cwd = tmp.
 * 4. Reads, parses, and validates the output file.
 * 5. Returns the contract or null on any failure.
 * tmp dir is always removed (finally).
 */
export function makeDistiller(
  agent: AgentName,
  opts?: { spawn?: Spawn; timeoutMs?: number },
): DistillFn {
  const timeoutMs = opts?.timeoutMs ?? DISTILL_TIMEOUT_MS;

  // Default real spawn: stdin closed (same rationale as adapters/claude.ts — avoids hang).
  const spawn: Spawn = opts?.spawn ?? (async (file, args, spawnOpts) => {
    const { execa } = await import('execa');
    await execa(file, args, {
      cwd: spawnOpts.cwd,
      stdin: 'ignore',
      timeout: spawnOpts.timeoutMs,
    });
  });

  return async (_repoDir: string, input: DistillInput): Promise<Tier1Contract | null> => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'tribunal-distill-'));
    const targetPath = path.join(tmp, 'contract-draft.json');

    try {
      const prompt = buildPrompt(targetPath, input);

      let args: string[];
      let file: string;
      if (agent === 'claude') {
        file = 'claude';
        args = claudeArgs(prompt);
      } else {
        file = 'codex';
        args = codexArgs(prompt);
      }

      await spawn(file, args, { cwd: tmp, timeoutMs });

      let raw: string;
      try {
        raw = await fs.readFile(targetPath, 'utf8');
      } catch {
        return null;
      }

      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch {
        return null;
      }

      try {
        return Tier1ContractSchema.parse(json);
      } catch {
        return null;
      }
    } catch {
      return null;
    } finally {
      // force:true only suppresses ENOENT — swallow everything else too, or a
      // cleanup failure would violate the never-throw contract of DistillFn.
      await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
  };
}
