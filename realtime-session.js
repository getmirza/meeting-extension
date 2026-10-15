// Realtime transcription over a WebSocket that survives disconnects: audio
// recorded while offline is kept and sent, in order, after reconnecting. Each
// connection is its own server session, so the transcript continues across them.
// Kept free of chrome/WebSocket globals so it is testable.

const OPEN = 1;
// After stop, give up sending kept audio after this many failed connects.
const MAX_STOP_ATTEMPTS = 5;

export function backoffDelay(attempt) {
  return Math.min(1000 * 2 ** (attempt - 1), 15000);
}

export class RealtimeSession {
  /**
   * openSocket(token) returns a WebSocket-like object; getToken() returns a
   * valid access token or throws (error.fatal stops reconnecting); onEvent
   * receives {type: state|final|partial|error|finished|dropped, ...}.
   * maxBufferBytes defaults to about 10 minutes of 16 kHz 16-bit mono.
   */
  constructor({ config, openSocket, getToken, onEvent, sleep, maxBufferBytes = 19_200_000 }) {
    this.config = config;
    this.openSocket = openSocket;
    this.getToken = getToken;
    this.onEvent = onEvent;
    this.sleep = sleep;
    this.maxBufferBytes = maxBufferBytes;
    this.pending = [];
    this.pendingBytes = 0;
    this.socket = null;
    this.live = false;
    this.attempt = 0;
    this.stopping = false;
    this.endSent = false;
    this.state = 'idle';
    this.done = new Promise((resolve) => {
      this.resolveDone = resolve;
    });
  }

  start() {
    this.setState('connecting');
    this.connect();
  }

  pushAudio(buffer) {
    if (this.stopping || this.isOver()) return;
    if (this.live && this.socket?.readyState === OPEN) {
      this.socket.send(buffer);
      return;
    }
    this.pending.push(buffer);
    this.pendingBytes += buffer.byteLength;
    let dropped = 0;
    while (this.pendingBytes > this.maxBufferBytes) {
      const oldest = this.pending.shift();
      this.pendingBytes -= oldest.byteLength;
      dropped += oldest.byteLength;
    }
    if (dropped) this.emit({ type: 'dropped', bytes: dropped });
  }

  /** Ends after the kept audio is sent and the server finishes. */
  stop() {
    if (this.isOver() || this.stopping) return this.done;
    this.stopping = true;
    this.setState('stopping');
    if (this.live && this.socket?.readyState === OPEN) this.sendEnd();
    return this.done;
  }

  async connect() {
    let token;
    try {
      token = await this.getToken();
    } catch (error) {
      if (error.fatal) this.finish('error', error.message);
      else this.retry();
      return;
    }
    if (this.isOver()) return;

    const socket = this.openSocket(token);
    socket.binaryType = 'arraybuffer';
    this.socket = socket;
    this.live = false;
    this.endSent = false;
    socket.onopen = () => {
      if (socket !== this.socket) return;
      socket.send(JSON.stringify(this.config));
      this.live = true;
      this.attempt = 0;
      for (const buffer of this.pending) socket.send(buffer);
      this.pending = [];
      this.pendingBytes = 0;
      if (this.stopping) this.sendEnd();
      else this.setState('recording');
    };
    socket.onmessage = (event) => this.handleMessage(event.data);
    socket.onclose = () => {
      if (socket === this.socket) this.handleClose();
    };
  }

  handleMessage(data) {
    let message;
    try {
      message = JSON.parse(data);
    } catch {
      return;
    }
    if ((message.type === 'final' || message.type === 'partial') && message.text) {
      this.emit({ type: message.type, text: message.text });
    } else if (message.type === 'error') {
      this.emit({ type: 'error', detail: message.detail || '' });
    } else if (message.type === 'finished') {
      this.emit({ type: 'finished', taskUid: message.task_uid || '', fileUrl: message.file_url || '' });
    }
  }

  handleClose() {
    this.socket = null;
    this.live = false;
    if (this.isOver()) return;
    // After end, all kept audio was already sent: the session is complete.
    if (this.stopping && this.endSent) {
      this.finish('done');
      return;
    }
    if (!this.stopping) this.setState('reconnecting');
    this.retry();
  }

  async retry() {
    this.attempt += 1;
    if (this.stopping && this.attempt > MAX_STOP_ATTEMPTS) {
      this.emit({ type: 'error', detail: 'ارسال صدای ذخیره‌شده به میرزا ممکن نشد.' });
      this.finish('done');
      return;
    }
    await this.sleep(backoffDelay(this.attempt));
    if (!this.isOver()) this.connect();
  }

  sendEnd() {
    this.endSent = true;
    this.socket.send(JSON.stringify({ type: 'end' }));
  }

  finish(state, detail) {
    if (this.socket) {
      this.socket.onclose = null;
      this.socket.close();
      this.socket = null;
    }
    this.setState(state, detail);
    this.resolveDone();
  }

  isOver() {
    return this.state === 'done' || this.state === 'error';
  }

  setState(state, detail) {
    this.state = state;
    this.emit(detail ? { type: 'state', state, detail } : { type: 'state', state });
  }

  emit(event) {
    this.onEvent(event);
  }
}
