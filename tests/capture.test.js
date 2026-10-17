import assert from 'node:assert/strict';
import { test } from 'node:test';

import { canCaptureUrl, captureConstraints, startBlockReason, targetTabInfo } from '../capture.js';

// tabCapture takes audio from one tab only, so a music tab stays out.
test('the capture asks for exactly one tab by its stream id', () => {
  const constraints = captureConstraints('abc123');
  assert.equal(constraints.video, false);
  assert.deepEqual(constraints.audio.mandatory, { chromeMediaSource: 'tab', chromeMediaSourceId: 'abc123' });
});

test('only normal web pages can be captured', () => {
  assert.equal(canCaptureUrl('https://meet.google.com/abc-defg-hij'), true);
  assert.equal(canCaptureUrl('http://localhost:3000/'), true);
  for (const url of ['chrome://extensions', 'chrome-extension://id/popup.html', 'edge://settings', 'about:blank', '', undefined]) {
    assert.equal(canCaptureUrl(url), false, String(url));
  }
  assert.equal(canCaptureUrl('https://chromewebstore.google.com/detail/x'), false);
});

test('a second capture is refused while one is running', () => {
  assert.match(startBlockReason('recording'), /در حال/);
  for (const state of ['idle', 'done', 'error', '', undefined]) {
    assert.equal(startBlockReason(state), '', String(state));
  }
});

test('the target tab is the active one and must be capturable', () => {
  const info = targetTabInfo([{ id: 7, title: 'کلاس ریاضی', url: 'https://meet.google.com/x' }]);
  assert.deepEqual(info, { tabId: 7, title: 'کلاس ریاضی' });
  assert.throws(() => targetTabInfo([]), /تب/);
  assert.throws(() => targetTabInfo([{ id: 1, url: 'chrome://extensions' }]), /نمی‌شود/);
});

test('a tab without a title shows its host', () => {
  assert.equal(targetTabInfo([{ id: 2, url: 'https://web.bale.ai/chat' }]).title, 'web.bale.ai');
});
