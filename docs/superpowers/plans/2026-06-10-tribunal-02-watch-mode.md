# Tribunal — Sub-plan #2: Watch Mode (commit-gated verification alongside real Claude Code)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task.

**Goal:** The user chats in *real* Claude Code (untouched, full UI). Tribunal runs alongside: `tribunal init` saves worker/observer profiles, `tribunal watch` detects every new commit, has the observer verify the **delta since the last verified commit** (checkpoint/baseline model, spec §20), streams the verification live, prints a report block, and advances the baseline on PASS. `tribunal chat` launches the tmux split (claude pane + watch pane). We do NOT rebuild or wrap any chat UI (spec §19 non-goal).

**Builds on:** sub-plan #1 (conductor, adapters with streaming + injectable spawn, protocol, ui.ts). All new work hangs off the existing seams.

**Spec coverage:** §20 (commit as done-signal, baseline/delta, case history), §19 (agent profiles + independence check), §12 (same-family warning — full guard later), minimal §10 process discipline (hard timeout on observer spawns via execa `timeout`).

**Deliberately out:** selective/risk gating (§18 — every commit gates in this milestone), two-phase adversary, SQLite journal (JSON files now), Tier-1 contract compiler (intent = commit messages for now), INFRA-vs-OBJECTION taxonomy (timeout surfaces as plain error report).

---

## Task 1: Config + profiles (`src/config.ts` + `tribunal init`)

- `.tribunal/config.json` in the TARGET repo; zod schema: `{ worker: 'claude'|'codex', observer: 'claude'|'codex' }`.
- `loadConfig(repoDir)` (null if missing), `saveConfig(repoDir, config)`.
- `tribunal init [--repo <dir>]`: interactive prompts via node:readline (`worker?` / `observer?`, defaults claude/codex, accepts the two agent names); prints independence check (✅ different / ⚠️ same vendor = weak gate); appends `.tribunal/` to the target repo's `.gitignore` if absent; non-interactive flags `--worker/--observer` override prompts (for tests/CI).
- Tests: schema round-trip, missing file, gitignore append idempotent, non-interactive init path via injectable IO.

## Task 2: Baseline state (`src/state.ts`)

- `.tribunal/state.json`: `{ baselineRef: string }`. `loadState`/`saveState`; `initBaseline(repoDir)` = current HEAD.
- Tests with temp repos.

## Task 3: Commit watcher (`src/watcher.ts`)

- `watchCommits(repoDir, onCommit, { intervalMs = 2000 })`: polls `git rev-parse HEAD`; when HEAD changes from last seen, calls `onCommit(newHead)`; returns `{ stop() }`. Serializes: never fires while a previous onCommit is still running (queue latest only — intermediate commits collapse into one delta).
- Tests: temp repo, commit → callback fires with new SHA; stop() halts; overlapping commits collapse.

## Task 4: Delta verification (`src/conductor.ts` — `verifyDelta()`)

- `verifyDelta({ repoDir, baseRef, headRef, adversary, onEvent })`:
  - diff = `git diff baseRef..headRef` (committed work; not the staging trick).
  - empty diff → return `{ skipped: true }` (e.g. empty commit), no observer run.
  - contract goal = commit subjects `git log --format=%s baseRef..headRef` joined; acceptanceCriteria = one per commit subject (placeholder for the §7 Tier-1 compiler; comment this).
  - worktree at headRef (createWorktree must accept a ref, default HEAD) → writeVerifyInputs → adversary.verify → loadVerdict → cleanup (best-effort, same masking-safe pattern as run()).
  - emits the existing RunEvent phases (reuse; no new event type).
- Tests with FakeAdapter: PASS path, OBJECTION path, empty-delta skip, multi-commit delta contract.

## Task 5: `tribunal watch` command

- `tribunal watch [--repo <dir>]`: requires config (tells you to run `tribunal init` otherwise); baseline = state file or current HEAD on first run.
- On each commit: render `▸ commit <short-sha> detected`, run verifyDelta with the configured observer (built with streaming onOutput → ui.agentLine), then print a **report block**: verdict, goal, diff stats, elapsed; append a JSON line to `.tribunal/history.jsonl` (the case-file seed, spec §20).
- PASS → advance baseline (saveState). OBJECTION/error → keep baseline, keep watching (advisory v1).
- Observer spawns get a hard timeout: Spawn opts gain `timeoutMs?: number` → execa `timeout` option; adapters accept it (default 10 min). Timeout/crash → error report line, watch continues.
- Tests: makeProgram-level wiring with injected fake watch/verify fns; spawn timeout passthrough test in adapters.test.ts.

## Task 6: `tribunal chat` command (tmux split launcher)

- `tribunal chat [--repo <dir>]`: if `tmux` on PATH → `tmux new-session` with worker agent CLI (from config; `claude` or `codex`) in the main pane and `tribunal watch --repo <dir>` in a right split (`split-window -h`), attach. If no tmux or already inside tmux quirk → print the exact two commands to run in two terminals and exit 0.
- Keep it thin: argv construction unit-tested with injectable spawn (same recorder pattern); no real tmux in tests.

## Task 7: README + live end-to-end smoke

- README: "Watch mode" section with the split-pane diagram and the three commands.
- Manual smoke (controller runs it): init a demo repo, start watch in background, make a commit, observe streamed verification + report + baseline advance; verify `⚠️ OBJECTION` path with a bogus commit if cheap.
