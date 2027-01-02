import assert from "node:assert/strict";
import { neonScore, learnedScore } from "../src/dance/liveScore";
import { createLiveRig } from "../src/dance/liveRig";
import type { MusicMap } from "../src/dance/musicMap";

assert.equal(neonScore(0).dark, 1);
assert.equal(neonScore(8).phase, "verse");
assert.ok(neonScore(31.95).dark > .9);
assert.equal(neonScore(32).dark, 0);
assert.equal(neonScore(64).phase, "dance");
assert.equal(neonScore(160).finale, true);
assert.equal(neonScore(239).dark, 1);

const map: MusicMap = {
  bpm: 120, firstBeat: .5, duration: 20, confidence: 1,
  bars: Array.from({ length: 10 }, (_, i) => ({
    startBar: i, id: i < 3 ? "intro" : "drop", style: "cool", energy: .6,
    bass: .4, brightness: .5, vocal: i ? .8 : 0, change: .4, chorus: i >= 3,
  })),
  drums: [{ time: 2.5, kick: 1, snare: 0 }, { time: 2.75, kick: 0, snare: .8 }],
};
assert.equal(learnedScore(map, 1, 4).kick, 1);
assert.equal(learnedScore(map, 1, 4.5).snare, .8);
assert.equal(learnedScore(map, 0, 3.9).kick, 0);
assert.equal(learnedScore(map, 1, 4).phase, "verse");
assert.ok(learnedScore(map, 2, 11.99).dark > .95);
assert.equal(learnedScore(map, 3, 12).phase, "drop");
const rig = createLiveRig();
rig.update(1/60, 68, neonScore(68));
const rear = rig.uniforms.rearBeams.value;
assert.equal(new Set(rear.map(b => b.x)).size, 6);
assert.ok(rear[0].x > rear[5].x);
rig.update(1/60, 0);
assert.equal(rig.state.length(), 0);
console.log("Live score, drum timing, seeking, cross beams and reset passed");

assert.equal(learnedScore(map, 1, 4, 2.75).snare, .8);
const bars = (["intro", "intro", "drop", "break", "build", "build", "drop", "outro"] as const)
  .map((id, startBar) => ({ ...map.bars[startBar], id, vocal: startBar === 1 ? .38 : 0, chorus: id === "drop" }));
const performance = { ...map, bars, duration: 16.5 };
assert.equal(learnedScore(performance, 1, 4).voice, 1);
assert.equal(learnedScore(performance, 2, 8).finale, false);
assert.equal(learnedScore(performance, 6, 24).finale, true);
assert.equal(learnedScore(performance, 7, 28).phase, "outro");
assert.ok((learnedScore(performance, 4, 19.99).buildProgress ?? 0) < .5);
assert.equal(learnedScore(performance, 5, 20).buildProgress, .5);

function snap(beat: number, cue = neonScore(beat)) {
  rig.update(0, 0);
  rig.update(1/60, beat, cue);
  return rear.map(beam => beam.clone());
}
const earlyBuild = snap(21);
const lateBuild = snap(30);
assert.ok(Math.abs(lateBuild[0].x) < Math.abs(earlyBuild[0].x)*.5);
assert.ok(lateBuild[0].y > earlyBuild[0].y + 2);
assert.ok(snap(48).every(beam => beam.y === -3.24));
const left = snap(40, { ...neonScore(40), snare: 1 });
const right = snap(42, { ...neonScore(42), snare: 1 });
assert.ok(left[0].z > left[5].z*2);
assert.ok(right[5].z > right[0].z*2);
assert.ok(Math.abs(snap(162)[0].x) > Math.abs(snap(48)[0].x)*1.5);
rig.update(0, 0);
assert.ok(rear.every(beam => beam.lengthSq() === 0));
console.log("Live vocal reveal, finale, build sweeps, alternating accents and vertical beams passed");

