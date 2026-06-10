# Tribunal (walking skeleton)

Local cross-vendor adversarial verification gate. This is sub-plan #1: the end-to-end happy path.

## Install (dev)

```bash
npm install
npm run build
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

## Scope

Skeleton only. NOT YET: SQLite state machine, two-phase blind adversary with conductor-run
tests, real two-tier contract, selective gating, onboarding. See
`docs/superpowers/specs/2026-06-10-cross-vendor-verification-gate-design.md`.
