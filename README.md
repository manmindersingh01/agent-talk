# Tribunal (walking skeleton)

Local cross-vendor adversarial verification gate. This is sub-plan #1: the end-to-end happy path.

## Install (dev)

```bash
npm install
npm run build
npm link  # or: node dist/bin.js to get the `tribunal` command on PATH
```

## Unit tests (no API tokens)

```bash
npm test
```

## Manual smoke test (real CLIs — needs `claude` and `codex` installed + auth)

```bash
# 1. A throwaway target repo with one commit
mkdir /tmp/demo && cd /tmp/demo && git init -q && echo "# demo" > README.md && git add -A && git commit -qm init

# 2. Run the gate from the tribunal project dir
cd /path/to/tribunal
node dist/bin.js run "add a hello() function in hello.js that returns the string hi" --repo /tmp/demo
```

Expected: the primary (Claude Code) writes code in an isolated worktree, the adversary (Codex)
reads the contract + diff and writes a verdict, and you see `✅ VERIFIED — ready to review`
or `⚠️  OBJECTION [...]`.

### What you'll see

Progress lines stream live as the run proceeds. Example transcript:

```
[0s] ▸ build worktree ready
[0s] ▸ claude-code implementing…
  [claude] session started
  [claude] I will now implement the requested feature by creating the file.
  [claude] tool: Edit hello.js
  [claude] done (14s, $0.0031)
[15s] ▸ diff captured (1 file, +8 -0)
[15s] ▸ intent    : user-prompts (1 prompts)
[15s] ▸ verify worktree ready
[15s] ▸ codex verifying (blind to the chat, sees only contract + diff)…
  [codex] I have reviewed the diff against the contract acceptance criteria.
  [codex] done (512 output tokens)
[22s] ▸ verdict: PASS
[22s] ▸ worktrees cleaned
✅ VERIFIED — ready to review
```

Swap the roles per run with `--primary` / `--adversary` (choices: `claude`, `codex`):

```bash
node dist/bin.js run "..." --repo /tmp/demo --primary codex --adversary claude
```

Same vendor on both sides is allowed but warns: independence is zero (the full
model-family diversity guard is a later sub-plan).

## Watch mode — verify every commit while you chat

Chat in real Claude Code (or Codex) exactly as normal; `tribunal watch` runs alongside and has the OTHER vendor verify every commit's delta against the last verified checkpoint. No rebuilt chat UI.

### Setup + run

```bash
# one-time, in your repo
tribunal init                 # pick worker + observer (or --worker claude --observer codex)

# option A: one command (needs tmux: brew install tmux)
tribunal chat                 # left pane: your worker chat | right pane: the watch feed

# option B: two terminals
claude                        # terminal 1 — chat as usual
tribunal watch                # terminal 2 — verifies each commit
```

### Split-pane sketch

```
┌─────────────────────────────┬─────────────────────────────┐
│  Your Worker Chat           │  Tribunal Watch Feed        │
│                             │                             │
│  You: build a todo app      │ [0s] ▸ commit 2a5f3 detect │
│  > claude writes code…      │ [2s] ▸ codex verifying…    │
│  > file: app.js created     │ [5s] ▸ verdict: PASS ✅    │
│                             │ [5s] ▸ report:             │
│  You: add dark mode         │       - renders correctly   │
│  > claude updating…         │       - no console errors   │
│                             │ [5s] ▸ baseline advanced   │
│                             │ [6s] ▸ commit 8b1d7 detect │
└─────────────────────────────┴─────────────────────────────┘
```

### How Tribunal knows what you asked for

`tribunal init` registers a Claude Code `UserPromptSubmit` hook that records each of YOUR prompts to `.tribunal/intent.jsonl` (lifecycle step 1: "you ask → we store the intent"). The worker's reasoning/messages are never stored — that's required for verifier independence.

When a commit is verified, the contract = your prompts since the last verified checkpoint. Commit messages are only a labeled FALLBACK (no hook, codex worker, empty log) — so the worker can't grade its own homework.

`tribunal init` also writes a marked block into the repo's CLAUDE.md and AGENTS.md teaching the worker to commit each reviewable unit with an intent-describing message — no need to ask manually.

#### The contract is distilled, not raw

Before each gate, a Tier-1 compiler (one cheap headless call to your worker's CLI) distills your prompt window into `{goal, acceptance criteria, assumptions, unresolved questions}` — chatter dropped, later corrections supersede earlier asks, genuine ambiguities surfaced as open questions (shown in approval mode and in the report's `open :` line). If distillation fails, Tribunal falls back to your raw prompts, labeled `raw fallback`.

#### The spec is a living document — blessed by the gate, not by the worker

The worker maintains spec files — the CLAUDE.md block written by `tribunal init` instructs it to create and update specs in the same commit whenever direction changes. Specs can live anywhere: `tribunal init` ships glob patterns (default: `spec.md`, `specs/**/*.md`, `docs/**/specs/**/*.md`, `docs/**/plans/**/*.md`), customizable with `--spec-patterns 'a/**/*.md,b.md'`. Init scans the repo, shows what it found, and offers to bless the existing spec files.

Every spec change is gated work: it's verified against YOUR captured prompts, and **on PASS it is blessed automatically** as standing intent. Each changed file matching the patterns is blessed individually (stored under `.tribunal/blessed/`, mirrored paths); the standing intent fed to the contract compiler is the combination of all blessed files (size-capped). A spec changed with no captured user intent behind it is never blessed — the report warns instead.

Doc-like files (spec/plan-named) changed OUTSIDE the configured locations are flagged in the watch feed — visible drift, never silently tracked. The locations are ratified by YOU at init; the worker is told them via the CLAUDE.md block. The worker can never promote its own files to standing intent.

Trust comes from the independent verifier, not from the worker. `tribunal init` offers to bless pre-existing specs; `tribunal approve <file>` remains as a manual escape hatch only.

### Autonomy modes

| Mode | Behavior |
|------|----------|
| `approval` (default) | On each commit the watch pane asks once — Enter accepts the drafted intent, typing replaces it, `s` skips the gate; 60s timeout proceeds best-guess and stamps the case `[unconfirmed]`. |
| `auto` | Verifies unattended. |

Both modes: objections always surface, baseline never advances past objected work.

Set via `tribunal init --mode auto` or the prompt.

Behavior:
- Empty deltas auto-advance (no-op commits skip verification)
- `OBJECTION` keeps the baseline; delta accumulates until resolved
- Every case appends to `.tribunal/history.jsonl`
- Agent runs have a 10-minute hard timeout
- Advisory-only — nothing blocks your work

## Scope

Skeleton only. NOT YET: SQLite state machine, two-phase blind adversary with conductor-run
tests, real two-tier contract, selective gating, onboarding. See
`docs/superpowers/specs/2026-06-10-cross-vendor-verification-gate-design.md`.
