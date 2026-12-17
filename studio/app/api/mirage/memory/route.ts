import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import {
  recordCompiledSessionInDb,
  rememberFactInDb,
  searchMirageDb,
  type MemoryCategory,
  type StageMode,
} from "@/src/db/mirageRepo";

function toDbCategory(raw?: string): MemoryCategory {
  const v = (raw ?? "").toLowerCase();
  if (v.includes("stage")) return "stage";
  if (v.includes("persona") || v.includes("voice")) return "persona";
  return "owner";
}

export const dynamic = "force-dynamic";

const REPO_ROOT = existsSync(path.join(process.cwd(), "wiki"))
  ? process.cwd()
  : path.resolve(process.cwd(), "..");
const WIKI_DIR = path.join(REPO_ROOT, "wiki");
const MIRAGE_DIR = path.join(WIKI_DIR, "mirage");
const LOG_FILE = path.join(WIKI_DIR, "log.md");

const COMPILER_MODEL = process.env.MIRAGE_MEMORY_MODEL?.trim() || "meta/muse-ember-1.1:free";
const FALLBACK_GEMINI_MODEL =
  process.env.MIRAGE_FALLBACK_GEMINI_MODEL?.trim() || "gemini-3.5-flash-lite";
const ALLOWED_WRITE_PAGES = new Set(["owner-profile", "stage-memories"]);

function todayJst(): string {
  const d = new Date(Date.now() + 9 * 3600_000);
  return d.toISOString().slice(0, 10);
}

function sanitizePageId(raw: string): string | null {
  const clean = raw.trim().replace(/\.md$/i, "");
  if (!/^[a-z0-9_-]{1,64}$/i.test(clean)) return null;
  return clean;
}

async function readMiragePage(pageId: string): Promise<string | null> {
  const safe = sanitizePageId(pageId);
  if (!safe) return null;
  const full = path.join(MIRAGE_DIR, `${safe}.md`);
  try {
    return await fs.readFile(full, "utf-8");
  } catch {
    return null;
  }
}

async function listMiragePages() {
  try {
    const names = (await fs.readdir(MIRAGE_DIR))
      .filter((n) => n.endsWith(".md"))
      .sort();
    const pages = await Promise.all(
      names.map(async (filename) => {
        const full = path.join(MIRAGE_DIR, filename);
        const [content, stat] = await Promise.all([
          fs.readFile(full, "utf-8"),
          fs.stat(full),
        ]);
        return {
          id: filename.replace(/\.md$/i, ""),
          filename,
          content,
          updatedAt: stat.mtime.toISOString(),
        };
      }),
    );
    return pages;
  } catch {
    return [];
  }
}

async function appendWikiLog(summary: string) {
  const line = `- ${todayJst()} [MirageMemory]: ${summary.replace(/\r?\n/g, " ").trim()}\n`;
  try {
    const existing = existsSync(LOG_FILE)
      ? await fs.readFile(LOG_FILE, "utf-8")
      : "# MIRAGE Project LLM Wiki — Log\n\n";
    const sep = existing.endsWith("\n") ? "" : "\n";
    await fs.writeFile(LOG_FILE, `${existing}${sep}${line}`, "utf-8");
  } catch (e) {
    console.error("[mirage/memory] log append failed:", e);
  }
}

