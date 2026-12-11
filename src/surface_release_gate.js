// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Soumya Debnath

/** Coded validation and dependency error for web/mobile AWS release gating. */
export class SurfaceReleaseError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = 'SurfaceReleaseError';
    this.code = code;
  }
}

const VALID_SURFACES = new Set(['web', 'react-native', 'ios', 'android']);
const VALID_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const VALID_ACCESS = new Set(['get', 'query', 'gsi', 'scan']);
const AWS_KEY_PATTERN = new RegExp('AK' + 'IA[0-9A-Z]{16}');
const API_GW_MAX_TIMEOUT_MS = 29000;
const DEFAULT_WEB_BUNDLE_KB = 512;
const DEFAULT_NATIVE_BUNDLE_KB = 2048;

function assertNonEmptyArray(val, field) {
  if (!Array.isArray(val) || val.length === 0) {
    throw new SurfaceReleaseError('EMPTY_INPUT', `${field} must be a non-empty array`);
  }
}

function validateShape(spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new SurfaceReleaseError('EMPTY_INPUT', 'release spec object is required');
  }
  if (typeof spec.featureId !== 'string' || !spec.featureId.trim()) {
    throw new SurfaceReleaseError('EMPTY_INPUT', 'featureId is required');
  }
  assertNonEmptyArray(spec.surfaces, 'surfaces');
  assertNonEmptyArray(spec.patternIds, 'patternIds');
  assertNonEmptyArray(spec.routes, 'routes');
  assertNonEmptyArray(spec.tables, 'tables');

  for (const s of spec.surfaces) {
    if (!VALID_SURFACES.has(s)) {
      throw new SurfaceReleaseError('MALFORMED_SPEC', `unsupported surface '${s}'`);
    }
  }
  for (const r of spec.routes) {
    if (!r || typeof r !== 'object' || !VALID_METHODS.has(String(r.method || '').toUpperCase())) {
      throw new SurfaceReleaseError('MALFORMED_SPEC', `invalid route HTTP method: ${r && r.method}`);
    }
    if (typeof r.path !== 'string' || !r.path.startsWith('/')) {
      throw new SurfaceReleaseError('MALFORMED_SPEC', `route path must start with '/': ${r.path}`);
    }
    if (typeof r.timeoutMs !== 'number' || !Number.isFinite(r.timeoutMs) || r.timeoutMs <= 0) {
      throw new SurfaceReleaseError('OUT_OF_RANGE', `route timeoutMs must be > 0 (got ${r.timeoutMs})`);
    }
  }
  for (const t of spec.tables) {
    if (!t || typeof t !== 'object' || !String(t.tableName || '').trim() || !String(t.partitionKey || '').trim()) {
      throw new SurfaceReleaseError('MALFORMED_SPEC', 'DynamoDB table entry requires tableName and partitionKey');
    }
    if (!VALID_ACCESS.has(t.accessPattern)) {
      throw new SurfaceReleaseError('MALFORMED_SPEC', `invalid DynamoDB accessPattern '${t.accessPattern}'`);
    }
  }
  const bundles = spec.bundles || {};
  for (const k of ['webBundleKb', 'nativeBundleKb']) {
    if (bundles[k] !== undefined && (typeof bundles[k] !== 'number' || !Number.isFinite(bundles[k]) || bundles[k] < 0)) {
      throw new SurfaceReleaseError('OUT_OF_RANGE', `bundles.${k} must be >= 0`);
    }
  }
}

function resolvePatterns(patternIds, indexer, deps) {
  const map = new Map();
  try {
    if (typeof deps.lookupPattern === 'function') {
      for (const id of patternIds) map.set(id, deps.lookupPattern(id));
      return map;
    }
    if (!indexer || typeof indexer.search !== 'function') {
      throw new Error('indexer instance or deps.lookupPattern is required');
    }
    const { items } = indexer.search({ limit: 10000 });
    for (const item of items) map.set(item.id, item);
    return map;
  } catch (err) {
    throw new SurfaceReleaseError('CATALOG_UNAVAILABLE', `pattern catalog lookup failed: ${err.message}`, { cause: err });
  }
}

