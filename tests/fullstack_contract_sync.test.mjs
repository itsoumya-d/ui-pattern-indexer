// SPDX-License-Identifier: MIT
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ContractSyncValidator,
  ContractSyncError,
  evaluateContractSyncSuite,
} from '../src/index.js';
import { runCli } from '../src/cli.js';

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

  test('7. CLI normal case: validate-contract --eval and valid bundle return exit 0', () => {
    const evalOut = runCli(['validate-contract', '--eval']);
    assert.equal(evalOut.exitCode, 0);
    assert.equal(evalOut.payload.guardedMatched, 12);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upi-cs-ok-'));
    try {
      const okFile = path.join(dir, 'ok.json');
      fs.writeFileSync(okFile, JSON.stringify({ reactSpec: REACT_SPEC, backendSpec: BACKEND_SPEC, perf: { renderFrameMs: 8, backendP95Ms: 40 } }));
      const okRes = runCli(['validate-contract', '--input', okFile]);
      assert.equal(okRes.exitCode, 0);
      assert.equal(okRes.payload.compatible, true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('8. CLI empty input: validate-contract without --input fails with clear error', () => {
    const res = runCli(['validate-contract']);
    assert.equal(res.exitCode, 1);
    assert.match(res.payload.error, /Missing required --input/);
  });

  test('9. CLI malformed input: invalid JSON file fails cleanly with exit 1', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upi-cs-bad-'));
    try {
      const badJson = path.join(dir, 'bad.json');
      fs.writeFileSync(badJson, '{invalid-json');
      const res = runCli(['validate-contract', '--input', badJson]);
      assert.equal(res.exitCode, 1);
      assert.match(res.payload.error, /Invalid JSON/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('10. CLI boundary value: 16.0ms frame passes (exit 0) while 16.1ms returns contract drift (exit 2)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upi-cs-bnd-'));
    try {
      const atFile = path.join(dir, 'at16.json');
      fs.writeFileSync(atFile, JSON.stringify({ reactSpec: REACT_SPEC, backendSpec: BACKEND_SPEC, perf: { renderFrameMs: 16.0, backendP95Ms: 120.0 } }));
      assert.equal(runCli(['validate-contract', '--input', atFile]).exitCode, 0);

      const overFile = path.join(dir, 'over16.json');
      fs.writeFileSync(overFile, JSON.stringify({ reactSpec: REACT_SPEC, backendSpec: BACKEND_SPEC, perf: { renderFrameMs: 16.1, backendP95Ms: 40 } }));
      const overRes = runCli(['validate-contract', '--input', overFile]);
      assert.equal(overRes.exitCode, 2);
      assert.equal(overRes.payload.frameOverBudget, true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('11. CLI dependency failure: missing input file returns explicit not-found error', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upi-cs-miss-'));
    try {
      const missRes = runCli(['validate-contract', '--input', path.join(dir, 'missing.json')]);
      assert.equal(missRes.exitCode, 1);
      assert.match(missRes.payload.error, /Input file not found/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('12. CLI property invariant: validate-contract --eval is idempotent and zero-overrun', () => {
    const first = runCli(['validate-contract', '--eval']);
    const second = runCli(['validate-contract', '--eval']);
    assert.deepEqual(first.payload, second.payload);
    assert.equal(first.payload.framesOver16MsGuarded, 0);
  });
});
