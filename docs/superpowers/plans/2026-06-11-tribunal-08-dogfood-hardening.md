# Tribunal — Sub-plan #7: Dogfood hardening — full-context checkpoints, LLM-reconstructed audits, agent-driven ship

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development.

**Driver (user, 2026-06-11):** act as a senior engineer using the product. Three structural findings:
1. **Cases checkpoint too little.** We verify against a rich contract (criteria, assumptions, unresolved, standing intent) then persist only `goal`. Re-audits replay a poorer yardstick. → Persist the FULL contract per case; replay it verbatim on audit.
2. **Uncased commits audit against bare commit messages.** → Reconstruct context with the LLM: blessed standing intent + the intent entries from that commit's time window + commit subjects → the existing distiller → Tier-1 contract. Same compiler path as watch; fallback to commit subjects only when distillation fails.
3. **Shipping is hardcoded git.** → Keep `tribunal push` (deterministic gate + push primitive). ADD `tribunal ship`: gate first (same rules, no force), then hand the WORKER agent an interactive session with a full publish brief (verified case summaries, branch/remote/upstream state, gh availability) — the agent pushes/creates PRs and ASKS THE USER when something is undefined (interactive CLI, stdio inherit — this is where an LLM beats hardcoding: the messy long tail).

Plus dogfood fixes: init auto-commits its onboarding files (they drew noise objections); log source abbreviations; `--limit` NaN guard; review refreshes a verdict after inline re-audit; truncated-window note.

---

## Task 1: Full-contract checkpoints + faithful audit replay

- watch.ts: PASS/OBJECTION/error history records gain `contract: Contract` (the drafted/overridden contract actually given to the verifier).
- audit.ts: records gain `contract` too. Contract resolution order for a case: `case.contract` (full, replay verbatim — label 're-audit (original contract)') → `case.goal` only (legacy records — label 're-audit (original intent)') → reconstruction (Task 2).
- cases.ts: CaseRecord gains `contract?`.
- Tests: watch records carry full contract incl. assumptions/unresolved; audit replays criteria array exactly; legacy goal-only path intact.

## Task 2: LLM context reconstruction for uncased audits

- AuditDeps gains `makeDistill`, `loadStandingIntent`, `loadIntentSince`, `commitTimeOf(repoDir, sha)` (worktree.ts helper: `git show -s --format=%cI <sha>`).
- No case for head → gather: blessed = loadStandingIntent; window = intent entries with `at <= commitTime(head)` and `at > (previous case's at ?? epoch)` — previous case = newest case record whose at < commitTime (cases are chronological); prompts = window ∪ commit subjects (subjects appended as `commit: <subject>` lines so the distiller sees both). Distill → tier1 (label 'audit (reconstructed intent)'); distill null/no-config → commit subjects fallback (label 'audit (commit messages)').
- out line states which context was used + how many prompts/subjects fed it.
- Tests: window math (entries before/after commit time; previous-case boundary); reconstruction label; distill-fail fallback; no intent log at all → subjects only.

## Task 3: Init auto-commits its onboarding files + UX fixes

- init: after writers, detect which of CLAUDE.md/AGENTS.md/.claude/settings.json/.gitignore it created/modified AND are untracked-or-dirty; ask `commit tribunal onboarding files? (y/n) [y]` (flags --commit-onboarding/--no-commit-onboarding); yes → `git add <those paths> && git commit -m "chore: add tribunal verification gate"`. Repo with no commits yet or detached → skip with note. Print the sha.
- log: src column abbreviates ('distilled' | 'raw' | 'commits' | 'override'); `--limit` NaN → clear error; footer unchanged.
- review: after 'a' (inline re-audit), reload that commit's case before re-prompting (fresh verdict for 'v' and the displayed block on next visit); when the window was capped at limit, print `(showing newest <N> — use --since to widen)`.
- Tests for each.

## Task 4: `tribunal ship` — agent-driven publish behind the gate

- Refactor: extract the gate from runPush into `checkShipGate(repoDir, remote, branch, deps) → {ok, violations, unpushed, noUpstream}`; runPush uses it (behavior identical).
- src/ship.ts: `runShip(repoDir, opts {remote, branch|null, dryRun}, deps)`:
  1. Gate (no force path — refusal prints the same remedies + 'or use tribunal push --force').
  2. Build the publish brief (string): repo dir; branch; remote + URL (`git remote get-url`); upstream exists?; N commits to publish with `<short> <subject> <badge>`; case summaries for those commits (goal/verdict/arbitration, clipped); gh CLI available? (which gh); guidance: "You are publishing VERIFIED work. Push the branch (set upstream if missing). If this should be a PR rather than a direct push, or anything is ambiguous (target branch, remote, force situations), ASK the user before acting. Draft PR descriptions from the case summaries when you create one. Never rewrite history."
  3. dryRun → out the brief. Else spawn the WORKER CLI **interactively** (claude: `['claude', brief]`, codex: `['codex', brief]`) with stdio inherit (deps.spawnInteractive injectable) — the agent converses with the user, asks questions, executes.
- cli.ts: `ship` command (--repo/--remote/--branch/--dry-run); config required (worker choice).
- Tests: gate refusal (no spawn); brief content (badges, case goals, gh detection faked); dry-run prints; spawnInteractive receives worker CLI + brief; push behavior unchanged after refactor (existing push tests green).

## Task 5: Dogfood loop (controller runs it — fix→test→fix until satisfied)

Realistic engineer session on a fresh "existing project" probe: init (+auto-commit leg) → watch + prompted bugfix commit (PASS leg) → STOP watch, fix another bug with prompts captured but NO watch (the user's exact scenario) → `tribunal audit` that commit (must reconstruct context from the captured prompts via LLM, not bare commit message) → log/review/arbitrate sanity → `ship --dry-run` brief inspection → real `ship` is interactive (verify spawn semantics only). Fix everything found; re-run; final integration review; merge.
