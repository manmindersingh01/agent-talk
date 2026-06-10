# Tribunal — Sub-plan #3b: Tier-1 contract compiler + blessed standing intent

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development.

**Problem:** The contract is the raw prompt window joined with '; '. Three failure modes: (1) partial fulfillment — a commit implementing only some prompts draws false objections; (2) chatter pollution — "looks good" becomes a criterion; (3) contradictions — "blue" then "actually red" both become criteria. Also: agent-authored spec.md files are valuable distilled intent but are WORKER OUTPUT — using them unblessed re-taints the contract.

**Fix (spec §7 Tier-1 + lifecycle steps 2-3):**
1. An LLM **distiller** compiles the prompt window (+ blessed standing intent) into `{goal, acceptanceCriteria[], assumptions[], unresolved[]}`: later instructions supersede earlier ones, chatter dropped, ambiguities → unresolved questions. Artifact-on-disk (the CLI writes JSON to a file we validate) — never parse model stdout.
2. `tribunal approve <file>` blesses a spec/summary file as **standing intent** (.tribunal/blessed.md). Blessed content feeds every distillation. Worker-authored specs become yardsticks ONLY via this explicit user action.
3. Distillation failure/timeout → graceful fallback to today's raw-join contract, honestly labeled.
4. Verifier guidance: unresolved[] items are context, not objection grounds by themselves.

**Out of scope:** remembered answers store, TTL/PARKED, per-criterion satisfaction tracking, distiller vendor selection UI (uses the configured worker's CLI), risk-gating.

---

## Task 1: Contract shape + verifier guidance

- `types.ts` Contract gains optional `assumptions?: string[]`, `unresolved?: string[]` (pure type; all existing literals stay valid).
- New `Tier1ContractSchema` (zod) in `src/protocol.ts`: goal (min 1), acceptanceCriteria (min 1 entry), assumptions (default []), unresolved (default []). Export inferred type.
- Both adapters' `verifyPrompt` gains: assumptions/unresolved may be present in the contract; treat `unresolved` as open questions — do NOT object solely because an unresolved item is unaddressed; object only when the diff contradicts the goal or a criterion.
- Tests: schema validation (defaults fill, empty criteria rejected); adapter prompt contains the new guidance (argv join assertion).

## Task 2: The distiller (`src/distill.ts`)

```ts
export interface DistillInput { blessed: string | null; prompts: string[]; }
export type DistillFn = (repoDir: string, input: DistillInput) => Promise<Tier1Contract | null>;
export function makeDistiller(agent: AgentName, opts?: { spawn?: Spawn; timeoutMs?: number }): DistillFn;
export const DISTILL_TIMEOUT_MS = 120_000;
```
- Mechanics: mkdtemp under os.tmpdir; prompt instructs the CLI to write ONLY JSON `{goal, acceptanceCriteria, assumptions, unresolved}` to `<tmp>/contract-draft.json`; spawn the agent's CLI headless with cwd = tmp dir (claude: existing headless flags minus repo context; codex: exec flags) + timeoutMs; read + Tier1ContractSchema-validate the file; rm tmp dir (finally); ANY failure (spawn error, timeout, missing/invalid file) → return null (caller falls back) — never throw.
- Distillation prompt rules (in the prompt text): chronological user instructions; later supersedes earlier on conflict; drop conversational chatter (acknowledgements, questions, pleasantries); criteria = testable statements of WHAT was asked (never implementation detail); genuine ambiguities → unresolved as questions; blessed standing intent (if present) is approved context the criteria must stay consistent with.
- Tests (recorder spawn, no real CLI): argv construction per vendor (file path present in prompt, cwd = tmp, timeoutMs passthrough); fake spawn that writes a valid draft file → parsed contract returned; fake spawn writing garbage → null; fake spawn that throws → null; tmp dir cleaned in all cases.

## Task 3: Blessed standing intent (`src/blessed.ts` + `tribunal approve`)

- `blessedPath(repoDir)` → `.tribunal/blessed.md`; `loadBlessed(repoDir): Promise<string | null>`; `saveBlessed(repoDir, content, sourcePath)` — writes content with a one-line header comment `<!-- blessed from <sourcePath> at <iso> -->`.
- CLI `approve <file>` with `--repo <dir>`: reads the file (error if missing/empty), saves blessed copy, prints `blessed <file> as standing intent (<n> lines)`. Re-approve replaces.
- Tests: save/load round-trip; missing source errors cleanly; CLI wiring via makeProgram.

## Task 4: Watch wiring

- `WatchDeps` gains `distill: DistillFn` and `loadBlessed: typeof loadBlessed`. cli.ts wires `makeDistiller(config.worker)` (comment: distiller input is only user-authored text — vendor choice does not affect verifier independence).
- Per-commit step 2 becomes: entries non-empty → `tier1 = await distill(repoDir, { blessed, prompts })`; tier1 → contract = tier1, intentSource 'user-prompts (distilled)'; null → raw-join fallback, intentSource 'user-prompts (raw fallback)'. No entries but blessed present → distill with empty prompts? NO — keep commit-subject fallback (blessed alone says nothing about THIS delta); blessed only augments prompt windows.
- Approval prompt now renders the draft contract compactly: goal line, numbered criteria, `assumptions:` and `unresolved:` lines when non-empty — then the same Enter/text/s controls. Unresolved questions are thereby surfaced to the human at the gate (lifecycle step 3, v1 form).
- Report `intent` line carries the new source labels; history gains `tier1: boolean`, `unresolvedCount`.
- Cursor semantics unchanged (advance on PASS past consumed entries regardless of distilled/raw).
- Tests (fake distill): distilled path passes tier1 contract to verifyDelta + report label; null distill → raw fallback + label; blessed passed into distill input; approval prompt shows criteria/unresolved; history fields.

## Task 5: README + live smoke + merge

- README: "The contract is distilled, not raw" subsection + `tribunal approve` usage.
- Live smoke (controller): bless a small spec.md; capture three prompts — one real instruction, one chatter ("looks good so far"), one superseding correction; commit code matching the FINAL instruction; expect: report shows distilled source, criteria reflect supersession (no chatter), verdict PASS. Then the de-taint regression: wrong-code-honest-message still OBJECTED under a distilled contract.
