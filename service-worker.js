import { CONFIG } from './config.js';
import { startDeviceLogin, finishDeviceLogin, getValidAccessToken } from './auth-flow.js';
import { addTaskUid, appendFinal, recordingBadge } from './recorder-state.js';
import { startBlockReason } from './capture.js';
import { createTabRecorder } from './firefox/tab-recorder.js';

const OFFSCREEN_URL = 'offscreen.html';
// Chrome, Edge, Brave and Opera capture the tab in an offscreen document;
// Firefox has neither, so it listens inside the page (firefox/tab-recorder.js).
const HAS_TAB_CAPTURE = Boolean(chrome.offscreen);

async function getSettings() {
  return chrome.storage.local.get({
    accessToken: '',
    refreshToken: '',
    authState: '',
    authError: '',
    userCode: '',
    verificationUri: '',
    verificationUriComplete: '',
    recordingState: 'idle',
    connectionState: '',
    recordingError: '',
    recordingTabTitle: '',
    liveText: '',
    partialText: '',
    taskUid: '',
    taskUids: [],
    processedResult: '',
    lastTemplate: 'minutes'
  });
}

async function saveSettings(values) {
  await chrome.storage.local.set(values);
}

// One poller at a time; USSO answers slow_down to parallel polls.
let polling = null;

// A pending timer alone does not keep an MV3 worker alive; an extension API
// call each tick does, so the poll outlives the closed popup.
async function keepAliveSleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
  await chrome.storage.local.get('authState');
}

function ensurePolling() {
  if (!polling) {
    polling = finishDeviceLogin(CONFIG, { storage: chrome.storage.local, sleep: keepAliveSleep })
      .catch(() => {}) // the error is stored as authError for the popup
      .finally(() => {
        polling = null;
      });
  }
  return polling;
}

// Returns at once with user_code; the popup shows it while polling runs here.
async function login() {
  const pending = await startDeviceLogin(CONFIG, { storage: chrome.storage.local });
  ensurePolling();
  return pending;
}

// One refresh at a time: a used refresh token may be rotated by USSO.
let refreshing = null;

function validAccessToken() {
  if (!refreshing) {
    refreshing = getValidAccessToken(CONFIG, { storage: chrome.storage.local }).finally(() => {
      refreshing = null;
    });
  }
  return refreshing;
}

// The capture lives in an offscreen document: it has no window to close and
// keeps the tab audio flowing for the whole meeting. The popup passes the
// stream id because only it holds the user gesture tabCapture requires.
async function hasOffscreen() {
  if (!HAS_TAB_CAPTURE) return false;
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  return contexts.length > 0;
}

async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  await chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ['USER_MEDIA'],
    justification: 'Transcribe the audio of the meeting tab the user chose.',
  });
}

async function closeOffscreen() {
  if (await hasOffscreen()) await chrome.offscreen.closeDocument().catch(() => {});
}

let tabRecorder = null;

function firefoxRecorder() {
  tabRecorder ??= createTabRecorder({
    report: (state) => saveRecorderEvent(state),
    getToken: () => validAccessToken(),
  });
  return tabRecorder;
}

const INTERRUPTED = 'رونویسی قطع شد، چون فایرفاکس بخش پس‌زمینهٔ افزونه را بست. برای ادامه دوباره «شروع رونویسی» را بزنید.';

if (!HAS_TAB_CAPTURE) {
  // Built at load so the port listener exists before a page connects.
  firefoxRecorder();
  // Firefox's recorder lives in this background page. A fresh load with a
  // stored "recording" means it was unloaded mid-meeting: say so, never stay stuck.
  getSettings().then(({ recordingState }) => {
    if (recordingState === 'recording' && !firefoxRecorder().isRunning()) {
      return saveSettings({ recordingState: 'error', connectionState: '', partialText: '', recordingError: INTERRUPTED });
    }
    return null;
  }).catch(() => {});
}

async function recorderRunning() {
  return HAS_TAB_CAPTURE ? hasOffscreen() : firefoxRecorder().isRunning();
}

// A second start while the first still awaits (sign-in check, page setup) must
// not overwrite the running one's state.
let starting = false;

async function startRecording(message) {
  if (starting) throw new Error('رونویسی در حال شروع است.');
  starting = true;
  try {
    return await startRecordingOnce(message);
  } finally {
    starting = false;
  }
}

