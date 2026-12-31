// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Soumya Debnath

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  UIPatternIndexer,
  MobileHandoffValidator,
  MobileHandoffError,
  evaluateMobileHandoffSuite,
} from '../src/index.js';

function makeIndexer() {
  const idx = new UIPatternIndexer();
  idx.addPattern({ id: 'pat-home', title: 'Home Feed', platform: 'ios', category: 'feed' });
  idx.addPattern({ id: 'pat-auth', title: 'Sign In', platform: 'android', category: 'auth' });
  return idx;
}

function validSpec(overrides = {}) {
  return {
    screenId: 'scr-home',
    patternId: 'pat-home',
    platforms: ['ios', 'android'],
    minWidthDp: 320,
    maxWidthDp: 1024,
    dynamicTypeScale: 2.0,
    frameTimeMs: 12.5,
    states: ['loading', 'empty', 'error', 'offline', 'success'],
    endpoint: '/v1/feed',
    capabilities: {
      auth: { required: true, method: 'jwt_refresh', tokenStorage: 'keychain_keystore', unauthRoute: '/sign-in' },
      notifications: { enabled: true, permissionTiming: 'contextual', channelId: 'alerts', deniedFallback: 'in_app_banner' },
      location: { enabled: true, accuracy: 'coarse', rationaleCopy: 'Show nearby stores', deniedFallback: 'manual_city' },
    },
    ...overrides,
  };
}

test('normal case approves complete iOS and Android handoff contract', () => {
  const v = new MobileHandoffValidator({ indexer: makeIndexer() });
  const res = v.validate(validSpec(), {
    resolveEndpoint: (ep) => (ep === '/v1/feed' ? { method: 'GET', status: 200, fields: ['items'] } : null),
  });
  assert.equal(res.approved, true);
  assert.deepEqual(res.violations, []);
  assert.equal(res.screenId, 'scr-home');
});

test('empty inputs throw typed MobileHandoffError', () => {
  const v = new MobileHandoffValidator();
  assert.throws(() => v.validate(validSpec({ screenId: '  ' })), (e) => e instanceof MobileHandoffError && e.code === 'EMPTY_INPUT');
  assert.throws(() => v.validate(validSpec({ platforms: [] })), (e) => e instanceof MobileHandoffError && e.code === 'EMPTY_INPUT');
  assert.throws(() => v.validate(validSpec({ states: [] })), (e) => e instanceof MobileHandoffError && e.code === 'EMPTY_INPUT');
});

test('malformed specs and insecure auth storage fail explicitly', () => {
  const v = new MobileHandoffValidator();
  assert.throws(() => v.validate(null), (e) => e instanceof MobileHandoffError && e.code === 'MALFORMED_SPEC');
  assert.throws(() => v.validate(validSpec({ frameTimeMs: -1 })), (e) => e instanceof MobileHandoffError && e.code === 'MALFORMED_SPEC');
  assert.throws(() => v.validate(validSpec({ minWidthDp: 800, maxWidthDp: 360 })), (e) => e instanceof MobileHandoffError && e.code === 'MALFORMED_SPEC');

  const insecure = v.validate(validSpec({
    capabilities: { auth: { required: true, method: 'jwt_refresh', tokenStorage: 'plain_storage', unauthRoute: '/login' } },
  }));
  assert.equal(insecure.approved, false);
  assert.ok(insecure.violations.includes('insecure_token_storage'));
});

test('boundary values enforce 16ms frame budget, 1.3x text scaling, and 360dp compact width', () => {
  const v = new MobileHandoffValidator();
  assert.equal(v.validate(validSpec({ frameTimeMs: 16, dynamicTypeScale: 1.3, minWidthDp: 360, maxWidthDp: 768 })).approved, true);
  assert.ok(v.validate(validSpec({ frameTimeMs: 16.01 })).violations.some((x) => x.startsWith('frame_budget_exceeded')));
  assert.ok(v.validate(validSpec({ dynamicTypeScale: 1.29 })).violations.some((x) => x.startsWith('text_scale_too_small')));
  assert.ok(v.validate(validSpec({ minWidthDp: 361 })).violations.some((x) => x.startsWith('compact_width_unsupported')));
  assert.ok(v.validate(validSpec({ maxWidthDp: 767 })).violations.some((x) => x.startsWith('tablet_width_unsupported')));
});

test('endpoint dependency failure and missing pattern fail closed', () => {
  const v = new MobileHandoffValidator({ indexer: makeIndexer() });
  assert.throws(
    () => v.validate(validSpec(), { resolveEndpoint: () => { throw new Error('gateway timeout'); } }),
    (e) => e instanceof MobileHandoffError && e.code === 'ENDPOINT_RESOLVE_FAILED',
  );
  assert.throws(
    () => v.validate(validSpec(), { resolveEndpoint: () => ({ method: 'GET' }) }),
    (e) => e instanceof MobileHandoffError && e.code === 'ENDPOINT_RESOLVE_FAILED',
  );
  const missingPat = v.validate(validSpec({ patternId: 'pat-does-not-exist' }));
  assert.equal(missingPat.approved, false);
  assert.ok(missingPat.violations.includes('unknown_pattern:pat-does-not-exist'));
});

test('property invariant: valid spec degraded by any single fault is never approved', () => {
  const v = new MobileHandoffValidator({ indexer: makeIndexer() });
  const mutations = [
    { platforms: ['ios'] },
    { states: ['loading', 'success'] },
    { frameTimeMs: 24 },
    { dynamicTypeScale: 1.0 },
    { patternId: 'pat-missing' },
    { capabilities: { auth: { required: true, method: 'password_only', tokenStorage: 'keychain_keystore', unauthRoute: '/s' } } },
    { capabilities: { notifications: { enabled: true, permissionTiming: 'on_launch', channelId: '', deniedFallback: '' } } },
    { capabilities: { location: { enabled: true, accuracy: 'exact', rationaleCopy: '', deniedFallback: '' } } },
  ];
  for (const m of mutations) {
    const out = v.validate(validSpec(m));
    assert.equal(out.approved, false);
    assert.ok(out.violations.length >= 1);
  }
  const suite = evaluateMobileHandoffSuite();
  assert.equal(suite.totalCases, 12);
  assert.equal(suite.baselinePassed, 2);
  assert.equal(suite.guardedPassed, 12);
});
