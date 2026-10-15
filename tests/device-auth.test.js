import assert from 'node:assert/strict';
import { test } from 'node:test';

import { pollDeviceToken } from '../device-auth.js';

// USSO token errors are {error_code, detail, message}, not RFC {error}.
function ussoError(errorCode, fa) {
  return { ok: false, json: async () => ({ error_code: errorCode, detail: errorCode, message: { fa } }) };
}

function okTokens() {
  return { ok: true, json: async () => ({ access_token: 'a', refresh_token: 'r' }) };
}

function harness(responses) {
  const delays = [];
  let calls = 0;
  return {
    delays,
    get calls() {
      return calls;
    },
    deps: {
      fetchImpl: async () => responses[calls++],
      sleep: async (ms) => {
        delays.push(ms);
      },
      now: () => 0,
    },
  };
}

const args = { tokenUrl: 'https://sso.test/oauth/token', clientId: 'ext', deviceCode: 'dc', interval: 5, expiresIn: 600 };

test('keeps polling while USSO says authorization_pending', async () => {
  const h = harness([ussoError('authorization_pending', 'در انتظار'), okTokens()]);
  const tokens = await pollDeviceToken(args, h.deps);
  assert.equal(tokens.access_token, 'a');
  assert.equal(h.calls, 2);
});

test('slow_down widens the poll interval', async () => {
  const h = harness([ussoError('slow_down', 'آهسته'), okTokens()]);
  await pollDeviceToken(args, h.deps);
  assert.deepEqual(h.delays, [5000, 10000]);
});

test('still accepts the RFC 8628 error field', async () => {
  const pending = { ok: false, json: async () => ({ error: 'authorization_pending' }) };
  const h = harness([pending, okTokens()]);
  await pollDeviceToken(args, h.deps);
  assert.equal(h.calls, 2);
});

test('access_denied stops with the Persian message', async () => {
  const h = harness([ussoError('access_denied', 'دسترسی رد شد.')]);
  await assert.rejects(pollDeviceToken(args, h.deps), { message: 'دسترسی رد شد.' });
});

test('times out after expires_in', async () => {
  let t = 0;
  const h = harness(Array(10).fill(ussoError('authorization_pending', '')));
  const deps = { ...h.deps, now: () => t, sleep: async (ms) => { t += ms; } };
  await assert.rejects(pollDeviceToken({ ...args, expiresIn: 12 }, deps), /زمان ورود تمام شد/);
});
