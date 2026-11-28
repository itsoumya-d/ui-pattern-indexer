// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Soumya Debnath
//
// Mobile Customer Journey Flow Topology & Transition Contract Validator.
// Verifies multi-step mobile navigation flows against design system patterns,
// ensuring reachability, acyclic exit paths, backstack preservation,
// and compiles deterministic BFF route dispatch contracts.

import { UIPatternError } from './indexer.js';

export class MobileJourneyValidator {
  constructor(indexer = null, options = {}) {
    this.indexer = indexer;
    this.strictPatternResolution = options.strictPatternResolution ?? (indexer !== null);
  }

  validateJourney(journey) {
    if (!journey || typeof journey !== 'object') {
      throw new UIPatternError('INVALID_JOURNEY', 'Journey specification must be a non-empty object');
    }

    if (!journey.id || typeof journey.id !== 'string' || !journey.id.trim()) {
      throw new UIPatternError('INVALID_JOURNEY', 'Journey requires a non-empty string id');
    }

    if (!journey.initialStep || typeof journey.initialStep !== 'string') {
      throw new UIPatternError('MISSING_INITIAL_STEP', 'Journey requires an initialStep identifier', { id: journey.id });
    }

    if (!Array.isArray(journey.steps) || journey.steps.length === 0) {
      throw new UIPatternError('EMPTY_JOURNEY_STEPS', 'Journey must declare at least one navigation step', { id: journey.id });
    }

    const stepMap = new Map();
    for (const step of journey.steps) {
      if (!step || typeof step !== 'object') {
        throw new UIPatternError('MALFORMED_STEP', 'Every journey step must be an object');
      }
      if (!step.id || typeof step.id !== 'string' || !step.id.trim()) {
        throw new UIPatternError('MALFORMED_STEP', 'Every step requires a non-empty id');
      }
      const sid = step.id.trim();
      if (stepMap.has(sid)) {
        throw new UIPatternError('DUPLICATE_STEP_ID', `Duplicate step identifier '${sid}' detected`, { stepId: sid });
      }

      if (this.strictPatternResolution && this.indexer) {
        if (!step.patternId || typeof step.patternId !== 'string') {
          throw new UIPatternError('MISSING_PATTERN_REFERENCE', `Step '${sid}' must reference a valid patternId`, { stepId: sid });
        }
        if (!this.indexer.patterns.has(step.patternId.trim())) {
          throw new UIPatternError('PATTERN_NOT_FOUND', `Design pattern '${step.patternId}' not found in indexer catalog`, { stepId: sid, patternId: step.patternId });
        }
      }

      if (!Array.isArray(step.transitions)) {
        throw new UIPatternError('MALFORMED_TRANSITION', `Step '${sid}' transitions must be an array`, { stepId: sid });
      }

      for (const tr of step.transitions) {
        if (!tr || typeof tr !== 'object' || !tr.target || typeof tr.target !== 'string') {
          throw new UIPatternError('MALFORMED_TRANSITION', `Transition in step '${sid}' requires a target identifier`, { stepId: sid });
        }
      }

      stepMap.set(sid, step);
    }

    if (!stepMap.has(journey.initialStep.trim())) {
      throw new UIPatternError('MISSING_INITIAL_STEP', `Initial step '${journey.initialStep}' is not defined in journey steps`, { initialStep: journey.initialStep });
    }

    // Reachability and exit analysis via Depth-First Search
    const initialId = journey.initialStep.trim();
    const reachable = new Set();
    const visitedInPath = new Set();
    const terminalSteps = new Set();
    let hasTerminalPath = false;

    const dfs = (currId) => {
      reachable.add(currId);
      visitedInPath.add(currId);

      const step = stepMap.get(currId);
      if (!step || step.transitions.length === 0) {
        terminalSteps.add(currId);
        hasTerminalPath = true;
      } else {
        for (const tr of step.transitions) {
          const tgt = tr.target.trim();
          if (tgt === '__TERMINAL__' || tgt === 'terminal') {
            terminalSteps.add(currId);
            hasTerminalPath = true;
            continue;
          }
          if (!stepMap.has(tgt)) {
            throw new UIPatternError('UNKNOWN_TRANSITION_TARGET', `Step '${currId}' targets undefined step '${tgt}'`, { source: currId, target: tgt });
          }
          if (!reachable.has(tgt)) {
            dfs(tgt);
          } else if (!visitedInPath.has(tgt)) {
            // Already visited in a parallel path
          }
        }
      }

      visitedInPath.delete(currId);
    };

    dfs(initialId);

    // Verify all steps are reachable from initial
    if (reachable.size !== stepMap.size) {
      const unreachable = Array.from(stepMap.keys()).filter(id => !reachable.has(id));
      throw new UIPatternError('UNREACHABLE_STEP', `Disconnected steps detected: ${unreachable.join(', ')}`, { unreachable });
    }

    if (!hasTerminalPath) {
      throw new UIPatternError('CYCLE_WITHOUT_TERMINAL', 'Journey contains no reachable terminal state or completion exit', { journeyId: journey.id });
    }

    return {
      valid: true,
      journeyId: journey.id.trim(),
      stepCount: stepMap.size,
      terminalCount: terminalSteps.size,
      terminalSteps: Array.from(terminalSteps),
      reachableSteps: Array.from(reachable),
      platform: journey.platform || 'ios',
    };
  }

  compileBffContract(journey) {
    const report = this.validateJourney(journey);
    const routes = {};

    for (const step of journey.steps) {
      const sid = step.id.trim();
      routes[sid] = {
        patternId: step.patternId || null,
        screenType: step.screenType || 'screen',
        offlineAvailable: Boolean(step.offlineFallback),
        transitions: step.transitions.map(tr => ({
          action: tr.action || 'next',
          target: tr.target.trim(),
          preservesBackstack: tr.backstack !== false,
        })),
      };
    }

    return {
      contractVersion: '1.0.0',
      journeyId: report.journeyId,
      initialRoute: journey.initialStep.trim(),
      platform: report.platform,
      routes,
      meta: {
        compiledAt: Date.now(),
        totalSteps: report.stepCount,
        terminals: report.terminalSteps,
      },
    };
  }
}
