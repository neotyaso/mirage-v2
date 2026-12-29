import type { WebGLRenderer } from "three";
import type { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";

// Protect motion on large HiDPI screens. Wait out shader compilation, then
// only lower the resolution if frames keep arriving late. Below 1x,
// allow one recovery after a sustained quiet period, never per camera cut.
const budgets = [1920 * 1200, 1600 * 1000, 1280 * 800];

export function createVeilResolution(
  renderer: Pick<WebGLRenderer, "setPixelRatio">, composer: Pick<EffectComposer, "setPixelRatio">,
) {
  let area = 0, step = 0, frames = 0, elapsed = 0, warmup = 0, steady30 = 0;
  let initialRatio = 1, current = 1, retryRatio = 0;
  let slowWindows = 0, stableWindows = 0, retried = false;
  function setRatio(ratio: number) {
    current = ratio;
    stableWindows = slowWindows = 0;
    renderer.setPixelRatio(ratio);
    composer.setPixelRatio(ratio);
    warmup = .65;
  }
  return {
    resize(width: number, height: number, dpr: number) {
      area = width * height;
      initialRatio = Math.min(2, dpr);
      step = budgets.findIndex(pixels => pixels < .9 * area * initialRatio * initialRatio);
      frames = elapsed = retryRatio = steady30 = 0;
      retried = false;
      setRatio(initialRatio);
    },
    sample(dt: number) {
      if (step < 0 || (step >= budgets.length && !retryRatio) || dt <= 0) return;
      if (warmup > 0) {
        warmup -= dt;
        return;
      }
      frames++;
      if (Math.abs(dt - 1 / 30) < .001) steady30++;
      elapsed += Math.min(dt, .1);
      if (elapsed < 1.5) return;
      const fps = frames / elapsed;
      // Some browsers pace even an empty tab at 30 Hz. Distinguish that
      // steady cadence from missed frames averaging the same rate.
      const paced = fps >= 28 && steady30 >= .95 * frames;
      frames = elapsed = steady30 = 0;
      slowWindows = fps < 48 && !paced ? slowWindows + 1 : 0;
      stableWindows = fps >= 57 || paced ? stableWindows + 1 : 0;
      if (slowWindows && step < budgets.length) {
        const next = Math.sqrt(budgets[step] / area);
        if ((next < 1 || current < initialRatio) && fps >= 28 && slowWindows < 2) return;
        if (next < 1 && !retried) retryRatio = Math.min(1, current);
        setRatio(next);
        step++;
      } else if (retryRatio && stableWindows >= 4) {
        setRatio(retryRatio);
        step--;
        retried = true;
        retryRatio = 0;
      }
    },
  };
}