function parseJsonLoose<T>(raw: string): T | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate) as T;
  } catch {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(candidate.slice(start, end + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function callOpenRouterJson<T>(prompt: string): Promise<T | null> {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) return null;
  try {
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "http://localhost:3000",
        "X-Title": "MIRAGE Memory Compiler",
      },
      body: JSON.stringify({
        model: COMPILER_MODEL,
        temperature: 0.2,
        messages: [
          {
            role: "system",
            content: "指示された JSON オブジェクトのみを返してください。余計な説明や前置きは不要です。",
          },
          { role: "user", content: prompt },
        ],
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      console.error("[mirage/memory] openrouter error:", res.status, (await res.text()).slice(0, 200));
      return null;
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = data.choices?.[0]?.message?.content;
    if (!text) return null;
    return parseJsonLoose<T>(text);
  } catch (e) {
    console.error("[mirage/memory] openrouter call failed:", e);
    return null;
  }
}

async function callGeminiFallbackJson<T>(prompt: string): Promise<T | null> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return null;
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${FALLBACK_GEMINI_MODEL}:generateContent`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "x-goog-api-key": key,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: "application/json",
        },
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      console.error("[mirage/memory] gemini fallback error:", res.status, (await res.text()).slice(0, 200));
      return null;
    }
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) return null;
    return parseJsonLoose<T>(text);
  } catch (e) {
    console.error("[mirage/memory] gemini fallback failed:", e);
    return null;
  }
}

async function callCompilerJson<T>(prompt: string): Promise<{ result: T | null; provider: "openrouter" | "gemini" | "none" }> {
  const orRes = await callOpenRouterJson<T>(prompt);
  if (orRes) return { result: orRes, provider: "openrouter" };
  const gmRes = await callGeminiFallbackJson<T>(prompt);
  if (gmRes) return { result: gmRes, provider: "gemini" };
  return { result: null, provider: "none" };
}

function mergeTranscriptTurns(
  entries: Array<{ role: string; text: string }>,
): Array<{ role: string; text: string }> {
  const merged: Array<{ role: string; text: string }> = [];
  for (const entry of entries) {
    if (!entry || typeof entry.text !== "string") continue;
    const text = entry.text.trim();
    if (!text) continue;
    const role = entry.role === "user" ? "user" : "assistant";
    const prev = merged[merged.length - 1];
    if (prev && prev.role === role) {
      const sep = /[A-Za-z0-9]$/.test(prev.text) && /^[A-Za-z0-9]/.test(text) ? " " : "";
      prev.text = `${prev.text}${sep}${text}`;
    } else {
      merged.push({ role, text });
    }
  }
  return merged.slice(-60);
}

function deterministicMerge(existing: string, fact: string): string {
  const today = todayJst();
  let next = existing.replace(/最終更新:\s*\d{4}-\d{2}-\d{2}/, `最終更新: ${today}`);
  const bullet = `- ${today}: ${fact.trim()}`;
  if (next.includes(fact.trim())) return next;
  next = next.replace(/^- （まだ未登録[^）]*）\n?/m, "");
  next = next.replace(/^- （会話の中で[^）]*）\n?/m, "");
  return `${next.trimEnd()}\n${bullet}\n`;
}

export async function GET(req: NextRequest) {
  const pageParam = req.nextUrl.searchParams.get("page")?.trim();
  const queryParam = req.nextUrl.searchParams.get("query")?.trim();

  if (pageParam) {
    const safe = sanitizePageId(pageParam);
    if (!safe) {
      return NextResponse.json({ ok: false, error: "invalid page name" }, { status: 400 });
    }
    const content = await readMiragePage(safe);
    if (content === null) {
      return NextResponse.json({ ok: false, error: "page not found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true, page: safe, content });
  }

  const pages = await listMiragePages();

  if (queryParam) {
    const terms = queryParam.toLowerCase().split(/\s+/).filter(Boolean);
    const hits = pages.filter((p) => {
      const hay = `${p.id}\n${p.content}`.toLowerCase();
      return terms.some((t) => hay.includes(t));
    });
    const dbHits = await searchMirageDb(queryParam).catch(() => null);
    return NextResponse.json({
      ok: true,
      query: queryParam,
      matches: hits.map((h) => ({ id: h.id, content: h.content })),
      dbMatches: dbHits,
    });
  }

  // Hot Memory: 接続時に systemInstruction へ注入する最新記憶サマリー（約3,200文字上限）
  const order = ["owner-profile", "stage-memories", "memory-index"];
  const byId = new Map(pages.map((p) => [p.id, p]));
  const sections: string[] = [];
  for (const id of order) {
    const p = byId.get(id);
    if (p) sections.push(`### [${p.id}.md]\n${p.content.trim()}`);
  }
  const hotPrompt = sections.join("\n\n").slice(0, 3200);

  return NextResponse.json({
    ok: true,
    pages,
    hotPrompt,
  });
}

export async function POST(req: NextRequest) {
  let body: {
    action?: "remember" | "compile_session";
    category?: string;
    fact?: string;
    stageMode?: StageMode;
    voiceId?: string;
    transcript?: Array<{ role: string; text: string }>;
    playedSongs?: string[];
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: "invalid json" }, { status: 400 });
  }

  await fs.mkdir(MIRAGE_DIR, { recursive: true });

  if (body.action === "remember") {
    const fact = (body.fact ?? "").trim();
    if (!fact) {
      return NextResponse.json({ ok: false, error: "fact is required" }, { status: 400 });
    }
    const rawCat = sanitizePageId(body.category ?? "owner-profile") ?? "owner-profile";
    const pageId = ALLOWED_WRITE_PAGES.has(rawCat) ? rawCat : "owner-profile";
    const filePath = path.join(MIRAGE_DIR, `${pageId}.md`);
    const existing = (await readMiragePage(pageId)) ?? `# ${pageId}\n\n最終更新: ${todayJst()}\n`;

    const { result: compiled, provider } = await callCompilerJson<{ markdown?: string; summary?: string }>(
      `あなたは MIRAGE の LLM Wiki 記憶コンパイラです。\n` +
        `以下の既存 Markdown ページ（${pageId}.md）に、新しい記憶「${fact}」を自然に統合・上書き更新してください。\n` +
        `ルール:\n` +
        `- 日付「最終更新: ${todayJst()}」を更新する\n` +
        `- 既存のプレースホルダ（「（まだ未登録...）」「（会話の中で...）」）があれば削除して本データへ置き換える\n` +
        `- 古い情報と矛盾する新しい事実（呼び方の変更など）は古い記述を上書きし、重複させない\n` +
        `- 簡潔な日本語 Markdown を保ち、先頭は必ず "# " 見出しにする\n\n` +
        `--- 既存 ${pageId}.md ---\n${existing}\n---\n\n` +
        `出力 JSON 形式: {"markdown": "更新後のMarkdown全文", "summary": "1行の更新要約"}`,
    );

    const nextMd =
      compiled?.markdown && compiled.markdown.trim().startsWith("# ")
        ? `${compiled.markdown.trim()}\n`
        : deterministicMerge(existing, fact);

    await fs.writeFile(filePath, nextMd, "utf-8");
    const summary = compiled?.summary?.trim() || `${pageId}.md に「${fact.slice(0, 60)}」を記録`;
    await appendWikiLog(summary);
    const dbMemory = await rememberFactInDb({
      category: toDbCategory(body.category ?? pageId),
      fact,
    }).catch((e) => {
      console.error("[mirage/memory] DB remember failed:", e);
      return null;
    });

    return NextResponse.json({
      ok: true,
      page: pageId,
      provider,
      model: provider === "openrouter" ? COMPILER_MODEL : provider === "gemini" ? FALLBACK_GEMINI_MODEL : "fallback",
      summary,
      content: nextMd,
      dbMemoryId: dbMemory?.id ?? null,
    });
  }

  if (body.action === "compile_session") {
    const transcript = mergeTranscriptTurns(body.transcript ?? []);
    const playedSongs = (body.playedSongs ?? []).filter((s) => typeof s === "string" && s.trim().length > 0);

    if (transcript.length < 2 && playedSongs.length === 0) {
      return NextResponse.json({ ok: true, changed: false, provider: "skipped", reason: "too short" });
    }

    const ownerMd = (await readMiragePage("owner-profile")) ?? `# オーナーのプロフィール\n\n最終更新: ${todayJst()}\n`;
    const stageMd = (await readMiragePage("stage-memories")) ?? `# ステージの思い出\n\n最終更新: ${todayJst()}\n`;

    const convText = transcript
      .map((t) => `${t.role === "user" ? "ユーザー" : "MIRAGE"}: ${t.text.trim()}`)
      .join("\n");
    const songsText = playedSongs.length > 0 ? playedSongs.join(", ") : "なし";

    const { result: compiled, provider } = await callCompilerJson<{
      changed?: boolean;
      ownerProfile?: string | null;
      stageMemories?: string | null;
      logSummary?: string;
      facts?: Array<{ category?: string; fact: string; importance?: number }>;
    }>(
      `あなたは対話型AIキャラクター MIRAGE の LLM Wiki 記憶コンパイラです。\n` +
        `今日の会話ログと再生・ダンスした曲から、今後も覚えておく価値のある永続情報（相手の名前・呼び方・好み・仕事や日常の近況・好きな曲やアーティスト・印象的な出来事や約束）だけを抽出し、既存ページへ統合更新してください。\n` +
        `ルール:\n` +
        `- 「こんにちは」「ありがとう」「テスト」だけの雑談など、記憶に残す価値がない場合は changed: false にする\n` +
        `- 変更があるページだけ最新全文を返し、変更不要なページは null にする\n` +
        `- 更新するページは「最終更新: ${todayJst()}」にし、プレースホルダ（「（まだ未登録...）」等）を消して簡潔な日本語 Markdown に整理する\n` +
        `- 既存の重要な記憶を勝手に消さない（矛盾する古い情報だけ新しい情報で上書きする）\n` +
        `- 新規に抽出した永続ファクトがあれば facts 配列（最大5件）にも構造化して入れる\n\n` +
        `--- 既存 owner-profile.md ---\n${ownerMd}\n\n` +
        `--- 既存 stage-memories.md ---\n${stageMd}\n\n` +
        `--- 今回踊った曲 ---\n${songsText}\n\n` +
        `--- 今回の会話ログ ---\n${convText}\n\n` +
        `出力 JSON 形式:\n` +
        `{"changed": true|false, "ownerProfile": "全文またはnull", "stageMemories": "全文またはnull", "logSummary": "変更点の1行要約", "facts": [{"category": "owner|stage|persona", "fact": "簡潔な事実", "importance": 1-10}]}`,
    );

    // 記憶変更の有無に関わらず、会話セッションと全ターンを PostgreSQL へ 1 トランザクションで保存
    const dbSession = await recordCompiledSessionInDb({
      stageMode: body.stageMode ?? "dance",
      voiceId: body.voiceId ?? null,
      summary: compiled?.logSummary?.trim() || "",
      provider,
      transcript: transcript.map((t) => ({
        role: t.role === "user" ? "user" : "assistant",
        text: t.text,
      })),
      facts: (compiled?.facts ?? [])
        .filter((f) => f && typeof f.fact === "string" && f.fact.trim().length > 0)
        .map((f) => ({
          category: toDbCategory(f.category),
          fact: f.fact,
          importance: typeof f.importance === "number" ? f.importance : 6,
        })),
      playedSongs,
    }).catch((e) => {
      console.error("[mirage/memory] DB session persist failed:", e);
      return null;
    });

    if (!compiled || !compiled.changed) {
      return NextResponse.json({
        ok: true,
        changed: false,
        provider,
        model: provider === "openrouter" ? COMPILER_MODEL : provider === "gemini" ? FALLBACK_GEMINI_MODEL : "none",
        dbSession,
      });
    }

    const updatedPages: string[] = [];
    if (compiled.ownerProfile && compiled.ownerProfile.trim().startsWith("# ")) {
      await fs.writeFile(path.join(MIRAGE_DIR, "owner-profile.md"), `${compiled.ownerProfile.trim()}\n`, "utf-8");
      updatedPages.push("owner-profile");
    }
    if (compiled.stageMemories && compiled.stageMemories.trim().startsWith("# ")) {
      await fs.writeFile(path.join(MIRAGE_DIR, "stage-memories.md"), `${compiled.stageMemories.trim()}\n`, "utf-8");
      updatedPages.push("stage-memories");
    }

    if (updatedPages.length > 0) {
      await appendWikiLog(compiled.logSummary?.trim() || `セッション会話から ${updatedPages.join(", ")} を更新`);
    }

    return NextResponse.json({
      ok: true,
      changed: updatedPages.length > 0,
      provider,
      model: provider === "openrouter" ? COMPILER_MODEL : provider === "gemini" ? FALLBACK_GEMINI_MODEL : "none",
      updatedPages,
      summary: compiled.logSummary ?? "",
      dbSession,
    });
  }

  return NextResponse.json({ ok: false, error: "unknown action" }, { status: 400 });
}
