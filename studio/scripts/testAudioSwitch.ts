import assert from "node:assert/strict";
import { DanceAudio } from "../src/dance/audio";
import type { MusicMap, Samples } from "../src/dance/musicMap";
import { TRACKS } from "../src/dance/show";

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 8) {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve();
  }
}

function makeMusicMap(bpm: number, duration = 64): MusicMap {
  return {
    bpm,
    firstBeat: 0.5,
    duration,
    confidence: 0.9,
    bars: [
      {
        startBar: 0,
        id: "intro",
        style: "chill",
        energy: 0.4,
        vocal: 0.2,
        bass: 0.5,
        brightness: 0.4,
        change: 0.1,
        chorus: false,
      },
      {
        startBar: 1,
        id: "drop",
        style: "hype",
        energy: 0.9,
        vocal: 0.6,
        bass: 0.85,
        brightness: 0.7,
        change: 0.8,
        chorus: true,
      },
    ],
  };
}

class FakeAudioParam {
  value: number;
  calls: Array<{ method: string; args: number[] }> = [];
  constructor(initial = 0) {
    this.value = initial;
  }
  cancelScheduledValues(t: number) {
    this.calls.push({ method: "cancelScheduledValues", args: [t] });
    return this;
  }
  setValueAtTime(v: number, t: number) {
    this.value = v;
    this.calls.push({ method: "setValueAtTime", args: [v, t] });
    return this;
  }
  linearRampToValueAtTime(v: number, t: number) {
    this.calls.push({ method: "linearRampToValueAtTime", args: [v, t] });
    return this;
  }
  setTargetAtTime(v: number, t: number, tc: number) {
    this.value = v;
    this.calls.push({ method: "setTargetAtTime", args: [v, t, tc] });
    return this;
  }
}

class FakeGainNode {
  gain = new FakeAudioParam(1);
  connections: unknown[] = [];
  disconnectCalls = 0;
  connect<T>(dest: T): T {
    this.connections.push(dest);
    return dest;
  }
  disconnect() {
    this.disconnectCalls++;
  }
}

type FakeAudioBuffer = AudioBuffer & { label: string };

function makeAudioBuffer(label: string, duration = 120, sampleRate = 8000): FakeAudioBuffer {
  const length = Math.max(64, Math.min(2048, Math.floor(sampleRate * 0.1)));
  const channel = new Float32Array(length);
  for (let i = 0; i < length; i++) channel[i] = Math.sin(i * 0.1) * 0.25;
  return {
    label,
    duration,
    sampleRate,
    length,
    numberOfChannels: 2,
    getChannelData: () => channel,
    copyFromChannel: () => {},
    copyToChannel: () => {},
  } as FakeAudioBuffer;
}

class FakeAudioBufferSourceNode {
  buffer: AudioBuffer | null = null;
  loop = false;
  loopStart = 0;
  loopEnd = 0;
  playbackRate = new FakeAudioParam(1);
  onended: (() => void) | null = null;
  connectedTo: unknown[] = [];
  startCalls: number[] = [];
  stopCalls: Array<number | undefined> = [];
  disconnectCalls = 0;

  connect<T>(dest: T): T {
    this.connectedTo.push(dest);
    return dest;
  }
  start(when = 0) {
    this.startCalls.push(when);
  }
  stop(when?: number) {
    if (this.stopCalls.length > 0 && when !== undefined) {
      throw new Error("InvalidStateError: stop already scheduled");
    }
    this.stopCalls.push(when);
  }
  disconnect() {
    this.disconnectCalls++;
  }
  emitEnded() {
    this.onended?.();
  }
  get active() {
    return this.startCalls.length > 0 && this.stopCalls.length === 0 && this.disconnectCalls === 0;
  }
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  currentTime = 10;
  destination = { kind: "destination" };
  gains: FakeGainNode[] = [];
  sources: FakeAudioBufferSourceNode[] = [];
  resumeCalls = 0;
  closeCalls = 0;
  decodeCalls: ArrayBuffer[] = [];
  resumeHook?: () => Promise<void>;
  decodeHook?: (data: ArrayBuffer) => Promise<AudioBuffer>;

  constructor() {
    FakeAudioContext.instances.push(this);
  }
  createGain() {
    const g = new FakeGainNode();
    this.gains.push(g);
    return g as unknown as GainNode;
  }
  createBufferSource() {
    const s = new FakeAudioBufferSourceNode();
    this.sources.push(s);
    return s as unknown as AudioBufferSourceNode;
  }
  resume() {
    this.resumeCalls++;
    if (this.resumeHook) return this.resumeHook();
    return Promise.resolve();
  }
  decodeAudioData(data: ArrayBuffer) {
    this.decodeCalls.push(data);
    if (this.decodeHook) return this.decodeHook(data);
    return Promise.resolve(makeAudioBuffer("default", 120));
  }
  close() {
    this.closeCalls++;
    return Promise.resolve();
  }
}

