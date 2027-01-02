// Tab-capture decisions kept free of chrome APIs so they are testable.

const BLOCKED_PREFIXES = [
  'https://chromewebstore.google.com/',
  'https://chrome.google.com/webstore',
  'https://microsoftedge.microsoft.com/addons',
  'https://addons.opera.com/',
  'https://addons.mozilla.org/',
];

/** Browsers refuse to capture their own pages, extension pages and their extension stores. */
export function canCaptureUrl(url) {
  if (typeof url !== 'string' || !/^https?:\/\//.test(url)) return false;
  return !BLOCKED_PREFIXES.some((prefix) => url.startsWith(prefix));
}

/** getUserMedia constraints for the tab that owns this stream id; no other tab is heard. */
export function captureConstraints(streamId) {
  return {
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
    video: false,
  };
}

/** Empty when a new capture may start; otherwise the Persian reason. */
export function startBlockReason(recordingState) {
  return recordingState === 'recording' ? 'رونویسی در حال انجام است. اول آن را پایان دهید.' : '';
}

/** The active tab of the window where the popup opened. */
export function targetTabInfo(tabs) {
  const tab = tabs?.[0];
  if (!tab || typeof tab.id !== 'number') throw new Error('تب فعال پیدا نشد. تب جلسه را باز کنید و دوباره امتحان کنید.');
  if (!canCaptureUrl(tab.url)) throw new Error('از این تب رونویسی نمی‌شود. تب جلسه (بله یا میت) را باز کنید و دوباره امتحان کنید.');
  return { tabId: tab.id, title: tab.title || new URL(tab.url).host };
}
