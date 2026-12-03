import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const CLI_PATH = path.join(REPO_ROOT, 'src', 'cli.js');
const SKILL_PATH = path.join(REPO_ROOT, 'skills', 'ui-pattern-indexer', 'SKILL.md');

const FIXTURE_PATTERNS = [
  {
    id: 'screen-101',
    title: 'Biometric Paywall Screen Flow',
    platform: 'ios',
    category: 'paywall',
    components: ['bottom-sheet', 'modal'],
    tags: ['dark-mode', 'biometrics'],
  },
  {
    id: 'screen-102',
    title: 'Checkout Order Review',
    platform: 'android',
    category: 'checkout',
    components: ['card', 'button'],
    tags: ['payments'],
  },
];

function runCliCommand(args) {
  try {
    const stdout = execFileSync(process.execPath, [CLI_PATH, ...args], {
      cwd: REPO_ROOT,
      encoding: 'utf-8',
    });
    return { status: 0, stdout, json: JSON.parse(stdout) };
  } catch (err) {
    const stdout = (err.stdout || '').toString().trim();
    const stderr = (err.stderr || '').toString().trim();
    const raw = stdout || stderr;
    let parsed = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = { raw };
    }
    return { status: err.status ?? 1, stdout, stderr, json: parsed };
  }
}

describe('ui-pattern-indexer agent skill and CLI', () => {
  it('skill_md_contract_valid', () => {
    assert.ok(fs.existsSync(SKILL_PATH), 'skills/ui-pattern-indexer/SKILL.md must exist');
    const content = fs.readFileSync(SKILL_PATH, 'utf-8');
    const numberedSteps = content.match(/^\d+\.\s+\*\*/gm) || content.match(/^\d+\.\s+/gm) || [];
    assert.ok(numberedSteps.length >= 5, `Expected at least 5 numbered steps, got ${numberedSteps.length}`);
    assert.match(content, /--approve/, 'SKILL.md must document the --approve guard before writing files');
    assert.match(content, /node src\/cli\.js search/);
    assert.match(content, /node src\/cli\.js compile/);
    assert.match(content, /node src\/cli\.js verify/);
    assert.match(content, /node src\/cli\.js repair/);
    assert.match(content, /node src\/cli\.js export/);
  });

  it('cli_search_end_to_end', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'upi-skill-'));
    try {
      const fixtureFile = path.join(tmpDir, 'patterns.json');
      fs.writeFileSync(fixtureFile, JSON.stringify(FIXTURE_PATTERNS, null, 2));

      const res = runCliCommand([
        'search',
        '--input',
        fixtureFile,
        '--platform',
        'ios',
        '--component',
        'bottom-sheet',
      ]);
      assert.equal(res.status, 0);
      assert.equal(res.json.total, 1);
      assert.equal(res.json.items[0].id, 'screen-101');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('cli_compile_postgres_and_mysql', () => {
    const pg = runCliCommand([
      'compile',
      '--dialect',
      'pg',
      '--platform',
      'ios',
      '--component',
      'bottom-sheet',
    ]);
    assert.equal(pg.status, 0);
    assert.match(pg.json.sql, /WHERE platform = \$1/);
    assert.deepEqual(pg.json.values, ['ios', ['bottom-sheet']]);

    const mysql = runCliCommand([
      'compile',
      '--dialect',
      'mysql',
      '--platform',
      'web',
      '--component',
      'calendar-grid',
    ]);
    assert.equal(mysql.status, 0);
    assert.match(mysql.json.sql, /WHERE platform = \?/);
    assert.equal(mysql.json.values[0], 'web');
  });

  it('cli_verify_and_repair_flow', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'upi-verify-'));
    try {
      const brokenFile = path.join(tmpDir, 'broken_output.json');
      fs.writeFileSync(
        brokenFile,
        JSON.stringify({
          total: 1,
          tookMs: 0.4,
          items: [
            {
              id: 'screen-999',
              title: 'Sample Screen',
              platform: 'iphone',
              category: 'paywall',
              components: ['Modal'],
              tags: ['Light'],
            },
          ],
          facets: {},
        })
      );

      const bad = runCliCommand(['verify', '--input', brokenFile]);
      assert.equal(bad.status, 1);
      assert.equal(bad.json.passed, false);

      const repaired = runCliCommand(['repair', '--input', brokenFile]);
      assert.equal(repaired.status, 0);
      assert.equal(repaired.json.passed, true);
      assert.ok(repaired.json.score >= 80);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('cli_export_requires_approval_gate', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'upi-gate-'));
    try {
      const fixtureFile = path.join(tmpDir, 'patterns.json');
      const outFile = path.join(tmpDir, 'snapshot.json');
      fs.writeFileSync(fixtureFile, JSON.stringify(FIXTURE_PATTERNS));

      const blocked = runCliCommand(['export', '--input', fixtureFile, '--out', outFile]);
      assert.equal(blocked.status, 2);
      assert.equal(blocked.json.requiresApproval, true);
      assert.equal(fs.existsSync(outFile), false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('cli_export_with_approve_writes_file', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'upi-export-'));
    try {
      const fixtureFile = path.join(tmpDir, 'patterns.json');
      const outFile = path.join(tmpDir, 'snapshot.json');
      fs.writeFileSync(fixtureFile, JSON.stringify(FIXTURE_PATTERNS));

      const ok = runCliCommand(['export', '--input', fixtureFile, '--out', outFile, '--approve']);
      assert.equal(ok.status, 0);
      assert.equal(fs.existsSync(outFile), true);
      const written = JSON.parse(fs.readFileSync(outFile, 'utf-8'));
      assert.equal(written.patternCount, 2);
      assert.equal(written.items.length, 2);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('cli_missing_input_fails_cleanly', () => {
    const missing = runCliCommand(['search', '--input', path.join(os.tmpdir(), 'does_not_exist_12345.json')]);
    assert.equal(missing.status, 1);
    assert.ok(missing.json.error, 'Expected structured error field on missing input');
  });
});
