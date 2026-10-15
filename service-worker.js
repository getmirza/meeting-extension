import { CONFIG } from './config.js';
import { startDeviceLogin, finishDeviceLogin, getValidAccessToken } from './auth-flow.js';
import { appendFinal, recordingBadge } from './recorder-state.js';

const RECORDER_URL = 'recorder.html';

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
    recorderWindowId: 0,
    liveText: '',
    partialText: '',
    taskUid: '',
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

// The recorder is a window, not the popup: Chrome's tab picker and the audio
// capture need a page that stays open for the whole meeting.
async function openRecorder() {
  await validAccessToken();
  const { recorderWindowId } = await getSettings();
  if (recorderWindowId) {
    try {
      await chrome.windows.update(recorderWindowId, { focused: true });
      return { ok: true };
    } catch {
      // The window was closed; open a new one.
    }
  }
  const created = await chrome.windows.create({ url: RECORDER_URL, type: 'popup', width: 460, height: 760 });
  await saveSettings({ recorderWindowId: created.id });
  return { ok: true };
}

chrome.windows.onRemoved.addListener(async (windowId) => {
  const { recorderWindowId, recordingState } = await getSettings();
  if (windowId !== recorderWindowId) return;
  // Closing the recorder ends the capture.
  await saveSettings({
    recorderWindowId: 0,
    connectionState: '',
    partialText: '',
    ...(recordingState === 'recording' ? { recordingState: 'done' } : {}),
  });
});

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
  saveSettings({ recordingState: 'idle', connectionState: '', partialText: '', recorderWindowId: 0 })
    .then(() => showRecordingBadge('idle'));
});

async function stopRecording() {
  await chrome.runtime.sendMessage({ type: 'RECORDER_STOP' }).catch(() => {});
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
    await saveSettings(patch);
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
  // RECORDER_STOP is for the recorder window; this worker sent it.
  if (message.type === 'RECORDER_STOP') return false;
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
        return openRecorder();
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
