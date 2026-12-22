// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Soumya Debnath

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { UIPatternIndexer } from '../src/index.js';
import {
  AdmissionGuardAdapterError,
  DEFAULT_ROUTES_PATH,
  compileRouteContract,
  evaluateUiContractPipeline,
  invokeAdmissionGuardCli,
  loadUiRouteFixtures,
} from '../integrations/k8s-runtime-admission-guard/adapter.mjs';

function makeIndexer() {
  const indexer = new UIPatternIndexer();
  indexer.addPattern({ id: 'pat_pattern_search', title: 'Pattern Search', platform: 'web', category: 'search' });
  indexer.addPattern({ id: 'pat_bookmark_modal', title: 'Bookmark Modal', platform: 'ios', category: 'modal' });
  indexer.addPattern({ id: 'pat_admin_panel', title: 'Admin Panel', platform: 'web', category: 'admin' });
  return indexer;
}

test('normal 6-fixture UI route batch matches admission expectations', () => {
  const routes = loadUiRouteFixtures(DEFAULT_ROUTES_PATH);
  const res = evaluateUiContractPipeline(routes, makeIndexer());
  assert.equal(res.total, 6);
  assert.equal(res.admitted, 2);
  assert.equal(res.rejected, 4);
  assert.equal(res.matched, 6);
  assert.equal(res.mismatched, 0);
});

test('empty fixture path or empty route array throws EMPTY_INPUT', () => {
  assert.throws(
    () => evaluateUiContractPipeline([], makeIndexer()),
    (err) => err instanceof AdmissionGuardAdapterError && err.code === 'EMPTY_INPUT',
  );
  assert.throws(
    () => compileRouteContract(makeIndexer(), { id: '', patternId: 'pat_pattern_search', platform: 'web', contract: {} }),
    (err) => err instanceof AdmissionGuardAdapterError && err.code === 'EMPTY_INPUT',
  );
});

test('malformed route contracts throw MALFORMED_INPUT', () => {
  assert.throws(
    () => compileRouteContract(makeIndexer(), { id: 'r1', patternId: 'pat_pattern_search', platform: 'web' }),
    (err) => err instanceof AdmissionGuardAdapterError && err.code === 'MALFORMED_INPUT',
  );
  assert.throws(
    () => compileRouteContract(makeIndexer(), { id: 'r2', patternId: 'pat_pattern_search', platform: 'web', contract: { endpoint: '/api' } }),
    (err) => err instanceof AdmissionGuardAdapterError && err.code === 'MALFORMED_INPUT',
  );
});

test('missing pattern ID is refused before invoking admission guard', () => {
  assert.throws(
    () => compileRouteContract(makeIndexer(), {
      id: 'missing-pat',
      patternId: 'pat_does_not_exist',
      platform: 'web',
      contract: { endpoint: '/api/x', frontend_fields: {}, backend_fields: {} },
    }),
    (err) => err instanceof AdmissionGuardAdapterError && err.code === 'MISSING_PATTERN',
  );
});

test('public subprocess CLI interface parses JSON and fails cleanly on missing repo or exit 2', () => {
  const okScript = 'console.log(JSON.stringify({allowed:true,risk_score:0,findings:[]}))';
  const ok = invokeAdmissionGuardCli({ endpoint: '/ok' }, { cliCommand: [process.execPath, '-e', okScript] });
  assert.equal(ok.allowed, true);
  assert.equal(ok.risk_score, 0);

  assert.throws(
    () => invokeAdmissionGuardCli({ endpoint: '/bad' }, { guardRepoPath: path.join('/nonexistent-guard-repo-xyz') }),
    (err) => err instanceof AdmissionGuardAdapterError && err.code === 'GUARD_CLI_MISSING',
  );
  assert.throws(
    () => invokeAdmissionGuardCli({ endpoint: '/err' }, { cliCommand: [process.execPath, '-e', 'process.exit(2)'] }),
    (err) => err instanceof AdmissionGuardAdapterError && err.code === 'CLI_ERROR',
  );
});

test('property invariant holds conservation and determinism across repeated runs', () => {
  const routes = loadUiRouteFixtures(DEFAULT_ROUTES_PATH);
  const indexer = makeIndexer();
  const r1 = evaluateUiContractPipeline(routes, indexer);
  const r2 = evaluateUiContractPipeline(routes, indexer);
  assert.equal(r1.admitted + r1.rejected, r1.total);
  assert.equal(r1.matched + r1.mismatched, r1.total);
  assert.deepEqual(r1, r2);
});
