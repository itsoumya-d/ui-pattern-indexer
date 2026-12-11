// SPDX-License-Identifier: MIT
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  UIPatternIndexer,
  SurfaceReleaseGate,
  SurfaceReleaseError,
  evaluateSurfaceReleaseSuite,
} from '../src/index.js';
import { runCli } from '../src/cli.js';

function makeIndexer() {
  const idx = new UIPatternIndexer();
  idx.addPattern({ id: 'pat-web-feed', title: 'Activity Feed', platform: 'web', category: 'feed' });
  idx.addPattern({ id: 'pat-ios-feed', title: 'iOS Activity Feed', platform: 'ios', category: 'feed' });
  idx.addPattern({ id: 'pat-android-feed', title: 'Android Activity Feed', platform: 'android', category: 'feed' });
  return idx;
}

function validSpec(overrides = {}) {
  return {
    featureId: 'care-timeline-sync',
    surfaces: ['web', 'react-native'],
    patternIds: ['pat-web-feed', 'pat-ios-feed', 'pat-android-feed'],
    routes: [{ method: 'GET', path: '/api/v1/timeline', auth: 'jwt', timeoutMs: 1800 }],
    tables: [{ tableName: 'timeline_events', partitionKey: 'pk', accessPattern: 'query', keyCondition: 'pk = :tenant' }],
    bundles: { webBundleKb: 310, nativeBundleKb: 980 },
    diffCheck: { testsAdded: 4, lintDisabledCount: 0, skippedTests: 0, diffText: '+ const items = await fetchTimeline();' },
    ...overrides,
  };
}

describe('SurfaceReleaseGate', () => {
  test('1. normal case: approves aligned web/mobile patterns, DynamoDB query, and compiles AWS manifest', () => {
    const gate = new SurfaceReleaseGate();
    const res = gate.validateRelease(validSpec(), makeIndexer());
    assert.equal(res.ready, true);
    assert.deepEqual(res.blockers, []);
    const manifest = gate.compileDeploymentManifest(validSpec(), makeIndexer());
    assert.equal(manifest.ciGatePassed, true);
    assert.equal(manifest.apiGatewayRoutes[0].timeoutMs, 1800);
    assert.deepEqual(manifest.surfaceTargets, ['web', 'react-native']);
  });

  test('2. empty input: throws EMPTY_INPUT for missing spec, empty surfaces, routes, or tables', () => {
    const gate = new SurfaceReleaseGate();
    const idx = makeIndexer();
    for (const bad of [null, validSpec({ featureId: '  ' }), validSpec({ surfaces: [] }), validSpec({ routes: [] })]) {
      assert.throws(() => gate.validateRelease(bad, idx), (err) => err instanceof SurfaceReleaseError && err.code === 'EMPTY_INPUT');
    }
  });

  test('3. malformed input: throws MALFORMED_SPEC for bad surface, route path, or missing partitionKey', () => {
    const gate = new SurfaceReleaseGate();
    const idx = makeIndexer();
    assert.throws(() => gate.validateRelease(validSpec({ surfaces: ['symbian'] }), idx), (err) => err instanceof SurfaceReleaseError && err.code === 'MALFORMED_SPEC');
    assert.throws(() => gate.validateRelease(validSpec({ routes: [{ method: 'GET', path: 'no-slash', auth: 'jwt', timeoutMs: 500 }] }), idx), (err) => err instanceof SurfaceReleaseError && err.code === 'MALFORMED_SPEC');
    assert.throws(() => gate.validateRelease(validSpec({ tables: [{ tableName: 'events', partitionKey: '', accessPattern: 'get' }] }), idx), (err) => err instanceof SurfaceReleaseError && err.code === 'MALFORMED_SPEC');
  });

  test('4. boundary value: allows exact 29000ms and 512KB caps, blocks 29001ms/513KB, rejects negative timeout', () => {
    const gate = new SurfaceReleaseGate();
    const idx = makeIndexer();
    const atLimit = gate.validateRelease(validSpec({ routes: [{ method: 'POST', path: '/api/v1/sync', auth: 'iam', timeoutMs: 29000 }], bundles: { webBundleKb: 512, nativeBundleKb: 2048 } }), idx);
    assert.equal(atLimit.ready, true);
    const overLimit = gate.validateRelease(validSpec({ routes: [{ method: 'POST', path: '/api/v1/sync', auth: 'iam', timeoutMs: 29001 }], bundles: { webBundleKb: 513, nativeBundleKb: 2048 } }), idx);
    assert.equal(overLimit.ready, false);
    assert.ok(overLimit.blockers.some((b) => b.includes('29000')));
    assert.ok(overLimit.blockers.some((b) => b.includes('512')));
    assert.throws(() => gate.validateRelease(validSpec({ routes: [{ method: 'GET', path: '/a', auth: 'jwt', timeoutMs: -1 }] }), idx), (err) => err instanceof SurfaceReleaseError && err.code === 'OUT_OF_RANGE');
  });

  test('5. dependency failure: wraps pattern store error as CATALOG_UNAVAILABLE with cause', () => {
    const gate = new SurfaceReleaseGate();
    const brokenStore = () => {
      throw new Error('ETIMEDOUT querying DynamoDB pattern index');
    };
    assert.throws(
      () => gate.validateRelease(validSpec(), null, { lookupPattern: brokenStore }),
      (err) =>
        err instanceof SurfaceReleaseError &&
        err.code === 'CATALOG_UNAVAILABLE' &&
        err.cause instanceof Error &&
        err.cause.message.includes('ETIMEDOUT')
    );
  });

  test('6. property & eval suite: rejects leaked AWS keys/full scans and lifts eval accuracy 3/12 -> 12/12', () => {
    const gate = new SurfaceReleaseGate();
    const idx = makeIndexer();
    const fakeKey = 'AKIA' + 'IOSFODNN7EXAMPLE';
    for (const badDiff of [
      validSpec({ tables: [{ tableName: 't', partitionKey: 'pk', accessPattern: 'scan' }] }),
      validSpec({ diffCheck: { testsAdded: 1, lintDisabledCount: 0, skippedTests: 0, diffText: `key=${fakeKey}` } }),
    ]) {
      const check = gate.validateRelease(badDiff, idx);
      assert.equal(check.ready, false);
      assert.throws(() => gate.compileDeploymentManifest(badDiff, idx), SurfaceReleaseError);
    }

    const summary = evaluateSurfaceReleaseSuite();
    assert.equal(summary.total, 12);
    assert.equal(summary.naiveMatched, 3);
    assert.equal(summary.guardedMatched, 12);
    assert.equal(summary.falsePositivesAfter, 0);

    const cli = runCli(['release-check', '--eval']);
    assert.equal(cli.exitCode, 0);
    assert.equal(cli.payload.guardedMatched, 12);
  });
});
