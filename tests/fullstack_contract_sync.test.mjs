// SPDX-License-Identifier: MIT
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ContractSyncValidator,
  ContractSyncError,
  evaluateContractSyncSuite,
} from '../src/index.js';

const REACT_SPEC = {
  featureName: 'OrderCheckoutSummary',
  endpoint: '/api/v1/checkout/summary',
  method: 'GET',
  frameBudgetMs: 16.0,
  requiredFields: [
    { name: 'order_id', type: 'string', currency: false },
    { name: 'total_cents', type: 'int', currency: true },
    { name: 'eta_minutes', type: 'int', currency: false },
  ],
};

const BACKEND_SPEC = {
  serviceName: 'checkout-go-svc',
  endpoint: '/api/v1/checkout/summary',
  method: 'GET',
  maxP95Ms: 120,
  fields: [
    { name: 'order_id', goType: 'string', jsonType: 'string', currency: false },
    { name: 'total_cents', goType: 'int64', jsonType: 'int', currency: true },
    { name: 'eta_minutes', goType: 'int32', jsonType: 'int', currency: false },
  ],
};

describe('FullstackContractSync', () => {
  test('1. normal case: validates React/Go contract alignment and emits matching React + Go code', () => {
    const validator = new ContractSyncValidator();
    const res = validator.validateContract(REACT_SPEC, BACKEND_SPEC, {
      renderFrameMs: 9.4,
      backendP95Ms: 42.0,
    });
    assert.equal(res.compatible, true);
    assert.deepEqual(res.mismatches, []);
    assert.equal(res.frameOverBudget, false);

    const artifacts = validator.compileContracts(REACT_SPEC, BACKEND_SPEC);
    assert.ok(artifacts.reactHookTs.includes('useOrderCheckoutSummary'));
    assert.ok(artifacts.goStruct.includes('type OrderCheckoutSummaryResponse struct'));
    assert.ok(artifacts.goStruct.includes('`json:"total_cents"`'));
  });

  test('2. empty input: rejects empty featureName, endpoint, or missing specs', () => {
    const validator = new ContractSyncValidator();
    assert.throws(
      () => validator.validateContract(null, BACKEND_SPEC, { renderFrameMs: 8, backendP95Ms: 20 }),
      (err) => err instanceof ContractSyncError && err.code === 'EMPTY_SPEC'
    );
    assert.throws(
      () =>
        validator.validateContract(
          { ...REACT_SPEC, requiredFields: [] },
          BACKEND_SPEC,
          { renderFrameMs: 8, backendP95Ms: 20 }
        ),
      (err) => err instanceof ContractSyncError && err.code === 'EMPTY_FIELDS'
    );
  });

  test('3. malformed input: rejects float currency fields and negative latency telemetry', () => {
    const validator = new ContractSyncValidator();
    const badBackend = {
      ...BACKEND_SPEC,
      fields: [
        { name: 'order_id', goType: 'string', jsonType: 'string', currency: false },
        { name: 'total_cents', goType: 'float64', jsonType: 'number', currency: true },
        { name: 'eta_minutes', goType: 'int32', jsonType: 'int', currency: false },
      ],
    };
    const res = validator.validateContract(REACT_SPEC, badBackend, { renderFrameMs: 8, backendP95Ms: 20 });
    assert.equal(res.compatible, false);
    assert.ok(res.mismatches.some((m) => m.includes('currency field') && m.includes('total_cents')));

    assert.throws(
      () => validator.validateContract(REACT_SPEC, BACKEND_SPEC, { renderFrameMs: -1, backendP95Ms: 10 }),
      (err) => err instanceof ContractSyncError && err.code === 'INVALID_TELEMETRY'
    );
  });

  test('4. boundary value: enforces exact 16.0ms UI frame budget and 120ms backend p95 SLA', () => {
    const validator = new ContractSyncValidator();
    const atLimit = validator.validateContract(REACT_SPEC, BACKEND_SPEC, {
      renderFrameMs: 16.0,
      backendP95Ms: 120.0,
    });
    assert.equal(atLimit.compatible, true);
    assert.equal(atLimit.frameOverBudget, false);

    const overLimit = validator.validateContract(REACT_SPEC, BACKEND_SPEC, {
      renderFrameMs: 16.1,
      backendP95Ms: 120.1,
    });
    assert.equal(overLimit.compatible, false);
    assert.equal(overLimit.frameOverBudget, true);
    assert.ok(overLimit.mismatches.some((m) => m.includes('frame budget')));
    assert.ok(overLimit.mismatches.some((m) => m.includes('p95 SLA')));
  });

  test('5. dependency failure: propagates schema registry loader failure with coded error', async () => {
    const validator = new ContractSyncValidator();
    await assert.rejects(
      () =>
        validator.validateFromRegistry('checkout', async () => {
          throw new Error('registry HTTP 503');
        }),
      (err) => err instanceof ContractSyncError && err.code === 'REGISTRY_UNAVAILABLE'
    );
  });

  test('6. invariant & 12-case eval: compiled Go/React contracts preserve exact field counts and eval hits 12/12', () => {
    const validator = new ContractSyncValidator();
    const a = validator.compileContracts(REACT_SPEC, BACKEND_SPEC);
    const b = validator.compileContracts(REACT_SPEC, BACKEND_SPEC);
    assert.equal(a.reactHookTs, b.reactHookTs);
    assert.equal(a.goStruct, b.goStruct);
    assert.equal(a.fieldCount, REACT_SPEC.requiredFields.length);

    const evalRes = evaluateContractSyncSuite();
    assert.equal(evalRes.totalCases, 12);
    assert.equal(evalRes.guardedMatched, 12);
    assert.ok(evalRes.guardedMatched > evalRes.baselineMatched);
    assert.equal(evalRes.framesOver16MsGuarded, 0);
  });
});
