import { renderLoginState } from './login-view.js';
import { liveTranscript } from './recorder-state.js';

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
const dashboardLink = $('#dashboard-link');
const templateBtns = document.querySelectorAll('.template-pill');
const targetTabEl = $('#target-tab');
const useMicInput = $('#use-mic');

let selectedTemplate = 'minutes';
let popupTabTitle = '';

// tabCapture records the tab the popup was opened on, so name it.
chrome.tabs.query({ active: true, lastFocusedWindow: true }).then(([tab]) => {
  popupTabTitle = tab?.title || tab?.url || '';
  if (!targetTabEl.textContent) targetTabEl.textContent = popupTabTitle;
});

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
  if (signedIn && state.recordingState === 'error' && state.recordingError) showError(state.recordingError);
  if (!signedIn && state.authState === 'expired') showError('کد ورود منقضی شد. دوباره روی «ورود با میرزا» بزنید.');

  const recording = state.recordingState === 'recording';
  startButton.classList.toggle('hidden', recording);
  stopButton.classList.toggle('hidden', !recording);
  // While recording, name the recorded tab, not the one the popup is on now.
  targetTabEl.textContent = recording ? state.recordingTabTitle || popupTabTitle : popupTabTitle;
  useMicInput.checked = state.useMic !== false;
  useMicInput.disabled = recording;

  statusDot.className = 'status-dot';
  if (recording) {
    statusDot.classList.add('recording');
    statusText.textContent = 'در حال رونویسی و دیکتیشن زنده…';
  } else if (state.recordingState === 'done') {
    statusDot.classList.add('active');
    statusText.textContent = 'ضبط به پایان رسید. متن رونویسی آماده است.';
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

  if (state.taskUid) {
    dashboardLink.href = `https://getmirza.ir/dashboard/ai/voice?task=${encodeURIComponent(state.taskUid)}`;
    dashboardLink.classList.remove('hidden');
  } else {
    dashboardLink.classList.add('hidden');
  }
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

// Recording
startButton.addEventListener('click', async () => {
  try {
    showError('');
    transcriptArea.value = '';
    resultArea.value = '';
    resultBox.classList.add('hidden');
    await send({ type: 'START_RECORDING', useMic: useMicInput.checked });
    await refresh();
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
    showError('متن رونویسی خالی است. ابتدا صحبتی ضبط یا تایپ کنید.');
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
