// 16 kHz is enough for speech and a third of 48 kHz: smaller uploads and a
// longer offline buffer.

/** Average each group of input samples into one 16-bit little-endian sample. */
export function downsampleToPcm16(input, inRate, outRate = 16000) {
  const ratio = inRate / outRate;
  const length = Math.floor(input.length / ratio);
  const view = new DataView(new ArrayBuffer(length * 2));
  for (let index = 0; index < length; index += 1) {
    const start = Math.floor(index * ratio);
    const end = Math.min(input.length, Math.max(start + 1, Math.floor((index + 1) * ratio)));
    let sum = 0;
    for (let j = start; j < end; j += 1) sum += input[j];
    const sample = Math.max(-1, Math.min(1, sum / (end - start)));
    view.setInt16(index * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }
  return view.buffer;
}
