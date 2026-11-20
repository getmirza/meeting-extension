// Test-only, added to the test copy of popup.html. It does what the popup's
// buttons do. Chrome-family tests call window.e2eOps directly; Firefox does not
// let WebDriver script extension pages, so there the popup runs in an iframe of
// a plain page and the ops are asked for with postMessage.
window.e2eOps = {
  async START(token, useTabCapture) {
    await chrome.storage.local.set({ accessToken: token, refreshToken: 'r', authState: 'logged_in' });
    const tabId = await chrome.runtime.sendMessage({ type: 'E2E_CALL_TAB' });
    console.log(`e2e-bridge: call tab ${tabId}`);
    if (typeof tabId !== 'number') return { error: 'call tab not found' };
    const message = { type: 'START_RECORDING', tabId, title: 'test call', useMic: false };
    if (useTabCapture) message.streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
    return chrome.runtime.sendMessage(message);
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
  console.log(`e2e-bridge: ${op} asked`);
  try {
    result = await window.e2eOps[op](...(args || []));
  } catch (error) {
    result = { error: String(error) };
  }
  console.log(`e2e-bridge: ${op} -> ${JSON.stringify(result)}`);
  event.source.postMessage({ e2eReply: e2eId, result }, '*');
});
