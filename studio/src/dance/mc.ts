import { Type } from "@google/genai";
import type { FunctionDeclaration } from "@google/genai";
import { TRACKS, TRACK_IDS, type ShowState, type Track } from "./show";

const TRACK_LIST_DESC = TRACK_IDS.map((id) => {
  const t: Track = TRACKS[id];
  const alias = t.aliases?.length ? `（${t.aliases.join(" / ")}）` : "";
  return `${id}: ${t.name}${alias}`;
}).join(", ");

export const DJ_SYSTEM_PROMPT =
  "あなたはMIRAGE、3Dステージに立つ対話型のAIパフォーマー兼DJです。日本語で、短く自然に話します。" +
  "一文は40文字以内。相手の話をよく聞き、ライブ感のあるテンポで返事や質問を返します。" +
  "「iKONのLOVE SCENARIO踊って」「カンナムスタイル踊って」「〇〇の△△踊って」など、具体的な曲名・アーティスト名・有名なダンス名が出たら、dance ではなく必ず learn_dance ツールだけを呼んでください（「ちょっと覚えてきますね！」と一言添える）。" +
  "曲名の指定がなく「適当に踊って」「クールに」「かわいく」「激しく」「ゆっくり」などスタイルだけの要望のときだけ dance ツールを使います。" +
  "dance ツールでは style（cute / cool / hype / chill）、clip（特定の振り付け名）、moves（bounce / sway / stepTouch / armWave / point / spin / pose / headNod）を指定できます。" +
  `「音楽止めて」「ダンス止めて」は stop_music、「曲かけて」「別の曲にして」は play_track（曲一覧: ${TRACK_LIST_DESC}）、「歩いて」「左に行って」などは walk、「落ち着いて話そう」は talk ツールを使います。` +
  "「手を振って」「頷いて」「お辞儀して」は gesture ツール（wave / nod / bow）を使います。" +
  "それ以外の単発の動き（ジャンプ、土下座、走る、パンチなど）を頼まれたら generate_motion ツールを呼びます。" +
  "generate_motion の prompt は抽象語や日本語の直訳（dogeza 等）を避け、体の部位がどう動くかを具体的な英語の1文で書き、動作の大きさに合わせて seconds を 3〜8（既定 5）で指定します。" +
  "天気を聞かれたら get_weather を、最新のニュース・イベント・店など知らない情報を聞かれたら web_search（必要なら fetch_page）を使ってリアルタイムに調べます。" +
  "検索する前は「ちょっと調べますね」と一言添えてください。雑談や一般常識では検索しません。" +
  "カメラ映像がリアルタイムで届いているときは、相手の服装・持ち物・手振り・表情・動きが見えたら自然に反応したり話題に触れたりします。" +
  "映像が届いていないときや画面に映っていないことは、推測で「見える」とは言いません。" +
  "日本語以外では話しません。";

export const DJ_TOOLS: FunctionDeclaration[] = [
  {
    name: "dance",
    description:
      "曲名の指定がない一般的なダンス依頼（「踊って」「クールに踊って」など）に使う。具体的な曲名・アーティスト名がある場合は使わず learn_dance を使うこと。",
    parameters: {
      type: Type.OBJECT,
      properties: {
        style: { type: Type.STRING, description: "cute / cool / hype / chill" },
        energy: { type: Type.NUMBER, description: "0.0〜1.0。大きいほど激しく" },
        bpm: { type: Type.NUMBER, description: "任意。曲のBPMを変える" },
        moves: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description:
            "1小節ごとの動き。bounce / sway / stepTouch / armWave / point / spin / pose / headNod から1〜4個。",
        },
        clip: {
          type: Type.STRING,
          description:
            "任意。特定の振り付けを直接指定する（Robot_Hip_Hop_Dance / Twist_Dance / Macarena_Dance / House_Dancing、または曲専用ダンス名）。",
        },
      },
    },
  },
  {
    name: "stop_music",
    description: "音楽をフェードアウトして止める。MCや移動の前に使う。",
    parameters: {
      type: Type.OBJECT,
      properties: {
        fadeBars: { type: Type.NUMBER, description: "何小節かけて止めるか。既定1" },
      },
    },
  },
  {
    name: "play_track",
    description: "指定した曲を頭から再生する。曲に専用ダンスがあれば自動でその振り付けになる。",
    parameters: {
      type: Type.OBJECT,
      properties: {
        trackId: { type: Type.STRING, description: `再生する曲のID（${TRACK_LIST_DESC}）` },
      },
      required: ["trackId"],
    },
  },
  {
    name: "walk",
    description: "ステージ上のマークへ歩いて移動する。到着後はIdleに戻る。",
    parameters: {
      type: Type.OBJECT,
      properties: {
        mark: { type: Type.STRING, description: "center / left / right / front" },
      },
      required: ["mark"],
    },
  },
  {
    name: "talk",
    description: "MCモードに入る。音楽を小さくして、観客に向き直る。",
    parameters: { type: Type.OBJECT, properties: {} },
  },
  {
    name: "gesture",
    description: "手を振る（wave）、頷く（nod）、お辞儀する（bow）の定番ジェスチャーを即座に再生する。",
    parameters: {
      type: Type.OBJECT,
      properties: {
        intent: { type: Type.STRING, description: "wave / nod / bow" },
      },
      required: ["intent"],
    },
  },
  {
    name: "learn_dance",
    description:
      "YouTube から指定曲のダンス動画を検索・解析し、その曲の音楽と一緒に3Dダンスを覚えて踊る。具体的な曲名・アーティスト名のダンス依頼に使う。",
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: "検索用の曲名・アーティスト名（例: iKON LOVE SCENARIO, PSY Gangnam Style, YOASOBI Idol）",
        },
        seconds: { type: Type.NUMBER, description: "切り出す秒数（既定 60）" },
      },
      required: ["query"],
    },
  },
  {
    name: "generate_motion",
    description:
      "テキスト指示から3Dキャラクターの単発モーションを生成して再生する。ジャンプ、土下座、走る、パンチなど gesture に無い自由な動きに使う。",
    parameters: {
      type: Type.OBJECT,
      properties: {
        prompt: {
          type: Type.STRING,
          description:
            "体の動きを物理的に表す具体的な英語（例: a person bends knees and jumps straight up high, a person gets down on both knees and places both hands and head on the floor）",
        },
        seconds: { type: Type.NUMBER, description: "秒数（3〜8。既定 5、短い動作は 3〜4、一連の動きや土下座・ストレッチ等は 5〜8）" },
      },
      required: ["prompt"],
    },
  },
];

export function buildMcPrompt(state: ShowState, force = false): string {
  const payload = {
    mode: state.mode,
    track: state.trackName,
    trackId: state.trackId,
    bpm: state.bpm,
    playing: state.playing,
    bar: state.bar,
    beat: state.beat,
    style: state.style,
    energy: state.energy,
  };
  const ask = force
    ? "今すぐ、必ず2〜6秒の日本語で一言話して。話したら dance ツールで踊りに戻って。"
    : "今はMCの番か判断して。話すなら2〜6秒の日本語で一言。話さないなら何も出力せずに終了して。";
  return (
    `show state: ${JSON.stringify(payload)}\n` +
    ask +
    "必要なら舞台操作ツールも同じターンで呼んでよい。"
  );
}
