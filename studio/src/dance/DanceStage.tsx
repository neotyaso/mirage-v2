"use client";

import { useDanceSession } from "./useDanceSession";
import { StageControls, VisionMonitor, MotionRequest } from "./StageControls";

export function DanceStage() {
  const { hostRef, started, cinema, setCinema, controls, vision, request,
    show, clipLabel, mcCaption, startSession } = useDanceSession();

  return (
    <div className={`dj ${started ? "is-started" : ""} ${cinema ? "is-cinema" : ""}`}>
      <div className="dj-canvas" ref={hostRef} />

      {cinema && (
        <button className="dj-reveal" onClick={() => setCinema(false)} aria-label="操作を表示">
          CONTROLS
        </button>
      )}
      <StageControls controls={controls} vision={vision} />

      <aside className="dj-readout" aria-live="polite">
        <span className="dj-readout-label">NOW / {clipLabel}</span>
        <strong className="dj-readout-clip">{show.mode.toUpperCase()}</strong>
        <span className="dj-readout-bpm">
          {show.trackName} · {show.bpm} BPM · {show.section.toUpperCase()}/{show.style.toUpperCase()}{" "}
          {Math.round(show.energy * 100)}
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
          <p className="dj-kicker">STAGE 01　 /　 VOID</p>
          <h1>
            MIRAGE
            <span>LIVE PERFORMANCE</span>
          </h1>
          <p className="dj-start-copy">DANCE ELECTRO　 /　 120 BPM</p>
          <div className="dj-entry">
            <button onClick={() => startSession(true)}>▶　WATCH VOID</button>
            <button onClick={() => startSession(false)}>START SESSION</button>
          </div>
          <small>音楽が流れます。WATCH VOID はマイク不要、START SESSION は音声対話を開始します。</small>
        </div>
      </div>
    </div>
  );
}
