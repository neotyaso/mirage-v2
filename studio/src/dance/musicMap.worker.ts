import { analyseMusic, type MusicMap, type Samples } from "./musicMap";

export type MusicMapWorkerRequest =
  | Samples
  | {
      type: "analyse";
      id?: string | number;
      samples: Samples;
    };

export type MusicMapWorkerResponse =
  | MusicMap
  | {
      type: "result";
      id?: string | number;
      map: MusicMap;
    };

function fallbackMap(duration = 0): MusicMap {
  return {
    bpm: 120,
    firstBeat: 0,
    duration: Number.isFinite(duration) && duration > 0 ? duration : 0,
    confidence: 0,
    bars: [
      {
        startBar: 0,
        id: "intro",
        style: "chill",
        energy: 0,
        vocal: 0,
        bass: 0,
        brightness: 0,
        change: 0,
        chorus: false,
        lowAccent: 0,
        highAccent: 0,
        accentConfidence: 0,
        recurrence: 0,
        recurringEnergetic: false,
        sectionConfidence: 0,
      },
    ],
    recurringSections: [],
    analysis: {
      accentConfidence: 0,
      structureConfidence: 0,
      signalQuality: 0,
    },
  };
}

function safeAnalyse(samples: Samples | undefined): MusicMap {
  if (!samples || !(samples.pcm instanceof Float32Array)) {
    return fallbackMap(samples?.duration);
  }
  try {
    return analyseMusic(samples);
  } catch {
    return fallbackMap(samples.duration);
  }
}

export function handleMusicMapMessage(payload: MusicMapWorkerRequest): MusicMapWorkerResponse {
  if (payload && typeof payload === "object" && "type" in payload && payload.type === "analyse") {
    return {
      type: "result",
      id: payload.id,
      map: safeAnalyse(payload.samples),
    };
  }
  return safeAnalyse(payload as Samples);
}

if (typeof self !== "undefined" && typeof self.postMessage === "function") {
  self.onmessage = (event: MessageEvent<MusicMapWorkerRequest>) => {
    self.postMessage(handleMusicMapMessage(event.data));
  };
}

