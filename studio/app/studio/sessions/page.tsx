"use client";

import { useCallback, useEffect, useState } from "react";

interface DbCounts {
  users_count?: number;
  sessions_count?: number;
  messages_count?: number;
  memories_count?: number;
  dance_plays_count?: number;
}

interface SessionRow {
  id: number;
  stageMode: string;
  voiceId: string | null;
  summary: string | null;
  compilerProvider: string | null;
  turnCount: number;
  startedAt: string;
  userName: string;
  messageCount: number;
}

interface MemoryRow {
  id: number;
  category: "owner" | "stage" | "persona";
  fact: string;
  importance: number;
  createdAt: string;
}

interface DancePlayRow {
  id: number;
  songTitle: string;
  artist: string | null;
  source: string;
  playedAt: string;
}

export default function SessionsPage() {
  const [counts, setCounts] = useState<DbCounts>({});
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [memories, setMemories] = useState<MemoryRow[]>([]);
  const [dancePlays, setDancePlays] = useState<DancePlayRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const [newCategory, setNewCategory] = useState<"owner" | "stage" | "persona">("owner");
  const [newFact, setNewFact] = useState("");
  const [saving, setSaving] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/mirage/db", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "DB取得失敗");
      setCounts(data.counts ?? {});
      setSessions(data.sessions ?? []);
      setMemories(data.memories ?? []);
      setDancePlays(data.dancePlays ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleAddMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFact.trim()) return;
    setSaving(true);
    try {
      const res = await fetch("/api/mirage/db", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ category: newCategory, fact: newFact.trim(), importance: 7 }),
      });
      if (!res.ok) throw new Error("登録失敗");
      setNewFact("");
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleArchiveMemory = async (id: number) => {
    await fetch(`/api/mirage/db?memoryId=${id}`, { method: "DELETE" });
    await refresh();
  };

  const statCards = [
    { label: "users", value: counts.users_count ?? 0 },
    { label: "sessions", value: counts.sessions_count ?? 0 },
    { label: "messages", value: counts.messages_count ?? 0 },
    { label: "memories (active)", value: counts.memories_count ?? 0 },
    { label: "dance_plays", value: counts.dance_plays_count ?? 0 },
  ];

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">PostgreSQL Sessions &amp; Memory</h1>
          <p className="text-sm text-gray-500">
            Drizzle ORM + PostgreSQL 17（`mirage` DB）の実データをライブ表示・操作
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
        >
          {loading ? "更新中…" : "再読み込み"}
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          DBエラー: {error}
        </div>
      )}

      {/* 5テーブル件数 */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {statCards.map((c) => (
          <div key={c.label} className="rounded-xl border border-gray-200 bg-white p-4 shadow-xs">
            <div className="text-xs font-mono text-gray-500">{c.label}</div>
            <div className="mt-1 text-2xl font-bold text-gray-900">{c.value}</div>
          </div>
        ))}
      </div>

      {/* 構造化記憶（memories） */}
      <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-xs space-y-4">
        <h2 className="text-base font-semibold text-gray-900">memories（構造化記憶・論理削除対応）</h2>
        <form onSubmit={handleAddMemory} className="flex flex-wrap gap-2">
          <select
            value={newCategory}
            onChange={(e) => setNewCategory(e.target.value as "owner" | "stage" | "persona")}
            className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm text-gray-800"
          >
            <option value="owner">owner</option>
            <option value="stage">stage</option>
            <option value="persona">persona</option>
          </select>
          <input
            type="text"
            value={newFact}
            onChange={(e) => setNewFact(e.target.value)}
            placeholder="PostgreSQL に記憶を追加（例: 好きな食べ物はラーメン）"
            className="flex-1 min-w-[240px] rounded-lg border border-gray-300 px-3 py-1.5 text-sm text-gray-900"
          />
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg bg-blue-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {saving ? "保存中…" : "INSERT"}
          </button>
        </form>

        <div className="divide-y divide-gray-100">
          {memories.map((m) => (
            <div key={m.id} className="flex items-center justify-between gap-4 py-2.5 text-sm">
              <div className="flex items-center gap-2.5">
                <span className="rounded bg-gray-100 px-2 py-0.5 font-mono text-xs text-gray-700">
                  #{m.id} {m.category}
                </span>
                <span className="text-gray-900">{m.fact}</span>
              </div>
              <button
                type="button"
                onClick={() => void handleArchiveMemory(m.id)}
                className="shrink-0 text-xs text-red-600 hover:underline"
              >
                論理削除
              </button>
            </div>
          ))}
          {memories.length === 0 && (
            <div className="py-4 text-sm text-gray-400">記憶がまだありません</div>
          )}
        </div>
      </section>

      {/* セッション一覧（JOIN + COUNT） */}
      <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-xs space-y-3">
        <h2 className="text-base font-semibold text-gray-900">sessions（会話履歴・messages JOIN 集計）</h2>
        <div className="overflow-x-auto">
          <table className="min-w-full text-left text-sm">
            <thead className="border-b border-gray-200 text-xs text-gray-500">
              <tr>
                <th className="py-2 pr-4">ID</th>
                <th className="py-2 pr-4">Mode</th>
                <th className="py-2 pr-4">User</th>
                <th className="py-2 pr-4">Turns</th>
                <th className="py-2 pr-4">Provider</th>
                <th className="py-2 pr-4">Summary</th>
                <th className="py-2">Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {sessions.map((s) => (
                <tr key={s.id}>
                  <td className="py-2 pr-4 font-mono text-xs">#{s.id}</td>
                  <td className="py-2 pr-4">{s.stageMode}</td>
                  <td className="py-2 pr-4">{s.userName}</td>
                  <td className="py-2 pr-4">{s.messageCount}</td>
                  <td className="py-2 pr-4 font-mono text-xs">{s.compilerProvider ?? "-"}</td>
                  <td className="py-2 pr-4 text-gray-700">{s.summary || "（雑談・要約なし）"}</td>
                  <td className="py-2 text-xs text-gray-500">
                    {new Date(s.startedAt).toLocaleString("ja-JP")}
                  </td>
                </tr>
              ))}
              {sessions.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-4 text-center text-gray-400">
                    まだセッションが記録されていません（/dance または /head で会話終了すると自動保存されます）
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* ダンス曲履歴 */}
      <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-xs space-y-3">
        <h2 className="text-base font-semibold text-gray-900">dance_plays（曲履歴）</h2>
        <div className="flex flex-wrap gap-2">
          {dancePlays.map((d) => (
            <div
              key={d.id}
              className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-1.5 text-sm text-gray-800"
            >
              <span className="font-medium">{d.songTitle}</span>
              {d.artist && <span className="ml-1.5 text-xs text-gray-500">— {d.artist}</span>}
              <span className="ml-2 rounded bg-white px-1.5 py-0.5 font-mono text-[11px] text-gray-500">
                {d.source}
              </span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
