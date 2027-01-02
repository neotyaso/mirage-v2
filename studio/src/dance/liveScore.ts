import type { MusicMap } from "./musicMap";

export type Phase = "intro" | "verse" | "build" | "drop" | "dance" | "bridge" | "outro";
export type LiveCue = {
  phase: Phase;
  dark: number;
  kick: number;
  snare: number;
  bass: number;
  voice: number;
  warmth: number;
  finale: boolean;
  buildProgress?: number;
};

const fade = (x: number) => Math.max(0, Math.min(1, x));
const pulse = (beat: number) => Math.exp(-5 * (beat % 1));

// Built-in choreography is authored in beats, including the pickup before each drop.
export function neonScore(b: number): LiveCue {
  const phase = b < 8 ? "intro" : b < 20 ? "verse" : b < 32 ? "build" :
    b < 64 ? "drop" : b < 96 ? "dance" : b < 128 ? "bridge" :
    b < 160 ? "build" : b < 224 ? "drop" : "outro";
  const dark = phase === "intro" ? fade((8-b)/2) : phase === "outro" ? fade((b-229)/8) :
    phase === "build" ? fade(1 - Math.abs((b < 32 ? 32 : 160)-b)/1.35) : 0;
  const buildProgress = b < 32 ? fade((b-20)/12) : fade((b-128)/32);
  return { phase, dark, buildProgress, kick: pulse(b), snare: Math.floor(b)%2 ? pulse(b) : 0,
    bass: .65, voice: phase === "verse" || phase === "bridge" ? 1 : 0,
    warmth: .86, finale: b >= 160 && b < 224 };
}

// Each analysis object belongs to one track. Cache the section indices so
// frame updates and seeks use a consistent cue without scanning the track.
const sectionPlans = new WeakMap<MusicMap, { buildStart: number[]; buildEnd: number[]; finale: number }>();
function planSections(map: MusicMap) {
  const cached = sectionPlans.get(map);
  if (cached) return cached;
  const buildStart: number[] = [];
  const buildEnd: number[] = [];
  let dropRuns = 0;
  let lastDrop = -1;
  for (let i = 0; i < map.bars.length; i++) {
    if (map.bars[i].id === "drop" && map.bars[i-1]?.id !== "drop") {
      lastDrop = i;
      dropRuns++;
    }
    buildStart[i] = map.bars[i-1]?.id === "build" ? buildStart[i-1] : i;
  }
  for (let i = map.bars.length-1; i >= 0; i--) {
    const next = map.bars[i+1];
    const nextBuilds = next?.id === "build" || (next && next.id !== "drop" && map.bars[i+2]?.id === "drop");
    buildEnd[i] = nextBuilds ? buildEnd[i+1] : i+1;
  }
  const result = { buildStart, buildEnd, finale: dropRuns > 1 && lastDrop >= map.bars.length*.48 ? lastDrop : Infinity };
  sectionPlans.set(map, result);
  return result;
}

export function learnedScore(map: MusicMap, i: number, beat: number, playbackTime?: number): LiveCue {
  const bar = map.bars[i];
  const time = playbackTime !== undefined && Number.isFinite(playbackTime)
    ? playbackTime : map.firstBeat + beat * 60/map.bpm;
  const events = map.drums ?? [];
  // Playback can seek or loop. Find the latest onset without a cursor or full scan.
  let lo = 0, hi = events.length;
  while (lo < hi) {
    const mid = (lo+hi) >>> 1;
    if (events[mid].time <= time) lo = mid+1;
    else hi = mid;
  }
  let kick = 0, snare = 0;
  for (let j = lo-1; j >= 0 && time-events[j].time < .46; j--) {
    const decay = Math.exp(-10*(time-events[j].time));
    kick = Math.max(kick, events[j].kick*decay);
    snare = Math.max(snare, events[j].snare*decay);
  }
  const withinBar = fade((beat-i*4)/4);
  const previousVoice = map.bars[i-1]?.vocal ?? 0;
  const vocalEntry = bar.vocal >= .36 && previousVoice <= .26 && bar.energy >= .18;
  const voice = Math.max(fade((bar.vocal-.2)*2.4), vocalEntry ? 1-withinBar*.55 : 0);
  const remaining = (map.duration-time)*map.bpm/60;
  const preDrop = bar.id !== "drop" && map.bars[i+1]?.id === "drop";
  // The structure analysis also labels regular sections between drops as breaks.
  const quietBreak = bar.id === "break" && bar.energy < .42;
  const phase = remaining < 4 || bar.id === "outro" ? "outro" :
    preDrop || bar.id === "build" ? "build" :
    bar.id === "drop" ? (!bar.chorus && voice < .25 ? "dance" : "drop") :
    quietBreak ? "bridge" :
    beat < 8 && voice < .25 ? "intro" : "verse";
  const dark = phase === "outro" ? fade(1-remaining/4) :
    preDrop ? fade(beat-i*4-3) :
    phase === "intro" ? fade((8-beat)/2) :
    phase === "bridge" ? .85*(1-voice)*fade((.42-bar.energy)/.24) : 0;
  const plan = planSections(map);
  const start = plan.buildStart[i];
  const buildProgress = phase === "build" ? fade((beat-start*4)/(4*(plan.buildEnd[i]-start))) : withinBar;
  return { phase, dark, kick, snare, voice, bass: bar.bass,
    warmth: map.warmth ?? .7, buildProgress,
    finale: (phase === "drop" || phase === "dance") && i >= plan.finale };
}
