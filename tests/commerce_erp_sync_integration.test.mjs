import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { UIPatternIndexer } from '../src/index.js';
import {
  CommerceErpAdapterError,
  patternsToCatalogSyncPayload,
  postProductSync,
  runCatalogSync,
  validateSyncSummary,
} from '../integrations/commerce-erp-sync/adapter.mjs';

const fixturePath = new URL('../integrations/commerce-erp-sync/fixtures/catalog_sync_fixture.json', import.meta.url);
const examplePath = new URL('../integrations/commerce-erp-sync/example.mjs', import.meta.url);

function loadFixtureAndIndexer() {
  const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));
  const indexer = new UIPatternIndexer();
  for (const p of fixture.patterns) indexer.addPattern(p);
  return { fixture, indexer };
}

test('end-to-end fixture compiles valid catalog entries and verifies summary', async () => {
  const { fixture, indexer } = loadFixtureAndIndexer();
  const result = await runCatalogSync(indexer, fixture);
  assert.equal(result.totalEntries, 6);
  assert.equal(result.compiledCount, 4);
  assert.equal(result.rejectedCount, 2);
  assert.equal(result.summaryVerified, true);
  assert.equal(result.payload.records[0].currency, 'NZD');
});

test('example CLI exits 0 and prints verified JSON summary', () => {
  const out = execFileSync(process.execPath, [examplePath.pathname], { encoding: 'utf8' });
  const parsed = JSON.parse(out);
  assert.equal(parsed.compiledCount, 4);
  assert.equal(parsed.rejectedCount, 2);
  assert.equal(parsed.summaryVerified, true);
});

test('empty entries array throws EMPTY_INPUT', () => {
  const { indexer } = loadFixtureAndIndexer();
  assert.throws(
    () => patternsToCatalogSyncPayload(indexer, []),
    (err) => err instanceof CommerceErpAdapterError && err.code === 'EMPTY_INPUT',
  );
});

test('duplicate SKU and missing pattern are rejected cleanly', () => {
  const { indexer } = loadFixtureAndIndexer();
  const { payload, rejected } = patternsToCatalogSyncPayload(indexer, [
    { sku: 'DUP-1', title: 'A', patternId: 'pat-card-web', platform: 'web', priceMinor: 100, currency: 'NZD', stock: 5 },
    { sku: 'DUP-1', title: 'B', patternId: 'pat-card-web', platform: 'web', priceMinor: 100, currency: 'NZD', stock: 5 },
    { sku: 'MISS', title: 'C', patternId: 'pat-card-ios', platform: 'web', priceMinor: 100, currency: 'NZD', stock: 5 },
  ]);
  assert.equal(payload.records.length, 1);
  assert.deepEqual(
    rejected.map((r) => r.code),
    ['DUPLICATE_SKU', 'MISSING_PATTERN'],
  );
});

test('validateSyncSummary rejects count mismatch and missing keys', () => {
  assert.throws(
    () =>
      validateSyncSummary({
        source_system: 'ui_catalog',
        received: 3,
        created: 1,
        updated: 0,
        unchanged: 0,
        rejected: 0,
        dead_letters: [],
        audit: [],
      }),
    (err) => err instanceof CommerceErpAdapterError && err.code === 'CONTRACT_MISMATCH',
  );
  assert.throws(
    () => validateSyncSummary({ source_system: 'ui_catalog', received: 0 }),
    (err) => err instanceof CommerceErpAdapterError && err.code === 'CONTRACT_MISMATCH',
  );
});

test('postProductSync calls POST /products/sync contract and validates response', async () => {
  let called = null;
  const mockFetch = async (url, init) => {
    called = { url, method: init.method, body: JSON.parse(init.body) };
    return {
      ok: true,
      json: async () => ({
        source_system: 'ui_catalog',
        received: 1,
        created: 1,
        updated: 0,
        unchanged: 0,
        rejected: 0,
        dead_letters: [],
        audit: [],
      }),
    };
  };
  const summary = await postProductSync(
    { source_system: 'ui_catalog', records: [{ sku: 'S1' }] },
    { endpoint: 'http://127.0.0.1:8000/products/sync', fetchImpl: mockFetch },
  );
  assert.equal(called.method, 'POST');
  assert.equal(called.url, 'http://127.0.0.1:8000/products/sync');
  assert.equal(summary.valid, true);
  assert.equal(summary.accepted, 1);
});

test('postProductSync throws HTTP_ERROR on non-2xx and invalid JSON', async () => {
  await assert.rejects(
    () =>
      postProductSync(
        { source_system: 'ui_catalog', records: [] },
        {
          endpoint: 'http://127.0.0.1:8000/products/sync',
          fetchImpl: async () => ({ ok: false, status: 503 }),
        },
      ),
    (err) => err instanceof CommerceErpAdapterError && err.code === 'HTTP_ERROR',
  );
  await assert.rejects(
    () =>
      postProductSync(
        { source_system: 'ui_catalog', records: [] },
        {
          endpoint: 'http://127.0.0.1:8000/products/sync',
          fetchImpl: async () => ({ ok: true, json: async () => { throw new SyntaxError('bad json'); } }),
        },
      ),
    (err) => err instanceof CommerceErpAdapterError && err.code === 'HTTP_ERROR',
  );
});
