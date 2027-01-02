import { evaluateVeilLighting } from "../src/dance/lightingPatterns";
import assert from "node:assert/strict";
import { DanceAudio } from "../src/dance/audio";
import { analyseMusic, type MusicMap } from "../src/dance/musicMap";
import { handleMusicMapMessage } from "../src/dance/musicMap.worker";
import { createAutoDirector, planBar } from "../src/dance/autoDirection";

const rate = 8000, duration = 32;
for (const bpm of [90, 100, 120, 138, 157]) {
  const pcm = new Float32Array(rate*duration);
  for (let i = 0; i < pcm.length; i++) {
    const beat = (i/rate-.24)*bpm/60;
    if (beat > 0 && beat%1 < .04) pcm[i] = (Math.floor(beat)%4 === 0 ? .9 : .45)*Math.sin(.13*i);
  }
  const result = analyseMusic({ pcm, rate, duration });
  assert.ok(Math.abs(result.bpm - bpm) < .2);
  assert.ok(Math.abs(result.firstBeat - .24) < .012);
}
const silent = analyseMusic({ pcm: new Float32Array(1000), rate, duration: .125 });
assert.equal(silent.confidence, 0);
assert.equal(silent.bars[0].energy, 0);
const pcm = new Float32Array(rate*duration);
for (let i = 0; i < pcm.length; i++) {
  const time = i/rate, hot = time%16 >= 8;
  pcm[i] = (hot ? .48 : .035)*Math.sin(i*.091)
    + (time%.5 < .015 ? .36 : 0)*Math.sin(i*1.87);
}
const loud = analyseMusic({ pcm, rate, duration });
assert.ok(loud.bars.some(b => b.id === "drop"));
assert.ok(loud.bars.some(b => b.id === "build"));
const map: MusicMap = {
  bpm: 120, firstBeat: .5, duration: 14, confidence: 1,
  bars: Array.from({ length: 7 }, (_, i) => ({
    startBar: i, id: i === 4 ? "drop" : "break", vocal: i === 2 ? .8 : 0,
    energy: i === 1 ? .25 : .8, brightness: .14, bass: .23, change: 0, chorus: false, style: "cool",
  })),
};
const hands = Array.from({ length: 15 }, (_, i) => ({
  hand: true, facing: 1, speed: .4, pose: false, time: 2.5+i/10,
}));
const turned = hands.map(f => ({ ...f, facing: -.7 }));
assert.equal(planBar(map, 1, hands).shot, "closeup_pan");
assert.equal(planBar(map, 1, turned).shot, "wide_pull");
assert.equal(planBar(map, 1, hands.map(f => ({ ...f, speed: 1.4 }))).shot, "wide_pull");
assert.equal(planBar(map, 1, []).look, "down");
assert.equal(planBar(map, 2, []).shot, "portrait");
assert.equal(planBar(map, 3, []).blackout, true);
assert.equal(planBar(map, 4, []).light, "gold");
function lightForBar(confidence: number, close = false) {
  const bars = map.bars.slice();
  bars[4] = { ...bars[4], lowAccent: 1, highAccent: 1, accentConfidence: confidence };
  const cut = planBar({ ...map, bars }, 4, []);
  return evaluateVeilLighting(18, true, {
    ...cut, shot: close ? "portrait" : cut.shot, progress: .5, index: 4,
  }, 0);
}
const baseLight = lightForBar(0), accentedLight = lightForBar(1);
assert.ok(accentedLight.strength > baseLight.strength);
assert.notDeepEqual(accentedLight.lanes, baseLight.lanes);
assert.deepEqual(lightForBar(1, true), lightForBar(0, true));
assert.deepEqual(baseLight, evaluateVeilLighting(18, true, {
  ...planBar(map, 4, []), progress: .5, index: 4,
}, 0));
const pose = planBar(map, 1, [{ ...hands[5], hand: false, pose: true }]);
assert.equal(pose.poseAt, .25);
assert.equal(pose.look, "lens");
const select = createAutoDirector();
const chunks = new Map([[0, hands]]);
assert.equal(select(map, 4, chunks).shot, "closeup_pan");
chunks.set(0, turned);
assert.equal(select(map, 6, chunks).shot, "closeup_pan");
assert.equal(select(map, 8, chunks).shot, "dolly_in");
select(map, 0, chunks);
assert.equal(select(map, 4, chunks).shot, "wide_pull");

