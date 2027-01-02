import { neonScore, type LiveCue } from "./liveScore";
import type { CameraShotId } from "./camera";
import type { TrackId } from "./show";

export type Cut = {
  beat: number;
  shot: Exclude<CameraShotId, "front">;
  light: "silk" | "pearl" | "gold" | "dusk" | "rouge";
  look?: "side" | "down" | "lens";
  smile?: number;
  blackout?: boolean;
  naturalHands?: boolean;
  poseAt?: number;
  energy?: number;
  // Confidence-weighted bar estimates for lighting only.
  lowAccent?: number;
  highAccent?: number;
  acting?: "reveal" | "wink" | "wistful" | "resolve" | "farewell";
};
export type Direction = Cut & { live?: LiveCue; progress: number; index: number };

// Zero-based beats from the first downbeat. Four beats per bar.
// Tracks without a score keep the automatic switcher.
export const scores: Partial<Record<TrackId, readonly Cut[]>> = {
  neon: [
    { beat: 0, shot: "dolly_in", light: "silk" },
    { beat: 8, acting: "reveal", shot: "portrait", light: "pearl", look: "down", smile: .56 },
    { beat: 16, shot: "side_orbit", light: "silk" },
    { beat: 24, blackout: true, shot: "closeup_pan", light: "rouge", look: "side", smile: .28 },
    { beat: 32, shot: "wide_pull", light: "gold" },
    { beat: 40, shot: "low_hero", light: "rouge" },
    { beat: 48, shot: "dolly_in", light: "gold" },
    { beat: 60, acting: "wink", shot: "portrait", light: "pearl", look: "lens", smile: .68 },
    { beat: 64, shot: "side_orbit", light: "rouge" },
    { beat: 72, shot: "dolly_in", light: "silk" },
    { beat: 88, shot: "high_stage", light: "gold" },
    { beat: 96, shot: "closeup_pan", light: "dusk", look: "down", smile: .24 },
    { beat: 108, acting: "wistful", shot: "portrait", light: "dusk", look: "side", smile: .38 },
    { beat: 116, shot: "wide_pull", light: "silk" },
    { beat: 128, shot: "side_orbit", light: "rouge" },
    { beat: 144, shot: "dolly_in", light: "silk" },
    { beat: 152, acting: "resolve", blackout: true, shot: "portrait", light: "pearl", look: "down", smile: .43 },
    { beat: 160, shot: "low_hero", light: "gold" },
    { beat: 168, shot: "wide_pull", light: "rouge" },
    { beat: 176, shot: "side_orbit", light: "gold" },
    { beat: 184, shot: "closeup_pan", light: "pearl", look: "lens", smile: .65 },
    { beat: 192, shot: "dolly_in", light: "gold" },
    { beat: 208, shot: "high_stage", light: "rouge" },
    { beat: 216, shot: "low_hero", light: "gold" },
    { beat: 224, acting: "farewell", shot: "portrait", light: "pearl", look: "side", smile: .62 },
    { beat: 232, shot: "wide_pull", light: "silk" },
  ],
};

export function directionAt(track: TrackId, beat: number, bars: number): Direction | undefined {
  const cuts = scores[track];
  if (!cuts?.length) return;
  const local = beat % (bars * 4);
  let index = cuts.length - 1;
  while (index && cuts[index].beat > local) index--;
  const cut = cuts[index];
  const end = cuts[index + 1]?.beat ?? bars * 4;
  return { ...cut, index, live: neonScore(local), progress: (local - cut.beat) / (end - cut.beat) };
}
