import assert from 'node:assert/strict';
import { test } from 'node:test';

import { sessionEventPatch } from '../transcriber.js';

// Chrome and Firefox store the same state for the same session events.
test('a reconnect keeps the badge live; only the end clears it', () => {
  assert.deepEqual(sessionEventPatch({ type: 'state', state: 'reconnecting' }), {
    patch: { recordingState: 'recording', connectionState: 'reconnecting' },
    ended: false,
  });
  assert.equal(sessionEventPatch({ type: 'state', state: 'done' }).ended, true);
  const failed = sessionEventPatch({ type: 'state', state: 'error', detail: 'دوباره وارد شوید.' });
  assert.deepEqual(failed.patch, { recordingState: 'error', connectionState: 'error', recordingError: 'دوباره وارد شوید.' });
  assert.equal(failed.ended, true);
});

test('final text is appended and clears the words in progress', () => {
  assert.deepEqual(sessionEventPatch({ type: 'final', text: 'سلام ' }).patch, { liveTextAppend: 'سلام ', partialText: '' });
  assert.deepEqual(sessionEventPatch({ type: 'partial', text: 'دار' }).patch, { partialText: 'دار' });
});

test('events without news store nothing', () => {
  assert.equal(sessionEventPatch({ type: 'finished', taskUid: '' }).patch, null);
  assert.equal(sessionEventPatch({ type: 'error', detail: '' }).patch, null);
  assert.equal(sessionEventPatch({ type: 'unknown' }).patch, null);
  assert.deepEqual(sessionEventPatch({ type: 'finished', taskUid: 't1' }).patch, { taskUid: 't1' });
});
