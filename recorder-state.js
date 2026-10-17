// Recorder decisions kept free of chrome/WebSocket so they are testable.

/** Soniox final chunks carry their own spacing, so join them as sent. */
export function appendFinal(liveText, text) {
  return (liveText || '') + (text || '');
}

/** Final text plus the words still being recognized. */
export function liveTranscript({ liveText, partialText }) {
  return (liveText || '') + (partialText || '');
}

/** Task ids of the server sessions in one transcription, in order, without repeats. */
export function addTaskUid(taskUids, uid) {
  const list = taskUids || [];
  return !uid || list.includes(uid) ? list : [...list, uid];
}

/** Toolbar badge that shows a transcription continues with the popup closed. */
export function recordingBadge(recordingState) {
  if (recordingState === 'recording') {
    return { text: 'LIVE', color: '#d93025', title: 'میرزا · در حال رونویسی زنده' };
  }
  return { text: '', color: '#d93025', title: 'میرزا · دیکتیشن و صورت‌جلسه' };
}
