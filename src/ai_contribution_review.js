// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Soumya Debnath

import { UIPatternIndexer } from './indexer.js';

/** Default maximum number of changed lines allowed in a single AI-assisted change. */
export const DEFAULT_MAX_CHANGED_LINES = 400;

/** Coded validation and dependency error for AI-assisted contribution review. */
export class AiContributionError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = 'AiContributionError';
    this.code = code;
  }
}

const STATIC_RULES = [
  {
    code: 'UNSAFE_SQL_CONCAT',
    message: 'SQL query appears concatenated instead of parameterized',
    pattern: /["'`]\s*(?:SELECT|INSERT|UPDATE|DELETE)\b[^"'`]*["'`]\s*\+|string\.Format\s*\(\s*["']\s*(?:SELECT|INSERT|UPDATE|DELETE)\b/i,
  },
  {
    code: 'UNSAFE_DOM_SINK',
    message: 'unsafe DOM or dynamic evaluation sink detected in diff',
    pattern: /\.innerHTML\s*=|dangerouslySetInnerHTML|\beval\s*\(/,
  },
  {
    code: 'HARDCODED_SECRET',
    message: 'potential hardcoded secret or database password in diff',
    pattern: /(?:Password|Pwd)\s*=\s*[^;"'\s]{4,}|AKIA[0-9A-Z]{16}|\bsk-[A-Za-z0-9_-]{16,}/,
  },
  {
    code: 'SKIPPED_TEST',
    message: 'diff introduces skipped or ignored tests',
    pattern: /\b(?:test|it|describe)\.skip\s*\(|\[Ignore\]|\[Fact\s*\(\s*Skip\s*=/,
  },
  {
    code: 'LINT_SUPPRESSED',
    message: 'diff disables lint, type, or compiler warnings',
    pattern: /eslint-disable|#pragma\s+warning\s+disable|@ts-ignore/,
  },
];

function assertNonNegativeInt(value, field) {
  if (!Number.isInteger(value) || value < 0) {
    throw new AiContributionError('MALFORMED_INPUT', `${field} must be a non-negative integer`);
  }
}

function validateContributionInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new AiContributionError('EMPTY_INPUT', 'contribution object is required');
  }
  if (typeof input.changeId !== 'string' || !input.changeId.trim()) {
    throw new AiContributionError('EMPTY_INPUT', 'changeId must be a non-empty string');
  }
  if (!Array.isArray(input.files) || input.files.length === 0) {
    throw new AiContributionError('EMPTY_INPUT', 'files must be a non-empty array');
  }
  for (const file of input.files) {
    if (typeof file !== 'string' || !file.trim()) {
      throw new AiContributionError('MALFORMED_INPUT', 'each file entry must be a non-empty string');
    }
  }
  if (typeof input.diffText !== 'string') {
    throw new AiContributionError('MALFORMED_INPUT', 'diffText must be a string');
  }
  assertNonNegativeInt(input.changedLines, 'changedLines');
  assertNonNegativeInt(input.testsAdded, 'testsAdded');
  if (input.maxChangedLines !== undefined) {
    if (!Number.isInteger(input.maxChangedLines) || input.maxChangedLines <= 0) {
      throw new AiContributionError('MALFORMED_INPUT', 'maxChangedLines must be a positive integer');
    }
  }
  if (input.patternIds !== undefined && !Array.isArray(input.patternIds)) {
    throw new AiContributionError('MALFORMED_INPUT', 'patternIds must be an array when provided');
  }
}

function resolveCatalogPatterns(patternIds, indexer, deps) {
  if (patternIds.length === 0) return new Set();
  try {
    if (typeof deps.lookupPattern === 'function') {
      const found = new Set();
      for (const id of patternIds) {
        if (deps.lookupPattern(id)) found.add(id);
      }
      return found;
    }
    if (!indexer || typeof indexer.search !== 'function') {
      throw new Error('indexer instance or deps.lookupPattern is required');
    }
    const { items } = indexer.search({ limit: 10000 });
    return new Set(items.map((item) => item.id));
  } catch (err) {
    throw new AiContributionError('CATALOG_UNAVAILABLE', `pattern catalog lookup failed: ${err.message}`, { cause: err });
  }
}

/** Validates AI-assisted code contributions against review ownership, tests, pattern alignment, and safety rules. */
export class AiContributionReviewGate {
  reviewContribution(input, indexer, deps = {}) {
    validateContributionInput(input);
    const maxLines = input.maxChangedLines ?? DEFAULT_MAX_CHANGED_LINES;
    const patternIds = input.patternIds ?? [];
    const findings = [];
    const blockers = [];

    const addBlocker = (code, message) => {
      findings.push({ code, message });
      blockers.push(`${code}: ${message}`);
    };

    if (input.changedLines > maxLines) {
      addBlocker('DIFF_TOO_LARGE', `changedLines (${input.changedLines}) exceeds limit (${maxLines})`);
    }
    if (input.aiAssisted && !input.reviewerAcknowledged) {
      addBlocker('OWNERSHIP_MISSING', 'reviewer must acknowledge understanding and owning AI-assisted code');
    }
    if (!input.testsPassed) {
      addBlocker('TESTS_FAILED', 'automated tests must pass before approval');
    }
    if (input.testsAdded < 1) {
      addBlocker('MISSING_TESTS', 'at least one automated test must be added or updated');
    }

    for (const rule of STATIC_RULES) {
      if (rule.pattern.test(input.diffText)) {
        addBlocker(rule.code, rule.message);
      }
    }

    const knownPatterns = resolveCatalogPatterns(patternIds, indexer, deps);
    for (const id of patternIds) {
      if (!knownPatterns.has(id)) {
        addBlocker('UNKNOWN_PATTERN', `referenced UI pattern '${id}' is not registered in catalog`);
      }
    }

    if (typeof deps.runStaticCheck === 'function') {
      let extraFindings;
      try {
        extraFindings = deps.runStaticCheck(input.files);
      } catch (err) {
        throw new AiContributionError('CHECK_RUNNER_FAILED', `external static check failed: ${err.message}`, { cause: err });
      }
      if (!Array.isArray(extraFindings)) {
        throw new AiContributionError('CHECK_RUNNER_FAILED', 'external static check must return an array of findings');
      }
      for (const item of extraFindings) {
        addBlocker('STATIC_CHECK', typeof item === 'string' ? item : JSON.stringify(item));
      }
    }

    return {
      changeId: input.changeId.trim(),
      approved: blockers.length === 0,
      checkedFiles: input.files.length,
      findings,
      blockers,
    };
  }
}

/** Runs a fixed 12-case evaluation comparing tests-only baseline approval to full AiContributionReviewGate. */
export function evaluateAiContributionSuite() {
  const idx = new UIPatternIndexer();
  idx.addPattern({ id: 'pat-grid-web', title: 'Data Grid', platform: 'web', category: 'table' });
  const gate = new AiContributionReviewGate();

  const base = {
    aiAssisted: true,
    reviewerAcknowledged: true,
    changedLines: 90,
    files: ['src/InventoryService.cs', 'wwwroot/js/grid.js'],
    patternIds: ['pat-grid-web'],
    diffText: '+ var cmd = new SqlCommand("SELECT id FROM items WHERE id = @id", conn);',
    testsAdded: 2,
    testsPassed: true,
  };

  const cases = [
    { ...base, changeId: 'c1', expectedApproved: true },
    { ...base, changeId: 'c2', aiAssisted: false, reviewerAcknowledged: false, expectedApproved: true },
    { ...base, changeId: 'c3', changedLines: 400, expectedApproved: true },
    { ...base, changeId: 'c4', testsPassed: false, expectedApproved: false },
    { ...base, changeId: 'c5', reviewerAcknowledged: false, expectedApproved: false },
    { ...base, changeId: 'c6', testsAdded: 0, expectedApproved: false },
    { ...base, changeId: 'c7', changedLines: 401, expectedApproved: false },
    { ...base, changeId: 'c8', diffText: '+ var q = "SELECT * FROM items WHERE sku = " + sku;', expectedApproved: false },
    { ...base, changeId: 'c9', diffText: '+ cell.innerHTML = row.label;', expectedApproved: false },
    { ...base, changeId: 'c10', diffText: '+ const cs = "Server=db;Password=secret99;";', expectedApproved: false },
    { ...base, changeId: 'c11', diffText: '+ test.skip("stock check", () => {});', expectedApproved: false },
    { ...base, changeId: 'c12', patternIds: ['pat-missing'], expectedApproved: false },
  ];

  let baselinePassed = 0;
  let gatedPassed = 0;
  for (const c of cases) {
    if (Boolean(c.testsPassed) === c.expectedApproved) baselinePassed += 1;
    if (gate.reviewContribution(c, idx).approved === c.expectedApproved) gatedPassed += 1;
  }
  return {
    totalCases: cases.length,
    baselinePassed,
    gatedPassed,
    gatedAccuracy: Number((gatedPassed / cases.length).toFixed(4)),
  };
}
