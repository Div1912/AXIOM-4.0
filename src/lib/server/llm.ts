import "server-only";
import { readServerConfig } from "@/lib/server/config";
import type { FinancialPolicyRecord, ObjectiveRecord } from "@/types/finance";
import type { ChallengerFinding, ObjectiveInterpretation } from "@/types/intelligence";

const ANTHROPIC_API = "https://api.anthropic.com/v1";
const ANTHROPIC_VERSION = "2023-06-01";
const MODEL_CHECK_TIMEOUT_MS = 3_000;
const INFERENCE_TIMEOUT_MS = 8_000;
const MAX_RETRIES = 1;

export interface LlmTransport {
  fetch?: typeof fetch;
  apiKey?: string;
  configuredModel?: string;
  /** True only when the configured model was explicitly overridden via env instead of config placeholder. */
  explicitModelConfigured?: boolean;
}

export interface VerifiedLlmAvailability {
  available: boolean;
  provider: "anthropic";
  verifiedModelId: string | null;
  configuredModel: string | null;
  reason: string;
}

interface AnthropicModelsResponse {
  data?: Array<{ id?: unknown; display_name?: unknown }>;
}

interface AnthropicMessagesResponse {
  id?: unknown;
  model?: unknown;
  content?: Array<{ type?: unknown; name?: unknown; input?: unknown }>;
}

const cachedModels = new Map<string, { verifiedAtMs: number; modelIds: string[] }>();

function resolveCredentials(transport?: LlmTransport) {
  const cfg = readServerConfig();
  const apiKey = transport?.apiKey ?? cfg.agent.apiKey;
  const envExplicit = transport?.explicitModelConfigured ?? Boolean(process.env.AXIOM_AGENT_MODEL?.trim());
  const configuredModel = transport?.configuredModel ?? (envExplicit ? cfg.agent.model : undefined);
  return { apiKey, configuredModel, envExplicit, fetchFn: transport?.fetch ?? fetch };
}

