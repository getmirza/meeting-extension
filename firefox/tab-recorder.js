// Firefox only. Records the chosen tab without tab capture: page-capture.js
// runs in the meeting page and sends raw samples; relay.js (below) passes them
// through a port to this background page, which streams them to Mirza.
// When the tab is closed or reloaded the port drops and the transcription ends,
// as in Chrome.
import { downsampleToPcm16 } from '../audio.js';
import { SAMPLE_RATE, createTranscriber } from '../transcriber.js';

const PORT_NAME = 'mirza-capture';

/** Runs in the page's isolated content-script world: page messages to the port and back. */
function relay(nonce) {
  const port = chrome.runtime.connect({ name: 'mirza-capture' });
  const fromPage = (event) => {
    if (event.source === window && event.data?.mirzaCapture === nonce) port.postMessage(event.data.message);
  };
  window.addEventListener('message', fromPage);
  port.onMessage.addListener((message) => window.postMessage({ mirzaCommand: nonce, ...message }, '*'));
  // The background stopped or restarted: the page must stop listening too.
  port.onDisconnect.addListener(() => {
    window.removeEventListener('message', fromPage);
    window.postMessage({ mirzaCommand: nonce, type: 'stop' }, '*');
  });
}

/** Starts the listener in the page; returns {ok, micError} or {error}. */
function startInPage(nonce, useMic) {
  return window.__mirzaTabCapture.start(nonce, useMic);
}

/**
 * report(patch) stores recorder state; getToken() returns a valid access token.
 * One recording at a time.
 */
export function createTabRecorder({ report, getToken }) {
  let recording = null; // { tabId, port, session }

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== PORT_NAME) return;
    const current = recording;
    if (!current || current.port || port.sender?.tab?.id !== current.tabId) {
      port.disconnect();
      return;
    }
    current.port = port;
    port.onMessage.addListener((message) => {
      if (message?.type === 'audio') {
        if (isAudioChunk(message)) current.session.pushAudio(downsampleToPcm16(message.samples, message.sampleRate, SAMPLE_RATE));
      } else if (message?.type === 'notice') {
        report({ recordingError: message.text });
      }
    });
    // Tab closed, reloaded or navigated away: finish and send what we have.
    port.onDisconnect.addListener(() => {
      if (recording === current) stop();
    });
  });

  async function start({ tabId, useMic }) {
    if (recording) throw new Error('رونویسی در حال انجام است.');
    const nonce = crypto.randomUUID();
    const session = createTranscriber({
      getToken,
      report,
      onEnd: () => {
        if (recording?.session === session) release();
      },
    });
    const current = { tabId, port: null, session, started: false };
    recording = current;
    try {
      const target = { tabId };
      await chrome.scripting.executeScript({ target, func: relay, args: [nonce] });
      await chrome.scripting.executeScript({ target, world: 'MAIN', files: ['firefox/page-capture.js'] });
      const [{ result } = {}] = await chrome.scripting.executeScript({
        target, world: 'MAIN', func: startInPage, args: [nonce, Boolean(useMic)],
      });
      // Stopped while starting: stop() already ended it and stored the state.
      if (recording !== current) return;
      if (!result || result.error) throw new Error(result?.error || 'شروع رونویسی در این تب ممکن نشد.');
      await report({ recordingError: result.micError || '' });
    } catch (error) {
      if (recording !== current) return;
      release();
      throw new Error(friendlyError(error));
    }
    if (recording !== current) return;
    current.started = true;
    session.start();
  }

  async function stop() {
    const current = recording;
    if (!current) return;
    if (!current.started) {
      // Nothing was sent yet; dropping the port also tells the page to stop.
      release();
      await report({ recordingState: 'done', connectionState: '', partialText: '' });
      return;
    }
    try {
      current.port?.postMessage({ type: 'stop' });
    } catch {
      // The page is already gone (closed or reloaded); nothing to tell it.
    }
    // Kept audio from a disconnect is still sent before the session ends.
    await current.session.stop();
    if (recording === current) release();
  }

  function release() {
    const port = recording?.port;
    recording = null;
    try {
      port?.disconnect();
    } catch {
      // already closed with the tab
    }
  }

  return { start, stop, isRunning: () => Boolean(recording) };
}

// The page can post anything; only plausible raw-sample chunks are sent on.
function isAudioChunk(message) {
  return message.samples instanceof Float32Array && message.samples.length <= 16384
    && Number.isFinite(message.sampleRate) && message.sampleRate >= 8000 && message.sampleRate <= 192000;
}

function friendlyError(error) {
  const text = String(error?.message || error);
  if (/Missing host permission|Cannot access|privileged|not allowed/i.test(text)) {
    return 'فایرفاکس اجازهٔ رونویسی این تب را نداد. در تب جلسه، دوباره روی آیکون میرزا بزنید و «شروع رونویسی» را بزنید.';
  }
  return text;
}
