# Tribunal — Sub-plan #3c: Spec lifecycle — auto-maintained, gate-blessed standing intent

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development.

**Problem:** `tribunal approve` is a manual step nobody will remember. The user wants the worker to create and continuously update `spec.md`, and Tribunal to use it — automatically. But auto-trusting a worker-maintained spec re-taints the contract (worker defines its own yardstick, laundered through a file).

**Resolution (approved 2026-06-10): a spec update is gated work.** The worker maintains spec.md freely and commits it; the gate verifies the spec edit against the user's captured prompts like any change; **on PASS — and only with a user-authored contract — the new spec is auto-blessed** as standing intent. Trust flows from the independent observer's confirmation, not from the worker.

**Guardrail (non-negotiable):** auto-bless ONLY when intentSource is user-authored ('user-prompts (distilled)', 'user-prompts (raw fallback)', 'user-override'). A spec changed under 'commit-messages (fallback)' is NEVER blessed — flagged in the report instead. Nothing worker-initiated becomes the yardstick.

---

## Task 1: `config.specPath` + init spec onboarding

- ConfigSchema gains `specPath: z.string().min(1).default('spec.md')` (old configs parse).
- `tribunal init`: after existing writers — if `<repo>/<specPath>` exists, is non-empty, and no `.tribunal/blessed.md` yet → ask (injectable AskFn) `bless existing <specPath> as standing intent? (y/n) [y]: `; y/'' → saveBlessed + print; n → skip. Non-interactive `--bless-spec` / `--no-bless-spec` flags override the prompt.
- Tests: default fills; init blesses existing spec on 'y'/default/flag; respects 'n'/--no-bless-spec; skips when no spec or already blessed.

## Task 2: CLAUDE.md/AGENTS.md block teaches spec maintenance

- `tribunalInstructionsBlock()` gains item 4: "Maintain `spec.md` at the repo root: if it does not exist, create it from the user's first instruction (goal, scope, conventions). Update it IN THE SAME COMMIT whenever the user's direction changes or new conventions emerge. Keep it short and current — it is the project's standing intent."
- ensureAgentInstructions already replaces the marked block in place → existing repos pick this up on next `tribunal init`. Tests: block contains the new item; in-place upgrade from the old block works (already covered pattern — extend assertion).

## Task 3: Watch-side spec lifecycle

- `src/worktree.ts` helpers (all git lives there): `changedFiles(repoDir, baseRef, headRef): Promise<string[]>` (`git diff --name-only base..head`); `fileAtRef(repoDir, ref, filePath): Promise<string | null>` (`git show ref:path`, null when missing — content read FROM THE COMMIT, never the working tree).
- WatchDeps gains `changedFiles`, `fileAtRef`, `saveBlessed` (injectables; cli wires real impls).
- Per-commit: `specChanged = (await changedFiles(repo, base, head)).includes(config.specPath)`.
  - Approval prompt: when specChanged, add line `  note: this commit updates <specPath> — it will be blessed on PASS`.
  - On PASS: specChanged && intentSource user-authored → `content = fileAtRef(repo, head, specPath)`; non-null → saveBlessed(repo, content, specPath); out `▸ <specPath> updated and blessed as standing intent`. specChanged && fallback-source → out `⚠ <specPath> changed but NOT blessed — no captured user intent to verify it against`.
  - On OBJECTION && specChanged → out `▸ <specPath> changed but unblessed (objection)`.
  - History records gain `specChanged: boolean`, `specBlessed: boolean`.
  - Bless failures (saveBlessed throw) → warn line, gate outcome unaffected.
- Tests (fakes): PASS+prompts+specChanged → saveBlessed called with fileAtRef content + report/out line + history flags; fallback source → never blessed + warning; OBJECTION → never blessed; user-override → blessed (user-authored); no spec change → no spec lines, saveBlessed not called; fileAtRef null (spec deleted in commit) → not blessed, no crash; approval prompt note.

## Task 4: README + live smoke + merge

- README: rewrite the blessed-intent bullet — "you never run approve in the happy path: the worker maintains spec.md, every spec change is verified against your words, and PASS blesses it automatically; `tribunal approve` remains as a manual escape hatch."
- Live smoke (controller):
  1. Fresh repo, init (no spec yet). Capture prompt: "build greet.js with greet(name) returning 'hi <name>', and create spec.md describing the module and its conventions". Commit code + spec.md together (simulating the worker). Expect PASS → `.tribunal/blessed.md` auto-created from the committed spec; report shows blessed line; history specChanged+specBlessed true.
  2. Guardrail leg: with NO new captured prompt, commit a spec.md edit (worker acting alone → commit-message fallback). Expect: spec NOT blessed (blessed.md unchanged), warning line, history specBlessed false.
- Final integration review; merge to main.