async function fetchJsonWithTimeout<T>(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  retries = 0
): Promise<{ status: number; data: T | null }> {
  let attempt = 0;
  while (true) {
    try {
      const res = await fetchFn(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      if ((res.status === 429 || res.status >= 500) && attempt < retries) {
        attempt++;
        await new Promise((r) => setTimeout(r, 350));
        continue;
      }
      const data = (await res.json().catch(() => null)) as T | null;
      return { status: res.status, data };
    } catch {
      if (attempt < retries) {
        attempt++;
        continue;
      }
      return { status: 0, data: null };
    }
  }
}

/** Verifies an actual Anthropic model against GET /v1/models without ever invoking unverified placeholder names. */
export async function verifyAvailableModel(transport?: LlmTransport): Promise<VerifiedLlmAvailability> {
  const { apiKey, configuredModel, fetchFn } = resolveCredentials(transport);
  if (!apiKey) {
    return {
      available: false,
      provider: "anthropic",
      verifiedModelId: null,
      configuredModel: configuredModel ?? null,
      reason: "ANTHROPIC_API_KEY is not configured.",
    };
  }

  const cacheKey = `${apiKey.slice(0, 8)}:${configuredModel ?? "auto"}`;
  const cached = !transport?.fetch ? cachedModels.get(cacheKey) : undefined;
  let modelIds = cached && Date.now() - cached.verifiedAtMs < 10 * 60_000 ? cached.modelIds : null;

  if (!modelIds) {
    const res = await fetchJsonWithTimeout<AnthropicModelsResponse>(
      fetchFn,
      `${ANTHROPIC_API}/models?limit=20`,
      {
        method: "GET",
        headers: { "x-api-key": apiKey, "anthropic-version": ANTHROPIC_VERSION },
        cache: "no-store",
      },
      MODEL_CHECK_TIMEOUT_MS,
      0
    );
    if (res.status !== 200 || !Array.isArray(res.data?.data)) {
      return {
        available: false,
        provider: "anthropic",
        verifiedModelId: null,
        configuredModel: configuredModel ?? null,
        reason: res.status ? `Anthropic model lookup returned HTTP ${res.status}.` : "Anthropic model lookup timed out.",
      };
    }
    modelIds = res.data.data
      .map((m) => (typeof m?.id === "string" ? m.id.trim() : ""))
      .filter((id) => id.startsWith("claude-"));
    if (!transport?.fetch && modelIds.length > 0) {
      cachedModels.set(cacheKey, { verifiedAtMs: Date.now(), modelIds });
    }
  }

  if (modelIds.length === 0) {
    return {
      available: false,
      provider: "anthropic",
      verifiedModelId: null,
      configuredModel: configuredModel ?? null,
      reason: "No verified Claude models were returned by Anthropic.",
    };
  }

  if (configuredModel) {
    if (!modelIds.includes(configuredModel)) {
      return {
        available: false,
        provider: "anthropic",
        verifiedModelId: null,
        configuredModel,
        reason: `Configured AXIOM_AGENT_MODEL (${configuredModel}) is not available on Anthropic.`,
      };
    }
    return {
      available: true,
      provider: "anthropic",
      verifiedModelId: configuredModel,
      configuredModel,
      reason: `Verified live Anthropic model ${configuredModel}.`,
    };
  }

  return {
    available: true,
    provider: "anthropic",
    verifiedModelId: modelIds[0],
    configuredModel: null,
    reason: `Verified live Anthropic model ${modelIds[0]}.`,
  };
}

async function invokeStructuredTool<T extends Record<string, unknown>>(
  toolName: string,
  description: string,
  inputSchema: Record<string, unknown>,
  system: string,
  userContent: string,
  transport?: LlmTransport
): Promise<{ ok: true; modelId: string; input: T } | { ok: false; reason: string; modelId: string | null }> {
  const modelCheck = await verifyAvailableModel(transport);
  if (!modelCheck.available || !modelCheck.verifiedModelId) {
    return { ok: false, reason: modelCheck.reason, modelId: null };
  }
  const { apiKey, fetchFn } = resolveCredentials(transport);
  if (!apiKey) return { ok: false, reason: "ANTHROPIC_API_KEY is not configured.", modelId: null };

  const res = await fetchJsonWithTimeout<AnthropicMessagesResponse>(
    fetchFn,
    `${ANTHROPIC_API}/messages`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": ANTHROPIC_VERSION,
      },
      body: JSON.stringify({
        model: modelCheck.verifiedModelId,
        max_tokens: 700,
        temperature: 0,
        system,
        tools: [{ name: toolName, description, input_schema: inputSchema }],
        tool_choice: { type: "tool", name: toolName },
        messages: [{ role: "user", content: userContent }],
      }),
    },
    INFERENCE_TIMEOUT_MS,
    MAX_RETRIES
  );

  if (res.status !== 200 || !res.data || !Array.isArray(res.data.content)) {
    return {
      ok: false,
      modelId: modelCheck.verifiedModelId,
      reason: res.status ? `Anthropic inference returned HTTP ${res.status}.` : "Anthropic inference failed.",
    };
  }

  const block = res.data.content.find(
    (c) => c?.type === "tool_use" && c.name === toolName && c.input && typeof c.input === "object" && !Array.isArray(c.input)
  );
  if (!block?.input) {
    return { ok: false, modelId: modelCheck.verifiedModelId, reason: "Malformed or missing structured tool output." };
  }
  return { ok: true, modelId: modelCheck.verifiedModelId, input: block.input as T };
}

const VALID_PRIORITIES = new Set<ObjectiveInterpretation["priority"]>(["balanced", "deadline", "lowest_cost", "lowest_risk"]);
const VALID_CHALLENGER_CATS = new Set<ChallengerFinding["category"]>([
  "assumption_unsupported",
  "cost_underestimated",
  "prerequisite_missing",
  "settlement_optimistic",
  "deadline_infeasible",
  "duplicate_capital",
  "evidence_invalid",
  "correlated_risk",
  "alternative_proposed",
]);
const VALID_SEVERITIES = new Set<ChallengerFinding["severity"]>(["info", "warning", "blocking"]);