class FakeWorker {
  static instances: FakeWorker[] = [];
  url: string | URL;
  options?: WorkerOptions;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  posted: Array<{ data: Samples; transfer?: Transferable[] }> = [];
  terminateCalls = 0;

  constructor(url: string | URL, options?: WorkerOptions) {
    this.url = url;
    this.options = options;
    FakeWorker.instances.push(this);
  }
  postMessage(data: Samples, transfer?: Transferable[]) {
    this.posted.push({ data, transfer });
  }
  terminate() {
    this.terminateCalls++;
  }
  emitMessage(data: MusicMap) {
    this.onmessage?.({ data } as MessageEvent);
  }
  emitError(err: unknown = new Error("worker failed")) {
    this.onerror?.(err);
  }
}

type TimerEntry = {
  id: number;
  fn: () => void;
  at: number;
  interval?: number;
};

class FakeClock {
  now = 0;
  private nextId = 1;
  timeouts = new Map<number, TimerEntry>();
  intervals = new Map<number, TimerEntry>();

  setTimeout = (fn: () => void, ms = 0) => {
    const id = this.nextId++;
    this.timeouts.set(id, { id, fn, at: this.now + Math.max(0, ms) });
    return id as unknown as ReturnType<typeof setTimeout>;
  };

  clearTimeout = (id: ReturnType<typeof setTimeout> | undefined) => {
    if (id !== undefined) this.timeouts.delete(id as unknown as number);
  };

  setInterval = (fn: () => void, ms = 0) => {
    const id = this.nextId++;
    const step = Math.max(1, ms);
    this.intervals.set(id, { id, fn, at: this.now + step, interval: step });
    return id as unknown as ReturnType<typeof setInterval>;
  };

  clearInterval = (id: ReturnType<typeof setInterval> | undefined) => {
    if (id !== undefined) this.intervals.delete(id as unknown as number);
  };

  advance(ms: number) {
    const target = this.now + ms;
    while (true) {
      let next: TimerEntry | null = null;
      let isInterval = false;
      for (const entry of this.timeouts.values()) {
        if (entry.at <= target && (!next || entry.at < next.at)) {
          next = entry;
          isInterval = false;
        }
      }
      for (const entry of this.intervals.values()) {
        if (entry.at <= target && (!next || entry.at < next.at)) {
          next = entry;
          isInterval = true;
        }
      }
      if (!next) break;
      this.now = next.at;
      if (isInterval) {
        if (!this.intervals.has(next.id)) continue;
        next.at += next.interval!;
        next.fn();
      } else {
        if (!this.timeouts.has(next.id)) continue;
        this.timeouts.delete(next.id);
        next.fn();
      }
    }
    this.now = target;
  }
}

type FetchRequest = {
  url: string;
  signal?: AbortSignal;
};

type Harness = {
  clock: FakeClock;
  fetchCalls: FetchRequest[];
  errors: unknown[][];
  setFetch: (impl: (url: string, init?: RequestInit) => Promise<Response>) => void;
};

async function withHarness(run: (h: Harness) => Promise<void>) {
  const origAudioContext = globalThis.AudioContext;
  const origWorker = globalThis.Worker;
  const origFetch = globalThis.fetch;
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const origSetInterval = globalThis.setInterval;
  const origClearInterval = globalThis.clearInterval;
  const origError = console.error;

  const clock = new FakeClock();
  const fetchCalls: FetchRequest[] = [];
  const errors: unknown[][] = [];
  let fetchImpl: (url: string, init?: RequestInit) => Promise<Response> = async () => makeResponse(1);

  FakeAudioContext.instances = [];
  FakeWorker.instances = [];

  globalThis.AudioContext = FakeAudioContext as unknown as typeof AudioContext;
  globalThis.Worker = FakeWorker as unknown as typeof Worker;
  globalThis.setTimeout = clock.setTimeout as unknown as typeof setTimeout;
  globalThis.clearTimeout = clock.clearTimeout as unknown as typeof clearTimeout;
  globalThis.setInterval = clock.setInterval as unknown as typeof setInterval;
  globalThis.clearInterval = clock.clearInterval as unknown as typeof clearInterval;
  console.error = (...args: unknown[]) => errors.push(args);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    fetchCalls.push({ url, signal: init?.signal ?? undefined });
    return fetchImpl(url, init);
  }) as typeof fetch;

  try {
    await run({
      clock,
      fetchCalls,
      errors,
      setFetch: impl => {
        fetchImpl = impl;
      },
    });
  } finally {
    globalThis.AudioContext = origAudioContext;
    globalThis.Worker = origWorker;
    globalThis.fetch = origFetch;
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    globalThis.setInterval = origSetInterval;
    globalThis.clearInterval = origClearInterval;
    console.error = origError;
  }
}

function makeResponse(byte: number, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    arrayBuffer: async () => new Uint8Array([byte]).buffer,
  } as unknown as Response;
}

