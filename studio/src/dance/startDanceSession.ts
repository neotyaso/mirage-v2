type SessionEffects = {
  prepare(): void;
  startStage(): void;
  setCinema(enabled: boolean): void;
  playTrack(id: "neon"): void;
  motionUrl?: string;
  request(url: string, init: RequestInit): Promise<unknown>;
  warmup(): void;
  connectWithMemory(): Promise<void>;
  onError(message: string): void;
};

export function startDanceSession(
  startedRef: { current: boolean },
  watchOnly: boolean,
  effects: SessionEffects,
) {
  if (startedRef.current) return;
  startedRef.current = true;
  effects.prepare();
  effects.startStage();
  if (watchOnly) {
    effects.setCinema(true);
    effects.playTrack("neon");
    return;
  }

  if (effects.motionUrl) {
    void effects.request(effects.motionUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "a person standing", seconds: 2 }),
      signal: AbortSignal.timeout(240_000),
    }).catch(() => {});
  }
  effects.warmup();
  void effects.connectWithMemory().catch((e) => effects.onError((e as Error).message));
}
