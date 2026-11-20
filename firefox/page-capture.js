// Firefox only. Runs inside the meeting page (Firefox has no tab capture for
// extensions). It listens to the call audio the page itself plays: the voices
// of the other people arrive as live streams on the page's <audio>/<video>
// elements. Only this tab is heard, never music in other tabs. Raw samples go
// to relay.js through window messages; nothing is recorded to a file here.
(() => {
  if (window.__mirzaTabCapture) return;

  const SCAN_MS = 1000;
  // Tell the user when no call audio shows up at all.
  const NO_AUDIO_MS = 15000;

  let context = null;
  let mixer = null;
  let processor = null;
  let microphone = null;
  let scanTimer = null;
  let noAudioTimer = null;
  let nonce = '';
  const heard = new Set(); // ids of the tracks already connected

  function post(message) {
    window.postMessage({ mirzaCapture: nonce, message }, '*');
  }

  // Each audio track once; a track added to a call later is picked up by the next scan.
  function connectTrack(track) {
    if (track.kind !== 'audio' || track.readyState === 'ended' || heard.has(track.id)) return;
    heard.add(track.id);
    context.createMediaStreamSource(new MediaStream([track])).connect(mixer);
    if (noAudioTimer) {
      clearTimeout(noAudioTimer);
      noAudioTimer = null;
    }
  }

  function scan() {
    for (const element of document.querySelectorAll('audio, video')) {
      const stream = element.srcObject;
      if (stream instanceof MediaStream) stream.getAudioTracks().forEach(connectTrack);
    }
  }

  // stop() raises it; a start still waiting (audio, microphone prompt) then gives up.
  let generation = 0;
  const STOPPED = { error: 'رونویسی پیش از شروع متوقف شد.' };

  async function start(newNonce, useMic) {
    if (context) return { error: 'رونویسی در حال انجام است.' };
    const mine = ++generation;
    nonce = newNonce;
    context = new AudioContext();
    // Firefox lets a page run audio only after someone clicked in it; a joined
    // meeting has been clicked. Waiting longer would hang the start button.
    await Promise.race([context.resume(), new Promise((resolve) => setTimeout(resolve, 3000))]);
    if (mine !== generation) return STOPPED;
    if (context.state !== 'running') {
      stop();
      return { error: 'فایرفاکس هنوز اجازهٔ پخش صدا را به این صفحه نداده است. یک بار روی صفحهٔ جلسه کلیک کنید و دوباره «شروع رونویسی» را بزنید.' };
    }
    mixer = context.createGain();
    processor = context.createScriptProcessor(4096, 1, 1);
    mixer.connect(processor);
    // The processor needs a sink to run; a silent one, so nothing plays twice.
    const silent = context.createGain();
    silent.gain.value = 0;
    processor.connect(silent);
    silent.connect(context.destination);
    processor.onaudioprocess = (event) => {
      const samples = new Float32Array(event.inputBuffer.getChannelData(0));
      post({ type: 'audio', samples, sampleRate: context.sampleRate });
    };

    let micError = '';
    if (useMic) {
      try {
        // The meeting site usually has microphone permission already.
        const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
        if (mine !== generation) {
          // Stopped while the user answered the prompt: never leave the mic on.
          stream.getTracks().forEach((track) => track.stop());
          return STOPPED;
        }
        microphone = stream;
        microphone.getAudioTracks().forEach(connectTrack);
      } catch {
        if (mine !== generation) return STOPPED;
        micError = 'دسترسی میکروفن داده نشد؛ فقط صدای تب رونویسی می‌شود.';
      }
    }
    // Armed before the first scan, which clears it when the call is already heard.
    noAudioTimer = setTimeout(() => {
      noAudioTimer = null;
      post({ type: 'notice', text: 'هنوز صدای تماسی در این تب پیدا نشد. اگر جلسه در جریان است و صدا می‌آید، این سایت فعلاً در فایرفاکس پشتیبانی نمی‌شود.' });
    }, NO_AUDIO_MS);
    scan();
    scanTimer = setInterval(scan, SCAN_MS);
    return { ok: true, micError };
  }

  function stop() {
    generation += 1;
    clearInterval(scanTimer);
    clearTimeout(noAudioTimer);
    if (processor) processor.onaudioprocess = null;
    microphone?.getTracks().forEach((track) => track.stop());
    context?.close();
    context = mixer = processor = microphone = scanTimer = noAudioTimer = null;
    heard.clear();
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window || !nonce || event.data?.mirzaCommand !== nonce) return;
    if (event.data.type === 'stop') stop();
  });

  window.__mirzaTabCapture = { start, stop };
})();
