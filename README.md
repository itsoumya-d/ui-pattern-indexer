# ui-pattern-indexer

[![CI](https://github.com/itsoumya-d/ui-pattern-indexer/actions/workflows/ci.yml/badge.svg)](https://github.com/itsoumya-d/ui-pattern-indexer/actions/workflows/ci.yml)
![Node](https://img.shields.io/badge/node-20%20%7C%2022-green)
![Rust](https://img.shields.io/badge/rust-native%20core-orange)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**What it does:** In-memory inverted facet indexer, parameterized PostgreSQL/Supabase GIN query compiler, mobile journey topology validator, and Rust native payment-journey validator (`rust/validate_payment_journey`).

**Numbers it moves (measured locally & CI run [`52219636356`](https://github.com/itsoumya-d/ui-pattern-indexer/actions/runs/52219636356)):**
- **Faceted query benchmark (`node src/benchmark.js`, 2,000 screens, 50 queries):** linear baseline **`0.169 ms`** avg -> inverted facet index **`0.019 ms`** avg (**`8.73x` faster**, `39.26 ms` index build, `meetsLatencySLA: true`)
- **Test suites:** **`112 passed, 0 failed`** (`12` suites, `5.02s`, Node) + **`8 passed`** in Rust (`1` parity + `7` unit tests)

**How to run it:**

```bash
node --test tests/*.test.mjs
node src/benchmark.js
(cd rust && cargo test --all)
```

---

## Who It Is For
Digital product platforms, UI component reference libraries, and design system teams that need to provide sub-second faceted exploration over thousands of screen flows, interaction patterns, and mobile UI components without sequential database scans.

## The Problem
Digital UI reference catalogs suffer from slow faceted search queries and high database load when filtering visual UI metadata across nested hierarchies (patterns, platforms, components, and screen flows). Storing unstructured image metadata in traditional relational schemas leads to costly sequential scans and JSON unpacking.

## Measured Benchmark vs Baseline
The repository includes a deterministic synthetic benchmark suite (`node src/benchmark.js`) evaluating multi-facet query latency against an unindexed linear scan baseline across 2,000 synthetic UI screen documents (50 queries):

| Strategy | Query Latency (avg) | Index Build | SLA Check |
|---|---:|---:|---|
| Unindexed Linear Scan (Baseline) | `0.169 ms` | — | Baseline |
| **Inverted Facet Index (`ui-pattern-indexer`)** | **`0.019 ms`** | `39.26 ms` | **✅ PASS (`8.73x` faster)** |

## Quick Start

```javascript
import { UIPatternIndexer } from 'ui-pattern-indexer';

const indexer = new UIPatternIndexer();

// Index design system pattern records
indexer.addPattern({
  id: 'screen-101',
  title: 'Biometric Paywall Screen Flow',
  platform: 'ios',
  category: 'paywall',
  components: ['bottom-sheet', 'modal'],
  tags: ['dark-mode', 'biometrics'],
});

// Execute sub-millisecond faceted search
const results = indexer.search({
  platform: 'ios',
  category: 'paywall',
  components: ['bottom-sheet'],
  limit: 10,
});

console.log(results.total); // 1
console.log(results.items[0].id); // 'screen-101'
console.log(results.facets.components); // { 'bottom-sheet': 1, modal: 1 }

// Compile parameterized PostgreSQL / Supabase GIN queries
const query = indexer.compilePostgresQuery({
  platform: 'ios',
  category: 'paywall',
  components: ['bottom-sheet'],
});

console.log(query.sql);
// SELECT id, title, platform, category, components, tags, metadata
// FROM ui_patterns
// WHERE platform = $1 AND category = $2 AND components @> $3::text[]
// ORDER BY indexed_at DESC LIMIT 50 OFFSET 0;
```

## Mobile Customer Journey Flow Topology & Transition Contract Validator
The `MobileJourneyValidator` verifies that multi-step mobile navigation flows (such as search, booking, check-in, seat selection, and digital pass presentation) satisfy strict topology invariants before deployment to production client applications:

- **State Reachability & Cycle Exit**: Verifies via depth-first graph traversal that every declared step is reachable from the initial route and leads to an explicit terminal state (`__TERMINAL__`).
- **Pattern Catalog Alignment**: Cross-validates step references against registered design system patterns in `UIPatternIndexer`.
- **BFF Route Contract Compilation**: Generates deterministic navigation routing tables with backstack preservation policies and offline fallback metadata for mobile Backend-For-Frontend services.

```javascript
import { UIPatternIndexer, MobileJourneyValidator } from 'ui-pattern-indexer';

const indexer = new UIPatternIndexer();
indexer.addPattern({ id: 'pat_search', title: 'Flight Search', platform: 'ios', category: 'discovery' });
indexer.addPattern({ id: 'pat_select', title: 'Seat Selection', platform: 'ios', category: 'booking' });

const validator = new MobileJourneyValidator(indexer);
const contract = validator.compileBffContract({
  id: 'customer_booking_flow',
  platform: 'ios',
  initialStep: 'step_search',
  steps: [
    {
      id: 'step_search',
      patternId: 'pat_search',
      transitions: [{ action: 'select', target: 'step_select', backstack: true }],
    },
    {
      id: 'step_select',
      patternId: 'pat_select',
      transitions: [{ action: 'complete', target: '__TERMINAL__', backstack: false }],
    },
  ],
});

console.log(contract.initialRoute); // 'step_search'
console.log(contract.routes.step_search.transitions[0].target); // 'step_select'
```

### Operational Limits
- Validation operates in-memory over acyclic or loop-bounded state graphs up to 256 steps per journey.
- Distributed session state synchronization across external backend stores must be handled by the consumer's BFF service layer.

## Tool Evaluation & Build-vs-Buy Decision Engine

The `ToolEvaluationEngine` evaluates, compares, and benchmarks UI pattern toolkits, design systems, and third-party component libraries. It synthesizes quantitative total cost of ownership (TCO) ratios, licensing restrictions, bundle footprint penalties, and accessibility (WCAG) compliance scores to produce data-backed build-versus-buy trade-off decisions for autonomous workflows and engineering teams.

### Runnable Example

```javascript
import { ToolEvaluationEngine } from 'ui-pattern-indexer';

const engine = new ToolEvaluationEngine();

const candidates = [
  {
    id: 'radix-ui',
    name: 'Radix UI Primitives',
    license: 'MIT',
    buildCostWeeks: 18,
    integrationCostWeeks: 3,
    annualMaintenanceWeeks: 1,
    wcagComplianceScore: 0.98,
    bundleKb: 24,
    lastCommitDaysAgo: 5,
  },
  {
    id: 'heavy-vendor-kit',
    name: 'Legacy Commercial UI Suite',
    license: 'Proprietary',
    buildCostWeeks: 8,
    integrationCostWeeks: 14,
    annualMaintenanceWeeks: 6,
    wcagComplianceScore: 0.70,
    bundleKb: 380,
    lastCommitDaysAgo: 210,
  },
];

const evaluation = engine.evaluate(candidates);

console.log('Recommendation:', evaluation.recommendation.decision); // 'BUY'
console.log('Top candidate score:', evaluation.bestCandidate.score);
console.log('Justification:', evaluation.recommendation.justification);
```

### Operational Limits
- Candidate lists must contain between 1 and 256 tools per evaluation run.
- Build and integration timeline estimates are bounded to a maximum of 520 engineering weeks.
- Upstream package vulnerability scans and dynamic sandbox runtime checks require external telemetry pipelines.

## Verify-and-Repair Quality Loop

The `OutputVerifier` and `OutputRepairLoop` review search results against an explicit rubric, mechanically remediate defect patterns (such as malformed platform aliases, missing collections, or negative execution timings), record every repair iteration in an append-only JSONL ledger, and flag non-mechanical schema violations for human inspection.

### Quality Scoring Rubric

The verifier evaluates output across four categories defined in `src/rubric.json`:

| Check ID | Description | Weight | Passing Criteria |
|---|---|---|---|
| `schema_integrity` | Top-level payload structure | 25 | `total`, `items`, `facets`, and `tookMs` exist and match types |
| `item_validity` | Pattern item schema compliance | 35 | Items contain non-empty `id`, `title`, valid `platform` (`ios`, `android`, `web`), arrays for `components` and `tags` |
| `facet_consistency` | Aggregated facet distribution | 20 | Facet tallies match item distribution across platforms and categories |
| `numeric_bounds` | Numeric range boundaries | 20 | `total >= items.length >= 0`, `tookMs >= 0` |

Minimum passing score: **80 / 100**.

### Before / After Repair Example

#### Input (Defective Payload)
```javascript
const unnormalizedOutput = {
  total: -1,
  tookMs: -5,
  items: [
    {
      id: 'p-101',
      title: 'Biometric Paywall Screen',
      platform: '  IOS  ',
      category: 'AUTH',
      components: ['FACE-ID', 'PIN-PAD', 'face-id'],
      tags: null,
    },
  ],
  facets: null, // missing facets
};

// Initial verification score: 51 / 100 (FAIL)
```

#### Output (After Repair Loop)
```javascript
import { repairOutput } from 'ui-pattern-indexer';

const result = repairOutput(unnormalizedOutput);

console.log(result.passed); // true
console.log(result.score);  // 100 / 100
console.log(result.rounds); // 1
console.log(result.output);
// {
//   total: 1,
//   tookMs: 0,
//   items: [{
//     id: 'p-101',
//     title: 'Biometric Paywall Screen',
//     platform: 'ios',
//     category: 'auth',
//     components: ['face-id', 'pin-pad'],
//     tags: [],
//     metadata: {}
//   }],
//   facets: {
//     platforms: { ios: 1 },
//     categories: { auth: 1 },
//     components: { 'face-id': 1, 'pin-pad': 1 },
//     tags: {}
//   }
// }
console.log(result.ledger);
// ["{\"round\":1,\"timestamp\":\"...\",\"scoreBefore\":51,\"scoreAfter\":100,\"passed\":true,\"fixesApplied\":[...]}"]
```

### Non-Mechanical Fault Handling
Non-mechanical defects (such as missing pattern identifiers or absent titles) cannot be resolved mechanically without domain-specific data fabrication. These items are preserved as-is and emitted under `reportedIssues` for human review.

## Relational Schema Compiler & Parameterized MySQL Engine

`RelationalSchemaCompiler` provides high-performance relational query compilation, DDL schema generation, and versioned database migration scripts for MySQL:

```javascript
import { RelationalSchemaCompiler } from 'ui-pattern-indexer';

const compiler = new RelationalSchemaCompiler();

// 1. Compile parameterized MySQL query with index hints and JSON functions
const { sql, values } = compiler.compileMysqlQuery({
  platform: 'web',
  category: 'scheduling',
  components: ['calendar-grid'],
  indexHint: 'idx_platform_cat',
  limit: 25,
});

console.log(sql);
// SELECT id, title, platform, category, components, tags, metadata, indexed_at FROM ui_patterns USE INDEX (idx_platform_cat) WHERE platform = ? AND category = ? AND JSON_CONTAINS(components, ?) ORDER BY indexed_at DESC LIMIT ? OFFSET ?;
console.log(values);
// ['web', 'scheduling', '"calendar-grid"', 25, 0]

// 2. Generate versioned relational DDL and migration scripts
const migrationV1 = compiler.getMigrationScript(1);
const migrationV2 = compiler.getMigrationScript(2);

// 3. Compile backend-to-frontend REST data model contract
const contract = compiler.compileDataModelContract();
```

### Limits and Coverage
- Parameterized MySQL queries support B-tree and FULLTEXT indexes alongside JSON column queries.
- Distributed sharded clustering and cross-partition transactions are managed at the enterprise service gateway tier.

## Consent-Gated Media Gallery Store

`MediaConsentStore` provides a Redux/RxJS-style unidirectional state container and observable subscription stream (`subscribe`, `dispatch`, `syncConsentFromApi`, `projectPortalView`) for curating photo collections with entity recognition matches and consent checks:

```javascript
import { MediaConsentStore } from 'ui-pattern-indexer';

const store = new MediaConsentStore({ minConfidence: 0.85 });
store.dispatch({
  type: 'INDEX_MEDIA',
  payload: [{
    mediaId: 'img-1',
    title: 'Workshop',
    portalScope: 'PARENT_PORTAL',
    matches: [{ subjectId: 'stu-1', role: 'student', confidence: 0.93, consentGranted: true }],
  }],
});

console.log(store.projectPortalView().visible.length); // 1
```

### Limits
- Runs deterministic consent and confidence-threshold gates in memory using supplied recognition match payloads and REST API callbacks; pixel-level image decoding and model inference run upstream.

## Secure Document Delivery Gate

`DocumentAccessGate` (`src/secure_delivery.js`) is the access-control and file-delivery check for indexed documents: register a document with an owner, optional role/subject allowances and a classification (PUBLIC, INTERNAL, CONFIDENTIAL), then `authorize(principal, documentId)` decides from owner, subject list, role match and classification — CONFIDENTIAL documents ignore role matches and require the owner or a listed subject. Allowed decisions carry a short-lived HMAC delivery token; `verifyDeliveryToken` checks signature, expiry, subject and document and reports malformed or tampered tokens as invalid results instead of throwing on untrusted input. Malformed registration/principal input throws coded `SecureDeliveryError`s, and a failing secret provider surfaces as `SECRET_UNAVAILABLE` with the underlying cause.

```javascript
import { DocumentAccessGate } from 'ui-pattern-indexer';

const gate = new DocumentAccessGate({ secret: process.env.DELIVERY_SECRET, tokenTtlSeconds: 300 });
gate.registerDocument({ documentId: 'doc-1', ownerId: 'alice', allowedRoles: ['editor'], classification: 'CONFIDENTIAL' });

const decision = gate.authorize({ subjectId: 'bob', roles: ['editor'] }, 'doc-1');
console.log(decision.allowed); // false — CONFIDENTIAL ignores role matches
const delivery = gate.deliverDocument({ subjectId: 'alice', roles: [], documentId: 'doc-1' });
console.log(delivery.delivered); // true — the owner is authorized and receives a token
```

Measured: `node --test tests/secure_delivery.test.mjs` — 6/6 passing (normal role/owner access, empty and malformed input, expiry boundary at the exact second, secret-provider failure, and a consistent access matrix over 3 classifications × 4 principals with tampered tokens never verifying); full suite 54/54.

### Limits
- Authorization only: no file bytes are stored or streamed here — the caller serves the file after `delivered: true`.
- No account system: the caller authenticates the subject upstream; the gate only decides access for the authenticated id and roles it is given.
- Tokens are stateless HMAC with a TTL (default 300s): revocation is short TTLs or secret rotation, there is no blocklist.

## Fullstack React/Go Contract & Frame-Budget Sync

`ContractSyncValidator` (`src/fullstack_contract_sync.js`) validates schema alignment between React feature consumers and Go REST handlers, rejecting float currency fields, missing fields, backend p95 SLA overruns, and renders exceeding the `16.0 ms` UI frame budget, while compiling aligned TypeScript hook (`use<Feature>`) and Go struct definitions from one contract.

```javascript
import { ContractSyncValidator, evaluateContractSyncSuite } from 'ui-pattern-indexer';

const validator = new ContractSyncValidator();
const artifacts = validator.compileContracts(
  { featureName: 'OrderCheckoutSummary', endpoint: '/api/v1/checkout/summary', method: 'GET', frameBudgetMs: 16.0, requiredFields: [{ name: 'order_id', type: 'string', currency: false }, { name: 'total_cents', type: 'int', currency: true }] },
  { serviceName: 'checkout-go-svc', endpoint: '/api/v1/checkout/summary', method: 'GET', maxP95Ms: 120, fields: [{ name: 'order_id', goType: 'string', jsonType: 'string', currency: false }, { name: 'total_cents', goType: 'int64', jsonType: 'int', currency: true }] }
);
console.log(artifacts.fieldCount, evaluateContractSyncSuite().guardedMatched); // 2, 12
```

Measured with `node src/cli.js validate-contract --eval` and `node --test tests/fullstack_contract_sync.test.mjs`: route-only baseline `5 / 12` (`framesOver16MsBaseline: 2`) -> **`12 / 12` (`framesOver16MsGuarded: 0`)**, `12 / 12` tests passing (`66 / 66` total suite green).

### Limits
- Compiles typed TypeScript DTO hooks and Go response structs in memory from supplied contract JSON rather than scraping ASTs from remote Git repositories or dialing live production endpoints.

## Web & Mobile Cloud Release Readiness Gate

`SurfaceReleaseGate` (`src/surface_release_gate.js`) validates web and React Native releases together before AWS deployment: it checks that every target surface has registered `UIPatternIndexer` patterns (`web`, `ios`, `android`), verifies REST routes obey the AWS API Gateway `29,000 ms` timeout ceiling, blocks unindexed DynamoDB `scan` queries and missing `GSI` key conditions, enforces surface bundle caps (`512 KB` web / `2,048 KB` native), and rejects AI-assisted diffs that add no tests, skip tests, disable lint rules, or leak `AKIA...` credential patterns before compiling the deployment manifest.

```javascript
import { UIPatternIndexer, SurfaceReleaseGate, evaluateSurfaceReleaseSuite } from 'ui-pattern-indexer';

const idx = new UIPatternIndexer();
idx.addPattern({ id: 'p-web', title: 'Feed Web', platform: 'web', category: 'feed' });
idx.addPattern({ id: 'p-ios', title: 'Feed iOS', platform: 'ios', category: 'feed' });
idx.addPattern({ id: 'p-and', title: 'Feed Android', platform: 'android', category: 'feed' });

const manifest = new SurfaceReleaseGate().compileDeploymentManifest({
  featureId: 'care-feed',
  surfaces: ['web', 'react-native'],
  patternIds: ['p-web', 'p-ios', 'p-and'],
  routes: [{ method: 'GET', path: '/api/v1/feed', auth: 'jwt', timeoutMs: 1200 }],
  tables: [{ tableName: 'feed', partitionKey: 'pk', accessPattern: 'query', keyCondition: 'pk = :id' }],
  bundles: { webBundleKb: 320, nativeBundleKb: 1024 },
  diffCheck: { testsAdded: 2, lintDisabledCount: 0, skippedTests: 0, diffText: '+ const ok = true;' },
}, idx);
console.log(manifest.ciGatePassed, evaluateSurfaceReleaseSuite().guardedMatched); // true, 12
```

Measured with `node src/cli.js release-check --eval`: naive check `3 / 12` (`9` false-positive releases) -> **`12 / 12` (`0` false positives)**, `6 / 6` tests in `tests/surface_release_gate.test.mjs`.

### Limits
- Evaluates supplied release manifests, DynamoDB access metadata, and diff strings locally rather than calling live AWS CloudFormation or DynamoDB endpoints.

## Multi-Source Lead Intake, Assignment & Follow-Up Scheduler

After this, developers can normalize third-party lead webhooks (`meta_lead_ads`, `web_form`, `webhook`, `messaging_inbound`), deduplicate replays, assign owners round-robin, verify alert UI patterns against `UIPatternIndexer`, and generate follow-up schedules in `src/lead_intake_router.js` (`LeadIntakeRouter`, `LeadIntakeError`, `evaluateLeadIntakeSuite`).

```javascript
import { UIPatternIndexer, LeadIntakeRouter, evaluateLeadIntakeSuite } from 'ui-pattern-indexer';

const idx = new UIPatternIndexer();
idx.addPattern({ id: 'lead-alert-card', title: 'Instant Alert Banner', platform: 'ios', category: 'alerts' });

const router = new LeadIntakeRouter({ signingSecret: 'demo-key', owners: ['rep-1', 'rep-2'], patternIds: ['lead-alert-card'] }, idx);
const payload = { source: 'meta_lead_ads', externalId: 'lead-901', email: 'asha@example.com' };
const result = router.ingestLead(payload, router.signPayload(payload), { sequenceDelaysHours: [0, 24, 72] });
console.log(result.assignedOwner, result.schedule.length, evaluateLeadIntakeSuite().routerPassed); // rep-1 3 12
```

Measured with `node --test tests/lead_intake_router.test.mjs`: unguarded payload check **`5 / 12`** -> `LeadIntakeRouter` **`12 / 12`** (`6 / 6` tests passing, rejecting spoofed HMACs, invalid sources, out-of-range follow-up steps, and dispatcher errors).

### Lead Intake Limits
- Evaluates HMAC signatures, deduplication keys (`source:externalId`), UI pattern references, and follow-up timestamps synchronously in memory; external WhatsApp/Meta Graph HTTP requests and database persistence happen in the caller's `dispatcher` callback.

## Ledger & PDPA Governance Integration (`gcp-workspace-identity-governor`)

Maps indexed mobile payment UI flows from `ui-pattern-indexer` into balanced minor-unit double-entry ledger postings and Singapore PDPA checks exposed through `gcp-workspace-identity-governor` public pack files and subprocess CLI without duplicating governor code. Run the end-to-end fixture example with `node integrations/gcp-workspace-identity-governor/example.mjs` (or pass `GOVERNOR_REPO_PATH=../gcp-workspace-identity-governor` to execute against a local `governor` Python checkout).
Measured before -> after (`N=100` random ops + `100` replays + `6` fixtures): before `0/6` payment flows bridged and naive IEEE-754 drift `5.5511e-17` with `200` unguarded writes -> after `6/6` fixtures enforced (`3` settled, `1` replayed, `2` rejected), `100/100` duplicate replays deduplicated, and `netSum: 0`.

## API Contract Admission Integration (`k8s-runtime-admission-guard`)

Together, `ui-pattern-indexer` and [`k8s-runtime-admission-guard`](https://github.com/itsoumya-d/k8s-runtime-admission-guard) validate indexed UI route patterns against backend field schemas, CORS/auth/rate-limit rules, and p95 latency/pagination budgets via `scripts/guard.py contract --file <json>` without duplicating guard code.
Run: `node integrations/k8s-runtime-admission-guard/example.mjs` (or set `GUARD_REPO_PATH=/path/to/k8s-runtime-admission-guard` to execute the live Python CLI).
Measured before -> after (`6` fixture UI routes, `1` command): `0 / 6` routes gated -> `6 / 6` matched (`2` admitted, `4` rejected, `6 / 6` tests passing).

## Catalog Sync Integration (`commerce-erp-sync`)

Together, `ui-pattern-indexer` and [`commerce-erp-sync`](https://github.com/itsoumya-d/commerce-erp-sync) validate UI catalog entries against indexed platform patterns and sync them through the public `POST /products/sync` contract (`integrations/commerce-erp-sync/adapter.mjs`) without copying ERP code.
Run: `node integrations/commerce-erp-sync/example.mjs` (set `COMMERCE_ERP_SYNC_URL` to call a live `commerce-erp-sync` endpoint; tests: `node --test tests/commerce_erp_sync_integration.test.mjs`).
Measured on the 6-entry fixture: `0 / 6` verified before -> `4 / 6` compiled, `2 / 6` invalid entries rejected, `7 / 7` integration tests passing.

## AI-Assisted Contribution Review Gate

`AiContributionReviewGate` (`src/ai_contribution_review.js`) validates AI-assisted pull request changes before merge across human ownership acknowledgement, diff size limits (`DEFAULT_MAX_CHANGED_LINES = 400`), automated test requirements, registered UI pattern IDs in `UIPatternIndexer`, and static diff checks (SQL concatenation, unsafe DOM sinks, hardcoded credentials, skipped tests, and suppressed warnings).

```javascript
import { UIPatternIndexer, AiContributionReviewGate, evaluateAiContributionSuite } from 'ui-pattern-indexer';

const indexer = new UIPatternIndexer();
indexer.addPattern({ id: 'pat-grid-web', title: 'Data Grid', platform: 'web', category: 'table' });

const gate = new AiContributionReviewGate();
const result = gate.reviewContribution(
  {
    changeId: 'chg-402',
    aiAssisted: true,
    reviewerAcknowledged: true,
    changedLines: 120,
    files: ['src/OrdersController.cs', 'wwwroot/js/order-grid.js'],
    patternIds: ['pat-grid-web'],
    diffText: '+ using var cmd = new SqlCommand("SELECT id FROM orders WHERE id = @id", conn);',
    testsAdded: 2,
    testsPassed: true,
  },
  indexer,
);
console.log(result.approved, evaluateAiContributionSuite());
// true { totalCases: 12, baselinePassed: 4, gatedPassed: 12, gatedAccuracy: 1 }
```

Measured with `node --test tests/ai_contribution_review.test.mjs`: `testsPassed`-only baseline matched **4/12** expected approvals; `AiContributionReviewGate` matched **12/12** (`7/7` tests passing).

### Contribution Review Limits
- Runs pattern-based diff inspection synchronously in memory; it does not execute a full compiler, AST parser, or live Git provider webhook.
- Caller-supplied static analyzers run via the optional `deps.runStaticCheck(files)` callback, with thrown errors or invalid return shapes surfaced as `AiContributionError('CHECK_RUNNER_FAILED')`.

## Responsive & Accessibility Contract Validator (`src/responsive_a11y_contract.js`)

`ResponsiveA11yContract`, `computeContrastRatio`, and `evaluateResponsiveContractSuite` validate UI component specs across `mobile`/`tablet`/`desktop` breakpoint overflow, required API states (`loading`, `empty`, `error`, `success`), accessible labels and semantic roles, `44px` minimum touch targets, `16ms` render-time frame budgets, WCAG AA contrast (`4.5:1` normal, `3.0:1` large), and optional `deps.fetchApiContract(endpoint)` field-binding checks (`ResponsiveContractError('API_CONTRACT_FAILED')`).

```bash
node --test tests/responsive_a11y_contract.test.mjs
```

Measured across the 12-case deterministic suite (`evaluateResponsiveContractSuite`): naive non-empty-breakpoints baseline **`2 / 12`** -> `ResponsiveA11yContract` **`12 / 12`** (`7 / 7` tests passing in `0.16 s`). Limits: validates declarative component specs and injected contract loaders offline; does not measure live browser DOM layouts or real GPU frame timings.

## Mobile Screen Handoff Validator (`src/mobile_handoff_validator.js`)

After this, mobile engineers can validate iOS + Android screen handoff contracts across platform parity, `360dp`–`768dp` device compatibility, `1.3x` dynamic type scaling, `16ms` frame budgets, required app states (`loading`, `empty`, `error`, `offline`, `success`), auth (`keychain_keystore`), contextual push notification channels, location rationale/fallbacks, pattern catalog presence, and injected backend endpoint contracts (`MobileHandoffError('ENDPOINT_RESOLVE_FAILED')`) with `node --test tests/mobile_handoff_validator.test.mjs`.

```bash
node --test tests/mobile_handoff_validator.test.mjs
```

Measured across the 12-case handoff suite (`evaluateMobileHandoffSuite`): naive non-empty-arrays baseline **`2 / 12`** -> `MobileHandoffValidator` **`12 / 12`** (`6 / 6` tests passing). Limits: validates declarative screen specs and injected endpoint resolvers in memory without launching iOS/Android emulators, OS permission prompts, or live network calls.

## Maintenance Loop
A scheduled daily GitHub Actions workflow executes the benchmark suite across synthetic UI taxonomy updates and monitors query latency distributions. If p95 latency exceeds the 35ms SLA threshold or schema validation fails, the run automatically logs an issue for human engineer review and index tuning.

## Use it from an agent

Install the repository skill into Claude Code, Codex, or Cursor:

```bash
git clone https://github.com/itsoumya-d/ui-pattern-indexer.git && cd ui-pattern-indexer
cp -r skills/ui-pattern-indexer ~/.agents/skills/ui-pattern-indexer
npm test && npm run skill:test
```

First prompt to give your agent:
> Use the `ui-pattern-indexer` skill to search `patterns.json` for `ios` `bottom-sheet` screens, compile a parameterized PostgreSQL query, verify the output, and wait for my approval before exporting a snapshot.

## License
[MIT](LICENSE) © 2026 Soumya Debnath

## Native core (Rust)

`rust/validate_payment_journey` is the Rust version of `validatePaymentJourney` in `integrations/gcp-workspace-identity-governor/adapter.mjs`. It validates one UI payment journey against indexed platform patterns and Singapore PDPA limits, returning a normalized minor-unit posting or a typed error.

Why native: It runs without a Node runtime, uses integer minor units with zero unsafe code, and turns every invalid state into a typed error.

Run its tests: `cd rust && cargo test --all`

Parity: the Rust code and the original give the same answer on all 12 cases of `fixtures/validate_payment_journey.json`, which `scripts/native_fixtures.mjs` writes by running the original.
