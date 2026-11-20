import { renderLoginState } from './login-view.js';
import { liveTranscript } from './recorder-state.js';
import { targetTabInfo } from './capture.js';

const $ = (selector) => document.querySelector(selector);
const loginEls = {
  loginButton: $('#login'),
  pending: $('#device-pending'),
  userCode: $('#device-code'),
  approveLink: $('#approve-link'),
};
const copyCodeBtn = $('#copy-code');
const statusText = $('#status');
const statusDot = $('#status-dot');
const errorEl = $('#error');
const loginPanel = $('#login-panel');
const recordPanel = $('#record-panel');
const startButton = $('#start');
const stopButton = $('#stop');
const logoutBtn = $('#logout-btn');
const transcriptArea = $('#transcript-text');
const copyTranscriptBtn = $('#copy-transcript');
const processBtn = $('#process-btn');
const resultBox = $('#result-box');
const resultArea = $('#result-text');
const copyResultBtn = $('#copy-result');
const taskLinks = $('#task-links');
const templateBtns = document.querySelectorAll('.template-pill');
const sourceCard = $('#source-card');
const targetTabEl = $('#target-tab');
const micToggle = $('#mic-toggle');
const micHint = $('#mic-hint');
const useMicInput = $('#use-mic');

let selectedTemplate = 'minutes';

function showError(message) {
  errorEl.textContent = message;
  errorEl.classList.toggle('hidden', !message);
}

function applyState(state) {
  const signedIn = Boolean(state.accessToken);
  loginPanel.classList.toggle('hidden', signedIn);
  recordPanel.classList.toggle('hidden', !signedIn);
  logoutBtn.classList.toggle('hidden', !signedIn);
  renderLoginState(loginEls, state);
  if (!signedIn && state.authState === 'error' && state.authError) showError(state.authError);
  if (signedIn && state.recordingError) showError(state.recordingError);
  if (!signedIn && state.authState === 'expired') showError('ورود منقضی شد. دوباره روی «ورود با میرزا» بزنید.');

  const recording = state.recordingState === 'recording';
  startButton.classList.toggle('hidden', recording);
  stopButton.classList.toggle('hidden', !recording);
  sourceCard.classList.toggle('hidden', !recording);
  micToggle.classList.toggle('hidden', recording);
  micHint.classList.toggle('hidden', recording);
  targetTabEl.textContent = state.recordingTabTitle || '';

  statusDot.className = 'status-dot';
  if (recording && state.connectionState === 'reconnecting') {
    statusDot.classList.add('recording');
    statusText.textContent = 'اتصال قطع شد؛ صدا ذخیره می‌شود و دوباره وصل می‌شویم…';
  } else if (recording) {
    statusDot.classList.add('recording');
    statusText.textContent = 'در حال رونویسی و دیکتیشن زنده…';
  } else if (state.recordingState === 'done') {
    statusDot.classList.add('active');
    statusText.textContent = 'رونویسی به پایان رسید. متن آماده است.';
  } else if (signedIn) {
    statusDot.classList.add('active');
    statusText.textContent = 'آماده رونویسی از تب مرورگر';
  } else if (state.authState === 'waiting') {
    statusText.textContent = 'در انتظار تأیید کد در صفحه میرزا…';
  } else {
    statusText.textContent = 'برای شروع وارد حساب کاربری شوید.';
  }

  if (state.liveText !== undefined && state.liveText !== null) {
    if (!transcriptArea.value || recording) {
      transcriptArea.value = liveTranscript(state);
      transcriptArea.scrollTop = transcriptArea.scrollHeight;
    }
  }

  if (state.processedResult) {
    resultArea.value = state.processedResult;
    resultBox.classList.remove('hidden');
  }

  if (state.lastTemplate) {
    selectedTemplate = state.lastTemplate;
    templateBtns.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.template === selectedTemplate);
    });
  }

  renderTaskLinks(state.taskUids?.length ? state.taskUids : [state.taskUid].filter(Boolean));
}

// A long or interrupted meeting is saved as several server sessions; link each.
function renderTaskLinks(taskUids) {
  taskLinks.replaceChildren(...taskUids.map((uid, index) => {
    const link = document.createElement('a');
    link.className = 'dashboard-link';
    link.target = '_blank';
    link.href = `https://getmirza.ir/dashboard/ai/voice?task=${encodeURIComponent(uid)}`;
    link.textContent = taskUids.length > 1 ? `بخش ${index + 1} در داشبورد میرزا ↗` : 'مشاهده در داشبورد میرزا ↗';
    return link;
  }));
  taskLinks.classList.toggle('hidden', taskUids.length === 0);
}

async function send(message) {
  const response = await chrome.runtime.sendMessage(message);
  if (response?.error) throw new Error(response.error);
  return response;
}

