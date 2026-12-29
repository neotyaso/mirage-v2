import Link from "next/link";
import { VoiceSelector } from "./VoiceSelector";
import { MemoryPanel } from "./MemoryPanel";
import { fixedShots, type CameraView } from "./camera";
import type { DanceSession } from "./useDanceSession";

const viewLabels = { auto: "自動", front: "全身正面", closeup_pan: "寄り", side_orbit: "斜め" };

export function CameraSelector({ controls }: Pick<DanceSession, "controls">) {
  return (
    <select
      aria-label="鑑賞カメラ"
      className="dj-icon dj-camera"
      value={controls.cameraView}
      onChange={event => controls.setCameraView(event.target.value as CameraView)}
    >
      <option value="auto">CAM · {viewLabels.auto}</option>
      {fixedShots.map(id => <option key={id} value={id}>CAM · {viewLabels[id]}</option>)}
    </select>
  );
}

export function StageControls({ controls, vision, stageLabel }: Pick<DanceSession, "controls" | "vision"> & { stageLabel: string }) {
  const { gemini, toggleTalk, talkConnecting, micOn, handleVoiceSelect, head3dgsOn,
    toggleHead, toggleMusic, head3dgsStatus, memoryVersion, playedSongsCount, memoryCompiling,
    lastMemoryNote, compileSessionMemory, generating, generateWalk, show, cameraView,
    setCameraView, setCinema, toggleMute, muted } = controls;
  const camFixed = cameraView === "front";
  const { visionOn, setVisionOn, visionStatus } = vision;
  return (
    <header className="dj-top">
      <div className="dj-brand">
        <Link className="dj-brand-mark" href="/">
          MIRAGE
        </Link>
        <span className="dj-brand-sub">{stageLabel}</span>
      </div>
      <div className="dj-top-right">
        <span className="dj-live">
          <i />
          {gemini.state === "speaking"
            ? "SPEAKING"
            : gemini.state === "listening"
              ? "LISTENING"
              : "LIVE"}
        </span>
        <button
          className="dj-icon"
          onClick={toggleTalk}
          disabled={talkConnecting}
          aria-label={micOn ? "会話を終了" : "会話を開始"}
        >
          {talkConnecting ? "CONNECTING…" : micOn ? "MIC ON" : "MIC OFF"}
        </button>
        <VoiceSelector
          currentVoice={gemini.voice}
          isSpeaking={gemini.state === "speaking"}
          isConnecting={talkConnecting}
          onSelectVoice={handleVoiceSelect}
        />
        <button
          type="button"
          className={`dj-icon ${visionOn ? "is-vision-on" : ""}`}
          onClick={() => setVisionOn((v) => !v)}
          aria-pressed={visionOn}
          aria-label={visionOn ? "カメラ視覚をオフにする" : "カメラ視覚をオンにする"}
          title="カメラ映像を1FPSでGemini Liveへ送信（MediaPipe人感ゲート＆60fps視線追従付き）"
        >
          {visionOn
            ? visionStatus === "streaming"
              ? "VISION: LIVE"
              : visionStatus === "standby"
                ? "VISION: STANDBY"
                : "VISION: ON"
            : "VISION: OFF"}
        </button>
        <button
          type="button"
          className={`dj-icon ${head3dgsOn ? "is-vision-on" : ""}`}
          onClick={toggleHead}
          aria-pressed={head3dgsOn}
          title="PBR 5本指ボディ × 3DGS RE:4級ヘッドのハイブリッド表示を切り替え"
        >
          {head3dgsStatus === "loading"
            ? "3DGS HEAD…"
            : head3dgsOn
              ? "3DGS HEAD: ON"
              : "3DGS HEAD: OFF"}
        </button>
        <MemoryPanel
          version={memoryVersion}
          hasTranscript={gemini.log.length >= 2 || playedSongsCount > 0}
          compiling={memoryCompiling}
          lastSavedNote={lastMemoryNote}
          onCompileNow={() => compileSessionMemory()}
        />
        <button
          className="dj-icon"
          onClick={generateWalk}
          disabled={generating}
          aria-label="生成した歩行を再生"
          title="テキストから動きを生成（walk）"
        >
          {generating ? "GENERATING…" : "GENERATE"}
        </button>
        <button
          className="dj-icon"
          onClick={toggleMusic}
          aria-label={show.playing ? "音楽を止める" : "音楽をかける"}
        >
          {show.playing ? "STOP MUSIC" : "PLAY MUSIC"}
        </button>
        {controls.watchVeil ? <CameraSelector controls={controls} /> : (
          <button
            className="dj-icon"
            onClick={() => setCameraView(camFixed ? "auto" : "front")}
            aria-label={camFixed ? "カメラを自動切替にする" : "カメラを正面固定にする"}
          >
            {camFixed ? "CAM: FRONT" : "CAM: AUTO"}
          </button>
        )}
        <button className="dj-icon" onClick={() => setCinema(true)}>CINEMA</button>
        <button className="dj-icon" onClick={toggleMute} aria-label={muted ? "音を出す" : "音を消す"}>
          {muted ? "SOUND OFF" : "SOUND ON"}
        </button>
      </div>
    </header>
  );
}

