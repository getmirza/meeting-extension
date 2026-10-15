import assert from 'node:assert/strict';
import { test } from 'node:test';

import { appendFinal, liveTranscript, recordingBadge } from '../recorder-state.js';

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

test('the icon badge shows REC only while recording', () => {
  assert.equal(recordingBadge('recording').text, 'REC');
  assert.match(recordingBadge('recording').title, /ضبط/);
  for (const state of ['idle', 'done', 'error']) {
    assert.equal(recordingBadge(state).text, '', state);
  }
});
