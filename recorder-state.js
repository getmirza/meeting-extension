// Recorder decisions kept free of chrome/WebSocket so they are testable.

const OFFSCREEN_COMMANDS = new Set(['OFFSCREEN_START', 'OFFSCREEN_STOP']);

// Popup messages reach the offscreen document too; it must ignore them, or a
// GET_STATE refresh stops the recording.
export function isOffscreenCommand(message) {
  return OFFSCREEN_COMMANDS.has(message?.type);
}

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

/**
 * State patch for a closed realtime socket, or null when nothing changes.
 * serverError is the detail of an earlier {type: 'error'}; it explains the
 * close better than the close code does.
 */
export function closedSocketState({ finished, stopping, code, reason, serverError }) {
  if (finished) return null;
  if (serverError) return { recordingState: 'error', recordingError: serverError };
  if (stopping) return { recordingState: 'done' };
  const detail = reason || (code ? `کد ${code}` : '');
  return {
    recordingState: 'error',
    recordingError: `ارتباط realtime با میرزا قطع شد.${detail ? ` (${detail})` : ''}`,
  };
}
