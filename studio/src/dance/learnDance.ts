import type { MotionFrame } from "./motionMap";
import type * as THREE from "three";
import type { RootMotion } from "./mixamo";
import type { VrmRig } from "./vrm";
import { toClip, type MotionData } from "./motion-clips";

export type LearnedStream = {
  id: string;
  title: string;
  frames: Map<number, MotionFrame[]>;
  token: number;
  headChunks: number[];
  chunkSec: number;
  numChunks: number;
  activeChunk: number;
  loaded: Map<number, string>;
  roots: Map<number, RootMotion>;
  baseHipsY: number;
};

type DanceRequest = {
  mixer: THREE.AnimationMixer;
  actions: Map<string, THREE.AnimationAction>;
  vrmRig: VrmRig | null;
  mixamoToClip: ((name: string, motion: MotionData) => { clip: THREE.AnimationClip; root: RootMotion | null }) | null;
  probe?: (clip: THREE.AnimationClip, start: number) => MotionFrame[];
  cancelled: () => boolean;
  setClipLabel: (label: string) => void;
  setLearnedSource: (source: { title: string; url: string }) => void;
  start: (stream: LearnedStream, clip: string, audioUrl: string) => Promise<void>;
};

export async function learnDance(query: string, myToken: number, request: DanceRequest) {
  const { mixer, actions, vrmRig, mixamoToClip, cancelled, setClipLabel, setLearnedSource, start } = request;
  const firstChunkSec = 7.5;
  const chunkSec = 10;
  setClipLabel("LEARNING 0%…");
  const frames = new Map<number, MotionFrame[]>();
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
      if (cancelled()) return clipName;
      if (vrmRig) {
        const clip = toClip(clipName, motion, vrmRig.nodeName, vrmRig.hipsHeight, vrmRig.flip);
        if (!actions.has(clipName)) actions.set(clipName, mixer.clipAction(clip));
      } else {
        if (!mixamoToClip) throw new Error("Missing motion rig");
        const out = mixamoToClip(clipName, motion);
        if (!actions.has(clipName)) actions.set(clipName, mixer.clipAction(out.clip));
        if (out.root && rootsMap) rootsMap.set(chunkIdx, out.root);
      }
    }
    const clip = actions.get(clipName)?.getClip();
    if (clip && request.probe) {
      const start = headChunks.slice(0, chunkIdx).reduce((sum, n) => sum+n, 0)
        + Math.max(0, chunkIdx-headChunks.length)*actualChunkSec;
      frames.set(chunkIdx, request.probe(clip, start));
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
  if (cancelled()) return;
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
  if (cancelled()) return;

  // チャンク 0 の立ち腰高（上位 80% 分位）を基準にし、膝曲げ沈み込み＆ジャンプの上下バウンスを自然に再現
  const r0 = rootsMap.get(0);
  let baseHipsY = 0.96;
  if (r0 && r0.y.length > 0) {
    const sortedY = [...r0.y].sort((a, b) => a - b);
    baseHipsY = sortedY[Math.floor(sortedY.length * 0.8)] ?? 0.96;
  }

  const stream: LearnedStream = {
    id: songId, frames, title: data.title ?? query,
    token: myToken,
    headChunks,
    chunkSec: actualChunkSec,
    numChunks,
    activeChunk: 0,
    loaded: new Map([[0, clipName0]]),
    roots: rootsMap,
    baseHipsY,
  };
  await start(stream, clipName0, data.audioUrl);
  if (cancelled()) return;
  const shortTitle = (data.title ?? query).slice(0, 22).toUpperCase();
  setClipLabel(numChunks > 1 ? `${shortTitle} [1/${numChunks}]` : shortTitle);

  // 2. 裏ではサーバー側バッチが厳密な FIFO 順 (c1 -> c2 -> c3...) で抽出中。
  //    ブラウザ側は最大 2 スロットで順番通りに完了を待ち受け、c4..c6 が勝手に割り込むのを防ぐ。
  const slotCount = Math.min(2, Math.max(0, numChunks - 1));
  let nextChunk = 1;
  const runWorker = async () => {
    while (true) {
      if (cancelled()) return;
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
        if (cancelled()) return;
        if (!cRes.ok || !cData.ok || !cData.motionUrl) continue;
        const cName = await registerChunk(songId, targetK, cData.motionUrl, stream.roots);
        if (cancelled()) return;
        stream.loaded.set(targetK, cName);
        setClipLabel(`${shortTitle} [${stream.loaded.size}/${numChunks}]`);
      } catch (err) {
        console.warn(`prefetch chunk ${targetK} failed`, err);
      }
    }
  };
  void Promise.all(Array.from({ length: slotCount }, () => runWorker()));
}
