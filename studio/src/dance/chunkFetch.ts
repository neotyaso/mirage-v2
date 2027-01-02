import type { MotionData } from "./motion-clips";

export type ChunkFetchErrorKind = "aborted" | "timeout" | "http" | "network" | "malformed";

export class ChunkFetchError extends Error {
  readonly kind: ChunkFetchErrorKind;
  readonly status?: number;
  readonly retryable: boolean;
  readonly retryAfterMs?: number;

  constructor(
    kind: ChunkFetchErrorKind,
    message: string,
    options: { status?: number; retryable: boolean; retryAfterMs?: number; cause?: unknown },
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "ChunkFetchError";
    this.kind = kind;
    this.status = options.status;
    this.retryable = options.retryable;
    this.retryAfterMs = options.retryAfterMs;
  }
}

export type TimerHooks = {
  schedule?: (fn: () => void, ms: number) => unknown;
  cancelSchedule?: (handle: unknown) => void;
};

export type MotionRetryInfo = {
  attempt: number;
  delayMs: number;
  error: ChunkFetchError;
};

export type MotionFetchOptions = TimerHooks & {
  signal?: AbortSignal;
  isCancelled?: () => boolean;
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  onRetry?: (info: MotionRetryInfo) => void;
};

export type PostLearnOnceOptions = TimerHooks & {
  url: string;
  body: Record<string, unknown>;
  signal?: AbortSignal;
  isCancelled?: () => boolean;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
};

export type PostLearnOnceResult = {
  ok: boolean;
  status: number;
  data: Record<string, unknown> | null;
};

export const DEFAULT_POST_TIMEOUT_MS = 360_000;
export const DEFAULT_MOTION_TIMEOUT_MS = 15_000;
export const DEFAULT_MOTION_MAX_ATTEMPTS = 3;
export const MAX_MOTION_ATTEMPTS_CEILING = 5;
export const DEFAULT_MOTION_BASE_DELAY_MS = 200;
export const DEFAULT_MOTION_MAX_DELAY_MS = 2_000;

const defaultSchedule = (fn: () => void, ms: number): unknown => globalThis.setTimeout(fn, ms);
const defaultCancelSchedule = (handle: unknown): void => {
  globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>);
};

export function createAbortError(message = "Request aborted"): ChunkFetchError {
  return new ChunkFetchError("aborted", message, { retryable: false });
}

export function isAbortError(err: unknown): boolean {
  if (err instanceof ChunkFetchError) return err.kind === "aborted";
  if (typeof err === "object" && err !== null && "name" in err) {
    return (err as { name?: unknown }).name === "AbortError";
  }
  return false;
}

/** 冪等なモーションアセット GET でリトライ対象とする一時的 HTTP ステータスのみ true。 */
export function isRetryableMotionStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

function parseRetryAfterMs(headerValue: string | null, maxDelayMs: number): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return undefined;
  const seconds = Number(trimmed);
  if (!Number.isFinite(seconds) || seconds < 0) return undefined;
  return Math.min(maxDelayMs, Math.round(seconds * 1000));
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidKeyTrack(raw: unknown, stride: 3 | 4): boolean {
  if (!isPlainRecord(raw)) return false;
  const { times, values } = raw;
  if (!Array.isArray(times) || !Array.isArray(values)) return false;
  if (values.length !== times.length * stride) return false;
  for (let i = 0; i < times.length; i++) {
    if (typeof times[i] !== "number" || !Number.isFinite(times[i])) return false;
  }
  for (let i = 0; i < values.length; i++) {
    if (typeof values[i] !== "number" || !Number.isFinite(values[i])) return false;
  }
  return true;
}

/** 取得したモーション JSON が破損・不正スキーマでないことを検証する（不正時は非リトライエラー）。 */
export function validateMotionData(raw: unknown): MotionData {
  if (!isPlainRecord(raw)) {
    throw new ChunkFetchError("malformed", "Motion payload must be an object", { retryable: false });
  }
  const { duration, tracks } = raw;
  if (typeof duration !== "number" || !Number.isFinite(duration) || duration <= 0) {
    throw new ChunkFetchError("malformed", "Motion duration must be a positive finite number", { retryable: false });
  }
  if (!isPlainRecord(tracks)) {
    throw new ChunkFetchError("malformed", "Motion tracks must be an object", { retryable: false });
  }
  for (const [bone, track] of Object.entries(tracks)) {
    if (!isPlainRecord(track)) {
      throw new ChunkFetchError("malformed", `Invalid motion track for bone "${bone}"`, { retryable: false });
    }
    if (track.rotation !== undefined && !isValidKeyTrack(track.rotation, 4)) {
      throw new ChunkFetchError("malformed", `Invalid rotation track for bone "${bone}"`, { retryable: false });
    }
    if (track.position !== undefined && !isValidKeyTrack(track.position, 3)) {
      throw new ChunkFetchError("malformed", `Invalid position track for bone "${bone}"`, { retryable: false });
    }
  }
  return raw as MotionData;
}

