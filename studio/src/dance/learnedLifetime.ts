import type * as THREE from "three";
import type { RootMotion } from "./mixamo";

export type RootXZMeans = { meanX: number; meanZ: number };

const rootXZMeansCache = new WeakMap<RootMotion, RootXZMeans>();

/** チャンクの RootMotion ごとに X/Z 平均位置を一度だけ計算してキャッシュする（GC と同時に解放）。 */
export function getRootXZMeans(root: RootMotion): RootXZMeans {
  const cached = rootXZMeansCache.get(root);
  if (cached) return cached;
  const n = root.times.length;
  let sumX = 0;
  for (let i = 0; i < root.x.length; i++) sumX += root.x[i];
  let sumZ = 0;
  for (let i = 0; i < root.z.length; i++) sumZ += root.z[i];
  const means = n > 0 ? { meanX: sumX / n, meanZ: sumZ / n } : { meanX: 0, meanZ: 0 };
  rootXZMeansCache.set(root, means);
  return means;
}

export type LearnedLifetimeOptions = {
  actions: Map<string, THREE.AnimationAction>;
  getMixer: () => THREE.AnimationMixer | null;
  getCurrent?: () => THREE.AnimationAction | null;
  /** クロスフェード完了後にフェードアウト済みアクションを uncache する猶予時間（ms）。 */
  fadeReleaseMs?: number;
  schedule?: (fn: () => void, ms: number) => unknown;
  cancelSchedule?: (handle: unknown) => void;
};

export type LearnedLifetimeStats = {
  tracked: number;
  activeTokens: number;
  deferred: number;
};

export type LearnedLifetime = {
  begin: () => number;
  isCurrent: (token: number) => boolean;
  signal: (token: number) => AbortSignal;
  claim: (token: number, clipName: string) => THREE.AnimationAction | null;
  register: (token: number, clipName: string, clip: THREE.AnimationClip) => THREE.AnimationAction | null;
  commit: (token: number, fadingAction?: THREE.AnimationAction | null) => void;
  abort: (token: number) => void;
  clear: (fadingAction?: THREE.AnimationAction | null) => void;
  dispose: () => void;
  stats: () => LearnedLifetimeStats;
};

type TrackedRecord = {
  name: string;
  clip: THREE.AnimationClip;
  action: THREE.AnimationAction;
  owners: Set<number>;
  timer: unknown | null;
};

const DEFAULT_FADE_RELEASE_MS = 450;

function isActionActive(
  action: THREE.AnimationAction,
  current: THREE.AnimationAction | null | undefined,
  fading: THREE.AnimationAction | null | undefined,
): boolean {
  if (action === current || action === fading) return true;
  // 学習クリップは timeScale = 0 で手動再生するため isRunning() ではなく isScheduled() + enabled + weight で判定する
  return action.isScheduled() && action.enabled && action.getEffectiveWeight() > 0;
}

function createAbortedSignal(): AbortSignal {
  const controller = new AbortController();
  controller.abort(new DOMException("Aborted", "AbortError"));
  return controller.signal;
}

