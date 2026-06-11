# Tribunal — Architecture

This document explains how Tribunal is built and *why* it is built that way. The authoritative design rationale lives in [`superpowers/specs/2026-06-10-cross-vendor-verification-gate-design.md`](superpowers/specs/2026-06-10-cross-vendor-verification-gate-design.md); this is the implementation-level map.

## The one rule everything serves

> **Nothing the worker produces may ever become the yardstick it is measured against.**

Every module boundary below exists to enforce or preserve that rule.

## System overview

```mermaid
flowchart LR
    subgraph capture["Intent capture"]
        H["UserPromptSubmit hook<br/>(claude, per-project settings)"] --> IJ["intent.jsonl<br/>(append-only)"]
        AP["tribunal approve /<br/>gate-blessed spec changes"] --> BL["blessed/ tree<br/>(standing intent)"]
    end

    subgraph gate["Per-commit gate"]
        WD["watcher.ts<br/>HEAD polling, collapse semantics"] --> WT["watch.ts<br/>orchestration"]
        WT --> DS["distill.ts<br/>Tier-1 compiler (worker CLI, sandboxed tmp)"]
        WT --> CD["conductor.ts<br/>verifyDelta()"]
        CD --> AD["adapters/<br/>claude.ts · codex.ts"]
        CD --> PR["protocol.ts<br/>contract.json · diff.patch · verdict.json"]
    end

    subgraph record["Durable record"]
        HJ["history.jsonl<br/>case files + arbitrations"]
        ST["state.json<br/>baselineRef · intentCursor"]
    end

    subgraph human["Human surface"]
        LG["log"] ; RV["review<br/>arbitrate · re-audit · branch"] ; AU["audit"] ; SH["push / ship"]
    end

    IJ --> DS
    BL --> DS
    WT --> HJ & ST
    HJ --> LG & RV & AU & SH
    ST --> SH
```

## Module responsibilities

| Module | Owns | Notably does NOT |
|---|---|---|
| `protocol.ts` | The on-disk exchange format (`tribunal/` dir in worktrees): contract, diff, verdict schemas (zod) | Parse anything from agent stdout |
| `worktree.ts` | **All** git: worktrees, diffs, ranges, file-at-ref, tracked/changed files | Any policy decisions |
| `conductor.ts` | Sequencing: worktree → inputs → adversary → verdict → cleanup; `run()` (one-shot) and `verifyDelta()` (range) | Knowing how a diff was produced |
| `adapters/` | Vendor CLI argv + headless flags + streaming; injectable `spawn` | Verdict interpretation (artifact-on-disk only) |
| `intent.ts` / `distill.ts` / `blessed.ts` | Your words → Tier-1 contract; standing intent | Trusting worker-authored text without a gate |
| `watch.ts` | The commit-gated loop: contract drafting, approval prompt, verdict handling, baseline/cursor/spec advancement | Running when verification fails (it degrades and continues) |
| `cases.ts` | Reading the case history; folding arbitrations (two-pass: rulings survive later records) | Mutating anything |
| `audit.ts` / `review.ts` / `push.ts` / `ship.ts` | The human surface | **Writing verification state — their dep interfaces have no writers, enforced by the type system** |

## Trust boundaries

```mermaid
flowchart TB
    classDef user fill:#e8f5e9,stroke:#2e7d32
    classDef worker fill:#fff3e0,stroke:#ef6c00
    classDef tribunal fill:#e3f2fd,stroke:#1565c0

    U["Your prompts<br/>(hook-captured)"]:::user
    AR["Your arbitration rulings"]:::user
    BLE["Blessing decisions<br/>(init / gate-on-PASS)"]:::user

    WC["Worker's code"]:::worker
    WS["Worker's spec.md edits"]:::worker
    WM["Worker's commit messages"]:::worker

    CT["Contract"]:::tribunal
    VD["Verdict"]:::tribunal
    GATE["Push/ship gate"]:::tribunal

    U -->|"distilled"| CT
    BLE -->|"standing context"| CT
    WS -->|"ONLY via a PASS verdict<br/>against user-authored intent"| BLE
    WM -.->|"labeled fallback only,<br/>never blessed"| CT
    WC -->|"judged by rival vendor"| VD
    VD --> GATE
    AR --> GATE
```

Three properties worth calling out:

1. **The verifier's independence is informational, not just organizational.** The observer runs in a *clean* git worktree and receives exactly two files. The worker's chat, reasoning, and narration are never stored anywhere.
2. **Spec lifecycle closes the laundering loophole.** The worker maintains `spec.md` (great UX), but a spec edit becomes standing intent only when a gate — judging against *your captured prompts* — passes the commit containing it. A spec changed with no user intent behind it is flagged and never blessed.
3. **Arbitration is append-only ground truth.** Your ruling on an objection survives any later record for that commit (two-pass fold), because the corpus of "human ruled on a cross-vendor disagreement" is the most valuable thing the system produces.

## Failure design

| Failure | Behavior |
|---|---|
| Distiller times out / errors | Raw-prompt contract, labeled `raw fallback` — gate proceeds |
| No captured intent at all | Commit-message contract, labeled `(fallback)` — spec changes are **not** blessed from this |
| Observer crashes / hangs | 10-minute hard kill (execa timeout); gate reports `verification failed`, daemon keeps watching |
| Empty diff | First-class skip (an empty delta is trivially verified), never a silent PASS |
| Cleanup failure | Best-effort with `.catch` — a cleanup error never masks the real verdict/error |
| Daemon killed mid-gate | Baseline/cursor only advance after a committed PASS; nothing is half-advanced |
| Watch not running when you commit | `push`/`ship` refuse; `tribunal audit` reconstructs context (intent window anchored on the consumed-intent cursor + commit subjects + blessed specs) and verifies after the fact |

## The verification exchange (on disk)

```
<tmp>/tribunal-worktrees/verify-<id>/     # clean worktree @ the commit being judged
├── ... full repo checkout ...
└── tribunal/
    ├── contract.json    # what was asked (goal, criteria, assumptions, unresolved)
    ├── diff.patch       # what changed (git's account, never the worker's)
    └── verdict.json     # the observer writes this; zod-validated on read
```

Stdout from agents is **display-only** (the live feed in the watch pane). Control flow runs exclusively through these files — the only protocol every vendor CLI can reliably speak.

## Testing strategy

524 tests, zero API tokens: every agent interaction goes through `FakeAdapter` or recorder spawns; every command takes injectable dependencies. Real-CLI behavior (flag quirks, hangs, auth edge cases) is validated by live smoke runs documented in the plans, several of which found bugs the unit suite structurally could not (stdin hangs, hook timing, readline-over-pipe semantics).
