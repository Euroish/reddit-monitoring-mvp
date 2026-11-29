import { lookup, Resolver } from "node:dns/promises";
import type { Pool } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import { httpsUrl, isPublicIp, read as ssrfRead } from "../../connectors/web/http";
import {
  decryptCredentialSecret,
  deriveCredentialKey,
  encryptCredentialSecret,
  maskSecret,
} from "../../shared/credentials-crypto";
import { fail } from "../../shared/errors";
import { transaction } from "../../storage/db";
import { getUserEmailsByIds, writeAuditLog } from "../access/index";

export type AiCredentialProviderName = "artificial_analysis" | "ai_llm" | "openrouter" | "report_llm";
export type ReportLlmPreset = "deepseek" | "openai" | "openrouter" | "custom";

const AI_CREDENTIAL_PROVIDERS: readonly AiCredentialProviderName[] = [
  "artificial_analysis",
  "ai_llm",
  "openrouter",
  "report_llm",
];

const REPORT_LLM_PRESETS = new Set<ReportLlmPreset>(["deepseek", "openai", "openrouter", "custom"]);

export interface AiCredentialConfig {
  apiUrl?: string;
  model?: string;
  preset?: ReportLlmPreset;
  enabled?: boolean;
  publicRedistribution?: boolean;
}

export interface AiCredentialStatus {
  provider: AiCredentialProviderName;
  configured: boolean;
  source: "database" | "env" | "disabled" | "none";
  enabled: boolean;
  hasStoredKey?: boolean;
  envConfigured?: boolean;
  envConfig?: {
    apiUrl?: string;
    model?: string;
    keyHint?: string;
  };
  keyHint: string;
  config: AiCredentialConfig;
  revision: number;
  updatedByEmail: string | null;
  updatedAt: string | null;
}

interface StoredAiCredential {
  apiKey?: string;
  keyHint: string;
  config: AiCredentialConfig;
  revision: number;
  updatedBy: string | null;
  updatedAt: string;
}

function validateApiKeyFormat(raw: string): string {
  const token = raw.trim();
  if (token.length < 8 || token.length > 512 || /[\u0000-\u0020\u007f]/.test(token)) {
    fail(422, "API key must be 8-512 non-whitespace characters");
  }
  return token;
}

function normalizeEndpointUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  const parsed = httpsUrl(trimmed);
  if (!parsed) fail(422, "LLM endpoint URL must use HTTPS with a public hostname");
  return parsed.href.replace(/\/+$/, "");
}

function inferReportLlmPreset(apiUrl?: string): ReportLlmPreset {
  const lower = (apiUrl ?? "").toLowerCase();
  if (lower.includes("api.deepseek.com")) return "deepseek";
  if (lower.includes("api.openai.com")) return "openai";
  if (lower.includes("openrouter.ai")) return "openrouter";
  return "custom";
}

function readCompleteReportEnv(env: NodeJS.ProcessEnv): { apiKey?: string; config: AiCredentialConfig } {
  const primaryUrl = env.REPORT_LLM_BASE_URL?.trim().replace(/\/+$/, "") || "";
  const primaryKey = env.REPORT_LLM_API_KEY?.trim() || "";
  const primaryModel = env.REPORT_LLM_MODEL?.trim() || "deepseek-flash";
  if (primaryUrl || primaryKey) {
    if (!primaryUrl || !primaryKey) return { config: {} };
    return {
      apiKey: primaryKey,
      config: {
        apiUrl: primaryUrl,
        model: primaryModel,
        preset: inferReportLlmPreset(primaryUrl),
        enabled: true,
      },
    };
  }
  const legacyUrl = env.AI_LLM_API_URL?.trim().replace(/\/+$/, "") || "";
  const legacyKey = env.AI_LLM_API_KEY?.trim() || "";
  const legacyModel = env.AI_LLM_MODEL?.trim() || "deepseek-flash";
  if (legacyUrl && legacyKey) {
    return {
      apiKey: legacyKey,
      config: {
        apiUrl: legacyUrl,
        model: legacyModel,
        preset: inferReportLlmPreset(legacyUrl),
        enabled: true,
      },
    };
  }
  return { config: {} };
}

async function assertPublicHostname(url: URL): Promise<void> {
  const resolver = new Resolver();
  let addresses = (await Promise.allSettled([
    resolver.resolve4(url.hostname),
    resolver.resolve6(url.hostname),
  ])).flatMap((result) => (result.status === "fulfilled" ? result.value : []));
  if (!addresses.length) {
    try {
      const looked = await lookup(url.hostname, { all: true });
      addresses = looked.map((item) => item.address);
    } catch {
      addresses = [];
    }
  }
  if (!addresses.length) fail(502, "Unable to resolve LLM endpoint hostname");
  if (!addresses.every(isPublicIp)) {
    fail(422, "LLM endpoint resolves to a non-public or restricted IP address");
  }
}

