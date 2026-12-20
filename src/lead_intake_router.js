// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Soumya Debnath

import crypto from 'node:crypto';
import { UIPatternIndexer } from './indexer.js';

export const ALLOWED_LEAD_SOURCES = new Set(['meta_lead_ads', 'web_form', 'webhook', 'messaging_inbound']);
export const MAX_SEQUENCE_STEPS = 5;

/** Coded validation and delivery error for third-party lead intake and follow-up scheduling. */
export class LeadIntakeError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = 'LeadIntakeError';
    this.code = code;
  }
}

function stableJson(payload) {
  return JSON.stringify(
    Object.keys(payload)
      .sort()
      .reduce((acc, k) => {
        if (payload[k] !== undefined) acc[k] = payload[k];
        return acc;
      }, {})
  );
}

function assertConfig(config, indexer) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new LeadIntakeError('EMPTY_INPUT', 'router config object is required');
  }
  if (typeof config.signingSecret !== 'string' || !config.signingSecret.trim()) {
    throw new LeadIntakeError('EMPTY_INPUT', 'signingSecret is required');
  }
  if (!Array.isArray(config.owners) || config.owners.length === 0 || config.owners.some((o) => typeof o !== 'string' || !o.trim())) {
    throw new LeadIntakeError('EMPTY_INPUT', 'owners must be a non-empty array of strings');
  }
  if (config.patternIds && (!indexer || typeof indexer.search !== 'function')) {
    throw new LeadIntakeError('DISPATCH_FAILED', 'UIPatternIndexer instance is required when patternIds are set');
  }
}

function verifyPatterns(patternIds, indexer) {
  if (!patternIds || patternIds.length === 0) return 0;
  let items;
  try {
    items = indexer.search({ limit: 10000 }).items;
  } catch (err) {
    throw new LeadIntakeError('DISPATCH_FAILED', `pattern lookup failed: ${err.message}`, { cause: err });
  }
  const byId = new Set(items.map((p) => p.id));
  for (const id of patternIds) {
    if (!byId.has(id)) {
      throw new LeadIntakeError('DISPATCH_FAILED', `referenced UI pattern '${id}' not found in catalog`);
    }
  }
  return patternIds.length;
}

/** Normalizes third-party lead webhooks, deduplicates replays, assigns owners, and builds follow-up schedules. */
export class LeadIntakeRouter {
  constructor(config, indexer = null) {
    assertConfig(config, indexer);
    this.signingSecret = config.signingSecret;
    this.owners = config.owners.map((o) => o.trim());
    this.patternIds = Array.isArray(config.patternIds) ? [...config.patternIds] : [];
    this.indexer = indexer;
    this.dispatcher = typeof config.dispatcher === 'function' ? config.dispatcher : null;
    this.seen = new Map();
    this.cursor = 0;
  }

  signPayload(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new LeadIntakeError('EMPTY_INPUT', 'payload object is required to compute signature');
    }
    return crypto.createHmac('sha256', this.signingSecret).update(stableJson(payload)).digest('hex');
  }

  ingestLead(payload, signature, options = {}) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new LeadIntakeError('EMPTY_INPUT', 'lead payload object is required');
    }
    const source = typeof payload.source === 'string' ? payload.source.trim() : '';
    const externalId = typeof payload.externalId === 'string' ? payload.externalId.trim() : '';
    const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
    const phone = typeof payload.phone === 'string' ? payload.phone.trim() : '';
    if (!source || !externalId || (!email && !phone)) {
      throw new LeadIntakeError('EMPTY_INPUT', 'source, externalId, and email or phone are required');
    }
    if (!ALLOWED_LEAD_SOURCES.has(source)) {
      throw new LeadIntakeError('MALFORMED_PAYLOAD', `unsupported lead source '${source}'`);
    }
    if (typeof signature !== 'string' || !signature.trim()) {
      throw new LeadIntakeError('MALFORMED_PAYLOAD', 'HMAC signature is required');
    }
    const expectedSig = this.signPayload(payload);
    const sigBuf = Buffer.from(signature.trim(), 'utf8');
    const expBuf = Buffer.from(expectedSig, 'utf8');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      throw new LeadIntakeError('MALFORMED_PAYLOAD', 'invalid webhook HMAC signature');
    }

    const delays = Array.isArray(options.sequenceDelaysHours) ? options.sequenceDelaysHours : [0, 24];
    if (delays.length > MAX_SEQUENCE_STEPS) {
      throw new LeadIntakeError('OUT_OF_RANGE', `sequence exceeds MAX_SEQUENCE_STEPS (${MAX_SEQUENCE_STEPS})`);
    }
    for (const h of delays) {
      if (typeof h !== 'number' || !Number.isFinite(h) || h < 0) {
        throw new LeadIntakeError('OUT_OF_RANGE', `invalid sequence delay hours: ${h}`);
      }
    }

    const dedupKey = `${source}:${externalId}`;
    if (this.seen.has(dedupKey)) {
      return { ...this.seen.get(dedupKey), duplicate: true };
    }

    const verifiedPatternCount = verifyPatterns(this.patternIds, this.indexer);
    const assignedOwner = this.owners[this.cursor % this.owners.length];
    this.cursor += 1;
    const baseMs = typeof options.nowMs === 'number' ? options.nowMs : 1_700_000_000_000;
    const schedule = delays.map((h, step) => ({
      step: step + 1,
      delayHours: h,
      channel: h === 0 ? 'instant_alert' : 'follow_up_message',
      scheduledAtIso: new Date(baseMs + h * 3600_000).toISOString(),
    }));
    const record = {
      accepted: true,
      duplicate: false,
      dedupKey,
      assignedOwner,
      verifiedPatternCount,
      lead: { source, externalId, name: typeof payload.name === 'string' ? payload.name.trim() : '', email, phone },
      schedule,
    };

    if (this.dispatcher) {
      try {
        this.dispatcher(record);
      } catch (err) {
        this.cursor -= 1;
        throw new LeadIntakeError('DISPATCH_FAILED', `alert dispatch failed: ${err.message}`, { cause: err });
      }
    }
    this.seen.set(dedupKey, record);
    return record;
  }
}

