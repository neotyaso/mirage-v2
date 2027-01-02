import assert from "node:assert/strict";
import { detectDrumEvents } from "../src/dance/drumEvents";
import { extractBandFeatures } from "../src/dance/onsetDetection";

const rate = 8000;
const length = 3 * rate;
let seed = 18;
const noise = () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2**31 - 1);

assert.deepEqual(detectDrumEvents(new Float32Array(length), rate), []);
assert.deepEqual(detectDrumEvents(Float32Array.from({ length }, (_, i) => .5 * Math.sin(2 * Math.PI * 80 * i/rate)), rate), []);
assert.deepEqual(detectDrumEvents(Float32Array.from({ length }, () => .4 * noise()), rate), []);

const pcm = Float32Array.from({ length }, () => .025 * noise());
for (const at of [.5, 1.5]) {
  for (let j = 0; j < .16 * rate; j++) {
    const t = j / rate;
    const phase = 2 * Math.PI * (60 * t + 65 * .02 * (1 - Math.exp(-t/.02)));
    pcm[Math.round(at * rate) + j] += .9 * Math.exp(-t/.042) * Math.sin(phase);
  }
}
for (const at of [1, 2]) {
  for (let j = 0; j < .1 * rate; j++) {
    const t = j / rate;
    const body = .45 * Math.sin(2 * Math.PI * 235 * t);
    pcm[Math.round(at * rate) + j] += Math.exp(-t/.024) * (.65 * noise() + body);
  }
}
const drums = detectDrumEvents(pcm, rate);
assert.deepEqual(drums, detectDrumEvents(pcm, rate, extractBandFeatures(pcm, rate, 3)));
assert.equal(drums.filter(event => event.kick > 0).length, 2, JSON.stringify(drums));
assert.equal(drums.filter(event => event.snare > 0).length, 2, JSON.stringify(drums));
for (const time of [.5, 1.5]) assert.ok(drums.some(e => e.kick > .15 && Math.abs(time - e.time) <= .03));
for (const time of [1, 2]) assert.ok(drums.some(e => e.snare > .15 && Math.abs(time - e.time) <= .03));
assert.ok(drums.every((e, i) => (i === 0 || e.time > drums[i-1].time) &&
  e.kick >= 0 && e.kick <= 1 && e.snare >= 0 && e.snare <= 1));
console.log("Drum events distinguish synthetic kicks and snares within 30ms and reject steady noise and tones");

const silence = new Float32Array(rate);
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} !== ${expected}`);
const injectKickSnare = (gapFrames: number) => {
  const f = extractBandFeatures(silence, rate, 1);
  assert.equal(f.count, 100);
  f.lowRms[20] = 1;
  f.lowOnset[20] = .03;
  f.midRms[20 + gapFrames] = 1;
  f.highOnset[20 + gapFrames] = .073;
  return detectDrumEvents(silence, rate, f);
};
const merged = injectKickSnare(2);
assert.equal(merged.length, 1);
near(merged[0].kick, .4);
near(merged[0].snare, .8);
near(merged[0].time, .2 + .02 * .8 / (.4 + .8));
const separate = injectKickSnare(3);
assert.equal(separate.length, 2);
assert.equal(separate[0].time, .2);
near(separate[0].kick, .4);
assert.equal(separate[0].snare, 0);
assert.equal(separate[1].time, .23);
assert.equal(separate[1].kick, 0);
near(separate[1].snare, .8);
console.log("Drum events merge kick+snare at 20ms with weighted time and separate at 30ms");

const injectPostSnare = (frame34LowOnset: number, realKickFrame?: number) => {
  const f = extractBandFeatures(silence, rate, 1);
  assert.equal(f.count, 100);
  f.midRms[30] = 1;
  f.highOnset[30] = .073;
  f.lowRms[34] = 1;
  f.lowOnset[34] = frame34LowOnset;
  if (realKickFrame !== undefined) {
    f.lowRms[realKickFrame] = 1;
    f.lowOnset[realKickFrame] = .09;
  }
  return detectDrumEvents(silence, rate, f);
};
const strongKickAfterSnare = injectPostSnare(.09);
assert.equal(strongKickAfterSnare.length, 2, JSON.stringify(strongKickAfterSnare));
assert.equal(strongKickAfterSnare[0].time, .3);
assert.equal(strongKickAfterSnare[0].kick, 0);
near(strongKickAfterSnare[0].snare, .8);
assert.equal(strongKickAfterSnare[1].time, .34);
assert.ok(strongKickAfterSnare[1].kick >= .8, JSON.stringify(strongKickAfterSnare));
assert.equal(strongKickAfterSnare[1].snare, 0);

const leakBeforeKick = injectPostSnare(.011, 40);
assert.equal(leakBeforeKick.length, 2, JSON.stringify(leakBeforeKick));
assert.equal(leakBeforeKick[0].time, .3);
assert.equal(leakBeforeKick[0].kick, 0);
near(leakBeforeKick[0].snare, .8);
assert.equal(leakBeforeKick[1].time, .4, JSON.stringify(leakBeforeKick));
near(leakBeforeKick[1].kick, 1);
assert.equal(leakBeforeKick[1].snare, 0);
console.log("Drum events ignore weak post-snare bass leak before a real kick while preserving strong kicks");
