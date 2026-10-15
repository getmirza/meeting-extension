import assert from 'node:assert/strict';
import { test } from 'node:test';

import { downsampleToPcm16 } from '../audio.js';

const samples = (buffer) => Array.from(new Int16Array(buffer));

test('48 kHz becomes 16 kHz by averaging each group of three samples', () => {
  const input = new Float32Array([0.3, 0.3, 0.3, -0.6, -0.6, -0.6]);
  const out = samples(downsampleToPcm16(input, 48000, 16000));
  assert.equal(out.length, 2);
  assert.ok(Math.abs(out[0] - Math.round(0.3 * 0x7fff)) <= 1);
  assert.ok(Math.abs(out[1] - Math.round(-0.6 * 0x8000)) <= 1);
});

test('the same rate only converts to 16-bit', () => {
  const out = samples(downsampleToPcm16(new Float32Array([0, 1, -1]), 16000, 16000));
  assert.deepEqual(out, [0, 0x7fff, -0x8000]);
});

test('out-of-range samples are clipped', () => {
  const out = samples(downsampleToPcm16(new Float32Array([2, -2]), 16000, 16000));
  assert.deepEqual(out, [0x7fff, -0x8000]);
});

test('44.1 kHz gives the right number of samples', () => {
  const out = downsampleToPcm16(new Float32Array(4410), 44100, 16000);
  assert.equal(new Int16Array(out).length, 1600);
});
