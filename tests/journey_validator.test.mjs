// SPDX-License-Identifier: MIT
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { UIPatternIndexer, UIPatternError, MobileJourneyValidator } from '../src/index.js';

describe('MobileJourneyValidator tests', () => {
  const setupCatalog = () => {
    const indexer = new UIPatternIndexer();
    indexer.addPatterns([
      { id: 'pat_search', title: 'Search & Flight Discovery', platform: 'ios', category: 'booking', components: ['input-field', 'list-view'] },
      { id: 'pat_select', title: 'Seat & Flight Selection', platform: 'ios', category: 'booking', components: ['grid', 'card'] },
      { id: 'pat_confirm', title: 'Confirmation & Boarding Pass', platform: 'ios', category: 'booking', components: ['qr-code', 'card'] },
    ]);
    return indexer;
  };

  test('journey validator normal customer flow validates reachable states and compiles BFF contract', () => {
    const catalog = setupCatalog();
    const validator = new MobileJourneyValidator(catalog);

    const journey = {
      id: 'flight_booking_flow',
      platform: 'ios',
      initialStep: 'step_search',
      steps: [
        {
          id: 'step_search',
          patternId: 'pat_search',
          screenType: 'screen',
          transitions: [{ action: 'select_flight', target: 'step_select', backstack: true }],
        },
        {
          id: 'step_select',
          patternId: 'pat_select',
          screenType: 'screen',
          transitions: [{ action: 'confirm_booking', target: 'step_confirm', backstack: true }],
        },
        {
          id: 'step_confirm',
          patternId: 'pat_confirm',
          screenType: 'modal',
          transitions: [{ action: 'dismiss', target: '__TERMINAL__', backstack: false }],
        },
      ],
    };

    const report = validator.validateJourney(journey);
    assert.equal(report.valid, true);
    assert.equal(report.journeyId, 'flight_booking_flow');
    assert.equal(report.stepCount, 3);
    assert.equal(report.terminalCount, 1);
    assert.deepEqual(report.reachableSteps, ['step_search', 'step_select', 'step_confirm']);

    const contract = validator.compileBffContract(journey);
    assert.equal(contract.contractVersion, '1.0.0');
    assert.equal(contract.initialRoute, 'step_search');
    assert.equal(contract.routes['step_search'].transitions[0].target, 'step_select');
    assert.equal(contract.routes['step_search'].transitions[0].preservesBackstack, true);
  });

  test('journey validator empty journey definition or empty steps throws INVALID_JOURNEY error', () => {
    const validator = new MobileJourneyValidator();

    assert.throws(
      () => validator.validateJourney(null),
      (err) => {
        assert.ok(err instanceof UIPatternError);
        assert.equal(err.code, 'INVALID_JOURNEY');
        return true;
      }
    );

    assert.throws(
      () => validator.validateJourney({ id: 'j1', initialStep: 's1', steps: [] }),
      (err) => {
        assert.ok(err instanceof UIPatternError);
        assert.equal(err.code, 'EMPTY_JOURNEY_STEPS');
        return true;
      }
    );
  });

  test('journey validator malformed step without target throws MALFORMED_TRANSITION error', () => {
    const validator = new MobileJourneyValidator(null, { strictPatternResolution: false });

    const malformed = {
      id: 'broken_flow',
      initialStep: 'step_1',
      steps: [
        {
          id: 'step_1',
          transitions: [{ action: 'go' /* target missing */ }],
        },
      ],
    };

    assert.throws(
      () => validator.validateJourney(malformed),
      (err) => {
        assert.ok(err instanceof UIPatternError);
        assert.equal(err.code, 'MALFORMED_TRANSITION');
        return true;
      }
    );
  });

  test('journey validator boundary cycle with no terminal state throws CYCLE_WITHOUT_TERMINAL error', () => {
    const validator = new MobileJourneyValidator(null, { strictPatternResolution: false });

    const infiniteLoop = {
      id: 'loop_journey',
      initialStep: 'node_a',
      steps: [
        { id: 'node_a', transitions: [{ action: 'to_b', target: 'node_b' }] },
        { id: 'node_b', transitions: [{ action: 'to_a', target: 'node_a' }] },
      ],
    };

    assert.throws(
      () => validator.validateJourney(infiniteLoop),
      (err) => {
        assert.ok(err instanceof UIPatternError);
        assert.equal(err.code, 'CYCLE_WITHOUT_TERMINAL');
        return true;
      }
    );
  });

  test('journey validator failing dependency with missing pattern reference throws PATTERN_NOT_FOUND error', () => {
    const catalog = setupCatalog();
    const validator = new MobileJourneyValidator(catalog, { strictPatternResolution: true });

    const unmappedJourney = {
      id: 'unmapped_journey',
      initialStep: 's1',
      steps: [
        { id: 's1', patternId: 'non_existent_pattern', transitions: [{ action: 'finish', target: '__TERMINAL__' }] },
      ],
    };

    assert.throws(
      () => validator.validateJourney(unmappedJourney),
      (err) => {
        assert.ok(err instanceof UIPatternError);
        assert.equal(err.code, 'PATTERN_NOT_FOUND');
        return true;
      }
    );
  });

  test('journey validator unreachable disconnected step throws UNREACHABLE_STEP error', () => {
    const validator = new MobileJourneyValidator(null, { strictPatternResolution: false });

    const disconnected = {
      id: 'disconnected_journey',
      initialStep: 's1',
      steps: [
        { id: 's1', transitions: [{ action: 'exit', target: '__TERMINAL__' }] },
        { id: 's_isolated', transitions: [{ action: 'exit', target: '__TERMINAL__' }] },
      ],
    };

    assert.throws(
      () => validator.validateJourney(disconnected),
      (err) => {
        assert.ok(err instanceof UIPatternError);
        assert.equal(err.code, 'UNREACHABLE_STEP');
        return true;
      }
    );
  });

  test('journey validator property invariant guarantees every compiled route preserves backstack consistency', () => {
    const validator = new MobileJourneyValidator(null, { strictPatternResolution: false });

    const journey = {
      id: 'multi_branch_journey',
      platform: 'ios',
      initialStep: 'root',
      steps: [
        { id: 'root', transitions: [{ action: 'branch_a', target: 'a', backstack: true }, { action: 'branch_b', target: 'b', backstack: false }] },
        { id: 'a', transitions: [{ action: 'end', target: '__TERMINAL__' }] },
        { id: 'b', transitions: [{ action: 'end', target: '__TERMINAL__' }] },
      ],
    };

    const contract = validator.compileBffContract(journey);
    assert.equal(contract.routes['root'].transitions[0].preservesBackstack, true);
    assert.equal(contract.routes['root'].transitions[1].preservesBackstack, false);
    assert.ok(contract.meta.terminals.includes('a'));
    assert.ok(contract.meta.terminals.includes('b'));
  });
});