export function VisionMonitor({ vision }: Pick<DanceSession, "vision">) {
  const { visionHudRef, visionPreviewOpen, visionDragging, visionPos, startVisionDrag,
    visionStatus, error, videoRef, setVisionPreviewOpen } = vision;
  return (
    <aside
      ref={visionHudRef}
      className={`dj-vision-hud ${visionPreviewOpen ? "" : "is-collapsed"} ${visionDragging ? "is-dragging" : ""}`}
      style={visionPos ? { left: visionPos.x, top: visionPos.y, bottom: "auto" } : undefined}
      onPointerDown={startVisionDrag}
      aria-label="カメラ視覚モニター（ドラッグで移動可能）"
      title="ドラッグで移動できます"
    >
      <div className="dj-vision-bar">
        <span className={`dj-vision-dot is-${visionStatus}`} />
        <span className="dj-vision-label">
          {error
            ? "CAM ERROR"
            : visionStatus === "streaming"
              ? "LIVE 1FPS · PERSON"
              : visionStatus === "local"
                ? "EYE TRACK · MIC OFF"
                : visionStatus === "standby"
                  ? "STANDBY · NO PERSON"
                  : "STARTING CAM…"}
        </span>
        <button
          type="button"
          className="dj-vision-mini"
          onClick={() => setVisionPreviewOpen((v) => !v)}
          title={visionPreviewOpen ? "小窓を折りたたむ" : "小窓を表示"}
        >
          {visionPreviewOpen ? "−" : "+"}
        </button>
      </div>
      <video
        ref={videoRef}
        playsInline
        muted
        className={`dj-vision-video ${visionPreviewOpen ? "" : "is-hidden"}`}
      />
      {error && <p className="dj-vision-err">{error}</p>}
    </aside>
  );
}

export function MotionRequest({ request }: Pick<DanceSession, "request">) {
  const { sendMotion, learnedSource, lastMotion, setPromptMode, generating, promptMode,
    motionPrompt, setMotionPrompt, motionSeconds, setMotionSeconds, triggerSingleGpuWarmup } = request;
  return (
    <form className="dj-chat" onSubmit={sendMotion}>
      <p className="dj-chat-log">
        {learnedSource ? (
          <>
            元動画:{" "}
            <a
              href={learnedSource.url}
              target="_blank"
              rel="noreferrer"
              style={{ color: "#5ee7ff", textDecoration: "underline" }}
            >
              {learnedSource.title} ↗
            </a>
          </>
        ) : lastMotion ? (
          `> ${lastMotion}`
        ) : (
          "何をしてほしい？（曲名・YouTube URL・してほしい動きを入力）"
        )}
      </p>
      <div className="dj-chat-row">
        <button
          type="button"
          onClick={() => setPromptMode((m) => (m === "dance" ? "motion" : "dance"))}
          disabled={generating}
          title="モード切替: 曲で踊る / 単発の動きを作る"
        >
          {promptMode === "dance" ? "曲で踊る" : "動きを作る"}
        </button>
        <input
          value={motionPrompt}
          onFocus={() => {
            if (promptMode === "dance") triggerSingleGpuWarmup();
          }}
          onChange={(event) => setMotionPrompt(event.target.value)}
          placeholder={
            promptMode === "dance"
              ? "曲名やYouTube URL（例: iKON LOVE SCENARIO）"
              : "してほしい動き（例: a person jumping）"
          }
          aria-label="MIRAGEへのお願い"
          maxLength={200}
        />
        {promptMode === "motion" && (
          <button
            type="button"
            onClick={() => setMotionSeconds((s) => (s === 3 ? 5 : s === 5 ? 8 : 3))}
            disabled={generating}
            title="生成モーションの秒数を切り替え（3s / 5s / 8s）"
          >
            {motionSeconds}s
          </button>
        )}
        <button type="submit" disabled={generating}>
          {generating ? "準備中…" : "お願いする"}
        </button>
      </div>
    </form>
  );
}
