// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Soumya Debnath

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_SG_RULES_PATH = path.join(HERE, 'fixtures', 'sg-rules.json');
export const DEFAULT_JOURNEYS_PATH = path.join(HERE, 'fixtures', 'payment-journeys.json');

/** Coded adapter error across UI payment pattern indexing and governor ledger checks. */
export class GovernorAdapterError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = 'GovernorAdapterError';
    this.code = code;
  }
}

/** Loads public country rule pack JSON exported from gcp-workspace-identity-governor. */
export function loadGovernorRules(rulesPath = DEFAULT_SG_RULES_PATH) {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(rulesPath, 'utf8'));
  } catch (err) {
    throw new GovernorAdapterError('INVALID_RULES', `Failed to read governor rules file: ${err.message}`, { cause: err });
  }
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new GovernorAdapterError('EMPTY_INPUT', 'Governor rules pack must be a non-empty array');
  }
  const byId = new Map();
  for (const rule of raw) {
    if (!rule || typeof rule.id !== 'string' || typeof rule.source_url !== 'string' || !rule.values) {
      throw new GovernorAdapterError('MALFORMED_INPUT', 'Each governor rule requires id, values, and official source_url');
    }
    byId.set(rule.id, rule);
  }
  return byId;
}

/** Validates one UI payment transition against indexed design patterns and PDPA limits. */
export function validatePaymentJourney(indexer, journey, rulesById) {
  if (!journey || typeof journey !== 'object') {
    throw new GovernorAdapterError('MALFORMED_INPUT', 'Payment journey must be an object');
  }
  const key = typeof journey.idempotencyKey === 'string' ? journey.idempotencyKey.trim() : '';
  const debit = typeof journey.debitAccount === 'string' ? journey.debitAccount.trim() : '';
  const credit = typeof journey.creditAccount === 'string' ? journey.creditAccount.trim() : '';
  const currency = typeof journey.currency === 'string' ? journey.currency.trim().toUpperCase() : '';
  if (!key || !debit || !credit || !journey.patternId) {
    throw new GovernorAdapterError('EMPTY_INPUT', 'patternId, idempotencyKey, debitAccount, and creditAccount are required');
  }
  if (debit === credit) {
    throw new GovernorAdapterError('MALFORMED_INPUT', 'debitAccount and creditAccount must differ');
  }
  if (!Number.isInteger(journey.amountMinor) || journey.amountMinor <= 0) {
    throw new GovernorAdapterError('MALFORMED_INPUT', `amountMinor must be a positive minor-unit integer, got ${journey.amountMinor}`);
  }
  if (currency.length !== 3) {
    throw new GovernorAdapterError('MALFORMED_INPUT', `currency must be a 3-letter ISO code, got ${currency}`);
  }

  const matched = indexer.search({ platform: journey.platform, limit: 100 });
  const pattern = matched.items.find((item) => item.id === journey.patternId);
  if (!pattern) {
    throw new GovernorAdapterError('MISSING_PATTERN', `Pattern '${journey.patternId}' is not indexed for platform '${journey.platform}'`);
  }

  const transferRule = rulesById.get('SG-PDPA-2012-TRANSFER-LIMITATION');
  if (transferRule?.values?.require_comparable_safeguards_or_consent && journey.crossBorderTransfer && !journey.comparableSafeguards) {
    throw new GovernorAdapterError('PDPA_VIOLATION', `Cross-border payment '${journey.id}' violates ${transferRule.id} (${transferRule.source_url})`);
  }
  const breachRule = rulesById.get('SG-PDPA-2012-BREACH-3DAYS');
  const maxHours = breachRule?.values?.incident_reporting_window_hours;
  if (Number.isFinite(maxHours) && Number(journey.reportingHours ?? 0) > maxHours) {
    throw new GovernorAdapterError('PDPA_VIOLATION', `Incident window exceeds ${maxHours}h limit in ${breachRule.id} (${breachRule.source_url})`);
  }

  return {
    id: journey.id || key,
    patternId: pattern.id,
    idempotencyKey: key,
    debitAccount: debit,
    creditAccount: credit,
    amountMinor: journey.amountMinor,
    currency,
  };
}

/** Compiles indexed payment UI flows into validated postings, recording per-item failures. */
export function compilePaymentPostings(indexer, journeys, rulesById = loadGovernorRules()) {
  if (!Array.isArray(journeys) || journeys.length === 0) {
    throw new GovernorAdapterError('EMPTY_INPUT', 'journeys array cannot be empty');
  }
  const postings = [];
  const rejected = [];
  for (const journey of journeys) {
    try {
      postings.push(validatePaymentJourney(indexer, journey, rulesById));
    } catch (err) {
      rejected.push({ id: journey?.id || 'unknown', code: err.code || 'MALFORMED_INPUT', error: err.message });
    }
  }
  return { postings, rejected };
}

