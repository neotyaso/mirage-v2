import type { TrackSection } from "./show";

export type MusicBar = TrackSection & {
  vocal: number;
  bass: number;
  brightness: number;
  change: number;
  chorus: boolean;
};
export type MusicMap = {
  bpm: number;
  firstBeat: number;
  duration: number;
  confidence: number;
  bars: MusicBar[];
};
export type Samples = {
  pcm: Float32Array;
  rate: number;
  duration: number;
  gridOverride?: Pick<MusicMap, "bpm" | "firstBeat" | "confidence">;
};

const limit = (x: number) => Math.max(0, Math.min(1, x));
const hz = 100;

// Integrate both channels before decimation; only transfer an analysis copy.
export function samplesOf(buffer: AudioBuffer): Samples {
  const step = Math.max(1, Math.floor(buffer.sampleRate / 8000));
  const pcm = new Float32Array(Math.ceil(buffer.length / step));
  const left = buffer.getChannelData(0);
  const right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : left;
  for (let i = 0; i < pcm.length; ++i) {
    let sum = 0;
    for (let j = i * step; j < Math.min(buffer.length, (i + 1) * step); j++) sum += left[j] + right[j];
    pcm[i] = sum / (2 * step);
  }
  return { pcm, rate: buffer.sampleRate / step, duration: buffer.duration };
}

function grid(flux: Float32Array) {
  let period = 50, best = 0;
  // Normalised onset correlation. Refine the winning lag between 10 ms bins.
  function score(lag: number) {
    let cross = 0, a = 0, b = 0;
    for (let i = lag; i < flux.length; ++i) {
      cross += flux[i]*flux[i-lag];
      a += flux[i]**2;
      b += flux[i-lag]**2;
    }
    return cross / Math.sqrt(a*b + 1e-10);
  }
  for (let lag = 33; lag <= 85; lag++) {
    const value = (score(lag) + .46 * score(2*lag)) * (1 - .17 * Math.abs(Math.log(lag / 50)));
    if (value > best) { period = lag; best = value; }
  }
  if (best < .055) return { bpm: 120, firstBeat: 0, confidence: 0 };
  let bpm = 6000 / period, phase = 0, maximum = 0;
  const histogram = new Float64Array(96);
  for (let q = Math.round(bpm*10) - 32; q <= Math.round(60000/period) + 32; q++) {
    const lag = 60000/q;
    histogram.fill(0);
    for (let i = 0; i < flux.length; i++) histogram[Math.floor((i % lag)/lag * 96)] += flux[i];
    for (let i = 0; i < 96; i++) {
      let total = 0;
      for (let d = -4; d <= 4; d++) total += (5 - Math.abs(d))*histogram[(i+d+96)%96];
      if (total > maximum) { maximum = total; bpm = q/10; phase = (i+.5)*lag/96; }
    }
  }
  const lag = 6000/bpm;
  if (phase > lag - 2) phase = 0;
  // Choose a plausible downbeat from accents across the entire recording.
  const accent = [0, 0, 0, 0];
  for (let i = 0; i < flux.length; i++) {
    const beat = Math.round((i-phase)/lag);
    if (beat >= 0 && Math.abs(i-phase-beat*lag) < 4) accent[beat%4] += flux[i];
  }
  const peak = Math.max(...accent);
  const offset = accent.findIndex(v => v >= .93 * peak);
  return { bpm, firstBeat: (phase + lag * offset)/hz, confidence: limit(best/1.46) };
}

