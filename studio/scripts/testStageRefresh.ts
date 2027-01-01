// Run from studio with node --import tsx scripts/testStageRefresh.ts
import assert from "node:assert/strict";
import { TRACKS, sectionAtBar, type ShowState } from "../src/dance/show";
import {
  SHOW_POLL_INTERVAL_MS,
  areMotionRequestPropsEqual,
  areStageControlsPropsEqual,
  areVisionMonitorPropsEqual,
  isSameRenderedShowState,
  mergePolledShowState,
  shouldPollShowState,
  type MotionRequestLikeProps,
  type StageControlsLikeProps,
  type VisionMonitorLikeProps,
} from "../src/dance/stageRefresh";
import { MotionRequest, StageControls, VisionMonitor } from "../src/dance/StageControls";

const REACT_MEMO_TYPE = Symbol.for("react.memo");

function stateAtNeon(sec: number): ShowState {
  const track = TRACKS.neon;
  const beatTotal = Math.max(0, Math.floor((sec - track.firstBeat) * (track.bpm / 60)));
  const bar = Math.floor(beatTotal / 4);
  const beat = beatTotal % 4;
  const section = sectionAtBar(track, bar);
  return {
    mode: "dance",
    trackId: "neon",
    trackName: track.name,
    bpm: track.bpm,
    playing: true,
    bar,
    beat,
    section: section.id,
    style: section.style,
    energy: section.energy,
  };
}

// Baseline (before) comparator from commit 5fe20bd useDanceSession.ts:259-270
function legacyIsSameShowState(prev: ShowState, state: ShowState): boolean {
  return (
    prev.mode === state.mode &&
    prev.trackId === state.trackId &&
    prev.trackName === state.trackName &&
    prev.autoShot === state.autoShot &&
    prev.autoPart === state.autoPart &&
    prev.playing === state.playing &&
    prev.bar === state.bar &&
    prev.beat === state.beat &&
    prev.section === state.section &&
    prev.bpm === state.bpm &&
    prev.style === state.style &&
    prev.energy === state.energy
  );
}

const initialShow: ShowState = {
  mode: "idle",
  trackId: "neon",
  trackName: TRACKS.neon.name,
  bpm: TRACKS.neon.bpm,
  playing: false,
  bar: 0,
  beat: 0,
  section: "intro",
  style: "hype",
  energy: 0.7,
};

const noopA = () => {};
const noopB = () => {};
const noopC = () => {};
const noopD = () => {};
const noopE = () => {};
const noopF = () => {};
const noopG = () => {};
const noopH = () => {};
const noopI = () => {};
const noopJ = () => {};
const noopK = () => {};
const noopL = () => {};

function makeControlsProps(
  show: ShowState,
  overrides?: Partial<StageControlsLikeProps["controls"]>,
): StageControlsLikeProps {
  return {
    stageLabel: "VEIL　/　02",
    controls: {
      gemini: { state: "idle", voice: "ja-jp-podcaster-2", log: [] },
      toggleTalk: noopA,
      talkConnecting: false,
      micOn: false,
      handleVoiceSelect: noopB,
      head3dgsOn: true,
      toggleHead: noopC,
      toggleMusic: noopD,
      head3dgsStatus: "ready",
      memoryVersion: 0,
      playedSongsCount: 0,
      memoryCompiling: false,
      lastMemoryNote: null,
      compileSessionMemory: noopE,
      generating: false,
      generateWalk: noopF,
      show,
      camFixed: false,
      setCamFixed: noopG,
      setCinema: noopH,
      toggleMute: noopI,
      muted: false,
      ...overrides,
    },
    vision: {
      visionOn: false,
      setVisionOn: noopJ,
      visionStatus: "off",
    },
  };
}

