// Recorder window: the user picks the meeting tab in Chrome's share dialog,
// and its audio (plus the mic, if chosen) streams to Mirza. It runs in a
// visible window because getDisplayMedia needs a page that stays open.
import { downsampleToPcm16 } from './audio.js';
import { RealtimeSession } from './realtime-session.js';

const REALTIME_URL = 'wss://getmirza.ir/api/ai/v1/transcribes/realtime';
const SAMPLE_RATE = 16000;

const $ = (selector) => document.querySelector(selector);
const startButton = $('#start');
const stopButton = $('#stop');
const statusText = $('#status');
const statusDot = $('#status-dot');
const targetTabEl = $('#target-tab');
const useMicInput = $('#use-mic');
const pickHint = $('#pick-hint');
const liveEl = $('#live');
const liveFinalEl = $('#live-final');
const livePartialEl = $('#live-partial');
const errorEl = $('#error');
const dashboardLink = $('#dashboard-link');

let session = null;
let audioContext = null;
let processor = null;
let streams = [];

const STATUS = {
  connecting: 'در حال اتصال به میرزا…',
  recording: 'در حال ضبط و رونویسی زنده…',
  reconnecting: 'اتصال قطع شد؛ صدا ذخیره می‌شود و دوباره وصل می‌شویم…',
  stopping: 'در حال ارسال صدای باقی‌مانده و نهایی‌سازی…',
  done: 'ضبط به پایان رسید.',
  error: 'ضبط متوقف شد.',
};

function showError(message) {
  errorEl.textContent = message;
  errorEl.classList.toggle('hidden', !message);
}

function report(state) {
  return chrome.runtime.sendMessage({ type: 'RECORDER_EVENT', state }).catch(() => {});
}

function showState(state) {
  statusText.textContent = STATUS[state] || '';
  statusDot.className = 'status-dot';
  if (state === 'recording' || state === 'connecting' || state === 'stopping') statusDot.classList.add('recording');
  if (state === 'reconnecting') statusDot.classList.add('reconnecting');
  if (state === 'done') statusDot.classList.add('active');
  const active = !['idle', 'done', 'error'].includes(state);
  startButton.classList.toggle('hidden', active);
  stopButton.classList.toggle('hidden', !active);
  stopButton.disabled = state === 'stopping';
  useMicInput.disabled = active;
}

function scrollLive() {
  liveEl.scrollTop = liveEl.scrollHeight;
}

async function getToken() {
  const response = await chrome.runtime.sendMessage({ type: 'GET_TOKEN' });
  if (response?.error) throw Object.assign(new Error(response.error), { fatal: Boolean(response.fatal) });
  return response.token;
}

function onSessionEvent(event) {
  switch (event.type) {
    case 'state': {
      showState(event.state);
      if (event.detail) showError(event.detail);
      // The badge shows REC through reconnects; only the end clears it.
      const recordingState = event.state === 'done' ? 'done' : event.state === 'error' ? 'error' : 'recording';
      report({ recordingState, connectionState: event.state, ...(event.detail ? { recordingError: event.detail } : {}) });
      if (event.state === 'done' || event.state === 'error') releaseAudio();
      break;
    }
    case 'final':
      liveFinalEl.textContent += event.text;
      livePartialEl.textContent = '';
      report({ liveTextAppend: event.text, partialText: '' });
      scrollLive();
      break;
    case 'partial':
      livePartialEl.textContent = event.text;
      report({ partialText: event.text });
      scrollLive();
      break;
    case 'finished':
      if (event.taskUid) {
        dashboardLink.href = `https://getmirza.ir/dashboard/ai/voice?task=${encodeURIComponent(event.taskUid)}`;
        dashboardLink.classList.remove('hidden');
        report({ taskUid: event.taskUid });
      }
      break;
    case 'dropped':
      showError('اتصال طولانی قطع بود؛ بخشی از ابتدای صدای ذخیره‌شده کنار گذاشته شد.');
      break;
    case 'error':
      // The session reconnects after server errors; show why it happened.
      if (event.detail) showError(event.detail);
      break;
    default:
      break;
  }
}

async function pickMeetingTab() {
  const display = await navigator.mediaDevices.getDisplayMedia({
    video: { displaySurface: 'browser' },
    audio: { suppressLocalAudioPlayback: false },
    preferCurrentTab: false,
    selfBrowserSurface: 'exclude',
    surfaceSwitching: 'include',
    systemAudio: 'exclude',
    monitorTypeSurfaces: 'exclude',
  });
  if (display.getAudioTracks().length === 0) {
    display.getTracks().forEach((track) => track.stop());
    throw new Error('صدای تب به اشتراک گذاشته نشد. دوباره تب را انتخاب کنید و «Also share tab audio» را روشن بگذارید.');
  }
  return display;
}

async function start() {
  showError('');
  liveFinalEl.textContent = '';
  livePartialEl.textContent = '';
  dashboardLink.classList.add('hidden');

  let display;
  try {
    display = await pickMeetingTab();
  } catch (error) {
    if (error.name !== 'NotAllowedError') showError(error.message);
    return;
  }
  const tabLabel = display.getVideoTracks()[0]?.label || 'تب انتخاب‌شده';
  targetTabEl.textContent = tabLabel;
  pickHint.classList.add('hidden');
  streams = [display];

  let microphone = null;
  if (useMicInput.checked) {
    try {
      microphone = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      streams.push(microphone);
    } catch {
      showError('دسترسی میکروفن داده نشد؛ فقط صدای تب ضبط می‌شود.');
    }
  }

  audioContext = new AudioContext();
  processor = audioContext.createScriptProcessor(4096, 1, 1);
  audioContext.createMediaStreamSource(new MediaStream(display.getAudioTracks())).connect(processor);
  if (microphone) audioContext.createMediaStreamSource(microphone).connect(processor);
  // The tab keeps playing on its own; the processor only needs a silent sink.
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
  // Chrome's "Stop sharing" bar ends the tab audio track.
  display.getAudioTracks()[0].addEventListener('ended', () => stop());

  await report({
    recordingState: 'recording',
    connectionState: 'connecting',
    recordingError: '',
    recordingTabTitle: tabLabel,
    liveText: '',
    partialText: '',
    taskUid: '',
    processedResult: '',
  });
  session.start();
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

async function stop() {
  if (!session) return;
  const current = session;
  // Stop capturing now; the session still sends audio kept from a disconnect.
  if (processor) processor.onaudioprocess = null;
  await current.stop();
  releaseAudio();
  if (session === current) session = null;
}

startButton.addEventListener('click', start);
stopButton.addEventListener('click', stop);

$('#copy-transcript').addEventListener('click', async () => {
  const text = liveFinalEl.textContent + livePartialEl.textContent;
  if (text) await navigator.clipboard.writeText(text);
});

// The popup's stop button reaches the recorder through the service worker.
chrome.runtime.onMessage.addListener((message) => {
  if (message.type === 'RECORDER_STOP') stop();
  return false;
});

window.addEventListener('beforeunload', (event) => {
  if (session) event.preventDefault();
});

showState('idle');
