import type { MotionFrame } from "./motionMap";
import type * as THREE from "three";
import type { RootMotion } from "./mixamo";
import type { VrmRig } from "./vrm";
import { toClip, type MotionData } from "./motion-clips";
import type { LearnedLifetime } from "./learnedLifetime";
import {
  fetchMotionAsset,
  isAbortError,
  postLearnJsonOnce,
  type MotionRetryInfo,
  type TimerHooks,
} from "./chunkFetch";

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

export type LearnFetchOptions = TimerHooks & {
  fetchFn?: typeof fetch;
  postTimeoutMs?: number;
  motionTimeoutMs?: number;
  motionMaxAttempts?: number;
  motionBaseDelayMs?: number;
  motionMaxDelayMs?: number;
  onMotionRetry?: (info: MotionRetryInfo & { chunk: number }) => void;
  onPrefetchSettled?: () => void;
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
  signal?: AbortSignal;
  fetchOptions?: LearnFetchOptions;
};

type LearnInitResponse = {
  ok?: unknown;
  id?: unknown;
  title?: unknown;
  sourceUrl?: unknown;
  motionUrl?: unknown;
  audioUrl?: unknown;
  firstChunkSec?: unknown;
  headChunks?: unknown;
  chunkSec?: unknown;
  numChunks?: unknown;
  workerCount?: unknown;
  error?: unknown;
};

type LearnChunkResponse = {
  ok?: unknown;
  motionUrl?: unknown;
  error?: unknown;
};

