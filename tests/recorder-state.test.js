import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isOffscreenCommand, closedSocketState } from '../recorder-state.js';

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

test('an unexpected close is an error the popup can show', () => {
  const state = closedSocketState({ finished: false, stopping: false, code: 1008, reason: 'Unauthorized' });
  assert.equal(state.recordingState, 'error');
  assert.match(state.recordingError, /Unauthorized/);
});
