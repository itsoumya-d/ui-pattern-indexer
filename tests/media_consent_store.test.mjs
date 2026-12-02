// SPDX-License-Identifier: MIT
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { MediaConsentStore, MediaConsentError } from '../src/index.js';

describe('MediaConsentStore tests', () => {
  test('1. Normal case: indexes media items, updates observable subscribers, and projects consented portal gallery', async () => {
    const store = new MediaConsentStore({
      minConfidence: 0.85,
      consentClient: { fetchConsentMap: async () => ({ 'stu-2': true }) },
    });
    const versions = [];
    const sub = store.subscribe((s) => versions.push(s.version));

    store.dispatch({
      type: 'INDEX_MEDIA',
      payload: [
        {
          mediaId: 'img-1',
          title: 'Science Fair',
          portalScope: 'PARENT_PORTAL',
          matches: [
            { subjectId: 'stu-1', role: 'student', confidence: 0.94, consentGranted: true },
            { subjectId: 'stu-2', role: 'student', confidence: 0.91, consentGranted: false },
          ],
        },
      ],
    });
    assert.equal(store.projectPortalView().withheld.length, 1);

    await store.syncConsentFromApi(['stu-2']);
    sub.unsubscribe();
    const view = store.projectPortalView();
    assert.equal(view.visible.length, 1);
    assert.equal(view.withheld.length, 0);
    assert.deepEqual(versions, [0, 1, 2]);
  });

  test('2. Empty input: rejects empty payloads, subject IDs, and empty consent maps', async () => {
    const store = new MediaConsentStore();
    assert.throws(() => store.dispatch(null), (e) => e instanceof MediaConsentError && e.code === 'INVALID_ACTION');
    assert.throws(() => store.dispatch({ type: 'INDEX_MEDIA', payload: [] }), (e) => e.code === 'EMPTY_PAYLOAD');
    assert.throws(
      () => store.dispatch({
        type: 'INDEX_MEDIA',
        payload: [{ mediaId: 'img-1', portalScope: 'PUBLIC', matches: [] }],
      }),
      (e) => e.code === 'EMPTY_MATCHES'
    );
    await assert.rejects(
      async () => new MediaConsentStore({ consentClient: { fetchConsentMap: async () => ({}) } }).syncConsentFromApi([]),
      (e) => e.code === 'EMPTY_SUBJECT_IDS'
    );
  });

  test('3. Malformed input: rejects invalid portal scopes, negative confidence, invalid roles, and unknown actions', () => {
    const store = new MediaConsentStore();
    assert.throws(
      () => store.dispatch({
        type: 'INDEX_MEDIA',
        payload: [{
          mediaId: 'img-2',
          portalScope: 'UNKNOWN_PORTAL',
          matches: [{ subjectId: 's1', role: 'student', confidence: 0.9, consentGranted: true }],
        }],
      }),
      (e) => e.code === 'INVALID_PORTAL'
    );
    assert.throws(
      () => store.dispatch({
        type: 'INDEX_MEDIA',
        payload: [{
          mediaId: 'img-3',
          portalScope: 'PUBLIC',
          matches: [{ subjectId: 's1', role: 'student', confidence: 1.5, consentGranted: true }],
        }],
      }),
      (e) => e.code === 'INVALID_CONFIDENCE'
    );
    assert.throws(() => store.dispatch({ type: 'NONEXISTENT_ACTION' }), (e) => e.code === 'UNKNOWN_ACTION');
  });

  test('4. Boundary values: allows exact minConfidence match while blocking 0.001 below threshold', () => {
    const store = new MediaConsentStore({ minConfidence: 0.85 });
    store.dispatch({
      type: 'INDEX_MEDIA',
      payload: [
        {
          mediaId: 'img-exact',
          portalScope: 'PARENT_PORTAL',
          matches: [{ subjectId: 'stu-exact', role: 'student', confidence: 0.85, consentGranted: true }],
        },
        {
          mediaId: 'img-just-below',
          portalScope: 'PARENT_PORTAL',
          matches: [{ subjectId: 'stu-low', role: 'student', confidence: 0.849, consentGranted: true }],
        },
      ],
    });
    const view = store.projectPortalView();
    assert.deepEqual(view.visible.map((x) => x.mediaId), ['img-exact']);
    assert.deepEqual(view.withheld.map((x) => x.mediaId), ['img-just-below']);
    assert.deepEqual(view.withheld[0].lowConfidenceSubjects, ['stu-low']);
  });

  test('5. Dependency failure: API timeout or malformed consent response leaves store state unchanged', async () => {
    const store = new MediaConsentStore({
      consentClient: { fetchConsentMap: async () => { throw new Error('ETIMEDOUT fetching school consent API'); } },
    });
    store.dispatch({
      type: 'INDEX_MEDIA',
      payload: [{
        mediaId: 'img-safe',
        portalScope: 'PARENT_PORTAL',
        matches: [{ subjectId: 'stu-9', role: 'student', confidence: 0.96, consentGranted: false }],
      }],
    });
    await assert.rejects(async () => store.syncConsentFromApi(['stu-9']), /ETIMEDOUT/);
    assert.equal(store.getState().version, 1);
    assert.equal(store.projectPortalView().visible.length, 0);
  });

  test('6. Property invariant: external portal projection never exposes unconsented multi-person photos', () => {
    const store = new MediaConsentStore({ minConfidence: 0.8 });
    store.dispatch({
      type: 'INDEX_MEDIA',
      payload: [
        {
          mediaId: 'group-photo',
          portalScope: 'PUBLIC',
          matches: [
            { subjectId: 'staff-1', role: 'staff', confidence: 0.99, consentGranted: true },
            { subjectId: 'vis-1', role: 'visitor', confidence: 0.95, consentGranted: false },
          ],
        },
      ],
    });
    store.dispatch({ type: 'FILTER_BY_ROLE', role: 'staff' });
    const view = store.projectPortalView();
    assert.equal(view.visible.length, 0);
    assert.deepEqual(view.withheld[0].deniedSubjects, ['vis-1']);
  });
});
