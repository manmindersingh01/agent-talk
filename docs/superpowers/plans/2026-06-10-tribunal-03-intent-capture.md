# Tribunal — Sub-plan #3a: Intent capture + commit discipline + autonomy dial

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development.

**Problem:** Watch-mode contracts compile from commit subjects — written by the worker, who thereby grades its own homework. The user also has to manually instruct the worker to commit per unit of work. And the spec's autonomy dial (§21) has no implementation.

**Fix (spec §20 lifecycle step 1 + §19 onboarding + §21 dial), as approved 2026-06-10:**
1. Intent = the USER's prompts, captured at source via a Claude Code `UserPromptSubmit` hook → `.tribunal/intent.jsonl`. This implements lifecycle step 1 ("You ask → store the intent"). Worker reasoning/messages still never stored (independence).
2. Commit discipline = marked block in target repo's `CLAUDE.md` + `AGENTS.md`: commit each reviewable unit immediately; message describes what was asked.
3. Watch compiles the contract from intent entries newer than the consumed cursor; commit subjects = labeled FALLBACK.
4. Autonomy dial: `config.mode: 'approval' (default) | 'auto'`. Approval = ONE commit-time prompt in the watch pane (Enter accept / type replacement intent / `s` skip this gate), 60s timeout → proceed with best guess stamped `intent_confirmed: false`. Auto = today's behavior. Both modes: objections always surface; baseline never advances past objected work.

**Out of scope:** LLM Tier-1 distillation (criteria/assumptions/unresolved), prompt-relevance filtering, remembered answers, codex-side prompt capture, Manual mode.

---

## Task 1: Intent log (`src/intent.ts` + `tribunal capture-intent`)

- `intentPath(repoDir)` → `.tribunal/intent.jsonl`; `appendIntent(repoDir, entry)`; `loadIntentSince(repoDir, sinceIso | null)` — parse JSONL, zod-validate per line, skip corrupt lines, filter `at > sinceIso`.
- CLI `capture-intent --repo <dir>` (hidden): reads hook JSON from stdin (injectable reader following the AskFn pattern), extracts `prompt`, appends `{at, prompt}`. Failure-proof: ANY error or empty prompt → exit 0 silently, no write (a hook must never break the user's chat).
- Tests: round-trip, since-filter, corrupt-line skip, CLI happy/garbage/empty-prompt paths.

## Task 2: Onboarding writers + mode in `tribunal init`

- Config schema gains `mode: z.enum(['approval','auto']).default('approval')` (old config files stay valid).
- `init` gains `--mode <approval|auto>` flag + third interactive prompt (default approval).
- `src/onboard.ts`:
  - `ensureAgentInstructions(repoDir)` — upsert `<!-- tribunal:begin/end -->` marked block into BOTH `CLAUDE.md` and `AGENTS.md`; create-if-missing, replace-in-place, never touch outside markers.
  - `ensurePromptHook(repoDir, tribunalBin)` — deep-merge `hooks.UserPromptSubmit` entry (`<bin> capture-intent --repo <quoted dir>`) into `.claude/settings.json`; idempotent (detect 'capture-intent'); malformed existing JSON → leave untouched, return false, init warns.
- Tests: fresh/existing/idempotent/marker-update for instructions; deep-merge preserving unrelated hooks; malformed-settings safety; mode flag + prompt + default.

## Task 3: Contract-from-intent + approval prompt in watch

- `state.json` gains optional `intentCursor?: string` (ISO of newest consumed entry). Backward compatible.
- `watch.ts` per commit:
  1. `entries = loadIntentSince(repoDir, cursor)`; non-empty → draft contract (goal = prompts joined '; ' clipped ~500, criteria = one per prompt, source 'user-prompts'); empty → commit-subject fallback (source 'commit-messages (fallback)').
  2. mode 'approval' → `ask` via injectable `askWithTimeout(question, ms): Promise<string|null>` (null = timeout; default impl readline+race, 60s): Enter='' accept; 's' → skip gate entirely (out line; nothing verified; cursor+baseline unchanged); other text → replace goal/criteria with it (confirmed); timeout → proceed, `intentConfirmed = false`.
  3. verifyDelta gains optional `contract?: Contract` (skips internal compilation; still emits contract-compiled). run() unaffected.
  4. PASS/empty-delta advance → also set intentCursor to newest consumed entry. OBJECTION/error/skip → cursor unchanged.
  5. Report gains `intent    : user-prompts (N) [unconfirmed]` line; history records gain intentSource, promptCount, intentConfirmed.
- Tests (fake deps): prompts path + cursor advance on PASS; fallback path; approval accept/replace/skip/timeout; auto mode never asks; OBJECTION keeps cursor; old state loads.

## Task 4: README + live e2e smoke + merge

- README: "How Tribunal knows what you asked for" + dial section; updated report sample.
- Live smoke (controller): init (verify CLAUDE.md/AGENTS.md/settings.json/mode) → simulate hook capture → auto mode: commit code that contradicts the CAPTURED PROMPT but carries an HONEST commit message → observer must OBJECT against the prompt (the de-taint proof) → matching fix commit → PASS, cursor+baseline advance. Approval mode: scripted askWithTimeout exercised in unit tests; live approval prompt sanity-checked manually if feasible non-interactively (timeout path).
