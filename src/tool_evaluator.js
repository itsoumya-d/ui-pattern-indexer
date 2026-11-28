// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Soumya Debnath

export class ToolEvaluationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ToolEvaluationError';
  }
}

const DEFAULT_WEIGHTS = {
  cost: 0.35,
  maintenance: 0.25,
  accessibility: 0.20,
  footprint: 0.20,
};

const PERMISSIVE_LICENSES = new Set([
  'MIT',
  'Apache-2.0',
  'BSD-3-Clause',
  'BSD-2-Clause',
  'ISC',
]);

export class ToolEvaluationEngine {
  constructor(options = {}) {
    this.weights = this._normalizeWeights(options.weights || DEFAULT_WEIGHTS);
  }

  _normalizeWeights(w) {
    if (!w || typeof w !== 'object') {
      throw new ToolEvaluationError('Malformed criteria configuration: weights must be an object');
    }
    const keys = ['cost', 'maintenance', 'accessibility', 'footprint'];
    let sum = 0;
    const normalized = {};

    for (const k of keys) {
      const val = w[k] !== undefined ? w[k] : DEFAULT_WEIGHTS[k];
      if (typeof val !== 'number' || isNaN(val) || val < 0) {
        throw new ToolEvaluationError(`Malformed criteria configuration: weight '${k}' must be a non-negative number`);
      }
      if (val > 100) {
        throw new ToolEvaluationError(`Boundary limit exceeded: weight '${k}' exceeds maximum allowed limit 100`);
      }
      normalized[k] = val;
      sum += val;
    }

    if (sum === 0) {
      throw new ToolEvaluationError('Malformed criteria configuration: total weight sum cannot be zero');
    }

    for (const k of keys) {
      normalized[k] = normalized[k] / sum;
    }

    return normalized;
  }

  validateCandidates(candidates) {
    if (!candidates || !Array.isArray(candidates)) {
      throw new ToolEvaluationError('Invalid candidate payload: candidates must be a non-empty array');
    }
    if (candidates.length === 0) {
      throw new ToolEvaluationError('Empty candidate list: at least one tool candidate is required');
    }

    for (const [idx, c] of candidates.entries()) {
      if (!c || typeof c !== 'object') {
        throw new ToolEvaluationError(`Invalid candidate at index ${idx}: must be an object`);
      }
      if (!c.id || typeof c.id !== 'string') {
        throw new ToolEvaluationError(`Missing required schema in candidate at index ${idx}: 'id' is required`);
      }
      if (!c.name || typeof c.name !== 'string') {
        throw new ToolEvaluationError(`Missing required schema in candidate at index ${idx}: 'name' is required`);
      }
      if (!c.license || typeof c.license !== 'string') {
        throw new ToolEvaluationError(`Missing required schema in candidate at index ${idx}: 'license' is required`);
      }
      if (typeof c.buildCostWeeks !== 'number' || isNaN(c.buildCostWeeks) || c.buildCostWeeks < 0) {
        throw new ToolEvaluationError(`Missing or negative cost schema in candidate '${c.id}': buildCostWeeks must be >= 0`);
      }
      if (typeof c.integrationCostWeeks !== 'number' || isNaN(c.integrationCostWeeks) || c.integrationCostWeeks < 0) {
        throw new ToolEvaluationError(`Missing or negative cost schema in candidate '${c.id}': integrationCostWeeks must be >= 0`);
      }
      if (c.buildCostWeeks > 520 || c.integrationCostWeeks > 520) {
        throw new ToolEvaluationError(`Boundary limit exceeded: estimated weeks for candidate '${c.id}' exceeds limit 520`);
      }
    }
  }

