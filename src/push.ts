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
  const { loadState, loadCases, git, out } = deps;
  const { remote, force } = opts;

  // Step 1: resolve branch
  const branch = opts.branch ?? (await git.currentBranch(repoDir));

  // Step 2: check remote exists
  const exists = await git.remoteExists(repoDir, remote);
  if (!exists) {
    out(`no remote '${remote}' — connect one first:`);
    out(`  git remote add ${remote} <url>`);
    out(`  (or: gh repo create — gh handles GitHub auth)`);
    return false;
  }

  // Step 3: get unpushed commits
  const { shas, noUpstream } = await git.unpushed(repoDir, remote, branch);

  if (noUpstream) {
    out(`no upstream ${remote}/${branch} yet — gating all ${shas.length} local commit(s)`);
  }

  if (shas.length === 0) {
    out('nothing to push — up to date');
    return true;
  }

  // Step 4: gate — determine coverage for each sha
  const [state, allCases] = await Promise.all([loadState(repoDir), loadCases(repoDir)]);
  const baselineRef = state?.baselineRef ?? null;
  const caseMap = latestCaseByHead(allCases);

  const isCovered = async (sha: string): Promise<boolean> => {
    // Covered by baseline ancestry
    if (baselineRef !== null) {
      const ancestor = await git.isAncestorOf(repoDir, sha, baselineRef);
      if (ancestor) return true;
    }
    // Covered by a PASS verdict
    const rec = caseMap.get(sha);
    if (rec?.verdict === 'PASS') return true;
    // Covered by an arbitrated OBJECTION (human ruled — any ruling counts)
    if (rec?.verdict === 'OBJECTION' && rec.arbitration) return true;
    return false;
  };

  // Compute coverage sequentially to avoid spawning hundreds of git processes
  // on a first push of a large repo.
  const violations: string[] = [];
  for (const sha of shas) {
    const covered = await isCovered(sha);
    if (!covered) violations.push(sha);
  }

  if (violations.length > 0) {
    // Fetch short subjects for violation display (sequentially for same reason)
    const subjects: string[] = [];
    for (const sha of violations) {
      subjects.push(await git.shortSubject(repoDir, sha));
    }

    out(`✖ ${violations.length} unverified commit(s) blocking push:`);
    for (let i = 0; i < violations.length; i++) {
      const sha = violations[i]!;
      const subject = subjects[i]!;
      const rec = caseMap.get(sha);
      let badge: string;
      if (rec?.verdict === 'OBJECTION' && !rec.arbitration) {
        badge = '⚠ unarbitrated objection';
      } else if (rec?.error) {
        badge = '✖ error';
      } else {
        badge = '— never verified';
      }
      out(`  ${subject}  ${badge}`);
    }
    out(`verify them (commit while \`tribunal watch\` runs), re-audit, arbitrate in \`tribunal review\` — or push anyway with --force`);

    if (!force) return false;

    out(`⚠ pushing despite ${violations.length} unverified commit(s) (--force)`);
  }

  // Step 6: push
  await git.push(repoDir, remote, branch);
  out(`✔ pushed ${branch} to ${remote}`);
  return true;
}
