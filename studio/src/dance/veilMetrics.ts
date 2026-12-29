// Each window ends after two seconds or 512 intervals, whichever comes first.
export function createFrameWindow() {
  const intervals = new Float64Array(512);
  let previous: number | undefined;
  let count = 0;
  let elapsed = 0;

  function reset() {
    previous = undefined;
    count = elapsed = 0;
  }

  function sample(now: number) {
    if (previous === undefined) {
      previous = now;
      return;
    }
    const delta = now - previous;
    if (delta <= 0) return;
    previous = now;
    intervals[count++] = delta;
    elapsed += delta;
    if (elapsed < 2000 && count < intervals.length) return;

    const sorted = intervals.subarray(0, count).sort();
    const result = {
      count, elapsed, fps: 1000 * count / elapsed,
      p50: sorted[Math.ceil(count * .5) - 1],
      p95: sorted[Math.ceil(count * .95) - 1],
    };
    count = elapsed = 0;
    return result;
  }

  return { sample, reset };
}

export function mountVeilMetrics(host: HTMLElement, canvas: HTMLCanvasElement) {
  const frames = createFrameWindow();
  const panel = document.createElement("pre");
  panel.className = "veil-metrics";
  panel.style.cssText = `position:absolute;left:10px;top:10px;z-index:6;pointer-events:none;
    margin:0;padding:7px 10px;border-radius:5px;background:#110e10da;color:#fff;
    font:12px/1.5 monospace;white-space:pre-wrap;max-width:calc(100% - 20px)`;
  host.appendChild(panel);

  let width = 0, height = 0, dpr = 0;
  let dimensions = "";
  function reset() {
    frames.reset();
    width = canvas.width;
    height = canvas.height;
    dpr = window.devicePixelRatio;
    dimensions = `Canvas ${width}×${height} px · DPR ${dpr.toFixed(2)}`;
    panel.textContent = dimensions + "\nrAF · collecting…";
  }
  reset();
  document.addEventListener("visibilitychange", reset);

  return {
    reset,
    sample(now: number) {
      if (document.hidden) return;
      // Adaptive rendering can change the drawing buffer without a resize event.
      if (width !== canvas.width || height !== canvas.height || dpr !== window.devicePixelRatio) reset();
      const stats = frames.sample(now);
      if (!stats) return;
      panel.textContent = [
        dimensions,
        `rAF ${stats.fps.toFixed(1)} FPS · ${(stats.elapsed / 1000).toFixed(2)} s · n=${stats.count}`,
        `Δt p50 ${stats.p50.toFixed(1)} ms · p95 ${stats.p95.toFixed(1)} ms`,
      ].join("\n");
    },
    dispose() {
      document.removeEventListener("visibilitychange", reset);
      panel.remove();
    },
  };
}