async function startRecordingOnce({ streamId, tabId, title, useMic }) {
  const { recordingState } = await getSettings();
  // A "recording" state without a live recorder is left over from a crash.
  const running = recordingState === 'recording' && (await recorderRunning());
  const blocked = startBlockReason(running ? 'recording' : 'idle');
  if (blocked) throw new Error(blocked);
  if (HAS_TAB_CAPTURE && !streamId) throw new Error('شناسه‌ی صدای تب دریافت نشد.');
  if (!HAS_TAB_CAPTURE && typeof tabId !== 'number') throw new Error('تب جلسه پیدا نشد.');

  await validAccessToken();
  if (HAS_TAB_CAPTURE) {
    await closeOffscreen();
    await ensureOffscreen();
  }
  await saveSettings({
    recordingState: 'recording',
    connectionState: 'connecting',
    recordingError: '',
    recordingTabTitle: title || '',
    liveText: '',
    partialText: '',
    taskUid: '',
    taskUids: [],
    processedResult: '',
  });
  const response = HAS_TAB_CAPTURE
    ? await chrome.runtime.sendMessage({ target: 'offscreen', type: 'OFFSCREEN_START', streamId, useMic: Boolean(useMic) })
    : await firefoxRecorder().start({ tabId, useMic: Boolean(useMic) }).then(() => ({ ok: true }), (error) => ({ error: error.message }));
  if (response?.error) {
    await saveSettings({ recordingState: 'error', connectionState: '', recordingError: response.error });
    await closeOffscreen();
    throw new Error(response.error);
  }
  return { ok: true };
}

async function showRecordingBadge(recordingState) {
  const badge = recordingBadge(recordingState);
  await chrome.action.setBadgeBackgroundColor({ color: badge.color });
  await chrome.action.setBadgeText({ text: badge.text });
  await chrome.action.setTitle({ title: badge.title });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.recordingState) {
    showRecordingBadge(changes.recordingState.newValue).catch(() => {});
  }
});
// A browser restart ends any capture; clear a stale "recording" badge.
chrome.runtime.onStartup.addListener(() => {
  saveSettings({ recordingState: 'idle', connectionState: '', partialText: '' })
    .then(() => showRecordingBadge('idle'));
});

async function stopRecording() {
  // Returns at once; the recorder finishes sending in the background.
  if (HAS_TAB_CAPTURE) {
    await chrome.runtime.sendMessage({ type: 'RECORDER_STOP' }).catch(() => {});
  } else if (firefoxRecorder().isRunning()) {
    firefoxRecorder().stop().catch(() => {});
  } else {
    // No recorder behind a stored "recording": end it so the popup is not stuck.
    const { recordingState } = await getSettings();
    if (recordingState === 'recording') await saveSettings({ recordingState: 'done', connectionState: '', partialText: '' });
  }
  return { ok: true };
}

// Recorder events arrive faster than storage writes; serialize them so an
// appended final chunk is never lost to a concurrent read-modify-write.
let recorderWrites = Promise.resolve();

function saveRecorderEvent(state) {
  recorderWrites = recorderWrites.then(async () => {
    const patch = { ...state };
    if (state.liveTextAppend) {
      const { liveText } = await getSettings();
      patch.liveText = appendFinal(liveText, state.liveTextAppend);
      delete patch.liveTextAppend;
    }
    if (state.taskUid) {
      const { taskUids } = await getSettings();
      patch.taskUids = addTaskUid(taskUids, state.taskUid);
    }
    await saveSettings(patch);
    // The audio is released by now; the hidden document is no longer needed.
    if (state.recordingState === 'done' || state.recordingState === 'error') await closeOffscreen();
  }).catch(() => {});
  return recorderWrites;
}

async function processMeeting({ text, template = 'minutes' }) {
  if (!text || !text.trim()) throw new Error('متن رونویسی خالی است.');
  const accessToken = await validAccessToken();

  const response = await fetch(`${CONFIG.toolkitBaseUrl}/dictation/meeting/process`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      text: text.trim(),
      template: template,
    }),
  });

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.detail || err.message?.fa || 'پردازش هوشمند متن با خطا مواجه شد.');
  }

  const data = await response.json();
  await saveSettings({
    processedResult: data.result || '',
    lastTemplate: template,
  });
  return data;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  // RECORDER_STOP and OFFSCREEN_START are for the offscreen document.
  if (message.type === 'RECORDER_STOP' || message.target === 'offscreen') return false;
  const action = async () => {
    switch (message.type) {
      case 'GET_STATE': {
        const state = await getSettings();
        // Resume a sign-in whose poller died with a restarted worker.
        if (state.authState === 'waiting') ensurePolling();
        return state;
      }
      case 'LOGIN':
        return login();
      case 'LOGOUT':
        await saveSettings({
          accessToken: '',
          refreshToken: '',
          authState: 'logged_out',
          authError: '',
          deviceCode: '',
          userCode: '',
        });
        return { ok: true };
      case 'GET_TOKEN':
        try {
          return { token: await validAccessToken() };
        } catch (error) {
          return { error: error.message, fatal: Boolean(error.fatal) };
        }
      case 'START_RECORDING':
        return startRecording(message);
      case 'STOP_RECORDING':
        return stopRecording();
      case 'PROCESS_MEETING':
        return processMeeting(message);
      case 'RECORDER_EVENT':
        if (message.state) await saveRecorderEvent(message.state);
        return { ok: true };
      default:
        throw new Error('درخواست ناشناخته است.');
    }
  };

  action().then(sendResponse).catch((error) => sendResponse({ error: error.message }));
  return true;
});
