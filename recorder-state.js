// Recorder decisions kept free of chrome/WebSocket so they are testable.

const OFFSCREEN_COMMANDS = new Set(['OFFSCREEN_START', 'OFFSCREEN_STOP']);

// Popup messages reach the offscreen document too; it must ignore them, or a
// GET_STATE refresh stops the recording.
export function isOffscreenCommand(message) {
  return OFFSCREEN_COMMANDS.has(message?.type);
}

/** State patch for a closed realtime socket, or null when nothing changes. */
export function closedSocketState({ finished, stopping, code, reason }) {
  if (finished) return null;
  if (stopping) return { recordingState: 'done' };
  const detail = reason || (code ? `کد ${code}` : '');
  return {
    recordingState: 'error',
    recordingError: `ارتباط realtime با میرزا قطع شد.${detail ? ` (${detail})` : ''}`,
  };
}
