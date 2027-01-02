import assert from "node:assert/strict";
import * as THREE from "three";
import {
  ChunkFetchError,
  fetchMotionAsset,
  postLearnJsonOnce,
  validateMotionData,
} from "../src/dance/chunkFetch";
import { createLearnedLifetime } from "../src/dance/learnedLifetime";
import { learnDance, type LearnedStream } from "../src/dance/learnDance";
import type { RootMotion } from "../src/dance/mixamo";
import type { MotionData } from "../src/dance/motion-clips";

type TimerEntry = { id: number; at: number; fn: () => void; cancelled: boolean };

function createFakeClock() {
  let now = 0;
  let nextId = 1;
  const timers: TimerEntry[] = [];
  return {
    now: () => now,
    pendingCount: () => timers.filter((t) => !t.cancelled).length,
    schedule: (fn: () => void, ms: number) => {
      const entry: TimerEntry = { id: nextId++, at: now + ms, fn, cancelled: false };
      timers.push(entry);
      return entry;
    },
    cancelSchedule: (handle: unknown) => {
      const entry = handle as TimerEntry;
      if (entry) entry.cancelled = true;
    },
    advance: async (ms: number) => {
      now += ms;
      while (true) {
        let idx = -1;
        let earliest = Infinity;
        for (let i = 0; i < timers.length; i++) {
          const t = timers[i];
          if (!t.cancelled && t.at <= now && t.at < earliest) {
            earliest = t.at;
            idx = i;
          }
        }
        if (idx === -1) break;
        const [entry] = timers.splice(idx, 1);
        entry.fn();
        await flushAsync();
      }
    },
  };
}

