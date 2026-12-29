import { useCallback, useEffect, useRef, useState } from "react";
import type { FunctionCall } from "@google/genai";
import { TOOL_DECLARATIONS, useGeminiLive } from "../hooks/useGeminiLive";
import { isDanceMove, isDanceStyle } from "./dance";
import type { CameraView } from "./camera";
import { mountStage, type StageApi } from "./stageEngine";
import { readVeilPreview } from "./veilPreview";
import { canWatchVeil, type VeilEntry } from "./veilEntry";
import { startDanceSession } from "./startDanceSession";
import { useStageMemory } from "./useStageMemory";
import { useStageVision } from "./useStageVision";
import { DJ_SYSTEM_PROMPT, DJ_TOOLS } from "./mc";
import { TRACKS, asTrackId, type MarkId, type ShowMode, type ShowAction, type ShowState } from "./show";
const BASE_BPM = TRACKS.neon.bpm;
const STAGE_TOOLS = [...DJ_TOOLS, ...TOOL_DECLARATIONS];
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

export function useDanceSession() {
  const hostRef = useRef<HTMLDivElement>(null);
  const apiRef = useRef<StageApi | null>(null);
  const startedRef = useRef(false);
  const [cinema, setCinema] = useState(false);
  const [started, setStarted] = useState(false);
  const [veilEntry, setVeilEntry] = useState<VeilEntry>("loading");
  const [muted, setMuted] = useState(false);
  const [cameraView, setCameraView] = useState<CameraView>("auto");
  const [watchVeil, setWatchVeil] = useState(false);
  const cameraRef = useRef({ cameraView, watchVeil });
  const [head3dgsOn, setHead3dgsOn] = useState(true);
  const head3dgsOnRef = useRef(true);
  const [head3dgsStatus, setHead3dgsStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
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
  const [lastMemoryNote, setLastMemoryNote] = useState<string | null>(null);
  const [playedSongsCount, setPlayedSongsCount] = useState(0);
  const playedSongsRef = useRef<string[]>([]);
  const geminiOutLevelRef = useRef(0);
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

  useEffect(() => { showRef.current = show; }, [show]);
  useEffect(() => { cameraRef.current = { cameraView, watchVeil }; }, [cameraView, watchVeil]);
  useEffect(() => { head3dgsOnRef.current = head3dgsOn; }, [head3dgsOn]);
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
    [applyAction, recordPlayedSong],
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

  const talkConnected = gemini.state === "listening" || gemini.state === "speaking";
  const talkConnecting = gemini.state === "connecting";
  const micOn = talkConnected && gemini.micActive;

  const vision = useStageVision(talkConnected, gemini.sendVideoFrame);
  const { faceRef } = vision;
  const { connectWithMemory, compileSessionMemory, memoryCompiling } =
    useStageMemory(gemini, playedSongsRef, playedSongsCount, setPlayedSongsCount, setMemoryVersion, setLastMemoryNote);
  useEffect(() => { geminiOutLevelRef.current = gemini.outLevel; }, [gemini.outLevel]);

  useEffect(() => {
    const host = hostRef.current;
    // Hydration may run this effect before the comparison view replaces the entry screen.
    if (!host || readVeilPreview(location.search)) return;
    return mountStage(host, {
      onVeilEntry: setVeilEntry,
      apiRef, faceRef, geminiOutLevelRef, cameraRef, head3dgsOnRef,
      setClipLabel, setLearnedSource, setHead3dgsOn, setHead3dgsStatus,
      onMode(mode: ShowMode) {
        setShow((prev) => (prev.mode === mode ? prev : { ...prev, mode }));
        setClipLabel(mode === "dance" ? "DANCE" : mode === "walk" ? "WALK" : mode === "talk" ? "TALK" : "IDLE");
      },
    });
  }, [faceRef]);

  useEffect(() => {
    if (!cinema) return;
    const reveal = (event: KeyboardEvent) => {
      if (event.key === "Escape") setCinema(false);
    };
    window.addEventListener("keydown", reveal);
    return () => window.removeEventListener("keydown", reveal);
  }, [cinema]);

  const startSession = (watchOnly: boolean) => {
    const watchingVeil = watchOnly && new URLSearchParams(location.search).get("bg") === "veil";
    if (watchingVeil && !canWatchVeil(veilEntry)) return;
    startDanceSession(startedRef, watchOnly, {
      prepare() {
        setWatchVeil(watchingVeil);
        setStarted(true);
        setMcError(null);
        setClipLabel("IDLE");
        setShow((s) => ({ ...s, mode: "idle", playing: false }));
      },
      startStage: () => apiRef.current?.start(),
      setCinema,
      playTrack: (id) => apiRef.current?.playTrack(id),
      motionUrl: process.env.NEXT_PUBLIC_MOTION_URL,
      request: (url, init) => fetch(url, init),
      warmup: triggerSingleGpuWarmup,
      connectWithMemory,
      onError: setMcError,
    });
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

  const toggleHead = () => {
    setHead3dgsOn(!head3dgsOn);
    apiRef.current?.setHead3dgs(!head3dgsOn);
  };

  const toggleMusic = () => {
    if (show.playing) apiRef.current?.stopMusic(1);
    else apiRef.current?.playTrack("neon");
  };

  const generateWalk = async () => {
    setGenerating(true);
    try {
      await apiRef.current?.generateMotion("walk");
    } finally {
      setGenerating(false);
    }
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

  return {
    hostRef, cinema, setCinema, started, show, clipLabel, mcCaption, startSession, vision, veilEntry,
    controls: {
      gemini, toggleTalk, talkConnecting, micOn, handleVoiceSelect, head3dgsOn,
      toggleHead, toggleMusic, head3dgsStatus, memoryVersion, playedSongsCount, memoryCompiling,
      lastMemoryNote, compileSessionMemory, generating, generateWalk, show, watchVeil, cameraView,
      setCameraView, setCinema, toggleMute, muted,
    },
    request: {
      sendMotion, learnedSource, lastMotion, setPromptMode, generating, promptMode,
      motionPrompt, setMotionPrompt, motionSeconds, setMotionSeconds, triggerSingleGpuWarmup,
    },
  };
}

export type DanceSession = ReturnType<typeof useDanceSession>;
