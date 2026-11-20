// End-to-end check of a built package in a real browser, on the test server.
//   node e2e/run.mjs <chrome|edge|brave|opera|firefox> [seconds]
// It plays a test call (440 Hz tone over WebRTC), starts a transcription of
// that tab the way the popup does, stops it, and checks that the fake Mirza
// server received the tab's sound and that its reply reached the extension.
// Browser paths come from env: <NAME>_BIN, e.g. EDGE_BIN=/path/to/msedge.
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const browser = process.argv[2];
const seconds = Number(process.argv[3] || 8);
const isFirefox = browser === 'firefox';
// E2E_MIC=1 also records the (fake) microphone; Firefox only, its page asks for it.
const useMic = process.env.E2E_MIC === '1';
// E2E_LEAVE=1 reloads the meeting page instead of pressing stop (Firefox only):
// what was heard must still be sent and the transcription must end.
const leaveInsteadOfStop = isFirefox && process.env.E2E_LEAVE === '1';
// E2E_DOUBLE=1 presses start twice at once; one recording must run normally.

// ---- fake Mirza: serves the call page and the realtime socket ----
const heard = { sessions: 0, bytes: 0, peak: 0, config: null, ended: 0 };

function startServer() {
  const http = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(readFileSync(join(here, 'call.html')));
  });
  const wss = new WebSocketServer({ server: http, path: '/realtime' });
  wss.on('connection', (socket) => {
    heard.sessions += 1;
    let first = true;
    socket.on('message', (data, isBinary) => {
      if (first && !isBinary) {
        heard.config = JSON.parse(data.toString());
        first = false;
        return;
      }
      if (!isBinary) {
        if (JSON.parse(data.toString()).type === 'end') {
          heard.ended += 1;
          socket.send(JSON.stringify({ type: 'final', text: `heard ${heard.bytes} bytes peak ${heard.peak}` }));
          socket.send(JSON.stringify({ type: 'finished', task_uid: 'e2e-task' }));
          socket.close();
        }
        return;
      }
      const pcm = new Int16Array(data.buffer, data.byteOffset, Math.floor(data.byteLength / 2));
      heard.bytes += data.byteLength;
      for (const sample of pcm) heard.peak = Math.max(heard.peak, Math.abs(sample));
    });
  });
  return new Promise((resolve) => http.listen(0, '127.0.0.1', () => resolve(http)));
}

// ---- the package under test, pointed at the fake server ----
function preparePackage(port) {
  const source = join(root, 'dist', isFirefox ? 'firefox' : 'chromium');
  const dir = mkdtempSync(join(tmpdir(), `mirza-ext-${browser}-`));
  cpSync(source, dir, { recursive: true });
  const config = join(dir, 'config.js');
  writeFileSync(config, readFileSync(config, 'utf8').replace(/realtimeUrl: '[^']*'/, `realtimeUrl: 'ws://127.0.0.1:${port}/realtime'`));
  // Test-only manifest additions. The popup is opened as a tab here, so no
  // toolbar click grants activeTab; "tabs" lets the test find the call tab by url.
  const manifestPath = join(dir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.permissions = [...manifest.permissions, 'tabs'];
  if (isFirefox) {
    manifest.host_permissions = [...manifest.host_permissions, 'http://127.0.0.1/*'];
    // WebDriver may not open moz-extension pages itself; the call page links to it.
    manifest.web_accessible_resources = [{ resources: ['popup.html'], matches: ['http://127.0.0.1/*'] }];
    // Firefox's default extension policy turns ws:// into wss://; the fake server is plain ws.
    manifest.content_security_policy = { extension_pages: "script-src 'self'" };
  }
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  // The test steps (START, STOP, STATE) run inside the popup page: e2e/bridge.js.
  cpSync(join(here, 'bridge.js'), join(dir, 'e2e-bridge.js'));
  const popup = join(dir, 'popup.html');
  writeFileSync(popup, readFileSync(popup, 'utf8').replace('</body>', '<script src="e2e-bridge.js"></script></body>'));
  // Firefox gives no tabs API to an extension page framed by a web page; the
  // background finds the call tab for the test instead.
  const worker = join(dir, 'service-worker.js');
  const unknown = "      default:\n        throw new Error('درخواست ناشناخته است.');";
  const workerSource = readFileSync(worker, 'utf8');
  if (!workerSource.includes(unknown)) throw new Error('test patch point missing in service-worker.js');
  writeFileSync(worker, workerSource.replace(unknown,
    `      case 'E2E_CALL_TAB':\n        return (await chrome.tabs.query({})).find((t) => t.url?.includes('/call'))?.id;\n${unknown}`));
  return dir;
}

// A token the extension accepts without asking the sign-in server.
function fakeToken() {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'none' })}.${part({ exp: Math.floor(Date.now() / 1000) + 3600 })}.x`;
}

// Firefox: runs in the call page and asks the popup iframe for one step.
const ASK_FRAME = `
  const [op, args, done] = arguments;
  const e2eId = Math.random().toString(36).slice(2);
  const onReply = (event) => {
    if (event.data?.e2eReply !== e2eId) return;
    window.removeEventListener('message', onReply);
    done(event.data.result);
  };
  window.addEventListener('message', onReply);
  setTimeout(() => done({ error: op + ': no reply in 20 s' }), 20000);
  document.getElementById('ext').contentWindow.postMessage({ e2eId, op, args }, '*');
