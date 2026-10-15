import assert from 'node:assert/strict';
import { test } from 'node:test';

import { RealtimeSession, backoffDelay } from '../realtime-session.js';

// Stand-in for a browser WebSocket; the test plays the server.
class FakeSocket {
  constructor(token) {
    this.token = token;
    this.readyState = 0;
    this.sent = [];
  }
  send(data) {
    this.sent.push(data);
  }
  close() {
    this.serverClose(1000);
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  serverSend(message) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  serverClose(code = 1006, reason = '') {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
async function settle() {
  for (let i = 0; i < 5; i += 1) await tick();
}

function harness({ tokens = ['t1', 't2', 't3', 't4', 't5', 't6'], maxBufferBytes } = {}) {
  const sockets = [];
  const events = [];
  const delays = [];
  let tokenIndex = 0;
  const session = new RealtimeSession({
    config: { audio_format: 'pcm_s16le', sample_rate: 16000 },
    openSocket: (token) => {
      const socket = new FakeSocket(token);
      sockets.push(socket);
      return socket;
    },
    getToken: async () => tokens[tokenIndex++],
    onEvent: (event) => events.push(event),
    sleep: async (ms) => {
      delays.push(ms);
    },
    maxBufferBytes,
  });
  return { session, sockets, events, delays, states: () => events.filter((e) => e.type === 'state').map((e) => e.state) };
}

const audio = (byte, size = 4) => new Uint8Array(size).fill(byte).buffer;
const bytesOf = (sent) => sent.filter((d) => typeof d !== 'string').map((d) => new Uint8Array(d)[0]);

test('sends the config first, then audio as it comes', async () => {
  const h = harness();
  h.session.start();
  await settle();
  h.sockets[0].open();
  h.session.pushAudio(audio(1));
  assert.equal(JSON.parse(h.sockets[0].sent[0]).sample_rate, 16000);
  assert.deepEqual(bytesOf(h.sockets[0].sent), [1]);
  assert.deepEqual(h.states(), ['connecting', 'recording']);
});

test('keeps audio from a disconnect and sends it in order after reconnecting', async () => {
  const h = harness();
  h.session.start();
  await settle();
  h.sockets[0].open();
  h.session.pushAudio(audio(1));
  h.sockets[0].serverClose(1006);
  h.session.pushAudio(audio(2));
  h.session.pushAudio(audio(3));
  await settle();
  assert.equal(h.sockets.length, 2);
  assert.equal(h.sockets[1].token, 't2', 'each connection asks for a fresh token');
  h.sockets[1].open();
  h.session.pushAudio(audio(4));
  assert.equal(typeof h.sockets[1].sent[0], 'string', 'config comes before the kept audio');
  assert.deepEqual(bytesOf(h.sockets[1].sent), [2, 3, 4]);
  assert.deepEqual(h.states(), ['connecting', 'recording', 'reconnecting', 'recording']);
});

test('backs off between failed reconnects and resets after success', async () => {
  const h = harness();
  h.session.start();
  await settle();
  h.sockets[0].open();
  h.sockets[0].serverClose(1006);
  await settle();
  h.sockets[1].serverClose(1006);
  await settle();
  h.sockets[2].open();
  h.sockets[2].serverClose(1006);
  await settle();
  assert.deepEqual(h.delays, [backoffDelay(1), backoffDelay(2), backoffDelay(1)]);
  assert.ok(backoffDelay(1) < backoffDelay(2));
  assert.equal(backoffDelay(50), backoffDelay(51), 'the delay has a ceiling');
});

test('drops the oldest kept audio past the limit and reports it', async () => {
  const h = harness({ maxBufferBytes: 8 });
  h.session.start();
  await settle();
  h.session.pushAudio(audio(1));
  h.session.pushAudio(audio(2));
  h.session.pushAudio(audio(3));
  h.sockets[0].open();
  assert.deepEqual(bytesOf(h.sockets[0].sent), [2, 3]);
  assert.deepEqual(h.events.find((e) => e.type === 'dropped'), { type: 'dropped', bytes: 4 });
});

test('forwards final and partial text', async () => {
  const h = harness();
  h.session.start();
  await settle();
  h.sockets[0].open();
  h.sockets[0].serverSend({ type: 'partial', text: 'سلا' });
  h.sockets[0].serverSend({ type: 'final', text: 'سلام' });
  assert.deepEqual(
    h.events.filter((e) => e.type === 'partial' || e.type === 'final'),
    [{ type: 'partial', text: 'سلا' }, { type: 'final', text: 'سلام' }],
  );
});

test('stop sends end and finishes on the server finished message', async () => {
  const h = harness();
  h.session.start();
  await settle();
  h.sockets[0].open();
  const stopped = h.session.stop();
  assert.deepEqual(JSON.parse(h.sockets[0].sent.at(-1)), { type: 'end' });
  h.sockets[0].serverSend({ type: 'finished', task_uid: 'task-1', file_url: 'https://f' });
  h.sockets[0].serverClose(1000);
  await stopped;
  assert.equal(h.states().at(-1), 'done');
  assert.deepEqual(h.events.find((e) => e.type === 'finished'), { type: 'finished', taskUid: 'task-1', fileUrl: 'https://f' });
  await settle();
  assert.equal(h.sockets.length, 1, 'no reconnect after a stop');
});

test('stop while disconnected reconnects, sends the kept audio, then ends', async () => {
  const h = harness();
  h.session.start();
  await settle();
  h.sockets[0].open();
  h.sockets[0].serverClose(1006);
  h.session.pushAudio(audio(7));
  const stopped = h.session.stop();
  await settle();
  h.sockets[1].open();
  assert.deepEqual(bytesOf(h.sockets[1].sent), [7]);
  assert.deepEqual(JSON.parse(h.sockets[1].sent.at(-1)), { type: 'end' });
  h.sockets[1].serverSend({ type: 'finished', task_uid: 'task-2' });
  h.sockets[1].serverClose(1000);
  await stopped;
  assert.equal(h.states().at(-1), 'done');
});

test('a server session that ends by itself is continued in a new one', async () => {
  const h = harness();
  h.session.start();
  await settle();
  h.sockets[0].open();
  h.sockets[0].serverSend({ type: 'error', detail: 'Audio buffer exceeds limit' });
  h.sockets[0].serverSend({ type: 'finished', task_uid: 'task-a' });
  h.sockets[0].serverClose(1000);
  await settle();
  assert.equal(h.sockets.length, 2);
  assert.ok(h.events.some((e) => e.type === 'finished' && e.taskUid === 'task-a'));
});

test('a sign-in that cannot be renewed stops reconnecting with an error', async () => {
  const sockets = [];
  const events = [];
  const session = new RealtimeSession({
    config: {},
    openSocket: (token) => {
      const socket = new FakeSocket(token);
      sockets.push(socket);
      return socket;
    },
    getToken: async () => {
      throw Object.assign(new Error('دوباره وارد شوید.'), { fatal: true });
    },
    onEvent: (event) => events.push(event),
    sleep: async () => {},
  });
  session.start();
  await settle();
  assert.equal(sockets.length, 0);
  assert.deepEqual(events.at(-1), { type: 'state', state: 'error', detail: 'دوباره وارد شوید.' });
});
