import assert from 'node:assert/strict';
import { test } from 'node:test';

import { addTaskUid, appendFinal, liveTranscript, recordingBadge } from '../recorder-state.js';

// Soniox final chunks carry their own spacing; an added separator splits words.
test('final chunks join without an added space', () => {
  assert.equal(appendFinal('', 'سلا'), 'سلا');
  assert.equal(appendFinal('سلا', 'م دوستان'), 'سلام دوستان');
  assert.equal(appendFinal('سلام', ''), 'سلام');
});

test('the live transcript shows the unfinished words after the final text', () => {
  assert.equal(liveTranscript({ liveText: 'سلام', partialText: ' دوس' }), 'سلام دوس');
  assert.equal(liveTranscript({ liveText: 'سلام' }), 'سلام');
  assert.equal(liveTranscript({}), '');
});

test('the icon badge shows LIVE only while transcribing', () => {
  assert.equal(recordingBadge('recording').text, 'LIVE');
  assert.match(recordingBadge('recording').title, /رونویسی/);
  for (const state of ['idle', 'done', 'error']) {
    assert.equal(recordingBadge(state).text, '', state);
  }
});

// Each reconnect is its own server session with its own saved task.
test('every session task id is kept in order, without repeats', () => {
  assert.deepEqual(addTaskUid([], 'a'), ['a']);
  assert.deepEqual(addTaskUid(['a'], 'b'), ['a', 'b']);
  assert.deepEqual(addTaskUid(['a', 'b'], 'a'), ['a', 'b']);
});

test('an empty or missing task id changes nothing', () => {
  assert.deepEqual(addTaskUid(['a'], ''), ['a']);
  assert.deepEqual(addTaskUid(undefined, 'a'), ['a']);
  assert.deepEqual(addTaskUid(undefined, undefined), []);
});