// 1. Rapid play/stop while fetch or decode is pending
async function testRapidPlayStopDuringFetchAndDecode() {
  await withHarness(async h => {
    const fetch1 = deferred<Response>();
    const decode1 = deferred<AudioBuffer>();
    let call = 0;
    h.setFetch(() => {
      call++;
      return call === 1 ? fetch1.promise : Promise.resolve(makeResponse(2));
    });

    const audio = new DanceAudio();
    const p1 = audio.start("neon");
    await flushMicrotasks();
    assert.equal(h.fetchCalls.length, 1);
    assert.equal(h.fetchCalls[0].signal?.aborted, false);

    // Stop while fetch is in flight
    audio.stop();
    assert.equal(h.fetchCalls[0].signal?.aborted, true);
    assert.equal(audio.playing, false);

    // Late fetch resolves after stop -> must not decode or start playback
    fetch1.resolve(makeResponse(1));
    await p1;
    const ctx = FakeAudioContext.instances[0];
    assert.equal(ctx.decodeCalls.length, 0);
    assert.equal(ctx.sources.length, 0);
    assert.equal(audio.playing, false);
    assert.equal(h.errors.length, 0);

    // Next start reaches decodeAudioData, then stop() before decode settles
    ctx.decodeHook = () => decode1.promise;
    const p2 = audio.start("neon");
    await flushMicrotasks();
    assert.equal(ctx.decodeCalls.length, 1);
    audio.stop();
    decode1.resolve(makeAudioBuffer("stale-after-stop", 120));
    await p2;

    assert.equal(ctx.sources.length, 0);
    assert.equal(audio.playing, false);
    assert.equal(h.errors.length, 0);

    // Subsequent valid start must fetch again because stale decode was not cached
    ctx.decodeHook = () => Promise.resolve(makeAudioBuffer("fresh-neon", 120));
    await audio.start("neon");
    assert.equal(h.fetchCalls.length, 3);
    assert.equal((ctx.sources[0].buffer as FakeAudioBuffer).label, "fresh-neon");
    assert.equal(audio.playing, true);

    audio.dispose();
    assert.equal(h.clock.timeouts.size, 0);
    assert.equal(h.clock.intervals.size, 0);
  });
}

// 2. Rapid stop during fade -> restart, double stop, and beat timer cleanup
async function testRapidStopDuringFadeAndBeatTimerCleanup() {
  await withHarness(async h => {
    const audio = new DanceAudio();
    await audio.start("neon");
    const ctx = FakeAudioContext.instances[0];
    const s1 = ctx.sources[0];
    assert.equal(s1.active, true);

    // Schedule beat timers near first downbeat (anchor = 10 + 0.08 + 0.987 = 11.067)
    let beats = 0;
    let bars = 0;
    audio.onBeat = () => beats++;
    audio.onBar = () => bars++;
    ctx.currentTime = 11.05;
    h.clock.advance(25);
    assert.ok(h.clock.timeouts.size > 0, "Expected beat timeout to be scheduled");

    // Stop with 1-bar fade, then immediately stop again (double stop)
    audio.stop(1);
    assert.equal(audio.playing, false);
    assert.equal(s1.stopCalls.length, 1);
    const fadeTimersAfterFirstStop = h.clock.timeouts.size;
    assert.equal(fadeTimersAfterFirstStop, 1, "Only fade disconnect timer should remain");

    audio.stop(0.5);
    assert.equal(s1.stopCalls.length, 1, "Double stop must not schedule stop() twice on same source");
    assert.equal(h.clock.timeouts.size, 1, "Double stop must not leak duplicate fade timers");

    // Advance 50ms -> old beat timers must NOT have fired
    h.clock.advance(50);
    assert.equal(beats, 0);
    assert.equal(bars, 0);

    // Rapid restart during fade -> fading source must be stopped/disconnected and its fade timer cleared
    await audio.start("neon");
    assert.equal(s1.disconnectCalls, 1, "Fading source must be disconnected immediately on restart");
    assert.equal(h.clock.timeouts.size, 0, "Fade timer must be cleared on restart");
    const s2 = ctx.sources[1];
    assert.equal(s2.active, true);

    // Advance past old fade time (2.5s) -> s1 must NOT be disconnected a second time
    h.clock.advance(2500);
    assert.equal(s1.disconnectCalls, 1);

    // Verify beat timers scheduled during an in-flight track restart do not fire after switch
    beats = 0;
    bars = 0;
    const resumeWait = deferred<void>();
    ctx.resumeHook = () => resumeWait.promise;
    const restartPromise = audio.start("neon");
    // s2 anchor = 11.05 + 0.08 + 0.987 = 12.117 -> 30ms before downbeat schedules a pending 30ms timer
    ctx.currentTime = 12.087;
    h.clock.advance(25);
    assert.equal(h.clock.timeouts.size, 1, "Expected pending beat timer before switch completes");
    assert.equal(beats, 0);
    resumeWait.resolve();
    await restartPromise;
    assert.equal(h.clock.timeouts.size, 0, "Beat timers from previous playback must be cleared on switch");
    h.clock.advance(100);
    assert.equal(beats, 0, "Old track beat timer must not fire after switch");

    audio.dispose();
    assert.equal(h.clock.timeouts.size, 0);
    assert.equal(h.clock.intervals.size, 0);
  });
}

