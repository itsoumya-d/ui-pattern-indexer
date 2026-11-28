import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ToolEvaluationEngine, ToolEvaluationError } from '../src/index.js';

test('normal case: evaluates and compares component library tools to generate build-versus-buy recommendation', () => {
  const engine = new ToolEvaluationEngine();
  const candidates = [
    {
      id: 'lib-alpha',
      name: 'Alpha Design System',
      license: 'MIT',
      buildCostWeeks: 16,
      integrationCostWeeks: 3,
      annualMaintenanceWeeks: 1,
      wcagComplianceScore: 0.95,
      bundleKb: 22,
      lastCommitDaysAgo: 14,
    },
    {
      id: 'lib-beta',
      name: 'Beta Component Kit',
      license: 'Apache-2.0',
      buildCostWeeks: 14,
      integrationCostWeeks: 5,
      annualMaintenanceWeeks: 3,
      wcagComplianceScore: 0.85,
      bundleKb: 75,
      lastCommitDaysAgo: 45,
    },
  ];

  const result = engine.evaluate(candidates);
  assert.equal(result.candidatesEvaluated, 2);
  assert.equal(result.bestCandidate.id, 'lib-alpha');
  assert.equal(result.recommendation.decision, 'BUY');
  assert.match(result.recommendation.justification, /cost advantage/i);
  assert.ok(result.bestCandidate.score > 0.7);
});

test('empty case: rejects empty tool candidate list with clear error', () => {
  const engine = new ToolEvaluationEngine();

  assert.throws(
    () => engine.evaluate([]),
    (err) => {
      assert.ok(err instanceof ToolEvaluationError);
      assert.match(err.message, /empty candidate list/i);
      return true;
    }
  );
});

test('malformed case: rejects invalid candidate payload missing required cost and license schema', () => {
  const engine = new ToolEvaluationEngine();

  assert.throws(
    () => engine.evaluate(null),
    (err) => {
      assert.ok(err instanceof ToolEvaluationError);
      assert.match(err.message, /invalid candidate payload/i);
      return true;
    }
  );

  const missingLicense = [
    { id: 'lib-1', name: 'Lib One', buildCostWeeks: 4, integrationCostWeeks: 1 },
  ];
  assert.throws(
    () => engine.evaluate(missingLicense),
    (err) => {
      assert.ok(err instanceof ToolEvaluationError);
      assert.match(err.message, /missing required schema in candidate/i);
      return true;
    }
  );
});

test('boundary case: rejects evaluation when criteria weights or costs exceed numerical limits', () => {
  const engine = new ToolEvaluationEngine();

  const excessiveWeeks = [
    {
      id: 'huge-tool',
      name: 'Huge Tool',
      license: 'MIT',
      buildCostWeeks: 999,
      integrationCostWeeks: 2,
    },
  ];
  assert.throws(
    () => engine.evaluate(excessiveWeeks),
    (err) => {
      assert.ok(err instanceof ToolEvaluationError);
      assert.match(err.message, /boundary limit exceeded/i);
      return true;
    }
  );

  assert.throws(
    () => new ToolEvaluationEngine({ weights: { cost: 150 } }),
    (err) => {
      assert.ok(err instanceof ToolEvaluationError);
      assert.match(err.message, /boundary limit exceeded/i);
      return true;
    }
  );
});

test('failing dependency case: handles malformed criteria configuration or negative cost inputs with clear error', () => {
  assert.throws(
    () => new ToolEvaluationEngine({ weights: { cost: -1 } }),
    (err) => {
      assert.ok(err instanceof ToolEvaluationError);
      assert.match(err.message, /malformed criteria configuration/i);
      return true;
    }
  );

  assert.throws(
    () => new ToolEvaluationEngine({ weights: { cost: 0, maintenance: 0, accessibility: 0, footprint: 0 } }),
    (err) => {
      assert.ok(err instanceof ToolEvaluationError);
      assert.match(err.message, /total weight sum cannot be zero/i);
      return true;
    }
  );

  const engine = new ToolEvaluationEngine();
  const negativeCost = [
    {
      id: 'tool-neg',
      name: 'Negative Cost Tool',
      license: 'MIT',
      buildCostWeeks: -5,
      integrationCostWeeks: 2,
    },
  ];
  assert.throws(
    () => engine.evaluate(negativeCost),
    (err) => {
      assert.ok(err instanceof ToolEvaluationError);
      assert.match(err.message, /missing or negative cost schema/i);
      return true;
    }
  );
});

test('property: strictly recommends BUILD when integration and maintenance costs exceed custom build effort', () => {
  const engine = new ToolEvaluationEngine();
  const expensiveTool = [
    {
      id: 'heavy-vendor',
      name: 'Bloated Vendor Suite',
      license: 'Proprietary',
      buildCostWeeks: 6,
      integrationCostWeeks: 12,
      annualMaintenanceWeeks: 8,
      wcagComplianceScore: 0.6,
      bundleKb: 450,
      lastCommitDaysAgo: 240,
    },
  ];

  const result = engine.evaluate(expensiveTool);
  assert.equal(result.recommendation.decision, 'BUILD');
  assert.match(result.recommendation.justification, /recommend in-house build/i);
  assert.ok(result.recommendation.riskFactors.length >= 2);
});

test('property: strictly recommends BUY when commercial adoption cost is lower and accessibility WCAG passes', () => {
  const engine = new ToolEvaluationEngine();
  const efficientLibrary = [
    {
      id: 'accessible-ds',
      name: 'Accessible Design System',
      license: 'MIT',
      buildCostWeeks: 20,
      integrationCostWeeks: 2,
      annualMaintenanceWeeks: 1,
      wcagComplianceScore: 0.98,
      bundleKb: 18,
      lastCommitDaysAgo: 5,
    },
  ];

  const result = engine.evaluate(efficientLibrary);
  assert.equal(result.recommendation.decision, 'BUY');
  assert.match(result.recommendation.justification, /recommend buy\/adopt tool/i);
  assert.ok(result.bestCandidate.score >= 0.7);
});