/** Uses LLM only for NL ambiguity/priority extraction; deterministic bounds remain authoritative. */
export async function interpretObjectiveWithLlm(
  objective: ObjectiveRecord,
  policy: FinancialPolicyRecord,
  transport?: LlmTransport
): Promise<{
  usedLlm: boolean;
  modelId: string | null;
  priority: ObjectiveInterpretation["priority"];
  ambiguities: string[];
  summary: string | null;
  fallbackReason: string | null;
}> {
  const lower = `${objective.name} ${objective.description}`.toLowerCase();
  const detPriority: ObjectiveInterpretation["priority"] =
    /urgent|asap|deadline|fast|before/.test(lower)
      ? "deadline"
      : /cheap|low.?cost|min.?fee|fee/.test(lower)
        ? "lowest_cost"
        : /safe|low.?risk|conservative/.test(lower)
          ? "lowest_risk"
          : "balanced";

  const out = await invokeStructuredTool<{
    priority?: unknown;
    ambiguities?: unknown;
    summary?: unknown;
  }>(
    "interpret_treasury_objective",
    "Classify treasury priority, list ambiguities in objective text, and summarize intent without inventing balances, fees, probabilities or execution instructions.",
    {
      type: "object",
      additionalProperties: false,
      required: ["priority", "ambiguities", "summary"],
      properties: {
        priority: { type: "string", enum: ["balanced", "deadline", "lowest_cost", "lowest_risk"] },
        ambiguities: { type: "array", maxItems: 6, items: { type: "string", maxLength: 180 } },
        summary: { type: "string", maxLength: 240 },
      },
    },
    "You interpret treasury objectives for AXIOM. Never invent balances, fees, probabilities, or tx hashes. Never propose signing or key access.",
    JSON.stringify({
      name: objective.name,
      description: objective.description.slice(0, 400),
      network: objective.network,
      assetId: objective.assetId,
      targetBalanceBaseUnits: objective.targetAmount,
      deadline: objective.deadline,
      policyRequireApproval: policy.requireHumanApproval,
      allowedNetworks: policy.allowedNetworks,
    }),
    transport
  );

  if (!out.ok) {
    return {
      usedLlm: false,
      modelId: out.modelId,
      priority: detPriority,
      ambiguities: [],
      summary: null,
      fallbackReason: out.reason,
    };
  }

  const p = out.input.priority;
  const ambs = out.input.ambiguities;
  const sum = out.input.summary;
  if (
    typeof p !== "string" ||
    !VALID_PRIORITIES.has(p as ObjectiveInterpretation["priority"]) ||
    !Array.isArray(ambs) ||
    !ambs.every((a) => typeof a === "string") ||
    typeof sum !== "string" ||
    sum.trim().length === 0
  ) {
    return {
      usedLlm: false,
      modelId: out.modelId,
      priority: detPriority,
      ambiguities: [],
      summary: null,
      fallbackReason: "Rejected malformed LLM objective interpretation.",
    };
  }

  return {
    usedLlm: true,
    modelId: out.modelId,
    priority: p as ObjectiveInterpretation["priority"],
    ambiguities: ambs.map((s) => s.trim()).filter(Boolean).slice(0, 6),
    summary: sum.trim().slice(0, 240),
    fallbackReason: null,
  };
}

/** Uses verified LLM to raise structured adversarial critiques without touching authoritative math or execution. */
export async function challengeStrategyWithLlm(
  summaryPayload: Record<string, unknown>,
  targetStrategyId: string,
  transport?: LlmTransport
): Promise<{
  usedLlm: boolean;
  modelId: string | null;
  findings: ChallengerFinding[];
  fallbackReason: string | null;
}> {
  const out = await invokeStructuredTool<{
    findings?: unknown;
  }>(
    "adversarial_strategy_critique",
    "Challenge assumptions, underestimated risks, dependencies, or missing prerequisites of the proposed treasury strategy.",
    {
      type: "object",
      additionalProperties: false,
      required: ["findings"],
      properties: {
        findings: {
          type: "array",
          maxItems: 5,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["category", "severity", "description"],
            properties: {
              category: { type: "string", enum: [...VALID_CHALLENGER_CATS] },
              severity: { type: "string", enum: [...VALID_SEVERITIES] },
              description: { type: "string", maxLength: 220 },
            },
          },
        },
      },
    },
    "You are AXIOM's adversarial challenger. Try to disprove weak assumptions in the proposed strategy without inventing numeric claims or suggesting unsafe bypasses.",
    JSON.stringify(summaryPayload),
    transport
  );

  if (!out.ok) {
    return { usedLlm: false, modelId: out.modelId, findings: [], fallbackReason: out.reason };
  }
  const rawList = out.input.findings;
  if (!Array.isArray(rawList)) {
    return { usedLlm: false, modelId: out.modelId, findings: [], fallbackReason: "Rejected malformed LLM critique list." };
  }

  const findings: ChallengerFinding[] = [];
  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i] as Record<string, unknown> | null;
    if (
      !item ||
      typeof item.category !== "string" ||
      !VALID_CHALLENGER_CATS.has(item.category as ChallengerFinding["category"]) ||
      typeof item.severity !== "string" ||
      !VALID_SEVERITIES.has(item.severity as ChallengerFinding["severity"]) ||
      typeof item.description !== "string" ||
      !item.description.trim()
    ) {
      return { usedLlm: false, modelId: out.modelId, findings: [], fallbackReason: "Rejected invalid LLM challenger item." };
    }
    findings.push({
      findingId: `llm_${targetStrategyId}_${i + 1}`,
      targetStrategyId,
      category: item.category as ChallengerFinding["category"],
      severity: item.severity as ChallengerFinding["severity"],
      description: item.description.trim().slice(0, 220),
      source: "llm_challenger",
      evidenceRef: null,
    });
  }

  return { usedLlm: true, modelId: out.modelId, findings, fallbackReason: null };
}