export function createLearnedLifetime(options: LearnedLifetimeOptions): LearnedLifetime {
  const { actions, getMixer, getCurrent } = options;
  const fadeReleaseMs = options.fadeReleaseMs ?? DEFAULT_FADE_RELEASE_MS;
  const schedule = options.schedule ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
  const cancelSchedule = options.cancelSchedule ?? ((handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>));

  const byAction = new Map<THREE.AnimationAction, TrackedRecord>();
  const tokenClips = new Map<number, Set<TrackedRecord>>();
  const tokenControllers = new Map<number, AbortController>();
  let latestToken = 0;
  let activeToken: number | null = null;
  let disposed = false;

  const isCurrent = (token: number) => !disposed && token === latestToken;

  const abortTokenController = (token: number) => {
    const ctrl = tokenControllers.get(token);
    if (!ctrl) return;
    tokenControllers.delete(token);
    if (!ctrl.signal.aborted) ctrl.abort(new DOMException("Aborted", "AbortError"));
  };

  const abortAllControllers = (exceptToken?: number) => {
    for (const [t, ctrl] of [...tokenControllers.entries()]) {
      if (t === exceptToken) continue;
      tokenControllers.delete(t);
      if (!ctrl.signal.aborted) ctrl.abort(new DOMException("Aborted", "AbortError"));
    }
  };

  const releaseNow = (record: TrackedRecord) => {
    if (record.timer !== null) {
      cancelSchedule(record.timer);
      record.timer = null;
    }
    byAction.delete(record.action);
    if (actions.get(record.name) === record.action) {
      actions.delete(record.name);
    }
    const mixer = getMixer();
    if (mixer) {
      record.action.stop();
      mixer.uncacheAction(record.clip);
      mixer.uncacheClip(record.clip);
    }
  };

  const scheduleRelease = (record: TrackedRecord) => {
    if (record.timer !== null) return;
    record.timer = schedule(() => {
      record.timer = null;
      if (record.owners.size > 0) return;
      if (!disposed && record.action === getCurrent?.()) return;
      releaseNow(record);
    }, fadeReleaseMs);
  };

  const sweepStranded = (fadingAction?: THREE.AnimationAction | null) => {
    const current = getCurrent?.() ?? null;
    for (const record of [...byAction.values()]) {
      if (record.owners.size > 0 || record.timer !== null) continue;
      if (isActionActive(record.action, current, fadingAction)) {
        scheduleRelease(record);
      } else {
        releaseNow(record);
      }
    }
  };

  const retireToken = (token: number, fadingAction?: THREE.AnimationAction | null) => {
    const records = tokenClips.get(token);
    if (!records) return;
    tokenClips.delete(token);
    const current = getCurrent?.() ?? null;
    for (const record of records) {
      record.owners.delete(token);
      if (record.owners.size > 0) continue;
      // 同名クリップが後続ストリームで差し替えられた場合に上書き削除しないよう参照一致を確認する
      if (actions.get(record.name) === record.action) {
        actions.delete(record.name);
      }
      if (isActionActive(record.action, current, fadingAction)) {
        scheduleRelease(record);
      } else {
        releaseNow(record);
      }
    }
  };

  const attachOwner = (
    token: number,
    clipName: string,
    action: THREE.AnimationAction,
    clipOverride?: THREE.AnimationClip,
  ): THREE.AnimationAction => {
    let record = byAction.get(action);
    if (!record) {
      record = {
        name: clipName,
        clip: clipOverride ?? action.getClip(),
        action,
        owners: new Set(),
        timer: null,
      };
      byAction.set(action, record);
    } else if (record.timer !== null) {
      cancelSchedule(record.timer);
      record.timer = null;
    }
    record.owners.add(token);
    let set = tokenClips.get(token);
    if (!set) {
      set = new Set();
      tokenClips.set(token, set);
    }
    set.add(record);
    return action;
  };

  return {
    begin: () => {
      const token = ++latestToken;
      abortAllControllers();
      if (!disposed) {
        tokenControllers.set(token, new AbortController());
        // 未コミットの先行トークンだけを解放し、再生中ストリーム（activeToken）は切替完了まで維持する
        for (const t of [...tokenClips.keys()]) {
          if (t !== activeToken && t !== token) retireToken(t, null);
        }
        sweepStranded(null);
      }
      return token;
    },
    isCurrent,
    signal: (token) => {
      if (disposed || token !== latestToken) return createAbortedSignal();
      return tokenControllers.get(token)?.signal ?? createAbortedSignal();
    },
    claim: (token, clipName) => {
      if (!isCurrent(token)) return null;
      const existing = actions.get(clipName);
      if (!existing) return null;
      return attachOwner(token, clipName, existing);
    },
    register: (token, clipName, clip) => {
      if (!isCurrent(token)) return null;
      const existing = actions.get(clipName);
      if (existing) return attachOwner(token, clipName, existing);
      const mixer = getMixer();
      if (!mixer) return null;
      const action = mixer.clipAction(clip);
      actions.set(clipName, action);
      return attachOwner(token, clipName, action, clip);
    },
    commit: (token, fadingAction = null) => {
      if (!isCurrent(token)) {
        abortTokenController(token);
        if (activeToken === token) activeToken = null;
        retireToken(token, fadingAction);
        sweepStranded(fadingAction);
        return;
      }
      activeToken = token;
      abortAllControllers(token);
      for (const t of [...tokenClips.keys()]) {
        if (t !== token) retireToken(t, fadingAction);
      }
      sweepStranded(fadingAction);
    },
    abort: (token) => {
      abortTokenController(token);
      if (activeToken === token) activeToken = null;
      retireToken(token, null);
      sweepStranded(null);
    },
    clear: (fadingAction = null) => {
      latestToken++;
      activeToken = null;
      abortAllControllers();
      for (const t of [...tokenClips.keys()]) {
        retireToken(t, fadingAction);
      }
      sweepStranded(fadingAction);
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      latestToken++;
      activeToken = null;
      abortAllControllers();
      tokenClips.clear();
      for (const record of [...byAction.values()]) {
        record.owners.clear();
        releaseNow(record);
      }
      byAction.clear();
    },
    stats: () => {
      let deferred = 0;
      for (const record of byAction.values()) {
        if (record.owners.size === 0) deferred++;
      }
      return {
        tracked: byAction.size,
        activeTokens: tokenClips.size,
        deferred,
      };
    },
  };
}
