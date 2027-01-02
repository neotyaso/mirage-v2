import { learnedScore } from "./liveScore";
import type { Cut, Direction } from "./direction";
import type { MusicMap } from "./musicMap";
import type { MotionFrame } from "./motionMap";

export function planBar(map: MusicMap, index: number, frames: MotionFrame[]): Cut {
  const bar = map.bars[index], previous = map.bars[index-1], next = map.bars[index+1];
  const drop = bar.id === "drop";
  const quiet = bar.energy < .4;
  const vocal = bar.vocal > .36 && (previous?.vocal ?? 0) <= .26 && bar.energy > .18;
  const facing = !frames.length || frames.filter(f => f.facing > .55).length >= .72*frames.length;
  const hand = frames.filter(f => f.hand && f.facing > .48).length >= 2;
  const hit = frames.find(frame => frame.pose && frame.facing > .65);
  const pose = hit !== undefined;
  const rapid = frames.filter(f => f.speed > .94).length > .28*frames.length;
  const confidence = bar.accentConfidence ?? 0;
  const base: Cut = {
    beat: 4*index,
    shot: "dolly_in",
    light: drop ? (bar.chorus || index%3 ? "gold" : "rouge") : quiet ? "dusk" : bar.style === "cool" ? "rouge" : "silk",
    blackout: !drop && next?.id === "drop",
    naturalHands: true,
    poseAt: hit && ((hit.time - map.firstBeat)*map.bpm/240 - index),
    energy: bar.energy,
    lowAccent: (bar.lowAccent ?? 0) * confidence,
    highAccent: (bar.highAccent ?? 0) * confidence,
  };
  if (drop && previous?.id !== "drop") return { ...base, shot: "wide_pull", light: "gold", look: pose ? "lens" : undefined };
  if (base.blackout && (rapid || !facing)) return { ...base, shot: "dolly_in" };
  if (rapid || !facing) return { ...base, shot: index%2 ? "wide_pull" : "dolly_in", look: pose ? "lens" : undefined };
  if (hand && facing) return { ...base, shot: "closeup_pan", look: "lens", smile: .38 };
  if (pose || vocal) return { ...base, shot: "portrait", look: "lens", light: "pearl",
    acting: pose && drop && index%4 === 1 ? "wink" : "reveal", smile: pose ? .61 : .34 };
  if (base.blackout) return { ...base, shot: "closeup_pan", look: "side", acting: "resolve" };
  if (quiet && index%3 === 1) return { ...base, shot: "portrait", look: "down",
    acting: bar.id === "outro" ? "farewell" : "wistful", smile: .21 };
  if (bar.id === "build") return { ...base, shot: "dolly_in", light: "rouge" };
  if (drop) return { ...base, shot: index%2 ? "low_hero" : "side_orbit" };
  return { ...base, shot: index%3 === 1 ? "side_orbit" : index%3 === 2 ? "closeup_pan" : "dolly_in",
    look: index%3 === 2 ? "side" : undefined, smile: .31 };
}

// Freeze a cut until the next downbeat even if later motion chunks arrive.
export function createAutoDirector() {
  let last: MusicMap | undefined, cut: Cut | undefined;
  return (map: MusicMap, beat: number, chunks?: Map<number, MotionFrame[]>, playbackTime?: number): Direction => {
    const index = Math.min(map.bars.length-1, Math.max(0, Math.floor(beat/4)));
    if (!cut || last !== map || cut.beat !== index*4) {
      const start = index * 240/map.bpm + map.firstBeat;
      const end = start + 240/map.bpm;
      const frames: MotionFrame[] = [];
      chunks?.forEach(part => {
        if (!part.length || part[0].time >= end || part[part.length-1].time < start) return;
        for (const frame of part) if (frame.time >= start && frame.time < end) frames.push(frame);
      });
      frames.sort((a, b) => a.time - b.time);
      const previous = last === map && cut?.beat === (index-1)*4 ? cut : undefined;
      cut = planBar(map, index, frames);
      const close = (shot?: Cut["shot"]) => shot === "portrait" || shot === "closeup_pan";
      if (close(previous?.shot) && close(cut.shot) && !cut.blackout) {
        cut.shot = "dolly_in";
        cut.acting = undefined;
      } else if (previous?.shot === cut.shot && !cut.blackout) {
        cut.shot = cut.shot === "wide_pull" ? "dolly_in" : "wide_pull";
      }
      last = map;
    }
    return { ...cut, index, live: learnedScore(map, index, beat, playbackTime), progress: Math.min(1, Math.max(0, (beat-cut.beat)/4)) };
  };
}
