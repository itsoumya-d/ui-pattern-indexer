// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Soumya Debnath

import fs from 'node:fs';
import { UIPatternIndexer } from '../../src/index.js';
import {
  DEFAULT_JOURNEYS_PATH,
  DEFAULT_SG_RULES_PATH,
  evaluateFixturePipeline,
  loadGovernorRules,
  measureLedgerConservation,
} from './adapter.mjs';

function buildPaymentIndexer() {
  const indexer = new UIPatternIndexer();
  indexer.addPattern({
    id: 'pat_mobile_checkout',
    title: 'Checkout Acquisition Sheet',
    platform: 'android',
    category: 'payments',
    components: ['bottom-sheet', 'button'],
    tags: ['acquisition', 'minor-units'],
  });
  indexer.addPattern({
    id: 'pat_fx_quote',
    title: 'Multi-Currency FX Lock Card',
    platform: 'android',
    category: 'fx',
    components: ['card', 'rate-badge'],
    tags: ['fx', 'cross-border'],
  });
  indexer.addPattern({
    id: 'pat_payout_summary',
    title: 'Merchant Disbursement Confirmation',
    platform: 'ios',
    category: 'disbursement',
    components: ['ledger-row', 'receipt'],
    tags: ['settlement', 'pdpa'],
  });
  return indexer;
}

const journeys = JSON.parse(fs.readFileSync(DEFAULT_JOURNEYS_PATH, 'utf8'));
const rules = loadGovernorRules(DEFAULT_SG_RULES_PATH);
const governorRepoPath = process.env.GOVERNOR_REPO_PATH || undefined;
const pipeline = evaluateFixturePipeline(journeys, buildPaymentIndexer(), rules, { governorRepoPath });
const conservation = measureLedgerConservation(100, 42, { governorRepoPath });

console.log(JSON.stringify({
  before: {
    fixturesBridged: 0,
    naiveFloatDrift: conservation.naiveFloatDrift,
    naiveDuplicateWrites: conservation.naiveDuplicateWritesWithoutIdempotency,
  },
  after: {
    fixturesTotal: pipeline.totalFixtures,
    appliedCount: pipeline.appliedCount,
    replayedCount: pipeline.replayedCount,
    rejectedCount: pipeline.rejectedCount,
    pipelineNetSum: pipeline.netSum,
    benchmarkOps: conservation.opsCount,
    benchmarkApplied: conservation.appliedCount,
    benchmarkReplayed: conservation.replayedCount,
    benchmarkNetSum: conservation.netSum,
  },
}, null, 2));
