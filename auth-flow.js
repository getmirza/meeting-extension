// Device sign-in that survives the popup closing and the MV3 service worker
// restarting: the pending device code lives in storage, not in memory, so the
// popup can always show user_code and polling can resume from storage.
import { pollDeviceToken } from './device-auth.js';

const CLEARED_DEVICE = {
  deviceCode: '',
  userCode: '',
  verificationUri: '',
  verificationUriComplete: '',
  deviceInterval: 0,
  deviceExpiresAt: 0,
};

async function requestDeviceCode(config, fetchImpl) {
  const body = new URLSearchParams({ client_id: config.clientId, scope: config.defaultScope });
  const response = await fetchImpl(`${config.ussoBaseUrl}/oauth/device_authorization`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!response.ok) throw new Error('دریافت کد ورود از میرزا ناموفق بود.');
  return response.json();
}

function pendingView(state) {
  return {
    userCode: state.userCode,
    verificationUri: state.verificationUri,
    verificationUriComplete: state.verificationUriComplete,
  };
}

/** Get a user_code (reusing an unexpired one) and store it as pending. */
export async function startDeviceLogin(config, { fetchImpl = fetch, storage, now = Date.now }) {
  const current = await storage.get({ authState: '', deviceCode: '', deviceExpiresAt: 0 });
  if (current.authState === 'waiting' && current.deviceCode && current.deviceExpiresAt > now()) {
    return pendingView(await storage.get());
  }

  const device = await requestDeviceCode(config, fetchImpl);
  const pending = {
    authState: 'waiting',
    authError: '',
    deviceCode: device.device_code,
    userCode: device.user_code,
    verificationUri: device.verification_uri,
    verificationUriComplete: device.verification_uri_complete || device.verification_uri,
    deviceInterval: device.interval || 5,
    deviceExpiresAt: now() + device.expires_in * 1000,
  };
  await storage.set(pending);
  return pendingView(pending);
}

/** Poll the stored device code until approved, then store the tokens. */
export async function finishDeviceLogin(config, { fetchImpl = fetch, storage, sleep, now = Date.now }) {
  const pending = await storage.get({ authState: '', deviceCode: '', deviceInterval: 5, deviceExpiresAt: 0 });
  if (pending.authState !== 'waiting' || !pending.deviceCode) return;
  if (pending.deviceExpiresAt <= now()) {
    await storage.set({ ...CLEARED_DEVICE, authState: 'expired' });
    return;
  }

  // Only the login that is still current may write its result: a logout or a
  // newer code during polling must not be overwritten by this one.
  const stillCurrent = async () => (await storage.get({ deviceCode: '' })).deviceCode === pending.deviceCode;

  let tokens;
  try {
    tokens = await pollDeviceToken(
      {
        tokenUrl: `${config.ussoBaseUrl}/oauth/token`,
        clientId: config.clientId,
        deviceCode: pending.deviceCode,
        interval: pending.deviceInterval,
        expiresIn: Math.max(0, (pending.deviceExpiresAt - now()) / 1000),
      },
      { fetchImpl, sleep, now },
    );
  } catch (error) {
    if (await stillCurrent()) {
      await storage.set({ ...CLEARED_DEVICE, authState: 'error', authError: error.message });
    }
    throw error;
  }

  if (!(await stillCurrent())) return;
  await storage.set({
    ...CLEARED_DEVICE,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token || '',
    authState: 'signed_in',
    authError: '',
  });
}
