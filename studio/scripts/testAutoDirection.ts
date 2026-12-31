import assert from "node:assert/strict";
import { DanceAudio } from "../src/dance/audio";
import { analyseMusic, type MusicMap } from "../src/dance/musicMap";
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
assert.equal(audio.getPlaybackTime(), 2.75);
assert.deepEqual(audio.getPhase(), { bar: 1, beat: 0, phase: .5, playing: true });
console.log("Auto direction: BPM, phase, drop, voice cues, gestures, cut stability and loop passed");
