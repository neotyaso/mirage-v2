"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";

interface MemoryPage {
  id: string;
  filename: string;
  content: string;
  updatedAt: string;
}

interface MemoryPanelProps {
  version: number;
  hasTranscript: boolean;
  compiling: boolean;
  lastSavedNote: string | null;
  onCompileNow: () => Promise<void>;
}

const PAGE_LABELS: Record<string, string> = {
  "owner-profile": "相手プロフィール",
  "stage-memories": "ステージの思い出",
  "persona-and-voice": "性格・ボイス",
  "memory-index": "記憶目次",
};

export function MemoryPanel({
  version,
  hasTranscript,
  compiling,
  lastSavedNote,
  onCompileNow,
}: MemoryPanelProps) {
  const [open, setOpen] = useState(false);
  const [pages, setPages] = useState<MemoryPage[]>([]);
  const [activeId, setActiveId] = useState("owner-profile");
  const [loading, setLoading] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  const loadPages = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/mirage/memory", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { pages?: MemoryPage[] };
      if (Array.isArray(data.pages)) {
        setPages(data.pages);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) void loadPages();
  }, [open, version, loadPages]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const activePage = pages.find((p) => p.id === activeId) ?? pages[0] ?? null;

  return (
    <div className="dj-mem-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`dj-icon dj-mem-btn ${open ? "is-active" : ""}`}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label="MIRAGEの記憶（LLM Wiki）を見る"
        title="MIRAGEのLLM Wiki記憶を確認・整理"
      >
        {compiling ? "MEMORY: SAVING…" : "MEMORY"}
      </button>

      {open && (
        <div className="dj-mem-pop" role="dialog" aria-label="MIRAGE LLM Wiki 記憶">
          <div className="dj-voice-head">
            <div>
              <strong>MIRAGE MEMORY (LLM WIKI)</strong>
              <span>wiki/mirage/*.md · 会話から自動コンパイル</span>
            </div>
            <button
              type="button"
              className="dj-voice-close"
              onClick={() => setOpen(false)}
              aria-label="閉じる"
            >
              ✕
            </button>
          </div>

          <div className="dj-mem-tabs">
            {(["owner-profile", "stage-memories", "persona-and-voice"] as const).map((id) => (
              <button
                key={id}
                type="button"
                className={activeId === id ? "is-on" : ""}
                onClick={() => setActiveId(id)}
              >
                {PAGE_LABELS[id] ?? id}
              </button>
            ))}
          </div>

          <div className="dj-mem-body">
            {loading && !activePage ? (
              <p className="dj-voice-empty">記憶を読み込み中…</p>
            ) : activePage ? (
              <pre className="dj-mem-md">{activePage.content}</pre>
            ) : (
              <p className="dj-voice-empty">記憶ページが見つかりません</p>
            )}
          </div>

          {lastSavedNote && <p className="dj-mem-note">✓ {lastSavedNote}</p>}

          <div className="dj-mem-foot">
            <button
              type="button"
              className="dj-mem-action"
              disabled={compiling || !hasTranscript}
              onClick={() => void onCompileNow().then(() => loadPages())}
              title="現在の会話ログから覚えておくべき内容をLLM Wikiへ統合保存"
            >
              {compiling ? "記憶を整理中…" : "今の会話を記憶に整理"}
            </button>
            <button
              type="button"
              className="dj-mem-refresh"
              onClick={() => void loadPages()}
              title="最新ファイルを再読み込み"
            >
              更新
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
