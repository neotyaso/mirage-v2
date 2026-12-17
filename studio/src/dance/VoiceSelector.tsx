"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";

export interface VoiceOptionItem {
  id: string;
  displayName: string;
  toneJa: string;
  gender: "female" | "male" | "neutral";
  type: "prebuilt" | "custom";
  recommended?: boolean;
  languageCode?: string;
}

interface VoiceSelectorProps {
  currentVoice: string;
  isSpeaking: boolean;
  isConnecting: boolean;
  onSelectVoice: (voiceId: string, opts?: { audition?: boolean }) => Promise<void>;
}

type CatalogTab = "recommended" | "ja" | "all";
type GenderFilter = "all" | "female" | "male";

const SHORTLIST_STORAGE_KEY = "mirage.voice.shortlist";

const FALLBACK_VOICES: VoiceOptionItem[] = [
  { id: "Zephyr", displayName: "Zephyr", toneJa: "爽やか・クリア・明るい（既定）", gender: "female", type: "prebuilt", recommended: true },
  { id: "Kore", displayName: "Kore", toneJa: "クール・芯のあるモード系トーン", gender: "female", type: "prebuilt", recommended: true },
  { id: "Aoede", displayName: "Aoede", toneJa: "表現力豊か・柔らかメロディック", gender: "female", type: "prebuilt", recommended: true },
  { id: "Leda", displayName: "Leda", toneJa: "軽快・若々しく親しみやすい", gender: "female", type: "prebuilt", recommended: true },
  { id: "Despina", displayName: "Despina", toneJa: "滑らか・温かみのある落ち着いた声", gender: "female", type: "prebuilt", recommended: true },
  { id: "Sulafat", displayName: "Sulafat", toneJa: "上品・穏やかで包容力のある声", gender: "female", type: "prebuilt", recommended: true },
  { id: "Erinome", displayName: "Erinome", toneJa: "明瞭・知的でシャープなトーン", gender: "female", type: "prebuilt", recommended: true },
  { id: "Callirrhoe", displayName: "Callirrhoe", toneJa: "伸びやか・余裕のある大人トーン", gender: "female", type: "prebuilt", recommended: true },
];

