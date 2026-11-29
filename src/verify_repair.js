// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Soumya Debnath
//
// Verify-and-repair quality engine for ui-pattern-indexer.
// Scores output against a declarative rubric, executes iterative mechanical repairs,
// maintains an append-only JSONL ledger, and reports non-mechanical issues for human review.

import fs from 'node:fs';

const DEFAULT_RUBRIC_FILE = new URL('./rubric.json', import.meta.url);

function loadDefaultRubric() {
  try {
    const raw = fs.readFileSync(DEFAULT_RUBRIC_FILE, 'utf-8');
    return JSON.parse(raw);
  } catch {
    return {
      name: 'ui_pattern_output_rubric',
      version: '1.0.0',
      minPassingScore: 80,
      checks: [
        { id: 'schema_integrity', weight: 25, description: 'Top-level keys exist and match types' },
        { id: 'item_validity', weight: 35, description: 'Items have required fields and valid platform' },
        { id: 'facet_consistency', weight: 20, description: 'Facet counts match items' },
        { id: 'numeric_bounds', weight: 20, description: 'total and tookMs non-negative' },
      ],
    };
  }
}

export const defaultRubric = loadDefaultRubric();

export class OutputVerifier {
  constructor(rubric = null) {
    this.rubric = rubric || defaultRubric;
    this.minPassingScore = this.rubric.minPassingScore || 80;
  }

  verify(output) {
    if (!output || typeof output !== 'object' || Array.isArray(output)) {
      return {
        score: 0,
        passed: false,
        checkResults: {
          schema_integrity: { score: 0, max: 25, passed: false, reason: 'Output must be a non-null object' },
          item_validity: { score: 0, max: 35, passed: false, reason: 'No valid items found' },
          facet_consistency: { score: 0, max: 20, passed: false, reason: 'Missing facets' },
          numeric_bounds: { score: 0, max: 20, passed: false, reason: 'Invalid numeric fields' },
        },
        nonMechanicalIssues: ['Output payload is null or not a valid object.'],
      };
    }

    const checkResults = {};
    const nonMechanicalIssues = [];
    let totalScore = 0;

    // 1. Schema Integrity (weight: 25)
    let schemaScore = 25;
    const schemaFaults = [];
    if (typeof output.total !== 'number') {
      schemaScore -= 7;
      schemaFaults.push('Missing or non-number "total"');
    }
    if (!Array.isArray(output.items)) {
      schemaScore -= 10;
      schemaFaults.push('Missing or non-array "items"');
    }
    if (!output.facets || typeof output.facets !== 'object' || Array.isArray(output.facets)) {
      schemaScore -= 5;
      schemaFaults.push('Missing or invalid "facets" object');
    }
    if (typeof output.tookMs !== 'number') {
      schemaScore -= 3;
      schemaFaults.push('Missing or non-number "tookMs"');
    }
    schemaScore = Math.max(0, schemaScore);
    checkResults.schema_integrity = {
      score: schemaScore,
      max: 25,
      passed: schemaScore === 25,
      faults: schemaFaults,
    };
    totalScore += schemaScore;

    // 2. Item Validity (weight: 35)
    const items = Array.isArray(output.items) ? output.items : [];
    let itemScore = 35;
    const itemFaults = [];

    if (items.length === 0 && output.total > 0) {
      itemScore -= 15;
      itemFaults.push('Total indicates items exist but items array is empty');
    }

    const validPlatforms = new Set(['ios', 'android', 'web']);
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item || typeof item !== 'object') {
        itemScore -= 10;
        nonMechanicalIssues.push(`Item at index ${i} is not a valid object.`);
        continue;
      }

      // Non-mechanical faults: missing id or missing title
      if (!item.id || typeof item.id !== 'string' || !item.id.trim()) {
        itemScore -= 8;
        nonMechanicalIssues.push(`Item at index ${i} is missing required string "id".`);
      }
      if (!item.title || typeof item.title !== 'string' || !item.title.trim()) {
        itemScore -= 7;
        nonMechanicalIssues.push(`Item "${item.id || i}" is missing required string "title".`);
      }

      // Platform check
      if (!item.platform || !validPlatforms.has(String(item.platform).toLowerCase().trim())) {
        itemScore -= 5;
        itemFaults.push(`Item "${item.id || i}" has invalid platform: "${item.platform}".`);
      }

