import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db, memories } from "@/src/db";
import { getMirageDbOverview, rememberFactInDb, type MemoryCategory } from "@/src/db/mirageRepo";

export const runtime = "nodejs";

export async function GET() {
  try {
    const overview = await getMirageDbOverview();
    return NextResponse.json({ ok: true, ...overview });
  } catch (e) {
    console.error("[mirage/db] GET error:", e);
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : "DB connection failed" },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      category?: MemoryCategory;
      fact?: string;
      importance?: number;
    };
    const fact = (body.fact ?? "").trim();
    if (!fact) {
      return NextResponse.json({ ok: false, error: "fact is required" }, { status: 400 });
    }
    const category: MemoryCategory =
      body.category === "stage" || body.category === "persona" ? body.category : "owner";
    const importance = Math.max(1, Math.min(10, Math.round(body.importance ?? 6)));
    const created = await rememberFactInDb({ category, fact, importance });
    return NextResponse.json({
      ok: true,
      inserted: Boolean(created),
      memory: created,
    });
  } catch (e) {
    console.error("[mirage/db] POST error:", e);
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : "DB insert failed" },
      { status: 500 },
    );
  }
}

export async function DELETE(req: NextRequest) {
  const rawId = req.nextUrl.searchParams.get("memoryId");
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ ok: false, error: "valid memoryId is required" }, { status: 400 });
  }
  try {
    const updated = await db
      .update(memories)
      .set({ active: false, updatedAt: new Date() })
      .where(eq(memories.id, id))
      .returning({ id: memories.id });
    if (updated.length === 0) {
      return NextResponse.json({ ok: false, error: "memory not found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true, archivedId: id });
  } catch (e) {
    console.error("[mirage/db] DELETE error:", e);
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : "DB update failed" },
      { status: 500 },
    );
  }
}
