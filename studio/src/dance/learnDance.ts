import type { MotionFrame } from "./motionMap";
import type * as THREE from "three";
import type { RootMotion } from "./mixamo";
import type { VrmRig } from "./vrm";
import { toClip, type MotionData } from "./motion-clips";
import type { LearnedLifetime } from "./learnedLifetime";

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
  lifetime?: LearnedLifetime;
  cancelled: () => boolean;
  setClipLabel: (label: string) => void;
  setLearnedSource: (source: { title: string; url: string }) => void;
  start: (stream: LearnedStream, clip: string, audioUrl: string) => Promise<boolean | void>;
};

export async function learnDance(query: string, myToken: number, request: DanceRequest) {
  const { mixer, actions, vrmRig, mixamoToClip, lifetime, cancelled, setClipLabel, setLearnedSource, start } = request;
  const firstChunkSec = 7.5;
  const chunkSec = 10;
  setClipLabel("LEARNING 0%…");
  const frames = new Map<number, MotionFrame[]>();
  const registerChunk = async (
    id: string,
    chunkIdx: number,
    motionUrl: string,
    rootsMap?: Map<number, RootMotion>,
  ): Promise<string | null> => {
    if (cancelled()) return null;
    const clipName = `learned_${id}_c${chunkIdx}`;
    let action = lifetime ? lifetime.claim(myToken, clipName) : (actions.get(clipName) ?? null);
    const needRoot = Boolean(!vrmRig && rootsMap && !rootsMap.has(chunkIdx));
    if (!action || needRoot) {
      const mRes = await fetch(motionUrl);
      if (cancelled()) return null;
      if (!mRes.ok) throw new Error(`motion HTTP ${mRes.status}`);
      const motion = (await mRes.json()) as MotionData;
      if (cancelled()) return null;
      if (vrmRig) {
        const clip = toClip(clipName, motion, vrmRig.nodeName, vrmRig.hipsHeight, vrmRig.flip);
        if (lifetime) {
          action = lifetime.register(myToken, clipName, clip);
        } else {
          if (!actions.has(clipName)) actions.set(clipName, mixer.clipAction(clip));
          action = actions.get(clipName) ?? null;
        }
      } else {
        if (!mixamoToClip) throw new Error("Missing motion rig");
        const out = mixamoToClip(clipName, motion);
        if (lifetime) {
          action = lifetime.register(myToken, clipName, out.clip);
        } else {
          if (!actions.has(clipName)) actions.set(clipName, mixer.clipAction(out.clip));
          action = actions.get(clipName) ?? null;
        }
        if (!action || cancelled()) return null;
        if (out.root && rootsMap) rootsMap.set(chunkIdx, out.root);
      }
    }
    if (!action || cancelled()) return null;
    const clip = action.getClip();
    if (clip && request.probe) {
      const start = headChunks.slice(0, chunkIdx).reduce((sum, n) => sum+n, 0)
        + Math.max(0, chunkIdx-headChunks.length)*actualChunkSec;
      const probed = request.probe(clip, start);
      if (cancelled()) return null;
      frames.set(chunkIdx, probed);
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
  if (cancelled()) return;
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
  let stream: LearnedStream;
  let committed = false;
  try {
    const clipName0 = await registerChunk(songId, 0, data.motionUrl, rootsMap);
    if (!clipName0 || cancelled()) {
      lifetime?.abort(myToken);
      return;
    }

    // チャンク 0 の立ち腰高（上位 80% 分位）を基準にし、膝曲げ沈み込み＆ジャンプの上下バウンスを自然に再現
    const r0 = rootsMap.get(0);
    let baseHipsY = 0.96;
    if (r0 && r0.y.length > 0) {
      const sortedY = [...r0.y].sort((a, b) => a - b);
      baseHipsY = sortedY[Math.floor(sortedY.length * 0.8)] ?? 0.96;
    }

    stream = {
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
    const started = await start(stream, clipName0, data.audioUrl);
    if (started === false) {
      lifetime?.abort(myToken);
      return;
    }
    committed = true;
  } catch (err) {
    if (!committed) lifetime?.abort(myToken);
    throw err;
  }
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
        if (cancelled()) return;
        const cData = (await cRes.json()) as { ok?: boolean; motionUrl?: string; error?: string };
        if (cancelled()) return;
        if (!cRes.ok || !cData.ok || !cData.motionUrl) continue;
        const cName = await registerChunk(songId, targetK, cData.motionUrl, stream.roots);
        if (!cName || cancelled()) return;
        stream.loaded.set(targetK, cName);
        setClipLabel(`${shortTitle} [${stream.loaded.size}/${numChunks}]`);
      } catch (err) {
        if (!cancelled()) console.warn(`prefetch chunk ${targetK} failed`, err);
      }
    }
  };
  void Promise.all(Array.from({ length: slotCount }, () => runWorker()));
}
