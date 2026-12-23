// SPDX-License-Identifier: MIT
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  UIPatternIndexer,
  AiContributionReviewGate,
  AiContributionError,
  DEFAULT_MAX_CHANGED_LINES,
  evaluateAiContributionSuite,
} from '../src/index.js';

function makeIndexer() {
  const idx = new UIPatternIndexer();
  idx.addPattern({ id: 'pat-grid-web', title: 'Data Grid', platform: 'web', category: 'table' });
  idx.addPattern({ id: 'pat-form-web', title: 'Order Form', platform: 'web', category: 'form' });
  return idx;
}

function validContribution(overrides = {}) {
  return {
    changeId: 'chg-402',
    aiAssisted: true,
    reviewerAcknowledged: true,
    changedLines: 120,
    files: ['src/OrdersController.cs', 'wwwroot/js/order-grid.js'],
    patternIds: ['pat-grid-web'],
    diffText: [
      '+ const totalCents = unitPriceCents * quantity;',
      '+ using var cmd = new SqlCommand("SELECT id FROM orders WHERE id = @id", conn);',
    ].join('\n'),
    testsAdded: 3,
    testsPassed: true,
    ...overrides,
  };
}

describe('AiContributionReviewGate', () => {
  test('1. normal case: approves reviewed, parameterized, tested AI-assisted change', () => {
    const gate = new AiContributionReviewGate();
    const res = gate.reviewContribution(validContribution(), makeIndexer());
    assert.equal(res.approved, true);
    assert.deepEqual(res.blockers, []);
    assert.equal(res.findings.length, 0);
    assert.equal(res.checkedFiles, 2);
  });

  test('2. empty input: throws EMPTY_INPUT for missing payload, blank changeId, or empty files', () => {
    const gate = new AiContributionReviewGate();
    const idx = makeIndexer();
    for (const bad of [null, undefined, validContribution({ changeId: '   ' }), validContribution({ files: [] })]) {
      assert.throws(
        () => gate.reviewContribution(bad, idx),
        (err) => err instanceof AiContributionError && err.code === 'EMPTY_INPUT',
      );
    }
  });

  test('3. malformed input: throws MALFORMED_INPUT for bad types or non-integer counts', () => {
    const gate = new AiContributionReviewGate();
    const idx = makeIndexer();
    for (const bad of [
      validContribution({ files: [''] }),
      validContribution({ changedLines: -1 }),
      validContribution({ testsAdded: 1.5 }),
      validContribution({ diffText: 42 }),
      validContribution({ maxChangedLines: 0 }),
    ]) {
      assert.throws(
        () => gate.reviewContribution(bad, idx),
        (err) => err instanceof AiContributionError && err.code === 'MALFORMED_INPUT',
      );
    }
  });

  test('4. boundary value: allows exactly 400 changed lines and blocks 401', () => {
    const gate = new AiContributionReviewGate();
    const idx = makeIndexer();
    const atLimit = gate.reviewContribution(validContribution({ changedLines: DEFAULT_MAX_CHANGED_LINES }), idx);
    assert.equal(atLimit.approved, true);
    const overLimit = gate.reviewContribution(validContribution({ changedLines: DEFAULT_MAX_CHANGED_LINES + 1 }), idx);
    assert.equal(overLimit.approved, false);
    assert.ok(overLimit.blockers.some((b) => b.includes('DIFF_TOO_LARGE')));
  });

  test('5. dependency failure: wraps static checker or catalog failure with cause', () => {
    const gate = new AiContributionReviewGate();
    assert.throws(
      () => gate.reviewContribution(validContribution(), makeIndexer(), { runStaticCheck: () => { throw new Error('ETIMEDOUT running analyzer'); } }),
      (err) => err instanceof AiContributionError && err.code === 'CHECK_RUNNER_FAILED' && err.cause?.message.includes('ETIMEDOUT'),
    );
    assert.throws(
      () => gate.reviewContribution(validContribution(), null, { lookupPattern: () => { throw new Error('catalog offline'); } }),
      (err) => err instanceof AiContributionError && err.code === 'CATALOG_UNAVAILABLE' && err.cause?.message.includes('catalog offline'),
    );
    assert.throws(
      () => gate.reviewContribution(validContribution(), makeIndexer(), { runStaticCheck: () => 'bad-return-shape' }),
      (err) => err instanceof AiContributionError && err.code === 'CHECK_RUNNER_FAILED',
    );
  });

  test('6. property: unsafe SQL, DOM XSS, secrets, skipped tests, and missing ownership always block', () => {
    const gate = new AiContributionReviewGate();
    const idx = makeIndexer();
    const badSamples = [
      validContribution({ diffText: '+ var sql = "SELECT * FROM users WHERE name = " + name;' }),
      validContribution({ diffText: '+ el.innerHTML = response.html;' }),
      validContribution({ diffText: '+ const conn = "Server=db;Password=supersecret123;";' }),
      validContribution({ diffText: '+ it.skip("handles edge case", () => {});' }),
      validContribution({ diffText: '+ // eslint-disable-next-line no-eval' }),
      validContribution({ reviewerAcknowledged: false }),
      validContribution({ patternIds: ['pat-does-not-exist'] }),
    ];
    for (const sample of badSamples) {
      const res = gate.reviewContribution(sample, idx);
      assert.equal(res.approved, false, `expected block for: ${sample.diffText}`);
      assert.ok(res.blockers.length >= 1);
    }
  });

  test('7. eval suite: compares testsPassed baseline against full review gate', () => {
    const suite = evaluateAiContributionSuite();
    assert.equal(suite.totalCases, 12);
    assert.equal(suite.baselinePassed, 4);
    assert.equal(suite.gatedPassed, 12);
    assert.equal(suite.gatedAccuracy, 1);
  });
});
