import { useEffect, useRef, useState } from "react";
import type { useGeminiLive } from "../hooks/useGeminiLive";
import { useFaceDetection } from "../hooks/useFaceDetection";
import { captureFrame } from "../vision/capture";

export function useStageVision(talkConnected: boolean, sendVideoFrame: ReturnType<typeof useGeminiLive>["sendVideoFrame"]) {
  const [visionOn, setVisionOn] = useState(false);
  const [visionPreviewOpen, setVisionPreviewOpen] = useState(true);
  const [streamStatus, setVisionStatus] = useState<"off" | "loading" | "standby" | "streaming" | "local">("off");
  const [visionPos, setVisionPos] = useState<{ x: number; y: number } | null>(savedPosition);
  const [visionDragging, setVisionDragging] = useState(false);
  const visionHudRef = useRef<HTMLElement>(null);
  const visionDragRef = useRef<{ offsetX: number; offsetY: number; w: number; h: number } | null>(null);
  const face = useFaceDetection(visionOn);
  const faceRef = useRef(face);
  useEffect(() => { faceRef.current = face; }, [face]);
  // MediaPipe 人感ゲート付き 1FPS 映像ストリーミング（前に人がいる時だけ Gemini Live へ送信）
  useEffect(() => {
    if (!visionOn || !face.ready) return;
    const tick = () => {
      const video = face.videoRef.current;
      if (!video) return;
      const gateActive = face.detectorReadyRef.current;
      const personPresent = gateActive ? face.presentRef.current : true;
      if (!talkConnected) {
        setVisionStatus(personPresent ? "local" : "standby");
        return;
      }
      if (!personPresent) {
        setVisionStatus("standby");
        return;
      }
      const jpeg = captureFrame(video, 512, 0.72);
      if (jpeg && sendVideoFrame(jpeg)) {
        setVisionStatus("streaming");
      }
    };
    const first = window.setTimeout(tick, 250);
    const id = window.setInterval(tick, 1000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(id);
    };
  }, [
    visionOn,
    face.ready,
    face.videoRef,
    face.detectorReadyRef,
    face.presentRef,
    talkConnected,
    sendVideoFrame,
  ]);

  // カメラ小窓のドラッグ位置を localStorage から復元
  function savedPosition() {
    try {
      const raw = window.localStorage.getItem("mirage.vision.pos");
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { x?: number; y?: number };
      if (typeof parsed.x === "number" && typeof parsed.y === "number") {
        return {
          x: Math.max(8, Math.min(window.innerWidth - 180, parsed.x)),
          y: Math.max(8, Math.min(window.innerHeight - 60, parsed.y)),
        };
      }
    } catch {
      /* ignore */
    }
    return null;
  }

  const startVisionDrag = (e: React.PointerEvent<HTMLElement>) => {
    if ((e.target as HTMLElement).closest("button")) return;
    const el = visionHudRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    visionDragRef.current = {
      offsetX: e.clientX - rect.left,
      offsetY: e.clientY - rect.top,
      w: rect.width,
      h: rect.height,
    };
    setVisionDragging(true);
    const onMove = (ev: PointerEvent) => {
      const d = visionDragRef.current;
      if (!d) return;
      const maxX = Math.max(8, window.innerWidth - d.w - 8);
      const maxY = Math.max(8, window.innerHeight - d.h - 8);
      const x = Math.round(Math.max(8, Math.min(maxX, ev.clientX - d.offsetX)));
      const y = Math.round(Math.max(8, Math.min(maxY, ev.clientY - d.offsetY)));
      setVisionPos({ x, y });
    };
    const onUp = () => {
      visionDragRef.current = null;
      setVisionDragging(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      const hud = visionHudRef.current;
      if (hud) {
        const r = hud.getBoundingClientRect();
        try {
          window.localStorage.setItem(
            "mirage.vision.pos",
            JSON.stringify({ x: Math.round(r.left), y: Math.round(r.top) }),
          );
        } catch {
          /* ignore */
        }
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const visionStatus = !visionOn ? "off" : !face.ready ? "loading" : streamStatus;
  return { visionOn, setVisionOn, visionPreviewOpen, setVisionPreviewOpen, visionStatus,
    visionPos, visionDragging, visionHudRef, videoRef: face.videoRef, error: face.error, faceRef, startVisionDrag };
}
