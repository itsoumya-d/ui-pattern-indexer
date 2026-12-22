// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Soumya Debnath

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROUTES_PATH = path.join(HERE, 'fixtures', 'ui-routes.json');

/** Coded adapter error across UI pattern indexing and admission guard CLI checks. */
export class AdmissionGuardAdapterError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = 'AdmissionGuardAdapterError';
    this.code = code;
  }
}

/** Loads and validates fixture UI route definitions from disk. */
export function loadUiRouteFixtures(filePath = DEFAULT_ROUTES_PATH) {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    throw new AdmissionGuardAdapterError('INVALID_FIXTURES', `Failed to read route fixtures: ${err.message}`, { cause: err });
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new AdmissionGuardAdapterError('EMPTY_INPUT', 'UI route fixtures must be a non-empty JSON array');
  }
  return parsed;
}

/** Verifies the UI pattern exists in UIPatternIndexer and normalizes the contract payload. */
export function compileRouteContract(indexer, route) {
  if (!route || typeof route !== 'object' || !route.contract || typeof route.contract !== 'object') {
    throw new AdmissionGuardAdapterError('MALFORMED_INPUT', 'Route entry must include a contract object');
  }
  const routeId = typeof route.id === 'string' ? route.id.trim() : '';
  const patternId = typeof route.patternId === 'string' ? route.patternId.trim() : '';
  const platform = typeof route.platform === 'string' ? route.platform.trim() : '';
  if (!routeId || !patternId || !platform) {
    throw new AdmissionGuardAdapterError('EMPTY_INPUT', 'Route requires non-empty id, patternId, and platform');
  }

  const matched = indexer.search({ platform, limit: 100 });
  const pattern = matched.items.find((item) => item.id === patternId);
  if (!pattern) {
    throw new AdmissionGuardAdapterError('MISSING_PATTERN', `Pattern '${patternId}' is not indexed for platform '${platform}'`);
  }

  const endpoint = typeof route.contract.endpoint === 'string' ? route.contract.endpoint.trim() : '';
  if (!endpoint || !route.contract.frontend_fields || !route.contract.backend_fields) {
    throw new AdmissionGuardAdapterError('MALFORMED_INPUT', `Route '${routeId}' contract requires endpoint, frontend_fields, and backend_fields`);
  }
  return { routeId, patternId: pattern.id, contract: route.contract };
}

/** Local schema-mirror check used only when no external guardRepoPath or cliCommand is supplied. */
function evaluateLocalFallback(contract) {
  const findings = [];
  const feMethod = String(contract.frontend_method || contract.method || '').toUpperCase();
  const beMethod = String(contract.backend_method || contract.method || '').toUpperCase();
  if (!String(contract.endpoint || '').startsWith('/') || feMethod !== beMethod) {
    findings.push({ rule_id: 'API-CTR-001', severity: 'HIGH', message: 'Route or method mismatch' });
  }
  for (const [k, feType] of Object.entries(contract.frontend_fields || {})) {
    if (!(k in (contract.backend_fields || {}))) {
      findings.push({ rule_id: 'API-CTR-002', severity: 'HIGH', message: `Missing backend field: ${k}` });
    } else if (String(feType) !== String(contract.backend_fields[k])) {
      findings.push({ rule_id: 'API-CTR-002', severity: 'HIGH', message: `Type mismatch on '${k}'` });
    }
  }
  if (Array.isArray(contract.cors_origins) && contract.cors_origins.includes('*') && Boolean(contract.allow_credentials)) {
    findings.push({ rule_id: 'API-SEC-001', severity: 'CRITICAL', message: "Wildcard CORS '*' cannot be combined with allow_credentials" });
  }
  if (!contract.is_public && !contract.auth_required) {
    findings.push({ rule_id: 'API-SEC-002', severity: 'HIGH', message: 'Non-public endpoint lacks authentication enforcement' });
  }
  if (typeof contract.rate_limit_rps !== 'number' || contract.rate_limit_rps <= 0) {
    findings.push({ rule_id: 'API-SEC-002', severity: 'HIGH', message: 'Missing positive rate_limit_rps' });
  }
  if (typeof contract.p95_latency_ms === 'number' && contract.p95_latency_ms > 250) {
    findings.push({ rule_id: 'API-PERF-001', severity: 'HIGH', message: `p95 latency ${contract.p95_latency_ms}ms exceeds 250ms SLA` });
  }
  if (typeof contract.payload_kb === 'number' && contract.payload_kb > 512) {
    findings.push({ rule_id: 'API-PERF-001', severity: 'HIGH', message: `payload ${contract.payload_kb}KB exceeds 512KB cap` });
  }
  if (contract.is_list_endpoint && !contract.paginated) {
    findings.push({ rule_id: 'API-PERF-001', severity: 'HIGH', message: 'List endpoint must enforce bounded pagination' });
  }
  const weights = { MEDIUM: 20, HIGH: 40, CRITICAL: 70 };
  const riskScore = Math.min(100, findings.reduce((acc, f) => acc + (weights[f.severity] || 20), 0));
  return { allowed: findings.length === 0, risk_score: riskScore, summary: `${findings.length} violation(s)`, findings };
}

