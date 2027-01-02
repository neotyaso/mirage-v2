import { ANALYSIS_HZ, extractBandFeatures, type BandFeatures } from "./onsetDetection";

export type DrumEvent = { time: number; kick: number; snare: number };

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const REFRACTORY_FRAMES = Math.round(.075 * ANALYSIS_HZ);

// Scores are cues for lighting. Broad mid/high attacks can also be claps,
// and bass attacks can resemble kicks in a mixed recording.
export function detectDrumEvents(
  pcm: Float32Array,
  rate: number,
  features?: BandFeatures,
): DrumEvent[] {
  if (!Number.isFinite(rate) || rate <= 0 || !pcm.length) return [];
  const bands = features ?? extractBandFeatures(pcm, rate, pcm.length / rate);
  const { count, lowOnset, midOnset, highOnset, lowRms, midRms, highRms } = bands;
  const events: DrumEvent[] = [];
  let lastKick = -Infinity;
  let lastSnare = -Infinity;

  for (let i = 1; i < count; i++) {
    const low = lowOnset[i];
    const mid = midOnset[i];
    const high = highOnset[i];
    // Require some midrange body for the snare, which reduces hi-hat triggers.
    const snareBody = clamp01((midRms[i] / (highRms[i] + .008) - .16) * 2.1);
    const snap = (high * .8 + mid * .68) * snareBody;
    const kickBody = clamp01((lowRms[i] / (midRms[i] + highRms[i] + .012) - .2) * 1.8);
    const kick = low * kickBody;
    // A snare can leak into the low band for a few frames after its attack.
    const kickFloor = i - lastSnare < REFRACTORY_FRAMES ? .037 : .009;
    const kickStrength = kick > Math.max(kickFloor, .65 * snap) && i - lastKick >= REFRACTORY_FRAMES
      ? clamp01(kick / .075) : 0;
    const snareStrength = snap > .009 && high > .004 && i - lastSnare >= REFRACTORY_FRAMES
      ? clamp01(snap / .073) : 0;
    if (!(kickStrength || snareStrength)) continue;
    const time = i / ANALYSIS_HZ;
    if (time >= pcm.length / rate) break;
    if (kickStrength) lastKick = i;
    if (snareStrength) lastSnare = i;
    // Align attacks split across adjacent analysis frames. Ignore weak band leakage.
    const prior = events.at(-1);
    if (prior && time - prior.time <= .025) {
      const a = prior.kick + prior.snare;
      const b = kickStrength + snareStrength;
      prior.time += (time - prior.time) * b / (a + b);
      prior.kick = Math.max(prior.kick, kickStrength);
      prior.snare = Math.max(prior.snare, snareStrength);
      if (prior.kick < .16 * prior.snare) prior.kick = 0;
      if (prior.snare < .16 * prior.kick) prior.snare = 0;
    } else {
      events.push({ time, kick: kickStrength, snare: snareStrength });
    }
  }
  return events;
}
