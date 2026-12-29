"use client";

import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { useDanceSession } from "./useDanceSession";
import { CameraSelector, StageControls, VisionMonitor, MotionRequest } from "./StageControls";
import { VeilComparison } from "./VeilComparison";
import { readVeilPreview } from "./veilPreview";
import { canWatchVeil } from "./veilEntry";

const entryMessages = {
  loading: "モデルと幕を準備しています…",
  slow: "モデルの準備に時間がかかっています。届き次第、鑑賞できます。",
  failed: "モデルを読み込めませんでした。",
  fallback: "幕の一部を簡略化して鑑賞できます。",
  ready: "開演の準備ができました。",
};

// Stage changes reload the renderer. Keep server markup stable until hydration.
const subscribe = () => () => {};
const readStage = () => location.search;

export function DanceStage() {
  const search = useSyncExternalStore(subscribe, readStage, () => "");
  const preview = readVeilPreview(search);
  if (preview) return <VeilComparison preview={preview} />;
  return <LiveStage veil={new URLSearchParams(search).get("bg") === "veil"} />;
}

function VeilCinemaControls({ children }: { children: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = panel.current!;
    let timer: number;

    function wake() {
      element.removeAttribute("data-idle");
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!element.contains(document.activeElement)) element.setAttribute("data-idle", "");
      }, 4000);
    }

    // Wait for the tap's click so it cannot activate a control beneath the finger.
    function move(event: PointerEvent) {
      if (event.pointerType !== "touch") wake();
    }

    wake();
    window.addEventListener("pointermove", move);
    window.addEventListener("click", wake);
    window.addEventListener("keydown", wake);
    document.addEventListener("visibilitychange", wake);
    element.addEventListener("focusin", wake);
    element.addEventListener("focusout", wake);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("click", wake);
      window.removeEventListener("keydown", wake);
      document.removeEventListener("visibilitychange", wake);
      element.removeEventListener("focusin", wake);
      element.removeEventListener("focusout", wake);
    };
  }, []);

  return <div className="veil-cinema-controls" role="group" aria-label="鑑賞操作" ref={panel}>{children}</div>;
}

function LiveStage({ veil }: { veil: boolean }) {
  const name = veil ? "VEIL" : "VOID";
  const number = veil ? "02" : "01";
  const { hostRef, started, cinema, setCinema, controls, vision, request,
    show, clipLabel, mcCaption, startSession, veilEntry } = useDanceSession();
  const waiting = veil && !canWatchVeil(veilEntry);
  const reveal = (
    <button className="dj-reveal" onClick={() => setCinema(false)} aria-label="操作を表示">
      CONTROLS
    </button>
  );

  return (
    <div data-stage={name} className={`dj ${started ? "is-started" : ""} ${cinema ? "is-cinema" : ""}`}>
      <div className="dj-canvas" ref={hostRef} />

      {cinema && (controls.watchVeil ? (
        <VeilCinemaControls>
          <CameraSelector controls={controls} />
          {reveal}
        </VeilCinemaControls>
      ) : reveal)}
      <StageControls stageLabel={name + "　/　" + number} controls={controls} vision={vision} />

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
          <p className="dj-kicker">STAGE {number}　 /　 {name}</p>
          <h1>
            MIRAGE
          </h1>
          <div className="dj-entry mt-4">
            <button disabled={waiting} onClick={() => startSession(true)}>▶　WATCH {name}</button>
            <button onClick={() => startSession(false)}>START SESSION</button>
          </div>
          {veil && !started && (
            <small role="status">
              {entryMessages[veilEntry]}
              {veilEntry !== "loading" && veilEntry !== "ready" && (
                <a className="ml-2 underline" href={location.href}>再読み込み</a>
              )}
            </small>
          )}
          <small>
            音楽が流れます。WATCH {name} はマイク不要、START SESSION は音声対話を開始します。
            {veil && " 鑑賞中はタップ・マウス移動・Tab で操作を表示できます。"}
          </small>
        </div>
      </div>
    </div>
  );
}
