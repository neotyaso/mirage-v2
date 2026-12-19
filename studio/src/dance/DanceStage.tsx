"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import type { FunctionCall } from "@google/genai";
import { TOOL_DECLARATIONS, useGeminiLive } from "../hooks/useGeminiLive";
import { useFaceDetection } from "../hooks/useFaceDetection";
import { captureFrame } from "../vision/capture";
import { DanceAudio } from "./audio";
import { createStageCamera, updateStageCamera } from "./camera";
import {
  isDanceMove,
  isDanceStyle,
  mergeDanceCue,
  type DanceCue,
  type DanceMove,
  type DanceStyle,
} from "./dance";
import { MICHELLE, ROBOT, clipForStyle as mixamoClipForStyle, loadMixamoRig, timeScaleForClip, type RootMotion } from "./mixamo";
import { createMirageExpressionController, type MirageExpressionController } from "./expression";
import { toGeneratedClip, type RetargetRest } from "./generated";
import { VoiceSelector } from "./VoiceSelector";
import { MemoryPanel } from "./MemoryPanel";

// Mixamo から焼いた style ごとのクリップ（scripts/glb2motion.mjs）
let lastWarmupMs = 0;
const triggerSingleGpuWarmup = (cooldownMs = 18_000) => {
  if (Date.now() - lastWarmupMs < cooldownMs) return;
  lastWarmupMs = Date.now();
  void fetch("/api/dance/learn", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ warmup: true }),
  }).catch(() => {});
};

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
const clipStartOffset = (_name: string): number => 0;
import { takeRootMotion, toClip, type MotionData } from "./motion-clips";
import { loadVrmRig, type VrmRig } from "./vrm";
import { createHybrid3dgsHead, type Hybrid3dgsHeadController } from "./hybrid3dgsHead";
import { DJ_SYSTEM_PROMPT, DJ_TOOLS } from "./mc";
import {
  MARKS,
  TRACKS,
  asTrackId,
  sectionAtBar,
  type MarkId,
  type ShowAction,
  type ShowMode,
  type ShowState,
  type Track,
  type TrackId,
} from "./show";


const PLATFORM_TOP = 0.14;
/** 生成モーションで移動できる半径（ステージ天板は半径 2.05m） */
const STAGE_LIMIT = 1.7;
const BASE_BPM = TRACKS.neon.bpm;
const STAGE_TOOLS = [...DJ_TOOLS, ...TOOL_DECLARATIONS];

