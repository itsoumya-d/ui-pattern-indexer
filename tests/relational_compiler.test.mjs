// SPDX-License-Identifier: MIT
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { RelationalSchemaCompiler, RelationalCompilerError } from '../src/index.js';

describe('RelationalSchemaCompiler tests', () => {
  const compiler = new RelationalSchemaCompiler();

  test('1. normal case: valid query compiles to parameterized MySQL SQL with placeholders', () => {
    const query = {
      platform: 'web',
      category: 'scheduling',
      components: ['time-picker', 'calendar-grid'],
      tags: ['enterprise', 'shift-management'],
      text: 'shift assignment',
      limit: 25,
      offset: 50,
      indexHint: 'idx_platform_cat',
    };

    const compiled = compiler.compileMysqlQuery(query);
    assert.equal(typeof compiled.sql, 'string');
    assert.ok(compiled.sql.includes('USE INDEX (idx_platform_cat)'));
    assert.ok(compiled.sql.includes('platform = ?'));
    assert.ok(compiled.sql.includes('category = ?'));
    assert.ok(compiled.sql.includes('JSON_CONTAINS(components, ?)'));
    assert.ok(compiled.sql.includes('JSON_CONTAINS(tags, ?)'));
    assert.ok(compiled.sql.includes('MATCH(title, category) AGAINST(? IN BOOLEAN MODE)'));
    assert.ok(compiled.sql.includes('LIMIT ? OFFSET ?'));

    assert.equal(compiled.values[0], 'web');
    assert.equal(compiled.values[1], 'scheduling');
    assert.equal(compiled.values[2], JSON.stringify('time-picker'));
    assert.equal(compiled.values[3], JSON.stringify('calendar-grid'));
    assert.equal(compiled.values[4], JSON.stringify('enterprise'));
    assert.equal(compiled.values[5], JSON.stringify('shift-management'));
    assert.equal(compiled.values[6], 'shift assignment');
    assert.equal(compiled.values[7], 25);
    assert.equal(compiled.values[8], 50);
  });

  test('2. empty input: empty query object produces clean base SELECT statement with defaults', () => {
    const compiled = compiler.compileMysqlQuery({});
    assert.equal(
      compiled.sql,
      'SELECT id, title, platform, category, components, tags, metadata, indexed_at FROM ui_patterns ORDER BY indexed_at DESC LIMIT ? OFFSET ?;'
    );
    assert.deepEqual(compiled.values, [50, 0]);
  });

  test('3. malformed input: non-object, negative limit, or invalid platform throws RelationalCompilerError', () => {
    assert.throws(
      () => compiler.compileMysqlQuery(null),
      err => err instanceof RelationalCompilerError && err.code === 'INVALID_INPUT'
    );

    assert.throws(
      () => compiler.compileMysqlQuery('invalid string'),
      err => err instanceof RelationalCompilerError && err.code === 'INVALID_INPUT'
    );

    assert.throws(
      () => compiler.compileMysqlQuery({ platform: 'windows-desktop' }),
      err => err instanceof RelationalCompilerError && err.code === 'INVALID_PLATFORM'
    );

    assert.throws(
      () => compiler.compileMysqlQuery({ limit: -10 }),
      err => err instanceof RelationalCompilerError && err.code === 'INVALID_LIMIT'
    );

    assert.throws(
      () => compiler.compileMysqlQuery({ offset: -1 }),
      err => err instanceof RelationalCompilerError && err.code === 'INVALID_OFFSET'
    );
  });

  test('4. boundary value: maximum allowed limit and offset boundary bind correctly', () => {
    const compiled = compiler.compileMysqlQuery({
      limit: 1000,
      offset: 0,
    });
    assert.equal(compiled.values[0], 1000);
    assert.equal(compiled.values[1], 0);

    // Limit exceeding maxLimit is clamped to maxLimit
    const clamped = compiler.compileMysqlQuery({
      limit: 5000,
    });
    assert.equal(clamped.values[0], 1000);
  });

  test('5. dependent failure: non-existent migration version throws MIGRATION_NOT_FOUND error', () => {
    assert.throws(
      () => compiler.getMigrationScript(999),
      err => err instanceof RelationalCompilerError && err.code === 'MIGRATION_NOT_FOUND'
    );

    // Valid migrations generate proper SQL
    const v1 = compiler.getMigrationScript(1);
    assert.ok(v1.includes('CREATE TABLE IF NOT EXISTS ui_patterns'));
    assert.ok(v1.includes('FULLTEXT INDEX ft_title_cat'));

    const v2 = compiler.getMigrationScript(2);
    assert.ok(v2.includes('ALTER TABLE ui_patterns'));
    assert.ok(v2.includes('ADD COLUMN status'));
  });

  test('6. invariant property: number of values strictly matches the count of ? placeholders', () => {
    const testCases = [
      {},
      { platform: 'ios' },
      { category: 'workforce', limit: 10 },
      { components: ['button'], tags: ['primary', 'dark-mode'] },
      { platform: 'android', category: 'scheduling', text: 'shift roster', limit: 100, offset: 20 },
    ];

    for (const tc of testCases) {
      const res = compiler.compileMysqlQuery(tc);
      const placeholderCount = (res.sql.match(/\?/g) || []).length;
      assert.equal(
        res.values.length,
        placeholderCount,
        `Placeholder count mismatch for test case: ${JSON.stringify(tc)}`
      );
    }
  });

  test('7. data model contract: exports REST endpoints and entity schema', () => {
    const contract = compiler.compileDataModelContract();
    assert.equal(contract.entity, 'UIPatternEntity');
    assert.equal(contract.table, 'ui_patterns');
    assert.equal(contract.fields.id.primaryKey, true);
    assert.equal(contract.restEndpoints.length, 3);
  });
});