// 3. Same-track out-of-order WebAudio decode must not poison cache or start stale source
async function testSameTrackOutOfOrderDecode() {
  await withHarness(async h => {
    const decodeSlow = deferred<AudioBuffer>();
    const decodeFast = deferred<AudioBuffer>();
    let fetchCount = 0;
    h.setFetch(async () => {
      fetchCount++;
      return makeResponse(fetchCount);
    });

    const audio = new DanceAudio();
    const pSlow = audio.start("neon");
    const ctx = FakeAudioContext.instances[0];
    ctx.decodeHook = data => {
      const tag = new Uint8Array(data)[0];
      return tag === 1 ? decodeSlow.promise : decodeFast.promise;
    };

    await flushMicrotasks();
    assert.equal(ctx.decodeCalls.length, 1);

    // Second same-track start supersedes first
    const pFast = audio.start("neon");
    await flushMicrotasks();
    assert.equal(ctx.decodeCalls.length, 2);

    // Fast decode finishes first and begins playback
    const fastBuf = makeAudioBuffer("fast-v2", 120);
    decodeFast.resolve(fastBuf);
    await pFast;
    assert.equal(ctx.sources.length, 1);
    assert.equal((ctx.sources[0].buffer as FakeAudioBuffer).label, "fast-v2");
    assert.equal(audio.playing, true);

    // Slow decode settles late -> must NOT replace buffer cache or create a source
    const slowBuf = makeAudioBuffer("slow-v1-stale", 120);
    decodeSlow.resolve(slowBuf);
    await pSlow;
    assert.equal(ctx.sources.length, 1);
    assert.equal((ctx.sources[0].buffer as FakeAudioBuffer).label, "fast-v2");

    // Third same-track start uses cache -> must reuse fastBuf, not slowBuf, and not refetch
    await audio.playTrack("neon");
    assert.equal(fetchCount, 2, "Cached same-track restart must not refetch");
    assert.equal(ctx.sources.length, 2);
    assert.equal(ctx.sources[0].disconnectCalls, 1);
    assert.equal(ctx.sources[1].active, true);
    assert.equal((ctx.sources[1].buffer as FakeAudioBuffer).label, "fast-v2");

    audio.dispose();
    assert.equal(h.clock.timeouts.size, 0);
    assert.equal(h.clock.intervals.size, 0);
  });
}

// 4. External-to-regular transition resets external state, analysis, BPM, and source cleanly
async function testExternalToRegularTransition() {
  await withHarness(async h => {
    const extBuf = makeAudioBuffer("learned-song", 90);
    const regBuf = makeAudioBuffer("neon-song", 120);
    const extMap = makeMusicMap(134, 90);

    const audio = new DanceAudio();
    const extPromise = audio.playUrl("/audio/learned/demo.mp3", true);
    const ctx = FakeAudioContext.instances[0];
    ctx.decodeHook = () => Promise.resolve(extBuf);
    await flushMicrotasks();

    assert.equal(FakeWorker.instances.length, 1);
    FakeWorker.instances[0].emitMessage(extMap);
    await extPromise;

    assert.equal(audio.playing, true);
    assert.equal(audio.isExternal, true);
    assert.equal(audio.bpm, 134);
    assert.equal(audio.analysis, extMap);
    // setBpm is blocked while external track is playing
    audio.setBpm(140);
    assert.equal(audio.bpm, 134);

    const extSource = ctx.sources[0];
    assert.equal(extSource.active, true);

    // Transition to regular track
    ctx.decodeHook = () => Promise.resolve(regBuf);
    ctx.currentTime = 25;
    await audio.playTrack("neon");

    assert.equal(extSource.stopCalls.length, 1);
    assert.equal(extSource.disconnectCalls, 1);
    assert.equal(audio.playing, true);
    assert.equal(audio.isExternal, false);
    assert.equal(audio.track, "neon");
    assert.equal(audio.analysis, undefined);
    assert.equal(audio.bpm, TRACKS.neon.bpm);
    assert.equal(ctx.sources[1].active, true);
    assert.equal((ctx.sources[1].buffer as FakeAudioBuffer).label, "neon-song");

    // setBpm now works on regular track and playback time is anchored cleanly
    audio.setBpm(136);
    assert.equal(audio.bpm, 136);
    ctx.currentTime = 28;
    assert.ok(audio.getPlaybackTime() > 0);
    assert.equal(audio.getPhase().playing, true);

    audio.dispose();
    assert.equal(h.clock.timeouts.size, 0);
    assert.equal(h.clock.intervals.size, 0);
  });
}

