import { learnDance, type LearnedStream } from "./learnDance";
import { createLearnedLifetime, getRootXZMeans } from "./learnedLifetime";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { createMotionProbe } from "./motionMap";
import { createAutoDirector } from "./autoDirection";
import { directionAt } from "./direction";
import { createVeilArtist } from "./veilArtist";
import { DanceAudio } from "./audio";
import { createStageCamera, updateStageCamera } from "./camera";
import { createStageScene } from "./stageScene";
import { createVeilContact, jumpLift } from "./veilContact";
import { dressForVeil } from "./veilCostume";
import { createVeilOpening, VEIL_POSE_HOLD } from "./veilOpening";
import { createVeilResolution } from "./veilResolution";
import type { useFaceDetection } from "../hooks/useFaceDetection";
import { mergeDanceCue, type DanceCue, type DanceMove, type DanceStyle } from "./dance";
import { MICHELLE, ROBOT, clipForStyle as mixamoClipForStyle, loadMixamoRig, timeScaleForClip, type RootMotion } from "./mixamo";
import { createMirageExpressionController, type MirageExpressionController } from "./expression";
import { toGeneratedClip, type RetargetRest } from "./generated";
import { takeRootMotion, toClip, type MotionData } from "./motion-clips";
import { loadVrmRig, type VrmRig } from "./vrm";
import { createHybrid3dgsHead, type Hybrid3dgsHeadController } from "./hybrid3dgsHead";
import {
  MARKS,
  TRACKS,
  sectionAtBar,
  type MarkId,
  type ShowMode,
  type ShowState,
  type Track,
  type TrackId,
} from "./show";
const PLATFORM_TOP = 0.14;
/** 生成モーションで移動できる半径 */
const STAGE_LIMIT = 1.7;

// Mixamo から焼いた style ごとのクリップ（scripts/glb2motion.mjs）
const STYLE_MOTION: Record<DanceStyle, string> = {
  hype: "robot_hip_hop_dance",
  cool: "twist_dance",
  cute: "macarena_dance",
  chill: "house_dancing",
};
const styleMotion = (style: DanceStyle): string => STYLE_MOTION[style] ?? "dance";
// Mixamo 経路（?avatar=mixamo）では元のクリップ名を使う
const clipForStyle = (style: DanceStyle, mixamo: boolean): string =>
  mixamo ? mixamoClipForStyle(style) : styleMotion(style);

export type StageApi = {
  start: () => void;
  setClip: (clip: string, bpm: number) => void;
  setMuted: (muted: boolean) => void;
  setDucked: (ducked: boolean) => void;
  setHead3dgs: (enabled: boolean) => void;
  stopMusic: (fadeBars?: number) => void;
  playTrack: (trackId: TrackId) => void;
  walkTo: (mark: MarkId) => void;
  talk: () => void;
  dance: (input: { bpm?: number; energy?: number; style?: DanceStyle; moves?: DanceMove[]; clip?: string }) => void;
  gesture: (intent: string) => void;
  generateMotion: (prompt: string, seconds?: number) => Promise<void>;
  learnDance: (query: string, seconds?: number) => Promise<void>;
  getState: () => ShowState;
};

type StageBindings = {
  apiRef: React.RefObject<StageApi | null>;
  faceRef: React.RefObject<ReturnType<typeof useFaceDetection>>;
  geminiOutLevelRef: React.RefObject<number>;
  camFixedRef: React.RefObject<boolean>;
  head3dgsOnRef: React.RefObject<boolean>;
  onMode: (mode: ShowMode) => void;
  setClipLabel: (label: string) => void;
  setLearnedSource: (source: { title: string; url: string }) => void;
  setHead3dgsOn: (on: boolean) => void;
  setHead3dgsStatus: (state: "loading" | "ready" | "error") => void;
};

