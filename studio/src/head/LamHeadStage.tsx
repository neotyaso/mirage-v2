"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { FunctionCall, FunctionDeclaration } from "@google/genai";
import { Type } from "@google/genai";
import type {
  GaussianSplatRenderer,
  LamChatState,
  LamExpressionData,
} from "gaussian-splat-renderer-for-lam/build/gaussian-splat-renderer-for-lam.module.js";
import { useGeminiLive, type GeminiState } from "@/src/hooks/useGeminiLive";
import { useFaceDetection } from "@/src/hooks/useFaceDetection";
import { VoiceSelector } from "@/src/dance/VoiceSelector";
import { captureFrame } from "@/src/vision/capture";

type PresetId = "neutral" | "smile" | "talk_demo" | "wink" | "surprised";
type BgMode = "studio" | "transparent";

const HEAD_SYSTEM_PROMPT =
  "あなたはMIRAGE。目の前の相手と至近距離で会話する3DリアルアバターのAIパフォーマー兼DJです。" +
  "日本語で、自然で落ち着いた大人の魅力と親しみやすさを持って短く話します（1文40文字以内）。" +
  "システムプロンプト末尾に【状況・記憶】（LLM Wiki）があるときは、相手の呼び方や好みを自然に会話へ活かします。" +
  "相手から名前・呼び方・好きな曲・好み・「覚えておいて」と言われたら remember_memory を呼びます。" +
  "過去の話題や記憶を聞かれたら recall_memory を呼びます。" +
  "カメラ映像が有効なときは、相手の表情や服装に自然に反応します。見えていないものは推測しません。";

const HEAD_TOOLS: FunctionDeclaration[] = [
  {
    name: "recall_memory",
    description:
      "MIRAGE の LLM Wiki 記憶（wiki/mirage/）から過去のエピソード・好み・曲履歴を検索・読み込みする。",
    parameters: {
      type: Type.OBJECT,
      properties: {
        page: {
          type: Type.STRING,
          description: "読むページ名（owner-profile / stage-memories / persona-and-voice / memory-index）",
        },
        query: {
          type: Type.STRING,
          description: "記憶ページを横断検索するキーワード",
        },
      },
    },
  },
  {
    name: "remember_memory",
    description:
      "相手の名前・呼び方・好み・約束など覚えておきたい情報を MIRAGE の LLM Wiki に保存する。",
    parameters: {
      type: Type.OBJECT,
      properties: {
        category: {
          type: Type.STRING,
          description: "owner / stage / persona のいずれか",
        },
        fact: {
          type: Type.STRING,
          description: "記憶する内容（簡潔な日本語）",
        },
      },
      required: ["fact"],
    },
  },
];

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function mapGeminiToChatState(state: GeminiState, demoTalk: boolean): LamChatState {
  if (demoTalk) return "Responding";
  switch (state) {
    case "listening":
      return "Listening";
    case "speaking":
      return "Responding";
    case "connecting":
      return "Thinking";
    default:
      return "Idle";
  }
}