// 1. Verify polling timing constant and cinema gating
assert.equal(SHOW_POLL_INTERVAL_MS, 350);
assert.equal(shouldPollShowState(false, false), false);
assert.equal(shouldPollShowState(false, true), false);
assert.equal(shouldPollShowState(true, true), false, "Hidden cinema HUD must pause 350ms polling");
assert.equal(shouldPollShowState(true, false), true, "Visible HUD must keep 350ms polling");

// 2. Repeatable 60-second Before vs After measurement on TRACKS.neon (120 BPM, 350ms interval)
{
  let beforeVisiblePolls = 0;
  let beforeVisibleUpdates = 0;
  let beforeCinemaPolls = 0;
  let beforeCinemaUpdates = 0;
  let beforePrev = initialShow;

  let afterVisiblePolls = 0;
  let afterVisibleUpdates = 0;
  let afterStageControlsRenders = 0;
  let afterMotionRequestRenders = 0;
  let afterCinemaPolls = 0;
  let afterCinemaUpdates = 0;
  let afterPrev = initialShow;
  let lastControlsProps = makeControlsProps(initialShow);
  const baseRequest: MotionRequestLikeProps = {
    request: {
      sendMotion: noopA,
      learnedSource: null,
      lastMotion: "",
      setPromptMode: noopB,
      generating: false,
      promptMode: "dance",
      motionPrompt: "",
      setMotionPrompt: noopC,
      motionSeconds: 5,
      setMotionSeconds: noopD,
      triggerSingleGpuWarmup: noopE,
    },
  };

  for (let ms = SHOW_POLL_INTERVAL_MS; ms <= 60_000; ms += SHOW_POLL_INTERVAL_MS) {
    const live = stateAtNeon(ms / 1000);

    // BEFORE: polling runs identically in both visible and hidden cinema modes
    beforeVisiblePolls++;
    beforeCinemaPolls++;
    if (!legacyIsSameShowState(beforePrev, live)) {
      beforeVisibleUpdates++;
      beforeCinemaUpdates++;
      beforePrev = { ...beforePrev, ...live };
    }

    // AFTER (visible HUD: started=true, cinema=false)
    if (shouldPollShowState(true, false)) {
      afterVisiblePolls++;
      const merged = mergePolledShowState(afterPrev, live);
      if (merged !== afterPrev) {
        afterVisibleUpdates++;
        afterPrev = merged;
        const nextControlsProps = makeControlsProps(merged);
        if (!areStageControlsPropsEqual(lastControlsProps, nextControlsProps)) {
          afterStageControlsRenders++;
        }
        lastControlsProps = nextControlsProps;
        const nextRequestProps: MotionRequestLikeProps = { request: { ...baseRequest.request } };
        if (!areMotionRequestPropsEqual(baseRequest, nextRequestProps)) {
          afterMotionRequestRenders++;
        }
      }
    }

    // AFTER (hidden cinema HUD: started=true, cinema=true)
    if (shouldPollShowState(true, true)) {
      afterCinemaPolls++;
      afterCinemaUpdates++;
    }
  }

  assert.equal(beforeVisiblePolls, 171);
  assert.equal(beforeVisibleUpdates, 118, "Before: beat/bar churn caused 118 updates in 60s");
  assert.equal(beforeCinemaPolls, 171);
  assert.equal(beforeCinemaUpdates, 118, "Before: hidden cinema HUD still polled and updated 118 times");

  assert.equal(afterVisiblePolls, 171);
  assert.equal(afterVisibleUpdates, 4, "After: visible HUD updates only on actual HUD state changes");
  assert.equal(afterStageControlsRenders, 1, "After: StageControls re-renders only when playing flips false -> true");
  assert.equal(afterMotionRequestRenders, 0, "After: MotionRequest never re-renders from show polling");
  assert.equal(afterCinemaPolls, 0, "After: hidden cinema HUD performs zero 350ms polls");
  assert.equal(afterCinemaUpdates, 0, "After: hidden cinema HUD performs zero polling updates");

  console.log(
    `Stage refresh 60s@350ms: visible updates ${beforeVisibleUpdates} -> ${afterVisibleUpdates} ` +
      `(StageControls ${beforeVisibleUpdates} -> ${afterStageControlsRenders}, MotionRequest ${beforeVisibleUpdates} -> ${afterMotionRequestRenders}), ` +
      `cinema hidden polls ${beforeCinemaPolls} -> ${afterCinemaPolls} / updates ${beforeCinemaUpdates} -> ${afterCinemaUpdates}`,
  );
}

