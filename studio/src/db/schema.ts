import {
  boolean,
  index,
  integer,
  pgEnum,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const stageModeEnum = pgEnum("stage_mode", ["dance", "head", "talk"]);
export const messageRoleEnum = pgEnum("message_role", ["user", "assistant"]);
export const memoryCategoryEnum = pgEnum("memory_category", ["owner", "stage", "persona"]);
export const danceSourceEnum = pgEnum("dance_source", ["builtin", "learned", "mentioned"]);

export const users = pgTable(
  "users",
  {
    id: serial("id").primaryKey(),
    slug: text("slug").notNull(),
    displayName: text("display_name").notNull(),
    preferredName: text("preferred_name"),
    role: text("role").notNull().default("visitor"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("uq_users_slug").on(t.slug)],
);

export const sessions = pgTable(
  "sessions",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    stageMode: stageModeEnum("stage_mode").notNull().default("dance"),
    voiceId: text("voice_id"),
    summary: text("summary"),
    compilerProvider: text("compiler_provider"),
    turnCount: integer("turn_count").notNull().default(0),
    startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (t) => [index("idx_sessions_user_started").on(t.userId, t.startedAt)],
);

export const messages = pgTable(
  "messages",
  {
    id: serial("id").primaryKey(),
    sessionId: integer("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    role: messageRoleEnum("role").notNull(),
    content: text("content").notNull(),
    turnIndex: integer("turn_index").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("idx_messages_session_turn").on(t.sessionId, t.turnIndex)],
);

export const memories = pgTable(
  "memories",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sourceSessionId: integer("source_session_id").references(() => sessions.id, {
      onDelete: "set null",
    }),
    category: memoryCategoryEnum("category").notNull(),
    fact: text("fact").notNull(),
    importance: integer("importance").notNull().default(5),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("uq_memories_user_cat_fact").on(t.userId, t.category, t.fact),
    index("idx_memories_user_cat_active").on(t.userId, t.category, t.active),
  ],
);

export const dancePlays = pgTable(
  "dance_plays",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sessionId: integer("session_id").references(() => sessions.id, {
      onDelete: "set null",
    }),
    songTitle: text("song_title").notNull(),
    artist: text("artist"),
    source: danceSourceEnum("source").notNull().default("mentioned"),
    playedAt: timestamp("played_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("idx_dance_plays_played_at").on(t.playedAt)],
);