function buildChatCompletionsUrl(baseUrl: string): string {
  const clean = baseUrl.replace(/\/+$/, "");
  if (/\/chat\/completions$/i.test(clean)) return clean;
  if (/\/v1$/i.test(clean)) return `${clean}/chat/completions`;
  return `${clean}/chat/completions`;
}

function parseJsonObjectLoose(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  const candidates = [trimmed];
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1];
  if (fenced) candidates.push(fenced.trim());
  const first = trimmed.indexOf("{");
  const last = trimmed.lastIndexOf("}");
  if (first >= 0 && last > first) candidates.push(trimmed.slice(first, last + 1));
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

function sanitizeConfig(
  provider: AiCredentialProviderName,
  raw?: AiCredentialConfig,
): AiCredentialConfig {
  if (!raw) return {};
  if (provider === "artificial_analysis") {
    return typeof raw.publicRedistribution === "boolean"
      ? { publicRedistribution: raw.publicRedistribution }
      : {};
  }
  if (provider === "ai_llm") {
    const out: AiCredentialConfig = {};
    if (raw.apiUrl !== undefined) {
      const trimmed = raw.apiUrl.trim();
      if (trimmed) out.apiUrl = normalizeEndpointUrl(trimmed);
    }
    if (raw.model !== undefined) {
      const model = raw.model.trim();
      if (model.length > 120) fail(422, "Model name exceeds 120 characters");
      if (model) out.model = model;
    }
    return out;
  }
  if (provider === "report_llm") {
    const out: AiCredentialConfig = {};
    if (raw.apiUrl !== undefined) {
      const trimmed = raw.apiUrl.trim();
      if (trimmed) out.apiUrl = normalizeEndpointUrl(trimmed);
    }
    if (raw.model !== undefined) {
      const model = raw.model.trim();
      if (model.length > 120) fail(422, "Model name exceeds 120 characters");
      if (model) out.model = model;
    }
    if (raw.preset !== undefined) {
      if (!REPORT_LLM_PRESETS.has(raw.preset)) fail(422, "Unsupported LLM provider preset");
      out.preset = raw.preset;
    }
    if (typeof raw.enabled === "boolean") {
      out.enabled = raw.enabled;
    }
    return out;
  }
  return {};
}

