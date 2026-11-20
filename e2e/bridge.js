// Test-only, added to the test copy of popup.html. It does what the popup's
// buttons do. Chrome-family tests call window.e2eOps directly; Firefox does not
// let WebDriver script extension pages, so there the popup runs in an iframe of
// the call page and the ops are asked for with postMessage.
window.e2eOps = {
  async START(token, useTabCapture, useMic = false) {
    await chrome.storage.local.set({ accessToken: token, refreshToken: 'r', authState: 'logged_in' });
    const tabId = await chrome.runtime.sendMessage({ type: 'E2E_CALL_TAB' });
    if (typeof tabId !== 'number') return { error: 'call tab not found' };
    const message = { type: 'START_RECORDING', tabId, title: 'test call', useMic };
    if (useTabCapture) message.streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
    return chrome.runtime.sendMessage(message);
  },
  // A quick double click on start: exactly one may start, the other must not
  // disturb it. Returns the first that started, or both answers if none did.
  async START_TWICE(token, useTabCapture, useMic = false) {
    const answers = await Promise.all([this.START(token, useTabCapture, useMic), this.START(token, useTabCapture, useMic)]);
    const ok = answers.filter((answer) => answer?.ok);
    if (ok.length !== 1) return { error: `double start: ${JSON.stringify(answers)}` };
    return ok[0];
  },
  STOP() {
    return chrome.runtime.sendMessage({ type: 'STOP_RECORDING' });
  },
  STATE() {
    return chrome.storage.local.get(['recordingState', 'connectionState', 'recordingError', 'liveText', 'taskUids']);
  },
};

window.addEventListener('message', async (event) => {
  const { e2eId, op, args } = event.data || {};
  if (!e2eId) return;
  let result;
  try {
    result = await window.e2eOps[op](...(args || []));
  } catch (error) {
    result = { error: String(error) };
  }
  event.source.postMessage({ e2eReply: e2eId, result }, '*');
});
