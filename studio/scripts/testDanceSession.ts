import assert from "node:assert/strict";
import { test } from "node:test";
import { startDanceSession } from "../src/dance/startDanceSession";

const url = "https://motion.invalid";
for (const { name, watch, motionUrl, expected } of [
  { name: "WATCH VOID / VEIL", watch: true, motionUrl: url,
    expected: ["prepare", "stage", "cinema:true", "play:neon"] },
  { name: "START SESSION with motion", watch: false, motionUrl: url,
    expected: ["prepare", "stage", "POST " + url, "warmup", "connectWithMemory"] },
  { name: "START SESSION without motion", watch: false, motionUrl: undefined,
    expected: ["prepare", "stage", "warmup", "connectWithMemory"] },
]) {
  test(name, () => {
    const started = { current: false };
    const calls: string[] = [];
    const start = (watchOnly: boolean) => startDanceSession(started, watchOnly, {
      prepare: () => calls.push("prepare"),
      startStage: () => calls.push("stage"),
      setCinema: (enabled) => calls.push("cinema:" + enabled),
      playTrack: (id) => calls.push("play:" + id),
      motionUrl,
      async request(target, init) {
        calls.push(init.method + " " + target);
      },
      warmup: () => calls.push("warmup"),
      async connectWithMemory() {
        calls.push("connectWithMemory");
      },
      onError: (message) => calls.push("error:" + message),
    });

    start(watch);
    assert.deepEqual(calls, expected);
    start(watch);
    start(!watch);
    assert.deepEqual(calls, expected, "duplicate and cross-mode starts must be ignored");
  });
}