function createAttemptSignal(
  parentSignal: AbortSignal | undefined,
  timeoutMs: number,
  timers?: TimerHooks,
) {
  const schedule = timers?.schedule ?? defaultSchedule;
  const cancelSchedule = timers?.cancelSchedule ?? defaultCancelSchedule;
  const controller = new AbortController();
  let timedOut = false;
  let timer: unknown | null = null;
  let cleaned = false;

  const clearTimer = () => {
    if (timer !== null) {
      cancelSchedule(timer);
      timer = null;
    }
  };

  const onParentAbort = () => {
    clearTimer();
    if (!controller.signal.aborted) {
      controller.abort(parentSignal?.reason ?? createAbortError());
    }
  };

  if (parentSignal?.aborted) {
    controller.abort(parentSignal.reason ?? createAbortError());
  } else {
    parentSignal?.addEventListener("abort", onParentAbort, { once: true });
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = schedule(() => {
        timer = null;
        if (controller.signal.aborted) return;
        timedOut = true;
        controller.abort(new ChunkFetchError("timeout", `Request timed out after ${timeoutMs}ms`, { retryable: true }));
      }, timeoutMs);
    }
  }

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      if (cleaned) return;
      cleaned = true;
      clearTimer();
      parentSignal?.removeEventListener("abort", onParentAbort);
    },
  };
}

function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(signal.reason ?? createAbortError());
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      reject(signal.reason ?? createAbortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

/** バックオフ待機。signal 発火時はタイマーを即時解除して中断する。 */
export function waitWithAbort(
  ms: number,
  signal?: AbortSignal,
  isCancelled?: () => boolean,
  timers?: TimerHooks,
): Promise<void> {
  if (signal?.aborted || isCancelled?.()) {
    return Promise.reject(createAbortError());
  }
  if (ms <= 0) return Promise.resolve();
  const schedule = timers?.schedule ?? defaultSchedule;
  const cancelSchedule = timers?.cancelSchedule ?? defaultCancelSchedule;
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let timer: unknown | null = null;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      if (timer !== null) {
        cancelSchedule(timer);
        timer = null;
      }
      reject(createAbortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    timer = schedule(() => {
      timer = null;
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      if (signal?.aborted || isCancelled?.()) {
        reject(createAbortError());
      } else {
        resolve();
      }
    }, ms);
  });
}

/**
 * `/api/dance/learn` 向けの単発 POST。外部ジョブ起動や課金処理の二重実行を防ぐため
 * いかなる失敗でもリトライしない。セッション中断・タイムアウト時は即時キャンセルする。
 */
export async function postLearnJsonOnce(options: PostLearnOnceOptions): Promise<PostLearnOnceResult> {
  const {
    url,
    body,
    signal,
    isCancelled,
    timeoutMs = DEFAULT_POST_TIMEOUT_MS,
    fetchFn = globalThis.fetch,
    schedule,
    cancelSchedule,
  } = options;

  if (signal?.aborted || isCancelled?.()) {
    throw createAbortError();
  }

  const attempt = createAttemptSignal(signal, timeoutMs, { schedule, cancelSchedule });
  try {
    const res = await raceWithSignal(
      fetchFn(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: attempt.signal,
      }),
      attempt.signal,
    );
    if (signal?.aborted || isCancelled?.()) {
      throw createAbortError();
    }

    let parsed: unknown;
    try {
      parsed = await raceWithSignal(res.json(), attempt.signal);
    } catch (jsonErr) {
      if (signal?.aborted || isCancelled?.()) throw createAbortError();
      if (attempt.didTimeout()) {
        throw new ChunkFetchError("timeout", `Learn API read timed out after ${timeoutMs}ms`, {
          retryable: false,
          cause: jsonErr,
        });
      }
      if (!res.ok) {
        return { ok: false, status: res.status, data: null };
      }
      throw new ChunkFetchError("malformed", "Invalid JSON from learn API", {
        status: res.status,
        retryable: false,
        cause: jsonErr,
      });
    }

    if (signal?.aborted || isCancelled?.()) {
      throw createAbortError();
    }
    if (!isPlainRecord(parsed)) {
      if (!res.ok) return { ok: false, status: res.status, data: null };
      throw new ChunkFetchError("malformed", "Learn API response must be a JSON object", {
        status: res.status,
        retryable: false,
      });
    }
    return { ok: res.ok, status: res.status, data: parsed };
  } catch (err) {
    if (signal?.aborted || isCancelled?.()) {
      throw createAbortError();
    }
    if (attempt.didTimeout()) {
      throw new ChunkFetchError("timeout", `Learn API timed out after ${timeoutMs}ms`, {
        retryable: false,
        cause: err,
      });
    }
    if (err instanceof ChunkFetchError) throw err;
    if (isAbortError(err)) throw createAbortError();
    throw new ChunkFetchError("network", err instanceof Error ? err.message : String(err), {
      retryable: false,
      cause: err,
    });
  } finally {
    attempt.cleanup();
  }
}

