import { CONFIG } from './config.js';
import { startDeviceLogin, finishDeviceLogin } from './auth-flow.js';
import { appendFinal, recordingBadge } from './recorder-state.js';

const OFFSCREEN_URL = 'offscreen.html';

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
    recordingError: '',
    recordingTabTitle: '',
    useMic: true,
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

async function ensureOffscreenDocument() {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)],
  });
  if (contexts.length === 0) {
    await chrome.offscreen.createDocument({
      url: OFFSCREEN_URL,
      reasons: ['USER_MEDIA'],
      justification: 'ترکیب صدای جلسه مرورگر و میکروفن برای رونویسی و دیکتیشن realtime.',
    });
  }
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

async function startRecording({ useMic = true } = {}) {
  const { accessToken } = await getSettings();
  if (!accessToken) throw new Error('ابتدا با حساب میرزا وارد شوید.');
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.id) throw new Error('تب فعلی مرورگر در دسترس نیست.');

  const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
  await ensureOffscreenDocument();
  // Reset before starting, so early transcript events are not overwritten.
  await saveSettings({
    recordingState: 'recording',
    recordingError: '',
    recordingTabTitle: tab.title || tab.url || '',
    useMic,
    taskUid: '',
    liveText: '',
    partialText: '',
    processedResult: ''
  });
  await chrome.runtime.sendMessage({ type: 'OFFSCREEN_START', streamId, accessToken, useMic });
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
  saveSettings({ recordingState: 'idle', partialText: '' }).then(() => showRecordingBadge('idle'));
});

async function stopRecording() {
  await ensureOffscreenDocument();
  await chrome.runtime.sendMessage({ type: 'OFFSCREEN_STOP' });
  return { ok: true };
}

async function processMeeting({ text, template = 'minutes' }) {
  const { accessToken } = await getSettings();
  if (!accessToken) throw new Error('ابتدا با حساب میرزا وارد شوید.');
  if (!text || !text.trim()) throw new Error('متن رونویسی خالی است.');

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
      case 'START_RECORDING':
        return startRecording(message);
      case 'STOP_RECORDING':
        return stopRecording();
      case 'PROCESS_MEETING':
        return processMeeting(message);
      case 'OFFSCREEN_EVENT':
        if (message.state) {
          const current = await getSettings();
          const patch = { ...message.state };
          if (message.state.liveTextAppend) {
            patch.liveText = appendFinal(current.liveText, message.state.liveTextAppend);
            delete patch.liveTextAppend;
          }
          await saveSettings(patch);
        }
        return { ok: true };
      default:
        throw new Error('درخواست ناشناخته است.');
    }
  };

  action().then(sendResponse).catch((error) => sendResponse({ error: error.message }));
  return true;
});
