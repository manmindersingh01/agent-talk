# Tribunal — Sub-plan #3d: Multi-location spec patterns (user-ratified locations, gate-blessed content)

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development.

**Problem:** `specPath: 'spec.md'` is toy-grade. Real agents write specs anywhere (`docs/superpowers/specs/...` in this very repo), multiple files, nested. But letting the WORKER declare spec locations would let it pick its own yardstick locations (taint, one level up).

**Resolution (approved 2026-06-10):** Locations = glob patterns the USER ratifies at init (discovery proposes, user confirms). Content = gate-blessed per file on user-authored PASS (existing guardrail untouched). Worker = told the locations via the CLAUDE.md block. Stray spec/plan-named files outside patterns are flagged, never tracked.

**New dependency:** `picomatch` (+ @types/picomatch) — tiny, zero-dep, battle-tested glob matching. Justified over hand-rolling correctness-critical `**` semantics.

---

## Task 1: specPatterns config + matcher

- `src/specmatch.ts`: `matchSpecFiles(patterns: string[], files: string[]): string[]` (picomatch, `{ dot: false }`); `isSpecFile(patterns, file): boolean`. Also `looksDocLike(file): boolean` — basename matches /spec|plan/i and extension .md (the stray heuristic).
- config.ts: replace `specPath: string` with `specPatterns: z.array(z.string().min(1)).min(1).default(DEFAULT_SPEC_PATTERNS)` where `DEFAULT_SPEC_PATTERNS = ['spec.md', 'specs/**/*.md', 'docs/**/specs/**/*.md', 'docs/**/plans/**/*.md']`. Backward compat via z.preprocess: an old config object with string `specPath` → `specPatterns: [specPath]` (test old file parses).
- Update all Config fixtures. Tests: matcher (nested `**`, non-match, dotfiles excluded), looksDocLike, config migration + default.

## Task 2: multi-file blessed store + standing-intent combiner

- blessed.ts additions: `blessedDirPath(repoDir)` → `.tribunal/blessed/`; `saveBlessedFile(repoDir, relPath, content, sourceNote)` → writes `.tribunal/blessed/<relPath>` (nested mkdir; header line like the legacy single-file); `loadStandingIntent(repoDir, maxChars = 8000): Promise<string | null>` — concatenates legacy `.tribunal/blessed.md` (if present) + every file under `.tribunal/blessed/` (sorted by path) with `## <relPath>` headers, headers stripped, clipped at maxChars with a `[standing intent truncated]` note; null when nothing blessed.
- Path safety: relPath must not escape the blessed dir (reject absolute / `..` segments — the inputs come from git diff names, but seal it anyway).
- Tests: nested save/load; combiner ordering + legacy inclusion + truncation note; traversal rejection.

## Task 3: init discovery + dynamic instructions block

- `tribunal init`: `--spec-patterns <comma,separated>` flag overrides defaults (saved to config). After writers: `git ls-files` (helper in worktree.ts: `trackedFiles(repoDir)`) → `found = matchSpecFiles(patterns, files)` (non-empty files only) → if found.length > 0 and no standing intent yet: print the found list; ask `bless these <N> existing spec files as standing intent? (y/n) [y]` (—bless-spec/--no-bless-spec flags still short-circuit); yes → saveBlessedFile each (content from disk at init time is fine — user is ratifying explicitly).
- onboard.ts: `tribunalInstructionsBlock(specPatterns: string[])` — item 4 becomes: maintain specs/plans under the configured locations (patterns listed); create from first instruction if missing (default `spec.md`); update in the same commit as direction changes. ensureAgentInstructions takes patterns through. Marker-replace already handles content changes (test in-place upgrade).
- Tests: flag parsing; discovery+bless flow with nested files; 'n' skips; block embeds patterns.

## Task 4: watch multi-file lifecycle

- watch.ts: `specFiles = matchSpecFiles(config.specPatterns, await changedFiles(...))`; `specChanged = specFiles.length > 0`.
- On user-authored PASS: for EACH specFile → fileAtRef(head, f); non-empty → saveBlessedFile; collect blessed list; out `▸ blessed standing intent: <f1>, <f2>` (or absent/empty note per file). Guardrail identical.
- Stray heuristic: `stray = changed.filter(f => !isSpecFile(patterns, f) && looksDocLike(f))`; non-empty → out `▸ doc-like file(s) changed outside spec locations — not tracked: <list>` (all verdict paths, once per gate).
- Distiller feed: replace `loadBlessed` dep with `loadStandingIntent`; blessed input to DistillInput unchanged shape (string|null).
- Approval note lists the files. History: `specFiles: string[]`, `specBlessed: boolean` (true if ≥1 blessed), keep `specChanged`.
- Tests: two spec files both blessed on PASS; one absent at HEAD → other still blessed; fallback-source → none blessed; stray warning fires (and not for matched files); distiller receives combined standing intent from the new loader.

## Task 5: README + live smoke + final review + merge

- README: patterns config, discovery at init, multi-file blessing, stray warning.
- Live smoke: repo with `docs/superpowers/specs/module.md` layout; init with default patterns discovers it (bless at init); capture prompt; commit code + an UPDATE to the nested spec → PASS → `.tribunal/blessed/docs/superpowers/specs/module.md` updated; plus a stray `notes/plan.md` in the same commit → stray warning. One live gate covers all three behaviors.
