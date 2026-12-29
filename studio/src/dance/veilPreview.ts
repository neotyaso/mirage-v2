import { createStageCamera, updateStageCamera } from "./camera";
import type { PerspectiveCamera } from "three";

export const clothModes = ["curtain", "classic", "mesh", "gs", "dense"] as const;
export const previewShots = ["front", "closeup_pan", "side_orbit"] as const;

export function readVeilPreview(search: string) {
  const params = new URLSearchParams(search);
  if (params.get("bg") !== "veil" || params.get("compare") !== "1") return null;
  function bounded(key: string, max: number, fallback: number) {
    const raw = params.get(key)?.trim();
    const value = Number(raw);
    return raw && value >= 0 && value <= max ? value : fallback;
  }
  return {
    cloth: clothModes.find(mode => mode === params.get("cloth")) ?? "curtain",
    shot: previewShots.find(shot => shot === params.get("shot")) ?? "front",
    seconds: bounded("time", 60, 2.05),
    pose: bounded("pose", 1, 0),
  };
}

export type VeilPreview = NonNullable<ReturnType<typeof readVeilPreview>>;

export function frameVeilPreview(camera: PerspectiveCamera, shot: VeilPreview["shot"]) {
  const state = createStageCamera();
  state.shot = shot;
  state.wasDancing = shot !== "front";
  state.shotElapsed = shot === "side_orbit" ? .3 : 3.25;
  updateStageCamera(camera, state, {
    fixed: shot === "front", mode: "dance", dt: 0, snap: true, isVeil: true,
    baseRadius: camera.aspect < .8 ? 6.6 : camera.aspect < 1.2 ? 4.9 : 4.2,
    introEase: 1, reduceMotion: false, pulse: 0, targetX: 0, targetY: 0, targetZ: 0,
  });
}
