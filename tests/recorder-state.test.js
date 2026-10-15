import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isOffscreenCommand, closedSocketState, appendFinal, liveTranscript, recordingBadge } from '../recorder-state.js';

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

// chrome.runtime.sendMessage from the popup also reaches the offscreen
// document; only the recorder commands may act there.
test('only recorder commands are offscreen commands', () => {
  assert.equal(isOffscreenCommand({ type: 'OFFSCREEN_START' }), true);
  assert.equal(isOffscreenCommand({ type: 'OFFSCREEN_STOP' }), true);
  for (const type of ['GET_STATE', 'LOGIN', 'LOGOUT', 'START_RECORDING', 'STOP_RECORDING', 'PROCESS_MEETING', 'OFFSCREEN_EVENT']) {
    assert.equal(isOffscreenCommand({ type }), false, type);
  }
  assert.equal(isOffscreenCommand(undefined), false);
});

test('a socket closed after finished changes nothing', () => {
  assert.equal(closedSocketState({ finished: true, stopping: true }), null);
});

test('a socket closed after the user stopped ends the recording', () => {
  assert.deepEqual(closedSocketState({ finished: false, stopping: true }), { recordingState: 'done' });
});

test('a close after a server error keeps the server error', () => {
  const state = closedSocketState({ finished: false, stopping: false, code: 1000, serverError: 'Realtime session failed' });
  assert.deepEqual(state, { recordingState: 'error', recordingError: 'Realtime session failed' });
});

test('an unexpected close is an error the popup can show', () => {
  const state = closedSocketState({ finished: false, stopping: false, code: 1008, reason: 'Unauthorized' });
  assert.equal(state.recordingState, 'error');
  assert.match(state.recordingError, /Unauthorized/);
});
