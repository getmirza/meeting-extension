import assert from 'node:assert/strict';
import { test } from 'node:test';

import { startDeviceLogin, finishDeviceLogin } from '../auth-flow.js';
import { renderLoginState } from '../login-view.js';

const config = {
  ussoBaseUrl: 'https://sso.test/api/sso/v1',
  clientId: 'mirza-meeting-extension',
  defaultScope: 'openid profile read write',
};

// Mirrors chrome.storage.local: get(defaults) merges, set(values) patches.
function fakeStorage(initial = {}) {
  const data = { ...initial };
  return {
    data,
    async get(defaults = {}) {
      return { ...defaults, ...data };
    },
    async set(values) {
      Object.assign(data, values);
    },
  };
}

function json(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

const deviceAuthorization = {
  device_code: 'dc-123',
  user_code: 'RS2X-BDH2',
  verification_uri: 'https://getmirza.ir/auth/device',
  verification_uri_complete: 'https://getmirza.ir/auth/device?user_code=RS2X-BDH2',
  expires_in: 600,
  interval: 5,
};

// Element stand-in: just enough of textContent/href/classList for the view.
function fakeElement() {
  const classes = new Set(['hidden']);
  return {
    textContent: '',
    href: '',
    classList: {
      toggle(name, force) {
        if (force) classes.add(name);
        else classes.delete(name);
      },
      contains: (name) => classes.has(name),
    },
  };
}

test('popup shows the user_code returned by device_authorization', async () => {
  const storage = fakeStorage();
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: String(init.body) });
    return json(200, deviceAuthorization);
  };

  const pending = await startDeviceLogin(config, { fetchImpl, storage, now: () => 1000 });

  assert.equal(calls[0].url, 'https://sso.test/api/sso/v1/oauth/device_authorization');
  assert.match(calls[0].body, /client_id=mirza-meeting-extension/);
  assert.equal(pending.userCode, 'RS2X-BDH2');
  assert.equal(storage.data.authState, 'waiting');

  // The popup renders from stored state, so a reopened popup still shows it.
  const els = { loginButton: fakeElement(), pending: fakeElement(), userCode: fakeElement(), approveLink: fakeElement() };
  renderLoginState(els, await storage.get());

  assert.equal(els.userCode.textContent, 'RS2X-BDH2');
  assert.equal(els.pending.classList.contains('hidden'), false);
  assert.equal(els.loginButton.classList.contains('hidden'), true);
  assert.equal(els.approveLink.href, deviceAuthorization.verification_uri_complete);
});

test('a second login click reuses the unexpired code instead of issuing a new one', async () => {
  const storage = fakeStorage();
  let issued = 0;
  const fetchImpl = async () => {
    issued += 1;
    return json(200, deviceAuthorization);
  };
  await startDeviceLogin(config, { fetchImpl, storage, now: () => 1000 });
  const again = await startDeviceLogin(config, { fetchImpl, storage, now: () => 2000 });

  assert.equal(issued, 1);
  assert.equal(again.userCode, 'RS2X-BDH2');
});

test('polling returns tokens after approval and stores accessToken as signed_in', async () => {
  const storage = fakeStorage();
  await startDeviceLogin(config, {
    fetchImpl: async () => json(200, deviceAuthorization),
    storage,
    now: () => 0,
  });

  const polled = [];
  const tokenResponses = [
    json(400, { error_code: 'authorization_pending', message: { fa: 'در انتظار تأیید کاربر.' } }),
    json(200, { access_token: 'at-1', refresh_token: 'rt-1' }),
  ];
  const fetchImpl = async (url, init) => {
    polled.push({ url, body: String(init.body) });
    return tokenResponses.shift();
  };

  await finishDeviceLogin(config, { fetchImpl, storage, sleep: async () => {}, now: () => 0 });

  assert.equal(polled.length, 2);
  assert.equal(polled[0].url, 'https://sso.test/api/sso/v1/oauth/token');
  assert.match(polled[0].body, /device_code=dc-123/);
  assert.equal(storage.data.accessToken, 'at-1');
  assert.equal(storage.data.refreshToken, 'rt-1');
  assert.equal(storage.data.authState, 'signed_in');
  assert.equal(storage.data.userCode, '');
  assert.equal(storage.data.deviceCode, '');

  const els = { loginButton: fakeElement(), pending: fakeElement(), userCode: fakeElement(), approveLink: fakeElement() };
  renderLoginState(els, await storage.get());
  assert.equal(els.pending.classList.contains('hidden'), true);
});

test('a denied request stores the Persian error and clears the code', async () => {
  const storage = fakeStorage();
  await startDeviceLogin(config, {
    fetchImpl: async () => json(200, deviceAuthorization),
    storage,
    now: () => 0,
  });

  await assert.rejects(
    finishDeviceLogin(config, {
      fetchImpl: async () => json(400, { error_code: 'access_denied', message: { fa: 'دسترسی رد شد.' } }),
      storage,
      sleep: async () => {},
      now: () => 0,
    }),
    { message: 'دسترسی رد شد.' },
  );
  assert.equal(storage.data.authState, 'error');
  assert.equal(storage.data.authError, 'دسترسی رد شد.');
  assert.equal(storage.data.accessToken ?? '', '');
  assert.equal(storage.data.userCode, '');
});

test('a late approval after logout does not sign the user back in', async () => {
  const storage = fakeStorage();
  await startDeviceLogin(config, {
    fetchImpl: async () => json(200, deviceAuthorization),
    storage,
    now: () => 0,
  });

  const fetchImpl = async () => {
    // User logs out while the token request is in flight.
    await storage.set({ authState: 'logged_out', deviceCode: '', userCode: '' });
    return json(200, { access_token: 'late', refresh_token: '' });
  };
  await finishDeviceLogin(config, { fetchImpl, storage, sleep: async () => {}, now: () => 0 });

  assert.equal(storage.data.accessToken ?? '', '');
  assert.equal(storage.data.authState, 'logged_out');
});

test('finish is a no-op when nothing is pending or the code expired', async () => {
  const storage = fakeStorage({ authState: 'waiting', deviceCode: 'old', deviceExpiresAt: 500 });
  let fetched = false;
  await finishDeviceLogin(config, {
    fetchImpl: async () => {
      fetched = true;
      return json(200, {});
    },
    storage,
    sleep: async () => {},
    now: () => 1000,
  });

  assert.equal(fetched, false);
  assert.equal(storage.data.authState, 'expired');
  assert.equal(storage.data.deviceCode, '');
});
