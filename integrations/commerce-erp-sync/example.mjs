#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Soumya Debnath

import { readFileSync } from 'node:fs';
import { UIPatternIndexer } from '../../src/index.js';
import { runCatalogSync } from './adapter.mjs';

const fixtureUrl = new URL('./fixtures/catalog_sync_fixture.json', import.meta.url);
const fixture = JSON.parse(readFileSync(fixtureUrl, 'utf8'));
const endpoint = process.env.COMMERCE_ERP_SYNC_URL || null;

const indexer = new UIPatternIndexer();
for (const pattern of fixture.patterns) {
  indexer.addPattern(pattern);
}

try {
  const result = await runCatalogSync(indexer, fixture, { endpoint });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} catch (err) {
  process.stderr.write(`${JSON.stringify({ code: err.code || 'ERROR', error: err.message })}\n`);
  process.exit(2);
}
