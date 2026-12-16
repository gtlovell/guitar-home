import { NextResponse } from "next/server";
import { ENTITY_TABLE_NAMES } from "@/core";
import { getServerStorage } from "@/server/storage/sqlite-adapter";
import { getConfiguredMlWorkerUrl } from "@/server/storage/assets";
import { getAIProviderSettings } from "@/server/ai/service";

export const dynamic = "force-dynamic";

async function checkMlWorker(workerUrl: string): Promise<{
  status: "connected" | "offline";
  url: string;
  device?: string;
  version?: string;
  backends?: Record<string, Record<string, boolean>>;
}> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 750);
  try {
    const response = await fetch(`${workerUrl.replace(/\/$/, "")}/health`, {
      signal: controller.signal,
      cache: "no-store",
    });
    if (!response.ok) {
      return { status: "offline", url: workerUrl };
    }
    const payload = (await response.json().catch(() => ({}))) as {
      device?: string;
      version?: string;
      backends?: Record<string, Record<string, boolean>>;
    };
    return {
      status: "connected",
      url: workerUrl,
      device: payload.device,
      version: payload.version,
      backends: payload.backends,
    };
  } catch {
    return { status: "offline", url: workerUrl };
  } finally {
    clearTimeout(timeout);
  }
}

export async function GET() {
  const workerUrl = await getConfiguredMlWorkerUrl();

  const [storage, mlWorker, aiSettings] = await Promise.all([
    getServerStorage(),
    checkMlWorker(workerUrl),
    getAIProviderSettings(),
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
      defaultProvider: aiSettings.provider,
      defaultModel: aiSettings.model,
    },
  });
}
