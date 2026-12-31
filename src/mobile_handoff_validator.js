// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Soumya Debnath

const REQUIRED_PLATFORMS = ['ios', 'android'];
const REQUIRED_STATES = ['loading', 'empty', 'error', 'offline', 'success'];
const AUTH_METHODS = new Set(['oauth2', 'passkey', 'jwt_refresh', 'biometric']);
const LOCATION_ACCURACY = new Set(['coarse', 'fine']);

export class MobileHandoffError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'MobileHandoffError';
    this.code = code;
  }
}

export class MobileHandoffValidator {
  constructor({ indexer = null, maxFrameMs = 16, minDynamicTypeScale = 1.3, maxCompactDp = 360, minTabletDp = 768 } = {}) {
    if (!Number.isFinite(maxFrameMs) || maxFrameMs <= 0 || !Number.isFinite(minDynamicTypeScale) || minDynamicTypeScale < 1) {
      throw new MobileHandoffError('INVALID_POLICY', 'Invalid frame budget or dynamic type scale threshold.');
    }
    this.indexer = indexer;
    this.maxFrameMs = maxFrameMs;
    this.minDynamicTypeScale = minDynamicTypeScale;
    this.maxCompactDp = maxCompactDp;
    this.minTabletDp = minTabletDp;
  }

  validate(spec, deps = {}) {
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
      throw new MobileHandoffError('MALFORMED_SPEC', 'Handoff spec must be a non-null object.');
    }
    if (typeof spec.screenId !== 'string' || !spec.screenId.trim()) {
      throw new MobileHandoffError('EMPTY_INPUT', 'screenId must be a non-empty string.');
    }
    if (!Array.isArray(spec.platforms) || spec.platforms.length === 0) {
      throw new MobileHandoffError('EMPTY_INPUT', 'platforms must be a non-empty array.');
    }
    if (!Array.isArray(spec.states) || spec.states.length === 0) {
      throw new MobileHandoffError('EMPTY_INPUT', 'states must be a non-empty array.');
    }
    if (!Number.isFinite(spec.frameTimeMs) || spec.frameTimeMs < 0) {
      throw new MobileHandoffError('MALFORMED_SPEC', 'frameTimeMs must be a finite non-negative number.');
    }
    if (!Number.isFinite(spec.dynamicTypeScale) || spec.dynamicTypeScale <= 0) {
      throw new MobileHandoffError('MALFORMED_SPEC', 'dynamicTypeScale must be a finite positive number.');
    }
    if (!Number.isFinite(spec.minWidthDp) || !Number.isFinite(spec.maxWidthDp) || spec.minWidthDp <= 0 || spec.maxWidthDp < spec.minWidthDp) {
      throw new MobileHandoffError('MALFORMED_SPEC', 'minWidthDp/maxWidthDp must be positive with maxWidthDp >= minWidthDp.');
    }

    const violations = [];
    const platforms = new Set(spec.platforms.map((p) => String(p).toLowerCase().trim()));
    for (const req of REQUIRED_PLATFORMS) {
      if (!platforms.has(req)) violations.push(`missing_platform:${req}`);
    }
    const states = new Set(spec.states.map((s) => String(s).toLowerCase().trim()));
    for (const st of REQUIRED_STATES) {
      if (!states.has(st)) violations.push(`missing_state:${st}`);
    }
    if (spec.frameTimeMs > this.maxFrameMs) {
      violations.push(`frame_budget_exceeded:${spec.frameTimeMs}>${this.maxFrameMs}`);
    }
    if (spec.dynamicTypeScale < this.minDynamicTypeScale) {
      violations.push(`text_scale_too_small:${spec.dynamicTypeScale}<${this.minDynamicTypeScale}`);
    }
    if (spec.minWidthDp > this.maxCompactDp) {
      violations.push(`compact_width_unsupported:${spec.minWidthDp}>${this.maxCompactDp}`);
    }
    if (spec.maxWidthDp < this.minTabletDp) {
      violations.push(`tablet_width_unsupported:${spec.maxWidthDp}<${this.minTabletDp}`);
    }
    if (this.indexer && spec.patternId && !this.indexer.patterns.has(spec.patternId)) {
      violations.push(`unknown_pattern:${spec.patternId}`);
    }

