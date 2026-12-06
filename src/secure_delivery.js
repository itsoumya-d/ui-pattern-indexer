// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Soumya Debnath

import { createHmac, timingSafeEqual } from 'node:crypto';

const VALID_CLASSIFICATIONS = new Set(['PUBLIC', 'INTERNAL', 'CONFIDENTIAL']);

/** Typed error thrown when secure-delivery inputs or its secret dependency fail. */
export class SecureDeliveryError extends Error {
  constructor(message, code = 'SECURE_DELIVERY_ERROR') {
    super(message);
    this.name = 'SecureDeliveryError';
    this.code = code;
  }
}

function validateStringList(value, field, code) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string' || v.trim().length === 0)) {
    throw new SecureDeliveryError(`${field} must be an array of non-empty strings`, code);
  }
  return value.map((v) => v.trim());
}

function validatePrincipal(principal) {
  if (!principal || typeof principal !== 'object') {
    throw new SecureDeliveryError('subjectId must be a non-empty string. Next: pass the authenticated subject id.', 'EMPTY_SUBJECT_ID');
  }
  if (typeof principal.subjectId !== 'string' || principal.subjectId.trim().length === 0) {
    throw new SecureDeliveryError('subjectId must be a non-empty string. Next: pass the authenticated subject id.', 'EMPTY_SUBJECT_ID');
  }
  return {
    subjectId: principal.subjectId.trim(),
    roles: validateStringList(principal.roles, 'roles', 'INVALID_ROLES'),
  };
}

function validateDocumentId(documentId) {
  if (typeof documentId !== 'string' || documentId.trim().length === 0) {
    throw new SecureDeliveryError('documentId must be a non-empty string. Next: pass the registered document id.', 'EMPTY_DOCUMENT_ID');
  }
  return documentId.trim();
}

/**
 * Access-control and signed-delivery-token gate for indexed documents.
 *
 * authorize() decides from the document owner, an explicit subject list,
 * role matches, and classification (CONFIDENTIAL documents ignore role
 * matches: only the owner or a listed subject is allowed). Allowed
 * decisions carry a short-lived HMAC token; verifyDeliveryToken checks
 * signature, expiry, subject and document without throwing on untrusted
 * token input. No file bytes are stored or served here - delivery is the
 * authorization decision plus token, and the caller streams the bytes.
 */
export class DocumentAccessGate {
  constructor({ secret, secretProvider, tokenTtlSeconds = 300, clock = () => Date.now() } = {}) {
    if (secretProvider !== undefined && typeof secretProvider !== 'function') {
      throw new SecureDeliveryError('secretProvider must be a function returning the signing secret', 'EMPTY_SECRET');
    }
    if (secretProvider === undefined && (typeof secret !== 'string' || secret.trim().length === 0)) {
      throw new SecureDeliveryError(
        'secret is required to sign delivery tokens. Next: pass a non-empty secret or a secretProvider function.',
        'EMPTY_SECRET',
      );
    }
    if (!Number.isInteger(tokenTtlSeconds) || tokenTtlSeconds <= 0) {
      throw new SecureDeliveryError(
        `tokenTtlSeconds must be a positive integer (got ${tokenTtlSeconds}). Next: pass a TTL in seconds such as 300.`,
        'INVALID_TOKEN_TTL',
      );
    }
    if (typeof clock !== 'function') {
      throw new SecureDeliveryError('clock must be a function returning epoch milliseconds', 'INVALID_CLOCK');
    }
    this._secret = secretProvider === undefined ? secret : null;
    this._secretProvider = secretProvider ?? null;
    this._tokenTtlSeconds = tokenTtlSeconds;
    this._clock = clock;
    this._documents = new Map();
  }

