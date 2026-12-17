import { dancePlays, db, getPool, memories } from "./index";
import { ensureDefaultOwner } from "./mirageRepo";

async function main() {
  await db.transaction(async (tx) => {
    const owner = await ensureDefaultOwner(tx);

    const initialMemories = [
      {
        category: "owner" as const,
        fact: "K-POP や話題のダンス曲（iKON「LOVE SCENARIO」、CANDY TUNE「倍倍FIGHT!」等）に関心がある。",
        importance: 8,
      },
      {
        category: "stage" as const,
        fact: "2026-12-10: 新しい声（Podcaster 2）とリアルタイムカメラ視覚が繋がり、お互いの姿を見ながら会話できるようになった。",
        importance: 7,
      },
      {
        category: "persona" as const,
        fact: "MIRAGE の既定ボイスは ja-jp-podcaster-2（最終候補: concierge-3 / storyteller-1）。",
        importance: 8,
      },
    ];

    for (const item of initialMemories) {
      await tx
        .insert(memories)
        .values({
          userId: owner.id,
          category: item.category,
          fact: item.fact,
          importance: item.importance,
        })
        .onConflictDoNothing({
          target: [memories.userId, memories.category, memories.fact],
        });
    }

    const existingSongs = await tx.select().from(dancePlays).limit(1);
    if (existingSongs.length === 0) {
      await tx.insert(dancePlays).values([
        { userId: owner.id, songTitle: "LOVE SCENARIO", artist: "iKON", source: "learned" },
        { userId: owner.id, songTitle: "倍倍FIGHT!", artist: "CANDY TUNE", source: "mentioned" },
      ]);
    }
  });

  console.log("[db:seed] Initial MIRAGE data seeded cleanly.");
  await getPool().end();
}

main().catch((err) => {
  console.error("[db:seed] Failed:", err);
  process.exit(1);
});
