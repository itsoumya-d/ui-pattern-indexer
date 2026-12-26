// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Soumya Debnath

const REQUIRED_BREAKPOINTS = ['mobile', 'tablet', 'desktop'];
const REQUIRED_API_STATES = ['loading', 'empty', 'error', 'success'];
const HEX_RE = /^#([0-9a-fA-F]{6})$/;

export class ResponsiveContractError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ResponsiveContractError';
    this.code = code;
  }
}

function luminance(hex) {
  const m = HEX_RE.exec(hex);
  if (!m) {
    throw new ResponsiveContractError('INVALID_HEX', `Invalid hex color '${hex}': expected #RRGGBB.`);
  }
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(m[1].slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function computeContrastRatio(fgHex, bgHex) {
  const l1 = luminance(fgHex);
  const l2 = luminance(bgHex);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

export class ResponsiveA11yContract {
  constructor({ maxFrameMs = 16, minTouchTargetPx = 44, minContrast = 4.5, minLargeContrast = 3.0 } = {}) {
    if (!Number.isFinite(maxFrameMs) || maxFrameMs <= 0) {
      throw new ResponsiveContractError('INVALID_POLICY', 'maxFrameMs must be a finite positive number.');
    }
    if (!Number.isFinite(minTouchTargetPx) || minTouchTargetPx <= 0) {
      throw new ResponsiveContractError('INVALID_POLICY', 'minTouchTargetPx must be a finite positive number.');
    }
    if (!Number.isFinite(minContrast) || minContrast < 1 || !Number.isFinite(minLargeContrast) || minLargeContrast < 1) {
      throw new ResponsiveContractError('INVALID_POLICY', 'Contrast thresholds must be >= 1.');
    }
    this.maxFrameMs = maxFrameMs;
    this.minTouchTargetPx = minTouchTargetPx;
    this.minContrast = minContrast;
    this.minLargeContrast = minLargeContrast;
  }

  validate(spec, deps = {}) {
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
      throw new ResponsiveContractError('MALFORMED_SPEC', 'Component spec must be a non-null object.');
    }
    if (typeof spec.componentId !== 'string' || !spec.componentId.trim()) {
      throw new ResponsiveContractError('EMPTY_INPUT', 'componentId must be a non-empty string.');
    }
    if (!Array.isArray(spec.breakpoints) || spec.breakpoints.length === 0) {
      throw new ResponsiveContractError('EMPTY_INPUT', 'breakpoints must be a non-empty array.');
    }
    if (!Number.isFinite(spec.renderTimeMs) || spec.renderTimeMs < 0) {
      throw new ResponsiveContractError('MALFORMED_SPEC', 'renderTimeMs must be a finite non-negative number.');
    }
    if (!Number.isFinite(spec.touchTargetPx) || spec.touchTargetPx < 0) {
      throw new ResponsiveContractError('MALFORMED_SPEC', 'touchTargetPx must be a finite non-negative number.');
    }

    const violations = [];
    const seenBp = new Set();
    for (const bp of spec.breakpoints) {
      if (!bp || typeof bp.name !== 'string' || !Number.isFinite(bp.viewportPx) || bp.viewportPx <= 0 || !Number.isFinite(bp.contentPx) || bp.contentPx < 0) {
        throw new ResponsiveContractError('MALFORMED_SPEC', 'Each breakpoint needs name, viewportPx > 0, and contentPx >= 0.');
      }
      seenBp.add(bp.name);
      if (bp.contentPx > bp.viewportPx) {
        violations.push(`overflow:${bp.name}:${bp.contentPx}>${bp.viewportPx}`);
      }
    }
    for (const req of REQUIRED_BREAKPOINTS) {
      if (!seenBp.has(req)) violations.push(`missing_breakpoint:${req}`);
    }

    const apiStates = spec.apiStates && typeof spec.apiStates === 'object' ? spec.apiStates : {};
    for (const st of REQUIRED_API_STATES) {
      if (apiStates[st] !== true) violations.push(`missing_api_state:${st}`);
    }

    if (!(typeof spec.label === 'string' && spec.label.trim()) && !(typeof spec.ariaLabel === 'string' && spec.ariaLabel.trim())) {
      violations.push('missing_accessible_label');
    }
    if (!spec.semanticRole || typeof spec.semanticRole !== 'string' || !spec.semanticRole.trim()) {
      violations.push('missing_semantic_role');
    }
    if (spec.touchTargetPx < this.minTouchTargetPx) {
      violations.push(`touch_target_small:${spec.touchTargetPx}<${this.minTouchTargetPx}`);
    }
    if (spec.renderTimeMs > this.maxFrameMs) {
      violations.push(`frame_budget_exceeded:${spec.renderTimeMs}>${this.maxFrameMs}`);
    }

    const ratio = computeContrastRatio(spec.foregroundHex, spec.backgroundHex);
    const minReq = spec.largeText ? this.minLargeContrast : this.minContrast;
    if (ratio < minReq) {
      violations.push(`low_contrast:${ratio.toFixed(2)}<${minReq.toFixed(1)}`);
    }

    if (spec.apiEndpoint) {
      if (deps.fetchApiContract) {
        let contract;
        try {
          contract = deps.fetchApiContract(spec.apiEndpoint);
        } catch (err) {
          throw new ResponsiveContractError('API_CONTRACT_FAILED', `Contract check failed for '${spec.apiEndpoint}': ${err.message}`);
        }
        if (!contract || !Array.isArray(contract.fields)) {
          throw new ResponsiveContractError('API_CONTRACT_FAILED', `Malformed API contract for '${spec.apiEndpoint}'.`);
        }
        const bound = new Set(Array.isArray(spec.boundFields) ? spec.boundFields : []);
        for (const reqField of contract.fields) {
          if (!bound.has(reqField)) violations.push(`unbound_api_field:${reqField}`);
        }
      }
    }

    return {
      componentId: spec.componentId.trim(),
      passed: violations.length === 0,
      contrastRatio: Number(ratio.toFixed(2)),
      renderTimeMs: spec.renderTimeMs,
      violations,
    };
  }
}

export function evaluateResponsiveContractSuite() {
  const base = (over = {}) => ({
    componentId: 'catalog-card',
    breakpoints: [
      { name: 'mobile', viewportPx: 360, contentPx: 360 },
      { name: 'tablet', viewportPx: 768, contentPx: 720 },
      { name: 'desktop', viewportPx: 1280, contentPx: 1200 },
    ],
    apiStates: { loading: true, empty: true, error: true, success: true },
    label: 'Inspect item',
    semanticRole: 'button',
    touchTargetPx: 48,
    renderTimeMs: 9.4,
    foregroundHex: '#111111',
    backgroundHex: '#ffffff',
    ...over,
  });
  const cases = [
    [base(), true],
    [base({ touchTargetPx: 44, renderTimeMs: 16, foregroundHex: '#767676' }), true],
    [base({ breakpoints: [{ name: 'mobile', viewportPx: 360, contentPx: 410 }, { name: 'tablet', viewportPx: 768, contentPx: 720 }, { name: 'desktop', viewportPx: 1280, contentPx: 1200 }] }), false],
    [base({ breakpoints: [{ name: 'mobile', viewportPx: 360, contentPx: 360 }] }), false],
    [base({ apiStates: { loading: true, empty: false, error: true, success: true } }), false],
    [base({ apiStates: { loading: true, empty: true, error: false, success: true } }), false],
    [base({ label: '', ariaLabel: '' }), false],
    [base({ semanticRole: '' }), false],
    [base({ touchTargetPx: 36 }), false],
    [base({ renderTimeMs: 18.5 }), false],
    [base({ foregroundHex: '#777777' }), false],
    [base({ foregroundHex: '#aaaaaa', largeText: true }), false],
  ];
  const checker = new ResponsiveA11yContract();
  const baselinePassed = cases.filter(([spec, exp]) => Boolean(spec.componentId && spec.breakpoints.length > 0) === exp).length;
  const contractPassed = cases.filter(([spec, exp]) => checker.validate(spec).passed === exp).length;
  return { totalCases: cases.length, baselinePassed, contractPassed };
}
