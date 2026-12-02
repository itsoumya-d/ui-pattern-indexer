// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Soumya Debnath

const VALID_PORTALS = new Set(['INTERNAL', 'PARENT_PORTAL', 'PUBLIC']);
const VALID_ROLES = new Set(['student', 'staff', 'visitor']);

/** Typed error thrown when media consent state actions or inputs fail validation. */
export class MediaConsentError extends Error {
  constructor(message, code = 'MEDIA_CONSENT_ERROR') {
    super(message);
    this.name = 'MediaConsentError';
    this.code = code;
  }
}

function validateMatch(match) {
  if (!match || typeof match !== 'object') {
    throw new MediaConsentError('face match entry must be an object', 'MALFORMED_MATCH');
  }
  if (typeof match.subjectId !== 'string' || match.subjectId.trim().length === 0) {
    throw new MediaConsentError('match.subjectId must be a non-empty string', 'EMPTY_SUBJECT_ID');
  }
  if (!VALID_ROLES.has(match.role)) {
    throw new MediaConsentError(`unsupported subject role: ${String(match.role)}`, 'INVALID_ROLE');
  }
  if (typeof match.confidence !== 'number' || Number.isNaN(match.confidence) || match.confidence < 0 || match.confidence > 1) {
    throw new MediaConsentError('match.confidence must be between 0 and 1', 'INVALID_CONFIDENCE');
  }
  if (typeof match.consentGranted !== 'boolean') {
    throw new MediaConsentError('match.consentGranted must be a boolean', 'INVALID_CONSENT_FLAG');
  }
  return {
    subjectId: match.subjectId.trim(),
    role: match.role,
    confidence: match.confidence,
    consentGranted: match.consentGranted,
  };
}

function validateMediaItem(item) {
  if (!item || typeof item !== 'object') {
    throw new MediaConsentError('media item must be an object', 'INVALID_MEDIA_ITEM');
  }
  if (typeof item.mediaId !== 'string' || item.mediaId.trim().length === 0) {
    throw new MediaConsentError('mediaId must be a non-empty string', 'EMPTY_MEDIA_ID');
  }
  if (!VALID_PORTALS.has(item.portalScope)) {
    throw new MediaConsentError(`unsupported portalScope: ${String(item.portalScope)}`, 'INVALID_PORTAL');
  }
  if (!Array.isArray(item.matches) || item.matches.length === 0) {
    throw new MediaConsentError('matches must be a non-empty array', 'EMPTY_MATCHES');
  }
  return {
    mediaId: item.mediaId.trim(),
    title: typeof item.title === 'string' ? item.title.trim() : '',
    portalScope: item.portalScope,
    matches: item.matches.map(validateMatch),
  };
}

function evaluateVisibility(item, minConfidence) {
  const deniedSubjects = [];
  const lowConfidenceSubjects = [];
  for (const m of item.matches) {
    if (!m.consentGranted) deniedSubjects.push(m.subjectId);
    if (m.confidence < minConfidence) lowConfidenceSubjects.push(m.subjectId);
  }
  const requiresConsent = item.portalScope === 'PARENT_PORTAL' || item.portalScope === 'PUBLIC';
  const blocked = requiresConsent && (deniedSubjects.length > 0 || lowConfidenceSubjects.length > 0);
  return {
    mediaId: item.mediaId,
    title: item.title,
    portalScope: item.portalScope,
    visibleInPortal: !blocked,
    deniedSubjects,
    lowConfidenceSubjects,
  };
}

/**
 * Unidirectional reactive store (Redux/RxJS pattern) for UI photo galleries
 * and entity recognition consent state synchronization.
 */
export class MediaConsentStore {
  constructor(options = {}) {
    const minConf = options.minConfidence ?? 0.85;
    if (typeof minConf !== 'number' || Number.isNaN(minConf) || minConf < 0 || minConf > 1) {
      throw new MediaConsentError('minConfidence must be between 0 and 1', 'INVALID_THRESHOLD');
    }
    this.minConfidence = minConf;
    this.consentClient = options.consentClient ?? null;
    this.state = {
      items: [],
      selectedMediaId: null,
      roleFilter: null,
      version: 0,
    };
    this.listeners = new Set();
  }

  getState() {
    return {
      ...this.state,
      items: this.state.items.map((item) => ({ ...item, matches: item.matches.map((m) => ({ ...m })) })),
    };
  }