`;

// Chrome-family id of an unpacked extension: sha256 of its path, hex mapped to a-p.
function unpackedId(dir) {
  const hex = createHash('sha256').update(dir).digest('hex').slice(0, 32);
  return [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

async function withChromium(dir, run) {
  const { chromium } = await import('playwright-core');
  const executablePath = process.env[`${browser.toUpperCase()}_BIN`];
  const id = unpackedId(dir);
  const profile = mkdtempSync(join(tmpdir(), `mirza-profile-${browser}-`));
  const context = await chromium.launchPersistentContext(profile, {
    executablePath,
    headless: false,
    ignoreDefaultArgs: ['--disable-extensions', '--mute-audio'],
    args: [
      '--headless=new',
      `--disable-extensions-except=${dir}`,
      `--load-extension=${dir}`,
      `--allowlisted-extension-id=${id}`,
      '--disable-features=DisableLoadExtensionCommandLineSwitch',
      '--autoplay-policy=no-user-gesture-required',
      '--no-sandbox',
    ],
  });
  try {
    const call = await context.newPage();
    const ext = await context.newPage();
    const page = {
      openCall: async (url) => {
        await call.goto(url);
        await call.waitForFunction(() => document.getElementById('status').textContent === 'playing', null, { timeout: 15000 });
      },
      openExtension: () => ext.goto(`chrome-extension://${id}/popup.html`),
      run: (op, ...args) => ext.evaluate(([name, values]) => window.e2eOps[name](...values), [op, args])
        .catch((error) => ({ error: String(error) })),
    };
    return await run(page);
  } finally {
    await context.close();
    rmSync(profile, { recursive: true, force: true });
  }
}