export function VoiceSelector({
  currentVoice,
  isSpeaking,
  isConnecting,
  onSelectVoice,
}: VoiceSelectorProps) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<CatalogTab>("recommended");
  const [gender, setGender] = useState<GenderFilter>("female");
  const [search, setSearch] = useState("");
  const [voicesJa, setVoicesJa] = useState<VoiceOptionItem[]>(FALLBACK_VOICES);
  const [voicesAll, setVoicesAll] = useState<VoiceOptionItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [auditioningId, setAuditioningId] = useState<string | null>(null);
  const [customId, setCustomId] = useState("");
  const [shortlist, setShortlist] = useState<VoiceOptionItem[]>([]);
  const [showShortlist, setShowShortlist] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  // チェック済み候補を localStorage から復元
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(SHORTLIST_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as VoiceOptionItem[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        setShortlist(parsed);
        setShowShortlist(true);
      }
    } catch {
      /* ignore */
    }
  }, []);

  const persistShortlist = (next: VoiceOptionItem[]) => {
    setShortlist(next);
    try {
      window.localStorage.setItem(SHORTLIST_STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };

  const shortlistIds = useMemo(
    () => new Set(shortlist.map((v) => v.id.toLowerCase())),
    [shortlist],
  );

  const toggleShortlist = (item: VoiceOptionItem) => {
    const key = item.id.toLowerCase();
    const exists = shortlistIds.has(key);
    const next = exists
      ? shortlist.filter((v) => v.id.toLowerCase() !== key)
      : [...shortlist, item];
    persistShortlist(next);
    if (!exists) setShowShortlist(true);
  };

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

  // 初回オープン時に日本語カタログ + 厳選HD一覧を取得
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    fetch("/api/live/voices?lang=ja-JP")
      .then((r) => r.json())
      .then((data: { voices?: VoiceOptionItem[] }) => {
        if (!cancelled && Array.isArray(data.voices) && data.voices.length > 0) {
          setVoicesJa(data.voices);
        }
      })
      .catch(() => {
        /* fallback keeps working */
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  // 全言語タブでのリモート検索
  useEffect(() => {
    if (!open || tab !== "all") return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setLoading(true);
      const qs = new URLSearchParams({ lang: "all" });
      if (search.trim()) qs.set("search", search.trim());
      fetch(`/api/live/voices?${qs.toString()}`)
        .then((r) => r.json())
        .then((data: { voices?: VoiceOptionItem[] }) => {
          if (!cancelled && Array.isArray(data.voices)) {
            setVoicesAll(data.voices);
          }
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, tab, search]);

  const visibleVoices = useMemo(() => {
    const base =
      tab === "all"
        ? voicesAll
        : tab === "ja"
          ? voicesJa.filter((v) => v.languageCode?.toLowerCase().startsWith("ja") || v.type === "custom")
          : voicesJa.filter((v) => !v.languageCode || v.recommended || v.type === "custom");

    const q = search.trim().toLowerCase();
    return base.filter((v) => {
      if (gender !== "all" && v.gender !== gender && v.gender !== "neutral") return false;
      if (!q) return true;
      return (
        v.id.toLowerCase().includes(q) ||
        v.displayName.toLowerCase().includes(q) ||
        v.toneJa.toLowerCase().includes(q)
      );
    });
  }, [tab, voicesJa, voicesAll, gender, search]);

  const triggerSelect = async (voiceId: string, audition: boolean) => {
    if (audition) setAuditioningId(voiceId);
    try {
      await onSelectVoice(voiceId, { audition });
    } finally {
      if (audition) setAuditioningId(null);
    }
  };

  const shortCurrent =
    currentVoice.length > 16 ? `${currentVoice.slice(0, 15)}…` : currentVoice;

  return (
    <div className="dj-voice-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`dj-icon dj-voice-btn ${open ? "is-active" : ""}`}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label="MIRAGEの声を切り替える"
        title={`現在のボイス: ${currentVoice}`}
      >
        VOICE: {shortCurrent.toUpperCase()}
      </button>

      {open && (
        <div className="dj-voice-dock" role="dialog" aria-label="ボイス選択と試聴">
          <div className="dj-voice-pop">
            <div className="dj-voice-head">
              <div>
                <strong>MIRAGE VOICE</strong>
                <span>gemini-4-live · リアルタイム切替・試聴</span>
              </div>
              <div className="dj-voice-head-actions">
                <button
                  type="button"
                  className={`dj-voice-pick-toggle ${showShortlist ? "is-on" : ""}`}
                  onClick={() => setShowShortlist((v) => !v)}
                  title="チェックした候補パネルを横に表示/非表示"
                >
                  候補 {shortlist.length}
                </button>
                <button
                  type="button"
                  className="dj-voice-close"
                  onClick={() => setOpen(false)}
                  aria-label="閉じる"
                >
                  ✕
                </button>
              </div>
            </div>

            <div className="dj-voice-tabs">
              <button
                type="button"
                className={tab === "recommended" ? "is-on" : ""}
                onClick={() => setTab("recommended")}
              >
                厳選 HD
              </button>
              <button
                type="button"
                className={tab === "ja" ? "is-on" : ""}
                onClick={() => setTab("ja")}
              >
                日本語カタログ
              </button>
              <button
                type="button"
                className={tab === "all" ? "is-on" : ""}
                onClick={() => setTab("all")}
              >
                全言語 (3000+)
              </button>
            </div>

            <div className="dj-voice-filters">
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="検索 (例: Tokyo, Osaka, Influencer, Kore…)"
                aria-label="ボイスを検索"
              />
              <div className="dj-voice-genders">
                {(["female", "all", "male"] as const).map((g) => (
                  <button
                    key={g}
                    type="button"
                    className={gender === g ? "is-on" : ""}
                    onClick={() => setGender(g)}
                  >
                    {g === "female" ? "女性" : g === "male" ? "男性" : "全て"}
                  </button>
                ))}
              </div>
            </div>

            <div className="dj-voice-list">
              {loading && visibleVoices.length === 0 ? (
                <p className="dj-voice-empty">ボイスカタログを読み込み中…</p>
              ) : visibleVoices.length === 0 ? (
                <p className="dj-voice-empty">該当するボイスが見つかりません</p>
              ) : (
                visibleVoices.map((v) => {
                  const active = v.id.toLowerCase() === currentVoice.toLowerCase();
                  const checked = shortlistIds.has(v.id.toLowerCase());
                  const busy = auditioningId === v.id && (isConnecting || isSpeaking);
                  return (
                    <div
                      key={v.id}
                      className={`dj-voice-item ${active ? "is-selected" : ""} ${checked ? "is-checked" : ""}`}
                      onClick={() => void triggerSelect(v.id, false)}
                    >
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={checked}
                        aria-label={`${v.displayName}を候補にチェック`}
                        className={`dj-voice-check ${checked ? "is-on" : ""}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleShortlist(v);
                        }}
                      >
                        {checked ? "✓" : ""}
                      </button>
                      <div className="dj-voice-meta">
                        <div className="dj-voice-title">
                          <span>{v.displayName}</span>
                          {active && <em>ACTIVE</em>}
                          {v.type === "custom" && <em>CUSTOM</em>}
                        </div>
                        <p>{v.toneJa}</p>
                      </div>
                      <button
                        type="button"
                        className="dj-voice-audition"
                        disabled={auditioningId === v.id && isConnecting}
                        onClick={(e) => {
                          e.stopPropagation();
                          void triggerSelect(v.id, true);
                        }}
                      >
                        {auditioningId === v.id ? "接続中…" : busy ? "発話中" : "試聴"}
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            <form
              className="dj-voice-custom"
              onSubmit={(e) => {
                e.preventDefault();
                const trimmed = customId.trim();
                if (!trimmed) return;
                void triggerSelect(trimmed, true);
              }}
            >
              <input
                value={customId}
                onChange={(e) => setCustomId(e.target.value)}
                placeholder="カスタム voice_... ID またはスピーカー名を指定"
                aria-label="カスタムボイスID"
              />
              <button type="submit" disabled={!customId.trim()}>
                試聴・適用
              </button>
            </form>
          </div>

          {showShortlist && (
            <aside className="dj-voice-shortlist" aria-label="チェックしたボイス候補">
              <div className="dj-voice-head">
                <div>
                  <strong>SHORTLIST ({shortlist.length})</strong>
                  <span>チェックした候補を並べて比較</span>
                </div>
                <div className="dj-voice-head-actions">
                  {shortlist.length > 0 && (
                    <button
                      type="button"
                      className="dj-voice-clear"
                      onClick={() => persistShortlist([])}
                    >
                      全解除
                    </button>
                  )}
                  <button
                    type="button"
                    className="dj-voice-close"
                    onClick={() => setShowShortlist(false)}
                    aria-label="候補パネルを閉じる"
                  >
                    ✕
                  </button>
                </div>
              </div>

              <div className="dj-voice-list">
                {shortlist.length === 0 ? (
                  <p className="dj-voice-empty">
                    左の一覧で良さそうな声にチェックを入れると、ここに候補が並びます
                  </p>
                ) : (
                  shortlist.map((v) => {
                    const active = v.id.toLowerCase() === currentVoice.toLowerCase();
                    const busy = auditioningId === v.id && (isConnecting || isSpeaking);
                    return (
                      <div
                        key={v.id}
                        className={`dj-voice-item ${active ? "is-selected" : ""}`}
                        onClick={() => void triggerSelect(v.id, false)}
                      >
                        <div className="dj-voice-meta">
                          <div className="dj-voice-title">
                            <span>{v.displayName}</span>
                            {active && <em>ACTIVE</em>}
                          </div>
                          <p>{v.toneJa}</p>
                        </div>
                        <div className="dj-voice-item-actions">
                          <button
                            type="button"
                            className="dj-voice-audition"
                            disabled={auditioningId === v.id && isConnecting}
                            onClick={(e) => {
                              e.stopPropagation();
                              void triggerSelect(v.id, true);
                            }}
                          >
                            {auditioningId === v.id ? "接続中…" : busy ? "発話中" : "試聴"}
                          </button>
                          <button
                            type="button"
                            className="dj-voice-remove"
                            aria-label={`${v.displayName}を候補から外す`}
                            title="候補から外す"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleShortlist(v);
                            }}
                          >
                            ✕
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </aside>
          )}
        </div>
      )}
    </div>
  );
}