/** Calls gcp-workspace-identity-governor public Python API or custom CLI executable over JSON stdio. */
export function invokeGovernorCli(postings, { governorRepoPath, cliCommand, pythonBin = 'python3', timeoutMs = 10000 } = {}) {
  const input = JSON.stringify({ postings });
  let cmd = cliCommand?.[0];
  let args = cliCommand ? cliCommand.slice(1) : null;
  const env = { ...process.env };

  if (!cmd && governorRepoPath) {
    const srcDir = path.resolve(governorRepoPath, 'src');
    env.PYTHONPATH = env.PYTHONPATH ? `${srcDir}${path.delimiter}${env.PYTHONPATH}` : srcDir;
    cmd = pythonBin;
    args = [
      '-c',
      [
        'import json, sys',
        'from governor import IdempotentReconciliationLedger, LedgerPosting',
        'data = json.load(sys.stdin)',
        'ledger = IdempotentReconciliationLedger()',
        'applied_ids, replayed_ids = [], []',
        'for row in data["postings"]:',
        '    ok = ledger.post(LedgerPosting(row["idempotencyKey"], row["debitAccount"], row["creditAccount"], int(row["amountMinor"]), row["currency"]))',
        '    (applied_ids if ok else replayed_ids).append(row["idempotencyKey"])',
        'print(json.dumps({"appliedCount": ledger.applied_count, "replayedCount": ledger.replayed_count, "netSum": ledger.net_sum(), "appliedKeys": applied_ids, "replayedKeys": replayed_ids, "balances": ledger._balances}))',
      ].join('\n'),
    ];
  }
  if (!cmd) {
    throw new GovernorAdapterError('EMPTY_INPUT', 'governorRepoPath or cliCommand is required for subprocess invocation');
  }

  const proc = spawnSync(cmd, args, { input, encoding: 'utf8', env, timeout: timeoutMs });
  if (proc.error) {
    throw new GovernorAdapterError('CLI_ERROR', `Governor CLI invocation failed: ${proc.error.message}`, { cause: proc.error });
  }
  if (proc.status !== 0) {
    throw new GovernorAdapterError('CLI_ERROR', `Governor CLI exited ${proc.status}: ${(proc.stderr || proc.stdout || '').trim()}`);
  }
  try {
    return JSON.parse(proc.stdout);
  } catch (err) {
    throw new GovernorAdapterError('CLI_ERROR', `Governor CLI returned invalid JSON: ${err.message}`, { cause: err });
  }
}

/** Settles validated minor-unit postings idempotently, delegating to Python governor when configured. */
export function reconcilePaymentBatch(postings, options = {}) {
  if (!Array.isArray(postings)) {
    throw new GovernorAdapterError('MALFORMED_INPUT', 'postings must be an array');
  }
  if (options.governorRepoPath || options.cliCommand) {
    return invokeGovernorCli(postings, options);
  }

  const balances = Object.create(null);
  const seen = new Map();
  let appliedCount = 0;
  let replayedCount = 0;

  for (const row of postings) {
    if (!Number.isInteger(row.amountMinor) || row.amountMinor <= 0 || row.debitAccount === row.creditAccount) {
      throw new GovernorAdapterError('MALFORMED_INPUT', `Invalid posting payload for key '${row.idempotencyKey}'`);
    }
    const digest = crypto
      .createHash('sha256')
      .update(JSON.stringify({ d: row.debitAccount, c: row.creditAccount, a: row.amountMinor, cur: row.currency }))
      .digest('hex');

    if (seen.has(row.idempotencyKey)) {
      if (seen.get(row.idempotencyKey) !== digest) {
        throw new GovernorAdapterError('MALFORMED_INPUT', `Idempotency key '${row.idempotencyKey}' reused with conflicting payload`);
      }
      replayedCount += 1;
      continue;
    }
    seen.set(row.idempotencyKey, digest);
    balances[row.debitAccount] = (balances[row.debitAccount] || 0) - row.amountMinor;
    balances[row.creditAccount] = (balances[row.creditAccount] || 0) + row.amountMinor;
    appliedCount += 1;
  }

  const netSum = Object.values(balances).reduce((acc, v) => acc + v, 0);
  return { appliedCount, replayedCount, netSum, balances: { ...balances } };
}

/** Runs N deterministic random minor-unit operations plus duplicate replays and verifies netSum === 0. */
export function measureLedgerConservation(opsCount = 100, seed = 42, options = {}) {
  let state = seed >>> 0;
  const nextInt = (max) => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state % max;
  };
  const accounts = ['payer_wallet', 'escrow_sgd', 'fx_pool_usd', 'merchant_payable'];
  const postings = [];
  for (let i = 0; i < opsCount; i += 1) {
    const dIdx = nextInt(accounts.length);
    const cIdx = (dIdx + 1 + nextInt(accounts.length - 1)) % accounts.length;
    const posting = {
      idempotencyKey: `bench-op-${i}`,
      debitAccount: accounts[dIdx],
      creditAccount: accounts[cIdx],
      amountMinor: 100 + nextInt(49900),
      currency: 'SGD',
    };
    postings.push(posting, { ...posting });
  }
  const naiveFloatDrift = Number(((0.1 + 0.2) - 0.3).toFixed(18));
  const settlement = reconcilePaymentBatch(postings, options);
  return {
    opsCount,
    naiveFloatDrift,
    naiveDuplicateWritesWithoutIdempotency: opsCount * 2,
    appliedCount: settlement.appliedCount,
    replayedCount: settlement.replayedCount,
    netSum: settlement.netSum,
  };
}

/** Executes the full UI-pattern -> PDPA-policy -> idempotent ledger pipeline over fixture flows. */
export function evaluateFixturePipeline(journeys, indexer, rulesById = loadGovernorRules(), options = {}) {
  const compiled = compilePaymentPostings(indexer, journeys, rulesById);
  const settlement = reconcilePaymentBatch(compiled.postings, options);
  const matchedExpectations = journeys.every((j) => {
    if (j.expectOutcome === 'rejected') {
      return compiled.rejected.some((r) => r.id === j.id);
    }
    return compiled.postings.some((p) => p.id === j.id);
  });
  return {
    totalFixtures: journeys.length,
    acceptedPostings: compiled.postings.length,
    rejectedCount: compiled.rejected.length,
    appliedCount: settlement.appliedCount,
    replayedCount: settlement.replayedCount,
    netSum: settlement.netSum,
    matchedExpectations,
    balances: settlement.balances,
  };
}