      if (!Array.isArray(item.components)) {
        itemScore -= 2;
        itemFaults.push(`Item "${item.id || i}" components is not an array.`);
      }
      if (!Array.isArray(item.tags)) {
        itemScore -= 2;
        itemFaults.push(`Item "${item.id || i}" tags is not an array.`);
      }
    }
    itemScore = Math.max(0, itemScore);
    checkResults.item_validity = {
      score: itemScore,
      max: 35,
      passed: itemScore >= 30,
      faults: itemFaults,
    };
    totalScore += itemScore;

    // 3. Facet Consistency (weight: 20)
    let facetScore = 20;
    const facetFaults = [];
    if (!output.facets || typeof output.facets !== 'object') {
      facetScore = 0;
      facetFaults.push('Facets structure missing completely');
    } else {
      const facets = output.facets;
      const expectedPlatforms = {};
      const expectedCategories = {};
      for (const item of items) {
        if (item && item.platform) {
          const p = String(item.platform).toLowerCase().trim();
          expectedPlatforms[p] = (expectedPlatforms[p] || 0) + 1;
        }
        if (item && item.category) {
          const c = String(item.category).toLowerCase().trim();
          expectedCategories[c] = (expectedCategories[c] || 0) + 1;
        }
      }

      // Validate platform counts
      if (facets.platforms) {
        for (const [p, count] of Object.entries(expectedPlatforms)) {
          if (facets.platforms[p] !== count) {
            facetScore -= 4;
            facetFaults.push(`Platform facet mismatch for "${p}": expected ${count}, got ${facets.platforms[p]}`);
          }
        }
      } else {
        facetScore -= 10;
        facetFaults.push('Missing facets.platforms');
      }

      // Validate category counts
      if (facets.categories) {
        for (const [c, count] of Object.entries(expectedCategories)) {
          if (facets.categories[c] !== count) {
            facetScore -= 4;
            facetFaults.push(`Category facet mismatch for "${c}": expected ${count}, got ${facets.categories[c]}`);
          }
        }
      } else {
        facetScore -= 10;
        facetFaults.push('Missing facets.categories');
      }
    }
    facetScore = Math.max(0, facetScore);
    checkResults.facet_consistency = {
      score: facetScore,
      max: 20,
      passed: facetScore >= 16,
      faults: facetFaults,
    };
    totalScore += facetScore;

    // 4. Numeric Bounds (weight: 20)
    let numericScore = 20;
    const numericFaults = [];
    if (typeof output.total !== 'number' || output.total < 0) {
      numericScore -= 8;
      numericFaults.push('total must be a non-negative number');
    }
    if (typeof output.total === 'number' && items.length > 0 && output.total < items.length) {
      numericScore -= 6;
      numericFaults.push('total cannot be less than returned items length');
    }
    if (typeof output.tookMs !== 'number' || output.tookMs < 0) {
      numericScore -= 6;
      numericFaults.push('tookMs must be a non-negative number');
    }
    numericScore = Math.max(0, numericScore);
    checkResults.numeric_bounds = {
      score: numericScore,
      max: 20,
      passed: numericScore === 20,
      faults: numericFaults,
    };
    totalScore += numericScore;

    return {
      score: totalScore,
      passed: totalScore >= this.minPassingScore,
      checkResults,
      nonMechanicalIssues,
    };
  }
}

export class OutputRepairLoop {
  constructor(verifier = null, options = {}) {
    this.verifier = verifier || new OutputVerifier();
    this.maxRounds = options.maxRounds || 3;
  }