async function refresh() {
  const state = await send({ type: 'GET_STATE' });
  applyState(state);
}

// Template Selection
templateBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    templateBtns.forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    selectedTemplate = btn.dataset.template;
    const label = btn.textContent;
    processBtn.textContent = `✨ استخراج ${label} با هوش مصنوعی`;
  });
});

// Auth
$('#login').addEventListener('click', async () => {
  try {
    showError('');
    statusText.textContent = 'در حال دریافت کد ورود…';
    await send({ type: 'LOGIN' });
    await refresh();
  } catch (caught) {
    showError(caught.message);
  }
});

logoutBtn.addEventListener('click', async () => {
  try {
    await send({ type: 'LOGOUT' });
    await refresh();
  } catch (caught) {
    showError(caught.message);
  }
});

async function micPermission() {
  try {
    return (await navigator.permissions.query({ name: 'microphone' })).state;
  } catch {
    return 'prompt';
  }
}

chrome.storage.local.get({ useMic: true }).then(({ useMic }) => {
  useMicInput.checked = useMic;
});
useMicInput.addEventListener('change', () => chrome.storage.local.set({ useMic: useMicInput.checked }));

// Recording
startButton.addEventListener('click', async () => {
  try {
    showError('');
    transcriptArea.value = '';
    resultArea.value = '';
    resultBox.classList.add('hidden');
    // Only the tab that was active when the popup opened is captured, so a
    // music tab playing elsewhere never mixes in.
    const { tabId, title } = targetTabInfo(await chrome.tabs.query({ active: true, currentWindow: true }));
    const useMic = useMicInput.checked;
    if (!chrome.tabCapture) {
      // Firefox: the recorder listens inside the meeting page, which asks for
      // the microphone itself (the meeting site usually has it already).
      await send({ type: 'START_RECORDING', tabId, title, useMic });
      return;
    }
    if (useMic && (await micPermission()) !== 'granted') {
      // Only a visible extension page can ask; the hidden capture page cannot.
      await chrome.tabs.create({ url: chrome.runtime.getURL('mic-permission.html') });
      showError('اجازه‌ی میکروفن را در تب بازشده بدهید و دوباره «شروع رونویسی» را بزنید.');
      return;
    }
    // The stream id needs this popup's user gesture; the service worker cannot ask.
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
    await send({ type: 'START_RECORDING', streamId, title, useMic });
  } catch (caught) {
    showError(caught.message);
  }
});

stopButton.addEventListener('click', async () => {
  try {
    statusText.textContent = 'در حال ذخیره‌سازی صوت و بستن استریم…';
    await send({ type: 'STOP_RECORDING' });
    await refresh();
  } catch (caught) {
    showError(caught.message);
  }
});

// Secondary Processing
processBtn.addEventListener('click', async () => {
  const text = transcriptArea.value.trim();
  if (!text) {
    showError('متن رونویسی خالی است. ابتدا رونویسی کنید یا متن را تایپ کنید.');
    return;
  }
  try {
    showError('');
    processBtn.disabled = true;
    const originalText = processBtn.textContent;
    processBtn.textContent = '⏳ در حال استخراج و تحلیل هوشمند…';
    const res = await send({
      type: 'PROCESS_MEETING',
      text: text,
      template: selectedTemplate,
    });
    resultArea.value = res.result || '';
    resultBox.classList.remove('hidden');
    processBtn.textContent = originalText;
    processBtn.disabled = false;
    await refresh();
  } catch (caught) {
    processBtn.disabled = false;
    processBtn.textContent = '✨ تلاش مجدد استخراج';
    showError(caught.message);
  }
});

// Copy to Clipboard
copyCodeBtn.addEventListener('click', async () => {
  if (loginEls.userCode.textContent) {
    await navigator.clipboard.writeText(loginEls.userCode.textContent);
    copyCodeBtn.textContent = '✓ کپی شد';
    setTimeout(() => { copyCodeBtn.textContent = '📋 کپی کد'; }, 1600);
  }
});

copyTranscriptBtn.addEventListener('click', async () => {
  if (transcriptArea.value) {
    await navigator.clipboard.writeText(transcriptArea.value);
    copyTranscriptBtn.textContent = '✓ کپی شد';
    setTimeout(() => { copyTranscriptBtn.textContent = '📋 کپی متن'; }, 1600);
  }
});

copyResultBtn.addEventListener('click', async () => {
  if (resultArea.value) {
    await navigator.clipboard.writeText(resultArea.value);
    copyResultBtn.textContent = '✓ کپی شد';
    setTimeout(() => { copyResultBtn.textContent = '📋 کپی خروجی'; }, 1600);
  }
});

chrome.storage.onChanged.addListener(() => refresh().catch(() => {}));
refresh().catch((caught) => showError(caught.message));