  evaluate(candidates, overrideWeights = null) {
    this.validateCandidates(candidates);
    const weights = overrideWeights ? this._normalizeWeights(overrideWeights) : this.weights;

    const scored = candidates.map(c => {
      const risks = [];

      // 1. Cost Efficiency (0.0 to 1.0)
      const tcoBuy = c.integrationCostWeeks + (c.annualMaintenanceWeeks || 2);
      const tcoBuild = c.buildCostWeeks + 4; // base in-house maintenance allowance
      const costAdvantage = (tcoBuild - tcoBuy) / Math.max(tcoBuild, 1);
      const costScore = Math.max(0, Math.min(1, 0.5 + costAdvantage * 0.5));

      if (tcoBuy > tcoBuild * 1.2) {
        risks.push('High integration/adoption overhead relative to in-house build');
      }

      // 2. Maintenance & Community (0.0 to 1.0)
      let maintScore = 0.7;
      if (c.monthlyDownloads && c.monthlyDownloads > 10000) maintScore += 0.2;
      if (c.lastCommitDaysAgo !== undefined) {
        if (c.lastCommitDaysAgo > 180) {
          maintScore -= 0.4;
          risks.push('Upstream package appears dormant (>180 days since commit)');
        } else if (c.lastCommitDaysAgo < 30) {
          maintScore += 0.1;
        }
      }
      maintScore = Math.max(0, Math.min(1, maintScore));

      // 3. Accessibility & Quality (0.0 to 1.0)
      let a11yScore = c.wcagComplianceScore !== undefined ? Number(c.wcagComplianceScore) : 0.8;
      if (isNaN(a11yScore) || a11yScore < 0 || a11yScore > 1) {
        throw new ToolEvaluationError(`Boundary limit error: candidate '${c.id}' wcagComplianceScore must be between 0 and 1`);
      }
      if (a11yScore < 0.7) {
        risks.push('Sub-par accessibility compliance score (< 0.7)');
      }

      // 4. Bundle Footprint & License
      let footprintScore = 0.8;
      if (c.bundleKb !== undefined) {
        if (c.bundleKb > 150) {
          footprintScore -= 0.3;
          risks.push(`Heavy bundle size impact (${c.bundleKb} KB)`);
        } else if (c.bundleKb < 25) {
          footprintScore += 0.2;
        }
      }
      if (!PERMISSIVE_LICENSES.has(c.license)) {
        footprintScore -= 0.2;
        risks.push(`Non-standard or restrictive license: ${c.license}`);
      }
      footprintScore = Math.max(0, Math.min(1, footprintScore));

      // Composite score
      const totalScore = Number((
        costScore * weights.cost +
        maintScore * weights.maintenance +
        a11yScore * weights.accessibility +
        footprintScore * weights.footprint
      ).toFixed(4));

      return {
        id: c.id,
        name: c.name,
        score: totalScore,
        costAdvantage: Number(costAdvantage.toFixed(3)),
        tcoBuyWeeks: tcoBuy,
        tcoBuildWeeks: tcoBuild,
        risks,
        metrics: {
          costScore: Number(costScore.toFixed(3)),
          maintenanceScore: Number(maintScore.toFixed(3)),
          accessibilityScore: Number(a11yScore.toFixed(3)),
          footprintScore: Number(footprintScore.toFixed(3)),
        },
      };
    });

    scored.sort((a, b) => b.score - a.score);
    const best = scored[0];

    // Determine final build-versus-buy recommendation
    let decision = 'BUY';
    let justification = '';

    if (best.score < 0.45 || best.tcoBuyWeeks > best.tcoBuildWeeks * 1.15) {
      decision = 'BUILD';
      justification = `Recommend in-house BUILD: tool adoption cost (${best.tcoBuyWeeks}w) exceeds or yields lower value than building custom (${best.tcoBuildWeeks}w).`;
    } else if (best.score >= 0.65 && best.tcoBuyWeeks < best.tcoBuildWeeks) {
      decision = 'BUY';
      justification = `Recommend BUY/ADOPT tool '${best.name}': score ${best.score} provides ${Math.round(best.costAdvantage * 100)}% cost advantage over building in-house.`;
    } else {
      decision = 'NEUTRAL';
      justification = `NEUTRAL trade-off: '${best.name}' achieves comparable cost/benefit profile to in-house custom build.`;
    }

    return {
      candidatesEvaluated: scored.length,
      bestCandidate: best,
      rankings: scored,
      recommendation: {
        decision,
        justification,
        leadCandidateId: best.id,
        leadScore: best.score,
        riskFactors: best.risks,
      },
    };
  }
}
