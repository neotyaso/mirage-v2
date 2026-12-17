"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { loadMixamoRig } from "@/src/dance/mixamo";
import {
  createHybrid3dgsHead,
  type Hybrid3dgsHeadController,
  type HybridDanceMood,
  type HybridExpressionPreset,
} from "@/src/dance/hybrid3dgsHead";

type CameraPresetId = "full" | "face" | "side" | "back" | "hands";
type MotionMode = "Idle" | "Freeze" | "wave" | "Dance";
type BgPreset = "dark" | "gray" | "light";
type ViewerModelId = "hybrid_pbr" | "exavatar_only" | "hybrid_3dgs";

const STANDALONE_PLY_URLS: Record<Exclude<ViewerModelId, "hybrid_pbr">, string> = {
  exavatar_only: "/models/mirage/mirage_exavatar_neutral.ply",
  hybrid_3dgs: "/models/mirage/mirage_hybrid_fullbody.ply",
};

const CAMERA_PRESETS: Record<
  CameraPresetId,
  { label: string; pos: [number, number, number]; target: [number, number, number] }
> = {
  full: { label: "全身", pos: [0, 1.05, 2.55], target: [0, 0.92, 0] },
  face: { label: "顔アップ", pos: [0, 1.60, 0.62], target: [0, 1.56, 0.02] },
  side: { label: "横顔", pos: [0.68, 1.58, 0.04], target: [0, 1.56, 0] },
  back: { label: "背面", pos: [0, 1.38, -1.35], target: [0, 1.25, 0] },
  hands: { label: "手元(5本指)", pos: [0.56, 1.02, 0.72], target: [0.34, 0.96, 0.04] },
};

const BG_COLORS: Record<BgPreset, { hex: number; label: string; css: string }> = {
  dark: { hex: 0x090b12, label: "ダーク", css: "#090b12" },
  gray: { hex: 0x2a2d36, label: "ニュートラル", css: "#2a2d36" },
  light: { hex: 0xd9dde6, label: "ライト", css: "#d9dde6" },
};

interface ViewerApi {
  goPreset: (id: CameraPresetId) => void;
  zoomBy: (factor: number) => void;
  setModelMode: (mode: ViewerModelId) => void;
  setHead3dgs: (on: boolean) => void;
  setAdjust: (opts: { dy: number; dz: number; scaleMul: number }) => void;
  setMotion: (mode: MotionMode) => void;
  setBg: (bg: BgPreset) => void;
  setGrid: (on: boolean) => void;
  setAutoRotate: (on: boolean) => void;
}

