// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Soumya Debnath
//
// Faceted query benchmark: measures inverted index search performance
// against unindexed linear scan baselines across synthetic UI screen datasets.

import { UIPatternIndexer } from './indexer.js';

export function generateSyntheticDataset(count = 2000) {
  const platforms = ['ios', 'android', 'web'];
  const categories = ['onboarding', 'paywall', 'navigation', 'checkout', 'profile', 'settings', 'dashboard'];
  const componentsList = ['bottom-sheet', 'modal', 'carousel', 'table', 'segmented-control', 'toast', 'sidebar'];
  const tagsList = ['dark-mode', 'gestures', 'biometrics', 'gamified', 'minimal', 'animations', 'accessible'];

  const dataset = [];
  for (let i = 0; i < count; i++) {
    const platform = platforms[i % platforms.length];
    const category = categories[i % categories.length];
    const components = [componentsList[i % componentsList.length], componentsList[(i + 2) % componentsList.length]];
    const tags = [tagsList[i % tagsList.length], tagsList[(i + 3) % tagsList.length]];

    dataset.push({
      id: `screen-${i + 1}`,
      title: `${category.toUpperCase()} screen flow with ${components[0]} on ${platform}`,
      platform,
      category,
      components,
      tags,
      metadata: { views: i * 15, rating: 4.8 },
    });
  }
  return dataset;
}

export function runLinearScan(dataset, query) {
  const start = performance.now();
  let results = dataset;

  if (query.platform) {
    results = results.filter(d => d.platform === query.platform);
  }
  if (query.category) {
    results = results.filter(d => d.category === query.category);
  }
  if (query.components && query.components.length > 0) {
    results = results.filter(d => query.components.every(c => d.components.includes(c)));
  }
  if (query.tags && query.tags.length > 0) {
    results = results.filter(d => query.tags.every(t => d.tags.includes(t)));
  }

  const duration = performance.now() - start;
  return { count: results.length, durationMs: duration };
}

export function runBenchmark(options = {}) {
  const datasetSize = options.datasetSize || 2000;
  const queryCount = options.queryCount || 50;
  const dataset = generateSyntheticDataset(datasetSize);

  const indexer = new UIPatternIndexer();
  const indexStart = performance.now();
  indexer.addPatterns(dataset);
  const indexBuildTimeMs = performance.now() - indexStart;

  const testQueries = [
    { platform: 'ios', category: 'onboarding', components: ['bottom-sheet'] },
    { platform: 'android', category: 'paywall', tags: ['dark-mode'] },
    { platform: 'web', category: 'dashboard', components: ['table'] },
    { platform: 'ios', category: 'checkout', tags: ['biometrics'] },
    { platform: 'web', category: 'navigation', components: ['sidebar'] },
  ];

  // Warmup run
  for (let i = 0; i < 5; i++) {
    const q = testQueries[i % testQueries.length];
    runLinearScan(dataset, q);
    indexer.search(q);
  }

  let totalLinearTimeMs = 0;
  let totalIndexedTimeMs = 0;

  for (let i = 0; i < queryCount; i++) {
    const q = testQueries[i % testQueries.length];
    const lin = runLinearScan(dataset, q);
    totalLinearTimeMs += lin.durationMs;

    const indStart = performance.now();
    indexer.search(q);
    totalIndexedTimeMs += (performance.now() - indStart);
  }

  const avgLinearMs = totalLinearTimeMs / queryCount;
  const avgIndexedMs = totalIndexedTimeMs / queryCount;
  const speedup = avgLinearMs > 0 ? (avgLinearMs / Math.max(0.001, avgIndexedMs)) : 1;

  const report = {
    datasetSize,
    queryCount,
    indexBuildTimeMs: Number(indexBuildTimeMs.toFixed(2)),
    avgLinearMs: Number(avgLinearMs.toFixed(3)),
    avgIndexedMs: Number(avgIndexedMs.toFixed(3)),
    speedup: Number(speedup.toFixed(2)),
    meetsLatencySLA: avgIndexedMs < 35.0,
  };

  return report;
}

if (process.argv[1] && process.argv[1].endsWith('benchmark.js')) {
  console.log('Running UI Pattern Indexer Benchmark...');
  const results = runBenchmark();
  console.log('Benchmark Results:', JSON.stringify(results, null, 2));
}
