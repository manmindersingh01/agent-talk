# Tribunal — Sub-plan #3a: Intent capture + commit discipline (de-taint the contract)

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development.

**Problem:** Watch-mode contracts compile from commit subjects — written by the worker. The worker grades its own homework: an honest message about wrong code passes. And the user must manually tell the worker to commit per unit of work.

**Fix (spec §20 intent + §19 onboarding):**
1. Intent = the USER's prompts, captured at source via a Claude Code `UserPromptSubmit` hook → `.tribunal/intent.jsonl`. The worker cannot influence this log. Chat/reasoning still never stored.
2. Commit discipline = a marked block `tribunal init` writes into the target repo's `CLAUDE.md` + `AGENTS.md`: commit each reviewable unit immediately; message describes what was asked.
3. Watch compiles the contract from intent entries newer than the last consumed cursor; commit subjects remain a labeled FALLBACK (no hook / codex worker / empty log).

**Out of scope (still sub-plan #3 proper):** LLM Tier-1 distillation of the running summary (criteria/assumptions/unresolved), prompt-relevance filtering, codex-side prompt capture.

---

## Task 1: Intent log (`src/intent.ts` + `tribunal capture-intent`)

- `src/intent.ts`: `intentPath(repoDir)` → `.tribunal/intent.jsonl`; `appendIntent(repoDir, {at, prompt})` (O_APPEND, mirrors history.ts); `loadIntentSince(repoDir, sinceIso | null): Promise<IntentEntry[]>` — parse JSONL, skip corrupt lines, filter `at > sinceIso` (all when null). Zod schema for entries.
- CLI `capture-intent [--repo <dir>]` (hidden plumbing command — `.command('capture-intent', { hidden: true })`): reads the hook's JSON payload from **stdin**, extracts `prompt` (string), appends `{at: new Date().toISOString(), prompt}`. MUST be failure-proof: any error (bad JSON, missing field, fs error) → exit 0 silently (a hook must never break the user's chat). Empty/whitespace prompt → skip, exit 0.
- Tests: append/load round-trip; sinceIso filter; corrupt-line skip; CLI command via makeProgram with stdin injection (injectable reader, same pattern as AskFn) — valid payload appends, garbage exits cleanly without write.

## Task 2: Onboarding writers in `tribunal init`

- `src/onboard.ts`:
  - `ensureAgentInstructions(repoDir): Promise<boolean>` — upsert a marked block (`<!-- tribunal:begin -->` … `<!-- tribunal:end -->`) into BOTH `CLAUDE.md` and `AGENTS.md` (create files if missing; replace existing marked block idempotently; never touch content outside markers). Block text: Tribunal gate notice + (1) commit each discrete reviewable unit immediately, don't batch unrelated changes; (2) commit message = what the user asked for, not implementation detail; (3) never amend/squash already-verified commits.
  - `ensurePromptHook(repoDir, tribunalBin): Promise<boolean>` — merge into `<repoDir>/.claude/settings.json`: `hooks.UserPromptSubmit[].hooks[]` entry `{type:'command', command:'<tribunalBin> capture-intent --repo <repoDir>'}` (bin + repoDir shell-quoted via shq). MUST deep-merge: preserve unrelated settings/hooks; idempotent (detect by command substring 'capture-intent'); malformed existing JSON → leave file untouched, return false + caller warns (never destroy user settings).
- `tribunal init` calls both after saveConfig; prints what it wrote. `tribunal init` derives tribunalBin the same pre-quoted way as `chat`.
- Tests: fresh repo (files created, block present); existing CLAUDE.md content preserved around block; re-run idempotent; marked block updated in place when text changes; settings deep-merge with pre-existing unrelated hooks; malformed settings.json untouched+warned.

## Task 3: Contract-from-intent in watch

- `state.json` gains optional `intentCursor?: string` (ISO timestamp of the newest intent entry consumed). Schema updated (backward compatible — old state files still parse).
- `src/watch.ts`: before verifyDelta, `entries = loadIntentSince(repoDir, state.intentCursor ?? null)`.
  - entries non-empty → contract: goal = entries' prompts joined '; ' (clip at ~500 chars), acceptanceCriteria = one per prompt; intentSource = 'user-prompts'.
  - empty → fallback to current commit-subject behavior; intentSource = 'commit-messages (fallback)'.
- `verifyDelta` gains optional `contract?: Contract` — when provided, skips its internal commit-subject compilation (keeps emitting 'contract-compiled' with the goal). run() unaffected.
- Cursor semantics: on PASS (and empty-delta auto-advance), set `intentCursor` to the newest consumed entry's `at` alongside baseline advance. On OBJECTION/error: cursor unchanged (intent accumulates with the delta).
- Report block gains `intent    : user-prompts (2 prompts)` / `commit-messages (fallback)` line; history records include intentSource + prompts count.
- Tests: fake deps — prompts-present path (contract from prompts, cursor advanced on PASS), fallback path, OBJECTION keeps cursor, old state without cursor loads fine.

## Task 4: README + live end-to-end smoke

- README: new "How Tribunal knows what you asked for" subsection (hook capture, CLAUDE.md discipline block, fallback rule); update report example.
- Live smoke (controller): demo repo → init (verify CLAUDE.md/AGENTS.md/settings.json written) → simulate hook (`echo '{"prompt":"add a sum function"}' | tribunal capture-intent --repo …`) → commit code that does subtraction with an HONEST commit message ("add subtract function") → observer must OBJECT against the USER intent (sum), proving the de-taint. Then a matching commit → PASS, cursor + baseline advance.
