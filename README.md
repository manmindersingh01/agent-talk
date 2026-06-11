<div align="center">

# ⚖️ Tribunal

**A local, cross-vendor adversarial verification gate for AI coding agents.**

*You talk. Your agent builds. A rival vendor's agent verifies every commit against what you actually asked for — before you trust it.*

[![CI](https://github.com/manmindersingh01/agent-talk/actions/workflows/ci.yml/badge.svg)](https://github.com/manmindersingh01/agent-talk/actions/workflows/ci.yml)
![Node](https://img.shields.io/badge/node-%E2%89%A520-brightgreen)
![Tests](https://img.shields.io/badge/tests-524%20passing-brightgreen)
![Status](https://img.shields.io/badge/status-advisory%20v1-blue)

</div>

---

## Why

AI coding agents generate code faster than anyone can review it. Every existing reviewer — Copilot, CodeRabbit, Bugbot — shares a structural flaw: **the verifier and the generator come from the same pipeline**, so they share the same blind spots. And every one of them emits *advice*, leaving you as the bottleneck.

Tribunal takes a different position:

> **The agent that wrote the code never defines what "correct" means.**
> Correctness comes only from *your* words — captured automatically as you chat — and is judged by an agent from a **different vendor** that never sees how the worker reasoned.

- 🔁 **Cross-vendor by construction** — Claude builds, Codex judges (or vice versa). A platform owner will never promote a rival as the gating adversary. We do.
- 📝 **Contracts from *your* intent** — every prompt you type is captured by a hook and distilled into a testable contract. Commit messages are never trusted as the yardstick.
- 🔒 **Blind verification** — the adversary receives only `{contract, diff}` in a clean git worktree. The worker's reasoning is discarded by design.
- 🚪 **A gate, not a comment thread** — `tribunal push` refuses to ship unverified work. Every verdict, objection, and human ruling is recorded as a durable case file.

## See it work

A real session — the worker implemented input validation, and the rival vendor caught a spec gap the prompt left open:

```
▸ commit c8bc4ef detected — verifying delta 783520e..c8bc4ef
[12s] ▸ diff captured (2 files, +58 -3)
[12s] ▸ codex verifying (blind to the chat, sees only contract + diff)…
  [codex] I'll verify the patch strictly against the contract…
── tribunal report ──────────────────────
verdict   : OBJECTION [spec-gap]
goal      : Add input validation to POST /todos so invalid titles are rejected with 400.
evidence  : server.test.js does not cover POST with unparseable JSON, and does not
            verify rejected POSTs do not mutate the todo store.
intent    : user-prompts (distilled) (1 prompts)
open      : Should a whitespace-only title be treated as empty and rejected?
─────────────────────────────────────────
▸ baseline stays at 783520e — objection must be resolved
```

One clarifying prompt later, the worker fixed it, the accumulated delta passed, and the checkpoint advanced. Nothing shipped until then.

## Quickstart

```bash
# install (requires Node ≥ 20, plus the claude and codex CLIs, authenticated)
git clone https://github.com/manmindersingh01/agent-talk.git && cd agent-talk
npm install && npm run build && npm link

# set up any git repo (2 minutes, one time)
cd ~/your-project
tribunal init          # pick worker + observer + autonomy mode; everything else is automatic

# work exactly as you always do
claude                 # terminal 1 — chat with your agent
tribunal watch         # terminal 2 — every commit gets verified live
```

That's the whole behavioral change: **none**. Your prompts are captured by a hook, the worker self-commits per unit of work (taught via `CLAUDE.md`), and verdicts stream into the watch pane.

## Commands

| Command | What it does |
|---|---|
| `tribunal init` | One-time setup: agent profiles, autonomy mode, prompt-capture hook, commit discipline, spec discovery & blessing |
| `tribunal watch` | The gate daemon — verifies every commit's delta against your captured intent |
| `tribunal log` | Every commit with its verdict badge (✅ ⚠ ✖ —, `*` = human-arbitrated) |
| `tribunal review` | Interactive catch-up: per-commit reports; diff, re-audit, **arbitrate objections**, branch, quit |
| `tribunal audit <sha\|a..b>` | Re-run the observer on any commit — replays the original contract, or LLM-reconstructs context for never-gated commits |
| `tribunal push` | Deterministic gated push — refuses unverified commits (`--force` to override, loudly) |
| `tribunal ship` | Agent-driven publish: gate first, then your worker gets a publish brief, asks you about ambiguity, pushes / opens PRs |
| `tribunal run "<task>"` | One-shot mode: one agent builds in an isolated worktree, the other verifies |
| `tribunal approve <file>` | Manually bless a spec as standing intent (rarely needed — see below) |

## How it works

```mermaid
sequenceDiagram
    autonumber
    actor You
    participant W as Worker (Claude)
    participant T as Tribunal
    participant O as Observer (Codex)

    You->>W: "add rate limiting to the API"
    Note over T: hook captures your prompt<br/>as intent (worker can't touch it)
    W->>W: builds, self-commits
    T->>T: detects commit · distills your prompts<br/>into a Tier-1 contract
    T->>O: clean worktree + {contract, diff} only
    Note over O: never sees the chat or<br/>the worker's reasoning
    O->>T: verdict.json (PASS / OBJECTION + evidence)
    alt PASS
        T->>You: ✅ report · checkpoint advances · spec blessed
    else OBJECTION
        T->>You: ⚠ evidence + open questions · checkpoint holds
        You->>W: one clarifying prompt
        W->>W: fixes, commits → re-verified as accumulated delta
    end
```

### The trust model

| Artifact | Who authors it | Becomes authoritative when |
|---|---|---|
| **Intent** | You (prompts, captured by hook) | Immediately — the worker cannot influence it |
| **Contract** | LLM distiller (input: only your words + blessed specs) | Drafted per gate; confirmed by you in approval mode |
| **`spec.md`** | The worker (it maintains a living spec) | **Only after the gate verifies the spec change against your words** — never by the worker's say-so |
| **Verdict** | The rival-vendor observer | Read only from a schema-validated file on disk — model stdout is never parsed for decisions |
| **Objection ruling** | You (`tribunal review` → arbitrate) | Recorded permanently — the corpus ground truth |

### The checkpoint model

Every PASS advances a baseline — like a save point. Each gate verifies only the delta since the last verified point, so cost stays bounded as the project grows. Objections hold the baseline; unverified work accumulates into the next gate until it's resolved.

### Autonomy dial

| Mode | Behavior |
|---|---|
| `approval` *(default)* | One question per commit in the watch pane — Enter accepts the drafted contract, typing corrects it, `s` skips. 60s timeout proceeds, honestly stamped `[unconfirmed]` |
| `auto` | Fully unattended. Objections always surface; the baseline never advances past objected work — in both modes |

## Architecture

```mermaid
flowchart TB
    subgraph YOU["Your workflow (unchanged)"]
        CHAT["claude — interactive chat"]
        HOOK["UserPromptSubmit hook"]
    end

    subgraph TRIBUNAL["Tribunal (local, dependency-light)"]
        WATCH["watch daemon<br/>commit detection · serialization"]
        DISTILL["Tier-1 distiller<br/>prompts + blessed specs → contract"]
        COND["conductor<br/>verifyDelta · fail-safe cleanup"]
        GATE["ship/push gate<br/>baseline ∨ PASS ∨ arbitrated"]
        STORE[("on-disk state<br/>intent.jsonl · history.jsonl<br/>state.json · blessed/")]
    end

    subgraph AGENTS["Vendor CLIs (thin adapters, injectable spawn)"]
        CLAUDE["Claude Code<br/>worker"]
        CODEX["Codex<br/>observer"]
    end

    SUBSTRATE["git substrate — worktree-per-verification · diff is the source of truth"]

    CHAT -- "your prompts" --> HOOK --> STORE
    CHAT -- "self-commits<br/>(CLAUDE.md discipline)" --> WATCH
    WATCH --> DISTILL --> COND
    COND -- "{contract, diff} only" --> CODEX
    CODEX -- "verdict.json (on disk)" --> COND
    COND --> STORE
    STORE --> GATE -- "verified work only" --> GH["GitHub / remote"]
    DISTILL -.-> CLAUDE
    COND --- SUBSTRATE
```

Key design decisions (full details in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)):

- **Git is the diff source of truth** — never parsed from agent output. Empty diffs are first-class errors, never silent passes.
- **Artifact-on-disk protocol** — verdicts and contracts cross process boundaries as schema-validated files. Universal across vendors; immune to CLI JSON quirks.
- **Read-only by construction** — `audit`, `review`, and `push` structurally *cannot* mutate verification state: their dependency interfaces have no writers.
- **Everything injectable** — adapters take an injectable `spawn`; commands take injectable deps. 524 tests run without a single real agent call.
- **Honest degradation** — distiller down? Raw-prompt fallback, labeled. Blessed spec unreadable? Gate proceeds, labeled. The report always says what the verdict was judged against.

## The case file (your audit trail)

Every verification appends a record to `.tribunal/history.jsonl`: the full contract, verdict, evidence, intent provenance, spec changes, elapsed time — and on objections, **your ruling** (real-bug / spec-gap / noise / contract-ambiguity). This durable record of cross-vendor disagreements with human ground truth is the long-term moat.

## Project status

Early, advisory-only v1 — validated end-to-end with real agents building a real backend (the spec-gap objection above is from that run). Honest scope:

- ✅ Watch gate · intent capture · Tier-1 distillation · spec lifecycle · review/arbitration · audit with context reconstruction · gated push/ship
- 🔜 Two-phase blind adversary (the observer authors tests *before* seeing the diff), INFRA-vs-OBJECTION taxonomy, SQLite state machine, selective risk-triggered gating
- 🔬 The thesis is falsifiable: a pre-registered 4-arm eval will measure whether cross-vendor verification beats same-vendor clean-context review by ≥ 5pp. If it doesn't, the cross-vendor framing dies and the single-vendor gate ships instead.

## Development

```bash
npm install
npm test            # 524 tests, no API tokens needed (FakeAdapter)
npm run build
```

Design docs live in [`docs/superpowers/specs/`](docs/superpowers/specs/) and the full implementation history in [`docs/superpowers/plans/`](docs/superpowers/plans/).
