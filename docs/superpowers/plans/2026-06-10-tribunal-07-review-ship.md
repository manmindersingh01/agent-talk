# Tribunal — Sub-plan #6: Review & ship — catch-up session, re-audit, arbitration, gated push

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development.

**Goal (user request 2026-06-10):** The human returns after time away: sees every commit with its gate provenance, can re-audit any commit, arbitrate objections, branch from a commit, and push verified work to GitHub — all from the CLI.

**Scope rule:** Tribunal wraps git/gh thinly ONLY where the gate adds value (push gate, review-session actions); it never reimplements VCS/auth (gh handles GitHub auth; no remote → print setup instructions). The unique value: joining git history with verdict provenance, re-audit, and **human arbitration** (lifecycle step 9 — the corpus ground truth, spec §20 `human_arbitration`).

---

## Task 1: Case layer (`src/cases.ts`)

- Zod-tolerant reader over `.tribunal/history.jsonl`: `loadCases(repoDir): Promise<CaseRecord[]>` (skip corrupt lines; CaseRecordSchema = passthrough object with known optional fields: at, base, head, verdict, error, skippedByUser, goal, intentSource, promptCount, intentConfirmed, tier1, unresolvedCount, specChanged, specBlessed, specFiles, audit, arbitration fields).
- `latestCaseByHead(cases): Map<string, CaseRecord>` (last record wins; arbitration records merge onto their case — see below).
- Arbitration: `appendArbitration(repoDir, {head, ruling: 'real-bug'|'spec-gap'|'noise'|'contract-ambiguity', note?})` → appends `{type:'arbitration', at, head, ruling, note}` line to the SAME history.jsonl (append-only corpus). Reader folds arbitrations into the case map (`case.arbitration = {ruling, note, at}`).
- `commitsWithCases(repoDir, sinceRef | null, limit = 50)`: `git log --format=%H%x1f%h%x1f%s%x1f%cI` (helper `commitLog` in worktree.ts) joined with the case map → `[{sha, short, subject, at, case?}]`, newest first. sinceRef null → last `limit` commits.
- Tests: tolerant parse, arbitration folding, join with temp repo.

## Task 2: `tribunal log [--since <ref>] [--repo]`

- Table to stdout, one line per commit: `<short>  <badge>  <source-abbrev>  <subject clipped 60>` where badge: ✅ PASS / ⚠ OBJECTION (＋`*` when arbitrated) / ✖ error / s skipped / — no record. Footer: counts + current baseline + `<n> commit(s) ahead of verified baseline`.
- Tests via injectable out (fake cases/commits through the cases layer with a temp repo).

## Task 3: `tribunal audit <commitish> [--repo]`

- Range: `<sha>` → `sha^..sha`; explicit `a..b` accepted verbatim. Resolve refs via `git rev-parse` (clear error on unknown).
- Re-runs verifyDelta with the configured observer (streaming ui, same report block; contract = the ORIGINAL case's goal/criteria when a case exists for that head (re-audit against the same yardstick), else commit-subject fallback labeled). NEVER touches baseline/cursor/blessed. Appends history record with `audit: true`.
- Tests: fake verifyDelta wiring (contract reuse from prior case, audit flag, no saveState); rev-parse error path.

## Task 4: `tribunal review [--since <ref>] [--repo]` — the interactive catch-up session

- Iterates commits (oldest→newest of the window, default: commits after the last session... keep simple: since verified-baseline-at-start OR --since; if none ahead → "all caught up" + show last 5). Per commit: print mini-report (subject, verdict badge, goal, evidence/open when present, spec flags, arbitration if any).
- Action prompt (injectable AskFn): `[Enter]=next  d=diff  a=re-audit  v=arbitrate  b=branch here  q=quit > `
  - d → `git show --stat <sha>` + first 80 patch lines (out).
  - a → invoke the Task-3 audit flow inline (await it; show its report; continue).
  - v → only when case verdict is OBJECTION (else "nothing to arbitrate"); asks ruling (real-bug|spec-gap|noise|contract-ambiguity, 3-attempt validation like promptAgent) + optional note → appendArbitration; confirm line.
  - b → asks branch name (validated non-empty, no spaces) → `git branch <name> <sha>` → prints `created branch <name> at <short> — checkout with: git checkout <name>`.
  - q → exit loop, summary line (reviewed N, arbitrated M, audited K).
- All git effects through injectable runners; tests drive the whole session with scripted asks.

## Task 5: `tribunal push [--remote <r>] [--branch <b>] [--force] [--repo]`

- Defaults: remote `origin`, branch = current (`git rev-parse --abbrev-ref HEAD`).
- No such remote → print setup help (`git remote add origin <url>` / `gh repo create`) and exit 1 (never wrap auth).
- Gate: unpushed = `git rev-list <remote>/<branch>..HEAD` (upstream missing → ALL commits up to HEAD, with a note). Rule: every unpushed sha must be covered by the verified baseline (ancestor-or-equal check: `git merge-base --is-ancestor <sha> <baselineRef>`) OR have a PASS case OR an arbitrated OBJECTION (human ruled = human decision stands). Violations → list them with badges, refuse, `--force` overrides with a warning. Clean → `git push <remote> <branch>` via execa stdio inherit (so credential prompts work); success line.
- Tests: all-fake git runners — clean push, refusal list, force, arbitrated-objection allowed, missing remote help.

## Task 6: README + live smoke + final review + merge

- README: "Coming back: review, re-audit, arbitrate, ship" section with a session transcript.
- Live smoke (mostly LLM-free): reuse a probe repo with existing history (mix of PASS + OBJECTION from earlier legs or fabricate via watch quickly): `tribunal log` table sanity; scripted `review` session: arbitrate the objection (history gains the ruling), branch from a commit; `push` to a local BARE repo as the "remote" (refusal before arbitration leg if constructible, then clean push). One real-LLM `audit` leg on a single commit.
- Final integration review (guardrails: audit/review/push must never mutate baseline/cursor/blessed; arbitration is append-only); merge.
