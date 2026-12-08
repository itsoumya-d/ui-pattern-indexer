// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Soumya Debnath

/** Coded validation, telemetry, and registry error for React/Go fullstack contract sync. */
export class ContractSyncError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = 'ContractSyncError';
    this.code = code;
  }
}

const VALID_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const INTEGER_GO_TYPES = new Set(['int', 'int32', 'int64', 'uint32', 'uint64']);

function toPascalCase(raw) {
  return String(raw).replace(/[^a-zA-Z0-9]+(.)/g, (_, c) => c.toUpperCase()).replace(/^./, (c) => c.toUpperCase());
}

function toCamelCase(raw) {
  const p = toPascalCase(raw);
  return p ? p[0].toLowerCase() + p.slice(1) : 'value';
}

function tsTypeFor(jsonType) {
  if (jsonType === 'int' || jsonType === 'number') return 'number';
  if (jsonType === 'boolean') return 'boolean';
  return 'string';
}

function validateSpecs(reactSpec, backendSpec) {
  if (!reactSpec || typeof reactSpec !== 'object' || !backendSpec || typeof backendSpec !== 'object') {
    throw new ContractSyncError('EMPTY_SPEC', 'reactSpec and backendSpec objects are required');
  }
  if (!String(reactSpec.featureName || '').trim() || !String(reactSpec.endpoint || '').trim()) {
    throw new ContractSyncError('EMPTY_SPEC', 'reactSpec.featureName and reactSpec.endpoint are required');
  }
  if (!String(backendSpec.serviceName || '').trim() || !String(backendSpec.endpoint || '').trim()) {
    throw new ContractSyncError('EMPTY_SPEC', 'backendSpec.serviceName and backendSpec.endpoint are required');
  }
  if (!Array.isArray(reactSpec.requiredFields) || reactSpec.requiredFields.length === 0) {
    throw new ContractSyncError('EMPTY_FIELDS', 'reactSpec.requiredFields must be non-empty');
  }
  if (!Array.isArray(backendSpec.fields) || backendSpec.fields.length === 0) {
    throw new ContractSyncError('EMPTY_FIELDS', 'backendSpec.fields must be non-empty');
  }
  const rm = String(reactSpec.method || 'GET').toUpperCase();
  const bm = String(backendSpec.method || 'GET').toUpperCase();
  if (!VALID_METHODS.has(rm) || !VALID_METHODS.has(bm)) {
    throw new ContractSyncError('INVALID_METHOD', `unsupported HTTP method: ${rm} / ${bm}`);
  }
}

/** Validates React frontend schemas, Go backend DTOs, and UI frame/p95 latency budgets. */
export class ContractSyncValidator {
  validateContract(reactSpec, backendSpec, perf = {}) {
    validateSpecs(reactSpec, backendSpec);
    const frameBudget = Number(reactSpec.frameBudgetMs ?? 16.0);
    const maxP95 = Number(backendSpec.maxP95Ms ?? 250.0);
    const renderFrameMs = Number(perf.renderFrameMs ?? 0);
    const backendP95Ms = Number(perf.backendP95Ms ?? 0);
    if (!Number.isFinite(renderFrameMs) || renderFrameMs < 0 || !Number.isFinite(backendP95Ms) || backendP95Ms < 0) {
      throw new ContractSyncError('INVALID_TELEMETRY', 'renderFrameMs and backendP95Ms must be finite >= 0');
    }

    const mismatches = [];
    if (reactSpec.endpoint !== backendSpec.endpoint || String(reactSpec.method || 'GET').toUpperCase() !== String(backendSpec.method || 'GET').toUpperCase()) {
      mismatches.push(`route mismatch: frontend ${reactSpec.method} ${reactSpec.endpoint} != backend ${backendSpec.method} ${backendSpec.endpoint}`);
    }

    const byName = new Map(backendSpec.fields.map((f) => [f.name, f]));
    for (const reqField of reactSpec.requiredFields) {
      const bf = byName.get(reqField.name);
      if (!bf) {
        mismatches.push(`missing required frontend field '${reqField.name}' in Go backend payload`);
        continue;
      }
      if (bf.jsonType !== reqField.type) {
        mismatches.push(`type mismatch on '${reqField.name}': React expects ${reqField.type}, backend emits ${bf.jsonType}`);
      }
      if (reqField.currency && (!INTEGER_GO_TYPES.has(bf.goType) || bf.jsonType !== 'int')) {
        mismatches.push(`currency field '${reqField.name}' must use integer minor-unit Go type (got ${bf.goType}/${bf.jsonType})`);
      }
    }

    const frameOverBudget = renderFrameMs > frameBudget;
    if (frameOverBudget) {
      mismatches.push(`renderFrameMs (${renderFrameMs}ms) exceeds ${frameBudget}ms UI frame budget`);
    }
    if (backendP95Ms > maxP95) {
      mismatches.push(`backendP95Ms (${backendP95Ms}ms) exceeds ${maxP95}ms p95 SLA`);
    }

    return {
      compatible: mismatches.length === 0,
      mismatches,
      frameOverBudget,
      renderFrameMs,
      backendP95Ms,
    };
  }

