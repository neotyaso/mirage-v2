import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export interface MirageVoiceOption {
  id: string;
  displayName: string;
  toneJa: string;
  gender: "female" | "male" | "neutral";
  type: "prebuilt" | "custom";
  recommended?: boolean;
  languageCode?: string;
}

// MIRAGE ステージMC向けに厳選・日本語トーン付けした Gemini Live ボイス一覧
const CURATED_VOICES: MirageVoiceOption[] = [
  { id: "ja-jp-podcaster-2", displayName: "Podcaster 2 (ja-jp-podcaster-2)", toneJa: "★採用デフォルト · 28歳・東京・クリアで自信のあるインタビュアー声", gender: "female", type: "prebuilt", recommended: true, languageCode: "ja-JP" },
  { id: "ja-jp-concierge-3", displayName: "Concierge 3 (ja-jp-concierge-3)", toneJa: "★最終候補 · 30歳・大阪・プロフェッショナルかつ親しみやすい声", gender: "female", type: "prebuilt", recommended: true, languageCode: "ja-JP" },
  { id: "ja-jp-storyteller-1", displayName: "Storyteller 1 (ja-jp-storyteller-1)", toneJa: "★最終候補 · 29歳・東京・引き込まれる共感的なナレーター声", gender: "female", type: "prebuilt", recommended: true, languageCode: "ja-JP" },
  { id: "Zephyr", displayName: "Zephyr", toneJa: "爽やか・クリア・明るい（旧デフォルト）", gender: "female", type: "prebuilt", recommended: true },
  { id: "Kore", displayName: "Kore", toneJa: "クール・芯のあるモード系トーン", gender: "female", type: "prebuilt", recommended: true },
  { id: "Aoede", displayName: "Aoede", toneJa: "表現力豊か・柔らかメロディック", gender: "female", type: "prebuilt", recommended: true },
  { id: "Leda", displayName: "Leda", toneJa: "軽快・若々しく親しみやすい", gender: "female", type: "prebuilt", recommended: true },
  { id: "Despina", displayName: "Despina", toneJa: "滑らか・温かみのある落ち着いた声", gender: "female", type: "prebuilt", recommended: true },
  { id: "Sulafat", displayName: "Sulafat", toneJa: "上品・穏やかで包容力のある声", gender: "female", type: "prebuilt", recommended: true },
  { id: "Erinome", displayName: "Erinome", toneJa: "明瞭・知的でシャープなトーン", gender: "female", type: "prebuilt", recommended: true },
  { id: "Callirrhoe", displayName: "Callirrhoe", toneJa: "伸びやか・余裕のある大人トーン", gender: "female", type: "prebuilt", recommended: true },
  { id: "Autonoe", displayName: "Autonoe", toneJa: "明るくハキハキしたステージ向き", gender: "female", type: "prebuilt" },
  { id: "Laomedeia", displayName: "Laomedeia", toneJa: "華やか・アップビートな盛り上げ系", gender: "female", type: "prebuilt" },
  { id: "Achernar", displayName: "Achernar", toneJa: "ソフト・優しいウィスパー寄り", gender: "female", type: "prebuilt" },
  { id: "Vindemiatrix", displayName: "Vindemiatrix", toneJa: "落ち着き・しっとりした深夜ラジオ調", gender: "female", type: "prebuilt" },
  { id: "Pulcherrima", displayName: "Pulcherrima", toneJa: "凛とした前に出るクリアボイス", gender: "female", type: "prebuilt" },
  { id: "Gacrux", displayName: "Gacrux", toneJa: "安定感のあるナチュラル中音域", gender: "neutral", type: "prebuilt" },
  { id: "Puck", displayName: "Puck", toneJa: "エネルギッシュ・軽快ボーイッシュ", gender: "male", type: "prebuilt" },
  { id: "Fenrir", displayName: "Fenrir", toneJa: "テンション高め・ライブMC系男性", gender: "male", type: "prebuilt" },
  { id: "Charon", displayName: "Charon", toneJa: "落ち着いた低音・クールナレーション", gender: "male", type: "prebuilt" },
  { id: "Orus", displayName: "Orus", toneJa: "芯の太い安定感のある男性トーン", gender: "male", type: "prebuilt" },
];

interface RawRemoteVoice {
  id?: string;
  name?: string;
  display_name?: string;
  displayName?: string;
  description?: string;
  persona?: string;
  accent?: string;
  gender?: string;
  language_code?: string;
  languageCode?: string;
  type?: string;
}

const STAGE_CATEGORY_ORDER = ["podcaster", "commercial", "assistant", "concierge", "storyteller"];

function stageRank(v: MirageVoiceOption): number {
  const lower = v.id.toLowerCase();
  const catIdx = STAGE_CATEGORY_ORDER.findIndex((c) => lower.includes(c));
  const catScore = catIdx >= 0 ? catIdx : 10;
  const genderScore = v.gender === "female" ? 0 : v.gender === "neutral" ? 1 : 2;
  return catScore * 10 + genderScore;
}

function normalizeGender(g?: string): "female" | "male" | "neutral" {
  const s = (g ?? "").toLowerCase();
  if (s.includes("female")) return "female";
  if (s.includes("male")) return "male";
  return "neutral";
}