{
  const dt = 1 / 60, eps = 1e-6;
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) <= eps, `${a} !== ${b}`);
  const matchRig = (a: ReturnType<typeof createLiveRig>, b: ReturnType<typeof createLiveRig>) => {
    a.state.toArray().forEach((v, i) => near(v, b.state.toArray()[i]));
    a.uniforms.rearBeams.value.forEach((beam, i) =>
      beam.toArray().forEach((v, j) => near(v, b.uniforms.rearBeams.value[i].toArray()[j])));
  };
  assert.equal(neonScore(159).snare, 1);
  assert.equal(neonScore(31).snare, 1);
  assert.equal(neonScore(32).snare, 0);
  const fresh = createLiveRig();
  fresh.update(dt, 32, neonScore(32));
  const rewound = createLiveRig();
  rewound.update(dt, 159, neonScore(159));
  rewound.update(dt, 32, neonScore(32));
  matchRig(rewound, fresh);
  const restarted = createLiveRig();
  restarted.update(dt, 31, neonScore(31));
  restarted.update(dt, 31);
  restarted.update(dt, 32, neonScore(32));
  matchRig(restarted, fresh);
  for (const r of [fresh, rewound, restarted]) r.update(dt, 32.05, neonScore(32.05));
  matchRig(rewound, fresh);
  matchRig(restarted, fresh);
  console.log("Live rig rewind and stop/restart reset passed");
}

{
  const checkRig = (r: ReturnType<typeof createLiveRig>) => {
    const [x, y, z, w] = r.state.toArray();
    assert.ok([x, y, z, w, r.voice, r.accent.r, r.accent.g, r.accent.b].every(Number.isFinite));
    assert.ok(x >= 0 && x <= 1 && y >= 0 && y <= 1.5 && z >= 0 && w >= 0 && w <= 1);
    assert.ok(r.voice >= 0 && r.voice <= 1);
    for (const b of r.uniforms.rearBeams.value) {
      assert.ok(b.toArray().every(Number.isFinite));
      assert.ok(Math.abs(b.x) <= 5 && Math.abs(b.y) <= 5 && b.z >= 0 && b.z <= 3 && b.w >= 0 && b.w <= 1);
    }
  };
  const cueAt = (beat: number) => learnedScore(performance, Math.min(7, Math.floor(beat / 4)), beat);
  const stableBeats = [11, 15, 27];
  const snaps = [24, 60, 120].map(fps => {
    const r = createLiveRig(), dt = 1 / fps, out = new Map<number, number[]>();
    for (let f = 0; f <= 16 * fps; f++) {
      const beat = (f / fps) * 2;
      r.update(dt, beat, cueAt(beat));
      checkRig(r);
      if (stableBeats.includes(beat)) out.set(beat, [...r.state.toArray(), r.voice, ...r.uniforms.rearBeams.value.flatMap(b => b.toArray())]);
    }
    for (const beat of [14, 14.2, 31.9, 31.95]) { r.update(dt, beat, cueAt(beat)); checkRig(r); }
    assert.ok(r.state.x > .95 && r.voice === 0);
    r.update(dt, 0);
    assert.equal(r.voice, 0);
    assert.equal(r.state.lengthSq(), 0);
    assert.ok(r.uniforms.rearBeams.value.every(b => b.lengthSq() === 0));
    return out;
  });
  for (const beat of stableBeats)
    snaps[0].get(beat)!.forEach((v, i) => assert.ok(Math.abs(v - snaps[2].get(beat)![i]) < .05));
  console.log("Learned track varying fps, seek to quiet/end, stop leak and convergence passed");
}

for (const [energy, phase, dark] of [[.65, "verse", 0], [.14, "bridge", .85]] as const) {
  const bars = performance.bars.map(bar => ({ ...bar, energy }));
  const light = learnedScore({ ...performance, bars }, 3, 14);
  assert.equal(light.phase, phase);
  assert.equal(light.dark, dark);
}
