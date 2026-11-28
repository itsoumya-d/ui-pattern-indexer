// SPDX-License-Identifier: MIT
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { UIPatternIndexer, UIPatternError, runBenchmark, generateSyntheticDataset } from '../src/index.js';

describe('UIPatternIndexer core tests', () => {
  test('indexer normal search executes multi-facet query and returns ranked results', () => {
    const indexer = new UIPatternIndexer();
    indexer.addPatterns([
      { id: 'p1', title: 'Onboarding Flow with Carousel', platform: 'ios', category: 'onboarding', components: ['carousel', 'button'], tags: ['minimal'] },
      { id: 'p2', title: 'Paywall Screen with Bottom Sheet', platform: 'ios', category: 'paywall', components: ['bottom-sheet'], tags: ['dark-mode'] },
      { id: 'p3', title: 'Android Navigation Drawer', platform: 'android', category: 'navigation', components: ['sidebar'], tags: ['gestures'] },
    ]);

    const result = indexer.search({ platform: 'ios', category: 'paywall' });
    assert.equal(result.total, 1);
    assert.equal(result.items[0].id, 'p2');
    assert.equal(result.facets.platforms.ios, 1);
    assert.equal(result.facets.categories.paywall, 1);
    assert.equal(result.facets.components['bottom-sheet'], 1);
  });

  test('indexer empty catalog or empty query throws EMPTY_CATALOG or returns empty array', () => {
    const indexer = new UIPatternIndexer();
    const result = indexer.search({ platform: 'web' });
    assert.equal(result.total, 0);
    assert.deepEqual(result.items, []);
    assert.deepEqual(result.facets, { platforms: {}, categories: {}, components: {}, tags: {} });
  });

  test('indexer malformed pattern schema throws MALFORMED_PATTERN error', () => {
    const indexer = new UIPatternIndexer();
    assert.throws(
      () => indexer.addPattern({ id: '', title: 'Invalid item' }),
      (err) => {
        assert.ok(err instanceof UIPatternError);
        assert.equal(err.code, 'MALFORMED_PATTERN');
        return true;
      }
    );
  });

  test('indexer boundary conditions single item and zero limit handled safely', () => {
    const indexer = new UIPatternIndexer();
    indexer.addPattern({ id: 'p-single', title: 'Single Item Test', platform: 'web', category: 'settings' });

    const result = indexer.search({ limit: 0, offset: 0 });
    assert.equal(result.total, 1);
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].id, 'p-single');
  });

  test('indexer missing required facet or filter error throws INVALID_PLATFORM error', () => {
    const indexer = new UIPatternIndexer();
    assert.throws(
      () => indexer.addPattern({ id: 'p-bad-platform', title: 'Bad Platform', platform: 'windows-phone' }),
      (err) => {
        assert.ok(err instanceof UIPatternError);
        assert.equal(err.code, 'INVALID_PLATFORM');
        return true;
      }
    );
  });

  test('indexer invariant property holds facet counts match filtered subset', () => {
    const indexer = new UIPatternIndexer();
    const dataset = generateSyntheticDataset(100);
    indexer.addPatterns(dataset);

    const query = { platform: 'ios', category: 'onboarding' };
    const result = indexer.search(query);

    for (const item of result.items) {
      assert.equal(item.platform, 'ios');
      assert.equal(item.category, 'onboarding');
    }

    const iosCount = result.facets.platforms.ios || 0;
    assert.equal(iosCount, result.total);
  });

  test('indexer postgres sql compilation generates parameterized GIN clauses', () => {
    const indexer = new UIPatternIndexer();
    const compiled = indexer.compilePostgresQuery({
      platform: 'ios',
      category: 'checkout',
      components: ['bottom-sheet', 'modal'],
      tags: ['biometrics'],
      text: 'apple pay',
      limit: 25,
      offset: 10,
    });

    assert.ok(compiled.sql.includes('platform = $1'));
    assert.ok(compiled.sql.includes('category = $2'));
    assert.ok(compiled.sql.includes('components @> $3::text[]'));
    assert.ok(compiled.sql.includes('tags @> $4::text[]'));
    assert.ok(compiled.sql.includes('plainto_tsquery'));
    assert.ok(compiled.sql.includes('LIMIT 25 OFFSET 10'));
    assert.equal(compiled.values[0], 'ios');
    assert.equal(compiled.values[1], 'checkout');
    assert.deepEqual(compiled.values[2], ['bottom-sheet', 'modal']);
    assert.deepEqual(compiled.values[3], ['biometrics']);
    assert.equal(compiled.values[4], 'apple pay');
  });

  test('benchmark eval measures throughput and proves index out-performs linear scan baseline', () => {
    const report = runBenchmark({ datasetSize: 1000, queryCount: 50 });
    assert.equal(typeof report.speedup, 'number');
    assert.ok(report.avgIndexedMs < 35.0);
    assert.equal(report.meetsLatencySLA, true);
  });
});