type StageApi = {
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

const GESTURES = ["wave", "nod", "bow", "point", "celebrate"] as const;
type GestureIntent = (typeof GESTURES)[number];

function asMark(value: unknown): MarkId {
  return value === "left" || value === "right" || value === "front" ? value : "center";
}

function cleanMc(text: string): string {
  return text
    .replace(/<no speech[^>]*>/gi, "")
    .replace(/\{pause\}/gi, "")
    .replace(/<[^>]*$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function DanceStage() {
  const hostRef = useRef<HTMLDivElement>(null);
  const apiRef = useRef<StageApi | null>(null);
  const startedRef = useRef(false);
  const [started, setStarted] = useState(false);
  const [muted, setMuted] = useState(false);
  const [camFixed, setCamFixed] = useState(false);
  const camFixedRef = useRef(false);
  camFixedRef.current = camFixed;
  const [head3dgsOn, setHead3dgsOn] = useState(true);
  const head3dgsOnRef = useRef(true);
  head3dgsOnRef.current = head3dgsOn;
  const [head3dgsStatus, setHead3dgsStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [visionOn, setVisionOn] = useState(false);
  const [visionPreviewOpen, setVisionPreviewOpen] = useState(true);
  const [visionStatus, setVisionStatus] = useState<"off" | "loading" | "standby" | "streaming" | "local">("off");
  const [visionPos, setVisionPos] = useState<{ x: number; y: number } | null>(null);
  const [visionDragging, setVisionDragging] = useState(false);
  const visionHudRef = useRef<HTMLElement>(null);
  const visionDragRef = useRef<{ offsetX: number; offsetY: number; w: number; h: number } | null>(null);
  const face = useFaceDetection(visionOn);
  const faceRef = useRef(face);
  faceRef.current = face;
  const [clipLabel, setClipLabel] = useState("IDLE");
  const [generating, setGenerating] = useState(false);
  const [motionPrompt, setMotionPrompt] = useState("");
  const [motionSeconds, setMotionSeconds] = useState(5);
  const [promptMode, setPromptMode] = useState<"dance" | "motion">("dance");
  const [learnedSource, setLearnedSource] = useState<{ title: string; url: string } | null>(null);
  const [lastMotion, setLastMotion] = useState("");
  const [mcLine, setMcLine] = useState("");
  const [mcError, setMcError] = useState<string | null>(null);
  const [memoryVersion, setMemoryVersion] = useState(0);
  const [memoryCompiling, setMemoryCompiling] = useState(false);
  const [lastMemoryNote, setLastMemoryNote] = useState<string | null>(null);
  const [playedSongsCount, setPlayedSongsCount] = useState(0);
  const playedSongsRef = useRef<string[]>([]);
  const memoryCompilingRef = useRef(false);
  const lastAutoAttemptSigRef = useRef("");
  const geminiLogRef = useRef<Array<{ role: string; text: string }>>([]);
  const geminiOutLevelRef = useRef(0);
  const prevGeminiStateRef = useRef<string>("disconnected");
  const recordPlayedSong = useCallback((song: string) => {
    const clean = song.trim();
    if (!clean || playedSongsRef.current.includes(clean)) return;
    playedSongsRef.current.push(clean);
    setPlayedSongsCount(playedSongsRef.current.length);
  }, []);
  const [show, setShow] = useState<ShowState>({
    mode: "idle",
    trackId: "neon",
    trackName: TRACKS.neon.name,
    bpm: BASE_BPM,
    playing: false,
    bar: 0,
    beat: 0,
    section: "intro",
    style: "hype",
    energy: 0.7,
  });
  const showRef = useRef(show);
  showRef.current = show;
  const modeCallbackRef = useRef<(mode: ShowMode) => void>(() => {});
  modeCallbackRef.current = (mode) => {
    setShow((prev) => (prev.mode === mode ? prev : { ...prev, mode }));
    setClipLabel(mode === "dance" ? "DANCE" : mode === "walk" ? "WALK" : mode === "talk" ? "TALK" : "IDLE");
  };

  const applyAction = useCallback((action: ShowAction) => {
    const api = apiRef.current;
    if (!api) return;
    switch (action.type) {
      case "dance":
        api.dance({
          bpm: action.bpm,
          energy: action.energy,
          style: action.style,
          moves: action.moves,
          clip: action.clip,
        });
        api.setDucked(false);
        break;
      case "stopMusic":
        api.stopMusic(action.fadeBars);
        break;
      case "playTrack":
        api.playTrack(action.trackId);
        break;
      case "walkTo":
        api.walkTo(action.mark);
        setClipLabel("WALK");
        setShow((s) => ({ ...s, mode: "walk" }));
        break;
      case "talk":
        api.talk();
        setClipLabel("TALK");
        setShow((s) => ({ ...s, mode: "talk" }));
        break;
      case "gesture":
        api.gesture(action.intent);
        setClipLabel(action.intent.toUpperCase());
        break;
      case "setClip":
        api.setClip(action.clip, showRef.current.bpm);
        if (action.clip !== "Dance") setClipLabel(action.clip.toUpperCase());
        break;
    }
  }, []);

  const handleMcTool = useCallback(
    async (call: FunctionCall) => {
      const args = call.args ?? {};
      switch (call.name) {
        case "dance": {
          const moves = Array.isArray(args.moves)
            ? args.moves.filter(isDanceMove).slice(0, 8)
            : undefined;
          applyAction({
            type: "dance",
            bpm: typeof args.bpm === "number" ? args.bpm : undefined,
            energy: typeof args.energy === "number" ? args.energy : undefined,
            style: isDanceStyle(args.style) ? args.style : undefined,
            moves,
            clip: typeof args.clip === "string" && args.clip.trim() ? args.clip.trim() : undefined,
          });
          break;
        }
        case "stop_music":
          applyAction({
            type: "stopMusic",
            fadeBars: typeof args.fadeBars === "number" ? args.fadeBars : 1,
          });
          break;
        case "play_track":
          applyAction({
            type: "playTrack",
            trackId: asTrackId(args.trackId),
          });
          break;
        case "walk":
          applyAction({ type: "walkTo", mark: asMark(args.mark) });
          break;
        case "talk":
          applyAction({ type: "talk" });
          break;
        case "gesture": {
          const raw = String(args.intent ?? "wave");
          const intent = (GESTURES as readonly string[]).includes(raw) ? (raw as GestureIntent) : "wave";
          applyAction({ type: "gesture", intent });
          break;
        }
        case "learn_dance": {
          const query = String(args.query ?? "").trim();
          const seconds = typeof args.seconds === "number" ? args.seconds : 60;
          if (!query) return { error: "query is required" };
          recordPlayedSong(query);
          setLastMotion(`LEARN: ${query}`);
          setGenerating(true);
          setClipLabel("LEARNING…");
          void apiRef.current?.learnDance(query, seconds).finally(() => setGenerating(false));
          return { output: "learning dance from video" };
        }
        case "generate_motion": {
          const prompt = String(args.prompt ?? "").trim();
          const seconds = typeof args.seconds === "number" ? Math.max(2, Math.min(10, args.seconds)) : 5;
          if (!prompt) return { error: "prompt is required" };
          setLastMotion(prompt);
          setGenerating(true);
          void apiRef.current?.generateMotion(prompt, seconds).finally(() => setGenerating(false));
          return { output: "generating motion" };
        }
        case "recall_memory": {
          const page = typeof args.page === "string" ? args.page.trim() : "";
          const query = typeof args.query === "string" ? args.query.trim() : "";
          const qs = new URLSearchParams();
          if (page) qs.set("page", page);
          else if (query) qs.set("query", query);
          const res = await fetch(`/api/mirage/memory?${qs.toString()}`, { cache: "no-store" });
          if (!res.ok) return { error: `memory lookup failed (${res.status})` };
          const data = (await res.json()) as {
            content?: string;
            matches?: Array<{ id: string; content: string }>;
            hotPrompt?: string;
          };
          if (data.content) return { output: data.content };
          if (data.matches?.length) {
            return { output: data.matches.map((m) => `[${m.id}.md]\n${m.content}`).join("\n\n") };
          }
          return { output: data.hotPrompt || "該当する記憶は見つかりませんでした" };
        }
        case "remember_memory": {
          const fact = String(args.fact ?? "").trim();
          const category = typeof args.category === "string" ? args.category.trim() : "owner-profile";
          if (!fact) return { error: "fact is required" };
          const res = await fetch("/api/mirage/memory", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "remember", category, fact }),
          });
          if (!res.ok) return { error: `memory save failed (${res.status})` };
          const data = (await res.json()) as { summary?: string };
          setMemoryVersion((v) => v + 1);
          setLastMemoryNote(data.summary ?? fact);
          return { output: `記憶しました: ${data.summary ?? fact}` };
        }
        default:
          // 天気・Web検索・ページ取得は useGeminiLive の組み込みハンドラへフォールバック
          return null;
      }
      return { output: "ok" };
    },
    [applyAction],
  );

  const gemini = useGeminiLive({
    capture: true,
    systemPrompt: DJ_SYSTEM_PROMPT,
    tools: STAGE_TOOLS,
    onToolCall: handleMcTool,
    onInputText: () => {
      setMcLine("");
    },
    onOutputText: (text) => {
      if (!text.trim()) return;
      setMcLine((prev) => (prev + text).slice(-180));
    },
    onError: (e) => setMcError(e.message),
  });

  useEffect(() => {
    apiRef.current?.setDucked(gemini.state === "speaking" || show.mode === "talk");
  }, [gemini.state, show.mode]);

  useEffect(() => {
    if (!started) return;
    const timer = window.setInterval(() => {
      const state = apiRef.current?.getState();
      if (!state) return;
      setShow((prev) => {
        const same =
          prev.mode === state.mode &&
          prev.trackId === state.trackId &&
          prev.playing === state.playing &&
          prev.bar === state.bar &&
          prev.beat === state.beat &&
          prev.section === state.section &&
          prev.bpm === state.bpm &&
          prev.style === state.style &&
          prev.energy === state.energy;
        return same ? prev : { ...prev, ...state };
      });
    }, 350);
    return () => window.clearInterval(timer);
  }, [started]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x000000);
    scene.fog = new THREE.FogExp2(0x000000, 0.055);

    const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 80);
    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.9;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    host.appendChild(renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.18;

    // 黒い空間に奥行きを作る。床は大きく、グリッドはフォグで消える。
    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(24, 96),
      new THREE.MeshStandardMaterial({ color: 0x020305, metalness: 0.75, roughness: 0.42 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);

    const grid = new THREE.GridHelper(40, 80, 0x102a44, 0x07111d);
    grid.position.y = 0.002;
    const gridMat = grid.material as THREE.Material;
    gridMat.transparent = true;
    gridMat.opacity = 0.32;
    scene.add(grid);

    const platformMat = new THREE.MeshStandardMaterial({
      color: 0x05070d,
      metalness: 0.7,
      roughness: 0.34,
      emissive: new THREE.Color(0x071724),
      emissiveIntensity: 0.25,
    });
    const platform = new THREE.Mesh(new THREE.CylinderGeometry(2.05, 2.25, PLATFORM_TOP, 64), platformMat);
    platform.position.y = PLATFORM_TOP / 2;
    platform.castShadow = true;
    platform.receiveShadow = true;
    scene.add(platform);

    const ringMat = new THREE.MeshBasicMaterial({ color: 0x5ee7ff, toneMapped: false });
    const ring = new THREE.Mesh(new THREE.RingGeometry(2.06, 2.14, 96), ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = PLATFORM_TOP + 0.003;
    scene.add(ring);

    const innerRing = new THREE.Mesh(
      new THREE.RingGeometry(0.78, 0.8, 64),
      new THREE.MeshBasicMaterial({ color: 0xff5fb2, toneMapped: false, transparent: true, opacity: 0.6 }),
    );
    innerRing.rotation.x = -Math.PI / 2;
    innerRing.position.y = PLATFORM_TOP + 0.004;
    scene.add(innerRing);

    // 空中の粒子
    const count = 240;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const radius = 2.6 + Math.random() * 4;
      positions[i * 3] = Math.cos(angle) * radius;
      positions[i * 3 + 1] = Math.random() * 4.8;
      positions[i * 3 + 2] = Math.sin(angle) * radius;
    }
    const particleGeo = new THREE.BufferGeometry();
    particleGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    const particles = new THREE.Points(
      particleGeo,
      new THREE.PointsMaterial({
        color: 0x8be8ff,
        size: 0.025,
        transparent: true,
        opacity: 0.7,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    scene.add(particles);

    // ライト
    scene.add(new THREE.HemisphereLight(0x9fc6ff, 0x05060a, 0.4));
    // 顔と肌を青白くせず血色よく見せるための柔らかい暖色ポートレートフィル
    const faceFill = new THREE.DirectionalLight(0xfff1e2, 0.75);
    faceFill.position.set(0.3, 2.2, 3.0);
    scene.add(faceFill);
    // 黒髪・黒衣装の輪郭を暗いステージ背景からくっきり浮かび上がらせるリムライト
    const rimLight = new THREE.DirectionalLight(0xcfe2ff, 1.35);
    rimLight.position.set(-1.5, 3.0, -3.2);
    scene.add(rimLight);
    const key = new THREE.DirectionalLight(0xdfe8ff, 1.0);
    key.position.set(2.5, 5.5, 3.5);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.near = 0.5;
    key.shadow.camera.far = 14;
    key.shadow.camera.left = -4;
    key.shadow.camera.right = 4;
    key.shadow.camera.top = 5;
    key.shadow.camera.bottom = -1;
    scene.add(key);

    const spotA = new THREE.SpotLight(0x5ee7ff, 55, 20, 0.6, 0.9, 2);
    spotA.position.set(3.2, 5.4, 1.6);
    spotA.target.position.set(0, 1, 0);
    scene.add(spotA, spotA.target);

    const spotB = new THREE.SpotLight(0xff5fb2, 40, 20, 0.55, 1, 2);
    spotB.position.set(-3.2, 4.6, -1.2);
    spotB.target.position.set(0, 1, 0);
    scene.add(spotB, spotB.target);

    // 黒いステージで人物の顔と服が沈まないためのフロント光。
    const front = new THREE.DirectionalLight(0xffffff, 1.15);
    front.position.set(0.6, 2.8, 4.5);
    front.target.position.set(0, 1.15, 0);
    scene.add(front, front.target);

    // 接地影
    const shadowCanvas = document.createElement("canvas");
    shadowCanvas.width = 128;
    shadowCanvas.height = 128;
    const sg = shadowCanvas.getContext("2d")!;
    const grad = sg.createRadialGradient(64, 64, 4, 64, 64, 64);
    grad.addColorStop(0, "rgba(0,0,0,0.75)");
    grad.addColorStop(0.55, "rgba(0,0,0,0.28)");
    grad.addColorStop(1, "rgba(0,0,0,0)");
    sg.fillStyle = grad;
    sg.fillRect(0, 0, 128, 128);
    const contactShadow = new THREE.Mesh(
      new THREE.PlaneGeometry(3, 3),
      new THREE.MeshBasicMaterial({
        map: new THREE.CanvasTexture(shadowCanvas),
        transparent: true,
        depthWrite: false,
      }),
    );
    contactShadow.rotation.x = -Math.PI / 2;
    contactShadow.position.y = PLATFORM_TOP + 0.006;
    scene.add(contactShadow);

    const composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.3, 0.5, 1.02);
    composer.addPass(bloom);
    composer.addPass(new OutputPass());

    const audio = new DanceAudio();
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
    type LearnedStream = {
      id: string;
      token: number;
      headChunks: number[];
      chunkSec: number;
      numChunks: number;
      activeChunk: number;
      loaded: Map<number, string>;
      roots: Map<number, RootMotion>;
      baseHipsY: number;
    };
    let learnedStream: LearnedStream | null = null;
    let learnedToken = 0;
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
      modeCallbackRef.current(next);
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
      if (alignToBeat) next.time = clipStartOffset(name);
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
      const track: Track = TRACKS[audio.track];
      const section = sectionAtBar(track, bar);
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

    const smoothAngle = (value: number, target: number, dt: number, rate = 10) => {
      const delta = Math.atan2(Math.sin(target - value), Math.cos(target - value));
      return value + delta * (1 - Math.exp(-rate * dt));
    };

    // Modal のコールドスタート（約85秒）を来場者の操作前に済ませておく
    const motionUrl = process.env.NEXT_PUBLIC_MOTION_URL;
    if (motionUrl) {
      void fetch(motionUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "a person standing", seconds: 2 }),
        signal: AbortSignal.timeout(240_000),
      }).catch(() => {});
    }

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
    let hybridHead: Hybrid3dgsHeadController | null = null;
    const avatar = new URLSearchParams(window.location.search).get("avatar") ?? "mixamo";
    if (avatar !== "vrm") {
      const charDef = avatar === "robot" ? ROBOT : avatar === "michelle" ? MICHELLE : undefined;
      loadMixamoRig(new GLTFLoader(), charDef)
        .then((rig) => {
          if (disposed) return;
          robotRoot.add(rig.model);
          mirageExpr = createMirageExpressionController(rig.model);
          if (!charDef) {
            const headParam = new URLSearchParams(window.location.search).get("head3dgs");
            const initOn = headParam !== "0" && head3dgsOnRef.current;
            setHead3dgsOn(initOn);
            hybridHead = createHybrid3dgsHead({
              renderer,
              scene,
              model: rig.model,
              initialEnabled: initOn,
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
          learnedStream = null;
          learnedToken++;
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
        };
        if (audio.playing) pendingAtBar = { kind: "stop", run: stop };
        else stop();
      },
      playTrack: (trackId) => {
        const play = (insideBar: boolean) => {
          if (insideBar) justRestarted = true;
          learnedStream = null;
          learnedToken++;
          autoDance = true;
          styleOverride = null;
          clipOverride = null;
          sectionStartBar = -1;
          if (!walkTarget && mode !== "talk") {
            baseClip = "Idle";
            desiredClip = "Idle";
            fadeTo("Idle", true);
            setMode("idle");
          }
          void audio.playTrack(trackId).then(() => syncSpeed());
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
        learnedStream = null;
        learnedToken++;
        walkTarget = null;
        audio.setDucked(true);
        autoDance = false;
        baseClip = "Idle";
        desiredClip = "Idle";
        fadeTo("Idle");
        setMode("talk");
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
      learnDance: async (query, _seconds = 30) => {
        const myToken = ++learnedToken;
        learnedStream = null;
        try {
          if (!mixer || (!vrmRig && !mixamoToClip)) throw new Error("stage is not ready");
          const firstChunkSec = 7.5;
          const chunkSec = 10;
          setClipLabel("LEARNING 0%…");
          const registerChunk = async (
            id: string,
            chunkIdx: number,
            motionUrl: string,
            rootsMap?: Map<number, RootMotion>,
          ) => {
            const clipName = `learned_${id}_c${chunkIdx}`;
            if (!actions.has(clipName) || (rootsMap && !rootsMap.has(chunkIdx))) {
              const mRes = await fetch(motionUrl);
              if (!mRes.ok) throw new Error(`motion HTTP ${mRes.status}`);
              const motion = (await mRes.json()) as MotionData;
              if (vrmRig) {
                const clip = toClip(clipName, motion, vrmRig.nodeName, vrmRig.hipsHeight, vrmRig.flip);
                if (!actions.has(clipName)) actions.set(clipName, mixer!.clipAction(clip));
              } else {
                const out = mixamoToClip!(clipName, motion);
                if (!actions.has(clipName)) actions.set(clipName, mixer!.clipAction(out.clip));
                if (out.root && rootsMap) rootsMap.set(chunkIdx, out.root);
              }
            }
            return clipName;
          };

          // 1. 初回: フル MP3 ＋ チャンク 0（0〜10秒）を取得して即スタート
          const res = await fetch("/api/dance/learn", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ query, chunk: 0, firstChunkSec, chunkSec }),
            signal: AbortSignal.timeout(360_000),
          });
          const data = (await res.json()) as {
            ok?: boolean;
            id?: string;
            title?: string;
            sourceUrl?: string;
            motionUrl?: string;
            audioUrl?: string;
            firstChunkSec?: number;
            headChunks?: number[];
            chunkSec?: number;
            numChunks?: number;
            workerCount?: number;
            error?: string;
          };
          if (disposed || learnedToken !== myToken) return;
          if (!res.ok || !data.ok || !data.motionUrl || !data.audioUrl || !data.id) {
            throw new Error(data.error ?? `HTTP ${res.status}`);
          }
          if (data.sourceUrl) {
            setLearnedSource({ title: data.title ?? query, url: data.sourceUrl });
          }

          const songId = data.id;
          const actualFirstChunkSec = data.firstChunkSec ?? firstChunkSec;
          const actualChunkSec = data.chunkSec ?? chunkSec;
          const headChunks =
            Array.isArray(data.headChunks) && data.headChunks.length > 0
              ? data.headChunks
              : [actualFirstChunkSec];
          const numChunks = Math.max(1, data.numChunks ?? 1);
          const rootsMap = new Map<number, RootMotion>();
          const clipName0 = await registerChunk(songId, 0, data.motionUrl, rootsMap);
          if (disposed || learnedToken !== myToken) return;

          // チャンク 0 の立ち腰高（上位 80% 分位）を基準にし、膝曲げ沈み込み＆ジャンプの上下バウンスを自然に再現
          const r0 = rootsMap.get(0);
          let baseHipsY = 0.96;
          if (r0 && r0.y.length > 0) {
            const sortedY = [...r0.y].sort((a, b) => a - b);
            baseHipsY = sortedY[Math.floor(sortedY.length * 0.8)] ?? 0.96;
          }

          const stream: LearnedStream = {
            id: songId,
            token: myToken,
            headChunks,
            chunkSec: actualChunkSec,
            numChunks,
            activeChunk: 0,
            loaded: new Map([[0, clipName0]]),
            roots: rootsMap,
            baseHipsY,
          };
          learnedStream = stream;

          walkTarget = null;
          generatedPlaying = false;
          generatedAction = null;
          generatedRoot = null;
          stageY = 0;
          autoDance = false;
          clipOverride = clipName0;
          baseClip = clipName0;
          desiredClip = clipName0;
          await audio.playUrl(data.audioUrl, true);
          if (disposed || learnedToken !== myToken) return;
          fadeTo(clipName0);
          setMode("dance");
          const shortTitle = (data.title ?? query).slice(0, 22).toUpperCase();
          setClipLabel(numChunks > 1 ? `${shortTitle} [1/${numChunks}]` : shortTitle);

          // 2. 裏ではサーバー側バッチが厳密な FIFO 順 (c1 -> c2 -> c3...) で抽出中。
          //    ブラウザ側は最大 2 スロットで順番通りに完了を待ち受け、c4..c6 が勝手に割り込むのを防ぐ。
          const slotCount = Math.min(2, Math.max(0, numChunks - 1));
          let nextChunk = 1;
          const runWorker = async () => {
            while (true) {
              if (disposed || learnedToken !== myToken) return;
              if (nextChunk >= numChunks) return;
              const targetK = nextChunk++;
              try {
                const cRes = await fetch("/api/dance/learn", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    id: songId,
                    chunk: targetK,
                    firstChunkSec: actualFirstChunkSec,
                    chunkSec: actualChunkSec,
                    worker: targetK,
                  }),
                  signal: AbortSignal.timeout(360_000),
                });
                const cData = (await cRes.json()) as { ok?: boolean; motionUrl?: string; error?: string };
                if (disposed || learnedToken !== myToken) return;
                if (!cRes.ok || !cData.ok || !cData.motionUrl) continue;
                const cName = await registerChunk(songId, targetK, cData.motionUrl, stream.roots);
                if (disposed || learnedToken !== myToken) return;
                stream.loaded.set(targetK, cName);
                setClipLabel(`${shortTitle} [${stream.loaded.size}/${numChunks}]`);
              } catch (err) {
                console.warn(`prefetch chunk ${targetK} failed`, err);
              }
            }
          };
          void Promise.all(Array.from({ length: slotCount }, () => runWorker()));
        } catch (error) {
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
        const section = sectionAtBar(track, phase.bar);
        const style = section.startBar === sectionStartBar ? (styleOverride ?? section.style) : section.style;
        return {
          mode,
          trackId: audio.track,
          trackName: track.name,
          bpm: audio.bpm,
          playing: audio.playing,
          bar: phase.bar,
          beat: phase.beat,
          section: section.id,
          style,
          energy: section.energy,
        };
      },
    };

    const resize = () => {
      const width = host.clientWidth || window.innerWidth;
      const height = host.clientHeight || window.innerHeight;
      renderer.setSize(width, height);
      composer.setSize(width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      const portrait = camera.aspect < 0.8;
      baseRadius = portrait ? 6.6 : camera.aspect < 1.2 ? 4.9 : 4.2;
    };
    resize();
    window.addEventListener("resize", resize);

    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const stageCam = createStageCamera();
    const startedMs = performance.now();
    let lastMs = startedMs;
    let raf = 0;
    const animate = (nowMs: number) => {
      raf = requestAnimationFrame(animate);
      // 0.05 だと低fpsの環境でモーションが実時間より遅れる（曲とズレる）。0.25 まで許す。
      const dt = Math.min((nowMs - lastMs) / 1000, 0.25);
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
        if (targetChunk !== learnedStream.activeChunk) {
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
          const meanX = activeRoot.x.reduce((s, v) => s + v, 0) / n;
          const meanZ = activeRoot.z.reduce((s, v) => s + v, 0) / n;
          const rawX = activeRoot.x[idx] + (activeRoot.x[j] - activeRoot.x[idx]) * a - meanX;
          const rawY = activeRoot.y[idx] + (activeRoot.y[j] - activeRoot.y[idx]) * a - learnedStream.baseHipsY;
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

      robotRoot.position.set(stageX, PLATFORM_TOP + stageY, stageZ);
      robotRoot.rotation.y = baseYaw;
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
      spotA.intensity = 55 + pulse * 45;
      spotB.intensity = 40 + pulse * 35;
      platformMat.emissiveIntensity = 0.35 + pulse * 0.9;
      ring.scale.setScalar(1 + pulse * 0.012);
      innerRing.rotation.z = t * 0.12;
      particles.rotation.y = reduceMotion ? 0 : t * 0.02;

      const intro = startedAt < 0 ? 0 : Math.min(1, (nowMs / 1000 - startedAt) / 1.6);
      const ease = 1 - Math.pow(1 - intro, 3);
      updateStageCamera(camera, stageCam, {
        dt,
        mode,
        fixed: camFixedRef.current,
        reduceMotion,
        baseRadius,
        introEase: ease,
        pulse,
        targetX: stageX,
        targetY: stageY,
        targetZ: stageZ,
      });

      const rhythm = audio.getPhase();
      hybridHead?.update({
        audioLevel: geminiOutLevelRef.current,
        smile: f.presentRef.current ? f.expressionRef.current.smile : 0,
        surprised: f.presentRef.current ? f.expressionRef.current.surprised : 0,
        dancing: mode === "dance",
        danceBeat: rhythm.playing ? rhythm.bar * 4 + rhythm.beat + rhythm.phase : undefined,
        danceMood: danceCue.style,
        danceEnergy: danceCue.energy,
      });
      composer.render();
    };
    raf = requestAnimationFrame(animate);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
      hybridHead?.dispose();
      hybridHead = null;
      audio.dispose();
      composer.dispose();
      pmrem.dispose();
      scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh || obj instanceof THREE.Points || obj instanceof THREE.Line) {
          obj.geometry?.dispose();
          const material = obj.material;
          const list = Array.isArray(material) ? material : [material];
          const mapKeys = ["map", "normalMap", "roughnessMap", "metalnessMap", "emissiveMap", "aoMap"] as const;
          for (const m of list) {
            const textures = m as unknown as Record<string, THREE.Texture | undefined>;
            for (const key of mapKeys) textures[key]?.dispose();
            m.dispose();
          }
        }
      });
      renderer.dispose();
      renderer.domElement.remove();
      apiRef.current = null;
    };
  }, []);

  const talkConnected = gemini.state === "listening" || gemini.state === "speaking";
  const talkConnecting = gemini.state === "connecting";
  const micOn = talkConnected && gemini.micActive;

  // MediaPipe 人感ゲート付き 1FPS 映像ストリーミング（前に人がいる時だけ Gemini Live へ送信）
  useEffect(() => {
    if (!visionOn) {
      setVisionStatus("off");
      return;
    }
    if (!face.ready) {
      setVisionStatus("loading");
      return;
    }
    const tick = () => {
      const video = face.videoRef.current;
      if (!video) return;
      const gateActive = face.detectorReadyRef.current;
      const personPresent = gateActive ? face.presentRef.current : true;
      if (!talkConnected) {
        setVisionStatus(personPresent ? "local" : "standby");
        return;
      }
      if (!personPresent) {
        setVisionStatus("standby");
        return;
      }
      const jpeg = captureFrame(video, 512, 0.72);
      if (jpeg && gemini.sendVideoFrame(jpeg)) {
        setVisionStatus("streaming");
      }
    };
    const first = window.setTimeout(tick, 250);
    const id = window.setInterval(tick, 1000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(id);
    };
  }, [
    visionOn,
    face.ready,
    face.videoRef,
    face.detectorReadyRef,
    face.presentRef,
    talkConnected,
    gemini.sendVideoFrame,
  ]);

  // カメラ小窓のドラッグ位置を localStorage から復元
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem("mirage.vision.pos");
      if (!raw) return;
      const parsed = JSON.parse(raw) as { x?: number; y?: number };
      if (typeof parsed.x === "number" && typeof parsed.y === "number") {
        setVisionPos({
          x: Math.max(8, Math.min(window.innerWidth - 180, parsed.x)),
          y: Math.max(8, Math.min(window.innerHeight - 60, parsed.y)),
        });
      }
    } catch {
      /* ignore */
    }
  }, []);

  const startVisionDrag = (e: React.PointerEvent<HTMLElement>) => {
    if ((e.target as HTMLElement).closest("button")) return;
    const el = visionHudRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    visionDragRef.current = {
      offsetX: e.clientX - rect.left,
      offsetY: e.clientY - rect.top,
      w: rect.width,
      h: rect.height,
    };
    setVisionDragging(true);
    const onMove = (ev: PointerEvent) => {
      const d = visionDragRef.current;
      if (!d) return;
      const maxX = Math.max(8, window.innerWidth - d.w - 8);
      const maxY = Math.max(8, window.innerHeight - d.h - 8);
      const x = Math.round(Math.max(8, Math.min(maxX, ev.clientX - d.offsetX)));
      const y = Math.round(Math.max(8, Math.min(maxY, ev.clientY - d.offsetY)));
      setVisionPos({ x, y });
    };
    const onUp = () => {
      visionDragRef.current = null;
      setVisionDragging(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      const hud = visionHudRef.current;
      if (hud) {
        const r = hud.getBoundingClientRect();
        try {
          window.localStorage.setItem(
            "mirage.vision.pos",
            JSON.stringify({ x: Math.round(r.left), y: Math.round(r.top) }),
          );
        } catch {
          /* ignore */
        }
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const connectWithMemory = async () => {
    let hotPrompt: string | undefined;
    try {
      const res = await fetch("/api/mirage/memory", {
        cache: "no-store",
        signal: AbortSignal.timeout(2000),
      });
      if (res.ok) {
        const data = (await res.json()) as { hotPrompt?: string };
        if (data.hotPrompt?.trim()) hotPrompt = data.hotPrompt;
      }
    } catch {
      /* メモリ取得失敗時は通常接続へフォールバック */
    }
    await gemini.connect(hotPrompt);
  };

  geminiLogRef.current = gemini.log.map((entry) => ({ role: entry.role, text: entry.text }));
  geminiOutLevelRef.current = gemini.outLevel;

  const compileSessionMemory = useCallback(
    async (opts?: { auto?: boolean }) => {
      if (memoryCompilingRef.current) return;
      const transcript = geminiLogRef.current;
      const playedSongs = [...playedSongsRef.current];
      if (transcript.length < 2 && playedSongs.length === 0) return;

      const sig = `${transcript.length}:${playedSongs.length}`;
      if (opts?.auto && lastAutoAttemptSigRef.current === sig) return;
      if (opts?.auto) lastAutoAttemptSigRef.current = sig;

      memoryCompilingRef.current = true;
      setMemoryCompiling(true);
      try {
        const res = await fetch("/api/mirage/memory", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "compile_session",
            transcript: transcript.slice(-200),
            playedSongs,
          }),
          keepalive: true,
        });
        if (res.ok) {
          const data = (await res.json()) as {
            changed?: boolean;
            summary?: string;
            provider?: string;
          };
          if (data.provider === "none") {
            setLastMemoryNote("記憶コンパイラに接続できなかったためログを保持しました");
            return;
          }
          gemini.resetTranscript();
          playedSongsRef.current = [];
          setPlayedSongsCount(0);
          lastAutoAttemptSigRef.current = "";
          if (data.changed) {
            setMemoryVersion((v) => v + 1);
            setLastMemoryNote(data.summary || "会話から記憶を更新しました");
          }
        }
      } catch {
        /* ignore background compile errors */
      } finally {
        memoryCompilingRef.current = false;
        setMemoryCompiling(false);
      }
    },
    [gemini.resetTranscript],
  );

  // 会話や曲リクエストのあと 30 秒静かになったら裏で自動整理
  useEffect(() => {
    if (gemini.log.length < 2 && playedSongsCount === 0) return;
    const timer = window.setTimeout(() => {
      void compileSessionMemory({ auto: true });
    }, 30_000);
    return () => window.clearTimeout(timer);
  }, [gemini.log.length, playedSongsCount, compileSessionMemory]);

  // タイムアウトやエラー等で接続が切れたときも未保存の記憶を自動整理
  useEffect(() => {
    const prev = prevGeminiStateRef.current;
    prevGeminiStateRef.current = gemini.state;
    const wasActive = prev !== "disconnected" && prev !== "error";
    const nowEnded = gemini.state === "disconnected" || gemini.state === "error";
    if (wasActive && nowEnded) {
      void compileSessionMemory({ auto: true });
    }
  }, [gemini.state, compileSessionMemory]);

  // タブを閉じる・リロードする瞬間にも keepalive で未保存ログを送信
  useEffect(() => {
    const onPageHide = () => {
      if (memoryCompilingRef.current) return;
      const transcript = geminiLogRef.current;
      const playedSongs = [...playedSongsRef.current];
      if (transcript.length < 2 && playedSongs.length === 0) return;
      memoryCompilingRef.current = true;
      try {
        void fetch("/api/mirage/memory", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "compile_session",
            transcript: transcript.slice(-200),
            playedSongs,
          }),
          keepalive: true,
        });
      } catch {
        /* ignore */
      }
    };
    window.addEventListener("pagehide", onPageHide);
    return () => window.removeEventListener("pagehide", onPageHide);
  }, []);

  const startSession = () => {
    if (startedRef.current) return;
    startedRef.current = true;
    setStarted(true);
    setMcError(null);
    setClipLabel("IDLE");
    setShow((s) => ({ ...s, mode: "idle", playing: false }));
    triggerSingleGpuWarmup();
    apiRef.current?.start();
    void connectWithMemory().catch((e) => setMcError((e as Error).message));
  };

  const toggleTalk = () => {
    setMcError(null);
    if (micOn || talkConnecting) {
      gemini.disconnect();
      void compileSessionMemory();
    } else {
      triggerSingleGpuWarmup();
      void connectWithMemory().catch((e) => setMcError((e as Error).message));
    }
  };

  const handleVoiceSelect = async (voiceId: string, opts?: { audition?: boolean }) => {
    setMcError(null);
    setMcLine("");
    try {
      await gemini.setVoice(voiceId, {
        reconnect: true,
        auditionText: opts?.audition
          ? "（ツールは呼ばずに声だけで1〜2文で挨拶して）声を変えてみたよ。MIRAGEのステージへようこそ、この声の雰囲気どうかな？"
          : undefined,
      });
    } catch (e) {
      setMcError((e as Error).message);
    }
  };

  const toggleMute = () => {
    const value = !muted;
    setMuted(value);
    apiRef.current?.setMuted(value);
    gemini.setMuted(value);
  };

  // テキストで「何をしてほしいか」を指示する（曲で踊る / 単発の動きを作る）
  const sendMotion = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const text = motionPrompt.trim();
    if (!text || generating) return;
    setGenerating(true);
    setLastMotion(text);
    const isDanceReq = promptMode === "dance" || /^https?:\/\//i.test(text) || /踊って|ダンス/.test(text);
    if (isDanceReq) {
      const cleaned = text.replace(/(を|で)?(踊って|ダンスして)(ください|ね)?$/u, "").trim() || text;
      recordPlayedSong(cleaned);
      await apiRef.current?.learnDance(cleaned);
    } else {
      await apiRef.current?.generateMotion(text, motionSeconds);
    }
    setGenerating(false);
  };

  const mcText = cleanMc(mcLine);
  const mcCaption =
    mcError ??
    (mcText ||
      (gemini.state === "connecting"
        ? "MIRAGE is tuning in…"
        : gemini.state === "error"
          ? "MC OFFLINE — stage only"
          : ""));

  return (
    <div className={`dj ${started ? "is-started" : ""}`}>
      <div className="dj-canvas" ref={hostRef} />

      <header className="dj-top">
        <div className="dj-brand">
          <a className="dj-brand-mark" href="/">
            MIRAGE
          </a>
          <span className="dj-brand-sub">REAL-TIME DANCE STAGE</span>
        </div>
        <div className="dj-top-right">
          <span className="dj-live">
            <i />
            {gemini.state === "speaking"
              ? "SPEAKING"
              : gemini.state === "listening"
                ? "LISTENING"
                : "LIVE"}
          </span>
          <button
            className="dj-icon"
            onClick={toggleTalk}
            disabled={talkConnecting}
            aria-label={micOn ? "会話を終了" : "会話を開始"}
          >
            {talkConnecting ? "CONNECTING…" : micOn ? "MIC ON" : "MIC OFF"}
          </button>
          <VoiceSelector
            currentVoice={gemini.voice}
            isSpeaking={gemini.state === "speaking"}
            isConnecting={talkConnecting}
            onSelectVoice={handleVoiceSelect}
          />
          <button
            type="button"
            className={`dj-icon ${visionOn ? "is-vision-on" : ""}`}
            onClick={() => setVisionOn((v) => !v)}
            aria-pressed={visionOn}
            aria-label={visionOn ? "カメラ視覚をオフにする" : "カメラ視覚をオンにする"}
            title="カメラ映像を1FPSでGemini Liveへ送信（MediaPipe人感ゲート＆60fps視線追従付き）"
          >
            {visionOn
              ? visionStatus === "streaming"
                ? "VISION: LIVE"
                : visionStatus === "standby"
                  ? "VISION: STANDBY"
                  : "VISION: ON"
              : "VISION: OFF"}
          </button>
          <button
            type="button"
            className={`dj-icon ${head3dgsOn ? "is-vision-on" : ""}`}
            onClick={() => {
              const next = !head3dgsOn;
              setHead3dgsOn(next);
              apiRef.current?.setHead3dgs(next);
            }}
            aria-pressed={head3dgsOn}
            title="PBR 5本指ボディ × 3DGS RE:4級ヘッドのハイブリッド表示を切り替え"
          >
            {head3dgsStatus === "loading"
              ? "3DGS HEAD…"
              : head3dgsOn
                ? "3DGS HEAD: ON"
                : "3DGS HEAD: OFF"}
          </button>
          <MemoryPanel
            version={memoryVersion}
            hasTranscript={gemini.log.length >= 2 || playedSongsCount > 0}
            compiling={memoryCompiling}
            lastSavedNote={lastMemoryNote}
            onCompileNow={() => compileSessionMemory()}
          />
          <button
            className="dj-icon"
            onClick={async () => {
              setGenerating(true);
              await apiRef.current?.generateMotion("walk");
              setGenerating(false);
            }}
            disabled={generating}
            aria-label="生成した歩行を再生"
            title="テキストから動きを生成（walk）"
          >
            {generating ? "GENERATING…" : "GENERATE"}
          </button>
          <button
            className="dj-icon"
            onClick={() => (show.playing ? apiRef.current?.stopMusic(1) : apiRef.current?.playTrack("neon"))}
            aria-label={show.playing ? "音楽を止める" : "音楽をかける"}
          >
            {show.playing ? "STOP MUSIC" : "PLAY MUSIC"}
          </button>
          <button
            className="dj-icon"
            onClick={() => setCamFixed((v) => !v)}
            aria-label={camFixed ? "カメラを自動切替にする" : "カメラを正面固定にする"}
          >
            {camFixed ? "CAM: FRONT" : "CAM: AUTO"}
          </button>
          <button className="dj-icon" onClick={toggleMute} aria-label={muted ? "音を出す" : "音を消す"}>
            {muted ? "SOUND OFF" : "SOUND ON"}
          </button>
        </div>
      </header>

      <aside className="dj-readout" aria-live="polite">
        <span className="dj-readout-label">NOW / {clipLabel}</span>
        <strong className="dj-readout-clip">{show.mode.toUpperCase()}</strong>
        <span className="dj-readout-bpm">
          {show.trackName} · {show.bpm} BPM · {show.section.toUpperCase()}/{show.style.toUpperCase()}{" "}
          {Math.round(show.energy * 100)}
        </span>
      </aside>

      {mcCaption && (
        <p className="dj-subtitle" aria-live="polite">
          {mcCaption}
        </p>
      )}

      {visionOn && (
        <aside
          ref={visionHudRef}
          className={`dj-vision-hud ${visionPreviewOpen ? "" : "is-collapsed"} ${visionDragging ? "is-dragging" : ""}`}
          style={visionPos ? { left: visionPos.x, top: visionPos.y, bottom: "auto" } : undefined}
          onPointerDown={startVisionDrag}
          aria-label="カメラ視覚モニター（ドラッグで移動可能）"
          title="ドラッグで移動できます"
        >
          <div className="dj-vision-bar">
            <span className={`dj-vision-dot is-${visionStatus}`} />
            <span className="dj-vision-label">
              {face.error
                ? "CAM ERROR"
                : visionStatus === "streaming"
                  ? "LIVE 1FPS · PERSON"
                  : visionStatus === "local"
                    ? "EYE TRACK · MIC OFF"
                    : visionStatus === "standby"
                      ? "STANDBY · NO PERSON"
                      : "STARTING CAM…"}
            </span>
            <button
              type="button"
              className="dj-vision-mini"
              onClick={() => setVisionPreviewOpen((v) => !v)}
              title={visionPreviewOpen ? "小窓を折りたたむ" : "小窓を表示"}
            >
              {visionPreviewOpen ? "−" : "+"}
            </button>
          </div>
          <video
            ref={face.videoRef}
            playsInline
            muted
            className={`dj-vision-video ${visionPreviewOpen ? "" : "is-hidden"}`}
          />
          {face.error && <p className="dj-vision-err">{face.error}</p>}
        </aside>
      )}

      {started && (
        <form className="dj-chat" onSubmit={sendMotion}>
          <p className="dj-chat-log">
            {learnedSource ? (
              <>
                元動画:{" "}
                <a
                  href={learnedSource.url}
                  target="_blank"
                  rel="noreferrer"
                  style={{ color: "#5ee7ff", textDecoration: "underline" }}
                >
                  {learnedSource.title} ↗
                </a>
              </>
            ) : lastMotion ? (
              `> ${lastMotion}`
            ) : (
              "何をしてほしい？（曲名・YouTube URL・してほしい動きを入力）"
            )}
          </p>
          <div className="dj-chat-row">
            <button
              type="button"
              onClick={() => setPromptMode((m) => (m === "dance" ? "motion" : "dance"))}
              disabled={generating}
              title="モード切替: 曲で踊る / 単発の動きを作る"
            >
              {promptMode === "dance" ? "曲で踊る" : "動きを作る"}
            </button>
            <input
              value={motionPrompt}
              onFocus={() => {
                if (promptMode === "dance") triggerSingleGpuWarmup();
              }}
              onChange={(event) => setMotionPrompt(event.target.value)}
              placeholder={
                promptMode === "dance"
                  ? "曲名やYouTube URL（例: iKON LOVE SCENARIO）"
                  : "してほしい動き（例: a person jumping）"
              }
              aria-label="MIRAGEへのお願い"
              maxLength={200}
            />
            {promptMode === "motion" && (
              <button
                type="button"
                onClick={() => setMotionSeconds((s) => (s === 3 ? 5 : s === 5 ? 8 : 3))}
                disabled={generating}
                title="生成モーションの秒数を切り替え（3s / 5s / 8s）"
              >
                {motionSeconds}s
              </button>
            )}
            <button type="submit" disabled={generating}>
              {generating ? "準備中…" : "お願いする"}
            </button>
          </div>
        </form>
      )}

      <div className={`dj-start ${started ? "is-hidden" : ""}`}>
        <div className="dj-start-inner">
          <p className="dj-kicker">MIRAGE LAB / 2026</p>
          <h1>
            MIRAGE
            <span>DANCE STAGE</span>
          </h1>
          <p className="dj-start-copy">PLEASE TURN UP THE VOLUME.</p>
          <button onClick={startSession}>START SESSION</button>
          <small>SOUND WILL PLAY / HEADPHONES RECOMMENDED</small>
        </div>
      </div>
    </div>
  );
}