  compileContracts(reactSpec, backendSpec) {
    const check = this.validateContract(reactSpec, backendSpec);
    if (!check.compatible) {
      throw new ContractSyncError('CONTRACT_MISMATCH', check.mismatches.join('; '));
    }
    const name = toPascalCase(reactSpec.featureName);
    const byName = new Map(backendSpec.fields.map((f) => [f.name, f]));
    const tsLines = reactSpec.requiredFields.map((f) => `  ${toCamelCase(f.name)}: ${tsTypeFor(f.type)};`);
    const goLines = reactSpec.requiredFields.map((f) => {
      const bf = byName.get(f.name);
      return `\t${toPascalCase(f.name)} ${bf.goType} \`json:"${f.name}"\``;
    });

    return {
      fieldCount: reactSpec.requiredFields.length,
      reactHookTs: [
        `export interface ${name}DTO {\n${tsLines.join('\n')}\n}`,
        `export async function use${name}(baseUrl: string): Promise<${name}DTO> {\n  const r = await fetch(\`\${baseUrl}${reactSpec.endpoint}\`);\n  if (!r.ok) throw new Error(\`HTTP \${r.status}\`);\n  return r.json() as Promise<${name}DTO>;\n}`,
      ].join('\n\n'),
      goStruct: `type ${name}Response struct {\n${goLines.join('\n')}\n}`,
    };
  }

  async validateFromRegistry(contractId, loader) {
    if (!String(contractId || '').trim() || typeof loader !== 'function') {
      throw new ContractSyncError('EMPTY_SPEC', 'contractId and registry loader function are required');
    }
    let bundle;
    try {
      bundle = await loader(contractId);
    } catch (err) {
      throw new ContractSyncError('REGISTRY_UNAVAILABLE', `registry load failed: ${err.message}`, { cause: err });
    }
    return this.validateContract(bundle.reactSpec, bundle.backendSpec, bundle.perf);
  }
}

/** Measures 12 fullstack contract and 16ms frame-budget cases against a naive route-only baseline. */
export function evaluateContractSyncSuite() {
  const reactBase = {
    featureName: 'OrderCheckoutSummary',
    endpoint: '/api/v1/checkout/summary',
    method: 'GET',
    frameBudgetMs: 16.0,
    requiredFields: [
      { name: 'order_id', type: 'string', currency: false },
      { name: 'total_cents', type: 'int', currency: true },
    ],
  };
  const goBase = {
    serviceName: 'checkout-go-svc',
    endpoint: '/api/v1/checkout/summary',
    method: 'GET',
    maxP95Ms: 120,
    fields: [
      { name: 'order_id', goType: 'string', jsonType: 'string', currency: false },
      { name: 'total_cents', goType: 'int64', jsonType: 'int', currency: true },
    ],
  };
  const cases = [
    { expectOk: true, r: reactBase, b: goBase, p: { renderFrameMs: 8, backendP95Ms: 40 } },
    { expectOk: true, r: reactBase, b: goBase, p: { renderFrameMs: 16.0, backendP95Ms: 120.0 } },
    { expectOk: true, r: reactBase, b: goBase, p: { renderFrameMs: 4.2, backendP95Ms: 19.5 } },
    { expectOk: true, r: reactBase, b: goBase, p: { renderFrameMs: 15.9, backendP95Ms: 99.0 } },
    { expectOk: false, r: reactBase, b: { ...goBase, endpoint: '/api/v2/checkout' }, p: { renderFrameMs: 8, backendP95Ms: 40 } },
    { expectOk: false, r: reactBase, b: { ...goBase, method: 'POST' }, p: { renderFrameMs: 8, backendP95Ms: 40 } },
    { expectOk: false, r: reactBase, b: { ...goBase, fields: [goBase.fields[0]] }, p: { renderFrameMs: 8, backendP95Ms: 40 } },
    { expectOk: false, r: reactBase, b: { ...goBase, fields: [goBase.fields[0], { name: 'total_cents', goType: 'float64', jsonType: 'number', currency: true }] }, p: { renderFrameMs: 8, backendP95Ms: 40 } },
    { expectOk: false, r: reactBase, b: { ...goBase, fields: [{ name: 'order_id', goType: 'int64', jsonType: 'int', currency: false }, goBase.fields[1]] }, p: { renderFrameMs: 8, backendP95Ms: 40 } },
    { expectOk: false, r: reactBase, b: goBase, p: { renderFrameMs: 16.1, backendP95Ms: 40 } },
    { expectOk: false, r: reactBase, b: goBase, p: { renderFrameMs: 24.5, backendP95Ms: 40 } },
    { expectOk: false, r: reactBase, b: goBase, p: { renderFrameMs: 8, backendP95Ms: 121.0 } },
  ];

  const validator = new ContractSyncValidator();
  let baselineMatched = 0;
  let guardedMatched = 0;
  let framesOver16MsBaseline = 0;
  let framesOver16MsGuarded = 0;
  for (const tc of cases) {
    // Naive baseline only checks endpoint string equality and allows frames > 16ms and schema drift.
    const naiveOk = tc.r.endpoint === tc.b.endpoint;
    if (naiveOk === tc.expectOk) baselineMatched += 1;
    if (naiveOk && tc.p.renderFrameMs > 16.0) framesOver16MsBaseline += 1;

    const guarded = validator.validateContract(tc.r, tc.b, tc.p);
    if (guarded.compatible === tc.expectOk) guardedMatched += 1;
    if (guarded.compatible && tc.p.renderFrameMs > 16.0) framesOver16MsGuarded += 1;
  }
  return {
    totalCases: cases.length,
    baselineMatched,
    guardedMatched,
    framesOver16MsBaseline,
    framesOver16MsGuarded,
  };
}