/** Calls k8s-runtime-admission-guard's public `scripts/guard.py contract --file` CLI over JSON. */
export function invokeAdmissionGuardCli(contract, { guardRepoPath, cliCommand, pythonBin = 'python3', timeoutMs = 10000 } = {}) {
  if (!guardRepoPath && !cliCommand) {
    return evaluateLocalFallback(contract);
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-guard-'));
  const contractFile = path.join(tmpDir, 'contract.json');
  try {
    fs.writeFileSync(contractFile, JSON.stringify(contract), 'utf8');
    let cmd;
    let args;
    if (cliCommand && cliCommand.length > 0) {
      cmd = cliCommand[0];
      args = [...cliCommand.slice(1), contractFile];
    } else {
      const scriptPath = path.resolve(guardRepoPath, 'scripts', 'guard.py');
      if (!fs.existsSync(scriptPath)) {
        throw new AdmissionGuardAdapterError('GUARD_CLI_MISSING', `guard.py not found at ${scriptPath}`);
      }
      cmd = pythonBin;
      args = [scriptPath, 'contract', '--file', contractFile];
    }
    const res = spawnSync(cmd, args, { encoding: 'utf8', timeout: timeoutMs });
    if (res.error) {
      throw new AdmissionGuardAdapterError('CLI_ERROR', `Failed to launch guard CLI: ${res.error.message}`, { cause: res.error });
    }
    // guard.py contract returns 0 (allowed) or 0 with allowed:false; accept 0/1 JSON, fail on >=2.
    if (res.status !== 0 && res.status !== 1) {
      throw new AdmissionGuardAdapterError('CLI_ERROR', `Guard CLI exited ${res.status}: ${(res.stderr || res.stdout || '').trim()}`);
    }
    let parsed;
    try {
      parsed = JSON.parse(res.stdout);
    } catch (err) {
      throw new AdmissionGuardAdapterError('MALFORMED_OUTPUT', `Guard CLI emitted invalid JSON: ${err.message}`, { cause: err });
    }
    if (typeof parsed.allowed !== 'boolean' || !Array.isArray(parsed.findings)) {
      throw new AdmissionGuardAdapterError('MALFORMED_OUTPUT', 'Guard CLI JSON missing boolean allowed or findings array');
    }
    return parsed;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/** Runs indexed UI routes end-to-end against k8s-runtime-admission-guard and reports match counts. */
export function evaluateUiContractPipeline(routes, indexer, options = {}) {
  if (!Array.isArray(routes) || routes.length === 0) {
    throw new AdmissionGuardAdapterError('EMPTY_INPUT', 'routes array must be non-empty');
  }
  const results = [];
  let admitted = 0;
  let rejected = 0;
  let matched = 0;
  for (const route of routes) {
    const compiled = compileRouteContract(indexer, route);
    const verdict = invokeAdmissionGuardCli(compiled.contract, options);
    if (verdict.allowed) admitted += 1;
    else rejected += 1;
    const ok = verdict.allowed === Boolean(route.expected_allowed);
    if (ok) matched += 1;
    results.push({
      id: compiled.routeId,
      patternId: compiled.patternId,
      endpoint: compiled.contract.endpoint,
      allowed: verdict.allowed,
      expected_allowed: Boolean(route.expected_allowed),
      matched: ok,
      risk_score: verdict.risk_score ?? 0,
      rule_ids: verdict.findings.map((f) => f.rule_id),
    });
  }
  return { total: routes.length, admitted, rejected, matched, mismatched: routes.length - matched, results };
}