async function flushAsync(rounds = 8) {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

function makeDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function rawResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const VALID_MOTION: MotionData = {
  duration: 10,
  tracks: {
    hips: {
      rotation: { times: [0, 1], values: [0, 0, 0, 1, 0, 0, 0, 1] },
      position: { times: [0, 1], values: [0, 0.96, 0, 0.1, 0.98, -0.05] },
    },
  },
};

function makeClip(name: string, duration = 10): THREE.AnimationClip {
  const track = new THREE.QuaternionKeyframeTrack(
    "mixamorigHips.quaternion",
    [0, duration],
    [0, 0, 0, 1, 0, 0, 0, 1],
  );
  return new THREE.AnimationClip(name, duration, [track]);
}

function makeRoot(): RootMotion {
  return {
    times: [0, 0.5, 1.0],
    x: [0, 0.1, 0.2],
    y: [0.95, 0.98, 0.96],
    z: [0, -0.1, 0.05],
  };
}

type MixerInternals = {
  _actions: THREE.AnimationAction[];
  _actionsByClip: Record<string, unknown>;
};

function mixerCounts(mixer: THREE.AnimationMixer) {
  const internal = mixer as unknown as MixerInternals;
  return {
    actions: internal._actions.length,
    clips: Object.keys(internal._actionsByClip).length,
  };
}

function createRig() {
  const root = new THREE.Group();
  const hips = new THREE.Bone();
  hips.name = "mixamorigHips";
  root.add(hips);
  const mixer = new THREE.AnimationMixer(root);
  const actions = new Map<string, THREE.AnimationAction>();
  const idleAction = mixer.clipAction(makeClip("Idle", 2));
  actions.set("Idle", idleAction);
  return { mixer, actions, idleAction };
}

function makeMixamoToClip() {
  return (name: string) => ({ clip: makeClip(name, 10), root: makeRoot() });
}

// 1. validateMotionData rejects malformed structures and accepts valid minimal/full data
function testValidateMotionData() {
  assert.deepEqual(validateMotionData({ duration: 7.5, tracks: {} }), { duration: 7.5, tracks: {} });
  assert.deepEqual(validateMotionData(VALID_MOTION), VALID_MOTION);

  const badPayloads: unknown[] = [
    null,
    [],
    "bad",
    {},
    { duration: 0, tracks: {} },
    { duration: -3, tracks: {} },
    { duration: Number.NaN, tracks: {} },
    { duration: 10, tracks: null },
    { duration: 10, tracks: [] },
    { duration: 10, tracks: { hips: null } },
    { duration: 10, tracks: { hips: { rotation: { times: [0], values: [0, 0] } } } },
    { duration: 10, tracks: { hips: { position: { times: [0], values: [0, Number.POSITIVE_INFINITY, 0] } } } },
    { duration: 10, tracks: { hips: { rotation: { times: [0, "x"], values: [0, 0, 0, 1, 0, 0, 0, 1] } } } },
  ];
  for (const payload of badPayloads) {
    assert.throws(
      () => validateMotionData(payload),
      (err: unknown) => err instanceof ChunkFetchError && err.kind === "malformed" && err.retryable === false,
    );
  }
}

// 2. fetchMotionAsset: bounded retry/backoff on transient errors, never retry permanent/malformed, prompt retry cancel
async function testMotionFetchResilience() {
  // 2a. 503 -> 429 (with Retry-After) -> 200 succeeds with GET only and zero leaked timers
  {
    const clock = createFakeClock();
    const methods: string[] = [];
    const retries: Array<{ attempt: number; delayMs: number; kind: string }> = [];
    let calls = 0;

    const promise = fetchMotionAsset("/motion/transient.json", {
      maxAttempts: 3,
      baseDelayMs: 100,
      maxDelayMs: 1_000,
      timeoutMs: 5_000,
      schedule: clock.schedule,
      cancelSchedule: clock.cancelSchedule,
      onRetry: (info) => retries.push({ attempt: info.attempt, delayMs: info.delayMs, kind: info.error.kind }),
      fetchFn: (async (_input, init) => {
        methods.push(init?.method ?? "GET");
        calls++;
        if (calls === 1) return rawResponse("unavailable", 503);
        if (calls === 2) return jsonResponse({ error: "slow down" }, 429, { "Retry-After": "0.5" });
        return jsonResponse(VALID_MOTION, 200);
      }) as typeof fetch,
    });

    await flushAsync();
    assert.equal(calls, 1);
    assert.equal(clock.pendingCount(), 1, "only backoff timer should be pending after attempt 1");
    await clock.advance(100);
    assert.equal(calls, 2);
    assert.equal(clock.pendingCount(), 1, "Retry-After backoff timer should be pending after attempt 2");
    await clock.advance(499);
    assert.equal(calls, 2, "must not retry before Retry-After elapses");
    await clock.advance(1);

    const motion = await promise;
    assert.deepEqual(motion, VALID_MOTION);
    assert.deepEqual(methods, ["GET", "GET", "GET"]);
    assert.deepEqual(retries, [
      { attempt: 1, delayMs: 100, kind: "http" },
      { attempt: 2, delayMs: 500, kind: "http" },
    ]);
    assert.equal(clock.pendingCount(), 0);
  }

  // 2b. Per-attempt timeout aborts hung attempt, backs off, and recovers on retry
  {
    const clock = createFakeClock();
    let calls = 0;
    const signals: AbortSignal[] = [];

    const promise = fetchMotionAsset("/motion/timeout.json", {
      maxAttempts: 3,
      baseDelayMs: 150,
      timeoutMs: 500,
      schedule: clock.schedule,
      cancelSchedule: clock.cancelSchedule,
      fetchFn: (async (_input, init) => {
        calls++;
        if (init?.signal) signals.push(init.signal);
        if (calls === 1) {
          // Never resolves on its own
          return makeDeferred<Response>().promise;
        }
        return jsonResponse(VALID_MOTION, 200);
      }) as typeof fetch,
    });

    await flushAsync();
    assert.equal(calls, 1);
    assert.equal(signals[0]?.aborted, false);
    await clock.advance(500);
    assert.equal(signals[0]?.aborted, true, "hung attempt signal must abort on timeout");
    assert.equal(calls, 1, "must wait for backoff before attempt 2");
    await clock.advance(150);

    const motion = await promise;
    assert.equal(calls, 2);
    assert.deepEqual(motion, VALID_MOTION);
    assert.equal(clock.pendingCount(), 0);
  }

  // 2c. Permanent errors (404, 403, 400) and malformed JSON / schema NEVER retry
  for (const scenario of [
    { label: "404", res: () => rawResponse("not found", 404), kind: "http" },
    { label: "403", res: () => rawResponse("forbidden", 403), kind: "http" },
    { label: "400", res: () => rawResponse("bad req", 400), kind: "http" },
    { label: "invalid JSON", res: () => rawResponse("{broken json", 200), kind: "malformed" },
    { label: "invalid schema", res: () => jsonResponse({ duration: -5, tracks: {} }, 200), kind: "malformed" },
  ]) {
    const clock = createFakeClock();
    let calls = 0;
    await assert.rejects(
      () =>
        fetchMotionAsset(`/motion/${scenario.label}.json`, {
          maxAttempts: 3,
          baseDelayMs: 100,
          timeoutMs: 1_000,
          schedule: clock.schedule,
          cancelSchedule: clock.cancelSchedule,
          fetchFn: (async () => {
            calls++;
            return scenario.res();
          }) as typeof fetch,
        }),
      (err: unknown) => err instanceof ChunkFetchError && err.kind === scenario.kind && err.retryable === false,
      `scenario ${scenario.label} must fail without retry`,
    );
    assert.equal(calls, 1, `scenario ${scenario.label} must attempt exactly once`);
    assert.equal(clock.pendingCount(), 0);
  }

  // 2d. Retry cancellation during backoff cancels timer immediately and never attempts again
  {
    const clock = createFakeClock();
    const ctrl = new AbortController();
    let calls = 0;

    const promise = fetchMotionAsset("/motion/cancel_backoff.json", {
      signal: ctrl.signal,
      maxAttempts: 3,
      baseDelayMs: 400,
      timeoutMs: 2_000,
      schedule: clock.schedule,
      cancelSchedule: clock.cancelSchedule,
      fetchFn: (async () => {
        calls++;
        throw new TypeError("ECONNRESET");
      }) as typeof fetch,
    });

    await flushAsync();
    assert.equal(calls, 1);
    assert.equal(clock.pendingCount(), 1, "backoff timer should be active");

    ctrl.abort();
    await assert.rejects(
      () => promise,
      (err: unknown) => err instanceof ChunkFetchError && err.kind === "aborted",
    );
    assert.equal(clock.pendingCount(), 0, "abort during backoff must cancel timer immediately");
    await clock.advance(2_000);
    assert.equal(calls, 1, "must not launch retry after cancellation");
  }

  // 2e. Bounded retries stop at maxAttempts on persistent 503
  {
    const clock = createFakeClock();
    let calls = 0;
    const promise = fetchMotionAsset("/motion/always503.json", {
      maxAttempts: 3,
      baseDelayMs: 50,
      maxDelayMs: 500,
      timeoutMs: 1_000,
      schedule: clock.schedule,
      cancelSchedule: clock.cancelSchedule,
      fetchFn: (async () => {
        calls++;
        return rawResponse("down", 503);
      }) as typeof fetch,
    });
    const settled = promise.then(
      () => ({ ok: true as const }),
      (err) => ({ ok: false as const, err }),
    );
    await flushAsync();
    await clock.advance(50);
    await clock.advance(100);
    const res = await settled;
    assert.equal(res.ok, false);
    assert.ok(res.err instanceof ChunkFetchError && res.err.kind === "http" && res.err.status === 503);
    assert.equal(calls, 3, "bounded retry must stop at maxAttempts");
    assert.equal(clock.pendingCount(), 0);
  }
}

// 3. postLearnJsonOnce NEVER retries POST on 503/network/timeout/malformed and aborts promptly
async function testPostLearnOnce() {
  for (const mode of ["503", "network", "timeout", "malformed"] as const) {
    const clock = createFakeClock();
    let calls = 0;
    const signals: AbortSignal[] = [];

    const run = postLearnJsonOnce({
      url: "/api/dance/learn",
      body: { query: "song", chunk: 0 },
      timeoutMs: 500,
      schedule: clock.schedule,
      cancelSchedule: clock.cancelSchedule,
      fetchFn: (async (_input, init) => {
        calls++;
        assert.equal(init?.method, "POST");
        if (init?.signal) signals.push(init.signal);
        if (mode === "503") return jsonResponse({ ok: false, error: "busy" }, 503);
        if (mode === "network") throw new TypeError("socket hang up");
        if (mode === "malformed") return rawResponse("<html>not json</html>", 200);
        return makeDeferred<Response>().promise;
      }) as typeof fetch,
    });

    if (mode === "503") {
      const res = await run;
      assert.equal(res.ok, false);
      assert.equal(res.status, 503);
      assert.equal(calls, 1);
    } else if (mode === "timeout") {
      const settled = run.then(
        () => ({ ok: true as const }),
        (err) => ({ ok: false as const, err }),
      );
      await flushAsync();
      await clock.advance(500);
      const out = await settled;
      assert.equal(out.ok, false);
      assert.ok(out.err instanceof ChunkFetchError && out.err.kind === "timeout" && out.err.retryable === false);
      assert.equal(signals[0]?.aborted, true);
      assert.equal(calls, 1);
    } else {
      await assert.rejects(
        () => run,
        (err: unknown) =>
          err instanceof ChunkFetchError &&
          err.kind === (mode === "network" ? "network" : "malformed") &&
          err.retryable === false,
      );
      assert.equal(calls, 1);
    }
    assert.equal(clock.pendingCount(), 0);
  }
}

// 4. learnDance end-to-end: transient GET recovery (no silent hole), POST never retried, 2-slot cap, monotonic progress
async function testLearnDanceRecoverySlotCapAndProgress() {
  const { mixer, actions, idleAction } = createRig();
  const clock = createFakeClock();
  let current: THREE.AnimationAction | null = idleAction;
  const lifetime = createLearnedLifetime({
    actions,
    getMixer: () => mixer,
    getCurrent: () => current,
    fadeReleaseMs: 450,
    schedule: clock.schedule,
    cancelSchedule: clock.cancelSchedule,
  });

  const postCounts = new Map<number, number>();
  const motionCounts = new Map<number, number>();
  const labels: string[] = [];
  let inFlightPrefetch = 0;
  let maxInFlightPrefetch = 0;
  const prefetchSettled = makeDeferred<void>();

  // Controlled deferred responses for out-of-order completion to test 2-slot cap + monotonic labels
  const c1Post = makeDeferred<Response>();
  const c2Post = makeDeferred<Response>();

  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url === "/api/dance/learn") {
      assert.equal(init?.method, "POST");
      const body = JSON.parse(String(init?.body ?? "{}")) as { chunk: number };
      postCounts.set(body.chunk, (postCounts.get(body.chunk) ?? 0) + 1);
      if (body.chunk === 0) {
        return jsonResponse({
          ok: true,
          id: "resilient",
          title: "Resilient Track",
          motionUrl: "/motion/resilient_c0.json",
          audioUrl: "/audio/resilient.mp3",
          numChunks: 6,
          headChunks: [7.5],
          chunkSec: 10,
        });
      }
      inFlightPrefetch++;
      maxInFlightPrefetch = Math.max(maxInFlightPrefetch, inFlightPrefetch);
      try {
        if (body.chunk === 1) return await c1Post.promise;
        if (body.chunk === 2) return await c2Post.promise;
        // Chunk 3 POST fails with 503 -> must NEVER retry POST; worker must proceed to c4, c5
        if (body.chunk === 3) return jsonResponse({ ok: false, error: "worker busy" }, 503);
        return jsonResponse({ ok: true, motionUrl: `/motion/resilient_c${body.chunk}.json` });
      } finally {
        inFlightPrefetch--;
      }
    }

    assert.equal(init?.method, "GET");
    const match = /_c(\d+)\.json$/.exec(url);
    const chunkIdx = match ? Number(match[1]) : -1;
    const attempt = (motionCounts.get(chunkIdx) ?? 0) + 1;
    motionCounts.set(chunkIdx, attempt);

    // Chunk 1 GET fails transiently twice (503, network) then succeeds -> NO silent hole!
    if (chunkIdx === 1) {
      if (attempt === 1) return rawResponse("503", 503);
      if (attempt === 2) throw new TypeError("transient socket reset");
    }
    // Chunk 4 GET fails with permanent 404 -> must NOT retry
    if (chunkIdx === 4) {
      return rawResponse("missing", 404);
    }
    // Chunk 5 GET times out once then succeeds -> NO silent hole!
    if (chunkIdx === 5 && attempt === 1) {
      return makeDeferred<Response>().promise;
    }
    return jsonResponse(VALID_MOTION, 200);
  }) as typeof fetch;

  const token = lifetime.begin();
  let streamRef: LearnedStream | null = null;
  await learnDance("resilient", token, {
    mixer,
    actions,
    vrmRig: null,
    mixamoToClip: makeMixamoToClip(),
    lifetime,
    cancelled: () => !lifetime.isCurrent(token),
    setClipLabel: (l) => labels.push(l),
    setLearnedSource: () => {},
    fetchOptions: {
      fetchFn,
      schedule: clock.schedule,
      cancelSchedule: clock.cancelSchedule,
      motionTimeoutMs: 400,
      motionBaseDelayMs: 100,
      motionMaxDelayMs: 1_000,
      motionMaxAttempts: 3,
      onPrefetchSettled: () => prefetchSettled.resolve(),
    },
    start: async (stream, clip0) => {
      streamRef = stream;
      const next = actions.get(clip0)!;
      const prev = current;
      next.reset().setEffectiveWeight(1).play();
      prev?.crossFadeTo(next, 0.28, false);
      current = next;
      lifetime.commit(token, prev);
      return true;
    },
  });

  await flushAsync();
  assert.equal(inFlightPrefetch, 2, "must launch at most 2 concurrent prefetch slots");
  assert.equal(maxInFlightPrefetch, 2, "concurrency cap must stay <= 2");

  // Resolve c2 BEFORE c1 to test out-of-order completion and monotonic labels
  c2Post.resolve(jsonResponse({ ok: true, motionUrl: "/motion/resilient_c2.json" }));
  await flushAsync(16);
  c1Post.resolve(jsonResponse({ ok: true, motionUrl: "/motion/resilient_c1.json" }));
  await flushAsync(16);

  // Advance fake clock to allow c1's backoff retries (100ms + 200ms) and c5's timeout (400ms) + backoff (100ms)
  await clock.advance(100);
  await clock.advance(200);
  await clock.advance(400);
  await clock.advance(100);
  await prefetchSettled.promise;

  assert.ok(maxInFlightPrefetch <= 2, `2-slot cap violated: ${maxInFlightPrefetch}`);
  // Every chunk POST must have been issued AT MOST ONCE (never retried!)
  for (let c = 0; c < 6; c++) {
    assert.equal(postCounts.get(c), 1, `POST for chunk ${c} must happen exactly once`);
  }
  // Transient GET failures recovered without silent holes
  assert.equal(motionCounts.get(1), 3, "c1 GET should retry twice and succeed");
  assert.equal(motionCounts.get(4), 1, "c4 permanent 404 must not retry");
  assert.equal(motionCounts.get(5), 2, "c5 timeout should retry once and succeed");

  assert.equal(streamRef!.loaded.has(0), true);
  assert.equal(streamRef!.loaded.has(1), true, "c1 recovered via bounded GET retry");
  assert.equal(streamRef!.loaded.has(2), true);
  assert.equal(streamRef!.loaded.has(3), false, "c3 POST 503 stayed single-shot");
  assert.equal(streamRef!.loaded.has(4), false, "c4 permanent 404 did not register");
  assert.equal(streamRef!.loaded.has(5), true, "c5 recovered after timeout retry");

  // Progress labels must be strictly monotonic
  const progressNums = labels
    .map((l) => /\[(\d+)\/6\]$/.exec(l))
    .filter((m): m is RegExpExecArray => Boolean(m))
    .map((m) => Number(m[1]));
  assert.deepEqual(progressNums, [1, 2, 3, 4], "progress numbers must strictly increase without gaps or regression");

  // Drain crossfade timer and confirm zero leaked timers
  mixer.update(0.5);
  await clock.advance(500);
  assert.equal(clock.pendingCount(), 0, "all timers must clean up after prefetch finishes");
}

