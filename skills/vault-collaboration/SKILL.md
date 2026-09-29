---
name: vault-collaboration
description: Use VAULT shared memory to inherit other agents' context and avoid conflicting edits. Load when the task touches files another run may also be changing, when you need prior results, or when you must record an outcome for later runs.
---

# VAULT collaboration

VAULT is the traceable record shared across agents and runs. It is not a scratchpad.

## When to call which tool

- `vault_snapshot` - call first, before planning changes. It returns active scopes held by other runs and recent results, so you inherit their state instead of guessing.
- `vault_search` - call when the task references earlier work ("the fix we made", "last time"). Full-text search over commits and artifacts.
- `vault_claim_scope` - call before editing a file or area. If the claim reports a conflict, do not edit. Report the conflict and stop.
- `vault_commit` - call after a verified outcome, with a summary of what you changed and how you proved it.
- `vault_release_scope` - call when you are done with a scope, so other runs are not blocked.
- `vault_list_leases` - call when you need to know which scopes are currently held.

## Rules

- A conflict is a stop signal, not a retry signal. Never work around it by editing anyway.
- Commit only what you verified. A commit summary that claims an unverified result corrupts the shared record for every later run.
- Release scopes you claimed. A leaked lease blocks other agents until its TTL expires.
- Not every tool is always enabled. If a `vault_*` tool is absent, the user disabled it; proceed without it rather than asking for it repeatedly.