/** Validates multi-surface Web/React Native patterns, AWS REST/DynamoDB constraints, and AI diff hygiene. */
export class SurfaceReleaseGate {
  validateRelease(spec, indexer, deps = {}) {
    validateShape(spec);
    const catalog = resolvePatterns(spec.patternIds, indexer, deps);
    const blockers = [];
    const coveredPlatforms = new Set();

    for (const pid of spec.patternIds) {
      const pat = catalog.get(pid);
      if (!pat) blockers.push(`missing registered UI pattern '${pid}'`);
      else coveredPlatforms.add(pat.platform);
    }
    for (const surface of spec.surfaces) {
      if (surface === 'react-native') {
        if (!coveredPlatforms.has('ios')) blockers.push("surface 'react-native' missing ios pattern coverage");
        if (!coveredPlatforms.has('android')) blockers.push("surface 'react-native' missing android pattern coverage");
      } else if (!coveredPlatforms.has(surface)) {
        blockers.push(`surface '${surface}' missing UI pattern coverage`);
      }
    }

    for (const r of spec.routes) {
      if (!String(r.auth || '').trim()) blockers.push(`route ${r.method} ${r.path} missing auth policy`);
      if (r.timeoutMs > API_GW_MAX_TIMEOUT_MS) {
        blockers.push(`route ${r.method} ${r.path} timeout ${r.timeoutMs}ms exceeds AWS API Gateway ${API_GW_MAX_TIMEOUT_MS}ms limit`);
      }
    }
    for (const t of spec.tables) {
      if (t.accessPattern === 'scan' && !t.allowFullScan) {
        blockers.push(`DynamoDB table '${t.tableName}' uses unindexed scan without allowFullScan`);
      }
      if ((t.accessPattern === 'query' || t.accessPattern === 'gsi') && !String(t.keyCondition || '').trim()) {
        blockers.push(`DynamoDB table '${t.tableName}' ${t.accessPattern} requires keyCondition`);
      }
    }

    const budgets = { webBundleKb: DEFAULT_WEB_BUNDLE_KB, nativeBundleKb: DEFAULT_NATIVE_BUNDLE_KB, ...(spec.budgets || {}) };
    const bundles = spec.bundles || {};
    if (bundles.webBundleKb !== undefined && bundles.webBundleKb > budgets.webBundleKb) {
      blockers.push(`webBundleKb (${bundles.webBundleKb}) exceeds ${budgets.webBundleKb}KB budget`);
    }
    if (bundles.nativeBundleKb !== undefined && bundles.nativeBundleKb > budgets.nativeBundleKb) {
      blockers.push(`nativeBundleKb (${bundles.nativeBundleKb}) exceeds ${budgets.nativeBundleKb}KB budget`);
    }

    const dc = spec.diffCheck || {};
    if ((dc.testsAdded ?? 1) < 1) blockers.push('AI/PR diff quality check requires testsAdded >= 1');
    if ((dc.skippedTests ?? 0) > 0) blockers.push(`diff contains ${dc.skippedTests} skipped test(s)`);
    if ((dc.lintDisabledCount ?? 0) > 0) blockers.push(`diff disables lint rules ${dc.lintDisabledCount} time(s)`);
    if (typeof dc.diffText === 'string' && AWS_KEY_PATTERN.test(dc.diffText)) {
      blockers.push('diff contains hardcoded AWS access key pattern');
    }

    return {
      ready: blockers.length === 0,
      featureId: spec.featureId,
      blockers,
      checkedSurfaces: spec.surfaces.length,
      checkedRoutes: spec.routes.length,
      checkedTables: spec.tables.length,
    };
  }

  compileDeploymentManifest(spec, indexer, deps = {}) {
    const check = this.validateRelease(spec, indexer, deps);
    if (!check.ready) {
      throw new SurfaceReleaseError('RELEASE_BLOCKED', check.blockers.join('; '));
    }
    return {
      featureId: spec.featureId,
      surfaceTargets: [...spec.surfaces],
      apiGatewayRoutes: spec.routes.map((r) => ({ method: String(r.method).toUpperCase(), path: r.path, auth: r.auth, timeoutMs: r.timeoutMs })),
      dynamoTables: spec.tables.map((t) => ({ tableName: t.tableName, partitionKey: t.partitionKey, accessPattern: t.accessPattern })),
      ciGatePassed: true,
    };
  }
}

