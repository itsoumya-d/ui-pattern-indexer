// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Soumya Debnath
//
// High-throughput UI design system pattern indexer and faceted search engine.
// Compiles multi-facet queries into optimized PostgreSQL / Supabase SQL clauses
// and provides in-memory inverted facet indexing with caching.

export class UIPatternError extends Error {
  constructor(code, message, details = {}) {
    super(`[${code}] ${message}`);
    this.name = 'UIPatternError';
    this.code = code;
    this.details = details;
  }
}

export class UIPatternIndexer {
  constructor(options = {}) {
    this.maxCacheSize = options.maxCacheSize || 200;
    this.patterns = new Map(); // id -> pattern
    this.facetIndex = {
      platform: new Map(), // value -> Set of ids
      category: new Map(),
      component: new Map(),
      tag: new Map(),
    };
    this.queryCache = new Map();
  }

  addPattern(pattern) {
    if (!pattern || typeof pattern !== 'object') {
      throw new UIPatternError('MALFORMED_PATTERN', 'Pattern must be a valid object');
    }
    if (!pattern.id || typeof pattern.id !== 'string' || !pattern.id.trim()) {
      throw new UIPatternError('MALFORMED_PATTERN', 'Pattern requires a non-empty string id');
    }
    if (!pattern.title || typeof pattern.title !== 'string') {
      throw new UIPatternError('MALFORMED_PATTERN', 'Pattern requires a title string', { id: pattern.id });
    }
    if (!pattern.platform || !['ios', 'android', 'web'].includes(pattern.platform)) {
      throw new UIPatternError('INVALID_PLATFORM', 'Platform must be ios, android, or web', { id: pattern.id });
    }

    const record = {
      id: pattern.id.trim(),
      title: pattern.title.trim(),
      platform: pattern.platform,
      category: pattern.category || 'general',
      components: Array.isArray(pattern.components) ? [...new Set(pattern.components.map(c => String(c).toLowerCase().trim()))] : [],
      tags: Array.isArray(pattern.tags) ? [...new Set(pattern.tags.map(t => String(t).toLowerCase().trim()))] : [],
      metadata: pattern.metadata || {},
      indexedAt: Date.now(),
    };

    // Remove old indices if updating
    if (this.patterns.has(record.id)) {
      this.removeFromFacetIndex(this.patterns.get(record.id));
    }

    this.patterns.set(record.id, record);
    this.addToFacetIndex(record);
    this.queryCache.clear();
    return record;
  }

  addPatterns(patterns) {
    if (!Array.isArray(patterns)) {
      throw new UIPatternError('INVALID_INPUT', 'Expected an array of patterns');
    }
    return patterns.map(p => this.addPattern(p));
  }

  privateAddToFacet(facetName, value, id) {
    if (!value) return;
    const v = String(value).toLowerCase();
    if (!this.facetIndex[facetName].has(v)) {
      this.facetIndex[facetName].set(v, new Set());
    }
    this.facetIndex[facetName].get(v).add(id);
  }

  addToFacetIndex(record) {
    this.privateAddToFacet('platform', record.platform, record.id);
    this.privateAddToFacet('category', record.category, record.id);
    for (const c of record.components) {
      this.privateAddToFacet('component', c, record.id);
    }
    for (const t of record.tags) {
      this.privateAddToFacet('tag', t, record.id);
    }
  }

  removeFromFacetIndex(record) {
    const rm = (facetName, value, id) => {
      const set = this.facetIndex[facetName].get(String(value).toLowerCase());
      if (set) {
        set.delete(id);
        if (set.size === 0) this.facetIndex[facetName].delete(String(value).toLowerCase());
      }
    };
    rm('platform', record.platform, record.id);
    rm('category', record.category, record.id);
    for (const c of record.components) rm('component', c, record.id);
    for (const t of record.tags) rm('tag', t, record.id);
  }

