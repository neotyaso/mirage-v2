export type VeilEntry = "loading" | "slow" | "failed" | "fallback" | "ready";

export function canWatchVeil(state: VeilEntry) {
  return state === "ready" || state === "fallback";
}

// The clock starts on the user's click, never in a loader or timer callback.
export function createVeilEntry(report: (state: VeilEntry) => void) {
  let active = true;
  let modelDrawn = false;
  let cloth: boolean | undefined;
  let timedOut = false;
  let state: VeilEntry = "loading";
  report(state);

  function publish(next: VeilEntry) {
    if (!active || state === next) return;
    state = next;
    report(state);
  }

  return {
    clothLoaded(ok: boolean) {
      cloth = ok;
    },
    // Only count a load once the stage has rendered with those assets.
    rendered() {
      if (!active) return;
      modelDrawn = true;
      if (cloth !== undefined) {
        publish(cloth ? "ready" : "fallback");
        active = false;
      } else if (timedOut) {
        publish("fallback");
      }
    },
    timeout() {
      timedOut = true;
      publish(modelDrawn ? "fallback" : "slow");
    },
    failed() {
      publish("failed");
      active = false;
    },
    dispose() {
      active = false;
    },
    get pending() {
      return active;
    },
  };
}