function naiveBaseline(payload) {
  return Boolean(payload && typeof payload === 'object' && payload.externalId && (payload.email || payload.phone));
}

/** Evaluates a fixed 12-case lead intake benchmark comparing unguarded baseline vs LeadIntakeRouter. */
export function evaluateLeadIntakeSuite() {
  const idx = new UIPatternIndexer();
  idx.addPattern({ id: 'lead-alert-card', title: 'Instant Alert Banner', platform: 'ios', category: 'alerts' });
  const router = new LeadIntakeRouter({ signingSecret: 'eval-key', owners: ['a', 'b'], patternIds: ['lead-alert-card'] }, idx);
  const valid1 = { source: 'meta_lead_ads', externalId: 'ev-1', email: 'e1@example.com' };
  const valid2 = { source: 'web_form', externalId: 'ev-2', phone: '+6581112222' };
  const valid3 = { source: 'messaging_inbound', externalId: 'ev-3', email: 'e3@example.com' };
  const cases = [
    { run: () => router.ingestLead(valid1, router.signPayload(valid1)).accepted, base: naiveBaseline(valid1), expect: true },
    { run: () => router.ingestLead(valid2, router.signPayload(valid2)).assignedOwner === 'b', base: naiveBaseline(valid2), expect: true },
    { run: () => router.ingestLead(valid3, router.signPayload(valid3)).schedule[0].channel === 'instant_alert', base: naiveBaseline(valid3), expect: true },
    { run: () => router.ingestLead(valid1, router.signPayload(valid1)).duplicate, base: false, expect: true },
    { run: () => router.ingestLead({ source: 'bad_src', externalId: 'x', email: 'x@y.com' }, 'sig'), base: !naiveBaseline({ source: 'bad_src', externalId: 'x', email: 'x@y.com' }), expectThrow: 'MALFORMED_PAYLOAD' },
    { run: () => router.ingestLead(valid1, 'bad-hmac'), base: !naiveBaseline(valid1), expectThrow: 'MALFORMED_PAYLOAD' },
    { run: () => router.ingestLead({ source: 'webhook', externalId: 'x' }, 'sig'), base: !naiveBaseline({ source: 'webhook', externalId: 'x' }), expectThrow: 'EMPTY_INPUT' },
    { run: () => router.ingestLead(null, 'sig'), base: !naiveBaseline(null), expectThrow: 'EMPTY_INPUT' },
    { run: () => router.ingestLead(valid1, router.signPayload(valid1), { sequenceDelaysHours: [0, 1, 2, 3, 4, 5] }), base: false, expectThrow: 'OUT_OF_RANGE' },
    { run: () => router.ingestLead(valid1, router.signPayload(valid1), { sequenceDelaysHours: [-5] }), base: false, expectThrow: 'OUT_OF_RANGE' },
    { run: () => new LeadIntakeRouter({ signingSecret: 'k', owners: [] }, idx), base: false, expectThrow: 'EMPTY_INPUT' },
    {
      run: () => {
        const failRouter = new LeadIntakeRouter({ signingSecret: 'k', owners: ['a'], dispatcher: () => { throw new Error('timeout'); } }, idx);
        return failRouter.ingestLead(valid2, failRouter.signPayload(valid2));
      },
      base: false,
      expectThrow: 'DISPATCH_FAILED',
    },
  ];
  let baselinePassed = 0;
  let routerPassed = 0;
  for (const c of cases) {
    if (c.base) baselinePassed += 1;
    try {
      const val = c.run();
      if (!c.expectThrow && val === c.expect) routerPassed += 1;
    } catch (err) {
      if (c.expectThrow && err instanceof LeadIntakeError && err.code === c.expectThrow) routerPassed += 1;
    }
  }
  return { totalCases: cases.length, baselinePassed, routerPassed };
}
