// Offscreen document: holds the audio of the one tab chosen in the popup and
// streams it to Mirza for live transcription. It has no UI and no file is
// recorded. It stays alive while the popup is closed and the user switches tabs.
import { downsampleToPcm16 } from './audio.js';
import { RealtimeSession } from './realtime-session.js';
import { captureConstraints } from './capture.js';

const REALTIME_URL = 'wss://getmirza.ir/api/ai/v1/transcribes/realtime';
const SAMPLE_RATE = 16000;

let session = null;
let audioContext = null;
let processor = null;
let streams = [];

function report(state) {
  return chrome.runtime.sendMessage({ type: 'RECORDER_EVENT', state }).catch(() => {});
}

async function getToken() {
  const response = await chrome.runtime.sendMessage({ type: 'GET_TOKEN' });
  if (response?.error) throw Object.assign(new Error(response.error), { fatal: Boolean(response.fatal) });
  return response.token;
}

function releaseAudio() {
  if (processor) processor.onaudioprocess = null;
  processor?.disconnect();
  audioContext?.close();
  streams.forEach((stream) => stream.getTracks().forEach((track) => track.stop()));
  processor = null;
  audioContext = null;
  streams = [];
}

function onSessionEvent(event) {
  switch (event.type) {
    case 'state': {
      // The badge shows LIVE through reconnects; only the end clears it.
      const recordingState = event.state === 'done' ? 'done' : event.state === 'error' ? 'error' : 'recording';
      report({ recordingState, connectionState: event.state, ...(event.detail ? { recordingError: event.detail } : {}) });
      if (event.state === 'done' || event.state === 'error') {
        releaseAudio();
        session = null;
      }
      break;
    }
    case 'final':
      report({ liveTextAppend: event.text, partialText: '' });
      break;
    case 'partial':
      report({ partialText: event.text });
      break;
    case 'finished':
      if (event.taskUid) report({ taskUid: event.taskUid });
      break;
    case 'dropped':
      report({ recordingError: 'اتصال طولانی قطع بود؛ بخشی از ابتدای صدای ذخیره‌شده کنار گذاشته شد.' });
      break;
    case 'error':
      // The session reconnects after server errors; show why it happened.
      if (event.detail) report({ recordingError: event.detail });
      break;
    default:
      break;
  }
}

async function start({ streamId, useMic }) {
  if (session) throw new Error('رونویسی در حال انجام است.');

  const tabStream = await navigator.mediaDevices.getUserMedia(captureConstraints(streamId));
  streams = [tabStream];
  if (tabStream.getAudioTracks().length === 0) {
    releaseAudio();
    throw new Error('صدای این تب گرفته نشد. تب را دوباره باز کنید و امتحان کنید.');
  }

  let microphone = null;
  let micError = '';
  if (useMic) {
    try {
      microphone = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      streams.push(microphone);
    } catch {
      micError = 'دسترسی میکروفن داده نشد؛ فقط صدای تب رونویسی می‌شود.';
    }
  }

  audioContext = new AudioContext();
  await audioContext.resume();
  processor = audioContext.createScriptProcessor(4096, 1, 1);
  const tabSource = audioContext.createMediaStreamSource(tabStream);
  tabSource.connect(processor);
  // Capturing a tab mutes it for the user; play it back so the meeting stays audible.
  tabSource.connect(audioContext.destination);
  if (microphone) audioContext.createMediaStreamSource(microphone).connect(processor);
  // The processor only needs a silent sink; the mic must never play back.
  const silent = audioContext.createGain();
  silent.gain.value = 0;
  processor.connect(silent);
  silent.connect(audioContext.destination);

  session = new RealtimeSession({
    config: {
      audio_format: 'pcm_s16le',
      sample_rate: SAMPLE_RATE,
      num_channels: 1,
      language_hints: ['fa', 'en'],
      enable_endpoint_detection: true,
      enable_language_identification: true,
      enable_speaker_diarization: true,
    },
    openSocket: (token) => new WebSocket(`${REALTIME_URL}?access_token=${encodeURIComponent(token)}`),
    getToken,
    onEvent: onSessionEvent,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
  processor.onaudioprocess = (event) => {
    session?.pushAudio(downsampleToPcm16(event.inputBuffer.getChannelData(0), audioContext.sampleRate, SAMPLE_RATE));
  };
  // The tab closed or the capture was revoked: finish and send what we have.
  tabStream.getAudioTracks()[0].addEventListener('ended', () => stop());

  await report({ recordingError: micError });
  session.start();
}

async function stop() {
  if (!session) return;
  const current = session;
  // Stop capturing now; the session still sends audio kept from a disconnect.
  if (processor) processor.onaudioprocess = null;
  await current.stop();
  releaseAudio();
  if (session === current) session = null;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type === 'RECORDER_STOP') {
    stop();
    return false;
  }
  if (message.target === 'offscreen' && message.type === 'OFFSCREEN_START') {
    start(message)
      .then(() => sendResponse({ ok: true }))
      .catch((error) => {
        releaseAudio();
        session = null;
        sendResponse({ error: error.message });
      });
    return true;
  }
  return false;
});