const audio = new DanceAudio();
const clock = { currentTime: 3.3 };
Object.assign(audio, { ctx: clock, _playing: true, startAt: 3, customDuration: 14, analysis: map });
assert.ok(Math.abs(audio.getPlaybackTime()-.3) < 1e-6);
assert.equal(audio.getPhase().beat, 0);
clock.currentTime = 3+14+2.75;
assert.equal(audio.getPlaybackTime(), 14);
Object.assign(audio, { source: { loop: true } });
assert.equal(audio.getPlaybackTime(), 2.75);
assert.deepEqual(audio.getPhase(), { bar: 1, beat: 0, phase: .5, playing: true });

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function synthKick(t: number): number {
  if (t < 0 || t > 0.12) return 0;
  return Math.exp(-t * 32) * Math.sin(2 * Math.PI * (55 + 95 * Math.exp(-t * 40)) * t);
}

function synthHihat(t: number, sampleIdx: number, rand?: () => number): number {
  if (t < 0 || t > 0.045) return 0;
  const sign = sampleIdx % 2 === 0 ? 1 : -1;
  const jitter = rand ? 0.5 + 0.5 * (rand() * 2 - 1) : 0.85;
  return Math.exp(-t * 92) * sign * jitter;
}

// 1) Synthetic backbeats (kick on 1/3 + hi-hat on 2/4 and offbeats) across tempos
for (const bpm of [90, 100, 120, 138, 157]) {
  const rand = mulberry32(42 + bpm);
  const beatDur = 60 / bpm;
  const backbeat = new Float32Array(rate * duration);
  for (let i = 0; i < backbeat.length; i++) {
    const rel = i / rate - 0.24;
    if (rel < 0) continue;
    const beatIdx = Math.floor(rel / beatDur);
    const inBeat = rel - beatIdx * beatDur;
    let v =
      beatIdx % 2 === 0
        ? (beatIdx % 4 === 0 ? 0.95 : 0.72) * synthKick(inBeat)
        : 0.62 * synthHihat(inBeat, i, rand);
    const half = inBeat - beatDur * 0.5;
    if (half >= 0) v += 0.35 * synthHihat(half, i, rand);
    backbeat[i] = v;
  }
  const r = analyseMusic({ pcm: backbeat, rate, duration });
  assert.ok(Math.abs(r.bpm - bpm) < 0.25, `backbeat ${bpm} bpm got ${r.bpm}`);
  assert.ok(Math.abs(r.firstBeat - 0.24) < 0.015, `backbeat ${bpm} firstBeat got ${r.firstBeat}`);
  assert.ok(r.confidence > 0.55, `backbeat ${bpm} confidence got ${r.confidence}`);
  assert.ok((r.analysis?.accentConfidence ?? 0) > 0.6);
}

// 2) Bar-resolution low/high transient accent separation & confidence
{
  const barDur = 2;
  const beatDur = 0.5;
  const sepPcm = new Float32Array(rate * 32);
  for (let i = 0; i < sepPcm.length; i++) {
    const t = i / rate;
    const bar = Math.floor(t / barDur);
    const beat = Math.floor(t / beatDur);
    const inBeat = t - beat * beatDur;
    if (bar < 4) sepPcm[i] = 0.9 * synthKick(inBeat);
    else if (bar < 8) sepPcm[i] = 0.85 * synthHihat(inBeat, i);
    else if (bar < 12) sepPcm[i] = 0.85 * synthKick(inBeat) + 0.8 * synthHihat(inBeat, i);
  }
  const sep = analyseMusic({
    pcm: sepPcm,
    rate,
    duration: 32,
    gridOverride: { bpm: 120, firstBeat: 0, confidence: 1 },
  });
  const meanBar = (start: number, end: number, pick: (b: (typeof sep.bars)[number]) => number) =>
    sep.bars.slice(start, end).reduce((s, b) => s + pick(b), 0) / (end - start);

  assert.ok(meanBar(0, 4, b => b.lowAccent ?? 0) > 0.7);
  assert.ok(meanBar(0, 4, b => b.highAccent ?? 0) < 0.2);
  assert.ok(meanBar(0, 4, b => b.accentConfidence ?? 0) > 0.7);

  assert.ok(meanBar(4, 8, b => b.highAccent ?? 0) > 0.7);
  assert.ok(meanBar(4, 8, b => b.lowAccent ?? 0) < 0.2);
  assert.ok(meanBar(4, 8, b => b.accentConfidence ?? 0) > 0.7);

  assert.ok(meanBar(8, 12, b => b.lowAccent ?? 0) > 0.65);
  assert.ok(meanBar(8, 12, b => b.highAccent ?? 0) > 0.65);
  assert.ok(meanBar(8, 12, b => b.accentConfidence ?? 0) > 0.7);

  assert.equal(meanBar(12, 16, b => b.lowAccent ?? 0), 0);
  assert.equal(meanBar(12, 16, b => b.highAccent ?? 0), 0);
  assert.equal(meanBar(12, 16, b => b.accentConfidence ?? 0), 0);
}