// 3. Cinema reveal immediate sync prevents stale HUD state (no 350ms stale window)
{
  let uiShow = initialShow;
  // Stage advances while cinema is active (polling paused).
  // onMode still keeps mode updated immediately in useDanceSession:
  uiShow = { ...uiShow, mode: "dance" };
  const liveAtReveal: ShowState = {
    mode: "dance",
    trackId: "neon",
    trackName: "LEARNED SONG",
    autoPart: "CHORUS",
    autoShot: "portrait",
    bpm: 132,
    playing: true,
    bar: 20,
    beat: 3,
    section: "drop",
    style: "cool",
    energy: 0.88,
  };
  // On cinema -> false, useEffect runs syncShow() immediately before interval fires:
  assert.equal(shouldPollShowState(true, false), true);
  uiShow = mergePolledShowState(uiShow, liveAtReveal);
  assert.equal(uiShow.playing, true);
  assert.equal(uiShow.trackName, "LEARNED SONG");
  assert.equal(uiShow.autoPart, "CHORUS");
  assert.equal(uiShow.autoShot, "portrait");
  assert.equal(uiShow.bpm, 132);
  assert.equal(uiShow.section, "drop");
  assert.equal(uiShow.style, "cool");
  assert.equal(Math.round(uiShow.energy * 100), 88);
}

// 4. Exhaustive field sensitivity of isSameRenderedShowState / mergePolledShowState
{
  const base: ShowState = {
    mode: "dance",
    trackId: "neon",
    trackName: "DANCE ELECTRO",
    autoShot: "front",
    autoPart: "VERSE",
    bpm: 120,
    playing: true,
    bar: 4,
    beat: 1,
    section: "drop",
    style: "hype",
    energy: 0.701,
  };

  // Unrendered fields must keep identical reference
  const sameRef = mergePolledShowState(base, {
    ...base,
    bar: 99,
    beat: 3,
    energy: 0.704, // rounds to 70, identical to 0.701
  });
  assert.equal(sameRef, base);
  assert.equal(isSameRenderedShowState(base, { ...base, bar: 12, beat: 2 }), true);

  // Every rendered / effect-consumed field change must produce a new state object
  const deltas: Array<[string, Partial<ShowState>]> = [
    ["mode", { mode: "talk" }],
    ["trackName", { trackName: "ANOTHER TRACK" }],
    ["autoShot", { autoShot: "portrait" }],
    ["autoPart", { autoPart: "CHORUS" }],
    ["playing", { playing: false }],
    ["section", { section: "break" }],
    ["bpm", { bpm: 128 }],
    ["style", { style: "cool" }],
    ["energy(rounded)", { energy: 0.706 }], // rounds to 71
  ];
  for (const [field, patch] of deltas) {
    const next = mergePolledShowState(base, { ...base, ...patch });
    assert.notEqual(next, base, `Changing rendered field ${field} must trigger update`);
  }
}

