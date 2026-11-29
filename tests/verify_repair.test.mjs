// SPDX-License-Identifier: MIT
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  OutputVerifier,
  OutputRepairLoop,
  verifyOutput,
  repairOutput,
} from '../src/index.js';

describe('Verify and Repair Loop for ui-pattern-indexer', () => {
  test('test_verify_passes_valid_output: high-quality indexed search result scores 100/100 and passes', () => {
    const validOutput = {
      total: 2,
      tookMs: 4,
      items: [
        {
          id: 'p-101',
          title: 'Paywall with Apple Pay',
          platform: 'ios',
          category: 'paywall',
          components: ['button', 'sheet'],
          tags: ['dark-mode'],
          metadata: { version: '2.0' },
        },
        {
          id: 'p-102',
          title: 'Material 3 Drawer',
          platform: 'android',
          category: 'navigation',
          components: ['drawer'],
          tags: ['m3'],
          metadata: {},
        },
      ],
      facets: {
        platforms: { ios: 1, android: 1 },
        categories: { paywall: 1, navigation: 1 },
        components: { button: 1, sheet: 1, drawer: 1 },
        tags: { 'dark-mode': 1, m3: 1 },
      },
    };

    const verifier = new OutputVerifier();
    const result = verifier.verify(validOutput);

    assert.equal(result.score, 100);
    assert.equal(result.passed, true);
    assert.equal(result.nonMechanicalIssues.length, 0);
    assert.equal(result.checkResults.schema_integrity.passed, true);
    assert.equal(result.checkResults.item_validity.passed, true);
    assert.equal(result.checkResults.facet_consistency.passed, true);
    assert.equal(result.checkResults.numeric_bounds.passed, true);
  });

  test('test_verify_flags_sub_threshold_broken_fixture: output with missing facets and unnormalized platforms scores below 80', () => {
    const brokenFixture = {
      total: 2,
      tookMs: -5, // invalid negative number
      items: [
        {
          id: 'b-1',
          title: 'Unnormalized Platform Screen',
          platform: 'IOS', // uppercase
          category: 'onboarding',
          components: 'carousel', // not an array
          tags: null, // not an array
        },
        {
          id: 'b-2',
          title: 'Android Bottom Navigation',
          platform: ' Android ', // whitespace
          category: 'navigation',
          components: ['nav-bar'],
          tags: ['tabs'],
        },
      ],
      facets: null, // missing completely
    };

    const verifier = new OutputVerifier();
    const result = verifier.verify(brokenFixture);

    assert.ok(result.score < 80, `Expected score < 80, got ${result.score}`);
    assert.equal(result.passed, false);
    assert.equal(result.checkResults.facet_consistency.passed, false);
    assert.equal(result.checkResults.numeric_bounds.passed, false);
  });

  test('test_repair_fixes_mechanical_faults_and_passes: broken fixture with uppercase platforms, missing facets, and negative tookMs repairs to >= 80 in round 1', () => {
    const brokenFixture = {
      total: -1,
      tookMs: -12,
      items: [
        {
          id: 'b-101',
          title: 'Biometric Login Screen',
          platform: '  IOS  ',
          category: 'AUTH',
          components: ['FACE-ID', 'PIN-PAD', 'face-id'], // duplicates and uppercase
          tags: ['Security'],
        },
        {
          id: 'b-102',
          title: 'Subscription Paywall Modal',
          platform: 'GOOGLE',
          category: 'paywall',
          components: null,
          tags: null,
        },
      ],
      facets: {},
    };

    const repairLoop = new OutputRepairLoop();
    const result = repairLoop.repair(brokenFixture);

    assert.equal(result.passed, true);
    assert.ok(result.score >= 80, `Expected score >= 80, got ${result.score}`);
    assert.equal(result.output.tookMs, 0);
    assert.equal(result.output.total, 2);
    assert.equal(result.output.items[0].platform, 'ios');
    assert.equal(result.output.items[1].platform, 'android');
    assert.deepEqual(result.output.items[0].components, ['face-id', 'pin-pad']);
    assert.ok(result.output.facets.platforms.ios === 1);
    assert.ok(result.output.facets.platforms.android === 1);
    assert.equal(result.reportedIssues.length, 0);
  });

  test('test_repair_reports_non_mechanical_faults_without_guessing: missing item ID and title are reported in reportedIssues and left untouched', () => {
    const corruptedFixture = {
      total: 1,
      tookMs: 5,
      items: [
        {
          id: '', // missing ID - non-mechanical fault!
          title: '', // missing title - non-mechanical fault!
          platform: 'ios',
          category: 'general',
          components: ['button'],
          tags: [],
        },
      ],
      facets: {
        platforms: { ios: 1 },
        categories: { general: 1 },
        components: { button: 1 },
        tags: {},
      },
    };

    const repairLoop = new OutputRepairLoop();
    const result = repairLoop.repair(corruptedFixture);

    // Non-mechanical issues must be reported, never guessed or fabricated
    assert.ok(result.reportedIssues.length >= 2);
    assert.ok(result.reportedIssues.some(msg => msg.includes('missing required string "id"')));
    assert.ok(result.reportedIssues.some(msg => msg.includes('missing required string "title"')));
    // The ID and title must NOT be guessed
    assert.equal(result.output.items[0].id, '');
    assert.equal(result.output.items[0].title, '');
  });

  test('test_repair_bounds_at_max_rounds: halts at max rounds with immutable audit history', () => {
    const hopelesslyCorrupted = {
      total: 10,
      tookMs: -1,
      items: [
        {
          id: null,
          title: null,
          platform: 'nonexistent-os-xyz',
        },
      ],
      facets: null,
    };

    const repairLoop = new OutputRepairLoop(null, { maxRounds: 3 });
    const result = repairLoop.repair(hopelesslyCorrupted);

    assert.ok(result.rounds <= 3);
    assert.ok(result.ledger.length > 0);
    assert.ok(result.reportedIssues.length > 0);
  });

  test('test_repair_generates_valid_jsonl_ledger: every iteration produces valid JSONL entries', () => {
    const fixture = {
      total: 0,
      tookMs: -5,
      items: [
        { id: 'item-1', title: 'Test Screen', platform: 'WEB' },
      ],
      facets: null,
    };

    const { ledger } = repairOutput(fixture);

    assert.ok(ledger.length >= 1);
    for (const line of ledger) {
      assert.doesNotThrow(() => JSON.parse(line));
      const entry = JSON.parse(line);
      assert.ok('round' in entry);
      assert.ok('timestamp' in entry);
      assert.ok('passed' in entry);
      assert.ok(Array.isArray(entry.fixesApplied));
    }
  });
});
