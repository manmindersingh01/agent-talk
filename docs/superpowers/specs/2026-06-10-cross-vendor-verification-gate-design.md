# Cross-Vendor Adversarial Verification Gate — Design Spec

- **Status:** Draft for review (brainstorm output)
- **Date:** 2026-06-10
- **Working name:** *Tribunal* (placeholder — naming deferred)
- **Author:** Manminder singh (+ Claude)

---

## 1. Why this exists (and why *not* the obvious thing)

The trigger was a competitor, **agmsg** — a bash+sqlite Agent Skill that lets coding
agents (Claude Code, Codex, Gemini CLI, Copilot CLI) message each other through a shared
SQLite DB. Its pitch: *"stop being the copy-paste relay between your AI coding agents."*

A competitive sweep (75+ tools surveyed) returned a blunt verdict that **kills the obvious
"build a better agmsg / a cockpit" idea**:

- **The parallel-agents-in-worktrees cockpit is fully commoditized.** Conductor, Claude
  Squad, Emdash (25+ vendors), Vibe Kanban (26.9k stars), Crystal/Nimbalyst, uzi, ccmanager
  — plus first-party git-worktree support now inside Claude Code itself. Another spawner loses.
- **The "agents message each other" layer was absorbed by the platform owner.** Anthropic
  shipped **Claude Code Agent Teams**: mailbox, dependency-aware shared task list, file-lock
  claiming, plan-approval gates — free, native, zero-install. A "10x agmsg" is a feature
  Anthropic gives away.
- **It's a graveyard, not a greenfield.** Bloop/Vibe Kanban (26.9k stars) shut down its paid
  product; Terragon shut down; Crystal was deprecated. Solo devs have not paid for a cockpit.

**The one genuinely unowned slot**, triangulated across every research angle:

> A **local, cross-vendor, *adversarial verification gate*** on agent output — where a
> *different vendor's* agent must clear the work before the human ever sees it, judged against
> a **contract**, not the implementer's reasoning.

Why this is structurally defensible (not just another feature):

- **Incumbents structurally cannot offer it.** Anthropic, Cursor, GitHub-native, and even
  multi-model-single-vendor reviewers (CodeRabbit) all produce *single-pipeline* review →
  the verifier shares the generator's blind spots by construction. None will ever promote a
  *rival vendor* as the gating adversary inside their own product. Their incentive is
  correlated; ours is orthogonal.
- **It's a gate, not advice.** Every shipping reviewer (Bugbot, Greptile, CodeRabbit, Qodo)
  emits comments and leaves the human to decide. Nobody ships *"block until an independent
  vendor signs off."* The human becomes **approver-of-proof**, not relay or linter.
- **Demand is quantified, supply is zero.** Veracode: 45% of AI-generated code fails security
  tests. ~27.67% of AI PRs conflict. "Verification debt" is the named bottleneck; AI PRs sit
  ~4.6× longer in review. The market is saturated on *generation* and starving on *trust*.

### Honesty note (carried from the kill-the-idea pass)

The economics are not free: cross-vendor verification roughly **doubles token/latency cost**,
and "just run the test suite" is a free ~80% substitute. The entire thesis therefore rests on
**one empirical number** (§13). If that number doesn't clear the bar, we ship the single-vendor
version and drop the cross-vendor framing. This spec is written to *produce that number
honestly*, not to assume the answer.

---

## 2. The wedge

> **"Give one instruction, get verified work, only pinged at the gate."**

Solo developer, local-first, one repo, the heterogeneous CLI agents they already pay for.
Solo is the **free, viral adoption** layer; monetization (§17) targets small teams later.

**The gate is selective, not blanket** (§18). You keep vibe-coding small changes in chat as
normal; verification fires only where being wrong is expensive. The honest pitch is *"the scary
changes are verified; everything else stays fast"* — **not** *"everything is double-checked"*
(which would 2× your whole token bill, feel slow, and get disabled in a day).

---

## 3. Vocabulary

