import { isOffscreenCommand, closedSocketState } from './recorder-state.js';

let audioContext;
let processor;
let tabStream;
let microphoneStream;
let socket;
let stopping = false;
let finished = false;
let serverError = '';

function sendState(state) {
  return chrome.runtime.sendMessage({ type: 'OFFSCREEN_EVENT', state });
}

function floatToPcm16(input) {
  const output = new ArrayBuffer(input.length * 2);
  const view = new DataView(output);
  for (let index = 0; index < input.length; index += 1) {
    const sample = Math.max(-1, Math.min(1, input[index]));
    view.setInt16(index * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }
  return output;
}

async function startRecording({ streamId, accessToken, useMic = true }) {
  // A second start must not leak the previous capture and socket.
  if (socket) {
    socket.onclose = null; // its late close must not end the new recording
    socket.close();
  }
  cleanup();
  stopping = false;
  finished = false;
  serverError = '';
  audioContext = new AudioContext();

  // Tab Audio
  tabStream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
    video: false,
  });

  // Microphone Audio: only when the user asked for it; optional if permission is missing
  microphoneStream = null;
  if (useMic) {
    try {
      microphoneStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    } catch (err) {
      console.warn('Microphone access denied or unavailable, continuing with tab audio only:', err);
    }
  }

  const tabSource = audioContext.createMediaStreamSource(tabStream);
  const silentOutput = audioContext.createGain();
  silentOutput.gain.value = 0;

  processor = audioContext.createScriptProcessor(4096, 1, 1);

  // Play tab audio back so user can hear call
  tabSource.connect(audioContext.destination);

  // Connect tab to processor
  tabSource.connect(processor);

  // Connect microphone if available
  if (microphoneStream) {
    const microphoneSource = audioContext.createMediaStreamSource(microphoneStream);
    microphoneSource.connect(processor);
  }

  processor.connect(silentOutput);
  silentOutput.connect(audioContext.destination);

  socket = new WebSocket(`wss://getmirza.ir/api/ai/v1/transcribes/realtime?access_token=${encodeURIComponent(accessToken)}`);
  socket.binaryType = 'arraybuffer';

  socket.onopen = () => {
    socket.send(JSON.stringify({
      audio_format: 'pcm_s16le',
      sample_rate: audioContext.sampleRate,
      num_channels: 1,
      language_hints: ['fa', 'en'],
      enable_endpoint_detection: true,
      enable_language_identification: true,
      enable_speaker_diarization: true,
    }));
    sendState({ recordingState: 'recording', liveText: '' });
  };

  socket.onmessage = (event) => {
    try {
      const message = JSON.parse(event.data);
      if (message.type === 'final' && message.text) {
        sendState({ liveTextAppend: message.text, partialText: '' });
      }
      if (message.type === 'partial') {
        sendState({ partialText: message.text || '' });
      }
      if (message.type === 'finished') {
        finished = true;
        sendState({
          recordingState: 'done',
          taskUid: message.task_uid || '',
          fileUrl: message.file_url || ''
        });
        cleanup();
      }
      if (message.type === 'error') {
        serverError = message.detail || 'خطا در ارتباط صوتی';
        sendState({ recordingState: 'error', recordingError: serverError });
      }
    } catch (e) {
      console.error('Failed to parse socket message:', e);
    }
  };

  // onerror carries no detail and is always followed by onclose.
  socket.onclose = (event) => {
    const state = closedSocketState({ finished, stopping, code: event.code, reason: event.reason, serverError });
    if (state) sendState(state);
    cleanup();
  };

  processor.onaudioprocess = (event) => {
    if (!stopping && socket?.readyState === WebSocket.OPEN) {
      socket.send(floatToPcm16(event.inputBuffer.getChannelData(0)));
    }
  };
}

function cleanup() {
  processor?.disconnect();
  tabStream?.getTracks().forEach((track) => track.stop());
  microphoneStream?.getTracks().forEach((track) => track.stop());
  audioContext?.close();
  processor = null;
  tabStream = null;
  microphoneStream = null;
  audioContext = null;
  socket = null;
}

function stopRecording() {
  stopping = true;
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: 'end' }));
  } else {
    cleanup();
    sendState({ recordingState: 'idle' });
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!isOffscreenCommand(message)) return false;
  const action = message.type === 'OFFSCREEN_START' ? startRecording(message) : stopRecording();
  Promise.resolve(action)
    .then(() => sendResponse({ ok: true }))
    .catch((error) => {
      sendState({ recordingState: 'error', recordingError: error.message });
      sendResponse({ error: error.message });
    });
  return true;
});
