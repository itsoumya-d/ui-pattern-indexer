// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Soumya Debnath
//
// Relational schema DDL, migration generator, and parameterized MySQL query compiler
// for UI pattern datastores and enterprise backend services.

export class RelationalCompilerError extends Error {
  constructor(code, message, details = {}) {
    super(`[${code}] ${message}`);
    this.name = 'RelationalCompilerError';
    this.code = code;
    this.details = details;
  }
}

export class RelationalSchemaCompiler {
  constructor(options = {}) {
    this.tableName = options.tableName || 'ui_patterns';
    this.maxLimit = options.maxLimit || 1000;
    this.defaultLimit = options.defaultLimit || 50;
  }

  /**
   * Compiles a high-performance parameterized MySQL query with positional ? placeholders.
   *
   * @param {Object} query - Query parameters (platform, category, components, tags, text, limit, offset, indexHint)
   * @returns {{ sql: string, values: Array<any> }}
   */
  compileMysqlQuery(query = {}) {
    if (query === null || typeof query !== 'object' || Array.isArray(query)) {
      throw new RelationalCompilerError('INVALID_INPUT', 'Query must be a valid plain object');
    }

    if (query.platform && !['ios', 'android', 'web'].includes(String(query.platform).toLowerCase())) {
      throw new RelationalCompilerError('INVALID_PLATFORM', 'Platform must be ios, android, or web', { platform: query.platform });
    }

    if (query.limit !== undefined) {
      if (typeof query.limit !== 'number' || Number.isNaN(query.limit) || query.limit < 0) {
        throw new RelationalCompilerError('INVALID_LIMIT', 'Limit must be a non-negative number', { limit: query.limit });
      }
    }

    if (query.offset !== undefined) {
      if (typeof query.offset !== 'number' || Number.isNaN(query.offset) || query.offset < 0) {
        throw new RelationalCompilerError('INVALID_OFFSET', 'Offset must be a non-negative number', { offset: query.offset });
      }
    }

    const conditions = [];
    const values = [];

    if (query.platform) {
      conditions.push('platform = ?');
      values.push(String(query.platform).toLowerCase());
    }

    if (query.category) {
      conditions.push('category = ?');
      values.push(String(query.category).toLowerCase());
    }

    if (Array.isArray(query.components) && query.components.length > 0) {
      for (const comp of query.components) {
        conditions.push('JSON_CONTAINS(components, ?)');
        values.push(JSON.stringify(String(comp).toLowerCase()));
      }
    }

    if (Array.isArray(query.tags) && query.tags.length > 0) {
      for (const tag of query.tags) {
        conditions.push('JSON_CONTAINS(tags, ?)');
        values.push(JSON.stringify(String(tag).toLowerCase()));
      }
    }

    if (query.text && typeof query.text === 'string' && query.text.trim()) {
      conditions.push('MATCH(title, category) AGAINST(? IN BOOLEAN MODE)');
      values.push(query.text.trim());
    }

    const indexHintClause = query.indexHint ? ` USE INDEX (${query.indexHint})` : '';
    const whereClause = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '';

    const limit = query.limit !== undefined && query.limit > 0
      ? Math.min(query.limit, this.maxLimit)
      : this.defaultLimit;
    const offset = query.offset !== undefined && query.offset >= 0 ? query.offset : 0;

    const sql = `SELECT id, title, platform, category, components, tags, metadata, indexed_at FROM ${this.tableName}${indexHintClause}${whereClause} ORDER BY indexed_at DESC LIMIT ? OFFSET ?;`.trim();
    values.push(limit, offset);

    return { sql, values };
  }

  /**
   * Generates production DDL with composite indices and JSON constraints for MySQL.
   *
   * @param {Object} [options]
   * @returns {string}
   */
  generateDDL(options = {}) {
    const table = options.tableName || this.tableName;
    return [
      `CREATE TABLE IF NOT EXISTS ${table} (`,
      '  id VARCHAR(64) NOT NULL PRIMARY KEY,',
      '  title VARCHAR(255) NOT NULL,',
      "  platform ENUM('ios', 'android', 'web') NOT NULL,",
      '  category VARCHAR(64) NOT NULL,',
      '  components JSON NOT NULL,',
      '  tags JSON NOT NULL,',
      '  metadata JSON DEFAULT NULL,',
      '  indexed_at BIGINT NOT NULL,',
      '  INDEX idx_platform_cat (platform, category),',
      '  INDEX idx_indexed_at (indexed_at),',
      '  FULLTEXT INDEX ft_title_cat (title, category)',
      ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;',
    ].join('\n');
  }

  /**
   * Generates versioned database migration scripts for relational schema evolution.
   *
   * @param {number} version - Migration version (1, 2, etc.)
   * @returns {string}
   */
  getMigrationScript(version) {
    const migrations = {
      1: this.generateDDL(),
      2: [
        `ALTER TABLE ${this.tableName}`,
        '  ADD COLUMN status VARCHAR(32) NOT NULL DEFAULT "active",',
        '  ADD INDEX idx_status_indexed (status, indexed_at);',
      ].join('\n'),
    };

    if (!migrations[version]) {
      throw new RelationalCompilerError('MIGRATION_NOT_FOUND', `Migration version ${version} is not defined`, { version });
    }

    return migrations[version];
  }

  /**
   * Compiles the canonical backend-to-frontend REST entity model and validation schema.
   *
   * @returns {Object}
   */
  compileDataModelContract() {
    return {
      entity: 'UIPatternEntity',
      table: this.tableName,
      fields: {
        id: { type: 'string', maxLength: 64, primaryKey: true, required: true },
        title: { type: 'string', maxLength: 255, required: true },
        platform: { type: 'enum', allowed: ['ios', 'android', 'web'], required: true },
        category: { type: 'string', maxLength: 64, required: true },
        components: { type: 'array', items: 'string', required: true },
        tags: { type: 'array', items: 'string', required: true },
        metadata: { type: 'object', required: false },
        indexed_at: { type: 'integer', format: 'int64', required: true },
      },
      restEndpoints: [
        { method: 'GET', path: `/api/v1/${this.tableName}`, description: 'Faceted search & pagination' },
        { method: 'GET', path: `/api/v1/${this.tableName}/:id`, description: 'Retrieve single pattern by ID' },
        { method: 'POST', path: `/api/v1/${this.tableName}`, description: 'Register or update design system pattern' },
      ],
    };
  }
}
