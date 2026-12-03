---
name: ui-pattern-indexer
description: Index UI design-system patterns, execute sub-millisecond faceted searches, compile PostgreSQL/MySQL queries, and verify or repair query outputs directly from coding agents.
---

# ui-pattern-indexer Skill

Use this skill whenever an engineering or design-system task needs to search UI screen catalogs by platform, category, or component, generate parameterized PostgreSQL or MySQL queries over pattern metadata, or audit and repair search outputs before shipping UI recommendations or writing snapshots.

## Numbered Workflow

1. **Verify the environment and SLA benchmark**
   Run `npm test && node src/benchmark.js` to confirm all unit suites pass and multi-facet p95 query latency remains below the 35 ms threshold.
   Good result: all test suites pass with exit code `0` and `node src/benchmark.js` reports p95 latency under `35 ms`.

2. **Search a UI pattern dataset by facets**
   Run `node src/cli.js search --input <patterns.json> --platform ios --component bottom-sheet` to build the in-memory inverted index and filter matching screens.
   Good result: exit code `0` and JSON output containing `total`, filtered `items`, and recalculated `facets`.

3. **Compile parameterized PostgreSQL or MySQL queries**
   Run `node src/cli.js compile --dialect pg --platform ios --component bottom-sheet` (or `--dialect mysql`) to emit injection-safe queries ready for backend BFF handlers.
   Good result: exit code `0` and JSON containing parameterized `sql` (`$1`/`?`) plus ordered `values`.

4. **Verify search payloads against the quality rubric**
   Run `node src/cli.js verify --input <output.json>` to score schema integrity, platform normalization, facet consistency, and numeric bounds against `src/rubric.json`.
   Good result: exit code `0` with `"passed": true` and `score >= 80`; non-zero exit indicates defects to inspect or repair.

5. **Preview deterministic repairs without mutating disk**
   Run `node src/cli.js repair --input <output.json>` to normalize casing/aliases, strip duplicate components, and recompute facet counts in memory for inspection.
   Good result: exit code `0` with `"passed": true`, `score >= 80`, and non-mechanical issues listed separately in `reportedIssues` for human review.

6. **Export validated snapshot (approval required before writing)**
   First run `node src/cli.js export --input <patterns.json> --out <snapshot.json>` without `--approve` to inspect the target path and item count (`exit 2`, `"requiresApproval": true`). Only after the user explicitly approves writing to disk, run `node src/cli.js export --input <patterns.json> --out <snapshot.json> --approve`.
   Good result: blocked (`exit 2`) with zero disk changes until user approval, then exit `0` with `"written": true`.