// 5. External track pending worker / late decode / late HTTP error cancelled by regular track
async function testExternalCancelledByRegularTrack() {
  await withHarness(async h => {
    const extBuf = makeAudioBuffer("ext-pending", 80);
    const regBuf = makeAudioBuffer("neon-regular", 120);
    const audio = new DanceAudio();

    // Case A: External is waiting for Worker analysis when playTrack("neon") arrives
    const extWorkerPromise = audio.playUrl("/audio/learned/slow-worker.mp3");
    const ctx = FakeAudioContext.instances[0];
    ctx.decodeHook = () => Promise.resolve(extBuf);
    await flushMicrotasks();

    assert.equal(FakeWorker.instances.length, 1);
    const w1 = FakeWorker.instances[0];
    assert.equal(w1.terminateCalls, 0);

    ctx.decodeHook = () => Promise.resolve(regBuf);
    await audio.playTrack("neon");

    assert.equal(w1.terminateCalls, 1, "Pending external worker must be terminated on regular switch");
    assert.equal(w1.onmessage, null);
    assert.equal(w1.onerror, null);

    // Late message on terminated worker must be ignored
    w1.emitMessage(makeMusicMap(145, 80));
    await extWorkerPromise;

    assert.equal(audio.isExternal, false);
    assert.equal(audio.analysis, undefined);
    assert.equal(audio.playing, true);
    assert.equal(ctx.sources.length, 1);
    assert.equal((ctx.sources[0].buffer as FakeAudioBuffer).label, "neon-regular");

    // Case B: External fetch stalls and later returns HTTP 500 after regular switch -> no throw
    const slowFetch = deferred<Response>();
    h.setFetch(async url => (url.includes("learned") ? slowFetch.promise : makeResponse(9)));
    const extFetchPromise = audio.playUrl("/audio/learned/err500.mp3");
    await flushMicrotasks();
    const extFetchSignal = h.fetchCalls[h.fetchCalls.length - 1].signal;
    assert.equal(extFetchSignal?.aborted, false);

    // Switch back to cached regular track
    await audio.playTrack("neon");
    assert.equal(extFetchSignal?.aborted, true);

    slowFetch.resolve(makeResponse(0, 500));
    await extFetchPromise; // must resolve silently without throwing HTTP 500
    assert.equal(audio.isExternal, false);
    assert.equal(audio.playing, true);

    // Case C: External decode stalls and resolves/rejects late after regular switch -> no worker, no throw
    const slowDecode = deferred<AudioBuffer>();
    h.setFetch(async () => makeResponse(7));
    ctx.decodeHook = () => slowDecode.promise;
    const extDecodePromise = audio.playUrl("/audio/learned/late-decode.mp3");
    await flushMicrotasks();

    await audio.playTrack("neon");
    const workersBefore = FakeWorker.instances.length;
    slowDecode.resolve(makeAudioBuffer("late-ext-buf", 75));
    await extDecodePromise;
    assert.equal(FakeWorker.instances.length, workersBefore, "Late external decode must not spawn a worker");
    assert.equal(audio.isExternal, false);
    assert.equal(audio.analysis, undefined);

    // Also verify late decode rejection after supersede does not reject promise
    const slowDecodeReject = deferred<AudioBuffer>();
    ctx.decodeHook = () => slowDecodeReject.promise;
    const extRejectPromise = audio.playUrl("/audio/learned/late-reject.mp3");
    await flushMicrotasks();
    await audio.playTrack("neon");
    slowDecodeReject.reject(new Error("decode failed late"));
    await extRejectPromise;
    assert.equal(audio.isExternal, false);
    assert.equal(audio.playing, true);

    audio.dispose();
    assert.equal(h.clock.timeouts.size, 0);
    assert.equal(h.clock.intervals.size, 0);
  });
}

// 6. Regular track late decode ignored after external track wins
async function testRegularLateDecodeIgnoredAfterExternal() {
  await withHarness(async h => {
    const regDecode = deferred<AudioBuffer>();
    const extBuf = makeAudioBuffer("ext-winner", 95);
    const extMap = makeMusicMap(128, 95);
    let fetchIndex = 0;
    h.setFetch(async () => makeResponse(++fetchIndex));

    const audio = new DanceAudio();
    const pReg = audio.start("neon");
    const ctx = FakeAudioContext.instances[0];
    ctx.decodeHook = data => {
      const tag = new Uint8Array(data)[0];
      return tag === 1 ? regDecode.promise : Promise.resolve(extBuf);
    };
    await flushMicrotasks();

    const pExt = audio.playUrl("/audio/learned/winner.mp3");
    await flushMicrotasks();
    assert.equal(FakeWorker.instances.length, 1);
    FakeWorker.instances[0].emitMessage(extMap);
    await pExt;

    assert.equal(audio.isExternal, true);
    assert.equal(audio.analysis, extMap);
    assert.equal(ctx.sources.length, 1);

    // Regular decode arrives late -> must not touch playback or cache
    regDecode.resolve(makeAudioBuffer("stale-neon", 120));
    await pReg;
    assert.equal(audio.isExternal, true);
    assert.equal(audio.analysis, extMap);
    assert.equal(ctx.sources.length, 1);

    // Verify stale regular buffer was NOT cached
    ctx.decodeHook = () => Promise.resolve(makeAudioBuffer("fresh-neon-2", 120));
    const fetchesBefore = h.fetchCalls.length;
    await audio.playTrack("neon");
    assert.equal(h.fetchCalls.length, fetchesBefore + 1);
    assert.equal((ctx.sources[1].buffer as FakeAudioBuffer).label, "fresh-neon-2");

    audio.dispose();
    assert.equal(h.clock.timeouts.size, 0);
    assert.equal(h.clock.intervals.size, 0);
  });
}