  search(query = {}) {
    if (typeof query !== 'object' || query === null) {
      throw new UIPatternError('INVALID_QUERY', 'Search query must be an object');
    }

    const cacheKey = JSON.stringify(query);
    if (this.queryCache.has(cacheKey)) {
      return this.queryCache.get(cacheKey);
    }

    const {
      platform,
      category,
      components = [],
      tags = [],
      text,
      limit = 50,
      offset = 0,
    } = query;

    if (this.patterns.size === 0) {
      return { total: 0, items: [], facets: this.getEmptyFacetCounts(), tookMs: 0 };
    }

    const start = Date.now();
    let candidateIds = null;

    const intersect = (set) => {
      if (!set) {
        candidateIds = new Set();
        return;
      }
      if (candidateIds === null) {
        candidateIds = new Set(set);
      } else {
        const next = new Set();
        for (const id of candidateIds) {
          if (set.has(id)) next.add(id);
        }
        candidateIds = next;
      }
    };

    if (platform) {
      const p = String(platform).toLowerCase();
      intersect(this.facetIndex.platform.get(p));
    }

    if (category) {
      const c = String(category).toLowerCase();
      intersect(this.facetIndex.category.get(c));
    }

    if (Array.isArray(components) && components.length > 0) {
      for (const comp of components) {
        const c = String(comp).toLowerCase();
        intersect(this.facetIndex.component.get(c));
      }
    }

    if (Array.isArray(tags) && tags.length > 0) {
      for (const tag of tags) {
        const t = String(tag).toLowerCase();
        intersect(this.facetIndex.tag.get(t));
      }
    }

    let results = [];
    const sourceIds = candidateIds !== null ? Array.from(candidateIds) : Array.from(this.patterns.keys());

    for (const id of sourceIds) {
      const pattern = this.patterns.get(id);
      if (!pattern) continue;

      if (text && typeof text === 'string' && text.trim()) {
        const term = text.toLowerCase().trim();
        const matchesTitle = pattern.title.toLowerCase().includes(term);
        const matchesCategory = pattern.category.toLowerCase().includes(term);
        const matchesTag = pattern.tags.some(t => t.includes(term));
        if (!matchesTitle && !matchesCategory && !matchesTag) {
          continue;
        }
      }
      results.push(pattern);
    }

    // Compute aggregated facet counts across results
    const facetCounts = this.computeFacetCounts(results);
    const total = results.length;
    const paginated = results.slice(offset, offset + (limit > 0 ? limit : 50));
    const tookMs = Math.max(0, Date.now() - start);

    const output = {
      total,
      items: paginated,
      facets: facetCounts,
      tookMs,
    };

    if (this.queryCache.size >= this.maxCacheSize) {
      const first = this.queryCache.keys().next().value;
      this.queryCache.delete(first);
    }
    this.queryCache.set(cacheKey, output);

    return output;
  }

  computeFacetCounts(items) {
    const counts = {
      platforms: {},
      categories: {},
      components: {},
      tags: {},
    };

    for (const item of items) {
      counts.platforms[item.platform] = (counts.platforms[item.platform] || 0) + 1;
      counts.categories[item.category] = (counts.categories[item.category] || 0) + 1;
      for (const comp of item.components) {
        counts.components[comp] = (counts.components[comp] || 0) + 1;
      }
      for (const tag of item.tags) {
        counts.tags[tag] = (counts.tags[tag] || 0) + 1;
      }
    }

    return counts;
  }

  getEmptyFacetCounts() {
    return { platforms: {}, categories: {}, components: {}, tags: {} };
  }

  compilePostgresQuery(query = {}) {
    const conditions = [];
    const values = [];
    let paramIndex = 1;

    if (query.platform) {
      conditions.push(`platform = $${paramIndex++}`);
      values.push(String(query.platform).toLowerCase());
    }

    if (query.category) {
      conditions.push(`category = $${paramIndex++}`);
      values.push(String(query.category).toLowerCase());
    }

    if (Array.isArray(query.components) && query.components.length > 0) {
      conditions.push(`components @> $${paramIndex++}::text[]`);
      values.push(query.components.map(c => String(c).toLowerCase()));
    }

    if (Array.isArray(query.tags) && query.tags.length > 0) {
      conditions.push(`tags @> $${paramIndex++}::text[]`);
      values.push(query.tags.map(t => String(t).toLowerCase()));
    }

    if (query.text && typeof query.text === 'string' && query.text.trim()) {
      conditions.push(`to_tsvector('english', title || ' ' || category) @@ plainto_tsquery('english', $${paramIndex++})`);
      values.push(query.text.trim());
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = query.limit && query.limit > 0 ? query.limit : 50;
    const offset = query.offset && query.offset >= 0 ? query.offset : 0;

    const sql = `SELECT id, title, platform, category, components, tags, metadata FROM ui_patterns ${whereClause} ORDER BY indexed_at DESC LIMIT ${limit} OFFSET ${offset};`.trim();

    return { sql, values };
  }
}
