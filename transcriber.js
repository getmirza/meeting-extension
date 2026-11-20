// The part of a live transcription that is the same in every browser: the
// realtime session settings and how its events become stored recorder state.
// Chrome runs it in the offscreen document, Firefox in the background page.
import { CONFIG } from './config.js';
import { RealtimeSession } from './realtime-session.js';

export const SAMPLE_RATE = 16000;

/**
 * The stored-state change for one session event, and whether the session ended.
 * The badge shows LIVE through reconnects; only the end clears it.
 */
export function sessionEventPatch(event) {
  switch (event.type) {
    case 'state': {
      const recordingState = event.state === 'done' ? 'done' : event.state === 'error' ? 'error' : 'recording';
      const patch = { recordingState, connectionState: event.state };
      if (event.detail) patch.recordingError = event.detail;
      return { patch, ended: event.state === 'done' || event.state === 'error' };
    }
    case 'final':
      return { patch: { liveTextAppend: event.text, partialText: '' } };
    case 'partial':
      return { patch: { partialText: event.text } };
    case 'finished':
      return { patch: event.taskUid ? { taskUid: event.taskUid } : null };
    case 'dropped':
      return { patch: { recordingError: 'اتصال طولانی قطع بود؛ بخشی از ابتدای صدای ذخیره‌شده کنار گذاشته شد.' } };
    case 'error':
      // The session reconnects after server errors; show why it happened.
      return { patch: event.detail ? { recordingError: event.detail } : null };
    default:
      return { patch: null };
  }
}

/**
 * A realtime session that sends 16 kHz 16-bit mono audio to Mirza.
 * report(patch) stores a state change; onEnd() runs once when it is over.
 */
export function createTranscriber({ getToken, report, onEnd, realtimeUrl = CONFIG.realtimeUrl }) {
  return new RealtimeSession({
    config: {
      audio_format: 'pcm_s16le',
      sample_rate: SAMPLE_RATE,
      num_channels: 1,
      language_hints: ['fa', 'en'],
      enable_endpoint_detection: true,
      enable_language_identification: true,
      enable_speaker_diarization: true,
    },
    openSocket: (token) => new WebSocket(`${realtimeUrl}?access_token=${encodeURIComponent(token)}`),
    getToken,
    onEvent: (event) => {
      const { patch, ended } = sessionEventPatch(event);
      if (patch) report(patch);
      if (ended) onEnd();
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
}