// 7. External-to-external worker cancellation and cancelled() predicate behavior
async function testExternalToExternalAndCancelledPredicate() {
  await withHarness(async h => {
    const bufA = makeAudioBuffer("ext-A", 80);
    const bufB = makeAudioBuffer("ext-B", 100);
    const mapA = makeMusicMap(110, 80);
    const mapB = makeMusicMap(142, 100);

    const audio = new DanceAudio();
    let idx = 0;
    h.setFetch(async () => makeResponse(++idx));

    const pA = audio.playUrl("/audio/learned/a.mp3");
    const ctx = FakeAudioContext.instances[0];
    ctx.decodeHook = data => Promise.resolve(new Uint8Array(data)[0] === 1 ? bufA : bufB);
    await flushMicrotasks();

    assert.equal(FakeWorker.instances.length, 1);
    const wA = FakeWorker.instances[0];

    // Switch to external B while external A worker is still running
    const pB = audio.playUrl("/audio/learned/b.mp3");
    await flushMicrotasks();
    assert.equal(wA.terminateCalls, 1, "Worker A must be terminated before Worker B");
    assert.equal(FakeWorker.instances.length, 2);
    const wB = FakeWorker.instances[1];

    wB.emitMessage(mapB);
    await pB;
    wA.emitMessage(mapA);
    await pA;

    assert.equal(audio.playing, true);
    assert.equal(audio.isExternal, true);
    assert.equal(audio.analysis, mapB);
    assert.equal(audio.bpm, 142);
    assert.equal(ctx.sources.length, 1);
    assert.equal((ctx.sources[0].buffer as FakeAudioBuffer).label, "ext-B");

    // Pre-cancelled playUrl must not disturb active playback or trigger fetch/worker
    const fetchesBefore = h.fetchCalls.length;
    const workersBefore = FakeWorker.instances.length;
    await audio.playUrl("/audio/learned/pre-cancelled.mp3", true, () => true);
    assert.equal(h.fetchCalls.length, fetchesBefore);
    assert.equal(FakeWorker.instances.length, workersBefore);
    assert.equal(audio.analysis, mapB);
    assert.equal(ctx.sources[0].active, true);

    // Cancelled during decode must not spawn worker or disturb current playback
    let isCancelled = false;
    const decodeWait = deferred<AudioBuffer>();
    ctx.decodeHook = () => decodeWait.promise;
    const pC = audio.playUrl("/audio/learned/cancelled-mid-decode.mp3", true, () => isCancelled);
    await flushMicrotasks();
    isCancelled = true;
    decodeWait.resolve(makeAudioBuffer("ext-C", 70));
    await pC;
    assert.equal(FakeWorker.instances.length, workersBefore);
    assert.equal(audio.analysis, mapB);
    assert.equal(ctx.sources.length, 1);

    audio.dispose();
    assert.equal(h.clock.timeouts.size, 0);
    assert.equal(h.clock.intervals.size, 0);
  });
}