// 3) Recurring energetic sections: 8-bar repeated chorus with gradual build bars
{
  const barDur = 2;
  const beatDur = 0.5;
  const firstBeat = 0.2;
  const dur = firstBeat + 32 * barDur;
  const songPcm = new Float32Array(Math.floor(rate * dur));
  for (let i = 0; i < songPcm.length; i++) {
    const t = i / rate;
    const rel = t - firstBeat;
    if (rel < 0) continue;
    const bar = Math.floor(rel / barDur);
    const beat = Math.floor(rel / beatDur);
    const inBeat = rel - beat * beatDur;
    const isChorus = (bar >= 8 && bar <= 15) || (bar >= 20 && bar <= 27);
    const isBuild = bar === 7 || bar === 19;
    let v = 0;
    if (isChorus) {
      v =
        0.32 * Math.sin(2 * Math.PI * 110 * t) +
        0.22 * Math.sin(2 * Math.PI * 440 * t) +
        0.18 * Math.sin(2 * Math.PI * 2900 * t) +
        0.9 * synthKick(inBeat) +
        (beat % 2 ? 0.7 * synthHihat(inBeat, i) : 0);
    } else if (isBuild) {
      const p = (rel - bar * barDur) / barDur;
      v =
        (0.2 + 0.45 * p) * Math.sin(2 * Math.PI * 330 * t) +
        (0.4 + 0.4 * p) * synthKick(inBeat) +
        0.4 * synthHihat(inBeat, i);
    } else if ((bar >= 4 && bar <= 6) || (bar >= 16 && bar <= 18)) {
      v = 0.15 * Math.sin(2 * Math.PI * 330 * t) + (beat % 2 === 0 ? 0.4 * synthKick(inBeat) : 0.15 * synthHihat(inBeat, i));
    } else {
      v = 0.06 * Math.sin(2 * Math.PI * 220 * t);
    }
    songPcm[i] = Math.max(-1, Math.min(1, v));
  }
  const song = analyseMusic({ pcm: songPcm, rate, duration: dur });
  assert.ok(Math.abs(song.bpm - 120) < 0.2);
  assert.equal(song.recurringSections?.length, 2);
  assert.equal(song.recurringSections?.[0].startBar, 8);
  assert.equal(song.recurringSections?.[0].endBar, 15);
  assert.equal(song.recurringSections?.[1].startBar, 20);
  assert.equal(song.recurringSections?.[1].endBar, 27);
  assert.equal(song.recurringSections?.[0].group, song.recurringSections?.[1].group);
  assert.ok((song.analysis?.structureConfidence ?? 0) > 0.5);
  assert.equal(song.bars[7].id, "build");
  assert.equal(song.bars[7].recurringEnergetic, false);
  assert.equal(song.bars[19].id, "build");
  assert.equal(song.bars[19].recurringEnergetic, false);
  for (const idx of [8, 11, 15, 20, 23, 27]) {
    assert.equal(song.bars[idx].chorus, true);
    assert.equal(song.bars[idx].recurringEnergetic, true);
    assert.ok((song.bars[idx].recurrence ?? 0) > 0.5);
    assert.ok((song.bars[idx].sectionConfidence ?? 0) > 0.5);
  }
}

// 4) Flat constant loop should not fabricate recurring chorus contrast
{
  const rand = mulberry32(5);
  const flatPcm = new Float32Array(rate * 32);
  for (let i = 0; i < flatPcm.length; i++) {
    const t = i / rate;
    const b = Math.floor(t / 0.5);
    const inB = t - b * 0.5;
    flatPcm[i] = b % 2 === 0 ? 0.85 * synthKick(inB) : 0.7 * synthHihat(inB, i, rand);
  }
  const flat = analyseMusic({ pcm: flatPcm, rate, duration: 32 });
  assert.ok(flat.confidence > 0.7);
  assert.equal(flat.recurringSections?.length, 0);
  assert.ok(flat.bars.every(b => !b.chorus && !b.recurringEnergetic));
  assert.ok((flat.analysis?.structureConfidence ?? 1) < 0.15);
}