    const caps = spec.capabilities && typeof spec.capabilities === 'object' ? spec.capabilities : {};
    if (caps.auth?.required) {
      if (!AUTH_METHODS.has(caps.auth.method)) violations.push(`invalid_auth_method:${caps.auth.method}`);
      if (caps.auth.tokenStorage !== 'keychain_keystore') violations.push('insecure_token_storage');
      if (typeof caps.auth.unauthRoute !== 'string' || !caps.auth.unauthRoute.trim()) violations.push('missing_unauth_route');
    }
    if (caps.notifications?.enabled) {
      if (caps.notifications.permissionTiming !== 'contextual') violations.push('eager_push_prompt');
      if (typeof caps.notifications.channelId !== 'string' || !caps.notifications.channelId.trim()) violations.push('missing_notification_channel');
      if (typeof caps.notifications.deniedFallback !== 'string' || !caps.notifications.deniedFallback.trim()) violations.push('missing_notification_fallback');
    }
    if (caps.location?.enabled) {
      if (!LOCATION_ACCURACY.has(caps.location.accuracy)) violations.push(`invalid_location_accuracy:${caps.location.accuracy}`);
      if (typeof caps.location.rationaleCopy !== 'string' || !caps.location.rationaleCopy.trim()) violations.push('missing_location_rationale');
      if (typeof caps.location.deniedFallback !== 'string' || !caps.location.deniedFallback.trim()) violations.push('missing_location_fallback');
    }

    if (spec.endpoint && deps.resolveEndpoint) {
      let contract;
      try {
        contract = deps.resolveEndpoint(spec.endpoint);
      } catch (err) {
        throw new MobileHandoffError('ENDPOINT_RESOLVE_FAILED', `Endpoint lookup failed for '${spec.endpoint}': ${err.message}`);
      }
      if (!contract || typeof contract.method !== 'string' || !Array.isArray(contract.fields)) {
        throw new MobileHandoffError('ENDPOINT_RESOLVE_FAILED', `Malformed endpoint contract for '${spec.endpoint}'.`);
      }
    }

    return {
      screenId: spec.screenId.trim(),
      approved: violations.length === 0,
      violations,
    };
  }
}

export function evaluateMobileHandoffSuite() {
  const base = {
    screenId: 'scr-1',
    platforms: ['ios', 'android'],
    minWidthDp: 320,
    maxWidthDp: 1024,
    dynamicTypeScale: 2.0,
    frameTimeMs: 12,
    states: ['loading', 'empty', 'error', 'offline', 'success'],
    capabilities: {
      auth: { required: true, method: 'oauth2', tokenStorage: 'keychain_keystore', unauthRoute: '/auth' },
      notifications: { enabled: true, permissionTiming: 'contextual', channelId: 'main', deniedFallback: 'banner' },
      location: { enabled: true, accuracy: 'coarse', rationaleCopy: 'Nearby lookup', deniedFallback: 'manual' },
    },
  };
  const cases = [
    { expect: true, spec: base },
    { expect: true, spec: { ...base, frameTimeMs: 16, dynamicTypeScale: 1.3, minWidthDp: 360, maxWidthDp: 768 } },
    { expect: false, spec: { ...base, platforms: ['ios'] } },
    { expect: false, spec: { ...base, states: ['loading', 'success'] } },
    { expect: false, spec: { ...base, frameTimeMs: 22 } },
    { expect: false, spec: { ...base, dynamicTypeScale: 1.0 } },
    { expect: false, spec: { ...base, minWidthDp: 400 } },
    { expect: false, spec: { ...base, maxWidthDp: 600 } },
    { expect: false, spec: { ...base, capabilities: { auth: { required: true, method: 'oauth2', tokenStorage: 'plain_storage', unauthRoute: '/auth' } } } },
    { expect: false, spec: { ...base, capabilities: { auth: { required: true, method: 'basic', tokenStorage: 'keychain_keystore', unauthRoute: '/auth' } } } },
    { expect: false, spec: { ...base, capabilities: { notifications: { enabled: true, permissionTiming: 'on_launch', channelId: 'c', deniedFallback: 'b' } } } },
    { expect: false, spec: { ...base, capabilities: { location: { enabled: true, accuracy: 'fine', rationaleCopy: '', deniedFallback: '' } } } },
  ];
  const validator = new MobileHandoffValidator();
  let baselinePassed = 0;
  let guardedPassed = 0;
  for (const c of cases) {
    const naiveOk = c.spec.platforms.length > 0 && c.spec.states.length > 0;
    if (naiveOk === c.expect) baselinePassed++;
    if (validator.validate(c.spec).approved === c.expect) guardedPassed++;
  }
  return { totalCases: cases.length, baselinePassed, guardedPassed, gatedAccuracy: guardedPassed / cases.length };
}
