import assert from "node:assert/strict";
import { test } from "node:test";
import { startDanceSession } from "../src/dance/startDanceSession";

const url = "https://motion.invalid";
const startWithMotion = ["prepare", "stage", "request", "warmup", "connectWithMemory"];
const cases: {
  name: string;
  watch: boolean;
  motionUrl?: string;
  expected: string[];
  rejectPost?: boolean;
  connectError?: string;
}[] = [
  {
    name: "WATCH VOID / VEIL", watch: true, motionUrl: url,
    expected: ["prepare", "stage", "cinema:true", "play:neon"],
  },
  {
    name: "START SESSION with motion", watch: false, motionUrl: url,
    expected: startWithMotion,
  },
  {
    name: "START SESSION without motion", watch: false,
    expected: ["prepare", "stage", "warmup", "connectWithMemory"],
  },
  {
    name: "START SESSION continues after a motion POST rejects", watch: false, motionUrl: url,
    expected: startWithMotion, rejectPost: true,
  },
  {
    name: "START SESSION reports a connection rejection once", watch: false, motionUrl: url,
    expected: startWithMotion, connectError: "memory connection failed",
  },
];

for (const { name, watch, motionUrl, expected, rejectPost, connectError } of cases) {
  test(name, async (t) => {
    const signal = new AbortController().signal;
    const timeout = t.mock.method(AbortSignal, "timeout", () => signal);
    const started = { current: false };
    const calls: string[] = [];
    const requests: { target: string; init: RequestInit }[] = [];
    const errors: string[] = [];
    const start = (watchOnly: boolean) => startDanceSession(started, watchOnly, {
      prepare: () => calls.push("prepare"),
      startStage: () => calls.push("stage"),
      setCinema: (enabled) => calls.push("cinema:" + enabled),
      playTrack: (id) => calls.push("play:" + id),
      motionUrl,
      async request(target, init) {
        calls.push("request");
        requests.push({ target, init });
        if (rejectPost) throw new Error("motion POST failed");
      },
      warmup: () => calls.push("warmup"),
      async connectWithMemory() {
        calls.push("connectWithMemory");
        if (connectError !== undefined) throw new Error(connectError);
      },
      onError: (message) => errors.push(message),
    });

    start(watch);
    assert.deepEqual(calls, expected);
    start(watch);
    start(!watch);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(calls, expected, "duplicate and cross-mode starts must be ignored");
    assert.deepEqual(errors, connectError === undefined ? [] : [connectError]);

    const expectsPost = !watch && motionUrl !== undefined;
    assert.equal(requests.length, expectsPost ? 1 : 0);
    assert.equal(timeout.mock.callCount(), expectsPost ? 1 : 0);
    if (expectsPost) {
      const [{ target, init }] = requests;
      assert.equal(target, url);
      assert.equal(init.method, "POST");
      assert.deepEqual(init.headers, { "Content-Type": "application/json" });
      assert.equal(init.body, JSON.stringify({ text: "a person standing", seconds: 2 }));
      assert.deepEqual(timeout.mock.calls[0].arguments, [240_000]);
      assert.strictEqual(init.signal, signal);
    }
  });
}