// 5. Prompt cancellation on switch, retry backoff, teardown, stale session, failed replacement & rapid switches
async function testCancellationPreservationAndRapidSwitches() {
  const { mixer, actions, idleAction } = createRig();
  const clock = createFakeClock();
  let current: THREE.AnimationAction | null = idleAction;
  const lifetime = createLearnedLifetime({
    actions,
    getMixer: () => mixer,
    getCurrent: () => current,
    fadeReleaseMs: 450,
    schedule: clock.schedule,
    cancelSchedule: clock.cancelSchedule,
  });

  const labels: string[] = [];
  const startStream = async (token: number, _stream: LearnedStream, clip0: string) => {
    const next = actions.get(clip0)!;
    const prev = current;
    next.reset().setEffectiveWeight(1).play();
    if (prev && prev !== next) prev.crossFadeTo(next, 0.28, false);
    current = next;
    current.timeScale = 0;
    lifetime.commit(token, prev);
    return true;
  };

  // 5a. Stale session exits immediately with 0 fetches and 0 label writes
  {
    const tStale = lifetime.begin();
    lifetime.begin(); // supersede tStale immediately
    let calls = 0;
    const labelsBefore = labels.length;
    await learnDance("stale", tStale, {
      mixer,
      actions,
      vrmRig: null,
      mixamoToClip: makeMixamoToClip(),
      lifetime,
      cancelled: () => !lifetime.isCurrent(tStale),
      setClipLabel: (l) => labels.push(l),
      setLearnedSource: () => {},
      fetchOptions: {
        fetchFn: (async () => {
          calls++;
          return jsonResponse({});
        }) as typeof fetch,
      },
      start: async () => true,
    });
    assert.equal(calls, 0, "stale session must not issue any network requests");
    assert.equal(labels.length, labelsBefore, "stale session must not overwrite clip label");
  }

  // 5b. Song A starts playing c0+c1 while c2 is stuck in POST and c3 is waiting in retry backoff
  const songAC2Post = makeDeferred<Response>();
  const songAAbortedSignals: AbortSignal[] = [];
  let songAC3MotionCalls = 0;
  const songASettled = makeDeferred<void>();
  let streamA: LearnedStream | null = null;

  const tA = lifetime.begin();
  await learnDance("songA", tA, {
    mixer,
    actions,
    vrmRig: null,
    mixamoToClip: makeMixamoToClip(),
    lifetime,
    cancelled: () => !lifetime.isCurrent(tA),
    setClipLabel: (l) => labels.push(l),
    setLearnedSource: () => {},
    fetchOptions: {
      schedule: clock.schedule,
      cancelSchedule: clock.cancelSchedule,
      motionBaseDelayMs: 500,
      motionTimeoutMs: 5_000,
      onPrefetchSettled: () => songASettled.resolve(),
      fetchFn: (async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url === "/api/dance/learn") {
          const body = JSON.parse(String(init?.body ?? "{}")) as { chunk: number };
          if (body.chunk === 0) {
            return jsonResponse({
              ok: true,
              id: "songA",
              title: "Song A",
              motionUrl: "/motion/songA_c0.json",
              audioUrl: "/audio/songA.mp3",
              numChunks: 4,
              headChunks: [7.5],
              chunkSec: 10,
            });
          }
          if (body.chunk === 1) return jsonResponse({ ok: true, motionUrl: "/motion/songA_c1.json" });
          if (body.chunk === 2) {
            if (init?.signal) songAAbortedSignals.push(init.signal);
            return songAC2Post.promise;
          }
          if (body.chunk === 3) return jsonResponse({ ok: true, motionUrl: "/motion/songA_c3.json" });
        }
        if (url === "/motion/songA_c3.json") {
          songAC3MotionCalls++;
          if (init?.signal) songAAbortedSignals.push(init.signal);
          return rawResponse("temporary 503", 503);
        }
        return jsonResponse(VALID_MOTION, 200);
      }) as typeof fetch,
    },
    start: async (stream, clip0) => {
      streamA = stream;
      return startStream(tA, stream, clip0);
    },
  });

  await flushAsync(20);
  // Drain idle crossfade timer so only songA's in-flight POST timeout + c3 backoff timer remain
  mixer.update(0.5);
  await clock.advance(450);
  assert.equal(actions.has("learned_songA_c0"), true);
  assert.equal(actions.has("learned_songA_c1"), true);
  assert.equal(songAC3MotionCalls, 1, "c3 should have failed attempt 1 and entered backoff");

  // 5c. Replacement Song B fails with malformed motion JSON -> aborts Song A's in-flight fetches
  //     AND preserves Song A's currently playing clips (c0, c1)!
  const tB = lifetime.begin();
  assert.equal(songAAbortedSignals.length >= 1 && songAAbortedSignals[0].aborted, true, "switch must promptly abort Song A in-flight POST");
  await songASettled.promise;
  assert.equal(songAC3MotionCalls, 1, "Song A retry backoff must be cancelled on switch");

  // Late response for Song A c2 must do nothing
  const labelsBeforeLateA = labels.length;
  songAC2Post.resolve(jsonResponse({ ok: true, motionUrl: "/motion/songA_c2.json" }));
  await flushAsync(12);
  assert.equal(actions.has("learned_songA_c2"), false);
  assert.equal(streamA!.loaded.has(2), false);
  assert.equal(labels.length, labelsBeforeLateA);

  let songBMotionCalls = 0;
  await assert.rejects(
    () =>
      learnDance("songB_bad", tB, {
        mixer,
        actions,
        vrmRig: null,
        mixamoToClip: makeMixamoToClip(),
        lifetime,
        cancelled: () => !lifetime.isCurrent(tB),
        setClipLabel: (l) => labels.push(l),
        setLearnedSource: () => {},
        fetchOptions: {
          schedule: clock.schedule,
          cancelSchedule: clock.cancelSchedule,
          fetchFn: (async (input) => {
            const url = typeof input === "string" ? input : input.toString();
            if (url === "/api/dance/learn") {
              return jsonResponse({
                ok: true,
                id: "songB",
                title: "Song B",
                motionUrl: "/motion/songB_c0.json",
                audioUrl: "/audio/songB.mp3",
                numChunks: 2,
              });
            }
            songBMotionCalls++;
            return jsonResponse({ duration: 10, tracks: { hips: { rotation: { times: [0], values: [1, 2] } } } });
          }) as typeof fetch,
        },
        start: async (stream, clip0) => startStream(tB, stream, clip0),
      }),
    (err: unknown) => err instanceof ChunkFetchError && err.kind === "malformed",
  );
  assert.equal(songBMotionCalls, 1, "malformed chunk 0 must not retry");
  assert.equal(actions.has("learned_songB_c0"), false, "failed replacement must not register clip");
  assert.equal(actions.has("learned_songA_c0"), true, "failed replacement must preserve playing Song A c0");
  assert.equal(actions.has("learned_songA_c1"), true, "failed replacement must preserve playing Song A c1");
  assert.equal(lifetime.isCurrent(tB), true, "abort() preserves isCurrent(tB) for stageEngine LEARN FAILED UX");
  assert.equal(lifetime.signal(tB).aborted, true, "aborted token signal must be aborted");
  assert.equal(clock.pendingCount(), 0);

  // 5d. Rapid switches (4 superseded sessions in-flight, only 5th wins)
  const supersededSignals: AbortSignal[] = [];
  const supersededPromises: Promise<void>[] = [];
  for (let i = 0; i < 4; i++) {
    const tRapid = lifetime.begin();
    const hung = makeDeferred<Response>();
    supersededPromises.push(
      learnDance(`rapid_${i}`, tRapid, {
        mixer,
        actions,
        vrmRig: null,
        mixamoToClip: makeMixamoToClip(),
        lifetime,
        cancelled: () => !lifetime.isCurrent(tRapid),
        setClipLabel: (l) => labels.push(l),
        setLearnedSource: () => {},
        fetchOptions: {
          schedule: clock.schedule,
          cancelSchedule: clock.cancelSchedule,
          fetchFn: (async (_input, init) => {
            if (init?.signal) supersededSignals.push(init.signal);
            return hung.promise;
          }) as typeof fetch,
        },
        start: async (stream, clip0) => startStream(tRapid, stream, clip0),
      }),
    );
    await flushAsync();
  }

  const tFinal = lifetime.begin();
  const finalSettled = makeDeferred<void>();
  await learnDance("finalSong", tFinal, {
    mixer,
    actions,
    vrmRig: null,
    mixamoToClip: makeMixamoToClip(),
    lifetime,
    cancelled: () => !lifetime.isCurrent(tFinal),
    setClipLabel: (l) => labels.push(l),
    setLearnedSource: () => {},
    fetchOptions: {
      schedule: clock.schedule,
      cancelSchedule: clock.cancelSchedule,
      onPrefetchSettled: () => finalSettled.resolve(),
      fetchFn: (async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url === "/api/dance/learn") {
          const body = JSON.parse(String(init?.body ?? "{}")) as { chunk: number };
          if (body.chunk === 0) {
            return jsonResponse({
              ok: true,
              id: "finalSong",
              title: "Final Song",
              motionUrl: "/motion/final_c0.json",
              audioUrl: "/audio/final.mp3",
              numChunks: 2,
            });
          }
          return jsonResponse({ ok: true, motionUrl: "/motion/final_c1.json" });
        }
        return jsonResponse(VALID_MOTION, 200);
      }) as typeof fetch,
    },
    start: async (stream, clip0) => startStream(tFinal, stream, clip0),
  });

  await Promise.all(supersededPromises);
  await finalSettled.promise;
  assert.equal(supersededSignals.length, 4);
  assert.ok(supersededSignals.every((s) => s.aborted), "every superseded rapid-switch request must abort promptly");

  mixer.update(0.5);
  await clock.advance(500);
  assert.equal(actions.has("learned_songA_c0"), false);
  assert.equal(actions.has("learned_finalSong_c0"), true);
  assert.equal(actions.has("learned_finalSong_c1"), true);
  assert.deepEqual(mixerCounts(mixer), { actions: 3, clips: 3 }, "only Idle + finalSong c0/c1 must remain");
  assert.equal(clock.pendingCount(), 0);

  // 5e. Teardown (dispose) cancels in-flight chunk 0 POST & clears all clips/timers immediately
  const tTeardown = lifetime.begin();
  let teardownSignal: AbortSignal | undefined;
  const teardownRun = learnDance("teardownSong", tTeardown, {
    mixer,
    actions,
    vrmRig: null,
    mixamoToClip: makeMixamoToClip(),
    lifetime,
    cancelled: () => !lifetime.isCurrent(tTeardown),
    setClipLabel: (l) => labels.push(l),
    setLearnedSource: () => {},
    fetchOptions: {
      schedule: clock.schedule,
      cancelSchedule: clock.cancelSchedule,
      fetchFn: (async (_input, init) => {
        teardownSignal = init?.signal ?? undefined;
        return makeDeferred<Response>().promise;
      }) as typeof fetch,
    },
    start: async () => true,
  });
  await flushAsync();
  assert.equal(teardownSignal?.aborted, false);
  lifetime.dispose();
  await teardownRun;
  assert.equal(teardownSignal?.aborted, true, "dispose must abort in-flight request immediately");
  assert.equal(clock.pendingCount(), 0, "dispose must leave zero pending timers");
  assert.deepEqual(mixerCounts(mixer), { actions: 1, clips: 1 }, "only Idle must remain after dispose");
  assert.deepEqual(lifetime.stats(), { tracked: 0, activeTokens: 0, deferred: 0 });
}

async function main() {
  testValidateMotionData();
  await testMotionFetchResilience();
  await testPostLearnOnce();
  await testLearnDanceRecoverySlotCapAndProgress();
  await testCancellationPreservationAndRapidSwitches();
  console.log("testChunkResilience: ALL PASSED");
}

let completed = false;
process.on("beforeExit", () => {
  if (!completed) {
    console.error("testChunkResilience: exited before all assertions completed!");
    process.exitCode = 1;
  }
});

main()
  .then(() => {
    completed = true;
  })
  .catch((err) => {
    completed = true;
    console.error(err);
    process.exitCode = 1;
  });