export function ModelViewerStage() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<ViewerApi | null>(null);

  const [ready, setReady] = useState(false);
  const [modelMode, setModelMode] = useState<ViewerModelId>("hybrid_pbr");
  const [standaloneLoading, setStandaloneLoading] = useState(false);
  const [headStatus, setHeadStatus] = useState<"loading" | "ready" | "error">("loading");
  const [head3dgsOn, setHead3dgsOn] = useState(true);
  const [exprPreset, setExprPreset] = useState<HybridExpressionPreset>("neutral");
  const exprPresetRef = useRef<HybridExpressionPreset>("neutral");
  exprPresetRef.current = exprPreset;
  const [motion, setMotion] = useState<MotionMode>("Idle");
  const motionRef = useRef<MotionMode>("Idle");
  motionRef.current = motion;
  const [danceMood, setDanceMood] = useState<HybridDanceMood>("cool");
  const danceMoodRef = useRef<HybridDanceMood>("cool");
  danceMoodRef.current = danceMood;
  const [bg, setBg] = useState<BgPreset>("dark");
  const [gridOn, setGridOn] = useState(true);
  const [autoRotate, setAutoRotate] = useState(false);
  const [panelOpen, setPanelOpen] = useState(true);
  const [activePreset, setActivePreset] = useState<CameraPresetId>("full");

  // 頭部のリアルタイム微調整（単位: m / 倍率）
  const [dy, setDy] = useState(0);
  const [dz, setDz] = useState(0);
  const [scaleMul, setScaleMul] = useState(1);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let disposed = false;
    let raf = 0;

    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(host.clientWidth || window.innerWidth, host.clientHeight || window.innerHeight);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(BG_COLORS.dark.hex);

    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.36;

    const camera = new THREE.PerspectiveCamera(
      36,
      (host.clientWidth || window.innerWidth) / (host.clientHeight || window.innerHeight),
      0.05,
      50,
    );
    camera.position.set(...CAMERA_PRESETS.full.pos);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(...CAMERA_PRESETS.full.target);
    controls.enableDamping = true;
    controls.dampingFactor = 0.07;
    controls.enablePan = true;
    controls.panSpeed = 0.8;
    controls.zoomSpeed = 1.1;
    controls.minDistance = 0.22;
    controls.maxDistance = 5.5;
    controls.maxPolarAngle = Math.PI * 0.92;
    controls.autoRotateSpeed = 1.6;
    controls.update();

    // スタジオ3点ライティング（3DGS頭部と調和する引き締まった RE:4 陰影）
    const hemi = new THREE.HemisphereLight(0xeef4ff, 0x1a1e2a, 0.5);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff5ec, 1.75);
    keyLight.position.set(1.8, 3.0, 2.4);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(2048, 2048);
    keyLight.shadow.bias = -0.0004;
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0xc7dcff, 0.55);
    fillLight.position.set(-2.2, 1.8, 1.4);
    scene.add(fillLight);

    const rimLight = new THREE.DirectionalLight(0xd8e4ff, 1.25);
    rimLight.position.set(0.2, 2.4, -2.5);
    scene.add(rimLight);

    // 床グリッド＋ソフト影受け床
    const grid = new THREE.GridHelper(6, 24, 0x3b445c, 0x1e2433);
    grid.position.y = 0.001;
    scene.add(grid);

    const shadowFloor = new THREE.Mesh(
      new THREE.CircleGeometry(2.6, 48),
      new THREE.ShadowMaterial({ opacity: 0.35 }),
    );
    shadowFloor.rotation.x = -Math.PI / 2;
    shadowFloor.receiveShadow = true;
    scene.add(shadowFloor);

    // カメラプリセット補間状態
    let lerpCamPos: THREE.Vector3 | null = null;
    let lerpTarget: THREE.Vector3 | null = null;
    const stopLerp = () => {
      lerpCamPos = null;
      lerpTarget = null;
    };
    controls.addEventListener("start", stopLerp);

    let mixer: THREE.AnimationMixer | null = null;
    let actions = new Map<string, THREE.AnimationAction>();
    let activeAction: THREE.AnimationAction | null = null;
    let frozen = false;
    let pbrModelRoot: THREE.Object3D | null = null;
    let hybridHead: Hybrid3dgsHeadController | null = null;
    let head3dgsWanted = true;

    // ExAvatar 単体 / 3DGS 合体用の単独 SplatMesh ホスト（足元 y=-0.699m -> y=0、身長 1.848m -> 1.72m に整列）
    const standaloneHost = new THREE.Group();
    standaloneHost.name = "standalone_3dgs_host";
    standaloneHost.visible = false;
    const plyScale = 1.72 / 1.8485;
    standaloneHost.scale.setScalar(plyScale);
    standaloneHost.position.set(0, 0.6991 * plyScale, 0);
    scene.add(standaloneHost);

    const standaloneCache = new Map<string, THREE.Object3D & { dispose?: () => void }>();
    let activeStandaloneKey: string | null = null;
    let sparkReadyPromise: Promise<typeof import("@sparkjsdev/spark")> | null = null;
    const getSpark = () => {
      if (!sparkReadyPromise) sparkReadyPromise = import("@sparkjsdev/spark");
      return sparkReadyPromise;
    };

    const switchModelMode = async (nextMode: ViewerModelId) => {
      if (nextMode === "hybrid_pbr") {
        if (pbrModelRoot) pbrModelRoot.visible = true;
        hybridHead?.setEnabled(head3dgsWanted);
        standaloneHost.visible = false;
        setStandaloneLoading(false);
        return;
      }

      // 単独 3DGS モード（ExAvatar 単体 / 3DGS 合体）
      if (pbrModelRoot) pbrModelRoot.visible = false;
      hybridHead?.setEnabled(false);
      standaloneHost.visible = true;

      for (const [key, obj] of standaloneCache) {
        obj.visible = key === nextMode;
      }
      activeStandaloneKey = nextMode;
      if (standaloneCache.has(nextMode)) {
        setStandaloneLoading(false);
        return;
      }

      setStandaloneLoading(true);
      try {
        const { SplatMesh } = await getSpark();
        if (disposed) return;
        const splat = new SplatMesh({
          url: STANDALONE_PLY_URLS[nextMode],
          onLoad: () => {
            if (disposed) return;
            if (activeStandaloneKey === nextMode) setStandaloneLoading(false);
          },
        });
        splat.frustumCulled = false;
        splat.visible = activeStandaloneKey === nextMode;
        standaloneHost.add(splat);
        standaloneCache.set(
          nextMode,
          splat as unknown as THREE.Object3D & { dispose?: () => void },
        );
      } catch (e) {
        console.error("[ModelViewer] Standalone PLY load failed:", e);
        if (!disposed) setStandaloneLoading(false);
      }
    };

    const switchMotion = (mode: MotionMode) => {
      if (mode === "Freeze") {
        frozen = true;
        return;
      }
      frozen = false;
      const next =
        mode === "Dance"
          ? (actions.get("House_Dancing") ??
            actions.get("Twist_Dance") ??
            actions.get("Robot_Hip_Hop_Dance") ??
            actions.get("Idle") ??
            null)
          : (actions.get(mode) ??
            actions.get(mode.toLowerCase()) ??
            actions.get("Idle") ??
            null);
      if (!next) return;
      if (activeAction && activeAction !== next) {
        activeAction.fadeOut(0.25);
      }
      next.reset().fadeIn(0.25).play();
      activeAction = next;
    };

    loadMixamoRig(new GLTFLoader())
      .then((rig) => {
        if (disposed) return;
        pbrModelRoot = rig.model;
        scene.add(rig.model);
        mixer = rig.mixer;
        actions = rig.actions;

        hybridHead = createHybrid3dgsHead({
          renderer,
          scene,
          model: rig.model,
          initialEnabled: true,
          onStatusChange: (s) => {
            if (!disposed) setHeadStatus(s);
          },
        });

        switchMotion("Idle");
        setReady(true);

        // URL パラメータ ?show=exavatar で初期表示切替可能
        const showParam = new URLSearchParams(window.location.search).get("show");
        if (showParam === "exavatar") {
          setModelMode("exavatar_only");
          void switchModelMode("exavatar_only");
        } else if (showParam === "hybrid3dgs") {
          setModelMode("hybrid_3dgs");
          void switchModelMode("hybrid_3dgs");
        }
      })
      .catch((err) => {
        console.error("[ModelViewer] loadMixamoRig failed:", err);
      });

    apiRef.current = {
      goPreset: (id) => {
        const p = CAMERA_PRESETS[id];
        lerpCamPos = new THREE.Vector3(...p.pos);
        lerpTarget = new THREE.Vector3(...p.target);
      },
      zoomBy: (factor) => {
        stopLerp();
        const dir = camera.position.clone().sub(controls.target);
        const nextLen = THREE.MathUtils.clamp(
          dir.length() * factor,
          controls.minDistance,
          controls.maxDistance,
        );
        dir.setLength(nextLen);
        camera.position.copy(controls.target).add(dir);
        controls.update();
      },
      setModelMode: (nextMode) => {
        void switchModelMode(nextMode);
      },
      setHead3dgs: (on) => {
        head3dgsWanted = on;
        hybridHead?.setEnabled(on);
      },
      setAdjust: (opts) => hybridHead?.setAdjust(opts),
      setMotion: switchMotion,
      setBg: (preset) => {
        scene.background = new THREE.Color(BG_COLORS[preset].hex);
      },
      setGrid: (on) => {
        grid.visible = on;
      },
      setAutoRotate: (on) => {
        controls.autoRotate = on;
      },
    };

    const onResize = () => {
      const w = host.clientWidth || window.innerWidth;
      const h = host.clientHeight || window.innerHeight;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener("resize", onResize);

    let last = performance.now();
    const animate = (now: number) => {
      if (disposed) return;
      raf = requestAnimationFrame(animate);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;

      if (mixer && !frozen) {
        mixer.update(dt);
      }

      if (lerpCamPos && lerpTarget) {
        const k = 1 - Math.exp(-8 * dt);
        camera.position.lerp(lerpCamPos, k);
        controls.target.lerp(lerpTarget, k);
        if (camera.position.distanceTo(lerpCamPos) < 0.005 && controls.target.distanceTo(lerpTarget) < 0.005) {
          camera.position.copy(lerpCamPos);
          controls.target.copy(lerpTarget);
          stopLerp();
        }
      }

      controls.update();
      hybridHead?.update({
        preset: exprPresetRef.current,
        dancing: motionRef.current === "Dance",
        danceMood: danceMoodRef.current,
      });
      renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(animate);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      controls.removeEventListener("start", stopLerp);
      controls.dispose();
      for (const obj of standaloneCache.values()) {
        standaloneHost.remove(obj);
        obj.dispose?.();
      }
      standaloneCache.clear();
      scene.remove(standaloneHost);
      hybridHead?.dispose();
      hybridHead = null;
      pmrem.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      apiRef.current = null;
    };
  }, []);

  const applyPreset = useCallback((id: CameraPresetId) => {
    setActivePreset(id);
    apiRef.current?.goPreset(id);
  }, []);

  const updateAdjust = useCallback((nextDy: number, nextDz: number, nextScale: number) => {
    setDy(nextDy);
    setDz(nextDz);
    setScaleMul(nextScale);
    apiRef.current?.setAdjust({ dy: nextDy, dz: nextDz, scaleMul: nextScale });
  }, []);

  return (
    <div
      style={{
        position: "relative",
        width: "100vw",
        height: "100vh",
        overflow: "hidden",
        background: BG_COLORS[bg].css,
        color: "#f1f5f9",
        fontFamily: "system-ui, -apple-system, sans-serif",
        userSelect: "none",
      }}
    >
      {/* 3D Canvas */}
      <div ref={hostRef} style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }} />

      {/* Top Bar */}
      <div
        style={{
          position: "fixed",
          top: 14,
          left: 16,
          right: 16,
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 12,
          zIndex: 20,
          pointerEvents: "none",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            padding: "8px 14px",
            borderRadius: 12,
            background: "rgba(10, 12, 20, 0.76)",
            backdropFilter: "blur(12px)",
            border: "1px solid rgba(255,255,255,0.14)",
            pointerEvents: "auto",
          }}
        >
          <span style={{ fontWeight: 700, letterSpacing: "0.08em", fontSize: 13 }}>
            MIRAGE // HYBRID MODEL VIEWER
          </span>
          <span
            style={{
              fontSize: 11,
              padding: "2px 8px",
              borderRadius: 999,
              background:
                ready && headStatus === "ready"
                  ? "rgba(52, 211, 153, 0.18)"
                  : "rgba(251, 191, 36, 0.18)",
              color: ready && headStatus === "ready" ? "#6ee7b7" : "#fcd34d",
            }}
          >
            {ready && headStatus === "ready" ? "PBR BODY × 3DGS HEAD" : "Loading…"}
          </span>
        </div>

        <div style={{ display: "flex", gap: 8, pointerEvents: "auto" }}>
          <button
            type="button"
            onClick={() => setPanelOpen((v) => !v)}
            style={{
              padding: "7px 12px",
              borderRadius: 10,
              background: "rgba(10, 12, 20, 0.76)",
              border: "1px solid rgba(255,255,255,0.16)",
              color: "#e2e8f0",
              fontSize: 12,
              cursor: "pointer",
            }}
          >
            {panelOpen ? "パネル非表示" : "調整パネル"}
          </button>
          <Link
            href="/dance"
            style={{
              padding: "7px 12px",
              borderRadius: 10,
              background: "rgba(10, 12, 20, 0.76)",
              border: "1px solid rgba(255,255,255,0.16)",
              color: "#e2e8f0",
              fontSize: 12,
              textDecoration: "none",
            }}
          >
            /dance
          </Link>
          <Link
            href="/head"
            style={{
              padding: "7px 12px",
              borderRadius: 10,
              background: "rgba(10, 12, 20, 0.76)",
              border: "1px solid rgba(255,255,255,0.16)",
              color: "#e2e8f0",
              fontSize: 12,
              textDecoration: "none",
            }}
          >
            /head
          </Link>
        </div>
      </div>

      {/* Right Control Panel */}
      {panelOpen && (
        <aside
          style={{
            position: "fixed",
            top: 66,
            right: 16,
            width: 248,
            padding: 14,
            borderRadius: 14,
            background: "rgba(10, 12, 20, 0.80)",
            backdropFilter: "blur(14px)",
            border: "1px solid rgba(255,255,255,0.14)",
            display: "flex",
            flexDirection: "column",
            gap: 14,
            zIndex: 20,
            fontSize: 12,
          }}
        >
          {/* Model Selector */}
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ opacity: 0.7, fontWeight: 600 }}>
              モデル切替 {standaloneLoading ? "（読込中…）" : ""}
            </div>
            {(
              [
                ["hybrid_pbr", "ハイブリッド (PBR 5本指 + 3DGS顔)"],
                ["exavatar_only", "ExAvatar 学習単体 (167k点)"],
                ["hybrid_3dgs", "3DGS 全身合体 (126k点)"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setModelMode(id);
                  apiRef.current?.setModelMode(id);
                }}
                style={{
                  padding: "7px 9px",
                  borderRadius: 8,
                  textAlign: "left",
                  border: "1px solid rgba(255,255,255,0.16)",
                  cursor: "pointer",
                  fontWeight: modelMode === id ? 600 : 400,
                  background:
                    modelMode === id ? "rgba(52, 211, 153, 0.25)" : "rgba(255,255,255,0.05)",
                  color: modelMode === id ? "#a7f3d0" : "#cbd5e1",
                }}
              >
                {label}
              </button>
            ))}
          </div>

          {/* 3DGS Head Toggle (Hybrid PBR only) */}
          {modelMode === "hybrid_pbr" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ opacity: 0.7, fontWeight: 600 }}>表示モード</div>
              <button
                type="button"
                onClick={() => {
                  const next = !head3dgsOn;
                  setHead3dgsOn(next);
                  apiRef.current?.setHead3dgs(next);
                }}
                style={{
                  padding: "8px 10px",
                  borderRadius: 9,
                  border: "1px solid rgba(255,255,255,0.18)",
                  cursor: "pointer",
                  fontWeight: 600,
                  background: head3dgsOn ? "rgba(59, 130, 246, 0.35)" : "rgba(255,255,255,0.06)",
                  color: head3dgsOn ? "#bfdbfe" : "#cbd5e1",
                }}
              >
                {head3dgsOn ? "3DGS HEAD: ON（RE:4級）" : "3DGS HEAD: OFF（旧GLB）"}
              </button>
              {head3dgsOn && (
                <div style={{ display: "flex", flexDirection: "column", gap: 5, marginTop: 4 }}>
                  <div style={{ opacity: 0.7, fontWeight: 600 }}>3DGS 表情テスト（60fps）</div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                    {(
                      [
                        ["neutral", "通常"],
                        ["smile", "笑顔"],
                        ["talk_demo", "口パク"],
                        ["wink", "ウィンク"],
                        ["surprised", "驚き"],
                        ["brow_up", "眉上げ"],
                        ["brow_one", "片眉クイッ"],
                        ["cool", "キリッ"],
                        ["sad", "困り眉"],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setExprPreset(id)}
                        style={{
                          padding: "5px 8px",
                          borderRadius: 7,
                          border: "1px solid rgba(255,255,255,0.14)",
                          cursor: "pointer",
                          fontSize: 11,
                          background:
                            exprPreset === id ? "rgba(167, 139, 250, 0.35)" : "rgba(255,255,255,0.05)",
                          color: exprPreset === id ? "#ede9fe" : "#cbd5e1",
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Pose / Motion */}
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ opacity: 0.7, fontWeight: 600 }}>ポーズ / モーション</div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
              {(
                [
                  ["Idle", "待機(Idle)"],
                  ["Freeze", "静止(確認用)"],
                  ["wave", "手振り"],
                  ["Dance", "ダンス"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setMotion(id);
                    apiRef.current?.setMotion(id);
                  }}
                  style={{
                    padding: "6px 8px",
                    borderRadius: 8,
                    border: "1px solid rgba(255,255,255,0.14)",
                    cursor: "pointer",
                    background: motion === id ? "rgba(96, 165, 250, 0.3)" : "rgba(255,255,255,0.05)",
                    color: motion === id ? "#dbeafe" : "#cbd5e1",
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            {motion === "Dance" && modelMode === "hybrid_pbr" && head3dgsOn && (
              <div style={{ display: "flex", flexDirection: "column", gap: 5, marginTop: 4 }}>
                <div style={{ fontSize: 11, opacity: 0.72 }}>
                  ダンス自動表情ムード{exprPreset !== "neutral" ? "（表情を通常に戻すと反映）" : ""}
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 5 }}>
                  {(
                    [
                      ["cool", "クール"],
                      ["hype", "盛り上げ"],
                      ["cute", "キュート"],
                      ["chill", "チル"],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => {
                        setDanceMood(id);
                        setExprPreset("neutral");
                      }}
                      style={{
                        padding: "5px 8px",
                        borderRadius: 7,
                        border: "1px solid rgba(255,255,255,0.14)",
                        cursor: "pointer",
                        fontSize: 11,
                        background:
                          danceMood === id && exprPreset === "neutral"
                            ? "rgba(244, 114, 182, 0.34)"
                            : "rgba(255,255,255,0.05)",
                        color: danceMood === id && exprPreset === "neutral" ? "#fce7f3" : "#cbd5e1",
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Head Fine-Tune Sliders */}
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span style={{ opacity: 0.7, fontWeight: 600 }}>3DGS 頭部微調整</span>
              <button
                type="button"
                onClick={() => updateAdjust(0, 0, 1)}
                style={{
                  background: "transparent",
                  border: "none",
                  color: "#93c5fd",
                  fontSize: 11,
                  cursor: "pointer",
                }}
              >
                リセット
              </button>
            </div>
            <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
              <span style={{ opacity: 0.8 }}>上下 Y: {(dy * 100).toFixed(1)} cm</span>
              <input
                type="range"
                min={-0.05}
                max={0.05}
                step={0.002}
                value={dy}
                onChange={(e) => updateAdjust(Number(e.target.value), dz, scaleMul)}
              />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
              <span style={{ opacity: 0.8 }}>前後 Z: {(dz * 100).toFixed(1)} cm</span>
              <input
                type="range"
                min={-0.05}
                max={0.05}
                step={0.002}
                value={dz}
                onChange={(e) => updateAdjust(dy, Number(e.target.value), scaleMul)}
              />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
              <span style={{ opacity: 0.8 }}>サイズ: {scaleMul.toFixed(2)}x</span>
              <input
                type="range"
                min={0.85}
                max={1.15}
                step={0.01}
                value={scaleMul}
                onChange={(e) => updateAdjust(dy, dz, Number(e.target.value))}
              />
            </label>
          </div>

          {/* Environment */}
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ opacity: 0.7, fontWeight: 600 }}>背景 &amp; 表示補助</div>
            <div style={{ display: "flex", gap: 6 }}>
              {(Object.keys(BG_COLORS) as BgPreset[]).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => {
                    setBg(k);
                    apiRef.current?.setBg(k);
                  }}
                  style={{
                    flex: 1,
                    padding: "5px 6px",
                    borderRadius: 7,
                    border: "1px solid rgba(255,255,255,0.14)",
                    cursor: "pointer",
                    fontSize: 11,
                    background: bg === k ? "rgba(96, 165, 250, 0.3)" : "rgba(255,255,255,0.05)",
                    color: "#e2e8f0",
                  }}
                >
                  {BG_COLORS[k].label}
                </button>
              ))}
            </div>
            <div style={{ display: "flex", gap: 6 }}>
              <button
                type="button"
                onClick={() => {
                  const next = !gridOn;
                  setGridOn(next);
                  apiRef.current?.setGrid(next);
                }}
                style={{
                  flex: 1,
                  padding: "6px 8px",
                  borderRadius: 7,
                  border: "1px solid rgba(255,255,255,0.14)",
                  cursor: "pointer",
                  background: gridOn ? "rgba(52, 211, 153, 0.2)" : "rgba(255,255,255,0.05)",
                  color: "#e2e8f0",
                }}
              >
                グリッド: {gridOn ? "ON" : "OFF"}
              </button>
              <button
                type="button"
                onClick={() => {
                  const next = !autoRotate;
                  setAutoRotate(next);
                  apiRef.current?.setAutoRotate(next);
                }}
                style={{
                  flex: 1,
                  padding: "6px 8px",
                  borderRadius: 7,
                  border: "1px solid rgba(255,255,255,0.14)",
                  cursor: "pointer",
                  background: autoRotate ? "rgba(167, 139, 250, 0.25)" : "rgba(255,255,255,0.05)",
                  color: "#e2e8f0",
                }}
              >
                自動回転: {autoRotate ? "ON" : "OFF"}
              </button>
            </div>
          </div>

          <div style={{ fontSize: 11, opacity: 0.6, lineHeight: 1.5 }}>
            左ドラッグ: 360°回転 / ホイール・ピンチ: ズーム / 右ドラッグ: 平行移動
          </div>
        </aside>
      )}

      {/* Bottom Camera Presets + Zoom Buttons */}
      <div
        style={{
          position: "fixed",
          bottom: 16,
          left: "50%",
          transform: "translateX(-50%)",
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "center",
          gap: 8,
          padding: "9px 14px",
          borderRadius: 16,
          background: "rgba(10, 12, 20, 0.80)",
          backdropFilter: "blur(14px)",
          border: "1px solid rgba(255,255,255,0.14)",
          zIndex: 20,
          maxWidth: "94vw",
        }}
      >
        {(Object.keys(CAMERA_PRESETS) as CameraPresetId[]).map((id) => (
          <button
            key={id}
            type="button"
            onClick={() => applyPreset(id)}
            style={{
              padding: "7px 12px",
              borderRadius: 9,
              border: "1px solid rgba(255,255,255,0.14)",
              cursor: "pointer",
              fontSize: 12,
              fontWeight: activePreset === id ? 600 : 400,
              background:
                activePreset === id ? "rgba(96, 165, 250, 0.32)" : "rgba(255,255,255,0.06)",
              color: activePreset === id ? "#dbeafe" : "#cbd5e1",
            }}
          >
            {CAMERA_PRESETS[id].label}
          </button>
        ))}

        <div style={{ width: 1, height: 22, background: "rgba(255,255,255,0.16)", margin: "0 2px" }} />

        <button
          type="button"
          onClick={() => apiRef.current?.zoomBy(0.75)}
          style={{
            padding: "7px 12px",
            borderRadius: 9,
            border: "1px solid rgba(255,255,255,0.16)",
            cursor: "pointer",
            fontSize: 13,
            fontWeight: 700,
            background: "rgba(255,255,255,0.08)",
            color: "#f8fafc",
          }}
          title="ズームイン"
        >
          ＋ ズーム
        </button>
        <button
          type="button"
          onClick={() => apiRef.current?.zoomBy(1.33)}
          style={{
            padding: "7px 12px",
            borderRadius: 9,
            border: "1px solid rgba(255,255,255,0.16)",
            cursor: "pointer",
            fontSize: 13,
            fontWeight: 700,
            background: "rgba(255,255,255,0.08)",
            color: "#f8fafc",
          }}
          title="ズームアウト"
        >
          － 引く
        </button>
      </div>
    </div>
  );
}