export function createAiCredentialVault(pool: Pool, sessionSecret: string, env = process.env) {
  const encryptionKey = deriveCredentialKey(sessionSecret, env);
  const dbRows = new Map<AiCredentialProviderName, StoredAiCredential>();
  let loaded = false;

  const readEnv = (provider: AiCredentialProviderName): { apiKey?: string; config: AiCredentialConfig } => {
    if (provider === "artificial_analysis") {
      return {
        apiKey: env.ARTIFICIAL_ANALYSIS_API_KEY?.trim() || undefined,
        config: { publicRedistribution: env.ARTIFICIAL_ANALYSIS_PUBLIC_REDISTRIBUTION === "true" },
      };
    }
    if (provider === "ai_llm") {
      return {
        apiKey: env.AI_LLM_API_KEY?.trim() || undefined,
        config: {
          apiUrl: env.AI_LLM_API_URL?.trim() || undefined,
          model: env.AI_LLM_MODEL?.trim() || undefined,
        },
      };
    }
    if (provider === "report_llm") {
      return readCompleteReportEnv(env);
    }
    return {
      apiKey: env.OPENROUTER_API_KEY?.trim() || undefined,
      config: {},
    };
  };

  async function reload() {
    const res = await pool.query<{
      provider: AiCredentialProviderName;
      encrypted_secret: string;
      key_hint: string;
      config_json: AiCredentialConfig | null;
      revision: number;
      updated_by: string | null;
      updated_at: Date;
    }>(
      "SELECT provider, encrypted_secret, key_hint, config_json, revision, updated_by, updated_at FROM ai_provider_credential",
    );
    dbRows.clear();
    for (const row of res.rows) {
      dbRows.set(row.provider, {
        apiKey: row.encrypted_secret ? decryptCredentialSecret(row.encrypted_secret, encryptionKey) : undefined,
        keyHint: row.key_hint || "",
        config: row.config_json ?? {},
        revision: Number(row.revision ?? 1),
        updatedBy: row.updated_by,
        updatedAt: row.updated_at.toISOString(),
      });
    }
    loaded = true;
  }

  async function ensureLoaded() {
    if (!loaded) await reload().catch(() => {});
  }

  function resolve(provider: AiCredentialProviderName) {
    const fromEnv = readEnv(provider);
    const stored = dbRows.get(provider);

    if (provider === "report_llm") {
      if (stored) {
        if (stored.config.enabled === false) {
          return {
            apiKey: undefined,
            config: {
              ...stored.config,
              preset: stored.config.preset ?? inferReportLlmPreset(stored.config.apiUrl),
              enabled: false,
            },
            source: "disabled" as const,
            configured: false,
            enabled: false,
          };
        }
        const completeDb = Boolean(stored.apiKey && stored.config.apiUrl && stored.config.model);
        return {
          apiKey: completeDb ? stored.apiKey : undefined,
          config: {
            ...stored.config,
            preset: stored.config.preset ?? inferReportLlmPreset(stored.config.apiUrl),
            enabled: completeDb,
          },
          source: completeDb ? ("database" as const) : ("none" as const),
          configured: completeDb,
          enabled: completeDb,
        };
      }
      const completeEnv = Boolean(fromEnv.apiKey && fromEnv.config.apiUrl && fromEnv.config.model);
      return {
        apiKey: completeEnv ? fromEnv.apiKey : undefined,
        config: completeEnv ? fromEnv.config : {},
        source: completeEnv ? ("env" as const) : ("none" as const),
        configured: completeEnv,
        enabled: completeEnv,
      };
    }

    const apiKey = stored?.apiKey ?? fromEnv.apiKey;
    const source: "database" | "env" | "none" = stored?.apiKey
      ? "database"
      : fromEnv.apiKey
        ? "env"
        : "none";
    const config: AiCredentialConfig = {
      ...fromEnv.config,
      ...(stored?.config ?? {}),
    };
    const configured = provider === "ai_llm"
      ? Boolean(apiKey && config.apiUrl)
      : Boolean(apiKey);
    return { apiKey, config, source, configured, enabled: configured };
  }

  async function listStatuses(): Promise<AiCredentialStatus[]> {
    await ensureLoaded();
    const userIds = [...dbRows.values()].map((r) => r.updatedBy).filter(Boolean) as string[];
    const emailMap = await getUserEmailsByIds(pool, userIds);
    return AI_CREDENTIAL_PROVIDERS.map((provider) => {
      const stored = dbRows.get(provider);
      const fromEnv = readEnv(provider);
      const effective = resolve(provider);
      const envConfigured = provider === "report_llm"
        ? Boolean(fromEnv.apiKey && fromEnv.config.apiUrl && fromEnv.config.model)
        : provider === "ai_llm"
          ? Boolean(fromEnv.apiKey && fromEnv.config.apiUrl)
          : Boolean(fromEnv.apiKey);
      return {
        provider,
        configured: effective.configured,
        source: effective.source,
        enabled: effective.enabled,
        hasStoredKey: Boolean(stored?.apiKey),
        envConfigured,
        ...(provider === "report_llm" && envConfigured
          ? {
              envConfig: {
                apiUrl: fromEnv.config.apiUrl,
                model: fromEnv.config.model,
                keyHint: fromEnv.apiKey ? maskSecret(fromEnv.apiKey) : "",
              },
            }
          : {}),
        keyHint: stored?.keyHint || (effective.source === "env" && effective.apiKey ? maskSecret(effective.apiKey) : ""),
        config: effective.config,
        revision: stored?.revision ?? 0,
        updatedByEmail: stored?.updatedBy ? emailMap.get(stored.updatedBy) ?? null : null,
        updatedAt: stored?.updatedAt ?? null,
      };
    });
  }

  async function save(
    provider: AiCredentialProviderName,
    actor: Actor,
    input: { apiKey?: string; config?: AiCredentialConfig },
  ): Promise<AiCredentialStatus> {
    await ensureLoaded();
    const cleanConfig = sanitizeConfig(provider, input.config);
    const existing = dbRows.get(provider);
    const cleanKey = input.apiKey?.trim() ? validateApiKeyFormat(input.apiKey) : undefined;
    const encryptedSecret = cleanKey ? encryptCredentialSecret(cleanKey, encryptionKey) : undefined;
    const keyHint = cleanKey ? maskSecret(cleanKey) : undefined;

    let nextConfig: AiCredentialConfig;
    let auditAction = "ai.credential.save";

    if (provider === "report_llm") {
      const disabling = cleanConfig.enabled === false;
      nextConfig = {
        ...(existing?.config ?? {}),
        ...cleanConfig,
        enabled: disabling ? false : true,
      };
      if (nextConfig.apiUrl && !nextConfig.preset) {
        nextConfig.preset = inferReportLlmPreset(nextConfig.apiUrl);
      }
      if (disabling) {
        auditAction = "ai.credential.disable";
      } else {
        if (!nextConfig.apiUrl) {
          fail(422, "Report LLM requires a valid HTTPS API endpoint URL");
        }
        if (!nextConfig.model) {
          fail(422, "Report LLM requires a model name (Model ID)");
        }
        if (!encryptedSecret && !existing?.apiKey) {
          fail(422, "An API key is required when saving database report LLM settings");
        }
        if (!encryptedSecret && existing?.config.apiUrl && nextConfig.apiUrl) {
          try {
            const oldOrigin = new URL(existing.config.apiUrl).origin;
            const newOrigin = new URL(nextConfig.apiUrl).origin;
            if (oldOrigin !== newOrigin) {
              fail(422, "Changing the API endpoint host requires providing a matching API key");
            }
          } catch {
            // URL already validated above
          }
        }
      }
    } else {
      nextConfig = { ...(existing?.config ?? {}), ...cleanConfig };
      if (!existing && !encryptedSecret && !readEnv(provider).apiKey) {
        fail(422, "An API key is required when configuring this AI credential for the first time");
      }
      if (provider === "ai_llm" && !nextConfig.apiUrl && !readEnv(provider).config.apiUrl) {
        fail(422, "ai_llm requires a valid HTTPS API endpoint URL");
      }
    }

    await transaction(pool, async (client) => {
      await client.query(
        `INSERT INTO ai_provider_credential (provider, encrypted_secret, key_hint, config_json, updated_by, updated_at, revision)
         VALUES ($1, COALESCE($2, ''), COALESCE($3, ''), $4::jsonb, $5, NOW(), 1)
         ON CONFLICT (provider) DO UPDATE SET
           encrypted_secret = CASE WHEN $2::text IS NOT NULL THEN $2 ELSE ai_provider_credential.encrypted_secret END,
           key_hint = CASE WHEN $3::text IS NOT NULL THEN $3 ELSE ai_provider_credential.key_hint END,
           config_json = $4::jsonb,
           updated_by = $5,
           updated_at = NOW(),
           revision = ai_provider_credential.revision + 1`,
        [provider, encryptedSecret ?? null, keyHint ?? null, JSON.stringify(nextConfig), actor.userId],
      );
      await writeAuditLog(client, {
        actorUserId: actor.userId,
        actorType: "session",
        action: auditAction,
        resourceId: provider,
      });
    });
    await reload();
    const list = await listStatuses();
    return list.find((item) => item.provider === provider)!;
  }

  async function remove(provider: AiCredentialProviderName, actor: Actor): Promise<{ deleted: boolean }> {
    const deleted = await transaction(pool, async (client) => {
      const res = await client.query("DELETE FROM ai_provider_credential WHERE provider = $1", [provider]);
      if (res.rowCount) {
        await writeAuditLog(client, {
          actorUserId: actor.userId,
          actorType: "session",
          action: "ai.credential.delete",
          resourceId: provider,
        });
      }
      return Boolean(res.rowCount);
    });
    await reload();
    return { deleted };
  }

  async function testConnection(
    provider: AiCredentialProviderName,
    input: { apiKey?: string; apiUrl?: string; model?: string } = {},
  ): Promise<{ ok: boolean; status: number; message: string; latencyMs?: number; model?: string; jsonVerified?: boolean }> {
    await ensureLoaded();
    const resolved = resolve(provider);
    const stored = dbRows.get(provider);

    if (provider === "report_llm") {
      const rawUrl = (input.apiUrl ?? resolved.config.apiUrl ?? stored?.config.apiUrl ?? "").trim();
      const target = httpsUrl(rawUrl);
      if (!target) {
        return { ok: false, status: 422, message: "LLM endpoint URL must use HTTPS with a public hostname" };
      }
      const model = (input.model ?? resolved.config.model ?? stored?.config.model ?? "").trim();
      if (!model) {
        return { ok: false, status: 422, message: "Model name is required for connection test" };
      }
      let key = input.apiKey?.trim() ? validateApiKeyFormat(input.apiKey) : undefined;
      if (!key) {
        const candidateUrl = resolved.apiKey ? resolved.config.apiUrl : stored?.config.apiUrl;
        const candidateKey = resolved.apiKey ?? stored?.apiKey;
        if (candidateKey && candidateUrl) {
          try {
            if (new URL(candidateUrl).origin === target.origin) {
              key = candidateKey;
            }
          } catch {
            // ignore
          }
        }
      }
      if (!key) {
        return { ok: false, status: 422, message: "Please enter a matching API key for this endpoint before testing" };
      }
      try {
        await assertPublicHostname(target);
      } catch (err) {
        return { ok: false, status: 422, message: err instanceof Error ? err.message : String(err) };
      }
      const chatUrl = buildChatCompletionsUrl(target.href);
      const t0 = Date.now();
      try {
        const res = await fetch(chatUrl, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(15_000),
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${key}`,
          },
          body: JSON.stringify({
            model,
            temperature: 0,
            max_tokens: 128,
            response_format: { type: "json_object" },
            messages: [
              { role: "system", content: 'Return a minimal JSON object: {"ok":true}' },
              { role: "user", content: "ping" },
            ],
          }),
        });
        const latencyMs = Date.now() - t0;
        if (!res.ok) {
          await res.body?.cancel();
          return {
            ok: false,
            status: res.status,
            latencyMs,
            model,
            jsonVerified: false,
            message: res.status === 401 || res.status === 403
              ? `Authentication failed (HTTP ${res.status})`
              : res.status === 404
                ? `Endpoint or model not found (HTTP 404)`
                : `Upstream returned HTTP ${res.status}`,
          };
        }
        const payload = (await res.json()) as {
          model?: string;
          choices?: Array<{ message?: { content?: string } }>;
        };
        const content = payload.choices?.[0]?.message?.content ?? "";
        const parsedJson = parseJsonObjectLoose(content);
        if (!parsedJson) {
          return {
            ok: false,
            status: 502,
            latencyMs,
            model: payload.model ?? model,
            jsonVerified: false,
            message: "Model responded but did not return a valid JSON object required by report generation",
          };
        }
        return {
          ok: true,
          status: res.status,
          latencyMs,
          model: payload.model ?? model,
          jsonVerified: true,
          message: `JSON output verified (${latencyMs} ms)`,
        };
      } catch (err) {
        return {
          ok: false,
          status: 502,
          latencyMs: Date.now() - t0,
          model,
          jsonVerified: false,
          message: err instanceof Error ? err.message : String(err),
        };
      }
    }

    const key = input.apiKey?.trim() ? validateApiKeyFormat(input.apiKey) : resolved.apiKey;
    if (!key && provider !== "openrouter") {
      return { ok: false, status: 422, message: "Credential API key is not configured" };
    }
    if (provider === "artificial_analysis") {
      const url = httpsUrl("https://artificialanalysis.ai/api/v2/data/llms/models")!;
      try {
        const res = await ssrfRead(url, undefined, { "x-api-key": key! }, 6000);
        return { ok: res.status >= 200 && res.status < 300, status: res.status, message: `HTTP ${res.status}` };
      } catch (err) {
        return { ok: false, status: 502, message: err instanceof Error ? err.message : String(err) };
      }
    }
    if (provider === "openrouter") {
      const url = httpsUrl("https://openrouter.ai/api/v1/models")!;
      const headers: Record<string, string> = key ? { Authorization: `Bearer ${key}` } : {};
      try {
        const res = await ssrfRead(url, undefined, headers, 6000);
        return { ok: res.status >= 200 && res.status < 300, status: res.status, message: `HTTP ${res.status}` };
      } catch (err) {
        return { ok: false, status: 502, message: err instanceof Error ? err.message : String(err) };
      }
    }
    const rawUrl = (input.apiUrl ?? resolved.config.apiUrl ?? "").trim();
    const target = httpsUrl(rawUrl);
    if (!target) return { ok: false, status: 422, message: "LLM endpoint URL must be valid HTTPS" };
    const modelsUrl = target.pathname.endsWith("/chat/completions")
      ? new URL(target.href.replace(/\/chat\/completions$/, "/models"))
      : new URL("/v1/models", target.origin);
    try {
      const res = await ssrfRead(modelsUrl, undefined, { Authorization: `Bearer ${key!}` }, 6000);
      return { ok: res.status >= 200 && res.status < 400, status: res.status, message: `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, status: 502, message: err instanceof Error ? err.message : String(err) };
    }
  }

  return { reload, ensureLoaded, resolve, listStatuses, save, remove, testConnection };
}

export type AiCredentialVault = ReturnType<typeof createAiCredentialVault>;