  subscribe(listener) {
    if (typeof listener !== 'function') {
      throw new MediaConsentError('subscriber listener must be a function', 'INVALID_LISTENER');
    }
    this.listeners.add(listener);
    listener(this.getState());
    return {
      unsubscribe: () => {
        this.listeners.delete(listener);
      },
    };
  }

  dispatch(action) {
    if (!action || typeof action.type !== 'string' || action.type.trim().length === 0) {
      throw new MediaConsentError('action.type must be a non-empty string', 'INVALID_ACTION');
    }
    let nextState = this.state;
    switch (action.type) {
      case 'INDEX_MEDIA': {
        if (!Array.isArray(action.payload) || action.payload.length === 0) {
          throw new MediaConsentError('INDEX_MEDIA payload must be a non-empty array', 'EMPTY_PAYLOAD');
        }
        const validated = action.payload.map(validateMediaItem);
        const byId = new Map(this.state.items.map((x) => [x.mediaId, x]));
        for (const item of validated) byId.set(item.mediaId, item);
        nextState = { ...this.state, items: Array.from(byId.values()), version: this.state.version + 1 };
        break;
      }
      case 'APPLY_CONSENT_SYNC': {
        const updates = action.payload;
        if (!updates || typeof updates !== 'object' || Object.keys(updates).length === 0) {
          throw new MediaConsentError('APPLY_CONSENT_SYNC payload must be a non-empty map', 'EMPTY_CONSENT_UPDATES');
        }
        const updatedItems = this.state.items.map((item) => ({
          ...item,
          matches: item.matches.map((m) =>
            Object.prototype.hasOwnProperty.call(updates, m.subjectId)
              ? { ...m, consentGranted: Boolean(updates[m.subjectId]) }
              : m
          ),
        }));
        nextState = { ...this.state, items: updatedItems, version: this.state.version + 1 };
        break;
      }
      case 'SELECT_MEDIA': {
        const mediaId = typeof action.mediaId === 'string' ? action.mediaId.trim() : '';
        if (!mediaId) {
          throw new MediaConsentError('mediaId must be a non-empty string', 'EMPTY_MEDIA_ID');
        }
        if (!this.state.items.some((x) => x.mediaId === mediaId)) {
          throw new MediaConsentError(`unknown mediaId: ${mediaId}`, 'UNKNOWN_MEDIA');
        }
        nextState = { ...this.state, selectedMediaId: mediaId, version: this.state.version + 1 };
        break;
      }
      case 'FILTER_BY_ROLE': {
        if (action.role !== null && !VALID_ROLES.has(action.role)) {
          throw new MediaConsentError(`unsupported role filter: ${String(action.role)}`, 'INVALID_ROLE');
        }
        nextState = { ...this.state, roleFilter: action.role, version: this.state.version + 1 };
        break;
      }
      default:
        throw new MediaConsentError(`unknown action type: ${action.type}`, 'UNKNOWN_ACTION');
    }
    this.state = nextState;
    const snapshot = this.getState();
    for (const fn of this.listeners) fn(snapshot);
    return snapshot;
  }

  /** Synchronizes remote consent permissions from a REST profile client with fail-closed recovery. */
  async syncConsentFromApi(subjectIds) {
    if (!this.consentClient || typeof this.consentClient.fetchConsentMap !== 'function') {
      throw new MediaConsentError('consentClient.fetchConsentMap is not configured', 'MISSING_CONSENT_CLIENT');
    }
    if (!Array.isArray(subjectIds) || subjectIds.length === 0) {
      throw new MediaConsentError('subjectIds must be a non-empty array', 'EMPTY_SUBJECT_IDS');
    }
    const consentMap = await this.consentClient.fetchConsentMap(subjectIds);
    if (!consentMap || typeof consentMap !== 'object' || Array.isArray(consentMap)) {
      throw new MediaConsentError('consent API returned malformed map', 'BAD_API_RESPONSE');
    }
    return this.dispatch({ type: 'APPLY_CONSENT_SYNC', payload: consentMap });
  }

  /** Projects media cards allowed for external portals alongside blocked audit diagnostics. */
  projectPortalView() {
    const visible = [];
    const withheld = [];
    for (const item of this.state.items) {
      if (this.state.roleFilter && !item.matches.some((m) => m.role === this.state.roleFilter)) {
        continue;
      }
      const report = evaluateVisibility(item, this.minConfidence);
      if (report.visibleInPortal) visible.push(report);
      else withheld.push(report);
    }
    return { visible, withheld, version: this.state.version };
  }
}