// 5分間の簡易メモリキャッシュ（メニュー開閉を瞬時にするため）
const cache = new Map<string, { expiresAt: number; payload: unknown }>();
const CACHE_TTL_MS = 5 * 60_000;

export async function GET(req: NextRequest) {
  const key = process.env.GEMINI_API_KEY;
  const search = req.nextUrl.searchParams.get("search")?.trim() ?? "";
  const pageToken = req.nextUrl.searchParams.get("pageToken")?.trim() ?? "";
  // 既定は日本語拡張カタログ (ja-JP) を優先取得。"all" 指定時は全言語から検索
  const lang = req.nextUrl.searchParams.get("lang")?.trim() || "ja-JP";

  if (!key) {
    return NextResponse.json({
      source: "curated",
      voices: CURATED_VOICES,
      nextPageToken: null,
      remoteCount: 0,
    });
  }

  const cacheKey = `${lang}|${search}|${pageToken}`;
  const hit = cache.get(cacheKey);
  if (hit && hit.expiresAt > Date.now()) {
    return NextResponse.json(hit.payload);
  }

  const curatedById = new Map(CURATED_VOICES.map((v) => [v.id.toLowerCase(), v]));
  const remoteVoices: RawRemoteVoice[] = [];
  let nextPageToken: string | null = null;
  let remoteStatus: string = "unavailable";

  // ja-JP 初回表示時は最大2ページ分をまとめて取得して全カテゴリを網羅する
  const maxPages = !pageToken && lang !== "all" ? 2 : 1;

  for (const ver of ["v1beta", "v1alpha"] as const) {
    let cursor = pageToken;
    let ok = false;
    for (let page = 0; page < maxPages; page++) {
      try {
        const qs = new URLSearchParams({ page_size: "100" });
        if (lang !== "all") qs.set("language_code", lang);
        if (search) qs.set("search", search);
        if (cursor) qs.set("page_token", cursor);
        const url = `https://generativelanguage.googleapis.com/${ver}/voices?${qs.toString()}`;
        const res = await fetch(url, {
          method: "GET",
          headers: { "x-goog-api-key": key, Accept: "application/json" },
          signal: AbortSignal.timeout(6000),
        });
        if (!res.ok) {
          remoteStatus = `${ver}:${res.status}`;
          break;
        }
        const data = (await res.json()) as {
          voices?: RawRemoteVoice[];
          next_page_token?: string;
          nextPageToken?: string;
        };
        if (!Array.isArray(data.voices)) break;
        remoteVoices.push(...data.voices);
        nextPageToken = data.next_page_token ?? data.nextPageToken ?? null;
        remoteStatus = `${ver}:ok`;
        ok = true;
        if (!nextPageToken) break;
        cursor = nextPageToken;
      } catch (e) {
        remoteStatus = `${ver}:${(e as Error).name}`;
        break;
      }
    }
    if (ok) break;
  }

  const customList: MirageVoiceOption[] = [];
  const extendedList: MirageVoiceOption[] = [];
  const seen = new Set<string>();

  for (const rv of remoteVoices) {
    const rawId = rv.id ?? rv.name?.replace(/^voices\//, "") ?? "";
    if (!rawId) continue;
    const lower = rawId.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);

    if (curatedById.has(lower)) continue;

    const rawType = (rv.type ?? "").toLowerCase();
    const isCustom =
      rawId.startsWith("voice_") ||
      rawId.startsWith("voicekey_") ||
      rawType.includes("prompted") ||
      rawType.includes("replicated") ||
      rawType.includes("custom");

    const parts = [rv.persona, rv.description, rv.accent]
      .filter((x): x is string => Boolean(x && x.trim()))
      .map((x) => x.trim());

    const item: MirageVoiceOption = {
      id: rawId,
      displayName: `${rv.display_name ?? rv.displayName ?? rawId} (${rawId})`,
      toneJa: parts.join(" · ") || (isCustom ? "カスタム作成ボイス" : "拡張カタログボイス"),
      gender: normalizeGender(rv.gender),
      type: isCustom ? "custom" : "prebuilt",
      recommended: isCustom,
      languageCode: rv.language_code ?? rv.languageCode,
    };

    if (isCustom) customList.push(item);
    else extendedList.push(item);
  }

  extendedList.sort((a, b) => stageRank(a) - stageRank(b) || a.id.localeCompare(b.id));

  const filteredCurated = search
    ? CURATED_VOICES.filter(
        (v) =>
          v.id.toLowerCase().includes(search.toLowerCase()) ||
          v.displayName.toLowerCase().includes(search.toLowerCase()) ||
          v.toneJa.toLowerCase().includes(search.toLowerCase()),
      )
    : CURATED_VOICES;

  const merged = pageToken
    ? [...customList, ...extendedList]
    : [...customList, ...filteredCurated, ...extendedList];

  const payload = {
    source: remoteVoices.length > 0 ? "voices_api" : "curated",
    remoteStatus,
    remoteCount: remoteVoices.length,
    voices: merged,
    nextPageToken,
  };
  cache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, payload });
  return NextResponse.json(payload);
}
