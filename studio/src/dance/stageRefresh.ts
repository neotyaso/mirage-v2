import type { ShowState } from "./show";

export const SHOW_POLL_INTERVAL_MS = 350;

export function shouldPollShowState(started: boolean, cinema: boolean): boolean {
  return started && !cinema;
}

/**
 * Compare only the ShowState fields rendered in DanceStage / StageControls or
 * consumed by React effects (mode, playing, HUD text). Unrendered beat/bar/trackId
 * ticks do not trigger React re-renders.
 */
export function isSameRenderedShowState(prev: ShowState, next: ShowState): boolean {
  return (
    prev.mode === next.mode &&
    prev.trackName === next.trackName &&
    prev.autoShot === next.autoShot &&
    prev.autoPart === next.autoPart &&
    prev.playing === next.playing &&
    prev.section === next.section &&
    prev.bpm === next.bpm &&
    prev.style === next.style &&
    Math.round(prev.energy * 100) === Math.round(next.energy * 100)
  );
}

export function mergePolledShowState(prev: ShowState, next: ShowState): ShowState {
  return isSameRenderedShowState(prev, next) ? prev : { ...prev, ...next };
}

export interface StageControlsLikeProps {
  stageLabel: string;
  controls: {
    gemini: { state: string; voice: string; log: { length: number } };
    toggleTalk: unknown;
    talkConnecting: boolean;
    micOn: boolean;
    handleVoiceSelect: unknown;
    head3dgsOn: boolean;
    toggleHead: unknown;
    toggleMusic: unknown;
    head3dgsStatus: string;
    memoryVersion: number;
    playedSongsCount: number;
    memoryCompiling: boolean;
    lastMemoryNote: string | null;
    compileSessionMemory: unknown;
    generating: boolean;
    generateWalk: unknown;
    show: { playing: boolean };
    camFixed: boolean;
    setCamFixed: unknown;
    setCinema: unknown;
    toggleMute: unknown;
    muted: boolean;
  };
  vision: {
    visionOn: boolean;
    setVisionOn: unknown;
    visionStatus: string;
  };
}

export function areStageControlsPropsEqual(
  prev: StageControlsLikeProps,
  next: StageControlsLikeProps,
): boolean {
  const pc = prev.controls;
  const nc = next.controls;
  const pv = prev.vision;
  const nv = next.vision;
  return (
    prev.stageLabel === next.stageLabel &&
    pc.gemini.state === nc.gemini.state &&
    pc.gemini.voice === nc.gemini.voice &&
    (pc.gemini.log.length >= 2) === (nc.gemini.log.length >= 2) &&
    pc.talkConnecting === nc.talkConnecting &&
    pc.micOn === nc.micOn &&
    pc.head3dgsOn === nc.head3dgsOn &&
    pc.head3dgsStatus === nc.head3dgsStatus &&
    pc.memoryVersion === nc.memoryVersion &&
    pc.playedSongsCount === nc.playedSongsCount &&
    pc.memoryCompiling === nc.memoryCompiling &&
    pc.lastMemoryNote === nc.lastMemoryNote &&
    pc.generating === nc.generating &&
    pc.show.playing === nc.show.playing &&
    pc.camFixed === nc.camFixed &&
    pc.muted === nc.muted &&
    pc.toggleTalk === nc.toggleTalk &&
    pc.handleVoiceSelect === nc.handleVoiceSelect &&
    pc.toggleHead === nc.toggleHead &&
    pc.toggleMusic === nc.toggleMusic &&
    pc.compileSessionMemory === nc.compileSessionMemory &&
    pc.generateWalk === nc.generateWalk &&
    pc.setCamFixed === nc.setCamFixed &&
    pc.setCinema === nc.setCinema &&
    pc.toggleMute === nc.toggleMute &&
    pv.visionOn === nv.visionOn &&
    pv.visionStatus === nv.visionStatus &&
    pv.setVisionOn === nv.setVisionOn
  );
}

export interface VisionMonitorLikeProps {
  vision: {
    visionHudRef: unknown;
    visionPreviewOpen: boolean;
    visionDragging: boolean;
    visionPos: { x: number; y: number } | null;
    startVisionDrag: unknown;
    visionStatus: string;
    error: string | null;
    videoRef: unknown;
    setVisionPreviewOpen: unknown;
  };
}

export function areVisionMonitorPropsEqual(
  prev: VisionMonitorLikeProps,
  next: VisionMonitorLikeProps,
): boolean {
  const pv = prev.vision;
  const nv = next.vision;
  return (
    pv.visionHudRef === nv.visionHudRef &&
    pv.visionPreviewOpen === nv.visionPreviewOpen &&
    pv.visionDragging === nv.visionDragging &&
    pv.visionPos?.x === nv.visionPos?.x &&
    pv.visionPos?.y === nv.visionPos?.y &&
    pv.startVisionDrag === nv.startVisionDrag &&
    pv.visionStatus === nv.visionStatus &&
    pv.error === nv.error &&
    pv.videoRef === nv.videoRef &&
    pv.setVisionPreviewOpen === nv.setVisionPreviewOpen
  );
}

export interface MotionRequestLikeProps {
  request: {
    sendMotion: unknown;
    learnedSource: { title: string; url: string } | null;
    lastMotion: string;
    setPromptMode: unknown;
    generating: boolean;
    promptMode: string;
    motionPrompt: string;
    setMotionPrompt: unknown;
    motionSeconds: number;
    setMotionSeconds: unknown;
    triggerSingleGpuWarmup: unknown;
  };
}

export function areMotionRequestPropsEqual(
  prev: MotionRequestLikeProps,
  next: MotionRequestLikeProps,
): boolean {
  const pr = prev.request;
  const nr = next.request;
  return (
    pr.sendMotion === nr.sendMotion &&
    pr.learnedSource?.title === nr.learnedSource?.title &&
    pr.learnedSource?.url === nr.learnedSource?.url &&
    pr.lastMotion === nr.lastMotion &&
    pr.setPromptMode === nr.setPromptMode &&
    pr.generating === nr.generating &&
    pr.promptMode === nr.promptMode &&
    pr.motionPrompt === nr.motionPrompt &&
    pr.setMotionPrompt === nr.setMotionPrompt &&
    pr.motionSeconds === nr.motionSeconds &&
    pr.setMotionSeconds === nr.setMotionSeconds &&
    pr.triggerSingleGpuWarmup === nr.triggerSingleGpuWarmup
  );
}
