// SPDX-License-Identifier: MIT
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { DocumentAccessGate, SecureDeliveryError } from '../src/index.js';

function makeGate(overrides = {}) {
  return new DocumentAccessGate({ secret: 'test-secret', tokenTtlSeconds: 300, ...overrides });
}

function registerDefaults(gate) {
  gate.registerDocument({
    documentId: 'doc-internal',
    ownerId: 'alice',
    allowedRoles: ['editor'],
    classification: 'INTERNAL',
  });
  gate.registerDocument({
    documentId: 'doc-confidential',
    ownerId: 'alice',
    allowedRoles: ['editor'],
    allowedSubjectIds: ['carol'],
    classification: 'CONFIDENTIAL',
  });
  gate.registerDocument({
    documentId: 'doc-public',
    ownerId: 'alice',
    classification: 'PUBLIC',
  });
  return gate;
}

describe('SecureDocumentDelivery tests', () => {
  test('1. Normal case: role match is authorized, token verifies, delivery succeeds', () => {
    const gate = registerDefaults(makeGate());
    const decision = gate.authorize({ subjectId: 'bob', roles: ['editor'] }, 'doc-internal');
    assert.equal(decision.allowed, true);
    assert.equal(decision.reason, 'role_match');
    assert.ok(decision.token);

    const verified = gate.verifyDeliveryToken(decision.token, { subjectId: 'bob', documentId: 'doc-internal' });
    assert.equal(verified.valid, true);

    const delivered = gate.deliverDocument({ subjectId: 'bob', roles: ['editor'], documentId: 'doc-internal' });
    assert.equal(delivered.delivered, true);
    assert.ok(delivered.token);
  });

  test('2. Empty input: rejects missing secret, empty subject, and empty document id', () => {
    assert.throws(() => new DocumentAccessGate({}), (e) => e instanceof SecureDeliveryError && e.code === 'EMPTY_SECRET');
    const gate = registerDefaults(makeGate());
    assert.throws(
      () => gate.authorize({ subjectId: '  ', roles: [] }, 'doc-internal'),
      (e) => e.code === 'EMPTY_SUBJECT_ID',
    );
    assert.throws(
      () => gate.registerDocument({ documentId: ' ', ownerId: 'alice' }),
      (e) => e.code === 'EMPTY_DOCUMENT_ID',
    );
  });

  test('3. Malformed input: bad classification, duplicate document, and garbage tokens', () => {
    const gate = registerDefaults(makeGate());
    assert.throws(
      () => gate.registerDocument({ documentId: 'doc-x', ownerId: 'alice', classification: 'TOPSECRET' }),
      (e) => e.code === 'INVALID_CLASSIFICATION',
    );
    assert.throws(
      () => gate.registerDocument({ documentId: 'doc-internal', ownerId: 'alice' }),
      (e) => e.code === 'DUPLICATE_DOCUMENT',
    );
    assert.deepEqual(
      gate.verifyDeliveryToken('garbage', { subjectId: 'bob', documentId: 'doc-internal' }),
      { valid: false, reason: 'malformed_token' },
    );
  });

  test('4. Boundary value: token valid before expiry second, expired at expiry second', () => {
    let nowMs = 1_000_000;
    const gate = registerDefaults(makeGate({ tokenTtlSeconds: 300, clock: () => nowMs }));
    const { token } = gate.authorize({ subjectId: 'bob', roles: ['editor'] }, 'doc-internal');

    nowMs = 1_299_000;
    assert.equal(gate.verifyDeliveryToken(token, { subjectId: 'bob', documentId: 'doc-internal' }).valid, true);

    nowMs = 1_300_000;
    assert.deepEqual(
      gate.verifyDeliveryToken(token, { subjectId: 'bob', documentId: 'doc-internal' }),
      { valid: false, reason: 'expired_token' },
    );
  });

  test('5. Dependency failure: secret provider failure surfaces as a coded error', () => {
    const gate = registerDefaults(new DocumentAccessGate({
      secretProvider: () => { throw new Error('vault timeout'); },
    }));
    assert.throws(
      () => gate.authorize({ subjectId: 'bob', roles: ['editor'] }, 'doc-internal'),
      (e) => e instanceof SecureDeliveryError && e.code === 'SECRET_UNAVAILABLE' && /vault timeout/.test(e.message),
    );
  });

  test('6. Property: access matrix is consistent and tampered tokens never verify', () => {
    const gate = registerDefaults(makeGate());
    const principals = [
      { subjectId: 'alice', roles: [] },
      { subjectId: 'bob', roles: ['editor'] },
      { subjectId: 'carol', roles: ['editor'] },
      { subjectId: 'dave', roles: ['viewer'] },
    ];
    const expected = {
      'doc-internal': [true, true, true, false],
      'doc-confidential': [true, false, true, false],
      'doc-public': [true, true, true, true],
    };
    for (const [documentId, outcomes] of Object.entries(expected)) {
      principals.forEach((principal, i) => {
        const decision = gate.authorize(principal, documentId);
        assert.equal(decision.allowed, outcomes[i], `${principal.subjectId} on ${documentId}`);
        if (decision.allowed) {
          assert.equal(
            gate.verifyDeliveryToken(decision.token, { subjectId: principal.subjectId, documentId }).valid,
            true,
          );
          const [payloadPart] = decision.token.split('.');
          const tampered = `${payloadPart}.${Buffer.alloc(32, 7).toString('base64url')}`;
          assert.equal(
            gate.verifyDeliveryToken(tampered, { subjectId: principal.subjectId, documentId }).valid,
            false,
          );
        } else {
          assert.equal(decision.token, null);
        }
      });
    }
    assert.equal(gate.authorize({ subjectId: 'bob', roles: ['editor'] }, 'doc-missing').reason, 'unknown_document');
  });
});