export async function learnDance(query: string, myToken: number, request: DanceRequest) {
  const {
    mixer,
    actions,
    vrmRig,
    mixamoToClip,
    lifetime,
    cancelled,
    setClipLabel,
    setLearnedSource,
    start,
    signal: externalSignal,
    fetchOptions,
  } = request;
  const firstChunkSec = 7.5;
  const chunkSec = 10;

  const sessionController = new AbortController();
  const lifetimeSignal = lifetime?.signal?.(myToken);
  const parentSignals = [lifetimeSignal, externalSignal].filter((s): s is AbortSignal => Boolean(s));
  const onParentAbort = (event?: Event) => {
    if (!sessionController.signal.aborted) {
      const src = event?.target as AbortSignal | undefined;
      sessionController.abort(src?.reason ?? new DOMException("Aborted", "AbortError"));
    }
  };
  for (const parent of parentSignals) {
    if (parent.aborted) {
      onParentAbort();
      break;
    }
    parent.addEventListener("abort", onParentAbort, { once: true });
  }

  let signalCleaned = false;
  const cleanupSessionSignal = (abortSession = false) => {
    if (abortSession && !sessionController.signal.aborted) {
      sessionController.abort(new DOMException("Aborted", "AbortError"));
    }
    if (signalCleaned) return;
    signalCleaned = true;
    for (const parent of parentSignals) {
      parent.removeEventListener("abort", onParentAbort);
    }
  };

  const isCancelled = (): boolean => {
    if (sessionController.signal.aborted) return true;
    if (cancelled()) {
      sessionController.abort(new DOMException("Aborted", "AbortError"));
      return true;
    }
    return false;
  };

  if (isCancelled()) {
    cleanupSessionSignal(true);
    return;
  }

  setClipLabel("LEARNING 0%…");
  const frames = new Map<number, MotionFrame[]>();

  // 1. 初回: フル MP3 ＋ チャンク 0（0〜10秒）を取得して即スタート（POST は決してリトライしない）
  let initRes;
  try {
    initRes = await postLearnJsonOnce({
      url: "/api/dance/learn",
      body: { query, chunk: 0, firstChunkSec, chunkSec },
      signal: sessionController.signal,
      isCancelled,
      timeoutMs: fetchOptions?.postTimeoutMs,
      fetchFn: fetchOptions?.fetchFn,
      schedule: fetchOptions?.schedule,
      cancelSchedule: fetchOptions?.cancelSchedule,
    });
  } catch (err) {
    const wasCancelled = isCancelled() || isAbortError(err);
    cleanupSessionSignal(true);
    lifetime?.abort(myToken);
    if (wasCancelled) return;
    throw err;
  }
  if (isCancelled()) {
    cleanupSessionSignal(true);
    lifetime?.abort(myToken);
    return;
  }

  const data = initRes.data as LearnInitResponse | null;
  if (
    !initRes.ok ||
    data?.ok !== true ||
    typeof data.motionUrl !== "string" ||
    !data.motionUrl ||
    typeof data.audioUrl !== "string" ||
    !data.audioUrl ||
    typeof data.id !== "string" ||
    !data.id
  ) {
    cleanupSessionSignal(true);
    lifetime?.abort(myToken);
    const errMsg = typeof data?.error === "string" && data.error ? data.error : `HTTP ${initRes.status}`;
    throw new Error(errMsg);
  }

  const songTitle = typeof data.title === "string" && data.title ? data.title : query;
  if (typeof data.sourceUrl === "string" && data.sourceUrl && !isCancelled()) {
    setLearnedSource({ title: songTitle, url: data.sourceUrl });
  }

  const songId = data.id;
  const actualFirstChunkSec =
    typeof data.firstChunkSec === "number" && Number.isFinite(data.firstChunkSec) && data.firstChunkSec > 0
      ? data.firstChunkSec
      : firstChunkSec;
  const actualChunkSec =
    typeof data.chunkSec === "number" && Number.isFinite(data.chunkSec) && data.chunkSec > 0
      ? data.chunkSec
      : chunkSec;
  const headChunks =
    Array.isArray(data.headChunks) &&
    data.headChunks.length > 0 &&
    data.headChunks.every((n): n is number => typeof n === "number" && Number.isFinite(n) && n > 0)
      ? data.headChunks
      : [actualFirstChunkSec];
  const numChunks =
    typeof data.numChunks === "number" && Number.isFinite(data.numChunks)
      ? Math.max(1, Math.floor(data.numChunks))
      : 1;

  const registerChunk = async (
    id: string,
    chunkIdx: number,
    motionUrl: string,
    rootsMap?: Map<number, RootMotion>,
  ): Promise<string | null> => {
    if (isCancelled()) return null;
    const clipName = `learned_${id}_c${chunkIdx}`;
    let action = lifetime ? lifetime.claim(myToken, clipName) : (actions.get(clipName) ?? null);
    const needRoot = Boolean(!vrmRig && rootsMap && !rootsMap.has(chunkIdx));
    if (!action || needRoot) {
      const motion = await fetchMotionAsset(motionUrl, {
        signal: sessionController.signal,
        isCancelled,
        timeoutMs: fetchOptions?.motionTimeoutMs,
        maxAttempts: fetchOptions?.motionMaxAttempts,
        baseDelayMs: fetchOptions?.motionBaseDelayMs,
        maxDelayMs: fetchOptions?.motionMaxDelayMs,
        fetchFn: fetchOptions?.fetchFn,
        schedule: fetchOptions?.schedule,
        cancelSchedule: fetchOptions?.cancelSchedule,
        onRetry: fetchOptions?.onMotionRetry
          ? (info) => fetchOptions.onMotionRetry?.({ ...info, chunk: chunkIdx })
          : undefined,
      });
      if (isCancelled()) return null;
      if (vrmRig) {
        const clip = toClip(clipName, motion, vrmRig.nodeName, vrmRig.hipsHeight, vrmRig.flip);
        if (isCancelled()) return null;
        if (lifetime) {
          action = lifetime.register(myToken, clipName, clip);
        } else {
          if (!actions.has(clipName)) actions.set(clipName, mixer.clipAction(clip));
          action = actions.get(clipName) ?? null;
        }
      } else {
        if (!mixamoToClip) throw new Error("Missing motion rig");
        const out = mixamoToClip(clipName, motion);
        if (isCancelled()) return null;
        if (lifetime) {
          action = lifetime.register(myToken, clipName, out.clip);
        } else {
          if (!actions.has(clipName)) actions.set(clipName, mixer.clipAction(out.clip));
          action = actions.get(clipName) ?? null;
        }
        if (!action || isCancelled()) return null;
        if (out.root && rootsMap) rootsMap.set(chunkIdx, out.root);
      }
    }
    if (!action || isCancelled()) return null;
    const clip = action.getClip();
    if (clip && request.probe) {
      const startSec =
        headChunks.slice(0, chunkIdx).reduce((sum, n) => sum + n, 0) +
        Math.max(0, chunkIdx - headChunks.length) * actualChunkSec;
      const probed = request.probe(clip, startSec);
      if (isCancelled()) return null;
      frames.set(chunkIdx, probed);
    }
    return clipName;
  };

  const rootsMap = new Map<number, RootMotion>();
  let stream: LearnedStream;
  let committed = false;
  try {
    const clipName0 = await registerChunk(songId, 0, data.motionUrl, rootsMap);
    if (!clipName0 || isCancelled()) {
      cleanupSessionSignal(true);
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
      id: songId,
      frames,
      title: songTitle,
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
    if (started === false || isCancelled()) {
      cleanupSessionSignal(true);
      lifetime?.abort(myToken);
      return;
    }
    committed = true;
  } catch (err) {
    const wasCancelled = isCancelled() || isAbortError(err);
    cleanupSessionSignal(true);
    if (!committed) lifetime?.abort(myToken);
    if (wasCancelled) return;
    throw err;
  }
  if (isCancelled()) {
    cleanupSessionSignal(true);
    return;
  }
  const shortTitle = songTitle.slice(0, 22).toUpperCase();
  let reportedLoaded = stream.loaded.size;
  setClipLabel(numChunks > 1 ? `${shortTitle} [${reportedLoaded}/${numChunks}]` : shortTitle);

  // 2. 裏ではサーバー側バッチが厳密な FIFO 順 (c1 -> c2 -> c3...) で抽出中。
  //    ブラウザ側は最大 2 スロットで順番通りに完了を待ち受け、c4..c6 が勝手に割り込むのを防ぐ。
  const slotCount = Math.min(2, Math.max(0, numChunks - 1));
  if (slotCount === 0) {
    cleanupSessionSignal(false);
    fetchOptions?.onPrefetchSettled?.();
    return;
  }

  let nextChunk = 1;
  const runWorker = async () => {
    while (!isCancelled()) {
      if (nextChunk >= numChunks) return;
      const targetK = nextChunk++;
      try {
        // チャンク抽出 POST は 1 回限り（外部ジョブ・課金処理の再実行を禁止）
        const cRes = await postLearnJsonOnce({
          url: "/api/dance/learn",
          body: {
            id: songId,
            chunk: targetK,
            firstChunkSec: actualFirstChunkSec,
            chunkSec: actualChunkSec,
            worker: targetK,
          },
          signal: sessionController.signal,
          isCancelled,
          timeoutMs: fetchOptions?.postTimeoutMs,
          fetchFn: fetchOptions?.fetchFn,
          schedule: fetchOptions?.schedule,
          cancelSchedule: fetchOptions?.cancelSchedule,
        });
        if (isCancelled()) return;
        const cData = cRes.data as LearnChunkResponse | null;
        if (!cRes.ok || cData?.ok !== true || typeof cData.motionUrl !== "string" || !cData.motionUrl) {
          continue;
        }
        const cName = await registerChunk(songId, targetK, cData.motionUrl, stream.roots);
        if (!cName || isCancelled()) return;
        stream.loaded.set(targetK, cName);
        if (stream.loaded.size > reportedLoaded) {
          reportedLoaded = stream.loaded.size;
          setClipLabel(`${shortTitle} [${reportedLoaded}/${numChunks}]`);
        }
      } catch (err) {
        if (isCancelled() || isAbortError(err)) return;
        console.warn(`prefetch chunk ${targetK} failed`, err);
      }
    }
  };
  void Promise.all(Array.from({ length: slotCount }, () => runWorker())).finally(() => {
    cleanupSessionSignal(false);
    fetchOptions?.onPrefetchSettled?.();
  });
}
