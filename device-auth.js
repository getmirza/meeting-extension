// RFC 8628 device-code polling. USSO returns errors as
// {error_code, detail, message: {fa, en} | string}; RFC servers use {error}.

function errorCode(body) {
  return body.error || body.error_code || '';
}

function errorMessage(body) {
  const { message } = body;
  if (typeof message === 'string' && message) return message;
  return message?.fa || body.detail || 'ورود به میرزا انجام نشد.';
}

export async function pollDeviceToken(
  { tokenUrl, clientId, deviceCode, interval, expiresIn },
  {
    fetchImpl = fetch,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now = Date.now,
  } = {},
) {
  const deadline = now() + expiresIn * 1000;
  let delay = Math.max(interval, 5) * 1000;
  while (now() < deadline) {
    await sleep(delay);
    const body = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      client_id: clientId,
      device_code: deviceCode,
    });
    const response = await fetchImpl(tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    if (response.ok) return response.json();
    const error = await response.json().catch(() => ({}));
    const code = errorCode(error);
    if (code === 'authorization_pending') continue;
    if (code === 'slow_down') {
      delay += 5000;
      continue;
    }
    throw new Error(errorMessage(error));
  }
  throw new Error('زمان ورود تمام شد. دوباره تلاش کن.');
}
