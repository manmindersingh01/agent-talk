import { execa } from 'execa';
import type { loadState as loadStateFn } from './state.js';
import type { loadCases as loadCasesFn } from './cases.js';
import { latestCaseByHead } from './cases.js';

// ─── PushDeps ──────────────────────────────────────────────────────────────

export interface PushDeps {
  loadState: typeof loadStateFn;
  loadCases: typeof loadCasesFn;
  git: {
    /** git rev-parse --abbrev-ref HEAD */
    currentBranch(repoDir: string): Promise<string>;
    /** git remote → does the list contain `remote`? */
    remoteExists(repoDir: string, remote: string): Promise<boolean>;
    /**
     * rev-list remote/branch..HEAD newest-first.
     * When the remote ref is unknown (no upstream yet) → all of rev-list HEAD
     * plus noUpstream: true.
     */
    unpushed(repoDir: string, remote: string, branch: string): Promise<{ shas: string[]; noUpstream: boolean }>;
    /**
     * git merge-base --is-ancestor sha ref
     * exit 0 → true, exit 1 → false, other exit/error → throw.
     */
    isAncestorOf(repoDir: string, sha: string, ref: string): Promise<boolean>;
    /** git log -1 --format="%h %s" sha */
    shortSubject(repoDir: string, sha: string): Promise<string>;
    /**
     * git push remote branch — stdio inherit so credential prompts reach the user.
     */
    push(repoDir: string, remote: string, branch: string): Promise<void>;
  };
  out: (s: string) => void;
}

// ─── realPushGit ───────────────────────────────────────────────────────────

/**
 * Real git implementations for PushDeps.git — colocated here (same pattern as
 * realSpawn in other modules).
 */
function git(repoDir: string, args: string[]) {
  return execa('git', ['-C', repoDir, ...args]);
}

export const realPushGit: PushDeps['git'] = {
  async currentBranch(repoDir) {
    const { stdout } = await git(repoDir, ['rev-parse', '--abbrev-ref', 'HEAD']);
    return stdout.trim();
  },

  async remoteExists(repoDir, remote) {
    const { stdout } = await git(repoDir, ['remote']);
    const remotes = stdout.split('\n').map((r) => r.trim()).filter(Boolean);
    return remotes.includes(remote);
  },

  async unpushed(repoDir, remote, branch) {
    const upstreamRef = `${remote}/${branch}`;
    try {
      const { stdout } = await git(repoDir, ['rev-list', `${upstreamRef}..HEAD`]);
      const shas = stdout.split('\n').map((s) => s.trim()).filter(Boolean);
      return { shas, noUpstream: false };
    } catch (cause: unknown) {
      // Only fall back to "no upstream yet" when the ref simply doesn't exist.
      // Any other git error (e.g. not a repo) propagates so the caller sees it.
      const msg = cause instanceof Error ? cause.message : String(cause);
      if (/unknown revision|bad revision|ambiguous argument/i.test(msg)) {
        const { stdout } = await git(repoDir, ['rev-list', 'HEAD']);
        const shas = stdout.split('\n').map((s) => s.trim()).filter(Boolean);
        return { shas, noUpstream: true };
      }
      throw cause;
    }
  },

  async isAncestorOf(repoDir, sha, ref) {
    try {
      await git(repoDir, ['merge-base', '--is-ancestor', sha, ref]);
      return true;
    } catch (cause: unknown) {
      // exit code 1 → not an ancestor (not an error condition)
      const err = cause as { exitCode?: number };
      if (err.exitCode === 1) return false;
      throw cause;
    }
  },

  async shortSubject(repoDir, sha) {
    const { stdout } = await git(repoDir, ['log', '-1', '--format=%h %s', sha]);
    return stdout.trim();
  },

  async push(repoDir, remote, branch) {
    await execa('git', ['-C', repoDir, 'push', remote, branch], { stdio: 'inherit' });
  },
};

// ─── ShipGateResult ────────────────────────────────────────────────────────

export interface ShipGateResult {
  ok: boolean;
  noUpstream: boolean;
  unpushed: string[];
  violations: Array<{ sha: string; label: string; badge: string }>;
}