// Own the animation loop and stage API for one mounted canvas.
export function mountStage(host: HTMLDivElement, bindings: StageBindings) {
  const { apiRef, faceRef, geminiOutLevelRef, camFixedRef, head3dgsOnRef,
    onMode, setClipLabel, setLearnedSource, setHead3dgsOn, setHead3dgsStatus } = bindings;
  const { isVeil, portrait, scene, camera, renderer, composer, loadSpark, contactShadow, updateLights, disposeScene } =
    createStageScene(host, PLATFORM_TOP);
  const audio = new DanceAudio();
  const autoDirector = createAutoDirector();
  let probe: ReturnType<typeof createMotionProbe>;
  let pulse = 0;
  audio.onBeat = () => {
    pulse = 1;
  };

  const robotRoot = new THREE.Group();
  robotRoot.position.y = PLATFORM_TOP;
  scene.add(robotRoot);

  let mixer: THREE.AnimationMixer | null = null;
  let vrmRig: VrmRig | null = null;
  let mirageExpr: MirageExpressionController | null = null;
  let mixamoRetarget: RetargetRest | null = null;
  let mixamoToClip:
    | ((name: string, motion: MotionData) => { clip: THREE.AnimationClip; root: RootMotion | null })
    | null = null;
  let mixamoHipsHeight = 0.95;
  let generatedSeq = 0;
  // 生成モーションの前後左右・上下移動。再生中は毎フレーム robotRoot へ反映する
  let generatedRoot: { root: RootMotion; startX: number; startZ: number; yaw: number; hipsHeight: number } | null = null;
  const actions = new Map<string, THREE.AnimationAction>();
  let current: THREE.AnimationAction | null = null;
  let generatedAction: THREE.AnimationAction | null = null;
  let generatedPlaying = false;
  let baseClip = "Idle";
  let desiredClip = "Idle";
  let mode: ShowMode = "idle";
  let danceCue: DanceCue = { style: "hype", energy: 0.7, moves: [] };
  let walkTarget: THREE.Vector3 | null = null;
  let autoDance = false;
  let justRestarted = false;
  let styleOverride: DanceStyle | null = null;
  let clipOverride: string | null = null;
  let learnedStream: LearnedStream | null = null;
  let learnedTrackToken: number | undefined;
  const learnedLifetime = createLearnedLifetime({
    actions,
    getMixer: () => mixer,
    getCurrent: () => current,
  });
  let sectionStartBar = -1;
  type PendingAction = { kind: "stop" | "play" | "dance"; run: () => void };
  let pendingAtBar: PendingAction | null = null;
  let disposed = false;
  let startedAt = -1;
  let baseRadius = 4.2;
  let stageX = 0;
  let stageY = 0;
  let stageZ = 0;
  let baseYaw = 0;

  const setMode = (next: ShowMode) => {
    if (mode === next) return;
    mode = next;
    onMode(next);
  };

  // クリップ1周が整数小節になる再生速度。ループの継ぎ目を小節頭に戻す土台。
  const syncSpeed = () => {
    if (!current) return;
    // 動画から学習したダンスは原曲 MP3 と等速（1.0）で同期させる
    if (current.getClip().name.startsWith("learned_")) {
      current.timeScale = 1;
      return;
    }
    current.timeScale = timeScaleForClip(current.getClip(), audio.bpm);
  };

  const fadeTo = (name: string, alignToBeat = false) => {
    const next = actions.get(name) ?? actions.get("Idle");
    if (!next) return;
    if (next === current) {
      next.play();
      return;
    }
    next.reset();
    if (alignToBeat) next.time = 0;
    next.enabled = true;
    next.setEffectiveWeight(1);
    next.setLoop(THREE.LoopRepeat, Infinity);
    next.clampWhenFinished = false;
    next.play();
    if (current) current.crossFadeTo(next, 0.28, false);
    else next.fadeIn(0.35);
    current = next;
    syncSpeed();
  };

  // 生成モーションは1回だけ再生し、次の小節頭でセクションのダンスへ戻す。
  const playGenerated = (motion: MotionData & { positions?: number[][][] }, label: string) => {
    if (!mixer || (!vrmRig && !mixamoRetarget)) {
      console.warn("stage is not ready for generated motion");
      setClipLabel("STAGE LOADING");
      return;
    }
    try {
      // shortcut: 生成のたびに clip が mixer に残る。連打で問題になったら finished で uncacheClip する。
      const clipName = `generated_${++generatedSeq}`;
      let clip: THREE.AnimationClip;
      if (vrmRig) {
        clip = toClip(clipName, motion, vrmRig.nodeName, vrmRig.hipsHeight, vrmRig.flip);
        takeRootMotion(clip, vrmRig.nodeName("hips") ?? "");
        generatedRoot = null;
      } else if (mixamoToClip && motion.tracks) {
        const out = mixamoToClip(clipName, motion);
        clip = out.clip;
        generatedRoot = out.root
          ? { root: out.root, startX: stageX, startZ: stageZ, yaw: baseYaw, hipsHeight: mixamoHipsHeight }
          : null;
      } else if (motion.positions) {
        clip = toGeneratedClip(clipName, motion.positions, mixamoRetarget!, 20);
        generatedRoot = null;
      } else {
        throw new Error("no motion data for this avatar");
      }
      const action = mixer.clipAction(clip);
      action.reset();
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = true;
      action.enabled = true;
      action.setEffectiveWeight(1);
      action.play();
      if (current) current.crossFadeTo(action, 0.2, false);
      else action.fadeIn(0.2);
      current = action;
      generatedAction = action;
      generatedPlaying = true;
      setClipLabel(label);
    } catch (error) {
      console.error("generated motion failed", error);
    }
  };

  // 小節ごとにセクションを引き、ダンスクリップを小節頭で切り替える。
  // MC の style 指定は、そのセクションの間だけ上書きとして使う。
  const applySection = (bar: number, override?: DanceStyle) => {
    if (audio.isExternal) return;
    const track: Track = TRACKS[audio.track];
    const section = audio.analysis?.bars[bar] ?? sectionAtBar(track, bar);
    if (section.startBar !== sectionStartBar) {
      sectionStartBar = section.startBar;
      styleOverride = null;
    }
    if (override) styleOverride = override;
    const style = styleOverride ?? section.style;
    danceCue = { ...danceCue, style, energy: section.energy };
    if (mode !== "dance" || walkTarget) return;
    const preferred = clipOverride ?? track.danceClip ?? null;
    const clip = preferred && actions.has(preferred) ? preferred : clipForStyle(style, mixamoRetarget !== null);
    baseClip = clip;
    desiredClip = clip;
    fadeTo(clip, true);
  };

  audio.onBar = () => {
    const bar = audio.getPhase().bar;
    const pending = pendingAtBar;
    pendingAtBar = null;
    pending?.run();
    if (justRestarted) {
      justRestarted = false;
      return;
    }
    if (autoDance && audio.playing && !walkTarget) {
      autoDance = false;
      setMode("dance");
    }
    // 生成モーションは最後まで再生し、終わった次の小節でダンスへ戻す。
    if (generatedPlaying) return;
    if (mode === "dance" && !walkTarget) applySection(bar);
  };

  audio.onEnd = () => {
    const pending = pendingAtBar;
    pendingAtBar = null;
    autoDance = false;
    justRestarted = false;
    styleOverride = null;
    clipOverride = null;
    sectionStartBar = -1;
    if (learnedStream && !generatedRoot) stageY = 0;
    learnedStream = null;
    pulse = 0;
    if (!walkTarget && mode !== "talk") {
      baseClip = "Idle";
      desiredClip = "Idle";
      if (!generatedPlaying) fadeTo("Idle");
      setMode("idle");
    }
    // Retire this track's motion data while a newly requested track can keep loading.
    if (learnedTrackToken !== undefined) learnedLifetime.abort(learnedTrackToken);
    learnedTrackToken = undefined;
    // A style change queued for the next bar belongs to the finished song.
    if (pending && pending.kind !== "dance") pending.run();
    justRestarted = false;
  };

  const smoothAngle = (value: number, target: number, dt: number, rate = 10) => {
    const delta = Math.atan2(Math.sin(target - value), Math.cos(target - value));
    return value + delta * (1 - Math.exp(-rate * dt));
  };

  const onGeneratedFinished = (event: { action: THREE.AnimationAction }) => {
    if (event.action !== generatedAction) return;
    generatedPlaying = false;
    generatedAction = null;
    generatedRoot = null; // 立ち位置は移動後の場所のまま
    stageY = 0;
    // clampWhenFinished のままだと最後のポーズで固まる。終わったら元のクリップへ戻す。
    if (mode === "dance" && !walkTarget) applySection(audio.getPhase().bar);
    else fadeTo(baseClip);
    const finishedClip = event.action.getClip();
    // クロスフェード（0.28秒）中に uncache するとウェイトが抜けてバインドポーズ（横向き）が混ざるため、完了後に解放する
    if (finishedClip.name.startsWith("generated_")) {
      window.setTimeout(() => {
        if (disposed) return;
        mixer?.uncacheAction(finishedClip);
        mixer?.uncacheClip(finishedClip);
      }, 450);
    }
    setClipLabel(mode === "dance" ? "DANCE" : mode === "walk" ? "WALK" : mode === "talk" ? "TALK" : "IDLE");
  };

  // 既定は MIRAGE オリジナル (mirage_final.glb) / ?avatar=michelle / ?avatar=robot / ?avatar=vrm
  const calm = new THREE.Vector3();
  let artist: ReturnType<typeof createVeilArtist>;
  let hybridHead: Hybrid3dgsHeadController | null = null;
  let alignBoots: ReturnType<typeof createVeilContact> = null;
  let opening: ReturnType<typeof createVeilOpening> | null = null;
  const stageQuery = new URLSearchParams(window.location.search);
  const avatar = stageQuery.get("avatar") ?? "mixamo";
  if (avatar !== "vrm") {
    const charDef = avatar === "robot" ? ROBOT : avatar === "michelle" ? MICHELLE : undefined;
    loadMixamoRig(new GLTFLoader(), charDef)
      .then((rig) => {
        if (disposed) return;
        robotRoot.add(rig.model);
        mirageExpr = createMirageExpressionController(rig.model);
        if (!charDef) {
          probe = createMotionProbe(rig.model);
          const fabric = Array.from({ length: 3 }, () => new THREE.Vector3());
          if (portrait) dressForVeil(rig.model, fabric);
          artist = createVeilArtist(rig.model, fabric);
          if (portrait && (startedAt < 0 || performance.now() / 1000 - startedAt < VEIL_POSE_HOLD)) {
            opening = createVeilOpening(rig);
          }
          alignBoots = createVeilContact(rig.model, robotRoot, PLATFORM_TOP, portrait ? scene : undefined);
          const headParam = new URLSearchParams(window.location.search).get("head3dgs");
          const initOn = headParam !== "0" && head3dgsOnRef.current;
          setHead3dgsOn(initOn);
          hybridHead = createHybrid3dgsHead({
            renderer,
            loadSpark,
            scene,
            model: rig.model,
            initialEnabled: initOn,
            neckOverlap: isVeil ? .012 : 0,
            keepCollar: isVeil,
            portrait,
            tint: isVeil && !portrait ? new THREE.Color(1.04, .94, .86) : undefined,
            onStatusChange: (s) => setHead3dgsStatus(s),
          });
        }
        mixer = rig.mixer;
        mixamoRetarget = rig.retarget;
        mixamoToClip = rig.toMotionClip;
        mixamoHipsHeight = rig.hipsHeight;
        mixer.addEventListener("finished", onGeneratedFinished);
        for (const [name, action] of rig.actions) actions.set(name, action);
        fadeTo(desiredClip);
      })
      .catch((error) => console.error("Mixamo load failed", error));
  } else {
    // 先生の実装と同じ経路: VRM + /motions/*.json（正規化ボーンの回転トラック）。
    loadVrmRig()
      .then((rig) => {
        if (disposed) return;
        robotRoot.add(rig.model);
        mirageExpr = createMirageExpressionController(rig.model);
        mixer = rig.mixer;
        vrmRig = rig;
        mixer.addEventListener("finished", onGeneratedFinished);
        for (const [name, action] of rig.actions) actions.set(name, action);
        const idle = rig.actions.get("idle");
        const walking = rig.actions.get("walking");
        const talking = rig.actions.get("talking1");
        if (idle) actions.set("Idle", idle);
        if (walking) actions.set("Walking", walking);
        if (talking) actions.set("TALK", talking);
        fadeTo(desiredClip);
      })
      .catch((error) => console.error("VRM load failed", error));
  }

  const setClip = (clip: string, bpm: number) => {
    if (clip === "Dance") {
      if (!audio.playing) {
        audio.setBpm(bpm);
        void audio.start().catch(() => {});
        autoDance = true;
        baseClip = "Idle";
        desiredClip = "Idle";
        fadeTo("Idle", true);
        setMode("idle");
        return;
      }
      pendingAtBar = {
        kind: "dance",
        run: () => {
          audio.setBpm(bpm);
          autoDance = false;
          setMode("dance");
          applySection(audio.getPhase().bar);
          syncSpeed();
        },
      };
      return;
    }
    if (clip === "Walking" || clip === "Running") {
      baseClip = "Walking";
      setMode("walk");
    } else {
      baseClip = clip;
    }
    desiredClip = baseClip;
    fadeTo(baseClip);
  };

  apiRef.current = {
    start: () => {
      pendingAtBar = null;
      justRestarted = false;
      autoDance = false;
      styleOverride = null;
      sectionStartBar = -1;
      baseClip = "Idle";
      desiredClip = "Idle";
      fadeTo("Idle", true);
      setMode("idle");
      startedAt = performance.now() / 1000;
    },
    setClip,
    setMuted: (m) => audio.setMuted(m),
    setDucked: (d) => audio.setDucked(d),
    setHead3dgs: (on) => {
      head3dgsOnRef.current = on;
      hybridHead?.setEnabled(on);
    },
    stopMusic: (fadeBars = 1) => {
      const stop = () => {
        const prev = current;
        learnedStream = null;
        learnedTrackToken = undefined;
        clipOverride = null;
        audio.stop(fadeBars);
        autoDance = false;
        styleOverride = null;
        sectionStartBar = -1;
        if (!walkTarget && mode !== "talk") {
          baseClip = "Idle";
          desiredClip = "Idle";
          fadeTo("Idle", true);
          setMode("idle");
        }
        learnedLifetime.clear(prev);
      };
      if (audio.playing) pendingAtBar = { kind: "stop", run: stop };
      else stop();
    },
    playTrack: (trackId) => {
      const play = (insideBar: boolean) => {
        if (insideBar) justRestarted = true;
        const prev = current;
        learnedStream = null;
        learnedTrackToken = undefined;
        autoDance = false;
        styleOverride = null;
        clipOverride = null;
        sectionStartBar = -1;
        if (!walkTarget && mode !== "talk") {
          baseClip = "Idle";
          desiredClip = "Idle";
          fadeTo("Idle", true);
          setMode("idle");
        }
        learnedLifetime.clear(prev);
        void audio.playTrack(trackId).then(started => {
          if (!started) return;
          autoDance = true;
          syncSpeed();
        }).catch(error => console.error("AUDIO start failed", error));
      };
      if (audio.playing) pendingAtBar = { kind: "play", run: () => play(true) };
      else play(false);
    },
    walkTo: (mark) => {
      if (pendingAtBar?.kind === "dance") pendingAtBar = null;
      const target = MARKS[mark];
      walkTarget = new THREE.Vector3(target.x, 0, target.z);
      baseClip = "Walking";
      desiredClip = "Walking";
      fadeTo("Walking");
      setMode("walk");
    },
    talk: () => {
      if (pendingAtBar?.kind === "dance") pendingAtBar = null;
      const prev = current;
      learnedStream = null;
      learnedTrackToken = undefined;
      clipOverride = null;
      walkTarget = null;
      audio.setDucked(true);
      autoDance = false;
      baseClip = "Idle";
      desiredClip = "Idle";
      fadeTo("Idle");
      setMode("talk");
      learnedLifetime.clear(prev);
    },
    dance: (input) => {
      const apply = () => {
        walkTarget = null;
        if (typeof input.bpm === "number") audio.setBpm(input.bpm);
        if (input.clip !== undefined) clipOverride = input.clip;
        else if (input.style) clipOverride = null;
        danceCue = mergeDanceCue(danceCue, {
          style: input.style,
          energy: input.energy,
          moves: input.moves,
        });
        audio.setDucked(false);
        if (!audio.playing) {
          autoDance = true;
          if (input.style) styleOverride = input.style;
          sectionStartBar = sectionAtBar(TRACKS[audio.track], audio.getPhase().bar).startBar;
          baseClip = "Idle";
          desiredClip = "Idle";
          fadeTo("Idle", true);
          setMode("idle");
          void audio.start().catch(() => {});
          return;
        }
        autoDance = false;
        setMode("dance");
        applySection(audio.getPhase().bar, input.style);
        syncSpeed();
      };
      if (audio.playing) pendingAtBar = { kind: "dance", run: apply };
      else apply();
    },
    gesture: (intent) => {
      const action = actions.get(intent);
      if (!action) return;
      action.reset();
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = true;
      action.enabled = true;
      action.setEffectiveWeight(1);
      action.timeScale = 1;
      action.play();
      if (current && current !== action) current.crossFadeTo(action, 0.25, false);
      else if (!current) action.fadeIn(0.25);
      current = action;
      generatedAction = action;
      generatedPlaying = true;
      generatedRoot = null;
      stageY = 0;
    },
    learnDance: async (query) => {
      const myToken = learnedLifetime.begin();
      pendingAtBar = null;
      try {
        if (!mixer || (!vrmRig && !mixamoToClip)) throw new Error("stage is not ready");
        await learnDance(query, myToken, {
          mixer, actions, vrmRig, mixamoToClip, setClipLabel, setLearnedSource, probe,
          lifetime: learnedLifetime,
          cancelled: () => disposed || !learnedLifetime.isCurrent(myToken),
          start: async (stream, clipName0, audioUrl) => {
            const started = await audio.playUrl(audioUrl, false, () => disposed || !learnedLifetime.isCurrent(myToken));
            if (!started || disposed || !learnedLifetime.isCurrent(myToken)) {
              learnedLifetime.abort(myToken);
              return false;
            }
            const prev = current;
            learnedStream = stream;
            learnedTrackToken = myToken;

            walkTarget = null;
            generatedPlaying = false;
            generatedAction = null;
            generatedRoot = null;
            stageY = 0;
            autoDance = false;
            clipOverride = clipName0;
            baseClip = clipName0;
            desiredClip = clipName0;
            fadeTo(clipName0);
            setMode("dance");
            learnedLifetime.commit(myToken, prev);
            return true;
          },
        });
      } catch (error) {
        learnedLifetime.abort(myToken);
        if (disposed || !learnedLifetime.isCurrent(myToken)) return;
        console.error("learn_dance failed", error);
        setClipLabel("LEARN FAILED");
      }
    },
    generateMotion: async (prompt, seconds = 5) => {
      const url = process.env.NEXT_PUBLIC_MOTION_URL;
      try {
        if (!url) throw new Error("NEXT_PUBLIC_MOTION_URL is not set");
        // Modal はアイドル後に落ちる。フルモデルのコールドスタートは約95秒なので、長めに待つ。
        const response = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: prompt, seconds, format: "joints" }),
          signal: AbortSignal.timeout(180_000),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = (await response.json()) as MotionData;
        if (!data?.tracks || !data.duration) throw new Error("no tracks");
        playGenerated(data, "GENERATED");
      } catch (error) {
        console.error("generate_motion failed", error);
        setClipLabel("GENERATE FAILED");
      }
    },
    getState: () => {
      const phase = audio.getPhase();
      const track = TRACKS[audio.track];
      const bar = audio.analysis?.bars[phase.bar];
      const section = bar ?? (audio.isExternal
        ? { id: "intro" as const, startBar: 0, style: "chill" as const, energy: .35 }
        : sectionAtBar(track, phase.bar));
      const style = section.startBar === sectionStartBar ? (styleOverride ?? section.style) : section.style;
      return {
        mode,
        trackId: audio.track,
        trackName: audio.isExternal ? (learnedStream?.title ?? "VIDEO").slice(0, 24) : track.name,
        autoShot: bar && phase.playing && !camFixedRef.current && !motionPreference.matches && mode === "dance" && !generatedPlaying
          ? stageCam.shot : undefined,
        autoPart: bar ? bar.chorus ? "CHORUS" : bar.id === "break" && bar.energy > .4 ? "VERSE" : bar.id.toUpperCase()
          : audio.isExternal ? "FALLBACK" : undefined,
        bpm: audio.bpm,
        playing: audio.playing,
        bar: phase.bar,
        beat: phase.beat,
        section: section.id,
        style: bar?.style ?? style,
        energy: section.energy,
      };
    },
  };

  const resolution = portrait ? createVeilResolution(renderer, composer) : undefined;
  let lastWidth = 0, lastHeight = 0, lastDpr = 0;
  const resize = () => {
    const width = host.clientWidth || window.innerWidth;
    const height = host.clientHeight || window.innerHeight;
    const dpr = window.devicePixelRatio;
    if (width <= 0 || height <= 0) return;
    if (width === lastWidth && height === lastHeight && dpr === lastDpr) return;
    lastWidth = width;
    lastHeight = height;
    lastDpr = dpr;
    resolution?.resize(width, height, dpr);
    renderer.setSize(width, height);
    composer.setSize(width, height);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    baseRadius = camera.aspect < 0.8 ? 6.6 : camera.aspect < 1.2 ? 4.9 : 4.2;
  };
  resize();
  window.addEventListener("resize", resize);

  const motionPreference = window.matchMedia("(prefers-reduced-motion: reduce)");
  const stageCam = createStageCamera();
  const startedMs = performance.now();
  let lastMs = startedMs;
  let raf = 0;
  const animate = (nowMs: number) => {
    raf = requestAnimationFrame(animate);
    // 0.05 だと低fpsの環境でモーションが実時間より遅れる（曲とズレる）。0.25 まで許す。
    const dt = Math.min((nowMs - lastMs) / 1000, 0.25);
    const reduceMotion = motionPreference.matches;
    if (mixer) resolution?.sample(dt);
    lastMs = nowMs;
    const t = (nowMs - startedMs) / 1000;

    // 歩行はルート移動。ダンスは Mixamo クリップを拍に合わせて再生する。
    if (walkTarget) {
      const dx = walkTarget.x - stageX;
      const dz = walkTarget.z - stageZ;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.06) {
        walkTarget = null;
        // 到着後は即ダンスへ戻さず、次の小節頭でセクションのクリップに入る。
        autoDance = audio.playing;
        baseClip = "Idle";
        desiredClip = "Idle";
        fadeTo("Idle", true);
        setMode("idle");
      } else {
        const step = Math.min(dist, 0.9 * dt);
        stageX += (dx / dist) * step;
        stageZ += (dz / dist) * step;
        baseYaw = smoothAngle(baseYaw, Math.atan2(dx, dz), dt, 8);
      }
    } else {
      baseYaw = smoothAngle(baseYaw, 0, dt, 3);
    }

    // フル尺ダンスの自転車操業チャンク切り替え（音楽の再生時刻に合わせて音ズレなく繋ぐ）
    let learnedLift: number | undefined;
    if (learnedStream && mode === "dance" && audio.playing && !generatedPlaying && !walkTarget) {
      const tAudio = audio.getPlaybackTime();
      let targetChunk = 0;
      let chunkStart = 0;
      let acc = 0;
      let foundInHead = false;
      for (let i = 0; i < learnedStream.headChunks.length; i++) {
        const len = learnedStream.headChunks[i];
        if (tAudio < acc + len) {
          targetChunk = i;
          chunkStart = acc;
          foundInHead = true;
          break;
        }
        acc += len;
      }
      if (!foundInHead) {
        const extra = Math.floor((tAudio - acc) / learnedStream.chunkSec);
        targetChunk = Math.min(learnedStream.numChunks - 1, learnedStream.headChunks.length + extra);
        chunkStart = acc + (targetChunk - learnedStream.headChunks.length) * learnedStream.chunkSec;
      }
      if (targetChunk !== learnedStream.activeChunk || current?.getClip().name !== learnedStream.loaded.get(targetChunk)) {
        const nextClip = learnedStream.loaded.get(targetChunk);
        if (nextClip) {
          learnedStream.activeChunk = targetChunk;
          clipOverride = nextClip;
          baseClip = nextClip;
          desiredClip = nextClip;
          fadeTo(nextClip);
          if (current) current.time = Math.max(0, tAudio - chunkStart);
        } else {
          const bridgeClip = clipForStyle("chill", mixamoRetarget !== null);
          if (current && current.getClip().name !== bridgeClip) {
            clipOverride = bridgeClip;
            baseClip = bridgeClip;
            desiredClip = bridgeClip;
            fadeTo(bridgeClip, true);
          }
        }
      }
      // 学習ダンスの腰の上下バウンス＆左右・前後重心移動（体重移動）を robotRoot へ滑らかに反映！
      const isPlayingLearned = Boolean(current && current.getClip().name.startsWith("learned_"));
      if (isPlayingLearned && current) {
        const local = Math.max(0, tAudio - chunkStart);
        // Hold the final sample if the next chunk is late or the audio has padding.
        current.time = Math.min(local, Math.max(0, current.getClip().duration - .0001));
        current.timeScale = 0;
      }
      const activeRoot = isPlayingLearned ? learnedStream.roots.get(learnedStream.activeChunk) : undefined;
      if (activeRoot && current && activeRoot.times.length > 1) {
        const cTime = current.time;
        const n = activeRoot.times.length;
        let idx = 0;
        while (idx < n - 2 && activeRoot.times[idx + 1] < cTime) idx++;
        const t0 = activeRoot.times[idx];
        const t1 = activeRoot.times[Math.min(idx + 1, n - 1)];
        const a = t1 > t0 ? THREE.MathUtils.clamp((cTime - t0) / (t1 - t0), 0, 1) : 0;
        const j = Math.min(idx + 1, n - 1);
        // チャンク内の平均位置を差し引いてステージ中央に収めつつ、ステップ・体重移動のダイナミクスを 100% 再現
        const { meanX, meanZ } = getRootXZMeans(activeRoot);
        const rawX = activeRoot.x[idx] + (activeRoot.x[j] - activeRoot.x[idx]) * a - meanX;
        const height = activeRoot.y[idx] + (activeRoot.y[j] - activeRoot.y[idx]) * a;
        const rawY = height - learnedStream.baseHipsY;
        learnedLift = jumpLift(activeRoot, idx, cTime, height, mixamoHipsHeight);
        const rawZ = activeRoot.z[idx] + (activeRoot.z[j] - activeRoot.z[idx]) * a - meanZ;
        const targetX = THREE.MathUtils.clamp(rawX * mixamoHipsHeight * 0.85, -1.1, 1.1);
        const targetY = THREE.MathUtils.clamp(rawY * mixamoHipsHeight * 0.95, -0.32, 0.45);
        const targetZ = THREE.MathUtils.clamp(rawZ * mixamoHipsHeight * 0.55, -0.75, 0.75);
        const follow = 1 - Math.exp(-22 * dt);
        stageX += (targetX - stageX) * follow;
        stageY += (targetY - stageY) * follow;
        stageZ += (targetZ - stageZ) * follow;
      }
    }

    const elapsed = startedAt < 0 ? 0 : Math.max(0, nowMs / 1000 - startedAt);
    const openingWeight = opening?.(elapsed) ?? 0;
    if (openingWeight === 0) opening = null;
    artist?.restore();
    mixer?.update(dt);
    // 生成モーションの前進・横移動・上下移動（ジャンプ）を robotRoot へ反映
    if (generatedRoot && generatedAction) {
      const { root, startX, startZ, yaw, hipsHeight } = generatedRoot;
      const time = generatedAction.time;
      const n = root.times.length;
      let i = 0;
      while (i < n - 2 && root.times[i + 1] < time) i++;
      const t0 = root.times[i];
      const t1 = root.times[Math.min(i + 1, n - 1)];
      const a = t1 > t0 ? THREE.MathUtils.clamp((time - t0) / (t1 - t0), 0, 1) : 0;
      const j = Math.min(i + 1, n - 1);
      const lx = (root.x[i] + (root.x[j] - root.x[i]) * a) * hipsHeight;
      const ly = (root.y[i] + (root.y[j] - root.y[i]) * a - root.y[0]) * hipsHeight;
      const lz = (root.z[i] + (root.z[j] - root.z[i]) * a) * hipsHeight;
      const cos = Math.cos(yaw);
      const sin = Math.sin(yaw);
      let nx = startX + lx * cos + lz * sin;
      let nz = startZ - lx * sin + lz * cos;
      const r = Math.hypot(nx, nz);
      if (r > STAGE_LIMIT) {
        nx *= STAGE_LIMIT / r;
        nz *= STAGE_LIMIT / r;
      }
      stageX = nx;
      stageY = Math.max(ly, -0.8);
      stageZ = nz;
    }
    // three-vrm: 正規化ボーンを実際のボーンへ反映する
    vrmRig?.vrm.update(dt);

    robotRoot.position.set(stageX - .052 * openingWeight, PLATFORM_TOP + stageY, stageZ + .30 * openingWeight);
    robotRoot.rotation.y = baseYaw;
    const learned = mode === "dance" && learnedStream && !generatedPlaying && !walkTarget;
    const planted = !!learned || openingWeight > 0 || (isVeil && mode === "dance" && !generatedRoot && !learnedStream);
    alignBoots?.(planted, learned && !openingWeight ? learnedLift ?? 0 : undefined);
    if (portrait && alignBoots) contactShadow.material.opacity = planted ? .42 : 1;
    const f = faceRef.current;
    mirageExpr?.update(
      dt,
      t,
      mode,
      pulse,
      camera,
      f.presentRef.current
        ? {
            present: true,
            x: f.eyeCenterRef.current?.x ?? f.faceCenterRef.current?.x ?? 0.5,
            y: f.eyeCenterRef.current?.y ?? f.faceCenterRef.current?.y ?? 0.5,
            smile: f.expressionRef.current.smile,
          }
        : undefined,
    );

    contactShadow.position.x = robotRoot.position.x;
    contactShadow.position.z = robotRoot.position.z;

    pulse *= Math.exp(-dt * 6);
    const rhythm = audio.getPhase();
    const autoBar = audio.analysis?.bars[rhythm.bar];
    const section = rhythm.playing ? autoBar ?? (audio.isExternal ? null : sectionAtBar(TRACKS[audio.track], rhythm.bar)) : null;
    const beat = rhythm.bar * 4 + rhythm.beat + rhythm.phase;

    const directing = (portrait || audio.analysis) && rhythm.playing && (!audio.isExternal || learnedStream) && mode === "dance" && !reduceMotion && !generatedPlaying;
    const direction = !directing ? undefined : audio.analysis
      ? autoDirector(audio.analysis, beat, learnedStream?.frames, audio.getPlaybackTime())
      : !audio.isExternal && !learnedStream ? directionAt(audio.track, beat, TRACKS[audio.track].bars) : undefined;
    const intro = Math.min(1, elapsed / 1.6);
    const ease = 1 - Math.pow(1 - intro, 3);
    updateStageCamera(camera, stageCam, {
      dt,
      mode,
      direction, head: artist?.position(),
      fixed: camFixedRef.current,
      reduceMotion,
      baseRadius,
      introEase: portrait && avatar === "mixamo" ? 1 : ease,
      isVeil,
      pulse,
      targetX: stageX,
      targetY: stageY,
      targetZ: stageZ,
    });

    updateLights(dt, section, beat, pulse, reduceMotion, direction);
    if (portrait && openingWeight && !reduceMotion) {
      portrait.wind.x -= .182 * openingWeight;
      portrait.wind.y += .049 * openingWeight;
    }
    const gaze = artist?.update(dt, camera, beat, portrait?.wind ?? calm, direction);
    hybridHead?.update({
      gaze,
      audioLevel: geminiOutLevelRef.current,
      smile: f.presentRef.current ? f.expressionRef.current.smile : 0,
      surprised: f.presentRef.current ? f.expressionRef.current.surprised : 0,
      dancing: mode === "dance",
      danceBeat: rhythm.playing ? beat : undefined,
      danceMood: autoBar?.style ?? danceCue.style,
      danceEnergy: autoBar?.energy ?? danceCue.energy,
    });
    composer.render();
  };
  raf = requestAnimationFrame(animate);

  return () => {
    disposed = true;
    pendingAtBar = null;
    learnedStream = null;
    learnedLifetime.dispose();
    cancelAnimationFrame(raf);
    window.removeEventListener("resize", resize);
    mixer?.removeEventListener("finished", onGeneratedFinished);
    hybridHead?.dispose();
    hybridHead = null;
    audio.dispose();
    disposeScene();
    apiRef.current = null;
  };
}
