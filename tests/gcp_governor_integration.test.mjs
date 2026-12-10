// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Soumya Debnath

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { UIPatternIndexer } from '../src/index.js';
import {
  DEFAULT_JOURNEYS_PATH,
  DEFAULT_SG_RULES_PATH,
  GovernorAdapterError,
  compilePaymentPostings,
  evaluateFixturePipeline,
  invokeGovernorCli,
  loadGovernorRules,
  measureLedgerConservation,
  reconcilePaymentBatch,
} from '../integrations/gcp-workspace-identity-governor/adapter.mjs';

function makeIndexer() {
  const indexer = new UIPatternIndexer();
  indexer.addPattern({ id: 'pat_mobile_checkout', title: 'Checkout', platform: 'android', category: 'payments' });
  indexer.addPattern({ id: 'pat_fx_quote', title: 'FX Quote', platform: 'android', category: 'fx' });
  indexer.addPattern({ id: 'pat_payout_summary', title: 'Disbursement', platform: 'ios', category: 'disbursement' });
  return indexer;
}

test('indexes mobile payment UI patterns and settles balanced fixture batch', () => {
  const journeys = JSON.parse(fs.readFileSync(DEFAULT_JOURNEYS_PATH, 'utf8'));
  const rules = loadGovernorRules(DEFAULT_SG_RULES_PATH);
  const res = evaluateFixturePipeline(journeys, makeIndexer(), rules);
  assert.equal(res.totalFixtures, 6);
  assert.equal(res.appliedCount, 3);
  assert.equal(res.replayedCount, 1);
  assert.equal(res.rejectedCount, 2);
  assert.equal(res.netSum, 0);
  assert.equal(res.matchedExpectations, true);
});

test('duplicate idempotency replay has single effect and conflicting payload fails', () => {
  const base = { idempotencyKey: 'k-101', debitAccount: 'wallet', creditAccount: 'escrow', amountMinor: 5000, currency: 'SGD' };
  const ok = reconcilePaymentBatch([base, { ...base }]);
  assert.equal(ok.appliedCount, 1);
  assert.equal(ok.replayedCount, 1);
  assert.equal(ok.netSum, 0);
  assert.throws(
    () => reconcilePaymentBatch([base, { ...base, amountMinor: 5001 }]),
    (err) => err instanceof GovernorAdapterError && err.code === 'MALFORMED_INPUT',
  );
});

test('rejects malformed float minor unit or identical debit and credit accounts', () => {
  const indexer = makeIndexer();
  const rules = loadGovernorRules(DEFAULT_SG_RULES_PATH);
  const badFloat = compilePaymentPostings(indexer, [
    { id: 'j1', patternId: 'pat_mobile_checkout', platform: 'android', idempotencyKey: 'k1', debitAccount: 'a', creditAccount: 'b', amountMinor: 10.5, currency: 'SGD' },
    { id: 'j2', patternId: 'pat_mobile_checkout', platform: 'android', idempotencyKey: 'k2', debitAccount: 'same', creditAccount: 'same', amountMinor: 100, currency: 'SGD' },
    { id: 'j3', patternId: 'pat_mobile_checkout', platform: 'android', idempotencyKey: 'k3', debitAccount: 'a', creditAccount: 'b', amountMinor: 0, currency: 'SGD' },
  ], rules);
  assert.equal(badFloat.postings.length, 0);
  assert.equal(badFloat.rejected.length, 3);
  assert.ok(badFloat.rejected.every((r) => r.code === 'MALFORMED_INPUT'));
});

test('rejects cross-border transfer lacking comparable PDPA safeguards or 72h reporting', () => {
  const indexer = makeIndexer();
  const rules = loadGovernorRules(DEFAULT_SG_RULES_PATH);
  const out = compilePaymentPostings(indexer, [
    { id: 'bad-xfer', patternId: 'pat_fx_quote', platform: 'android', idempotencyKey: 'k-x', debitAccount: 'a', creditAccount: 'b', amountMinor: 2500, currency: 'USD', crossBorderTransfer: true, comparableSafeguards: false },
    { id: 'bad-breach', patternId: 'pat_fx_quote', platform: 'android', idempotencyKey: 'k-b', debitAccount: 'a', creditAccount: 'b', amountMinor: 2500, currency: 'USD', crossBorderTransfer: true, comparableSafeguards: true, reportingHours: 96 },
  ], rules);
  assert.equal(out.rejected.length, 2);
  assert.equal(out.rejected[0].code, 'PDPA_VIOLATION');
  assert.match(out.rejected[0].error, /pdpc\.gov\.sg/);
  assert.equal(out.rejected[1].code, 'PDPA_VIOLATION');
  assert.match(out.rejected[1].error, /72h/);
});

test('property invariant sums to zero across 100 randomized operations', () => {
  const bench = measureLedgerConservation(100, 42);
  assert.equal(bench.appliedCount, 100);
  assert.equal(bench.replayedCount, 100);
  assert.equal(bench.netSum, 0);
  assert.ok(bench.naiveFloatDrift > 0);
});

test('public subprocess interface executes CLI contract and fails cleanly on bad executable', () => {
  const script = 'const fs=require("fs");const d=JSON.parse(fs.readFileSync(0,"utf8"));console.log(JSON.stringify({appliedCount:d.postings.length,replayedCount:0,netSum:0,balances:{}}));';
  const res = invokeGovernorCli(
    [{ idempotencyKey: 'cli-1', debitAccount: 'a', creditAccount: 'b', amountMinor: 100, currency: 'SGD' }],
    { cliCommand: [process.execPath, '-e', script] },
  );
  assert.equal(res.appliedCount, 1);
  assert.equal(res.netSum, 0);
  assert.throws(
    () => invokeGovernorCli([], { cliCommand: [process.execPath, '-e', 'process.exit(2)'] }),
    (err) => err instanceof GovernorAdapterError && err.code === 'CLI_ERROR',
  );
});

test('example script exits zero and outputs measured ledger metrics', () => {
  const stdout = execFileSync(process.execPath, ['integrations/gcp-workspace-identity-governor/example.mjs'], { encoding: 'utf8' });
  const parsed = JSON.parse(stdout);
  assert.equal(parsed.before.fixturesBridged, 0);
  assert.equal(parsed.after.appliedCount, 3);
  assert.equal(parsed.after.replayedCount, 1);
  assert.equal(parsed.after.rejectedCount, 2);
  assert.equal(parsed.after.benchmarkApplied, 100);
  assert.equal(parsed.after.benchmarkReplayed, 100);
  assert.equal(parsed.after.benchmarkNetSum, 0);
});
