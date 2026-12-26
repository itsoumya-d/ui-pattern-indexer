// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Soumya Debnath

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  ResponsiveA11yContract,
  ResponsiveContractError,
  evaluateResponsiveContractSuite,
} from '../src/index.js';

function makeSpec(overrides = {}) {
  return {
    componentId: 'part-inspector',
    breakpoints: [
      { name: 'mobile', viewportPx: 360, contentPx: 360 },
      { name: 'tablet', viewportPx: 768, contentPx: 700 },
      { name: 'desktop', viewportPx: 1280, contentPx: 1180 },
    ],
    apiStates: { loading: true, empty: true, error: true, success: true },
    label: 'Open part details',
    semanticRole: 'button',
    touchTargetPx: 48,
    renderTimeMs: 10.2,
    foregroundHex: '#111111',
    backgroundHex: '#ffffff',
    ...overrides,
  };
}

describe('ResponsiveA11yContract', () => {
  const contract = new ResponsiveA11yContract();

  it('normal case: accessible responsive component passes with API contract fields bound', () => {
    const res = contract.validate(
      makeSpec({ apiEndpoint: '/api/parts', boundFields: ['id', 'status'] }),
      { fetchApiContract: () => ({ fields: ['id', 'status'] }) },
    );
    assert.equal(res.passed, true);
    assert.deepEqual(res.violations, []);
    assert.ok(res.contrastRatio > 18);
  });

  it('empty input: rejects blank componentId and empty breakpoints array', () => {
    assert.throws(() => contract.validate(makeSpec({ componentId: '   ' })), ResponsiveContractError);
    assert.throws(() => contract.validate(makeSpec({ breakpoints: [] })), ResponsiveContractError);
  });

  it('malformed input: rejects invalid hex color, negative render time, and bad policy', () => {
    assert.throws(() => contract.validate(makeSpec({ foregroundHex: 'red' })), ResponsiveContractError);
    assert.throws(() => contract.validate(makeSpec({ renderTimeMs: -1 })), ResponsiveContractError);
    assert.throws(() => new ResponsiveA11yContract({ maxFrameMs: 0 }), ResponsiveContractError);
  });

  it('boundary values: exact 16ms frame budget, 44px target, and 4.5:1 contrast flip accurately', () => {
    const atEdge = contract.validate(makeSpec({ renderTimeMs: 16, touchTargetPx: 44, foregroundHex: '#767676' }));
    assert.equal(atEdge.passed, true);
    const overEdge = contract.validate(makeSpec({ renderTimeMs: 16.1, touchTargetPx: 43.9, foregroundHex: '#777777' }));
    assert.equal(overEdge.passed, false);
    assert.ok(overEdge.violations.some((v) => v.startsWith('frame_budget_exceeded')));
    assert.ok(overEdge.violations.some((v) => v.startsWith('touch_target_small')));
    assert.ok(overEdge.violations.some((v) => v.startsWith('low_contrast')));
  });

  it('dependency failure: failing or malformed API contract loader raises API_CONTRACT_FAILED', () => {
    assert.throws(
      () =>
        contract.validate(makeSpec({ apiEndpoint: '/api/orders' }), {
          fetchApiContract: () => {
            throw new Error('upstream timeout');
          },
        }),
      (err) => err instanceof ResponsiveContractError && err.code === 'API_CONTRACT_FAILED' && /timeout/i.test(err.message),
    );
    assert.throws(
      () => contract.validate(makeSpec({ apiEndpoint: '/api/orders' }), { fetchApiContract: () => ({ ok: true }) }),
      (err) => err instanceof ResponsiveContractError && err.code === 'API_CONTRACT_FAILED',
    );
  });

  it('invariant: passed strictly equals zero violations across valid and failing specs', () => {
    for (const spec of [makeSpec(), makeSpec({ semanticRole: '' }), makeSpec({ label: '', apiStates: {} })]) {
      const res = contract.validate(spec);
      assert.equal(res.passed, res.violations.length === 0);
    }
  });

  it('fixed 12-case eval suite improves accuracy from baseline to 12/12', () => {
    const summary = evaluateResponsiveContractSuite();
    assert.equal(summary.totalCases, 12);
    assert.ok(summary.baselinePassed < summary.contractPassed);
    assert.equal(summary.contractPassed, 12);
  });
});
