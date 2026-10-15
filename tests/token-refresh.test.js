import assert from 'node:assert/strict';
import { test } from 'node:test';

import { getValidAccessToken } from '../auth-flow.js';

const config = { ussoBaseUrl: 'https://sso.test/api/sso/v1', clientId: 'mirza-meeting-extension' };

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

// A JWT whose payload carries exp (seconds); the signature is not checked here.
function jwt(exp) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'ES256' })}.${part({ exp })}.sig`;
}

const NOW = 1_000_000_000_000;
const now = () => NOW;

test('a token with time left is returned without a request', async () => {
  const storage = fakeStorage({ accessToken: jwt(NOW / 1000 + 600), refreshToken: 'r1' });
  const fetchImpl = async () => assert.fail('no request expected');
  assert.equal(await getValidAccessToken(config, { storage, fetchImpl, now }), storage.data.accessToken);
});

test('a token close to expiry is renewed with the refresh token and stored', async () => {
  const fresh = jwt(NOW / 1000 + 600);
  const storage = fakeStorage({ accessToken: jwt(NOW / 1000 + 30), refreshToken: 'r1' });
  let request;
  const fetchImpl = async (url, init) => {
    request = { url, body: Object.fromEntries(init.body) };
    return { ok: true, json: async () => ({ access_token: fresh, refresh_token: 'r2' }) };
  };
  assert.equal(await getValidAccessToken(config, { storage, fetchImpl, now }), fresh);
  assert.equal(request.url, 'https://sso.test/api/sso/v1/oauth/token');
  assert.deepEqual(request.body, { grant_type: 'refresh_token', client_id: 'mirza-meeting-extension', refresh_token: 'r1' });
  assert.equal(storage.data.accessToken, fresh);
  assert.equal(storage.data.refreshToken, 'r2');
});

test('a refresh without a new refresh token keeps the old one', async () => {
  const storage = fakeStorage({ accessToken: jwt(NOW / 1000 - 5), refreshToken: 'r1' });
  const fetchImpl = async () => ({ ok: true, json: async () => ({ access_token: jwt(NOW / 1000 + 600) }) });
  await getValidAccessToken(config, { storage, fetchImpl, now });
  assert.equal(storage.data.refreshToken, 'r1');
});

test('a rejected refresh signs out and is fatal', async () => {
  const storage = fakeStorage({ accessToken: jwt(NOW / 1000 - 5), refreshToken: 'r1', authState: 'signed_in' });
  const fetchImpl = async () => ({ ok: false, status: 400, json: async () => ({ error_code: 'invalid_grant' }) });
  await assert.rejects(getValidAccessToken(config, { storage, fetchImpl, now }), (error) => error.fatal === true);
  assert.equal(storage.data.accessToken, '');
  assert.equal(storage.data.authState, 'expired');
});

test('a network failure during refresh is not fatal, so the caller retries', async () => {
  const storage = fakeStorage({ accessToken: jwt(NOW / 1000 - 5), refreshToken: 'r1' });
  const fetchImpl = async () => {
    throw new TypeError('Failed to fetch');
  };
  await assert.rejects(getValidAccessToken(config, { storage, fetchImpl, now }), (error) => !error.fatal);
  assert.equal(storage.data.refreshToken, 'r1');
});

test('no sign-in is fatal', async () => {
  await assert.rejects(
    getValidAccessToken(config, { storage: fakeStorage(), fetchImpl: async () => assert.fail(), now }),
    (error) => error.fatal === true,
  );
});