| Term | Meaning |
|---|---|
| **Conductor** | The local daemon. Owns canonical state, worktrees, contract compilation, adversary dispatch, the gate decision, test execution, and the corpus. The single authoritative arbiter. |
| **Primary** | The implementer — any CLI agent (Claude Code, Codex, …), driven headless in an isolated worktree. |
| **Contract** | Two tiers. **Tier-1 INTENT** (authoritative) compiled from the instruction *alone, before the primary runs*. **Tier-2 EVIDENCE** (non-authoritative hint) derived from the diff after. See §7. |
| **Adversary** | A *different-(model-family)* agent. **Two-phase**: Phase A authors tests blind to the diff; Phase B reviews the normalized diff. See §8. |
| **Verdict** | Totalized alphabet (§10): `PASS`, `OBJECTION{class, evidence, failing_test}`, or an infra/terminal failure state. `class ∈ {real-bug, spec-gap, noise, contract-ambiguity}`. |
| **Gate** | The decision point. **v1 is advisory-only**; blocking mode is deferred. |
| **Corpus** | Append-only, atomic, version-stamped record of `(contract, diff, blind-tests, refutation, human-verdict, resolved-model-pair)` tuples — the data moat. |

---

## 4. Architecture

```
                       ┌─────────────────────────────────────────────┐
   tribunal run "…" ─▶ │                 CONDUCTOR (daemon)           │
                       │  • SQLite journal (state machine, §10)       │
                       │  • Contract compiler (§7)                    │
                       │  • Test runner (owns exit codes)             │
                       │  • Gate decision + fail-closed invariant     │
                       │  • Model-family diversity guard (§12)        │
                       │  • Atomic corpus writer (§11)                │
                       └───────┬───────────────────────┬─────────────┘
                               │                        │
                   ┌───────────▼─────────┐   ┌──────────▼──────────┐
                   │ Adapter: Claude Code│   │  Adapter: Codex     │   (3-tier interface, §11)
                   │ (headless triple)   │   │  (headless triple)  │
                   └───────────┬─────────┘   └──────────┬──────────┘
                               │                        │
                   ┌───────────▼────────────────────────▼──────────┐
                   │  Git-native substrate: worktree-per-agent,     │
                   │  diff = source of truth, cycle = "internal PR" │
                   │  artifact (durable, auditable, replayable)     │
                   └────────────────────────────────────────────────┘
```

- **Conductor daemon (the brain).** Stateful, crash-safe, fails *closed* (§10). The *only*
  component allowed to declare work verified. Owns test execution and exit codes — the model
  never self-reports PASS/FAIL.
- **Thin adapters.** Drive each CLI headless via a precise non-interactive flag triple (§11).
  All vendor instability is quarantined here. **v1 = exactly two adapters** (Claude Code +
  Codex — the two most mature typed surfaces).
- **Contract compiler.** Tier-1 from instruction; Tier-2 from diff. See §7.
- **Git-native substrate.** Worktree-per-agent; `git diff` is the diff of record; each cycle is
  archived as an internal-PR artifact (durability + audit + corpus).

Rejected alternative: a **daemonless agmsg-style store** ("coordination by convention/polling")
— a hard gate is fundamentally an *arbitration* problem; convention gives weak arbitration
exactly where strong arbitration is required. WAL-SQLite may be the daemon's local store, but
"no central process" is explicitly *not* a goal.

---

## 5. End-to-end flow (revised, two-phase)

