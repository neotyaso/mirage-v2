import { and, desc, eq, ilike, or, sql } from "drizzle-orm";
import {
  dancePlays,
  db,
  memories,
  messages,
  sessions,
  users,
} from "./index";

export type MemoryCategory = "owner" | "stage" | "persona";
export type StageMode = "dance" | "head" | "talk";

type DbOrTx = Pick<typeof db, "select" | "insert" | "update" | "delete">;

export async function ensureDefaultOwner(client: DbOrTx = db) {
  const existing = await client
    .select()
    .from(users)
    .where(eq(users.slug, "owner"))
    .limit(1);
  if (existing[0]) return existing[0];

  const inserted = await client
    .insert(users)
    .values({
      slug: "owner",
      displayName: "オーナー",
      role: "owner",
    })
    .onConflictDoNothing({ target: users.slug })
    .returning();

  if (inserted[0]) return inserted[0];

  const fallback = await client
    .select()
    .from(users)
    .where(eq(users.slug, "owner"))
    .limit(1);
  return fallback[0]!;
}

export async function rememberFactInDb(params: {
  category: MemoryCategory;
  fact: string;
  sourceSessionId?: number | null;
  importance?: number;
}) {
  const cleanFact = params.fact.trim();
  if (!cleanFact) return null;
  const owner = await ensureDefaultOwner();
  const [row] = await db
    .insert(memories)
    .values({
      userId: owner.id,
      sourceSessionId: params.sourceSessionId ?? null,
      category: params.category,
      fact: cleanFact,
      importance: params.importance ?? 6,
    })
    .onConflictDoNothing({
      target: [memories.userId, memories.category, memories.fact],
    })
    .returning();
  return row ?? null;
}

export async function recordCompiledSessionInDb(params: {
  stageMode?: StageMode;
  voiceId?: string | null;
  summary: string;
  provider: string;
  transcript: Array<{ role: "user" | "assistant"; text: string }>;
  facts?: Array<{ category: MemoryCategory; fact: string; importance?: number }>;
  playedSongs?: string[];
}) {
  // 複数テーブル（sessions / messages / memories / dance_plays）を1トランザクションで原子的に書き込む
  return db.transaction(async (tx) => {
    const owner = await ensureDefaultOwner(tx);
    const now = new Date();

    const [session] = await tx
      .insert(sessions)
      .values({
        userId: owner.id,
        stageMode: params.stageMode ?? "dance",
        voiceId: params.voiceId ?? null,
        summary: params.summary || null,
        compilerProvider: params.provider,
        turnCount: params.transcript.length,
        startedAt: now,
        endedAt: now,
      })
      .returning();

    if (params.transcript.length > 0) {
      await tx.insert(messages).values(
        params.transcript.map((m, idx) => ({
          sessionId: session.id,
          role: m.role,
          content: m.text,
          turnIndex: idx,
        })),
      );
    }

    let insertedMemories = 0;
    for (const f of params.facts ?? []) {
      const clean = f.fact.trim();
      if (!clean) continue;
      const res = await tx
        .insert(memories)
        .values({
          userId: owner.id,
          sourceSessionId: session.id,
          category: f.category,
          fact: clean,
          importance: f.importance ?? 6,
        })
        .onConflictDoNothing({
          target: [memories.userId, memories.category, memories.fact],
        })
        .returning({ id: memories.id });
      if (res.length > 0) insertedMemories += 1;
    }

    const songs = (params.playedSongs ?? []).map((s) => s.trim()).filter(Boolean);
    if (songs.length > 0) {
      await tx.insert(dancePlays).values(
        songs.map((songTitle) => ({
          userId: owner.id,
          sessionId: session.id,
          songTitle,
          source: "learned" as const,
        })),
      );
    }

    return {
      sessionId: session.id,
      messageCount: params.transcript.length,
      insertedMemories,
      playedSongCount: songs.length,
    };
  });
}

export async function searchMirageDb(query: string) {
  const q = `%${query.trim()}%`;
  const [matchedMemories, matchedMessages, matchedSongs] = await Promise.all([
    db
      .select()
      .from(memories)
      .where(and(eq(memories.active, true), ilike(memories.fact, q)))
      .orderBy(desc(memories.importance), desc(memories.createdAt))
      .limit(20),
    db
      .select()
      .from(messages)
      .where(ilike(messages.content, q))
      .orderBy(desc(messages.createdAt))
      .limit(20),
    db
      .select()
      .from(dancePlays)
      .where(or(ilike(dancePlays.songTitle, q), ilike(dancePlays.artist, q)))
      .orderBy(desc(dancePlays.playedAt))
      .limit(20),
  ]);
  return { memories: matchedMemories, messages: matchedMessages, songs: matchedSongs };
}

export async function getMirageDbOverview() {
  const [countsRow, recentSessions, activeMemories, recentSongs] = await Promise.all([
    db.execute(sql`
      SELECT
        (SELECT count(*)::int FROM users) AS users_count,
        (SELECT count(*)::int FROM sessions) AS sessions_count,
        (SELECT count(*)::int FROM messages) AS messages_count,
        (SELECT count(*)::int FROM memories WHERE active = true) AS memories_count,
        (SELECT count(*)::int FROM dance_plays) AS dance_plays_count
    `),
    db
      .select({
        id: sessions.id,
        stageMode: sessions.stageMode,
        voiceId: sessions.voiceId,
        summary: sessions.summary,
        compilerProvider: sessions.compilerProvider,
        turnCount: sessions.turnCount,
        startedAt: sessions.startedAt,
        endedAt: sessions.endedAt,
        userName: users.displayName,
        messageCount: sql<number>`count(${messages.id})::int`,
      })
      .from(sessions)
      .innerJoin(users, eq(sessions.userId, users.id))
      .leftJoin(messages, eq(messages.sessionId, sessions.id))
      .groupBy(sessions.id, users.displayName)
      .orderBy(desc(sessions.startedAt))
      .limit(20),
    db
      .select()
      .from(memories)
      .where(eq(memories.active, true))
      .orderBy(desc(memories.importance), desc(memories.createdAt))
      .limit(50),
    db.select().from(dancePlays).orderBy(desc(dancePlays.playedAt)).limit(20),
  ]);

  return {
    counts: countsRow.rows[0] ?? {},
    sessions: recentSessions,
    memories: activeMemories,
    dancePlays: recentSongs,
  };
}
