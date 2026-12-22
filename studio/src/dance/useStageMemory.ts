import { useCallback, useEffect, useRef, useState } from "react";
import type { useGeminiLive } from "../hooks/useGeminiLive";

export function useStageMemory(gemini: ReturnType<typeof useGeminiLive>, playedSongsRef: React.RefObject<string[]>,
  playedSongsCount: number, setPlayedSongsCount: (count: number) => void,
  setMemoryVersion: React.Dispatch<React.SetStateAction<number>>, setLastMemoryNote: (note: string) => void) {
  const { resetTranscript } = gemini;
  const [memoryCompiling, setMemoryCompiling] = useState(false);
  const memoryCompilingRef = useRef(false);
  const lastAutoAttemptSigRef = useRef("");
  const geminiLogRef = useRef<Array<{ role: string; text: string }>>([]);
  const prevGeminiStateRef = useRef<string>("disconnected");
  const connectWithMemory = async () => {
    let hotPrompt: string | undefined;
    try {
      const res = await fetch("/api/mirage/memory", {
        cache: "no-store",
        signal: AbortSignal.timeout(2000),
      });
      if (res.ok) {
        const data = (await res.json()) as { hotPrompt?: string };
        if (data.hotPrompt?.trim()) hotPrompt = data.hotPrompt;
      }
    } catch {
      /* メモリ取得失敗時は通常接続へフォールバック */
    }
    await gemini.connect(hotPrompt);
  };

  useEffect(() => {
    geminiLogRef.current = gemini.log.map(({ role, text }) => ({ role, text }));
  }, [gemini.log]);
  const compileSessionMemory = useCallback(
    async (opts?: { auto?: boolean }) => {
      if (memoryCompilingRef.current) return;
      const transcript = geminiLogRef.current;
      const playedSongs = [...playedSongsRef.current];
      if (transcript.length < 2 && playedSongs.length === 0) return;

      const sig = `${transcript.length}:${playedSongs.length}`;
      if (opts?.auto && lastAutoAttemptSigRef.current === sig) return;
      if (opts?.auto) lastAutoAttemptSigRef.current = sig;

      memoryCompilingRef.current = true;
      setMemoryCompiling(true);
      try {
        const res = await fetch("/api/mirage/memory", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "compile_session",
            transcript: transcript.slice(-200),
            playedSongs,
          }),
          keepalive: true,
        });
        if (res.ok) {
          const data = (await res.json()) as {
            changed?: boolean;
            summary?: string;
            provider?: string;
          };
          if (data.provider === "none") {
            setLastMemoryNote("記憶コンパイラに接続できなかったためログを保持しました");
            return;
          }
          resetTranscript();
          playedSongsRef.current = [];
          setPlayedSongsCount(0);
          lastAutoAttemptSigRef.current = "";
          if (data.changed) {
            setMemoryVersion((v) => v + 1);
            setLastMemoryNote(data.summary || "会話から記憶を更新しました");
          }
        }
      } catch {
        /* ignore background compile errors */
      } finally {
        memoryCompilingRef.current = false;
        setMemoryCompiling(false);
      }
    },
    [resetTranscript, playedSongsRef, setPlayedSongsCount, setMemoryVersion, setLastMemoryNote],
  );

  // 会話や曲リクエストのあと 30 秒静かになったら裏で自動整理
  useEffect(() => {
    if (gemini.log.length < 2 && playedSongsCount === 0) return;
    const timer = window.setTimeout(() => {
      void compileSessionMemory({ auto: true });
    }, 30_000);
    return () => window.clearTimeout(timer);
  }, [gemini.log.length, playedSongsCount, compileSessionMemory]);

  // タイムアウトやエラー等で接続が切れたときも未保存の記憶を自動整理
  useEffect(() => {
    const prev = prevGeminiStateRef.current;
    prevGeminiStateRef.current = gemini.state;
    const wasActive = prev !== "disconnected" && prev !== "error";
    const nowEnded = gemini.state === "disconnected" || gemini.state === "error";
    if (wasActive && nowEnded) {
      void compileSessionMemory({ auto: true });
    }
  }, [gemini.state, compileSessionMemory]);

  // タブを閉じる・リロードする瞬間にも keepalive で未保存ログを送信
  useEffect(() => {
    const onPageHide = () => {
      if (memoryCompilingRef.current) return;
      const transcript = geminiLogRef.current;
      const playedSongs = [...playedSongsRef.current];
      if (transcript.length < 2 && playedSongs.length === 0) return;
      memoryCompilingRef.current = true;
      try {
        void fetch("/api/mirage/memory", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "compile_session",
            transcript: transcript.slice(-200),
            playedSongs,
          }),
          keepalive: true,
        });
      } catch {
        /* ignore */
      }
    };
    window.addEventListener("pagehide", onPageHide);
    return () => window.removeEventListener("pagehide", onPageHide);
  }, [playedSongsRef]);

  return { connectWithMemory, compileSessionMemory, memoryCompiling };
}