// 5. Memo comparator correctness & stale-closure protection
{
  const baseShow = stateAtNeon(20);
  const prev = makeControlsProps(baseShow);

  // Changing show fields other than playing must NOT re-render StageControls
  const nextSame = makeControlsProps({
    ...baseShow,
    mode: "talk",
    section: "break",
    style: "cute",
    energy: 0.25,
    bpm: 140,
    autoShot: "portrait",
    autoPart: "CHORUS",
    bar: 30,
    beat: 2,
  });
  assert.equal(areStageControlsPropsEqual(prev, nextSame), true);

  // gemini.log 0 -> 1 keeps hasTranscript=false (no re-render), 1 -> 2 flips true (re-render), 2 -> 3 stays true (no re-render)
  assert.equal(
    areStageControlsPropsEqual(
      prev,
      makeControlsProps(baseShow, { gemini: { state: "idle", voice: "ja-jp-podcaster-2", log: { length: 1 } } }),
    ),
    true,
  );
  const twoLogs = makeControlsProps(baseShow, {
    gemini: { state: "idle", voice: "ja-jp-podcaster-2", log: { length: 2 } },
  });
  assert.equal(areStageControlsPropsEqual(prev, twoLogs), false);
  const threeLogs = makeControlsProps(baseShow, {
    gemini: { state: "idle", voice: "ja-jp-podcaster-2", log: { length: 3 } },
  });
  assert.equal(areStageControlsPropsEqual(twoLogs, threeLogs), true);

  // Any callback identity change must re-render to prevent stale closures
  assert.equal(areStageControlsPropsEqual(prev, makeControlsProps(baseShow, { toggleTalk: noopK })), false);
  assert.equal(areStageControlsPropsEqual(prev, makeControlsProps(baseShow, { toggleMusic: noopK })), false);
  assert.equal(areStageControlsPropsEqual(prev, makeControlsProps(baseShow, { show: { playing: false } })), false);

  // VisionMonitor comparator
  const refObj = { current: null };
  const videoRefObj = { current: null };
  const vPrev: VisionMonitorLikeProps = {
    vision: {
      visionHudRef: refObj,
      visionPreviewOpen: true,
      visionDragging: false,
      visionPos: { x: 10, y: 20 },
      startVisionDrag: noopK,
      visionStatus: "streaming",
      error: null,
      videoRef: videoRefObj,
      setVisionPreviewOpen: noopL,
    },
  };
  assert.equal(areVisionMonitorPropsEqual(vPrev, { vision: { ...vPrev.vision, visionPos: { x: 10, y: 20 } } }), true);
  assert.equal(areVisionMonitorPropsEqual(vPrev, { vision: { ...vPrev.vision, visionPos: { x: 12, y: 20 } } }), false);
  assert.equal(areVisionMonitorPropsEqual(vPrev, { vision: { ...vPrev.vision, startVisionDrag: noopA } }), false);

  // MotionRequest comparator
  const rPrev: MotionRequestLikeProps = {
    request: {
      sendMotion: noopA,
      learnedSource: { title: "Song", url: "https://example.com" },
      lastMotion: "wave",
      setPromptMode: noopB,
      generating: false,
      promptMode: "dance",
      motionPrompt: "hello",
      setMotionPrompt: noopC,
      motionSeconds: 5,
      setMotionSeconds: noopD,
      triggerSingleGpuWarmup: noopE,
    },
  };
  assert.equal(
    areMotionRequestPropsEqual(rPrev, {
      request: { ...rPrev.request, learnedSource: { title: "Song", url: "https://example.com" } },
    }),
    true,
  );
  assert.equal(areMotionRequestPropsEqual(rPrev, { request: { ...rPrev.request, motionPrompt: "hello!" } }), false);
  assert.equal(areMotionRequestPropsEqual(rPrev, { request: { ...rPrev.request, sendMotion: noopK } }), false);
}

// 6. Verify StageControls / VisionMonitor / MotionRequest exports are memoized with comparators
for (const [name, comp] of [
  ["StageControls", StageControls],
  ["VisionMonitor", VisionMonitor],
  ["MotionRequest", MotionRequest],
] as const) {
  const memoObj = comp as unknown as { $$typeof?: symbol; compare?: unknown };
  assert.equal(memoObj.$$typeof, REACT_MEMO_TYPE, `${name} must be wrapped in React.memo`);
  assert.equal(typeof memoObj.compare, "function", `${name} must use custom prop comparator`);
}

console.log(
  "Stage UI refresh: 350ms polling gating, rendered-field diffing, cinema reveal sync and memo comparators passed",
);
