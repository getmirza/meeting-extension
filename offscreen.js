// Offscreen document (Chrome, Edge, Brave, Opera): holds the audio of the one
// tab chosen in the popup and streams it to Mirza for live transcription. It
// has no UI and no file is recorded. It stays alive while the popup is closed
// and the user switches tabs.
import { downsampleToPcm16 } from './audio.js';
import { captureConstraints } from './capture.js';
import { SAMPLE_RATE, createTranscriber } from './transcriber.js';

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

  const current = createTranscriber({
    getToken,
    report,
    onEnd: () => {
      releaseAudio();
      if (session === current) session = null;
    },
  });
  session = current;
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