1. `tribunal run "<instruction>"`.
2. **Compile Tier-1 INTENT contract from the instruction alone** (before any code exists).
   Surface `unresolved[]` gaps to the human → **human resolves the gaps** (not "approve a
   guess"). TTL applies; on expiry → `PARKED`.
3. Conductor opens **worktree A**, drives the **primary** headless. On completion, captures the
   diff via `git` (never from CLI JSON). **Empty diff = first-class quarantine**, not a PASS.
4. **Compile Tier-2 EVIDENCE** (touched symbols, `omission_candidates = predicted_blast_radius −
   touched`) — labeled non-authoritative.
5. Conductor opens clean **worktree B**, drives the **adversary** (different model family):
   - **Phase A (blind):** given Tier-1 contract *only* (no diff) → authors tests / reference
     oracle. **Conductor runs those tests** against the primary's diff and owns the exit codes.
   - **Phase B (review):** now reveal the *normalized* diff (§8) → bug-class review for what
     tests can't capture.
   - Adversary writes a schema'd `tribunal/verdict.json` + a JUnit/TAP report to disk.
6. Conductor validates the on-disk verdict against the schema and the test exit codes →
   resolves a **totalized verdict** (§10).
7. **`PASS`** (only if backed by ≥1 newly executed assertion per Tier-1 criterion) → `SURFACED`
   as "verified, ready to review" with the proof bundle. **`OBJECTION`** → advisory surfacing
   with `{contract, diff, blind-tests, refutation, class}`. Any infra/terminal failure →
   `QUARANTINED` (rendered distinctly, never as PASS).
8. Append the cycle atomically to the **corpus** (last step, idempotent on `(cycle_id, attempt_id)`).

---

## 6. The central trade-off: we concede "no daemon"

agmsg's headline badge is *"no daemon, no network, no Python."* We deliberately give up the
first one, and that concession **is** the product. A hard gate is an *arbitration* problem: some
single authority must atomically decide verified / blocked / in-dispute, run the adversary in a
clean worktree with controlled context, own the test exit codes, and *refuse to surface
unverified work*. "Coordination by convention/polling" (the agmsg lineage) gives weak arbitration
exactly where strong arbitration is the whole value. So the conductor is a stateful daemon — and
because a gate that *fails open* is worse than no gate, it must be designed for crash-recovery
(§10) from day one. What we keep from agmsg's ethos: stay local-first, dependency-light, and
OSS-friendly; the daemon is thin (a state machine + a test runner + adapters), not a platform.

---

## 7. The contract (two-tier)

The original "auto-compile a contract from the diff" was **broken-as-specified**: the diff *is*
the implementer's distilled reasoning, and the touched interface is the implementer's chosen
solution shape — so a diff-derived contract launders the primary's design into "ground truth"
and is **structurally blind to omission bugs** (the highest-value class to catch).

**Tier-1 INTENT — authoritative, compiled from the instruction ALONE, before the primary runs:**

```jsonc
{
  "goal": "string",
  "acceptance_criteria": ["testable statement", ...],
  "assumptions": ["implicit decision the compiler had to make", ...],
  "unresolved": ["explicit gap requiring a human decision", ...],   // e.g. per-IP vs per-account? 429 vs 403? limit value?
  "expected_blast_radius": ["module/interface likely to change", ...] // predicted WITHOUT seeing the diff
}
```

- The **human step resolves `unresolved[]`** (cheap, high-value: tacit requirements cannot be
  recovered from a one-liner by an LLM). TTL → `PARKED` (release worktree lock, preserve diff).
- `PASS` is justified **only** against Tier-1.

**Tier-2 EVIDENCE — non-authoritative location hint, compiled after the diff:**

```jsonc
{
  "touched_symbols": [{ "symbol": "…", "provenance": "diff" }],
  "omission_candidates": ["expected_blast_radius MINUS touched", ...]  // the omission-bug signal
}
```

The "provably free of implementer reasoning" marketing claim is **dropped**. Independence is
bought by the *blind test-authoring phase* (§8), not by withholding chat.

---

## 8. The adversary protocol (two-phase)

Independence by "different vendor + withhold the chat" is near-cosmetic (measured cross-vendor
agreement-on-error up to 0.9987; only ~2–7pp same-developer premium). The load-bearing
independence artifact is **tests authored without seeing the solution**.

- **Phase A — blind oracle.** Adversary receives Tier-1 contract only. It authors tests /
  a reference oracle from intent. The **conductor** executes them against the primary's diff.
  This is the basis for `PASS`.
- **Phase B — diff review.** Reveal the **normalized** diff for bug-class review (catches what
  tests miss). A bonus signal, never the sole basis for `PASS`.

**Diff normalization** (reduce intent leakage before Phase B): strip comments/docstrings/commit
messages; alpha-rename local identifiers to opaque tokens (keep public/contract names);
quarantine the primary's own test files. Prefer a semantic/AST diff where available.
*(Priority: should-have.)*

**PASS power.** Reject any `PASS` not backed by ≥1 newly executed assertion per Tier-1
criterion. Compute a `gate_power` label (high/low) from semantic overlap between Tier-1 criteria
and the raw instruction; a green check off a thin restated contract is flagged **LOW-POWER**,
not trusted. *(should-have)*

---

## 9. Diff & verdict sourcing (the headless-driving fix)

The empirical killer: structured JSON output **silently breaks when tools are active** — exactly
the verify case (Codex #15451 ignores `--output-schema` with MCP/tools active; Gemini #9281
exits the whole process on any non-fatal tool error). And **no CLI puts a usable patch in its
JSON**. Therefore:

- **Git is the diff source of truth.** After each run: `git -C <wt> add -A && git diff --staged`
  against the base ref. **Empty diff → first-class error** (likely permission/sandbox misconfig),
  never a valid result.
- **On-disk `verdict.json` is the verdict source of truth.** The adversary writes a schema'd
  file + JUnit/TAP report. The **conductor** runs the tests and owns the exit codes (the only
  ground truth). The model's stdout is human-readable logs only. **Never** parse a diff or a
  verdict out of CLI JSON.

---

## 10. The gate state machine (fail-closed, concrete)

"Fail closed" was previously an adjective over a non-existent machine → actually *fail-UNKNOWN*
(empty diffs passed trivially; the verdict alphabet had no slot for timeout/malformed/refusal,
so a lenient parser could coerce garbage → PASS). Concrete definition:

**Backing store:** one SQLite journal row per `(cycle_id, attempt_id)` with a `state` enum and a
nullable `verdict`. **Write intent before each side-effecting step; write result after.**

**States (sketch):**

```
COMPILED_T1 → AWAIT_HUMAN_RESOLVE → (PARKED on TTL)
            → PRIMARY_RUNNING → DIFF_CAPTURED → (QUARANTINED if empty/non-compiling)
            → COMPILED_T2 → ADVERSARY_PHASE_A → TESTS_RUN → ADVERSARY_PHASE_B
            → VERDICT_PERSISTED → SURFACED        (PASS only)
                               → OBJECTION_SURFACED
            ↘ FAILED_RETRYABLE → (bounded retries) → QUARANTINED
```

**Fail-closed invariant:** `SURFACED` is reachable **only** from a committed `verdict == PASS`
row whose on-disk proof bundle passes a content-hash check.

**Totalized verdict alphabet:** `INVALID_VERDICT | ADVERSARY_TIMEOUT | ADVERSARY_REFUSED |
ADVERSARY_CRASHED` all route to `FAILED_RETRYABLE` (bounded) → `QUARANTINED`. `QUARANTINED` and
`OBJECTION` render **distinctly** from `PASS` in the UI. *Inability to refute ≠ PASS.*

**Crash safety:** on boot, replay every non-terminal cycle from its journal; sweep stale
`*.lock` (daemon is sole writer → any lock at boot is stale); `git worktree prune`.

**Process discipline:** every spawn wrapped in a hard wall-clock timeout. A process still alive
at timeout = blocked-on-approval = **adapter INFRA bug**, surfaced as infra error, **never** an
`OBJECTION`. Distinguishing "verification failed" from "CLI couldn't run" is required or the
corpus ground truth is garbage.

**Worktrees:** idempotent provisioning keyed on content-addressed `cycle_id` (`wt-<cycleid>`,
never by role); reconcile via `git worktree list --porcelain`; `reset --hard && clean -fdx` on
reuse. Cleanup is a deliberate transition: **archive the internal-PR artifact first**, then
`remove --force`.

**Corpus writes:** temp-file + fsync + atomic rename (or one SQLite WAL txn/cycle), each record
content-hashed with monotonic `(cycle_id, attempt_id)`; torn final record dropped on next boot;
trainer skips/repairs hash-failing records.

**Blocking-mode bounce control** *(deferred with blocking mode):* cap total bounces; detect
non-convergence by hashing the objection set per round (short-circuit to human if it repeats or
fails to shrink across 2 rounds); route `contract-ambiguity` to the human, never the primary;
reset worktree A to the approved-contract baseline each bounce.

---

## 11. Adapters (3-tier interface)

A **3-tier interface**, not a per-CLI parser:

- **Tier A — typed output:** e.g. Claude `--output-format json --json-schema`; Codex
  `--output-schema` *without* MCP active.
- **Tier B — JSONL events:** reduce the event stream (Codex `--json`, Gemini
  `--output-format json`, Copilot `--output-format json`, Cursor `stream-json`).
- **Tier C — artifact-on-disk:** the schema'd `tribunal/verdict.json` + test report. **Universal**
  (just file writes).

**The conductor requires only Tier C to function;** A/B are optimizations.

**Per-vendor non-interactive flag triples** (auto-approve + workspace-write + no-TTY-block) and
required credential, e.g.:

- **Claude Code:** `-p --output-format json --permission-mode acceptEdits --allowedTools 'Bash,Read,Edit' --bare` + `ANTHROPIC_API_KEY`
- **Codex:** `exec --json --sandbox workspace-write --ask-for-approval never --skip-git-repo-check` + `CODEX_API_KEY`
- *(later)* Gemini `-p --output-format json --yolo --non-interactive`; Cursor `-p --output-format stream-json --force --trust`; Copilot `-p -s --output-format json --allow-all-tools` + `GH_TOKEN`

**Hygiene:** pin each CLI to a known-good version; run a golden *"hello-diff + hello-verdict"*
smoke test per adapter in CI on every upgrade and gate upgrades on it; **stamp the CLI `--version`
into every corpus row** so disagreement traces stay attributable (else the moat rots silently).

**Quota/auth:** track per-vendor quota — esp. Claude's post-2026-06-15 metered Agent-SDK credit
pool (no rollover) — and treat credit-exhaustion / rate-limit as a **retriable INFRA state with
backoff**, never an `OBJECTION`.

---

## 12. Model-family diversity guard

Nothing structural stops a user pointing both adapters at the same backend (e.g. adversary = an
OpenCode agent also routing to Claude) → independence is *zero* while the product still reports a
confident PASS. Therefore: **resolve each adapter to a concrete `(provider, model_family,
base_model)` tuple at runtime** (not "which CLI"). If primary and adversary share a base family
→ **fail closed**, or loudly downgrade the confidence label to `low-independence`. Maintain a
small lineage table; treat routers as `unknown — must inspect resolved model`.

---

## 13. The eval — the wedge's go/no-go

The cross-VENDOR tax is justified by **exactly one number**, and the naive baseline inflates it
by conflating the "second look / framing" effect (worth 16–93pp alone) with the vendor-diversity
effect. **Pre-registered 4-arm paired eval** on identical frozen `{contract, diff}`:

1. CI-only
2. same-vendor naive review
3. **same-vendor *clean-context* adversarial pass**
4. **cross-vendor adversarial**

> **The cross-vendor justification = arm4 − arm3.**

- Corpus: ~150 mutation-injected bugs on **post-cutoff** repos, each verified
  *CI-green-with-bug-present*; bug classes from a frozen taxonomy.
- Blind adjudication of real-bug vs false-positive.
- Report **incremental true-catch at a capped ≤10% false-objection rate** on a matched
  clean-diff control. Report the measured token/latency tax *including bounced retries*.

**Primary kill condition:** `arm4 − arm3 < 5pp` → the cross-vendor claim is dead; ship the
**single-vendor clean adversarial pass** instead and drop the cross-vendor framing. Do not soften
this.

---

## 14. Designed for failure (consolidated)

| Failure | Behavior |
|---|---|
| Adversary wrong | Advisory-only v1; human is final arbiter; (blocking is opt-in, later). |
| Adversary crash / timeout / malformed | `FAILED_RETRYABLE` → `QUARANTINED`; never silent PASS. |
| Empty / non-compiling diff | First-class `QUARANTINE` (likely permission misconfig). |
| Cost runaway | Per-task token budget; cheap/local model allowed for the adversary role; surface cost-per-agent. |
| Vendor CLI breaks | Adapter-isolated; degrade to "verification unavailable" (advisory). |
| Junk Tier-1 contract | Human `unresolved[]` resolution is the safety valve; `LOW-POWER` label. |
| Same model family both sides | Diversity guard fails closed / downgrades confidence (§12). |
| Daemon crash mid-cycle | Journal replay on boot; stale-lock sweep; worktree prune. |
| Corpus torn write | Atomic append; hash-checked; torn record dropped/repaired. |
| Human never resolves contract | TTL → `PARKED` (release lock, preserve diff, require explicit resume). |

---

## 15. v1 scope

**In:** advisory-only gate · exactly 2 adapters (Claude Code + Codex) via flag triples under hard
timeouts · 3-tier adapter interface (require only Tier C) · git-as-diff-truth · on-disk
verdict.json with conductor-run tests · two-tier contract with human `unresolved[]` resolution ·
two-phase adversary (blind tests + normalized-diff review) · runtime model-family guard · explicit
SQLite state machine with fail-closed invariant + totalized verdict alphabet · idempotent
worktrees + journal replay · atomic version-stamped corpus · PASS-requires-executed-assertion ·
**selective/risk-triggered gating** (§18) · **agent-profiles config + onboarding** as the
adoption wedge (§19) · **running-summary intent capture + checkpoint/delta verification** (§20) ·
**autonomy dial: Approval default + Auto** (§21) · the pre-registered 4-arm eval running alongside
the build.

**Out (deferred / conceded):** blocking-mode auto-bounce · learned arbiter · per-vendor
blind-spot routing · ACP adapter · Gemini/Cursor/Copilot adapters · semantic diff · single-vendor
seed-diversity mode · live task-graph/kanban (conceded to Agent Teams) · real-time agent↔agent
negotiation · auto merge-conflict resolution (detect + surface only) · multi-machine · GUI · team
features.

---

## 16. Risks & kill conditions

1. **Primary kill:** `arm4 − arm3 < 5pp` (§13) → cross-vendor thesis dead.
2. **Noise kill:** false-objection rate can't be driven under ~10% at any useful catch rate →
   blocking is net-negative and advisory noise trains users to ignore the gate.
3. **Adapter-tax kill:** the golden smoke test can't be kept green across near-weekly CLI
   releases for even two adapters → maintenance dominates, corpus pollutes faster than it accrues.
4. **Independence-unverifiable kill:** model-family resolution proves unreliable (router-fronted
   or converging frontier lineages) → the diversity guard can't guarantee difference.
5. **No-oracle-advantage kill:** even blind test-authoring yields per-pair agreement-on-error
   near the primary's own self-review miss-rate → no advantage to sell.
6. **Platform absorption:** Anthropic/GitHub add a shallow "cross-model review" toggle. Mitigation:
   lean into the one thing they structurally won't do — promote a *rival* as the adversary — and
   sit *above* every CLI rather than competing with one.

---

## 17. Moat & monetization (named, deferred)

- **Moat (reframed):** not "uncorrelated blind spots" (false binary) but a **measured** quantity —
  *a different-family adversary authoring tests blind to the diff achieves materially lower
  per-pair agreement-on-error than same-vendor self-review*, plus the unique corpus of
  cross-vendor disagreement traces with ground-truth human arbitration. Any future arbiter must
  weight **false-negatives** (missed real bugs, surfaced via delayed labels) at least as heavily
  as false-positives, or it trains toward agreement and erodes the independence it sells.
- **Monetization:** free OSS conductor (viral solo on-ramp) → paid **learned arbiter**
  (false-positive suppression off the corpus) + **team layer** (shared audit trail, cost
  governance, per-seat). Buyer migrates solo → team — answering the "solo devs don't pay" objection
  without abandoning the on-ramp. *All deferred until the eval clears §13.*

---

## 18. Selective / risk-triggered gating (must-have v1)

Blanket verification is a product-killing mistake: it ~2×'s the entire token bill, feels slow,
and gets disabled. The gate earns its cost **only** where a correlated blind-spot bug is both
*plausible* and *expensive*. So the gate is **off by default and triggered by risk**, leaving
small/cheap changes untouched.

**A cheap, fast risk classifier** (heuristics first; an optional small/cheap LLM second — never
the expensive adversary) scores each instruction + resulting diff and decides whether to gate:

| Gate fires (worth 2×) | Gate stays out of the way |
|---|---|
| auth, payments, crypto, access control | typos, formatting, comments |
| input validation / untrusted-data paths | logging, docs, throwaway scripts |
| DB migrations, deletes, money math | renames, small local refactors with green tests |
| high blast-radius / public-API change | trivial, well-tested changes |
| ambiguous instruction (Tier-1 `unresolved[]` is large) | — |
| explicit `tribunal run --verify` | explicit `--no-verify` |

- **Default posture: conservative skip.** The tool is *invisible until it matters*. The user
  sets a **sensitivity dial** and can mark always-verify globs (`src/auth/**`, `**/migrations/**`).
- **Economic reframe:** you pay 2× on the ~10–20% of changes that carry real risk, not on
  everything. This is the difference between a tool people keep and one they uninstall (it
  directly mitigates the noise/cost kill risk in §16).
- Advisory-only in v1, so a wrong *trigger* decision is cheap (a skipped gate is the status quo;
  an over-eager gate is one ignorable advisory).

---

## 19. Agent profiles, onboarding & the adoption wedge

**The wedge is intuitive setup.** Discovery/config friction for multi-agent workflows is real —
even multi-year Claude Code users don't know they can route different models to different jobs.
A simple *"define your agent: purpose → provider → model"* surface is a strong on-ramp, and our
product **needs this config anyway** (the diversity guard, §12, requires knowing the resolved
provider/model of both sides).

- **Agent profile** = `{ purpose ∈ {builder, checker}, provider, model }`. The onboarding is:
  pick your **builder**, pick an **independent checker**, done.
- The UI shows a **live independence check** (builder vs. checker family → ✅ independent /
  ⚠️ same family = weak gate), turning §12 from a hidden invariant into a visible, teachable moment.
- **Local-first / CLI-first with a light UI** — *not* a heavy Electron cockpit (that category is
  the one churning: Conductor, Crystal).

### Adoption wedge ≠ moat (load-bearing principle)

| Adoption wedge | Moat |
|---|---|
| Why someone *starts* (great UX, intuitive setup) — **this section** | Why they can't get it free from a platform in 6 months (cross-vendor verification + corpus, §17) |

UX is the **most copyable** thing there is — a platform owner ships an equivalent config screen
in one release. So the intuitive setup is how people *get to* the moat; **it is not itself the
moat.** We never let the product drift into "a prettier model-config router."

### Non-goal: implementation routing

We explicitly do **not** own generic *"backend → Sonnet, content → Codex"* role/filetype
routing. It is commoditized (CrewAI, LangGraph, **Claude Code Agent Teams**) and re-opens the
platform-absorption risk we walked away from. Therefore:

- `purpose` stays **builder vs. checker**, never a filetype/role DAG.
- The conductor is **agnostic to how the diff was produced** — bring your own workflow/router
  (Agent Teams, a shell script, manual); `tribunal verify` gates whatever diff appears.
- The only routing we invest in is **learned adversary selection** (§17, deferred) — "which
  vendor best catches this class of bug," driven by the corpus. That routing is *ours*; builder
  routing is not.

---

## 20. Data model & state lifecycle

Each verification is a **case** with a durable record. This section defines what we capture, what
we pass, what we keep forever, and — critically — what we throw away.

### The case file (durable record)

| Field | What it is |
|---|---|
| `intent` | a **running summary** of what the user is trying to build (not the chat) |
| `contract` | Tier-1 intent + the user's answers to `unresolved[]` + Tier-2 evidence (§7) |
| `diff` | what actually changed, captured from **git** (the source of truth, §9) |
| `build_provenance` | which agent built it: provider, model-family, CLI version, token/cost |
| `adversary_artifacts` | the blind tests it authored, their results/exit codes, the verdict (§8) |
| `human_arbitration` | on an objection, the user's verdict: real-bug / spec-gap / noise / contract-ambiguity |
| `state` | where the case is in the machine (§10) |
| `baseline_ref` | the last verified commit this delta was measured against (see below) |

**This durable record *is* the corpus** (§17). The `human_arbitration` field is the moat — nobody
else collects cross-vendor disagreements with ground-truth human verdicts.

### Keep vs. throw away

| Keep forever (corpus) | Throw away (scaffolding) |
|---|---|
| intent, contract, diff, provenance, adversary artifacts, arbitration, state | the chat / the implementer's reasoning · build & verify worktrees · intermediate files |

Discarding the implementer's reasoning is **not** an optimization — it is **required** for verifier
independence (§8). It is also a large simplifier: we never need to capture or store the conversation.

### Capturing intent: a running summary

We keep a short, evolving note of the current goal, auto-generated as the user works. It can be
wrong, so in **Approval mode** (§21) we confirm it before it becomes the contract; in **Auto mode**
we use our best guess. The summary + the diff are what the contract compiles from.

### The "done" signal (when to gate)

The default trigger is a **git commit** — the developer's natural "this chunk is done" signal, so no
new habit is imposed. The commit is then passed through the **selective risk filter** (§18): risky
commits gate, boring ones pass through. Other triggers: explicit `tribunal run --verify`, or the
one-shot `tribunal run "<instruction>"` orchestrated mode (what the walking-skeleton sub-plan builds).

### Checkpoint / baseline / delta (the continuous-work model)

The user keeps building, so the diff is a moving target. We verify **only the change since the last
verified point**:

- `baseline_ref` = the last commit that passed the gate ("the last spot we blessed").
- Each gate verifies the **delta** between now and `baseline_ref`, never the whole project.
- A `PASS` **advances** the baseline to the new commit.

Like a checkpoint in a game: once a stretch is cleared, we never re-run it — we only check what comes
after. This keeps cost bounded as the project grows (reinforcing §18's economics).

### Remembered answers

Answers to contract `unresolved[]` questions are remembered at the **project** level (e.g. *"rate
limits are per-account; throttled requests return 429"*) so the compiler stops re-asking. Reuse is
governed by the autonomy dial (§21): confirmed in Approval mode, applied silently in Auto.

---

## 21. Autonomy modes (the dial)

A single **autonomy dial** governs how much Tribunal asks before it acts. It unifies several
otherwise-separate knobs into one setting.

| Decision | **Manual** | **Approval** (default) | **Auto** |
|---|---|---|---|
| Intent summary (§20) | you write it | we draft, you confirm | we use our best guess |
| Contract `unresolved[]` (§7) | you answer all | we propose, you approve | we decide and proceed |
| Remembered answers (§20) | always ask | confirm before reuse | reuse silently |
| Gate trigger (§18/§20) | you trigger each gate | we suggest, you confirm | fires on its own |
| Advance checkpoint (§20) | you confirm | we suggest | automatic on PASS |

**Default = Approval**, mirroring the advisory-first posture — earn trust before acting unattended.

### Auto-mode guardrails (non-negotiable)

Auto means "handle the routine yourself," **not** "never stop." Even in Auto, Tribunal MUST:

1. **Never silently pass an objection it cannot resolve** — an unresolved `OBJECTION` always
   surfaces (or, in blocking mode, blocks).
2. **Never reuse a remembered answer that contradicts the current task** — conflicts force a question.
3. **Never advance the baseline past unverified or objected work.**

### Relationship to advisory/blocking (§3, §10)

These are **orthogonal axes**, not the same thing:

- **Autonomy dial** = how much Tribunal *asks before acting*.
- **Advisory vs. blocking** = what happens to *unverified work* (warn-and-surface vs. hard-block).

In v1 (advisory-only), the dial primarily governs intent confirmation, contract-gap resolution,
remembered-answer reuse, and gate triggering.

---

## 22. Open questions

1. Test-runner sandboxing: "allow tests (Bash) but not network" is not cleanly expressible in
   most vendor sandbox flags — what's the v1 containment story for the adversary worktree?
2. Tier-1 compiler quality: how good is "criteria + blast-radius from a one-liner" in practice,
   and how much does the human `unresolved[]` step have to carry?
3. Mutation-injection realism (§13): do synthetic bugs represent the *correlated* blind-spot
   class that justifies cross-vendor, or only the easy class CI already catches?
4. Minimum corpus size before any learned component is trustworthy.
5. Naming + license model for the OSS core vs. paid arbiter.
6. Risk-classifier (§18) accuracy: what's the false-skip rate (gated change wrongly skipped) we
   can tolerate, and what's the right default sensitivity so the tool is invisible-until-it-matters
   without missing the expensive class?
7. Onboarding (§19): minimum number of clicks/config to a first verified run, and how to make the
   "pick an independent checker" step teach the independence idea without friction.
8. Baseline granularity (§20): is "last verified commit" right, or do per-hunk/partial-file
   baselines ever matter?
9. Running summary (§20): generated automatically from activity, or user-named per unit? How do we
   detect and correct drift before a stale summary corrupts a contract?
10. Autonomy dial (§21): one global setting, or per-decision overrides (e.g. Auto for triggering but
    Approval for contract gaps)?
11. Remembered answers (§20): scoped per-repo or per-project? How are they versioned when a
    project's conventions change, so a stale "use 429" answer doesn't silently misguide a gate?