  _resolveSecret() {
    if (this._secretProvider === null) return this._secret;
    let value;
    try {
      value = this._secretProvider();
    } catch (err) {
      throw new SecureDeliveryError(
        `secret provider failed: ${err.message}. Next: check the secret provider and retry.`,
        'SECRET_UNAVAILABLE',
      );
    }
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new SecureDeliveryError(
        'secret provider returned an empty secret. Next: check the secret provider and retry.',
        'SECRET_UNAVAILABLE',
      );
    }
    return value;
  }

  registerDocument(document) {
    if (!document || typeof document !== 'object') {
      throw new SecureDeliveryError('document must be an object', 'INVALID_DOCUMENT');
    }
    const documentId = validateDocumentId(document.documentId);
    if (typeof document.ownerId !== 'string' || document.ownerId.trim().length === 0) {
      throw new SecureDeliveryError('ownerId must be a non-empty string. Next: pass the document owner id.', 'EMPTY_OWNER_ID');
    }
    const classification = document.classification === undefined ? 'INTERNAL' : document.classification;
    if (!VALID_CLASSIFICATIONS.has(classification)) {
      throw new SecureDeliveryError(
        `unsupported classification: ${String(classification)}. Next: use PUBLIC, INTERNAL, or CONFIDENTIAL.`,
        'INVALID_CLASSIFICATION',
      );
    }
    if (this._documents.has(documentId)) {
      throw new SecureDeliveryError(`document '${documentId}' is already registered`, 'DUPLICATE_DOCUMENT');
    }
    const stored = {
      documentId,
      ownerId: document.ownerId.trim(),
      allowedRoles: validateStringList(document.allowedRoles, 'allowedRoles', 'INVALID_ALLOWED_ROLES'),
      allowedSubjectIds: validateStringList(document.allowedSubjectIds, 'allowedSubjectIds', 'INVALID_ALLOWED_SUBJECTS'),
      classification,
    };
    this._documents.set(documentId, stored);
    return { ...stored, allowedRoles: [...stored.allowedRoles], allowedSubjectIds: [...stored.allowedSubjectIds] };
  }

  authorize(principal, documentId) {
    const { subjectId, roles } = validatePrincipal(principal);
    const id = validateDocumentId(documentId);
    const denied = (reason) => ({ allowed: false, reason, token: null, documentId: id, subjectId });
    const document = this._documents.get(id);
    if (!document) return denied('unknown_document');

    let reason = null;
    if (document.classification === 'PUBLIC') reason = 'public';
    else if (document.ownerId === subjectId) reason = 'owner';
    else if (document.allowedSubjectIds.includes(subjectId)) reason = 'listed_subject';
    else if (document.classification === 'CONFIDENTIAL') return denied('confidential_requires_listing');
    else if (roles.some((role) => document.allowedRoles.includes(role))) reason = 'role_match';
    if (reason === null) return denied('not_authorized');

    return { allowed: true, reason, token: this._issueToken(subjectId, id), documentId: id, subjectId };
  }

  deliverDocument(input = {}) {
    const { subjectId, roles } = validatePrincipal(input);
    const documentId = validateDocumentId(input.documentId);
    if (input.token !== undefined && input.token !== null) {
      if (!this._documents.has(documentId)) {
        return { delivered: false, reason: 'unknown_document', token: null, documentId, subjectId };
      }
      const verified = this.verifyDeliveryToken(input.token, { subjectId, documentId });
      return {
        delivered: verified.valid,
        reason: verified.valid ? 'valid_token' : verified.reason,
        token: verified.valid ? input.token : null,
        documentId,
        subjectId,
      };
    }
    const decision = this.authorize({ subjectId, roles }, documentId);
    return {
      delivered: decision.allowed,
      reason: decision.reason,
      token: decision.token,
      documentId,
      subjectId,
    };
  }

  verifyDeliveryToken(token, { subjectId, documentId } = {}) {
    const invalid = (reason) => ({ valid: false, reason });
    if (typeof token !== 'string') return invalid('malformed_token');
    const parts = token.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) return invalid('malformed_token');

    let payload;
    try {
      payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    } catch {
      return invalid('malformed_token');
    }
    if (
      !payload || typeof payload !== 'object'
      || typeof payload.sub !== 'string' || typeof payload.doc !== 'string'
      || typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)
    ) {
      return invalid('malformed_token');
    }

    const expected = createHmac('sha256', this._resolveSecret()).update(parts[0]).digest();
    const provided = Buffer.from(parts[1], 'base64url');
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      return invalid('bad_signature');
    }
    if (!(payload.exp > Math.floor(this._clock() / 1000))) return invalid('expired_token');
    if (subjectId !== undefined && payload.sub !== subjectId) return invalid('subject_mismatch');
    if (documentId !== undefined && payload.doc !== documentId) return invalid('document_mismatch');
    return { valid: true, reason: 'ok' };
  }

  _issueToken(subjectId, documentId) {
    const payload = {
      sub: subjectId,
      doc: documentId,
      exp: Math.floor(this._clock() / 1000) + this._tokenTtlSeconds,
    };
    const payloadPart = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const signature = createHmac('sha256', this._resolveSecret()).update(payloadPart).digest('base64url');
    return `${payloadPart}.${signature}`;
  }
}