  repair(output) {
    if (!output || typeof output !== 'object') {
      return {
        output,
        rounds: 0,
        passed: false,
        score: 0,
        ledger: [JSON.stringify({ round: 0, error: 'Cannot repair non-object payload' })],
        reportedIssues: ['Cannot repair null or non-object payload.'],
      };
    }

    // Deep copy to prevent side-effects on original input
    let current = JSON.parse(JSON.stringify(output));
    const ledger = [];
    let round = 0;
    let lastVerification = null;

    while (round < this.maxRounds) {
      round++;
      lastVerification = this.verifier.verify(current);

      const fixesApplied = [];

      // If already passed and no mechanical repairs needed
      if (lastVerification.passed && round === 1 && !this._hasMechanicalDefects(current)) {
        const entry = {
          round,
          timestamp: new Date().toISOString(),
          score: lastVerification.score,
          passed: true,
          fixesApplied: [],
          nonMechanicalIssues: lastVerification.nonMechanicalIssues,
        };
        ledger.push(JSON.stringify(entry));
        break;
      }

      // Mechanical Fix 1: Ensure top-level structure
      if (typeof current.total !== 'number' || current.total < 0) {
        const newTotal = Array.isArray(current.items) ? current.items.length : 0;
        fixesApplied.push(`Set total from ${current.total} to ${newTotal}`);
        current.total = newTotal;
      }
      if (!Array.isArray(current.items)) {
        fixesApplied.push('Initialized items array to []');
        current.items = [];
      }
      if (typeof current.tookMs !== 'number' || current.tookMs < 0) {
        fixesApplied.push(`Normalized tookMs from ${current.tookMs} to 0`);
        current.tookMs = 0;
      }

      // Mechanical Fix 2: Normalize item fields
      const validPlatformMap = {
        ios: 'ios',
        iphone: 'ios',
        ipad: 'ios',
        apple: 'ios',
        android: 'android',
        google: 'android',
        web: 'web',
        browser: 'web',
        desktop: 'web',
      };

      for (const item of current.items) {
        if (!item || typeof item !== 'object') continue;

        // Casing and whitespace normalization on platform
        if (item.platform && typeof item.platform === 'string') {
          const raw = item.platform.trim().toLowerCase();
          if (validPlatformMap[raw]) {
            if (item.platform !== validPlatformMap[raw]) {
              fixesApplied.push(`Normalized platform "${item.platform}" to "${validPlatformMap[raw]}"`);
              item.platform = validPlatformMap[raw];
            }
          }
        }

        // Category default
        if (!item.category || typeof item.category !== 'string') {
          item.category = 'general';
          fixesApplied.push(`Defaulted category on "${item.id || 'item'}" to "general"`);
        } else {
          item.category = item.category.trim().toLowerCase();
        }

        // Components & tags array normalization
        if (!Array.isArray(item.components)) {
          item.components = [];
          fixesApplied.push(`Initialized components array on "${item.id || 'item'}"`);
        } else {
          item.components = [...new Set(item.components.map(c => String(c).trim().toLowerCase()))];
        }

        if (!Array.isArray(item.tags)) {
          item.tags = [];
          fixesApplied.push(`Initialized tags array on "${item.id || 'item'}"`);
        } else {
          item.tags = [...new Set(item.tags.map(t => String(t).trim().toLowerCase()))];
        }

        if (!item.metadata || typeof item.metadata !== 'object') {
          item.metadata = {};
        }
      }

      // Mechanical Fix 3: Recompute facets from normalized items
      const recomputedFacets = this._computeFacets(current.items);
      current.facets = recomputedFacets;
      fixesApplied.push('Recomputed aggregated facet counts from items');

      // Adjust total if items exceed total
      if (current.items.length > current.total) {
        fixesApplied.push(`Updated total to match item count: ${current.items.length}`);
        current.total = current.items.length;
      }

      // Re-verify after applying mechanical fixes
      const postFixVerification = this.verifier.verify(current);
      const entry = {
        round,
        timestamp: new Date().toISOString(),
        scoreBefore: lastVerification.score,
        scoreAfter: postFixVerification.score,
        passed: postFixVerification.passed,
        fixesApplied,
        nonMechanicalIssues: postFixVerification.nonMechanicalIssues,
      };
      ledger.push(JSON.stringify(entry));
      lastVerification = postFixVerification;

      if (postFixVerification.passed || fixesApplied.length === 0) {
        break;
      }
    }

    return {
      output: current,
      rounds: round,
      passed: lastVerification.passed,
      score: lastVerification.score,
      ledger,
      reportedIssues: lastVerification.nonMechanicalIssues,
    };
  }

  _hasMechanicalDefects(output) {
    if (typeof output.total !== 'number' || output.total < 0) return true;
    if (typeof output.tookMs !== 'number' || output.tookMs < 0) return true;
    if (!Array.isArray(output.items)) return true;
    if (!output.facets || typeof output.facets !== 'object') return true;

    for (const item of output.items) {
      if (!item || typeof item !== 'object') continue;
      if (item.platform && item.platform !== item.platform.trim().toLowerCase()) return true;
      if (!Array.isArray(item.components) || !Array.isArray(item.tags)) return true;
    }
    return false;
  }

  _computeFacets(items) {
    const counts = {
      platforms: {},
      categories: {},
      components: {},
      tags: {},
    };

    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      if (item.platform) {
        counts.platforms[item.platform] = (counts.platforms[item.platform] || 0) + 1;
      }
      if (item.category) {
        counts.categories[item.category] = (counts.categories[item.category] || 0) + 1;
      }
      if (Array.isArray(item.components)) {
        for (const comp of item.components) {
          counts.components[comp] = (counts.components[comp] || 0) + 1;
        }
      }
      if (Array.isArray(item.tags)) {
        for (const tag of item.tags) {
          counts.tags[tag] = (counts.tags[tag] || 0) + 1;
        }
      }
    }

    return counts;
  }
}

export function verifyOutput(output, rubric = null) {
  const verifier = new OutputVerifier(rubric);
  return verifier.verify(output);
}

export function repairOutput(output, options = {}) {
  const loop = new OutputRepairLoop(null, options);
  return loop.repair(output);
}