export function evaluateSurfaceReleaseSuite() {
  const base = {
    featureId: 'care-feed',
    surfaces: ['web', 'react-native'],
    patternIds: ['p-web', 'p-ios', 'p-android'],
    routes: [{ method: 'GET', path: '/api/v1/feed', auth: 'jwt', timeoutMs: 1200 }],
    tables: [{ tableName: 'feed', partitionKey: 'pk', accessPattern: 'query', keyCondition: 'pk = :id' }],
    bundles: { webBundleKb: 320, nativeBundleKb: 1024 },
    diffCheck: { testsAdded: 2, lintDisabledCount: 0, skippedTests: 0, diffText: '+ export const ok = true;' },
  };
  const patMap = new Map([
    ['p-web', { id: 'p-web', platform: 'web' }],
    ['p-ios', { id: 'p-ios', platform: 'ios' }],
    ['p-android', { id: 'p-android', platform: 'android' }],
  ]);
  const lookupPattern = (id) => patMap.get(id) || null;
  const fakeAkia = 'AKIA' + 'IOSFODNN7EXAMPLE';
  const cases = [
    { expectReady: true, spec: base },
    { expectReady: true, spec: { ...base, featureId: 'boundary-ok', routes: [{ method: 'POST', path: '/api/v1/x', auth: 'iam', timeoutMs: 29000 }], bundles: { webBundleKb: 512, nativeBundleKb: 2048 } } },
    { expectReady: true, spec: { ...base, featureId: 'web-only', surfaces: ['web'], patternIds: ['p-web'] } },
    { expectReady: false, spec: { ...base, featureId: 'missing-android', patternIds: ['p-web', 'p-ios'] } },
    { expectReady: false, spec: { ...base, featureId: 'missing-pattern', patternIds: ['p-web', 'p-ios', 'p-missing'] } },
    { expectReady: false, spec: { ...base, featureId: 'dynamo-scan', tables: [{ tableName: 'feed', partitionKey: 'pk', accessPattern: 'scan' }] } },
    { expectReady: false, spec: { ...base, featureId: 'gsi-no-cond', tables: [{ tableName: 'feed', partitionKey: 'pk', accessPattern: 'gsi' }] } },
    { expectReady: false, spec: { ...base, featureId: 'apigw-timeout', routes: [{ method: 'GET', path: '/api/v1/slow', auth: 'jwt', timeoutMs: 29001 }] } },
    { expectReady: false, spec: { ...base, featureId: 'web-bundle-over', bundles: { webBundleKb: 513, nativeBundleKb: 900 } } },
    { expectReady: false, spec: { ...base, featureId: 'leaked-key', diffCheck: { testsAdded: 1, lintDisabledCount: 0, skippedTests: 0, diffText: `const k="${fakeAkia}";` } } },
    { expectReady: false, spec: { ...base, featureId: 'skipped-tests', diffCheck: { testsAdded: 1, lintDisabledCount: 0, skippedTests: 1, diffText: '' } } },
    { expectReady: false, spec: { ...base, featureId: 'lint-disabled', diffCheck: { testsAdded: 1, lintDisabledCount: 2, skippedTests: 0, diffText: '' } } },
  ];

  const gate = new SurfaceReleaseGate();
  let naiveMatched = 0;
  let guardedMatched = 0;
  let falsePositivesBefore = 0;
  let falsePositivesAfter = 0;
  for (const c of cases) {
    const naiveReady = Boolean(c.spec.featureId && Array.isArray(c.spec.routes) && c.spec.routes.length > 0);
    if (naiveReady === c.expectReady) naiveMatched += 1;
    if (naiveReady && !c.expectReady) falsePositivesBefore += 1;
    const guarded = gate.validateRelease(c.spec, null, { lookupPattern });
    if (guarded.ready === c.expectReady) guardedMatched += 1;
    if (guarded.ready && !c.expectReady) falsePositivesAfter += 1;
  }
  return { total: cases.length, naiveMatched, guardedMatched, falsePositivesBefore, falsePositivesAfter };
}
