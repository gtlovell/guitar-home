import { NextResponse } from "next/server";
import { ENTITY_TABLE_NAMES } from "@/core";
import { getServerStorage } from "@/server/storage/sqlite-adapter";

export const dynamic = "force-dynamic";

async function checkMlWorker(workerUrl: string): Promise<{
  status: "connected" | "offline";
  url: string;
}> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 750);
  try {
    const response = await fetch(`${workerUrl.replace(/\/$/, "")}/health`, {
      signal: controller.signal,
      cache: "no-store",
    });
    return {
      status: response.ok ? "connected" : "offline",
      url: workerUrl,
    };
  } catch {
    return { status: "offline", url: workerUrl };
  } finally {
    clearTimeout(timeout);
  }
}

export async function GET() {
  const workerUrl = process.env.ML_WORKER_URL || "http://127.0.0.1:8765";

  const [storage, mlWorker] = await Promise.all([
    getServerStorage(),
    checkMlWorker(workerUrl),
  ]);

  const tableRows = storage.adapter.query<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != '_migrations'",
  );

  return NextResponse.json({
    ok: true,
    database: {
      migrationVersion: storage.migrations.currentVersion,
      entityCount: tableRows.length,
      expectedEntityCount: ENTITY_TABLE_NAMES.length,
    },
    mlWorker,
    aiPolicy: {
      allowedProviders: ["openai", "gemini", "xai", "local"],
      defaultProvider: process.env.AI_DEFAULT_PROVIDER || "gemini",
    },
  });
}