// 8. Dispose during fetch, decode, and worker + post-dispose no-op
async function testDisposeCleanupAndPostDisposeNoop() {
  // 8a. Dispose during fetch -> late fetch resolution must not crash on null ctx.decodeAudioData
  await withHarness(async h => {
    const fetchWait = deferred<Response>();
    h.setFetch(() => fetchWait.promise);
    const audio = new DanceAudio();
    const p = audio.playUrl("/audio/learned/dispose-fetch.mp3");
    await flushMicrotasks();

    const ctx = FakeAudioContext.instances[0];
    assert.equal(h.fetchCalls[0].signal?.aborted, false);

    audio.dispose();
    assert.equal(h.fetchCalls[0].signal?.aborted, true);
    assert.equal(ctx.closeCalls, 1);
    assert.equal(audio.playing, false);
    assert.equal(audio.isExternal, false);
    assert.equal(audio.analysis, undefined);
    assert.equal(audio.getPlaybackTime(), 0);
    assert.deepEqual(audio.getPhase(), { phase: 0, beat: 0, bar: 0, playing: false });

    // Late fetch resolves after dispose -> must NOT throw TypeError on null ctx
    fetchWait.resolve(makeResponse(5));
    await p;
    assert.equal(ctx.decodeCalls.length, 0);
    assert.equal(h.errors.length, 0);

    // Post-dispose calls must be no-op
    await audio.start("neon");
    await audio.playUrl("/audio/learned/after-dispose.mp3");
    assert.equal(FakeAudioContext.instances.length, 1);
    assert.equal(h.fetchCalls.length, 1);
    assert.equal(FakeWorker.instances.length, 0);
    assert.equal(h.clock.timeouts.size, 0);
    assert.equal(h.clock.intervals.size, 0);
  });

  // 8b. Dispose during decode and active playback -> worker never spawned, nodes disconnected, playing=false
  await withHarness(async h => {
    const decodeWait = deferred<AudioBuffer>();
    const audio = new DanceAudio();
    const p = audio.start("neon");
    const ctx = FakeAudioContext.instances[0];
    ctx.decodeHook = () => decodeWait.promise;
    await flushMicrotasks();

    audio.dispose();
    decodeWait.resolve(makeAudioBuffer("late-after-dispose", 120));
    await p;
    assert.equal(ctx.sources.length, 0);
    assert.equal(FakeWorker.instances.length, 0);
    assert.equal(audio.playing, false);
    assert.equal(h.errors.length, 0);
  });

  // 8c. Dispose during active playback + pending worker + pending fade stop timer
  await withHarness(async h => {
    const audio = new DanceAudio();
    const extBuf = makeAudioBuffer("playing-ext", 88);
    const p = audio.playUrl("/audio/learned/worker-dispose.mp3");
    const ctx = FakeAudioContext.instances[0];
    ctx.decodeHook = () => Promise.resolve(extBuf);
    await flushMicrotasks();

    const worker = FakeWorker.instances[0];
    assert.equal(worker.terminateCalls, 0);

    audio.dispose();
    assert.equal(worker.terminateCalls, 1);
    assert.equal(worker.onmessage, null);
    assert.equal(worker.onerror, null);
    worker.emitMessage(makeMusicMap(130, 88));
    await p;

    assert.equal(ctx.closeCalls, 1);
    assert.equal(ctx.sources.length, 0);
    assert.equal(audio.playing, false);
    assert.equal(audio.isExternal, false);
    assert.equal(audio.analysis, undefined);
    assert.equal(h.clock.timeouts.size, 0);
    assert.equal(h.clock.intervals.size, 0);
  });
}

// 9. Worker analysis protocol, 6s timeout, worker error fallback, and audio mix preservation
async function testWorkerProtocolTimeoutErrorAndMixPreservation() {
  await withHarness(async h => {
    const extBuf = makeAudioBuffer("protocol-check", 64, 16000);
    const audio = new DanceAudio();
    const p1 = audio.playUrl("/audio/learned/timeout.mp3");
    const ctx = FakeAudioContext.instances[0];
    ctx.decodeHook = () => Promise.resolve(extBuf);
    await flushMicrotasks();

    // Check analysis protocol payload & transfer list
    assert.equal(FakeWorker.instances.length, 1);
    const w1 = FakeWorker.instances[0];
    assert.equal(w1.posted.length, 1);
    const { data, transfer } = w1.posted[0];
    assert.ok(data.pcm instanceof Float32Array);
    assert.equal(data.duration, 64);
    assert.equal(data.rate, 8000);
    assert.equal(data.gridOverride, undefined);
    assert.equal(transfer?.length, 1);
    assert.equal(transfer?.[0], data.pcm.buffer);

    // Check 6s timeout terminates worker and plays fallback (analysis = undefined)
    h.clock.advance(6000);
    await p1;
    assert.equal(w1.terminateCalls, 1);
    assert.equal(audio.playing, true);
    assert.equal(audio.isExternal, true);
    assert.equal(audio.analysis, undefined);
    assert.equal(audio.bpm, 120);

    // Check audio mix gain values (master = 0.45, mute = 0, duck = 0.28, unduck = 1)
    const [master, music] = ctx.gains;
    assert.equal(master.gain.value, 0.45);
    assert.equal(music.gain.value, 1);
    audio.setMuted(true);
    assert.equal(master.gain.value, 0);
    audio.setMuted(false);
    assert.equal(master.gain.value, 0.45);
    audio.setDucked(true);
    assert.equal(music.gain.value, 0.28);
    audio.setDucked(false);
    assert.equal(music.gain.value, 1);

    // Check worker onerror terminates worker and falls back cleanly
    const p2 = audio.playUrl("/audio/learned/worker-error.mp3");
    await flushMicrotasks();
    const w2 = FakeWorker.instances[1];
    w2.emitError();
    await p2;
    assert.equal(w2.terminateCalls, 1);
    assert.equal(audio.playing, true);
    assert.equal(audio.isExternal, true);
    assert.equal(audio.analysis, undefined);

    audio.dispose();
    assert.equal(h.clock.timeouts.size, 0);
    assert.equal(h.clock.intervals.size, 0);
  });
}