async function withFirefox(dir, run) {
  const { Builder } = await import('selenium-webdriver');
  const firefox = await import('selenium-webdriver/firefox.js');
  const uuid = '7e1d2c3b-4a5f-4e6d-8c7b-9a0b1c2d3e4f';
  const options = new firefox.Options()
    .addArguments('-headless')
    .setPreference('media.autoplay.default', 0)
    .setPreference('media.autoplay.blocking_policy', 0)
    .setPreference('media.navigator.streams.fake', true)
    .setPreference('media.navigator.permission.disabled', true)
    .setPreference('extensions.webextensions.uuids', JSON.stringify({ 'meeting-extension@getmirza.ir': uuid }));
  if (process.env.FIREFOX_BIN) options.setBinary(process.env.FIREFOX_BIN);
  // Browser console (extension errors included) goes to the log for diagnosis.
  options.setPreference('devtools.console.stdout.chrome', true).setPreference('devtools.console.stdout.content', true);
  const service = new firefox.ServiceBuilder(process.env.GECKODRIVER_BIN);
  if (process.env.E2E_BROWSER_LOG) service.setStdio(['ignore', 'inherit', 'inherit']);
  const driver = await new Builder().forBrowser('firefox').setFirefoxOptions(options).setFirefoxService(service).build();
  try {
    await driver.installAddon(dir, true);
    const page = {
      openCall: async (url) => {
        await driver.get(url);
        await driver.wait(async () => (await driver.executeScript("return document.getElementById('status').textContent")) === 'playing', 15000);
        // A real user has clicked in the meeting page (joining the call).
        if (!process.env.E2E_NO_CLICK) await driver.findElement({ css: '#status' }).click();
      },
      openExtension: async (port) => {
        // The popup opens over the meeting tab, which stays in front; here the
        // popup page sits in an iframe of the call page itself.
        void port;
        await driver.executeScript(`
          const frame = document.createElement('iframe');
          frame.id = 'ext';
          frame.onload = () => { window.e2eReady = true; };
          frame.src = 'moz-extension://${uuid}/popup.html';
          document.body.append(frame);`);
        await driver.wait(async () => driver.executeScript('return window.e2eReady === true'), 10000);
      },
      run: (op, ...args) => driver.executeAsyncScript(ASK_FRAME, op, args),
      // Leaving the meeting page ends the transcription; the test frame comes back with the page.
      leaveCall: async () => {
        await driver.navigate().refresh();
        await page.openExtension();
      },
    };
    const result = await run(page);
    if (result.failed && process.env.E2E_DIAG) {
      // Which part fails: the page's audio, or the extension's injected listener?
      result.diag = await driver.executeAsyncScript(`const done = arguments[0];
        const c = new AudioContext();
        Promise.race([c.resume(), new Promise((r) => setTimeout(r, 3000))]).then(async () => {
          const page = { state: c.state, active: navigator.userActivation?.hasBeenActive, injected: Boolean(window.__mirzaTabCapture) };
          c.close();
          page.direct = window.__mirzaTabCapture ? await window.__mirzaTabCapture.start('x', false) : null;
          window.__mirzaTabCapture?.stop();
          done(page);
        });`);
    }
    return result;
  } finally {
    await driver.quit();
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const server = await startServer();
  const { port } = server.address();
  const dir = preparePackage(port);
  const launch = isFirefox ? withFirefox : withChromium;
  let result;
  try {
    result = await launch(dir, async (page) => {
      await page.openCall(`http://127.0.0.1:${port}/call`);
      await page.openExtension(port);
      const started = await page.run(process.env.E2E_DOUBLE === '1' ? 'START_TWICE' : 'START', fakeToken(), !isFirefox, useMic);
      if (started?.error) return { failed: `start: ${started.error}`, state: await page.run('STATE') };
      await sleep(seconds * 1000);
      const during = await page.run('STATE');
      if (leaveInsteadOfStop) await page.leaveCall();
      else await page.run('STOP');
      for (let i = 0; i < 30; i += 1) {
        const state = await page.run('STATE');
        if (state.recordingState === 'done' || state.recordingState === 'error') return { during, state };
        await sleep(500);
      }
      return { during, state: await page.run('STATE'), failed: 'did not finish after stop' };
    });
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }

  // 16 kHz 16-bit mono is 32000 bytes a second; ask for at least half of it.
  const expectedBytes = seconds * 16000;
  const checks = {
    started: !result.failed,
    'live while recording': result.during?.recordingState === 'recording',
    'server got the session settings': heard.config?.sample_rate === 16000,
    [`server got audio (${heard.bytes} bytes)`]: heard.bytes >= expectedBytes,
    [`audio is the tab's tone, not silence (peak ${heard.peak})`]: heard.peak > 1000,
    'stop sent the end': heard.ended >= 1,
    'transcript reached the extension': (result.state?.liveText || '').startsWith('heard '),
    'task id stored': (result.state?.taskUids || []).includes('e2e-task'),
    'finished cleanly': result.state?.recordingState === 'done',
    [`no warning shown (${result.state?.recordingError || 'none'})`]: !result.state?.recordingError,
  };
  console.log(JSON.stringify({ browser, seconds, useMic, leaveInsteadOfStop, sessions: heard.sessions, failed: result.failed, state: result.state, diag: result.diag }));
  let ok = true;
  for (const [name, passed] of Object.entries(checks)) {
    console.log(`${passed ? 'PASS' : 'FAIL'} ${browser}: ${name}`);
    ok &&= passed;
  }
  process.exit(ok ? 0 : 1);
}

main().catch((error) => {
  console.error(`FAIL ${browser}: ${error.stack || error}`);
  process.exit(1);
});