// ─── checkShipGate ─────────────────────────────────────────────────────────

/**
 * Run the gate checks (remote existence, rev-list, coverage) and return a
 * structured result.  No output, no side effects — purely a predicate.
 * Returns null when the remote doesn't exist (caller handles the help block).
 */
export async function checkShipGate(
  repoDir: string,
  remote: string,
  branch: string,
  deps: Pick<PushDeps, 'loadState' | 'loadCases' | 'git'>,
): Promise<ShipGateResult | null> {
  const { loadState, loadCases, git } = deps;

  // Remote existence
  const exists = await git.remoteExists(repoDir, remote);
  if (!exists) return null;

  // Unpushed commits
  const { shas, noUpstream } = await git.unpushed(repoDir, remote, branch);

  if (shas.length === 0) {
    return { ok: true, noUpstream, unpushed: [], violations: [] };
  }

  // Gate — determine coverage for each sha
  const [state, allCases] = await Promise.all([loadState(repoDir), loadCases(repoDir)]);
  const baselineRef = state?.baselineRef ?? null;
  const caseMap = latestCaseByHead(allCases);

  const isCovered = async (sha: string): Promise<boolean> => {
    if (baselineRef !== null) {
      const ancestor = await git.isAncestorOf(repoDir, sha, baselineRef);
      if (ancestor) return true;
    }
    const rec = caseMap.get(sha);
    if (rec?.verdict === 'PASS') return true;
    if (rec?.verdict === 'OBJECTION' && rec.arbitration) return true;
    return false;
  };

  // Compute coverage sequentially to avoid spawning hundreds of git processes
  // on a first push of a large repo.
  const violations: ShipGateResult['violations'] = [];
  for (const sha of shas) {
    const covered = await isCovered(sha);
    if (!covered) {
      const label = await git.shortSubject(repoDir, sha);
      const rec = caseMap.get(sha);
      let badge: string;
      if (rec?.verdict === 'OBJECTION' && !rec.arbitration) {
        badge = '⚠ unarbitrated objection';
      } else if (rec?.error) {
        badge = '✖ error';
      } else {
        badge = '— never verified';
      }
      violations.push({ sha, label, badge });
    }
  }

  return {
    ok: violations.length === 0,
    noUpstream,
    unpushed: shas,
    violations,
  };
}

// ─── runPush ───────────────────────────────────────────────────────────────

/**
 * Gate `git push`.
 * Returns true when the push was executed (or nothing to push).
 * Returns false when the gate refuses and --force is not set.
 * NEVER mutates tribunal state (no saveState, saveConfig, etc.).
 */
export async function runPush(
  repoDir: string,
  opts: { remote: string; branch: string | null; force: boolean },
  deps: PushDeps,
): Promise<boolean> {
  const { git, out } = deps;
  const { remote, force } = opts;

  // Step 1: resolve branch
  const branch = opts.branch ?? (await git.currentBranch(repoDir));

  // Step 2+3+4: run the gate
  const gate = await checkShipGate(repoDir, remote, branch, deps);

  if (gate === null) {
    // Remote doesn't exist
    out(`no remote '${remote}' — connect one first:`);
    out(`  git remote add ${remote} <url>`);
    out(`  (or: gh repo create — gh handles GitHub auth)`);
    return false;
  }

  if (gate.noUpstream) {
    out(`no upstream ${remote}/${branch} yet — gating all ${gate.unpushed.length} local commit(s)`);
  }

  if (gate.unpushed.length === 0) {
    out('nothing to push — up to date');
    return true;
  }

  if (gate.violations.length > 0) {
    out(`✖ ${gate.violations.length} unverified commit(s) blocking push:`);
    for (const { label, badge } of gate.violations) {
      out(`  ${label}  ${badge}`);
    }
    out(`verify them (commit while \`tribunal watch\` runs), re-audit, arbitrate in \`tribunal review\` — or push anyway with --force`);

    if (!force) return false;

    out(`⚠ pushing despite ${gate.violations.length} unverified commit(s) (--force)`);
  }

  // Push
  await git.push(repoDir, remote, branch);
  out(`✔ pushed ${branch} to ${remote}`);
  return true;
}
