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
