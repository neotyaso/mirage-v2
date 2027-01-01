import type { WebGLRenderer } from "three";
import type { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";

// Protect motion on large HiDPI screens. Wait out shader compilation, then
// only lower the resolution if frames keep arriving late. Below 1x,
// allow one recovery after a sustained quiet period, never per camera cut.
const budgets = [1920 * 1200, 1600 * 1000, 1280 * 800];
const STALL_DT = .25;

function findBudgetStep(area: number, ratio: number): number {
  return budgets.findIndex(pixels => pixels < .9 * area * ratio * ratio);
}

export function createVeilResolution(
  renderer: Pick<WebGLRenderer, "setPixelRatio">, composer: Pick<EffectComposer, "setPixelRatio">,
) {
  let area = 0, step = -1, frames = 0, elapsed = 0, warmup = 0, steady30 = 0;
  let initialRatio = 1, current = 1, retryRatio = 0;
  let slowWindows = 0, stableWindows = 0, retried = false;
  let initialized = false, anchorWidth = 0, anchorHeight = 0, lastWidth = 0, lastHeight = 0;
  function setRatio(ratio: number, force = false) {
    const changed = force || Math.abs(ratio - current) >= 1e-6;
    current = ratio;
    stableWindows = slowWindows = 0;
    if (changed) {
      renderer.setPixelRatio(ratio);
      composer.setPixelRatio(ratio);
    }
    warmup = .65;
  }
  return {
    resize(width: number, height: number, dpr: number) {
      if (
        !Number.isFinite(width) || !Number.isFinite(height) || !Number.isFinite(dpr)
        || width <= 0 || height <= 0 || dpr <= 0
      ) {
        return;
      }
      const nextInitial = Math.min(2, dpr);
      const nextArea = width * height;
      if (initialized && nextInitial === initialRatio) {
        if (Math.abs(width - lastWidth) <= 1 && Math.abs(height - lastHeight) <= 1) return;
        const barTol = Math.min(160, Math.max(80, .18 * anchorHeight));
        if (Math.abs(width - anchorWidth) <= 1 && Math.abs(height - anchorHeight) <= barTol) {
          lastWidth = width;
          lastHeight = height;
          area = nextArea;
          if (step < 0) {
            step = findBudgetStep(area, initialRatio);
          } else {
            while (step < budgets.length && Math.sqrt(budgets[step] / area) >= current - 1e-6) step++;
          }
          return;
        }
      }
      const first = !initialized;
      initialized = true;
      anchorWidth = lastWidth = width;
      anchorHeight = lastHeight = height;
      area = nextArea;
      initialRatio = nextInitial;
      step = findBudgetStep(area, initialRatio);
      frames = elapsed = retryRatio = steady30 = 0;
      retried = false;
      setRatio(initialRatio, first);
    },
    sample(dt: number) {
      if (!initialized || step < 0 || (step >= budgets.length && !retryRatio) || !Number.isFinite(dt) || dt <= 0) return;
      if (dt >= STALL_DT) {
        frames = elapsed = steady30 = 0;
        warmup = Math.max(warmup, .65);
        return;
      }
      if (warmup > 0) {
        warmup -= Math.min(dt, .1);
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
        while (step < budgets.length && Math.sqrt(budgets[step] / area) >= current - 1e-6) step++;
        if (step >= budgets.length) return;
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