export function LamHeadStage() {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const rendererRef = useRef<GaussianSplatRenderer | null>(null);

  const [loadPct, setLoadPct] = useState(0);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [preset, setPreset] = useState<PresetId>("neutral");
  const [bgMode, setBgMode] = useState<BgMode>("studio");
  const [cameraOn, setCameraOn] = useState(false);
  const [hotMemory, setHotMemory] = useState("");
  const [memoryStatus, setMemoryStatus] = useState("読み込み中…");

  const presetRef = useRef<PresetId>("neutral");
  const geminiStateRef = useRef<GeminiState>("disconnected");
  const outLevelRef = useRef(0);
  const smoothedAudioRef = useRef(0);
  const blinkStateRef = useRef({ nextAt: 2.8, startAt: -1, duration: 0.16 });
  const cameraOnRef = useRef(false);
  const compiledCountRef = useRef(0);

  presetRef.current = preset;
  cameraOnRef.current = cameraOn;

  const face = useFaceDetection(cameraOn);

  // Hot Memory 読み込み
  const reloadMemory = useCallback(async () => {
    try {
      const res = await fetch("/api/mirage/memory", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { ok?: boolean; hotPrompt?: string };
      if (data.ok && data.hotPrompt) {
        setHotMemory(data.hotPrompt);
        setMemoryStatus("Wiki記憶 読込済");
      } else {
        setMemoryStatus("Wiki記憶 未登録");
      }
    } catch {
      setMemoryStatus("Wiki記憶 読込失敗");
    }
  }, []);

  useEffect(() => {
    void reloadMemory();
  }, [reloadMemory]);

  const systemPrompt = useMemo(() => {
    if (!hotMemory.trim()) return HEAD_SYSTEM_PROMPT;
    return `${HEAD_SYSTEM_PROMPT}\n\n${hotMemory}`;
  }, [hotMemory]);

  const handleToolCall = useCallback(
    async (call: FunctionCall): Promise<Record<string, unknown> | null | undefined> => {
      if (call.name === "recall_memory") {
        const args = (call.args ?? {}) as { page?: string; query?: string };
        const qs = new URLSearchParams();
        if (args.page) qs.set("page", args.page);
        if (args.query) qs.set("query", args.query);
        const res = await fetch(`/api/mirage/memory?${qs.toString()}`, { cache: "no-store" });
        return (await res.json()) as Record<string, unknown>;
      }
      if (call.name === "remember_memory") {
        const args = (call.args ?? {}) as { category?: string; fact?: string };
        const res = await fetch("/api/mirage/memory", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "remember",
            category: args.category || "owner",
            fact: args.fact || "",
          }),
        });
        const data = (await res.json()) as Record<string, unknown>;
        void reloadMemory();
        return data;
      }
      return null;
    },
    [reloadMemory],
  );

  const gemini = useGeminiLive({
    systemPrompt,
    tools: HEAD_TOOLS,
    onToolCall: handleToolCall,
  });

  geminiStateRef.current = gemini.state;
  outLevelRef.current = gemini.outLevel;

  // カメラ映像が有効かつ接続中なら 1.5 秒ごとにフレームを Gemini 4 Live へ送信
  useEffect(() => {
    if (!cameraOn || !gemini.isConnected) return;
    const id = window.setInterval(() => {
      const video = face.videoRef.current;
      if (!video) return;
      const b64 = captureFrame(video);
      if (b64) gemini.sendVideoFrame(b64);
    }, 1500);
    return () => window.clearInterval(id);
  }, [cameraOn, gemini.isConnected, gemini.sendVideoFrame, face.videoRef]);

  // 会話終了時に LLM Wiki 自動コンパイル
  const compileMemory = useCallback(async () => {
    const newEntries = gemini.log.slice(compiledCountRef.current);
    if (newEntries.length < 2) return;
    try {
      setMemoryStatus("記憶整理中…");
      const res = await fetch("/api/mirage/memory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "compile_session",
          transcript: newEntries.map((e) => ({ role: e.role, text: e.text })),
        }),
      });
      const data = (await res.json()) as { ok?: boolean; provider?: string; summary?: string };
      if (data.ok && data.provider !== "none") {
        compiledCountRef.current = gemini.log.length;
        setMemoryStatus(data.summary ? `記憶更新: ${data.summary.slice(0, 24)}` : "記憶更新済");
        void reloadMemory();
      } else {
        setMemoryStatus("Wiki記憶 読込済");
      }
    } catch {
      setMemoryStatus("記憶更新エラー");
    }
  }, [gemini.log, reloadMemory]);

  const handleToggleTalk = useCallback(() => {
    if (gemini.isConnected || gemini.state === "connecting") {
      gemini.disconnect();
      void compileMemory();
    } else {
      void gemini.connect();
    }
  }, [gemini, compileMemory]);

  // LAM GaussianSplatRenderer 初期化
  useEffect(() => {
    const container = stageRef.current;
    if (!container) return;

    let cancelled = false;
    let instance: GaussianSplatRenderer | null = null;

    const getChatState = (): LamChatState =>
      mapGeminiToChatState(geminiStateRef.current, presetRef.current === "talk_demo");

    const getExpressionData = (): LamExpressionData => {
      const t = performance.now() / 1000;
      const bs: LamExpressionData = {};

      // 1. 自然な自動まばたき
      const blink = blinkStateRef.current;
      let blinkWeight = 0;
      if (blink.startAt < 0 && t >= blink.nextAt) {
        blink.startAt = t;
        blink.duration = 0.14 + Math.random() * 0.05;
      }
      if (blink.startAt >= 0) {
        const p = (t - blink.startAt) / blink.duration;
        if (p >= 1) {
          blink.startAt = -1;
          blink.nextAt = t + 2.5 + Math.random() * 2.8;
        } else {
          // 素早く閉じて少しゆっくり開く
          blinkWeight = p < 0.38 ? p / 0.38 : (1 - p) / 0.62;
        }
      }
      bs.eyeBlinkLeft = clamp01(blinkWeight);
      bs.eyeBlinkRight = clamp01(blinkWeight);

      // 2. 音声レベル連動リップシンク（実声 or Talk Demo）
      const activePreset = presetRef.current;
      const targetAudio =
        activePreset === "talk_demo"
          ? clamp01(0.32 + 0.28 * Math.sin(t * 9.5) + 0.22 * Math.sin(t * 15.3) + 0.12 * Math.cos(t * 4.2))
          : clamp01(outLevelRef.current * 2.6);

      const prev = smoothedAudioRef.current;
      const alpha = targetAudio > prev ? 0.45 : 0.22;
      const level = prev + (targetAudio - prev) * alpha;
      smoothedAudioRef.current = level;

      if (level > 0.03) {
        const waveA = 0.5 + 0.5 * Math.sin(t * 11.2);
        const waveB = 0.5 + 0.5 * Math.cos(t * 7.8);
        bs.jawOpen = clamp01(level * (0.42 + 0.28 * waveA));
        bs.mouthFunnel = clamp01(level * 0.24 * waveB);
        bs.mouthPucker = clamp01(level * 0.16 * (1 - waveA));
        bs.mouthUpperUpLeft = clamp01(level * 0.15);
        bs.mouthUpperUpRight = clamp01(level * 0.15);
        bs.mouthLowerDownLeft = clamp01(level * 0.22 * waveA);
        bs.mouthLowerDownRight = clamp01(level * 0.22 * waveA);
        bs.browInnerUp = clamp01(level * 0.22);
      }

      // 3. 微妙なアイドルの生き生き感
      const idleSmile = 0.08 + 0.04 * Math.sin(t * 0.7);
      bs.mouthSmileLeft = idleSmile;
      bs.mouthSmileRight = idleSmile;

      // 4. MediaPipe 顔追従（カメラON時）
      if (cameraOnRef.current && face.presentRef.current) {
        const center = face.eyeCenterRef.current ?? face.faceCenterRef.current;
        if (center) {
          // 画面中心(0.5, 0.5)からのズレを視線ブレンドシェイプへマッピング
          const dx = clamp01(Math.abs(center.x - 0.5) * 1.9) * Math.sign(center.x - 0.5);
          const dy = clamp01(Math.abs(center.y - 0.5) * 1.9) * Math.sign(center.y - 0.5);
          if (dx > 0) {
            bs.eyeLookOutLeft = dx * 0.65;
            bs.eyeLookInRight = dx * 0.65;
          } else {
            bs.eyeLookInLeft = -dx * 0.65;
            bs.eyeLookOutRight = -dx * 0.65;
          }
          if (dy > 0) {
            bs.eyeLookDownLeft = dy * 0.55;
            bs.eyeLookDownRight = dy * 0.55;
          } else {
            bs.eyeLookUpLeft = -dy * 0.55;
            bs.eyeLookUpRight = -dy * 0.55;
          }
        }
        const expr = face.expressionRef.current;
        if (expr.smile > 0.12) {
          const s = clamp01(expr.smile * 0.75);
          bs.mouthSmileLeft = Math.max(bs.mouthSmileLeft ?? 0, s);
          bs.mouthSmileRight = Math.max(bs.mouthSmileRight ?? 0, s);
          bs.cheekSquintLeft = s * 0.45;
          bs.cheekSquintRight = s * 0.45;
        }
        if (expr.surprised > 0.2) {
          bs.eyeWideLeft = clamp01(expr.surprised * 0.6);
          bs.eyeWideRight = clamp01(expr.surprised * 0.6);
          bs.browInnerUp = Math.max(bs.browInnerUp ?? 0, clamp01(expr.surprised * 0.6));
        }
      }

      // 5. 手動テストプリセット上書き
      if (activePreset === "smile") {
        bs.mouthSmileLeft = 0.72;
        bs.mouthSmileRight = 0.72;
        bs.cheekSquintLeft = 0.48;
        bs.cheekSquintRight = 0.48;
        bs.eyeSquintLeft = 0.25;
        bs.eyeSquintRight = 0.25;
      } else if (activePreset === "wink") {
        bs.eyeBlinkLeft = 0.95;
        bs.eyeBlinkRight = 0.0;
        bs.mouthSmileLeft = 0.55;
        bs.mouthSmileRight = 0.3;
        bs.cheekSquintLeft = 0.42;
      } else if (activePreset === "surprised") {
        bs.eyeWideLeft = 0.75;
        bs.eyeWideRight = 0.75;
        bs.browInnerUp = 0.72;
        bs.browOuterUpLeft = 0.55;
        bs.browOuterUpRight = 0.55;
        bs.jawOpen = Math.max(bs.jawOpen ?? 0, 0.38);
      }

      return bs;
    };

    async function boot() {
      try {
        setLoadError(null);
        setReady(false);
        setLoadPct(5);
        const mod = await import(
          "gaussian-splat-renderer-for-lam/build/gaussian-splat-renderer-for-lam.module.js"
        );
        if (cancelled || !container) return;

        const renderer = await mod.GaussianSplatRenderer.getInstance(
          container,
          "/models/mirage/mirage_lam_head.zip",
          {
            getChatState,
            getExpressionData,
            backgroundColor: "0x08090f",
            alpha: 1,
            downloadProgress: (p) => {
              if (!cancelled) setLoadPct(Math.round(5 + p * 55));
            },
            loadProgress: (p) => {
              if (!cancelled) {
                setLoadPct(Math.round(60 + p * 40));
                if (p >= 1) setReady(true);
              }
            },
          },
        );
        if (cancelled) {
          renderer?.dispose();
          return;
        }
        if (!renderer) {
          setLoadError("GaussianSplatRenderer の初期化に失敗しました");
          return;
        }
        instance = renderer;
        rendererRef.current = renderer;
      } catch (e) {
        if (!cancelled) {
          setLoadError(e instanceof Error ? e.message : String(e));
        }
      }
    }

    void boot();

    return () => {
      cancelled = true;
      rendererRef.current = null;
      if (instance) {
        try {
          instance.dispose();
        } catch {
          /* ignore */
        }
      }
    };
  }, [face.eyeCenterRef, face.expressionRef, face.faceCenterRef, face.presentRef]);

  // 背景モード切替（再ロード不要）
  useEffect(() => {
    const webgl = rendererRef.current?.viewer?.renderer;
    if (!webgl?.setClearColor) return;
    if (bgMode === "transparent") {
      webgl.setClearColor(0x000000, 0);
    } else {
      webgl.setClearColor(0x08090f, 1);
    }
  }, [bgMode, ready]);

  const recentLog = gemini.log.slice(-4);

  return (
    <div
      style={{
        position: "relative",
        width: "100vw",
        height: "100vh",
        overflow: "hidden",
        background:
          bgMode === "transparent"
            ? "repeating-conic-gradient(#1a1d26 0% 25%, #11131a 0% 50%) 50% / 24px 24px"
            : "radial-gradient(circle at 50% 35%, #181c2b 0%, #08090f 75%)",
        color: "#f2f4fa",
        fontFamily: "system-ui, -apple-system, sans-serif",
      }}
    >
      {/* 3DGS Canvas Host */}
      <div
        ref={stageRef}
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
        }}
      />

      {/* Hidden MediaPipe Video */}
      <video
        ref={face.videoRef}
        playsInline
        muted
        style={{
          position: "fixed",
          right: 16,
          top: 68,
          width: 140,
          height: 105,
          borderRadius: 10,
          objectFit: "cover",
          border: "1px solid rgba(255,255,255,0.2)",
          display: cameraOn ? "block" : "none",
          transform: "scaleX(-1)",
          zIndex: 20,
        }}
      />

      {/* Top HUD */}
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
            background: "rgba(10, 12, 20, 0.72)",
            backdropFilter: "blur(12px)",
            border: "1px solid rgba(255,255,255,0.12)",
            borderRadius: 12,
            padding: "8px 14px",
            pointerEvents: "auto",
          }}
        >
          <span style={{ fontWeight: 700, letterSpacing: "0.08em", fontSize: 13 }}>
            MIRAGE // 3DGS HEAD (LAM-20K)
          </span>
          <span
            style={{
              fontSize: 11,
              padding: "2px 8px",
              borderRadius: 999,
              background: ready ? "rgba(52, 211, 153, 0.18)" : "rgba(251, 191, 36, 0.18)",
              color: ready ? "#6ee7b7" : "#fcd34d",
            }}
          >
            {ready ? "60fps LIVE" : `Loading ${loadPct}%`}
          </span>
          <span style={{ fontSize: 11, color: "rgba(255,255,255,0.65)" }}>{memoryStatus}</span>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            pointerEvents: "auto",
          }}
        >
          <VoiceSelector
            currentVoice={gemini.voice}
            isSpeaking={gemini.state === "speaking"}
            isConnecting={gemini.state === "connecting"}
            onSelectVoice={async (voiceId) => {
              await gemini.setVoice(voiceId, { reconnect: gemini.isConnected });
            }}
          />
          <Link
            href="/dance"
            style={{
              padding: "7px 12px",
              borderRadius: 10,
              background: "rgba(255,255,255,0.08)",
              border: "1px solid rgba(255,255,255,0.14)",
              color: "#e2e8f0",
              fontSize: 12,
              textDecoration: "none",
            }}
          >
            ← /dance ステージ
          </Link>
        </div>
      </div>

      {/* Loading / Error Overlay */}
      {(!ready || loadError) && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            pointerEvents: "none",
            zIndex: 15,
          }}
        >
          <div
            style={{
              background: "rgba(10, 12, 20, 0.85)",
              border: "1px solid rgba(255,255,255,0.16)",
              borderRadius: 14,
              padding: "18px 26px",
              textAlign: "center",
            }}
          >
            {loadError ? (
              <div style={{ color: "#f87171", fontSize: 13 }}>エラー: {loadError}</div>
            ) : (
              <>
                <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 8 }}>
                  3DGS アバターを読み込み中… {loadPct}%
                </div>
                <div
                  style={{
                    width: 220,
                    height: 6,
                    borderRadius: 999,
                    background: "rgba(255,255,255,0.12)",
                    overflow: "hidden",
                  }}
                >
                  <div
                    style={{
                      width: `${loadPct}%`,
                      height: "100%",
                      background: "linear-gradient(90deg, #60a5fa, #a78bfa)",
                      transition: "width 120ms ease",
                    }}
                  />
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Recent Conversation Log */}
      {recentLog.length > 0 && (
        <div
          style={{
            position: "fixed",
            left: 16,
            bottom: 84,
            maxWidth: 420,
            display: "flex",
            flexDirection: "column",
            gap: 6,
            zIndex: 20,
            pointerEvents: "none",
          }}
        >
          {recentLog.map((entry) => (
            <div
              key={entry.id}
              style={{
                background:
                  entry.role === "assistant"
                    ? "rgba(30, 41, 72, 0.78)"
                    : "rgba(15, 18, 28, 0.72)",
                backdropFilter: "blur(8px)",
                border: "1px solid rgba(255,255,255,0.12)",
                borderRadius: 10,
                padding: "6px 10px",
                fontSize: 12,
                lineHeight: 1.45,
              }}
            >
              <span style={{ opacity: 0.6, marginRight: 6 }}>
                {entry.role === "assistant" ? "MIRAGE" : "YOU"}:
              </span>
              {entry.text}
            </div>
          ))}
        </div>
      )}

      {/* Bottom Control Dock */}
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
          background: "rgba(10, 12, 20, 0.78)",
          backdropFilter: "blur(14px)",
          border: "1px solid rgba(255,255,255,0.14)",
          borderRadius: 16,
          padding: "10px 14px",
          zIndex: 20,
          maxWidth: "94vw",
        }}
      >
        <button
          type="button"
          onClick={handleToggleTalk}
          style={{
            padding: "8px 16px",
            borderRadius: 10,
            border: "none",
            cursor: "pointer",
            fontWeight: 600,
            fontSize: 13,
            background: gemini.isConnected
              ? "#ef4444"
              : gemini.state === "connecting"
                ? "#d97706"
                : "#3b82f6",
            color: "#ffffff",
          }}
        >
          {gemini.isConnected
            ? `会話中 (${gemini.state === "speaking" ? "発話" : "待機"}) / 切断`
            : gemini.state === "connecting"
              ? "接続中…"
              : "🎤 Gemini 4 Live 対話"}
        </button>

        <button
          type="button"
          onClick={() => setCameraOn((v) => !v)}
          style={{
            padding: "8px 12px",
            borderRadius: 10,
            border: "1px solid rgba(255,255,255,0.16)",
            cursor: "pointer",
            fontSize: 12,
            background: cameraOn ? "rgba(52, 211, 153, 0.22)" : "rgba(255,255,255,0.06)",
            color: cameraOn ? "#6ee7b7" : "#e2e8f0",
          }}
        >
          {cameraOn ? "📷 視線追従 ON" : "📷 視線追従 OFF"}
        </button>

        <button
          type="button"
          onClick={() => setBgMode((m) => (m === "studio" ? "transparent" : "studio"))}
          style={{
            padding: "8px 12px",
            borderRadius: 10,
            border: "1px solid rgba(255,255,255,0.16)",
            cursor: "pointer",
            fontSize: 12,
            background:
              bgMode === "transparent" ? "rgba(167, 139, 250, 0.25)" : "rgba(255,255,255,0.06)",
            color: "#e2e8f0",
          }}
        >
          {bgMode === "transparent" ? "背景: 透過 (MV用)" : "背景: スタジオ"}
        </button>

        <div style={{ width: 1, height: 22, background: "rgba(255,255,255,0.14)", margin: "0 2px" }} />

        {(
          [
            ["neutral", "通常"],
            ["smile", "笑顔"],
            ["talk_demo", "リップシンク試運転"],
            ["wink", "ウィンク"],
            ["surprised", "驚き"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setPreset(id)}
            style={{
              padding: "6px 10px",
              borderRadius: 8,
              border: "1px solid rgba(255,255,255,0.14)",
              cursor: "pointer",
              fontSize: 12,
              background: preset === id ? "rgba(96, 165, 250, 0.3)" : "rgba(255,255,255,0.05)",
              color: preset === id ? "#bfdbfe" : "#cbd5e1",
            }}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}
