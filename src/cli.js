#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Soumya Debnath

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  UIPatternIndexer,
  RelationalSchemaCompiler,
  ContractSyncValidator,
  evaluateContractSyncSuite,
  SurfaceReleaseGate,
  evaluateSurfaceReleaseSuite,
  verifyOutput,
  repairOutput,
} from './index.js';

function readJsonFile(filePath, expectedType) {
  if (!filePath) {
    return { error: 'Missing required --input <path> argument' };
  }
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    return { error: `Input file not found: ${resolved}` };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(resolved, 'utf-8'));
    if (expectedType === 'array' && !Array.isArray(parsed)) {
      return { error: `Expected a JSON array of UI patterns in ${resolved}` };
    }
    if (expectedType === 'object' && (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))) {
      return { error: `Expected a JSON object payload in ${resolved}` };
    }
    return { data: parsed, resolved };
  } catch (err) {
    return { error: `Invalid JSON in ${resolved}: ${err.message}` };
  }
}

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = { components: [], tags: [], approve: false };
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === '--approve') {
      opts.approve = true;
    } else if (arg.startsWith('--') && i + 1 < rest.length) {
      const key = arg.slice(2);
      const val = rest[++i];
      if (key === 'component') opts.components.push(val);
      else if (key === 'tag') opts.tags.push(val);
      else opts[key] = val;
    }
  }
  return { command, opts };
}

function buildQueryParams(opts) {
  const query = {};
  if (opts.platform) query.platform = opts.platform;
  if (opts.category) query.category = opts.category;
  if (opts.components.length > 0) query.components = opts.components;
  if (opts.tags.length > 0) query.tags = opts.tags;
  if (opts.limit !== undefined) query.limit = Number(opts.limit);
  return query;
}

export function runCli(argv) {
  const { command, opts } = parseArgs(argv);
  if (!command) {
    return { exitCode: 1, payload: { error: 'Missing command (search | compile | verify | repair | export)' } };
  }

  if (command === 'compile') {
    const dialect = (opts.dialect || 'pg').toLowerCase();
    const query = buildQueryParams(opts);
    if (dialect === 'mysql') {
      const compiler = new RelationalSchemaCompiler();
      return { exitCode: 0, payload: compiler.compileMysqlQuery(query) };
    }
    const indexer = new UIPatternIndexer();
    return { exitCode: 0, payload: indexer.compilePostgresQuery(query) };
  }

  if (command === 'search') {
    const loaded = readJsonFile(opts.input, 'array');
    if (loaded.error) return { exitCode: 1, payload: { error: loaded.error } };
    const indexer = new UIPatternIndexer();
    for (const pattern of loaded.data) {
      indexer.addPattern(pattern);
    }
    return { exitCode: 0, payload: indexer.search(buildQueryParams(opts)) };
  }

  if (command === 'verify' || command === 'repair') {
    const loaded = readJsonFile(opts.input, 'object');
    if (loaded.error) return { exitCode: 1, payload: { error: loaded.error } };
    if (command === 'verify') {
      const report = verifyOutput(loaded.data);
      return { exitCode: report.passed ? 0 : 1, payload: report };
    }
    const repaired = repairOutput(loaded.data);
    return { exitCode: repaired.passed ? 0 : 1, payload: repaired };
  }

  if (command === 'export') {
    const loaded = readJsonFile(opts.input, 'array');
    if (loaded.error) return { exitCode: 1, payload: { error: loaded.error } };
    if (!opts.out) {
      return { exitCode: 1, payload: { error: 'Missing required --out <path> for export' } };
    }
    const target = path.resolve(opts.out);
    if (!opts.approve) {
      return {
        exitCode: 2,
        payload: {
          requiresApproval: true,
          target,
          patternCount: loaded.data.length,
          message: 'File write blocked until --approve is confirmed by user.',
        },
      };
    }
    const indexer = new UIPatternIndexer();
    for (const pattern of loaded.data) indexer.addPattern(pattern);
    const snapshot = indexer.search({});
    const artifact = {
      patternCount: snapshot.total,
      items: snapshot.items,
      facets: snapshot.facets,
      exportedAt: new Date().toISOString(),
    };
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify(artifact, null, 2));
    return { exitCode: 0, payload: { written: true, target, patternCount: artifact.patternCount } };
  }

  if (command === 'validate-contract') {
    if (opts.eval || argv.includes('--eval')) {
      return { exitCode: 0, payload: evaluateContractSyncSuite() };
    }
    const loaded = readJsonFile(opts.input, 'object');
    if (loaded.error) return { exitCode: 1, payload: { error: loaded.error } };
    const validator = new ContractSyncValidator();
    const res = validator.validateContract(loaded.data.reactSpec, loaded.data.backendSpec, loaded.data.perf);
    return { exitCode: res.compatible ? 0 : 2, payload: res };
  }

  if (command === 'release-check') {
    if (opts.eval || argv.includes('--eval')) {
      return { exitCode: 0, payload: evaluateSurfaceReleaseSuite() };
    }
    const loaded = readJsonFile(opts.input, 'object');
    if (loaded.error) return { exitCode: 1, payload: { error: loaded.error } };
    const res = new SurfaceReleaseGate().validateRelease(loaded.data.spec, null, {
      lookupPattern: (id) => (loaded.data.patterns || []).find((p) => p.id === id) || null,
    });
    return { exitCode: res.ready ? 0 : 2, payload: res };
  }

  return { exitCode: 1, payload: { error: `Unknown command: ${command}` } };
}

export function main() {
  try {
    const { exitCode, payload } = runCli(process.argv.slice(2));
    const stream = exitCode === 1 ? process.stderr : process.stdout;
    stream.write(`${JSON.stringify(payload)}\n`);
    process.exitCode = exitCode;
  } catch (err) {
    process.stderr.write(`${JSON.stringify({ error: err.message })}\n`);
    process.exitCode = 1;
  }
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  main();
}