// 5) Silence, near-silence, white/colored/swelling noise, and steady sine rejection
{
  const empty = analyseMusic({ pcm: new Float32Array(0), rate, duration: 0 });
  assert.equal(empty.confidence, 0);
  assert.equal(empty.bars.length, 1);
  assert.equal(empty.bars[0].lowAccent, 0);
  assert.equal(empty.bars[0].highAccent, 0);
  assert.equal(empty.bars[0].accentConfidence, 0);
  assert.equal(empty.recurringSections?.length, 0);

  const tiny = analyseMusic({
    pcm: Float32Array.from({ length: rate * 8 }, (_, i) => ((i % 7) - 3) * 1e-4),
    rate,
    duration: 8,
  });
  assert.equal(tiny.confidence, 0);
  assert.ok(tiny.bars.every(b => b.energy === 0 && b.lowAccent === 0 && b.highAccent === 0));
  assert.equal(tiny.analysis?.signalQuality, 0);

  const randW = mulberry32(7);
  const whitePcm = Float32Array.from({ length: rate * 32 }, () => (randW() * 2 - 1) * 0.3);
  const white = analyseMusic({ pcm: whitePcm, rate, duration: 32 });
  assert.ok(white.confidence < 0.1);
  assert.equal(white.recurringSections?.length, 0);
  assert.ok(white.bars.every(b => !b.chorus && b.id !== "drop"));
  assert.ok((white.analysis?.accentConfidence ?? 1) < 0.1);
  assert.ok((white.analysis?.structureConfidence ?? 1) < 0.1);

  const randS = mulberry32(999);
  const swellPcm = Float32Array.from({ length: rate * 32 }, (_, i) => {
    const swell = 0.1 + 0.35 * (0.5 - 0.5 * Math.cos((2 * Math.PI * (i / rate)) / 12));
    return (randS() * 2 - 1) * swell;
  });
  const swell = analyseMusic({ pcm: swellPcm, rate, duration: 32 });
  assert.ok(swell.confidence < 0.1);
  assert.equal(swell.recurringSections?.length, 0);
  assert.ok(swell.bars.every(b => !b.chorus && b.id !== "drop"));
  assert.ok((swell.analysis?.accentConfidence ?? 1) < 0.1);
  assert.ok((swell.analysis?.structureConfidence ?? 1) < 0.1);

  const randC = mulberry32(8);
  const coloredPcm = new Float32Array(rate * 32);
  let prev = 0;
  for (let i = 0; i < coloredPcm.length; i++) {
    prev = 0.85 * prev + 0.15 * ((randC() * 2 - 1) * 0.3);
    coloredPcm[i] = prev * 2.5;
  }
  const colored = analyseMusic({ pcm: coloredPcm, rate, duration: 32 });
  assert.ok(colored.confidence < 0.1);
  assert.equal(colored.recurringSections?.length, 0);
  assert.ok(colored.bars.every(b => !b.chorus && b.id !== "drop"));
  assert.ok((colored.analysis?.accentConfidence ?? 1) < 0.2);
  assert.ok((colored.analysis?.structureConfidence ?? 1) < 0.1);

  const sinePcm = Float32Array.from({ length: rate * 32 }, (_, i) => 0.4 * Math.sin(2 * Math.PI * 440 * (i / rate)));
  const sine = analyseMusic({ pcm: sinePcm, rate, duration: 32 });
  assert.ok(sine.confidence < 0.1);
  assert.equal(sine.recurringSections?.length, 0);
  assert.ok((sine.analysis?.accentConfidence ?? 1) < 0.1);
  assert.ok((sine.analysis?.structureConfidence ?? 1) < 0.1);
}

// 6) Worker protocol compatibility (legacy raw Samples -> MusicMap + optional envelope)
{
  const sample = { pcm: new Float32Array(rate * 2), rate, duration: 2 };
  const legacy = handleMusicMapMessage(sample);
  assert.ok("bars" in legacy && legacy.confidence === 0 && Array.isArray(legacy.recurringSections));

  const wrapped = handleMusicMapMessage({ type: "analyse", id: "job-1", samples: sample });
  assert.ok("type" in wrapped && wrapped.type === "result" && wrapped.id === "job-1");
  assert.equal(wrapped.map.confidence, 0);
}

console.log("Auto direction: BPM, phase, drop, voice cues, gestures, cut stability, loop, accents, recurring sections and noise rejection passed");
