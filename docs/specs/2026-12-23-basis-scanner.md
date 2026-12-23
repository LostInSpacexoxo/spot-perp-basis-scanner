# Spot-perpetual basis scanner v0.1.0

## Goal

Ship an MIT-licensed Node 20+ ESM library and CLI for comparing linear cash-and-carry opportunities and planning and journaling guarded two-leg IOC orders on nine exchanges.

## Decisions

- Normalize SDK responses into decimal strings, base-sized books and explicit per-contract instrument rules. Skip incomplete or unsupported markets with a reason.
- Treat positive funding as income to a short. Model convergence at the horizon, constant funding, and two taker fees on each leg. Size from executable depth and enforce protection, venue minimums and delta limits.
- Keep dry and live accounting separate. Serialize risk checks and durable intent transitions under a kernel lock. Preserve uncertainty across crashes. Only confirmed matching fills can establish a completed live hedge.
- Use explicit hedge IDs for idempotent retries and journal-derived order references for cancellation. Require live credentials, current rules and account checks before private submission.

## Acceptance criteria

All nine pinned npm SDKs support public scanning and guarded execution through injected or real clients. All five commands support a reproducible offline workflow. Risk checks fail closed. JSONL recovery, scoped cancellation, secret-safe errors, package installation and typed exports work from a clean checkout.

## Test plan

Exercise SDK-shaped offline fixtures for all venues, exact pricing and funding math, depth and multiplier rounding, process locks, interrupted execution, budgets, CLI and packaging. Run typecheck, build, offline tests and tarball/local-git install checks. Provide a separate opt-in public smoke script. Do not contact production during development.
