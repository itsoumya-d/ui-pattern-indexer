// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Soumya Debnath

/** Coded error raised when UI catalog entries or commerce-erp-sync responses violate the public contract. */
export class CommerceErpAdapterError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = 'CommerceErpAdapterError';
    this.code = code;
  }
}

/** Compiles indexed UI catalog entries into a commerce-erp-sync POST /products/sync payload. */
export function patternsToCatalogSyncPayload(indexer, entries, { sourceSystem = 'ui_catalog' } = {}) {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new CommerceErpAdapterError('EMPTY_INPUT', 'entries must be a non-empty array');
  }
  const src = typeof sourceSystem === 'string' ? sourceSystem.trim() : '';
  if (!src) {
    throw new CommerceErpAdapterError('EMPTY_INPUT', 'sourceSystem must be a non-empty string');
  }

  const records = [];
  const rejected = [];
  const seenSkus = new Set();

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!entry || typeof entry !== 'object') {
      rejected.push({ index: i, code: 'MALFORMED_INPUT', reason: 'entry must be an object' });
      continue;
    }
    const sku = typeof entry.sku === 'string' ? entry.sku.trim() : '';
    const title = typeof entry.title === 'string' ? entry.title.trim() : '';
    const patternId = typeof entry.patternId === 'string' ? entry.patternId.trim() : '';
    const platform = typeof entry.platform === 'string' ? entry.platform.trim() : '';
    const currency = typeof entry.currency === 'string' ? entry.currency.trim().toUpperCase() : '';

    if (!sku || !title || !patternId || !platform) {
      rejected.push({ index: i, sku, code: 'EMPTY_INPUT', reason: 'sku, title, patternId, and platform are required' });
      continue;
    }
    if (seenSkus.has(sku)) {
      rejected.push({ index: i, sku, code: 'DUPLICATE_SKU', reason: `duplicate sku '${sku}'` });
      continue;
    }
    if (!Number.isInteger(entry.priceMinor) || entry.priceMinor < 0) {
      rejected.push({ index: i, sku, code: 'MALFORMED_INPUT', reason: 'priceMinor must be a non-negative integer' });
      continue;
    }
    if (!Number.isInteger(entry.stock) || entry.stock < 0) {
      rejected.push({ index: i, sku, code: 'MALFORMED_INPUT', reason: 'stock must be a non-negative integer' });
      continue;
    }
    if (currency.length !== 3) {
      rejected.push({ index: i, sku, code: 'MALFORMED_INPUT', reason: 'currency must be a 3-letter ISO code' });
      continue;
    }

    const found = indexer.search({ platform, limit: 100 });
    const pattern = found.items.find((item) => item.id === patternId);
    if (!pattern) {
      rejected.push({
        index: i,
        sku,
        code: 'MISSING_PATTERN',
        reason: `pattern '${patternId}' is not indexed for platform '${platform}'`,
      });
      continue;
    }

    seenSkus.add(sku);
    records.push({
      sku,
      title,
      price_minor: entry.priceMinor,
      currency,
      stock: entry.stock,
      ui_pattern_id: pattern.id,
      ui_platform: platform,
    });
  }

  return { payload: { source_system: src, records }, rejected };
}

/** Validates the public response schema of commerce-erp-sync POST /products/sync. */
export function validateSyncSummary(summary, { expectedReceived = null } = {}) {
  if (!summary || typeof summary !== 'object') {
    throw new CommerceErpAdapterError('CONTRACT_MISMATCH', 'sync summary must be an object');
  }
  const intKeys = ['received', 'created', 'updated', 'unchanged', 'rejected'];
  for (const key of intKeys) {
    if (!Number.isInteger(summary[key]) || summary[key] < 0) {
      throw new CommerceErpAdapterError('CONTRACT_MISMATCH', `summary.${key} must be a non-negative integer`);
    }
  }
  if (typeof summary.source_system !== 'string' || !summary.source_system.trim()) {
    throw new CommerceErpAdapterError('CONTRACT_MISMATCH', 'summary.source_system must be a non-empty string');
  }
  if (!Array.isArray(summary.dead_letters) || !Array.isArray(summary.audit)) {
    throw new CommerceErpAdapterError('CONTRACT_MISMATCH', 'summary.dead_letters and summary.audit must be arrays');
  }
  const accounted = summary.created + summary.updated + summary.unchanged + summary.rejected;
  if (accounted !== summary.received) {
    throw new CommerceErpAdapterError(
      'CONTRACT_MISMATCH',
      `summary counts do not add up: ${accounted} != received (${summary.received})`,
    );
  }
  if (expectedReceived !== null && summary.received !== expectedReceived) {
    throw new CommerceErpAdapterError(
      'CONTRACT_MISMATCH',
      `summary.received (${summary.received}) != expected (${expectedReceived})`,
    );
  }
  return {
    valid: true,
    sourceSystem: summary.source_system,
    received: summary.received,
    accepted: summary.created + summary.updated + summary.unchanged,
    rejected: summary.rejected,
    deadLetters: summary.dead_letters.length,
  };
}

/** Calls commerce-erp-sync POST /products/sync over HTTP and validates its summary response. */
export async function postProductSync(payload, { endpoint, fetchImpl = fetch, timeoutMs = 10000 } = {}) {
  if (!endpoint || !/^https?:\/\//.test(endpoint)) {
    throw new CommerceErpAdapterError('MALFORMED_INPUT', 'endpoint must start with http:// or https://');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch (err) {
    throw new CommerceErpAdapterError('HTTP_ERROR', `Failed to reach commerce-erp-sync: ${err.message}`, { cause: err });
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    throw new CommerceErpAdapterError('HTTP_ERROR', `commerce-erp-sync returned HTTP ${res.status}`);
  }
  let body;
  try {
    body = await res.json();
  } catch (err) {
    throw new CommerceErpAdapterError('HTTP_ERROR', `Invalid JSON from commerce-erp-sync: ${err.message}`, { cause: err });
  }
  return validateSyncSummary(body, { expectedReceived: payload.records.length });
}

/** Runs the end-to-end UI catalog validation and commerce-erp-sync contract check. */
export async function runCatalogSync(indexer, fixture, { endpoint = null, fetchImpl = fetch } = {}) {
  if (!fixture || typeof fixture !== 'object') {
    throw new CommerceErpAdapterError('MALFORMED_INPUT', 'fixture must be an object');
  }
  const { payload, rejected } = patternsToCatalogSyncPayload(indexer, fixture.entries, {
    sourceSystem: fixture.source_system || 'ui_catalog',
  });
  let syncSummary = null;
  if (endpoint) {
    syncSummary = await postProductSync(payload, { endpoint, fetchImpl });
  } else if (fixture.sample_summary) {
    syncSummary = validateSyncSummary(fixture.sample_summary, { expectedReceived: payload.records.length });
  }
  return {
    totalEntries: fixture.entries.length,
    compiledCount: payload.records.length,
    rejectedCount: rejected.length,
    rejected,
    summaryVerified: Boolean(syncSummary?.valid),
    syncSummary,
    payload,
  };
}
