# `ui-pattern-indexer` + `k8s-runtime-admission-guard`

Binds indexed UI screen patterns from `ui-pattern-indexer` to `k8s-runtime-admission-guard`'s public `scripts/guard.py contract --file <json>` CLI so frontend route changes cannot ship with mismatched backend fields, wildcard CORS credentials, missing auth/rate limits, or over-budget p95 latency.

## Run

```bash
node integrations/k8s-runtime-admission-guard/example.mjs
GUARD_REPO_PATH=/path/to/k8s-runtime-admission-guard node integrations/k8s-runtime-admission-guard/example.mjs
```

## Limits
- Communicates solely over JSON files and the public `guard.py contract` subprocess CLI; never copies guard source code.
- Evaluates declared route contracts offline without sending live HTTP traffic.
