// Recorder decisions kept free of chrome/WebSocket so they are testable.

/** Soniox final chunks carry their own spacing, so join them as sent. */
export function appendFinal(liveText, text) {
  return (liveText || '') + (text || '');
}

/** Final text plus the words still being recognized. */
export function liveTranscript({ liveText, partialText }) {
  return (liveText || '') + (partialText || '');
}

/** Toolbar badge that shows a recording continues with the popup closed. */
export function recordingBadge(recordingState) {
  if (recordingState === 'recording') {
    return { text: 'REC', color: '#d93025', title: 'میرزا · در حال ضبط و رونویسی جلسه' };
  }
  return { text: '', color: '#d93025', title: 'میرزا · دیکتیشن و صورت‌جلسه' };
}
