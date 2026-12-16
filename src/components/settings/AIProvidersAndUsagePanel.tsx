"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  Coins,
  Cpu,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import {
  formatUsdCost,
  parseAIFeatureKey,
  type AIModelSpec,
  type AIProviderSettings,
  type AIUsageSummary,
  type ApprovedAIProvider,
} from "@/core";

interface ProviderStatusItem {
  provider: ApprovedAIProvider;
  label: string;
  configured: boolean;
  envVarName: string | null;
  supportsAudio: boolean;
  supportsVision: boolean;
  defaultModel: string;
}

interface AISettingsResponse {
  settings: AIProviderSettings;
  providers: ProviderStatusItem[];
  models: AIModelSpec[];
}

interface AIUsageResponse {
  summary: AIUsageSummary;
}

const PROVIDER_ORDER: readonly ApprovedAIProvider[] = [
  "gemini",
  "openai",
  "xai",
  "local",
] as const;

export interface AIProvidersAndUsagePanelProps {
  onStatusMessage?: (msg: string) => void;
  onErrorMessage?: (msg: string | null) => void;
}

export function AIProvidersAndUsagePanel({
  onStatusMessage,
  onErrorMessage,
}: AIProvidersAndUsagePanelProps) {
  const [settings, setSettings] = useState<AIProviderSettings | null>(null);
  const [providers, setProviders] = useState<ProviderStatusItem[]>([]);
  const [models, setModels] = useState<AIModelSpec[]>([]);
  const [usage, setUsage] = useState<AIUsageSummary | null>(null);

  const [providerDraft, setProviderDraft] = useState<ApprovedAIProvider>("gemini");
  const [modelDraft, setModelDraft] = useState<string>("gemini-2.5-flash");
  const [localEndpointDraft, setLocalEndpointDraft] = useState<string>(
    "http://127.0.0.1:11434/v1",
  );
  const [localModelDraft, setLocalModelDraft] = useState<string>("local-dsp-hybrid");
  const [allowFallbackDraft, setAllowFallbackDraft] = useState<boolean>(true);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [isRefreshingUsage, setIsRefreshingUsage] = useState<boolean>(false);

  const loadSettingsAndUsage = useCallback(async () => {
    setIsRefreshingUsage(true);
    try {
      const [settingsRes, usageRes] = await Promise.all([
        fetch("/api/ai-settings", { cache: "no-store" }),
        fetch("/api/ai-usage", { cache: "no-store" }),
      ]);

      if (settingsRes.ok) {
        const data = (await settingsRes.json()) as AISettingsResponse;
        setSettings(data.settings);
        setProviders(data.providers);
        setModels(data.models);
        setProviderDraft(data.settings.provider);
        setModelDraft(data.settings.model);
        setLocalEndpointDraft(data.settings.localEndpointUrl);
        setLocalModelDraft(data.settings.localModel);
        setAllowFallbackDraft(data.settings.allowSimulatedFallback);
      }

      if (usageRes.ok) {
        const usageData = (await usageRes.json()) as AIUsageResponse;
        setUsage(usageData.summary);
      }
    } finally {
      setIsRefreshingUsage(false);
    }
  }, []);

  useEffect(() => {
    void loadSettingsAndUsage();
  }, [loadSettingsAndUsage]);

  const modelsForSelectedProvider = useMemo(
    () => models.filter((m) => m.provider === providerDraft),
    [models, providerDraft],
  );

  const handleSelectProvider = (nextProvider: ApprovedAIProvider) => {
    setProviderDraft(nextProvider);
    const providerModels = models.filter((m) => m.provider === nextProvider);
    if (nextProvider === "local") {
      setModelDraft(localModelDraft || "local-dsp-hybrid");
    } else if (providerModels[0]) {
      setModelDraft(providerModels[0].id);
    }
  };

  const handleSaveAISettings = async () => {
    onErrorMessage?.(null);
    setIsSaving(true);
    try {
      const res = await fetch("/api/ai-settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: providerDraft,
          model: providerDraft === "local" ? localModelDraft : modelDraft,
          localEndpointUrl: localEndpointDraft,
          localModel: localModelDraft,
          allowSimulatedFallback: allowFallbackDraft,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || "Failed to save AI provider settings");
      }
      const saved = (await res.json()) as AISettingsResponse;
      setSettings(saved.settings);
      setProviders(saved.providers);
      setModels(saved.models);
      setProviderDraft(saved.settings.provider);
      setModelDraft(saved.settings.model);
      onStatusMessage?.(
        `Active AI provider switched to ${saved.settings.provider.toUpperCase()} (${saved.settings.model}).`,
      );
    } catch (err) {
      onErrorMessage?.(
        err instanceof Error ? err.message : "Could not save AI settings",
      );
    } finally {
      setIsSaving(false);
    }
  };

  const activeProviderStatus = useMemo(
    () => providers.find((p) => p.provider === providerDraft) ?? null,
    [providers, providerDraft],
  );

  return (
    <div className="grid gap-5 lg:grid-cols-2" data-testid="ai-settings-and-usage">
      {/* Left: Swappable AI Provider Configuration */}
      <section
        aria-label="AI Provider Configuration"
        data-testid="ai-provider-config-section"
        className="flex flex-col gap-4 rounded-xl p-5"
        style={{
          backgroundColor: "var(--studio-surface)",
          border: "1px solid var(--studio-border)",
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles
              aria-hidden="true"
              className="h-4 w-4"
              style={{ color: "var(--studio-primary-text)" }}
            />
            <h2 className="m-0 text-sm font-semibold">
              AI Provider &amp; Multimodal Engine
            </h2>
          </div>
          <span
            className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[10px]"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-accent)",
            }}
          >
            <ShieldCheck aria-hidden="true" className="h-3 w-3" />
            OpenAI · Gemini · xAI · Local only
          </span>
        </div>

        <p
          className="m-0 text-xs leading-relaxed"
          style={{ color: "var(--studio-ink-secondary)" }}
        >
          Swap between approved server-side AI providers at any time without
          changing lesson or fix-proposal workflows. API keys are read strictly
          from server environment variables (<code>OPENAI_API_KEY</code>,{" "}
          <code>GEMINI_API_KEY</code>, <code>XAI_API_KEY</code>).
        </p>

        {/* Provider Selection Cards */}
        <div
          className="grid grid-cols-2 gap-2"
          role="radiogroup"
          aria-label="Select active AI provider"
        >
          {PROVIDER_ORDER.map((pid) => {
            const info = providers.find((p) => p.provider === pid);
            const selected = providerDraft === pid;
            return (
              <button
                key={pid}
                type="button"
                role="radio"
                aria-checked={selected}
                data-testid={`ai-provider-option-${pid}`}
                onClick={() => handleSelectProvider(pid)}
                className="flex flex-col items-start gap-1 rounded-lg px-3 py-2.5 text-left transition-colors duration-100"
                style={{
                  backgroundColor: selected
                    ? "var(--studio-surface-hover)"
                    : "var(--studio-rail)",
                  border: `1px solid ${
                    selected
                      ? "var(--studio-primary-text)"
                      : "var(--studio-border)"
                  }`,
                }}
              >
                <div className="flex w-full items-center justify-between gap-1">
                  <span className="text-xs font-semibold">
                    {info?.label ?? pid.toUpperCase()}
                  </span>
                  <span
                    className="font-mono text-[10px]"
                    style={{
                      color: info?.configured
                        ? "var(--studio-success)"
                        : "var(--studio-ink-muted)",
                    }}
                  >
                    {info?.configured ? "Key ready" : "DSP fallback"}
                  </span>
                </div>
                <span
                  className="font-mono text-[10px]"
                  style={{ color: "var(--studio-ink-muted)" }}
                >
                  {info?.supportsAudio
                    ? "Audio + JSON"
                    : "DSP-anchored JSON"}
                </span>
              </button>
            );
          })}
        </div>

        {/* Model Selector */}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label
              htmlFor="ai-model-select"
              className="text-xs"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              Active Model
            </label>
            {providerDraft === "local" ? (
              <input
                id="ai-model-select"
                data-testid="ai-local-model-input"
                type="text"
                value={localModelDraft}
                onChange={(e) => {
                  setLocalModelDraft(e.target.value);
                  setModelDraft(e.target.value);
                }}
                placeholder="local-dsp-hybrid or qwen2.5:14b"
                className="h-9 rounded-md px-2.5 font-mono text-xs"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border-strong)",
                  color: "var(--studio-ink)",
                }}
              />
            ) : (
              <select
                id="ai-model-select"
                data-testid="ai-model-select"
                value={modelDraft}
                onChange={(e) => setModelDraft(e.target.value)}
                className="h-9 rounded-md px-2.5 text-xs"
                style={{
                  backgroundColor: "var(--studio-rail)",
                  border: "1px solid var(--studio-border-strong)",
                  color: "var(--studio-ink)",
                }}
              >
                {modelsForSelectedProvider.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor="ai-local-endpoint-input"
              className="text-xs"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              Local OpenAI-Compatible URL (Optional)
            </label>
            <input
              id="ai-local-endpoint-input"
              data-testid="ai-local-endpoint-input"
              type="url"
              value={localEndpointDraft}
              onChange={(e) => setLocalEndpointDraft(e.target.value)}
              placeholder="http://127.0.0.1:11434/v1"
              className="h-9 rounded-md px-2.5 font-mono text-xs"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border-strong)",
                color: "var(--studio-ink)",
              }}
            />
          </div>
        </div>

        <label className="inline-flex cursor-pointer items-center gap-2 text-xs">
          <input
            type="checkbox"
            data-testid="ai-fallback-toggle"
            checked={allowFallbackDraft}
            onChange={(e) => setAllowFallbackDraft(e.target.checked)}
          />
          <span style={{ color: "var(--studio-ink-secondary)" }}>
            Allow local DSP-anchored structured fallback when API key is not set
          </span>
        </label>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div
            data-testid="ai-active-provider-summary"
            className="flex items-center gap-1.5 font-mono text-[11px]"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            {settings ? (
              <>
                <CheckCircle2
                  aria-hidden="true"
                  className="h-3.5 w-3.5"
                  style={{ color: "var(--studio-success)" }}
                />
                <span>
                  Saved: {settings.provider} / {settings.model}
                  {activeProviderStatus?.envVarName && !activeProviderStatus.configured
                    ? ` (${activeProviderStatus.envVarName} unset)`
                    : ""}
                </span>
              </>
            ) : (
              <span>Loading provider config...</span>
            )}
          </div>

          <button
            type="button"
            disabled={isSaving}
            onClick={() => void handleSaveAISettings()}
            data-testid="save-ai-settings-btn"
            className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold disabled:opacity-50"
            style={{
              backgroundColor: "var(--studio-primary)",
              color: "var(--studio-primary-fg)",
            }}
          >
            <Cpu aria-hidden="true" className="h-3.5 w-3.5" />
            <span>{isSaving ? "Saving..." : "Save AI Provider"}</span>
          </button>
        </div>
      </section>

      {/* Right: Cumulative AIUsage Cost & Token Tracker */}
      <section
        aria-label="AI Usage and Cost Tracker"
        data-testid="ai-usage-tracker-section"
        className="flex flex-col gap-4 rounded-xl p-5"
        style={{
          backgroundColor: "var(--studio-surface)",
          border: "1px solid var(--studio-border)",
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Coins
              aria-hidden="true"
              className="h-4 w-4"
              style={{ color: "var(--studio-accent)" }}
            />
            <h2 className="m-0 text-sm font-semibold">
              AI Usage &amp; Cumulative Cost (SQLite)
            </h2>
          </div>
          <button
            type="button"
            disabled={isRefreshingUsage}
            onClick={() => void loadSettingsAndUsage()}
            data-testid="refresh-ai-usage-btn"
            className="inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs disabled:opacity-50"
            style={{
              backgroundColor: "var(--studio-rail)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-ink-secondary)",
            }}
          >
            <RefreshCw
              aria-hidden="true"
              className={`h-3 w-3 ${isRefreshingUsage ? "animate-spin" : ""}`}
            />
            <span>Refresh</span>
          </button>
        </div>

        {/* Summary KPI Cards */}
        <div className="grid grid-cols-3 gap-2.5">
          <div
            className="rounded-lg p-3"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
            }}
          >
            <div
              className="text-[11px]"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              Cumulative Spend
            </div>
            <div
              data-testid="ai-usage-total-cost"
              className="mt-1 font-mono text-base font-bold tabular-nums"
              style={{ color: "var(--studio-primary-text)" }}
            >
              {formatUsdCost(usage?.totalCostUsd ?? 0)}
            </div>
          </div>

          <div
            className="rounded-lg p-3"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
            }}
          >
            <div
              className="text-[11px]"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              Logged Jobs
            </div>
            <div
              data-testid="ai-usage-total-calls"
              className="mt-1 font-mono text-base font-bold tabular-nums"
            >
              {usage?.totalCalls ?? 0}
            </div>
          </div>

          <div
            className="rounded-lg p-3"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
            }}
          >
            <div
              className="text-[11px]"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              Total Tokens
            </div>
            <div
              data-testid="ai-usage-total-tokens"
              className="mt-1 font-mono text-xs font-semibold tabular-nums"
            >
              {((usage?.totalInputTokens ?? 0) + (usage?.totalOutputTokens ?? 0)).toLocaleString()}
            </div>
            <div
              className="font-mono text-[10px] tabular-nums"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              In {(usage?.totalInputTokens ?? 0).toLocaleString()} · Out{" "}
              {(usage?.totalOutputTokens ?? 0).toLocaleString()}
            </div>
          </div>
        </div>

        {/* Per-provider cost pills */}
        {usage ? (
          <div className="grid grid-cols-4 gap-2 font-mono text-[11px] tabular-nums">
            {PROVIDER_ORDER.map((pid) => {
              const bucket = usage.byProvider[pid];
              return (
                <div
                  key={pid}
                  data-testid={`ai-usage-provider-${pid}`}
                  className="rounded-md px-2.5 py-1.5"
                  style={{
                    backgroundColor: "var(--studio-rail)",
                    border: "1px solid var(--studio-border)",
                  }}
                >
                  <div
                    className="text-[10px] uppercase"
                    style={{ color: "var(--studio-ink-muted)" }}
                  >
                    {pid}
                  </div>
                  <div className="font-semibold">
                    {formatUsdCost(bucket.costUsd)}
                  </div>
                  <div
                    className="text-[10px]"
                    style={{ color: "var(--studio-ink-muted)" }}
                  >
                    {bucket.calls} call{bucket.calls === 1 ? "" : "s"}
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}

        {/* Recent AIUsage Log Table (Modern Web Guidance responsive table region) */}
        <div
          tabIndex={0}
          role="region"
          aria-label="Recent AI usage logs"
          className="studio-table-region max-h-48 overflow-y-auto rounded-lg"
          style={{
            backgroundColor: "var(--studio-well)",
            border: "1px solid var(--studio-border)",
          }}
        >
          {usage && usage.recent.length > 0 ? (
            <table
              data-testid="ai-usage-log-table"
              className="w-full border-collapse text-left font-mono text-[11px] tabular-nums"
            >
              <thead
                className="sticky top-0"
                style={{
                  backgroundColor: "var(--studio-rail)",
                  borderBottom: "1px solid var(--studio-border)",
                  color: "var(--studio-ink-muted)",
                }}
              >
                <tr>
                  <th scope="col" className="px-2.5 py-1.5 font-medium">
                    Provider / Model
                  </th>
                  <th scope="col" className="px-2.5 py-1.5 font-medium">
                    Feature
                  </th>
                  <th scope="col" className="px-2.5 py-1.5 text-right font-medium">
                    Tokens
                  </th>
                  <th scope="col" className="px-2.5 py-1.5 text-right font-medium">
                    Cost
                  </th>
                </tr>
              </thead>
              <tbody>
                {usage.recent.slice(0, 12).map((row) => {
                  const parsed = parseAIFeatureKey(row.feature);
                  return (
                    <tr
                      key={row.id}
                      data-testid={`ai-usage-row-${row.id}`}
                      style={{
                        borderBottom: "1px solid var(--studio-border)",
                      }}
                    >
                      <td className="px-2.5 py-1.5">
                        <span className="uppercase">{row.provider}</span> ·{" "}
                        <span style={{ color: "var(--studio-ink-secondary)" }}>
                          {row.model}
                        </span>
                      </td>
                      <td
                        className="px-2.5 py-1.5"
                        style={{ color: "var(--studio-ink-secondary)" }}
                      >
                        {parsed.kind.replace("_", " ")}
                      </td>
                      <td className="px-2.5 py-1.5 text-right">
                        {row.input_tokens}/{row.output_tokens}
                      </td>
                      <td
                        className="px-2.5 py-1.5 text-right font-semibold"
                        style={{ color: "var(--studio-primary-text)" }}
                      >
                        {formatUsdCost(row.cost_estimate)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <div
              className="px-3 py-4 text-center text-xs"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              No AI jobs logged yet. Run Multimodal AI Song-to-Lesson or Propose
              Fix in the Lesson Editor to see live token and USD logs.
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