/**
 * 冪等なモーションアセット JSON の GET 専用ローダー。
 * 一時的読取障害（ネットワーク断・タイムアウト・408/429/5xx）のみ有界リトライ＋指数バックオフする。
 * 恒久エラー（その他 4xx・不正 JSON・スキーマ不整合）およびセッション中断では一切リトライしない。
 */
export async function fetchMotionAsset(motionUrl: string, options: MotionFetchOptions = {}): Promise<MotionData> {
  const {
    signal,
    isCancelled,
    maxAttempts: rawMaxAttempts = DEFAULT_MOTION_MAX_ATTEMPTS,
    baseDelayMs = DEFAULT_MOTION_BASE_DELAY_MS,
    maxDelayMs = DEFAULT_MOTION_MAX_DELAY_MS,
    timeoutMs = DEFAULT_MOTION_TIMEOUT_MS,
    fetchFn = globalThis.fetch,
    schedule,
    cancelSchedule,
    onRetry,
  } = options;

  const maxAttempts = Math.max(1, Math.min(MAX_MOTION_ATTEMPTS_CEILING, Math.floor(rawMaxAttempts)));
  const timers: TimerHooks = { schedule, cancelSchedule };

  for (let attemptIdx = 1; attemptIdx <= maxAttempts; attemptIdx++) {
    if (signal?.aborted || isCancelled?.()) {
      throw createAbortError();
    }

    const attempt = createAttemptSignal(signal, timeoutMs, timers);
    let attemptError: ChunkFetchError | null = null;
    try {
      const res = await raceWithSignal(
        fetchFn(motionUrl, {
          method: "GET",
          signal: attempt.signal,
        }),
        attempt.signal,
      );
      if (signal?.aborted || isCancelled?.()) {
        throw createAbortError();
      }
      if (!res.ok) {
        const retryable = isRetryableMotionStatus(res.status);
        const retryAfterMs = retryable ? parseRetryAfterMs(res.headers.get("retry-after"), maxDelayMs) : undefined;
        throw new ChunkFetchError("http", `motion HTTP ${res.status}`, {
          status: res.status,
          retryable,
          retryAfterMs,
        });
      }

      let raw: unknown;
      try {
        raw = await raceWithSignal(res.json(), attempt.signal);
      } catch (jsonErr) {
        if (signal?.aborted || isCancelled?.()) throw createAbortError();
        if (attempt.didTimeout()) {
          throw new ChunkFetchError("timeout", `motion read timed out after ${timeoutMs}ms`, {
            retryable: true,
            cause: jsonErr,
          });
        }
        if (jsonErr instanceof SyntaxError) {
          throw new ChunkFetchError("malformed", "Invalid motion JSON", {
            retryable: false,
            cause: jsonErr,
          });
        }
        throw new ChunkFetchError("network", jsonErr instanceof Error ? jsonErr.message : String(jsonErr), {
          retryable: true,
          cause: jsonErr,
        });
      }

      if (signal?.aborted || isCancelled?.()) {
        throw createAbortError();
      }
      return validateMotionData(raw);
    } catch (err) {
      if (signal?.aborted || isCancelled?.()) {
        attemptError = createAbortError();
      } else if (attempt.didTimeout()) {
        attemptError = new ChunkFetchError("timeout", `motion timed out after ${timeoutMs}ms`, {
          retryable: true,
          cause: err,
        });
      } else if (err instanceof ChunkFetchError) {
        attemptError = err;
      } else if (isAbortError(err)) {
        attemptError = createAbortError();
      } else {
        attemptError = new ChunkFetchError("network", err instanceof Error ? err.message : String(err), {
          retryable: true,
          cause: err,
        });
      }
    } finally {
      attempt.cleanup();
    }

    if (!attemptError.retryable || attemptIdx >= maxAttempts) {
      throw attemptError;
    }

    const expDelay = Math.min(maxDelayMs, Math.max(0, baseDelayMs) * 2 ** (attemptIdx - 1));
    const delayMs =
      attemptError.retryAfterMs !== undefined
        ? Math.min(maxDelayMs, Math.max(expDelay, attemptError.retryAfterMs))
        : expDelay;

    onRetry?.({ attempt: attemptIdx, delayMs, error: attemptError });
    await waitWithAbort(delayMs, signal, isCancelled, timers);
  }

  throw createAbortError();
}
