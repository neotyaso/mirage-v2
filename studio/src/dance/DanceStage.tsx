"use client";

import { useSyncExternalStore } from "react";
import { useDanceSession } from "./useDanceSession";
import { StageControls, VisionMonitor, MotionRequest } from "./StageControls";

// Stage changes reload the renderer. Keep server markup stable until hydration.
const subscribe = () => () => {};
const readStage = () => new URLSearchParams(location.search).get("bg") === "veil";

export function DanceStage() {
  const veil = useSyncExternalStore(subscribe, readStage, () => false);
  const name = veil ? "VEIL" : "VOID";
  const number = veil ? "02" : "01";
  const { hostRef, started, cinema, setCinema, controls, vision, request,
    show, clipLabel, mcCaption, startSession } = useDanceSession();

  return (
    <div data-stage={name} className={`dj ${started ? "is-started" : ""} ${cinema ? "is-cinema" : ""}`}>
      <div className="dj-canvas" ref={hostRef} />

      {cinema && (
        <button className="dj-reveal" onClick={() => setCinema(false)} aria-label="操作を表示">
          CONTROLS
        </button>
      )}
      <StageControls stageLabel={name + "　/　" + number} controls={controls} vision={vision} />

      <aside className="dj-readout" data-auto={show.autoPart ? "" : undefined} aria-live="polite">
        <span className="dj-readout-label">NOW / {clipLabel}</span>
        <strong className="dj-readout-clip">{show.mode.toUpperCase()}</strong>
        <span className="dj-readout-bpm">
          {show.autoPart ? <span className="dj-track">{show.trackName}</span> : show.trackName + " · "}
          {show.autoPart ? "≈" : ""}{show.bpm} BPM · {show.autoPart ?? show.section.toUpperCase()}/{show.style.toUpperCase()}{" "}
          {Math.round(show.energy * 100)}
          {show.autoShot && <span className="dj-track">AUTO / {show.autoShot.toUpperCase()}</span>}
        </span>
      </aside>

      {mcCaption && (
        <p className="dj-subtitle" aria-live="polite">
          {mcCaption}
        </p>
      )}

      {vision.visionOn && <VisionMonitor vision={vision} />}
      {started && <MotionRequest request={request} />}

      <div className={`dj-start ${started ? "is-hidden" : ""}`}>
        <div className="dj-start-inner">
          <p className="dj-kicker">STAGE {number}　 /　 {name}</p>
          <h1>
            MIRAGE
          </h1>
          <div className="dj-entry mt-4">
            <button onClick={() => startSession(true)}>▶　WATCH {name}</button>
            <button onClick={() => startSession(false)}>START SESSION</button>
          </div>
          <small>音楽が流れます。WATCH {name} はマイク不要、START SESSION は音声対話を開始します。</small>
        </div>
      </div>
    </div>
  );
}
