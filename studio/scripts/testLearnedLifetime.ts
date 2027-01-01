import assert from "node:assert/strict";
import * as THREE from "three";
import { createLearnedLifetime, getRootXZMeans } from "../src/dance/learnedLifetime";
import { learnDance, type LearnedStream } from "../src/dance/learnDance";
import type { RootMotion } from "../src/dance/mixamo";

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
    advance: (ms: number) => {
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
      }
    },
  };
}

function makeClip(name: string, duration = 10, angle = 0.5): THREE.AnimationClip {
  const q0 = new THREE.Quaternion();
  const q1 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), angle);
  const track = new THREE.QuaternionKeyframeTrack(
    "mixamorigHips.quaternion",
    [0, duration],
    [q0.x, q0.y, q0.z, q0.w, q1.x, q1.y, q1.z, q1.w],
  );
  return new THREE.AnimationClip(name, duration, [track]);
}

function makeRoot(offsetX: number, offsetZ: number): RootMotion {
  return {
    times: [0, 0.5, 1.0, 1.5],
    x: [offsetX - 0.2, offsetX + 0.1, offsetX + 0.3, offsetX - 0.2],
    y: [0.95, 0.98, 1.02, 0.96],
    z: [offsetZ + 0.1, offsetZ - 0.1, offsetZ + 0.2, offsetZ + 0.2],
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
  const idleClip = makeClip("Idle", 2, 0.1);
  const idleAction = mixer.clipAction(idleClip);
  actions.set("Idle", idleAction);
  return { root, mixer, actions, idleClip, idleAction };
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

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function flushAsync(rounds = 8) {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
}

// 1. Per-root X/Z mean cache
{
  const rootA = makeRoot(1.25, -0.75);
  const rootB = makeRoot(-0.4, 2.1);
  const expectedAX = rootA.x.reduce((s, v) => s + v, 0) / rootA.times.length;
  const expectedAZ = rootA.z.reduce((s, v) => s + v, 0) / rootA.times.length;
  const m1 = getRootXZMeans(rootA);
  const m2 = getRootXZMeans(rootA);
  assert.equal(m1, m2, "repeat lookup must hit WeakMap cache");
  assert.ok(Math.abs(m1.meanX - expectedAX) < 1e-12);
  assert.ok(Math.abs(m1.meanZ - expectedAZ) < 1e-12);
  const mb = getRootXZMeans(rootB);
  assert.notEqual(m1, mb);
  assert.ok(Math.abs(mb.meanX - rootB.x.reduce((s, v) => s + v, 0) / rootB.times.length) < 1e-12);
  assert.deepEqual(getRootXZMeans({ times: [], x: [], y: [], z: [] }), { meanX: 0, meanZ: 0 });
}

// 2. Current stream loop preservation + song change crossfade deferral without premature uncache
{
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

  const fadeTo = (name: string) => {
    const next = actions.get(name)!;
    assert.ok(next, `missing action ${name}`);
    if (next === current) {
      next.play();
      return next;
    }
    next.reset();
    next.enabled = true;
    next.setEffectiveWeight(1);
    next.play();
    if (current) current.crossFadeTo(next, 0.28, false);
    current = next;
    return next;
  };

  // Song A with 3 chunks
  const tA = lifetime.begin();
  const clipA0 = makeClip("learned_songA_c0");
  const clipA1 = makeClip("learned_songA_c1");
  const clipA2 = makeClip("learned_songA_c2");
  const actA0 = lifetime.register(tA, "learned_songA_c0", clipA0)!;
  const prev0 = current;
  fadeTo("learned_songA_c0");
  lifetime.commit(tA, prev0);
  // Simulate manual time-seek mode used by stageEngine (timeScale = 0)
  actA0.timeScale = 0;
  mixer.update(0.35);

  const actA1 = lifetime.register(tA, "learned_songA_c1", clipA1)!;
  const actA2 = lifetime.register(tA, "learned_songA_c2", clipA2)!;

  // Traverse c0 -> c1 -> c2 -> loop back to c0
  fadeTo("learned_songA_c1");
  actA1.timeScale = 0;
  mixer.update(0.35);
  fadeTo("learned_songA_c2");
  actA2.timeScale = 0;
  mixer.update(0.35);
  fadeTo("learned_songA_c0");
  actA0.timeScale = 0;
  mixer.update(0.35);
  // Switch to c1 so c1 is currently playing with timeScale = 0 before song change
  fadeTo("learned_songA_c1");
  actA1.timeScale = 0;
  mixer.update(0.35);
  assert.equal(actions.size, 4, "Idle + 3 chunks of songA must all remain cached for loop");
  assert.equal(mixer.existingAction(clipA0), actA0);
  assert.equal(mixer.existingAction(clipA1), actA1);
  assert.equal(mixer.existingAction(clipA2), actA2);

  // Switch to Song B while c1_A is playing (timeScale = 0)
  const tB = lifetime.begin();
  const clipB0 = makeClip("learned_songB_c0");
  const actB0 = lifetime.register(tB, "learned_songB_c0", clipB0)!;
  const prevA = current;
  fadeTo("learned_songB_c0");
  lifetime.commit(tB, prevA);

  // Non-fading A0 and A2 should be released immediately; fading A1 must stay cached mid-crossfade
  assert.equal(actions.has("learned_songA_c0"), false);
  assert.equal(actions.has("learned_songA_c1"), false);
  assert.equal(actions.has("learned_songA_c2"), false);
  assert.equal(mixer.existingAction(clipA0), null, "inactive c0_A must uncache immediately");
  assert.equal(mixer.existingAction(clipA2), null, "inactive c2_A must uncache immediately");
  assert.equal(mixer.existingAction(clipA1), actA1, "fading c1_A must NOT uncache prematurely");

  // Mid-crossfade (140ms): c1_A still contributes non-zero weight
  mixer.update(0.14);
  clock.advance(140);
  assert.equal(mixer.existingAction(clipA1), actA1);
  assert.ok(actA1.getEffectiveWeight() > 0, "fading c1_A must keep weight during crossfade");

  // After crossfade + fadeReleaseMs: c1_A is uncached cleanly
  mixer.update(0.35);
  clock.advance(320);
  assert.equal(mixer.existingAction(clipA1), null, "c1_A must uncache after crossfade completes");
  assert.equal(mixer.existingAction(clipB0), actB0);
  assert.deepEqual(mixerCounts(mixer), { actions: 2, clips: 2 }, "only Idle + songB_c0 should remain");
}

// 3. Same-song reload: reused active chunk + replacement under same name during fade window
{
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

  const t1 = lifetime.begin();
  const clip0 = makeClip("learned_same_c0");
  const clip1Old = makeClip("learned_same_c1");
  const act0 = lifetime.register(t1, "learned_same_c0", clip0)!;
  const act1Old = lifetime.register(t1, "learned_same_c1", clip1Old)!;
  act0.play();
  current = act0;
  lifetime.commit(t1, idleAction);

  // Move playback to c1 (timeScale = 0)
  act1Old.reset().setEffectiveWeight(1).play();
  act0.crossFadeTo(act1Old, 0.28, false);
  current = act1Old;
  act1Old.timeScale = 0;
  mixer.update(0.35);

  // Reload SAME song: claims existing c0, crossfades c1_old -> c0
  const t2 = lifetime.begin();
  const claimed0 = lifetime.claim(t2, "learned_same_c0");
  assert.equal(claimed0, act0, "same-song reload should reuse active c0");
  act0.reset().setEffectiveWeight(1).play();
  act1Old.crossFadeTo(act0, 0.28, false);
  const prev = current;
  current = act0;
  lifetime.commit(t2, prev);

  // c0 must stay alive; c1_old is removed from actions map and deferred while fading
  assert.equal(actions.get("learned_same_c0"), act0);
  assert.equal(mixer.existingAction(clip0), act0);
  assert.equal(actions.has("learned_same_c1"), false);
  assert.equal(mixer.existingAction(clip1Old), act1Old);

  // Before c1_old's fade timer expires, t2 registers a brand-new replacement clip under same name!
  clock.advance(100);
  const clip1New = makeClip("learned_same_c1", 10, 0.9);
  const act1New = lifetime.register(t2, "learned_same_c1", clip1New)!;
  assert.notEqual(act1New, act1Old);
  assert.equal(actions.get("learned_same_c1"), act1New);

  // Now expire c1_old's deferred timer: MUST uncache c1_old ONLY and NOT evict c1_new!
  mixer.update(0.4);
  clock.advance(400);
  assert.equal(mixer.existingAction(clip1Old), null, "old fading c1 must uncache");
  assert.equal(actions.get("learned_same_c1"), act1New, "replacement c1 must NOT be evicted from actions");
  assert.equal(mixer.existingAction(clip1New), act1New, "replacement c1 must NOT be uncached from mixer");
  assert.equal(mixer.existingAction(clip0), act0, "reused c0 must remain cached");
  assert.deepEqual(mixerCounts(mixer), { actions: 3, clips: 3 }, "Idle + c0 + c1_new");

  // 3b. Failed same-song reload must NOT evict the still-active stream's shared c0
  const tFailReload = lifetime.begin();
  const shared0 = lifetime.claim(tFailReload, "learned_same_c0");
  assert.equal(shared0, act0);
  lifetime.abort(tFailReload);
  assert.equal(actions.get("learned_same_c0"), act0, "failed reload must preserve active c0");
  assert.equal(mixer.existingAction(clip0), act0);
}

// 4. Failed start & cancellation & late async chunks through real learnDance()
async function runAsyncLearnDanceTests() {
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
  const createdClips = new Map<string, THREE.AnimationClip>();
  const mixamoToClip = (name: string) => {
    const clip = makeClip(name, 10, 0.4);
    createdClips.set(`${name}#${createdClips.size}`, clip);
    return { clip, root: makeRoot(0.2, -0.1) };
  };

  const origFetch = globalThis.fetch;
  try {
    // 4a. Failed start (start() throws after chunk 0 registered) must release chunk 0 immediately
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/dance/learn") {
        return jsonResponse({
          ok: true,
          id: "failSong",
          title: "Fail Song",
          motionUrl: "/motion/fail_c0.json",
          audioUrl: "/audio/fail.mp3",
          numChunks: 3,
          headChunks: [7.5],
          chunkSec: 10,
        });
      }
      return jsonResponse({ duration: 7.5, tracks: {} });
    }) as typeof fetch;

    const tFail = lifetime.begin();
    await assert.rejects(
      () =>
        learnDance("fail", tFail, {
          mixer,
          actions,
          vrmRig: null,
          mixamoToClip,
          lifetime,
          cancelled: () => !lifetime.isCurrent(tFail),
          setClipLabel: (l) => labels.push(l),
          setLearnedSource: () => {},
          start: async () => {
            throw new Error("audio decode failed");
          },
        }),
      /audio decode failed/,
    );
    assert.equal(actions.has("learned_failSong_c0"), false, "chunk 0 must be removed on failed start");
    assert.deepEqual(mixerCounts(mixer), { actions: 1, clips: 1 }, "mixer must contain only Idle after failed start");
    assert.deepEqual(lifetime.stats(), { tracked: 0, activeTokens: 0, deferred: 0 });

    // 4b. start() returns false (e.g. !audio.isExternal) must abort and not spawn prefetch
    let prefetchCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/dance/learn") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { chunk?: number };
        if ((body.chunk ?? 0) > 0) prefetchCalls++;
        return jsonResponse({
          ok: true,
          id: "abortSong",
          title: "Abort Song",
          motionUrl: "/motion/abort_c0.json",
          audioUrl: "/audio/abort.mp3",
          numChunks: 3,
          headChunks: [7.5],
          chunkSec: 10,
        });
      }
      return jsonResponse({ duration: 7.5, tracks: {} });
    }) as typeof fetch;

    const tAbort = lifetime.begin();
    await learnDance("abort", tAbort, {
      mixer,
      actions,
      vrmRig: null,
      mixamoToClip,
      lifetime,
      cancelled: () => !lifetime.isCurrent(tAbort),
      setClipLabel: (l) => labels.push(l),
      setLearnedSource: () => {},
      start: async () => false,
    });
    await flushAsync();
    assert.equal(prefetchCalls, 0, "aborted start must not launch prefetch workers");
    assert.equal(actions.has("learned_abortSong_c0"), false);
    assert.deepEqual(mixerCounts(mixer), { actions: 1, clips: 1 });

    // 4c. Late chunks arriving after song change must never register or pollute active stream
    const lateChunk1 = makeDeferred<Response>();
    const lateChunk2Motion = makeDeferred<Response>();
    let activeStream: LearnedStream | null = null;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/dance/learn") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { query?: string; id?: string; chunk?: number };
        if (body.query === "songA") {
          return jsonResponse({
            ok: true,
            id: "songA",
            title: "Song A",
            motionUrl: "/motion/songA_c0.json",
            audioUrl: "/audio/songA.mp3",
            numChunks: 3,
            headChunks: [7.5],
            chunkSec: 10,
          });
        }
        if (body.id === "songA" && body.chunk === 1) return lateChunk1.promise;
        if (body.id === "songA" && body.chunk === 2) {
          return jsonResponse({ ok: true, motionUrl: "/motion/songA_c2.json" });
        }
        if (body.query === "songB") {
          return jsonResponse({
            ok: true,
            id: "songB",
            title: "Song B",
            motionUrl: "/motion/songB_c0.json",
            audioUrl: "/audio/songB.mp3",
            numChunks: 2,
            headChunks: [7.5],
            chunkSec: 10,
          });
        }
        if (body.id === "songB" && body.chunk === 1) {
          return jsonResponse({ ok: true, motionUrl: "/motion/songB_c1.json" });
        }
      }
      if (url === "/motion/songA_c2.json") return lateChunk2Motion.promise;
      return jsonResponse({ duration: 10, tracks: {} });
    }) as typeof fetch;

    const tA = lifetime.begin();
    let streamA: LearnedStream | null = null;
    await learnDance("songA", tA, {
      mixer,
      actions,
      vrmRig: null,
      mixamoToClip,
      lifetime,
      cancelled: () => !lifetime.isCurrent(tA),
      setClipLabel: (l) => labels.push(l),
      setLearnedSource: () => {},
      start: async (stream, clip0) => {
        streamA = stream;
        activeStream = stream;
        const next = actions.get(clip0)!;
        const prev = current;
        next.reset().setEffectiveWeight(1).play();
        if (prev && prev !== next) prev.crossFadeTo(next, 0.28, false);
        current = next;
        current.timeScale = 0;
        lifetime.commit(tA, prev);
        return true;
      },
    });
    await flushAsync();
    assert.equal(actions.has("learned_songA_c0"), true);

    // Switch to Song B while Song A's chunk 1 (API) and chunk 2 (motion JSON) are still in flight
    const tB = lifetime.begin();
    await learnDance("songB", tB, {
      mixer,
      actions,
      vrmRig: null,
      mixamoToClip,
      lifetime,
      cancelled: () => !lifetime.isCurrent(tB),
      setClipLabel: (l) => labels.push(l),
      setLearnedSource: () => {},
      start: async (stream, clip0) => {
        activeStream = stream;
        const next = actions.get(clip0)!;
        const prev = current;
        next.reset().setEffectiveWeight(1).play();
        if (prev && prev !== next) prev.crossFadeTo(next, 0.28, false);
        current = next;
        current.timeScale = 0;
        lifetime.commit(tB, prev);
        return true;
      },
    });
    await flushAsync();
    assert.equal(actions.has("learned_songB_c1"), true, "songB prefetch c1 should complete before late songA chunks");

    // Now resolve Song A's late chunk 1 and chunk 2 AFTER Song B is active!
    const labelsBeforeLate = labels.length;
    lateChunk1.resolve(jsonResponse({ ok: true, motionUrl: "/motion/songA_c1.json" }));
    lateChunk2Motion.resolve(jsonResponse({ duration: 10, tracks: {} }));
    await flushAsync(12);

    // Expire Song A's crossfade release timer
    mixer.update(0.4);
    clock.advance(500);

    assert.equal(labels.length, labelsBeforeLate, "late chunks must not overwrite clip label");
    assert.equal(actions.has("learned_songA_c0"), false);
    assert.equal(actions.has("learned_songA_c1"), false, "late chunk 1 must never register");
    assert.equal(actions.has("learned_songA_c2"), false, "late chunk 2 must never register");
    assert.equal(streamA!.loaded.has(1), false);
    assert.equal(streamA!.loaded.has(2), false);
    assert.equal(activeStream!.id, "songB");
    assert.equal(actions.has("learned_songB_c0"), true);
    assert.equal(actions.has("learned_songB_c1"), true);
    assert.deepEqual(mixerCounts(mixer), { actions: 3, clips: 3 }, "only Idle + songB c0/c1 should exist");

    // 5. Repeated transitions (25 songs, mixed with failures, same-song reloads, and clears) stay strictly bounded
    for (let i = 0; i < 25; i++) {
      const sameReload = i > 0 && i % 5 === 0;
      const failStart = i % 7 === 3;
      const songId = sameReload ? `repeat_${i - 1}` : `repeat_${i}`;
      const chunks = 4;
      const token = lifetime.begin();
      const prev = current;

      // Register chunk 0
      const c0Name = `learned_${songId}_c0`;
      const act0 = lifetime.claim(token, c0Name) ?? lifetime.register(token, c0Name, makeClip(c0Name));
      assert.ok(act0);

      if (failStart) {
        lifetime.abort(token);
      } else {
        if (act0 !== current) {
          act0.reset().setEffectiveWeight(1).play();
          current?.crossFadeTo(act0, 0.28, false);
          current = act0;
        }
        current.timeScale = 0;
        lifetime.commit(token, prev);
        for (let c = 1; c < chunks; c++) {
          const cName = `learned_${songId}_c${c}`;
          assert.ok(lifetime.register(token, cName, makeClip(cName)));
        }
      }

      // Attempt stale registration from old token (must always be rejected)
      assert.equal(lifetime.register(tA, `learned_stale_${i}_c9`, makeClip(`learned_stale_${i}_c9`)), null);

      mixer.update(0.4);
      clock.advance(500);

      // Counts must remain strictly bounded to Idle + at most 4 chunks of the single active song
      const counts = mixerCounts(mixer);
      assert.ok(counts.actions <= chunks + 1, `unbounded mixer actions at step ${i}: ${counts.actions}`);
      assert.ok(counts.clips <= chunks + 1, `unbounded mixer clips at step ${i}: ${counts.clips}`);
      assert.ok(actions.size <= chunks + 1, `unbounded actions map at step ${i}: ${actions.size}`);
      assert.ok(lifetime.stats().tracked <= chunks, `unbounded tracked count at step ${i}`);
      assert.equal(lifetime.stats().deferred, 0, `deferred releases should drain at step ${i}`);
    }

    // Clear (stopMusic / playTrack / talk) releases all learned actions after fade window
    {
      const prev = current;
      idleAction.reset().setEffectiveWeight(1).play();
      prev?.crossFadeTo(idleAction, 0.28, false);
      current = idleAction;
      lifetime.clear(prev);
      assert.equal(actions.size, 1, "only Idle should remain in actions map immediately after clear");
      assert.equal(lifetime.stats().deferred, 1, "fading learned action should wait for crossfade");
      mixer.update(0.4);
      clock.advance(500);
      assert.deepEqual(mixerCounts(mixer), { actions: 1, clips: 1 }, "only Idle should remain in mixer after fade");
      assert.deepEqual(lifetime.stats(), { tracked: 0, activeTokens: 0, deferred: 0 });
    }

    // 6. Teardown (dispose) cancels pending timers, immediately uncaches everything, and blocks future registrations
    {
      const t1 = lifetime.begin();
      const a0 = lifetime.register(t1, "learned_teardownA_c0", makeClip("learned_teardownA_c0"))!;
      a0.reset().setEffectiveWeight(1).play();
      current = a0;
      current.timeScale = 0;
      lifetime.commit(t1, idleAction);

      const t2 = lifetime.begin();
      const b0 = lifetime.register(t2, "learned_teardownB_c0", makeClip("learned_teardownB_c0"))!;
      b0.reset().setEffectiveWeight(1).play();
      a0.crossFadeTo(b0, 0.28, false);
      current = b0;
      lifetime.commit(t2, a0);
      assert.equal(clock.pendingCount(), 1, "fading a0 should have a pending release timer");

      lifetime.dispose();
      assert.equal(clock.pendingCount(), 0, "dispose must cancel all pending timers");
      assert.equal(actions.size, 1, "Idle must remain intact after dispose");
      assert.equal(actions.get("Idle"), idleAction);
      assert.deepEqual(mixerCounts(mixer), { actions: 1, clips: 1 }, "all learned clips must uncache on dispose");
      assert.deepEqual(lifetime.stats(), { tracked: 0, activeTokens: 0, deferred: 0 });
      assert.equal(lifetime.register(t2, "learned_after_dispose_c0", makeClip("learned_after_dispose_c0")), null);
      assert.equal(lifetime.claim(t2, "Idle"), null);
    }
  } finally {
    globalThis.fetch = origFetch;
  }
}

runAsyncLearnDanceTests()
  .then(() => {
    console.log("testLearnedLifetime: ALL PASSED");
  })
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
