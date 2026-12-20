// SPDX-License-Identifier: MIT
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  UIPatternIndexer,
  LeadIntakeRouter,
  LeadIntakeError,
  evaluateLeadIntakeSuite,
} from '../src/index.js';

function makeIndexer() {
  const idx = new UIPatternIndexer();
  idx.addPattern({ id: 'lead-alert-card', title: 'Instant Alert Banner', platform: 'ios', category: 'alerts' });
  idx.addPattern({ id: 'lead-web-row', title: 'Lead Queue Row', platform: 'web', category: 'crm' });
  return idx;
}

describe('LeadIntakeRouter', () => {
  test('1. normal case: normalizes multi-source webhook, verifies HMAC, assigns owner, and builds follow-up schedule', () => {
    const router = new LeadIntakeRouter({
      signingSecret: 'test-signing-key',
      owners: ['owner-a', 'owner-b'],
      patternIds: ['lead-alert-card', 'lead-web-row'],
    }, makeIndexer());

    const payload = {
      source: 'meta_lead_ads',
      externalId: 'lead-901',
      name: '  Asha Rao ',
      phone: '+65 8123 4567',
      email: 'ASHA@Example.COM',
      campaign: 'sg-q4',
    };
    const sig = router.signPayload(payload);
    const out = router.ingestLead(payload, sig, {
      sequenceDelaysHours: [0, 24, 72],
      nowMs: 1_700_000_000_000,
    });

    assert.equal(out.accepted, true);
    assert.equal(out.duplicate, false);
    assert.equal(out.lead.email, 'asha@example.com');
    assert.equal(out.assignedOwner, 'owner-a');
    assert.equal(out.schedule.length, 3);
    assert.equal(out.schedule[0].channel, 'instant_alert');
    assert.equal(out.verifiedPatternCount, 2);
  });

  test('2. empty input: throws EMPTY_INPUT for missing payload, blank externalId, or empty owner list', () => {
    assert.throws(
      () => new LeadIntakeRouter({ signingSecret: 'k', owners: [] }, makeIndexer()),
      (err) => err instanceof LeadIntakeError && err.code === 'EMPTY_INPUT'
    );
    const router = new LeadIntakeRouter({ signingSecret: 'k', owners: ['a'] }, makeIndexer());
    for (const bad of [null, { source: 'web_form', externalId: '  ', email: 'a@b.com' }, { source: 'web_form', externalId: '1' }]) {
      assert.throws(() => router.ingestLead(bad, 'sig'), (err) => err instanceof LeadIntakeError && err.code === 'EMPTY_INPUT');
    }
  });

  test('3. malformed input: throws MALFORMED_PAYLOAD for unknown source or invalid HMAC signature', () => {
    const router = new LeadIntakeRouter({ signingSecret: 'secret-1', owners: ['a'] }, makeIndexer());
    assert.throws(
      () => router.ingestLead({ source: 'carrier_pigeon', externalId: '1', email: 'a@b.com' }, 'bad'),
      (err) => err instanceof LeadIntakeError && err.code === 'MALFORMED_PAYLOAD'
    );
    const valid = { source: 'webhook', externalId: '2', email: 'a@b.com' };
    assert.throws(
      () => router.ingestLead(valid, '0000deadbeef'),
      (err) => err instanceof LeadIntakeError && err.code === 'MALFORMED_PAYLOAD'
    );
  });

  test('4. boundary value: accepts exact MAX_SEQUENCE_STEPS=5 and 0h instant step, rejects 6 steps or negative delay', () => {
    const router = new LeadIntakeRouter({ signingSecret: 'k', owners: ['a', 'b'] }, makeIndexer());
    const p1 = { source: 'web_form', externalId: 'b-5', email: 'b5@example.com' };
    const ok = router.ingestLead(p1, router.signPayload(p1), { sequenceDelaysHours: [0, 1, 24, 48, 72] });
    assert.equal(ok.schedule.length, 5);

    const p2 = { source: 'web_form', externalId: 'b-6', email: 'b6@example.com' };
    assert.throws(
      () => router.ingestLead(p2, router.signPayload(p2), { sequenceDelaysHours: [0, 1, 2, 3, 4, 5] }),
      (err) => err instanceof LeadIntakeError && err.code === 'OUT_OF_RANGE'
    );
    assert.throws(
      () => router.ingestLead(p2, router.signPayload(p2), { sequenceDelaysHours: [-1] }),
      (err) => err instanceof LeadIntakeError && err.code === 'OUT_OF_RANGE'
    );
  });

  test('5. dependency failure: wraps alert dispatcher timeout or missing pattern lookup as DISPATCH_FAILED with cause', () => {
    const brokenDispatcher = () => {
      throw new Error('ETIMEDOUT pushing instant alert webhook');
    };
    const router = new LeadIntakeRouter({
      signingSecret: 'k',
      owners: ['a'],
      dispatcher: brokenDispatcher,
    }, makeIndexer());
    const p = { source: 'meta_lead_ads', externalId: 'dep-1', email: 'd@example.com' };
    assert.throws(
      () => router.ingestLead(p, router.signPayload(p)),
      (err) =>
        err instanceof LeadIntakeError &&
        err.code === 'DISPATCH_FAILED' &&
        err.cause instanceof Error &&
        err.cause.message.includes('ETIMEDOUT')
    );
  });

  test('6. property & eval suite: idempotent dedup invariant across replays and 12-case eval lifts 5/12 -> 12/12', () => {
    const router = new LeadIntakeRouter({ signingSecret: 'k', owners: ['a', 'b'] }, makeIndexer());
    let acceptedUnique = 0;
    let duplicates = 0;
    for (let i = 0; i < 30; i += 1) {
      const id = `id-${i % 10}`;
      const p = { source: 'meta_lead_ads', externalId: id, email: `${id}@example.com` };
      const res = router.ingestLead(p, router.signPayload(p));
      if (res.duplicate) duplicates += 1;
      else acceptedUnique += 1;
    }
    assert.equal(acceptedUnique, 10);
    assert.equal(duplicates, 20);
    assert.equal(acceptedUnique + duplicates, 30);

    const bench = evaluateLeadIntakeSuite();
    assert.equal(bench.totalCases, 12);
    assert.equal(bench.baselinePassed, 5);
    assert.equal(bench.routerPassed, 12);
  });
});
