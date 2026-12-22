// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Soumya Debnath

import { UIPatternIndexer } from '../../src/index.js';
import {
  DEFAULT_ROUTES_PATH,
  evaluateUiContractPipeline,
  loadUiRouteFixtures,
} from './adapter.mjs';

const indexer = new UIPatternIndexer();
indexer.addPattern({ id: 'pat_pattern_search', title: 'Pattern Search', platform: 'web', category: 'search' });
indexer.addPattern({ id: 'pat_bookmark_modal', title: 'Bookmark Modal', platform: 'ios', category: 'modal' });
indexer.addPattern({ id: 'pat_admin_panel', title: 'Admin Panel', platform: 'web', category: 'admin' });

const routes = loadUiRouteFixtures(process.argv[2] || DEFAULT_ROUTES_PATH);
const guardRepoPath = process.env.GUARD_REPO_PATH || undefined;
const report = evaluateUiContractPipeline(routes, indexer, { guardRepoPath });
console.log(JSON.stringify({ mode: guardRepoPath ? 'live-cli' : 'fixture-schema', ...report }, null, 2));
if (report.mismatched > 0) {
  process.exitCode = 1;
}
