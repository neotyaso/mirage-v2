// Run from studio with: node --import tsx scripts/testResolutionStability.ts
import assert from "node:assert/strict";
import { createVeilResolution } from "../src/dance/veilResolution";

type RatioSink = { setPixelRatio: (ratio: number) => void };
type ResolutionController = ReturnType<typeof createVeilResolution>;

// Independent baseline controller matching commit 5fe20bdeeedd805f604a4f7b3bafa122a891006c
// for deterministic mock-resize call count comparison.
function createBaselineResolution(renderer: RatioSink, composer: RatioSink): ResolutionController {
  const budgets = [1920 * 1200, 1600 * 1000, 1280 * 800];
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

function makeHarness(factory = createVeilResolution) {
  const canvas: number[] = [];
  const post: number[] = [];
  const ctrl = factory(
    { setPixelRatio: (r) => canvas.push(r) },
    { setPixelRatio: (r) => post.push(r) },
  );
  const run = (seconds: number, fps: number) => {
    const count = Math.round(seconds * fps);
    for (let i = 0; i < count; i++) ctrl.sample(1 / fps);
  };
  return { ctrl, canvas, post, run };
}

// 1. Pre-resize sample safety & zero / negative / non-finite size guards.
{
  const { ctrl, canvas, post, run } = makeHarness();
  run(4, 20);
  assert.equal(canvas.length, 0, "sample() before valid resize() must never call setPixelRatio");

  ctrl.resize(0, 0, 2);
  ctrl.resize(0, 900, 2);
  ctrl.resize(1440, 0, 2);
  ctrl.resize(-1440, 900, 2);
  ctrl.resize(1440, -900, 2);
  ctrl.resize(Number.NaN, 900, 2);
  ctrl.resize(1440, Number.POSITIVE_INFINITY, 2);
  ctrl.resize(1440, 900, 0);
  ctrl.resize(1440, 900, -2);
  ctrl.resize(1440, 900, Number.NaN);
  assert.equal(canvas.length, 0, "invalid/zero initial resizes must be ignored");

  ctrl.resize(1440, 900, 2);
  assert.deepEqual(canvas, [2]);
  run(3, 34);
  const adapted = canvas.at(-1)!;
  assert.equal(adapted, 1920 / 1440);

  for (const [w, h, d] of [
    [0, 0, 2], [0, 900, 2], [1440, 0, 2], [-10, 900, 2],
    [Number.NaN, 900, 2], [1440, 900, 0], [1440, 900, Number.NaN],
  ] as const) {
    ctrl.resize(w, h, d);
  }
  ctrl.resize(1440, 900, 2);
  assert.equal(canvas.length, 2, "zero/invalid sizes and return to same size must not trigger extra resizes");
  assert.equal(canvas.at(-1), adapted, "adapted pixelRatio must survive transient zero sizes");
  assert.ok(canvas.every(v => Number.isFinite(v) && v > 0));
  assert.deepEqual(canvas, post);
}

// 2. Repeated identical resizes, sub-pixel jitter, continuous drag, and real layout changes.
{
  const { ctrl, canvas, post, run } = makeHarness();
  ctrl.resize(1440, 900, 2);
  run(3, 34);
  assert.equal(canvas.length, 2);
  const adapted = canvas.at(-1)!;

  for (let i = 0; i < 20; i++) {
    ctrl.resize(1440 + (i % 3 - 1) * 0.5, 900 + ((i + 1) % 3 - 1) * 0.5, 2);
  }
  assert.equal(canvas.length, 2, "repeated identical/sub-pixel resizes must not call setPixelRatio");
  assert.equal(canvas.at(-1), adapted);

  // Genuine major layout change (e.g. rotation or smaller window) resets to sharp initial ratio.
  ctrl.resize(800, 600, 2);
  assert.equal(canvas.length, 3);
  assert.equal(canvas.at(-1), 2);

  // Continuous drag at constant DPR while already at initialRatio avoids redundant setPixelRatio calls.
  const beforeDrag = canvas.length;
  for (let i = 1; i <= 20; i++) {
    ctrl.resize(800 + i * 32, 600 + i * 15, 2);
  }
  assert.equal(canvas.length, beforeDrag, "drag at already-active pixelRatio should not repeat setPixelRatio");

  // DPR change must apply immediately.
  ctrl.resize(1440, 900, 1);
  assert.equal(canvas.length, beforeDrag + 1);
  assert.equal(canvas.at(-1), 1);
  assert.deepEqual(canvas, post);
}

// 3. Mobile address bar changes: portrait oscillation, post-drop stability, and cumulative drift escape.
{
  // 3a. Portrait phone address bar oscillation (390x844 <-> 390x745, dpr=3 -> capped 2).
  const portrait = makeHarness();
  portrait.ctrl.resize(390, 844, 3);
  const barHeights = [820, 790, 760, 745, 760, 790, 820, 844];
  for (let round = 0; round < 3; round++) {
    for (const h of barHeights) portrait.ctrl.resize(390, h, 3);
  }
  assert.deepEqual(portrait.canvas, [2], "mobile portrait address-bar oscillation must not spam setPixelRatio");

  // Orientation change (width changes) is a true resize.
  portrait.ctrl.resize(844, 390, 3);
  assert.deepEqual(portrait.canvas, [2], "same ratio 2 after orientation change skips redundant setPixelRatio");

  // 3b. Address-bar oscillation after adaptive quality drop keeps adapted ratio & lets sustained low FPS continue stepping down.
  const hi = makeHarness();
  hi.ctrl.resize(1440, 900, 2);
  hi.run(3, 34);
  assert.equal(hi.canvas.length, 2);
  const step1 = hi.canvas.at(-1)!;
  assert.equal(step1, 1920 / 1440);

  for (let i = 0; i < 20; i++) {
    hi.ctrl.resize(1440, i % 2 ? 900 : 820, 2);
  }
  assert.equal(hi.canvas.length, 2, "address-bar oscillation must preserve adapted ratio without resetting");

  // Continued low FPS while bar is showing (1440x820) must still step down monotonically, never upward.
  hi.ctrl.resize(1440, 820, 2);
  hi.run(4.5, 34);
  assert.equal(hi.canvas.length, 3);
  assert.ok(hi.canvas.at(-1)! < step1, "next adaptive step after address-bar change must strictly decrease");

  // 3c. Cumulative height shrink beyond tolerance (e.g., split-screen) is treated as a real resize.
  for (let step = 1; step <= 25; step++) {
    hi.ctrl.resize(1440, 900 - step * 10, 2); // reaches 650px (delta 250px > 160px cap)
  }
  assert.equal(hi.canvas.at(-1), 2, "large cumulative height resize must reset and re-evaluate");
  assert.deepEqual(hi.canvas, hi.post);
}

// 4. Background tab stalls, NaN/non-positive dt, warmup protection, and steady-30Hz preservation.
{
  const { ctrl, canvas, post, run } = makeHarness();
  ctrl.resize(1440, 900, 2);
  run(2, 60);

  // Invalid dt values must never poison elapsed/warmup.
  for (const bad of [0, -0.016, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    ctrl.sample(bad);
  }
  // Background tab throttled at stageEngine's 0.25s cap (60 ticks) + raw 1.5s ticks (30 ticks).
  for (let i = 0; i < 60; i++) ctrl.sample(0.25);
  for (let i = 0; i < 30; i++) ctrl.sample(1.5);
  run(3, 60);
  assert.deepEqual(canvas, [2], "background tab stalls must not cause false low-FPS downscaling");

  // Steady 30Hz tab returning from background with brief resume jitter stays sharp.
  const steadyRig = makeHarness();
  steadyRig.ctrl.resize(1440, 900, 2);
  for (let i = 0; i < 180; i++) steadyRig.ctrl.sample(1 / 30 + (i % 2 ? .0002 : -.0002));
  steadyRig.ctrl.sample(1.2); // tab backgrounded
  steadyRig.ctrl.sample(0.12); // resume jitter during 0.65s re-warmup
  steadyRig.ctrl.sample(0.09);
  for (let i = 0; i < 180; i++) steadyRig.ctrl.sample(1 / 30 + (i % 2 ? .0002 : -.0002));
  assert.deepEqual(steadyRig.canvas, [2], "steady 30Hz must stay sharp across background tab resume");

  // Real sustained low FPS (34fps) still triggers after a single transient stall.
  run(2.5, 34); // completes a full slow window -> drops to step 0 (1920/1440)
  assert.equal(canvas.at(-1), 1920 / 1440);
  run(2.3, 34); // warmup (0.65s) + 1st slow window (1.5s) -> slowWindows = 1
  ctrl.sample(0.25); // transient stall should not erase slowWindows=1
  run(2.3, 34); // re-warmup (0.65s) + 2nd slow window (1.5s) -> slowWindows = 2 -> drops to step 1
  assert.equal(canvas.at(-1), 1600 / 1440, "sustained low FPS must still step down after an isolated stall");
  assert.deepEqual(canvas, post);
}

// 5. Sustained low FPS full 3-step descent, <28fps fast drop, steady 30Hz vs jittery 30fps, and 1-shot recovery.
{
  const { ctrl, canvas, post, run } = makeHarness();
  ctrl.resize(1440, 900, 2);

  // Full 3-step descent under sustained 34fps.
  run(2.3, 34); // 1st step (>= 1x): 1 window
  assert.equal(canvas.at(-1), 1920 / 1440);
  run(4.0, 34); // 2nd step (current < initial): 2 windows
  assert.equal(canvas.at(-1), 1600 / 1440);
  run(4.0, 34); // 3rd step (< 1x): 2 windows
  assert.equal(canvas.at(-1), 1280 / 1440);

  // One recovery to 1x after 4 stable windows (>= 6s after warmup), never hunting afterward.
  run(7.0, 60);
  assert.equal(canvas.at(-1), 1);
  run(4.0, 34);
  assert.equal(canvas.at(-1), 1280 / 1440);
  run(12.0, 60);
  assert.equal(canvas.at(-1), 1280 / 1440, "must never recover a second time");

  // Severe low FPS (< 28fps) steps down in a single window even below 1x.
  const severe = makeHarness();
  severe.ctrl.resize(1671, 941, 1);
  severe.run(2.3, 20);
  assert.ok(severe.canvas.at(-1)! < 1, "<28fps must shed load in a single window");

  // Steady 30Hz stays sharp, while uneven 16.7ms / 50ms averaging 30fps sheds load.
  const paced = makeHarness();
  paced.ctrl.resize(1440, 900, 2);
  for (let i = 0; i < 360; i++) paced.ctrl.sample(1 / 30 + (i % 2 ? .0002 : -.0002));
  assert.deepEqual(paced.canvas, [2]);
  for (let i = 0; i < 70; i++) paced.ctrl.sample(i % 2 ? .05 : 1 / 60);
  assert.equal(paced.canvas.at(-1), 1920 / 1440);
  assert.deepEqual(canvas, post);
}

// 6. Deterministic fixture comparison: mock setPixelRatio calls vs baseline.
{
  type Scenario = { name: string; run: (h: ReturnType<typeof makeHarness>) => void };
  const scenarios: Scenario[] = [
    {
      name: "repeated-identical-after-drop",
      run: (h) => {
        h.ctrl.resize(1440, 900, 2);
        h.run(3, 34);
        for (let i = 0; i < 20; i++) h.ctrl.resize(1440, 900, 2);
      },
    },
    {
      name: "mobile-portrait-address-bar",
      run: (h) => {
        h.ctrl.resize(390, 844, 3);
        const hs = [820, 790, 760, 745, 760, 790, 820, 844];
        for (let r = 0; r < 3; r++) for (const ht of hs) h.ctrl.resize(390, ht, 3);
      },
    },
    {
      name: "address-bar-after-drop",
      run: (h) => {
        h.ctrl.resize(1440, 900, 2);
        h.run(3, 34);
        for (let i = 0; i < 20; i++) h.ctrl.resize(1440, i % 2 ? 900 : 820, 2);
      },
    },
    {
      name: "zero-and-invalid-sizes",
      run: (h) => {
        h.ctrl.resize(1440, 900, 2);
        h.run(3, 34);
        for (const [w, ht, d] of [
          [0, 0, 2], [0, 900, 2], [1440, 0, 2], [-100, 900, 2],
          [Number.NaN, 900, 2], [1440, 900, 0], [1440, 900, Number.NaN],
        ] as const) h.ctrl.resize(w, ht, d);
        h.ctrl.resize(1440, 900, 2);
      },
    },
    {
      name: "background-tab-stalls",
      run: (h) => {
        h.ctrl.resize(1440, 900, 2);
        h.run(2, 60);
        for (let i = 0; i < 60; i++) h.ctrl.sample(0.25);
        for (let i = 0; i < 30; i++) h.ctrl.sample(1.5);
        h.run(2, 60);
      },
    },
    {
      name: "continuous-drag-same-dpr",
      run: (h) => {
        for (let i = 0; i < 20; i++) h.ctrl.resize(1200 + i * 20, 800 + i * 10, 2);
      },
    },
  ];

  let baseTotal = 0;
  let optTotal = 0;
  const rows: string[] = [];
  for (const s of scenarios) {
    const base = makeHarness(createBaselineResolution);
    const opt = makeHarness(createVeilResolution);
    s.run(base);
    s.run(opt);
    baseTotal += base.canvas.length;
    optTotal += opt.canvas.length;
    assert.ok(
      opt.canvas.length < base.canvas.length,
      `${s.name}: expected fewer mock setPixelRatio calls (opt=${opt.canvas.length}, base=${base.canvas.length})`,
    );
    assert.deepEqual(opt.canvas, opt.post, `${s.name}: renderer/composer pixelRatio desync`);
    rows.push(`${s.name}: ${base.canvas.length}->${opt.canvas.length}`);
  }
  assert.ok(optTotal <= 10 && baseTotal >= 100, `unexpected totals base=${baseTotal} opt=${optTotal}`);
  console.log(`VEIL resolution stability passed (mock setPixelRatio calls ${baseTotal} -> ${optTotal}: ${rows.join(", ")})`);
}
