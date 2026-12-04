import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { NextResponse } from "next/server";

const execFileAsync = promisify(execFile);

export const runtime = "nodejs";
export const maxDuration = 360;

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      query?: unknown;
      id?: unknown;
      chunk?: unknown;
      firstChunkSec?: unknown;
      chunkSec?: unknown;
      worker?: unknown;
      warmup?: unknown;
    };
    const repoRoot = path.resolve(process.cwd(), "..");
    const python = path.join(repoRoot, "motion", ".venv", "bin", "python");
    const script = path.join(repoRoot, "motion", "learn_dance.py");

    if (body.warmup === true) {
      const childEnv: NodeJS.ProcessEnv = {
        ...process.env,
        PATH: `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH ?? ""}`,
      };
      delete childEnv.COLAB_EXTRACT_URLS;
      delete childEnv.NEXT_PUBLIC_MOTION_URL;
      const { stdout } = await execFileAsync(python, [script, "--warmup"], {
        cwd: repoRoot,
        timeout: 20_000,
        env: childEnv,
      });
      const lastLine = stdout.trim().split("\n").at(-1) ?? '{"ok":true}';
      return NextResponse.json(JSON.parse(lastLine));
    }

    const query = typeof body.query === "string" ? body.query.trim() : "";
    const id = typeof body.id === "string" ? body.id.trim() : "";
    if (!query && !id) {
      return NextResponse.json({ ok: false, error: "query or id is required" }, { status: 400 });
    }
    const chunk =
      typeof body.chunk === "number" && Number.isFinite(body.chunk) ? Math.max(0, Math.floor(body.chunk)) : 0;
    const firstChunkSec =
      typeof body.firstChunkSec === "number" && Number.isFinite(body.firstChunkSec)
        ? Math.max(5, Math.min(60, body.firstChunkSec))
        : 5;
    const chunkSec =
      typeof body.chunkSec === "number" && Number.isFinite(body.chunkSec)
        ? Math.max(10, Math.min(60, body.chunkSec))
        : 10;
    const worker =
      typeof body.worker === "number" && Number.isFinite(body.worker) ? Math.max(0, Math.floor(body.worker)) : null;
    const pyArgs = id
      ? [
          script,
          "--id",
          id,
          "--chunk",
          String(chunk),
          "--first-chunk-sec",
          String(firstChunkSec),
          "--chunk-sec",
          String(chunkSec),
          ...(worker !== null ? ["--worker", String(worker)] : []),
        ]
      : [
          script,
          query,
          "--chunk",
          String(chunk),
          "--first-chunk-sec",
          String(firstChunkSec),
          "--chunk-sec",
          String(chunkSec),
          ...(worker !== null ? ["--worker", String(worker)] : []),
        ];

    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH ?? ""}`,
    };
    delete childEnv.COLAB_EXTRACT_URLS;
    delete childEnv.NEXT_PUBLIC_MOTION_URL;

    const { stdout } = await execFileAsync(python, pyArgs, {
      cwd: repoRoot,
      timeout: 360_000,
      maxBuffer: 4 * 1024 * 1024,
      env: childEnv,
    });

    const lastLine = stdout.trim().split("\n").at(-1) ?? "{}";
    const result = JSON.parse(lastLine) as Record<string, unknown>;
    if (!result.ok) {
      return NextResponse.json(result, { status: 500 });
    }
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const stdout = typeof (error as { stdout?: unknown })?.stdout === "string" ? (error as { stdout: string }).stdout : "";
    const lastLine = stdout.trim().split("\n").at(-1);
    if (lastLine) {
      try {
        const parsed = JSON.parse(lastLine) as { error?: string };
        if (parsed.error) return NextResponse.json({ ok: false, error: parsed.error }, { status: 500 });
      } catch {
        /* fall through */
      }
    }
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