// 10. Playback end (onEnd / source.onended), default non-loop vs explicit loop, and stale ended guards
async function testPlaybackEndLoopingAndStaleEnded() {
  await withHarness(async h => {
    const audio = new DanceAudio();
    let endCount = 0;
    audio.onEnd = () => endCount++;

    // Standard start() must not loop; onended marks playing=false and invokes onEnd once
    await audio.start("neon");
    const ctx = FakeAudioContext.instances[0];
    const s1 = ctx.sources[0];
    assert.equal(s1.loop, false, "Standard start() must not loop");
    assert.equal(audio.playing, true);
    const s1OnEnded = s1.onended;
    assert.equal(typeof s1OnEnded, "function", "Standard start() must attach source.onended");

    s1.emitEnded();
    assert.equal(audio.playing, false);
    assert.equal(audio.getPhase().playing, false);
    assert.equal(endCount, 1);

    // Duplicate ended on same source must not invoke onEnd again
    s1.emitEnded();
    s1OnEnded?.();
    assert.equal(endCount, 1);

    // Default playUrl(url) must not loop; onended marks playing=false and invokes onEnd once
    endCount = 0;
    ctx.decodeHook = () => Promise.resolve(makeAudioBuffer("ext-once", 90));
    const pExt = audio.playUrl("/audio/learned/once.mp3");
    await flushMicrotasks();
    FakeWorker.instances[0].emitMessage(makeMusicMap(126, 90));
    await pExt;

    const s2 = ctx.sources[1];
    assert.equal(s2.loop, false, "Default playUrl() must not loop");
    assert.equal(audio.playing, true);
    const s2OnEnded = s2.onended;
    assert.equal(typeof s2OnEnded, "function", "Default playUrl() must attach source.onended");

    s2.emitEnded();
    assert.equal(audio.playing, false);
    assert.equal(endCount, 1);
    s2.emitEnded();
    s2OnEnded?.();
    assert.equal(endCount, 1);

    // Explicit playUrl(url, true) still loops
    endCount = 0;
    const pLoop = audio.playUrl("/audio/learned/loop.mp3", true);
    await flushMicrotasks();
    FakeWorker.instances[1].emitMessage(makeMusicMap(128, 90));
    await pLoop;

    const sLoop = ctx.sources[2];
    assert.equal(sLoop.loop, true, "Explicit playUrl(url, true) must loop");
    assert.equal(audio.playing, true);

    // Stale ended after switch must not end next song
    endCount = 0;
    ctx.decodeHook = () => Promise.resolve(makeAudioBuffer("neon-switch", 120));
    await audio.start("neon");
    const sSwitchOld = ctx.sources[3];
    const staleSwitchOnEnded = sSwitchOld.onended;
    await audio.playTrack("neon");
    const sSwitchNew = ctx.sources[4];
    assert.equal(audio.playing, true);
    assert.equal(sSwitchNew.active, true);

    sSwitchOld.emitEnded();
    staleSwitchOnEnded?.();
    assert.equal(audio.playing, true, "Stale ended after switch must not end next song");
    assert.equal(sSwitchNew.active, true);
    assert.equal(endCount, 0, "Stale ended after switch must not invoke onEnd");

    // Stale ended after stop() must not invoke onEnd or end a subsequent song
    const staleStopOld = sSwitchNew;
    const staleStopOnEnded = staleStopOld.onended;
    audio.stop(1);
    assert.equal(audio.playing, false);

    staleStopOld.emitEnded();
    staleStopOnEnded?.();
    assert.equal(endCount, 0, "Stale ended after stop() must not invoke onEnd");

    await audio.start("neon");
    const sAfterStop = ctx.sources[5];
    assert.equal(audio.playing, true);
    staleStopOld.emitEnded();
    staleStopOnEnded?.();
    assert.equal(audio.playing, true, "Stale ended from stopped song must not end next song");
    assert.equal(sAfterStop.active, true);
    assert.equal(endCount, 0);

    // Legitimate end of the new song still invokes onEnd once
    sAfterStop.emitEnded();
    assert.equal(audio.playing, false);
    assert.equal(endCount, 1);

    audio.dispose();
    assert.equal(h.clock.timeouts.size, 0);
    assert.equal(h.clock.intervals.size, 0);
  });
}

async function main() {
  await testRapidPlayStopDuringFetchAndDecode();
  await testRapidStopDuringFadeAndBeatTimerCleanup();
  await testSameTrackOutOfOrderDecode();
  await testExternalToRegularTransition();
  await testExternalCancelledByRegularTrack();
  await testRegularLateDecodeIgnoredAfterExternal();
  await testExternalToExternalAndCancelledPredicate();
  await testDisposeCleanupAndPostDisposeNoop();
  await testWorkerProtocolTimeoutErrorAndMixPreservation();
  await testPlaybackEndLoopingAndStaleEnded();
  console.log("AudioSwitch: 10 transition, stale-async, worker-cancel, dispose, and onEnd scenarios passed");
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