export function analyseMusic({ pcm, rate, duration, gridOverride }: Samples): MusicMap {
  const count = Math.ceil(duration * hz);
  const flux = new Float32Array(count), level = new Float32Array(count);
  const bass = new Float32Array(count), bright = new Float32Array(count), voice = new Float32Array(count);
  const low = 1 - Math.exp(-2*Math.PI*155/rate), high = 1 - Math.exp(-2*Math.PI*2450/rate);
  let lo = 0, hi = 0, lastLow = 0, lastHigh = 0, lastMid = 0;
  for (let i = 0; i < count; i++) {
    const from = Math.floor(i*rate/hz), end = Math.min(pcm.length, Math.floor((i+1)*rate/hz));
    let a = 0, b = 0, c = 0;
    for (let j = from; j < end; j++) {
      lo += low*(pcm[j]-lo);
      hi += high*(pcm[j]-hi);
      a += lo*lo; b += (hi-lo)**2; c += (pcm[j]-hi)**2;
    }
    a = Math.sqrt(a); b = Math.sqrt(b); c = Math.sqrt(c);
    const total = a+b+c+1e-7;
    level[i] = Math.log1p(10*(a+b+c));
    bass[i] = a/total;
    bright[i] = c/total;
    flux[i] = Math.max(0,a-lastLow)*1.6 + Math.max(0,b-lastMid) + Math.max(0,c-lastHigh);
    lastLow = a; lastMid = b; lastHigh = c;
    // A sustained periodic mid-band is evidence of voice, also possible with a lead synth.
    if (i%4 === 0 && b > .045 && b/total > .36 && from > rate/20) {
      let periodic = 0;
      for (let lag = Math.floor(rate/440); lag <= rate/90; lag += 2) {
        let dot = 0, norm = 1e-8;
        for (let j = from; j > from - rate*.028; j -= 3) {
          const x = pcm[j]-pcm[j-5], y = pcm[j-lag]-pcm[j-lag-5];
          dot += 2*x*y; norm += x*x+y*y;
        }
        periodic = Math.max(periodic, dot/norm);
      }
      voice[i] = limit((periodic-.28)*2) * limit((b/total-.32)*3);
    }
  }
  const timing = gridOverride ?? grid(flux);
  const length = 240/timing.bpm;
  const bars: MusicBar[] = [];
  const num = Math.max(1, Math.ceil((duration-timing.firstBeat)/length));
  const sorted = level.slice().sort();
  const floor = (sorted[Math.floor(count*.12)] || 0)*.82;
  const ceiling = Math.max(sorted[Math.floor(count*.94)] || 0, .5 * (sorted[count-1] || 0));
  for (let i = 0; i < num; i++) {
    const start = Math.floor((timing.firstBeat + i*length)*hz), end = Math.min(count, Math.floor(start + length*hz));
    const mean = (xs: Float32Array) => {
      let sum = 0;
      for (let t = start; t < end; t++) sum += xs[t];
      return sum/Math.max(1, end-start);
    };
    const energy = limit((mean(level)-floor)/Math.max(.1, ceiling-floor));
    bars.push({ startBar: i, energy, style: "chill", id: "intro", brightness: mean(bright),
      bass: mean(bass), vocal: limit(4*mean(voice)), change: energy - (bars[i-1]?.energy ?? energy), chorus: false });
  }
  // Match repeated four-bar phrases by dynamics and timbre. Require separation
  // and contrast so constant loudness alone does not imply a chorus.
  const hits = new Set<number>();
  let lastHit = -8;
  for (let i = 0; i < num; i++) {
    const bar = bars[i];
    if (i < 1 || i-lastHit < 6 || bar.energy < .55 || i+1 >= num) continue;
    const before = bars.slice(Math.max(0, i-3), i);
    const baseline = before.reduce((a, b) => a+b.energy, 0)/before.length;
    const previousBass = before.reduce((a,b) => a+b.bass, 0)/before.length;
    const rise = bar.energy - baseline;
    const bassRise = bar.bass - previousBass;
    if (bars[i+1].energy < .48 || (rise < .16 && bassRise < .115)) continue;
    if (bar.change < .03 && bassRise < .09) continue;
    hits.add(i);
    lastHit = i;
    if (i+4 > num) continue;
    for (const j of hits) {
      if (j + 6 > i) continue;
      let distance = 0;
      for (let k = 0; k < 4; k++) {
        const x = bars[i+k], y = bars[j+k];
        distance += Math.abs(x.energy-y.energy)+Math.abs(x.bass-y.bass)+Math.abs(x.brightness-y.brightness);
      }
      if (distance < .85) {
        for (let k = 0; k < 4; k++) bars[i+k].chorus = bars[j+k].chorus = true;
        break;
      }
    }
  }
  let until = -1;
  bars.forEach((bar, i) => {
    if (hits.has(i)) until = i + (bar.chorus ? 16 : 6);
    if (bar.change < -.24 && bar.energy < .58) until = -1;
    if (bar.energy < .32) until = -1;
    bar.id = hits.has(i+1) || hits.has(i+2) ? "build" : i < until ? "drop"
      : i < 2 ? "intro" : i >= num-2 && bar.energy < .5 ? "outro" : "break";
    bar.style = bar.energy < .42 ? "chill" : bar.id === "drop" ? "hype" : bar.brightness > .095 ? "cute" : "cool";
  });
  return { ...timing, duration, bars };
}
