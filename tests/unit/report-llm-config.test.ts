import assert from "node:assert/strict";
import test from "node:test";
import { probeReportLlm, readReportLlmConfig } from "../../src/modules/reports/llm";

test("readReportLlmConfig enforces priority: enabled DB > disabled DB > complete env > pure data", () => {
  const env = {
    REPORT_LLM_BASE_URL: "https://api.deepseek.com/v1",
    REPORT_LLM_API_KEY: "sk-env-1234567890",
    REPORT_LLM_MODEL: "deepseek-flash",
  } as NodeJS.ProcessEnv;

  // 1. Enabled DB overrides env completely (no cross-provider mixing)
  const dbCfg = readReportLlmConfig(
    {
      source: "database",
      enabled: true,
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-db-abcdefghij",
      model: "gpt-4o-mini",
    },
    env,
  );
  assert.equal(dbCfg.enabled, true);
  assert.equal(dbCfg.source, "database");
  assert.equal(dbCfg.baseUrl, "https://api.openai.com/v1");
  assert.equal(dbCfg.apiKey, "sk-db-abcdefghij");
  assert.equal(dbCfg.model, "gpt-4o-mini");

  // 2. Explicitly disabled DB blocks env fallback -> pure data mode
  const disabledCfg = readReportLlmConfig(
    {
      source: "disabled",
      enabled: false,
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
    },
    env,
  );
  assert.equal(disabledCfg.enabled, false);
  assert.equal(disabledCfg.source, "disabled");
  assert.equal(disabledCfg.apiKey, "");

  // 3. No DB override -> falls back to complete env
  const envCfg = readReportLlmConfig(null, env);
  assert.equal(envCfg.enabled, true);
  assert.equal(envCfg.source, "env");
  assert.equal(envCfg.baseUrl, "https://api.deepseek.com/v1");
  assert.equal(envCfg.model, "deepseek-flash");

  // 4. Empty REPORT_LLM_* env strings do not block legacy complete AI_LLM_* fallback
  const legacyCfg = readReportLlmConfig(null, {
    REPORT_LLM_BASE_URL: "",
    REPORT_LLM_API_KEY: "",
    REPORT_LLM_MODEL: "",
    AI_LLM_API_URL: "https://openrouter.ai/api/v1",
    AI_LLM_API_KEY: "sk-or-1234567890",
    AI_LLM_MODEL: "openai/gpt-4o-mini",
  } as NodeJS.ProcessEnv);
  assert.equal(legacyCfg.enabled, true);
  assert.equal(legacyCfg.source, "env");
  assert.equal(legacyCfg.baseUrl, "https://openrouter.ai/api/v1");
  assert.equal(legacyCfg.model, "openai/gpt-4o-mini");

  // 5. Partial REPORT_LLM_* never mixes with AI_LLM_* (prevents cross-provider credential leak)
  const partialCfg = readReportLlmConfig(null, {
    REPORT_LLM_BASE_URL: "https://api.deepseek.com/v1",
    REPORT_LLM_API_KEY: "",
    AI_LLM_API_URL: "https://api.openai.com/v1",
    AI_LLM_API_KEY: "sk-openai-1234567890",
  } as NodeJS.ProcessEnv);
  assert.equal(partialCfg.enabled, false);
  assert.equal(partialCfg.source, "none");
});

test("readReportLlmConfig rejects non-HTTPS or private IP literals for DB overrides", () => {
  for (const unsafeUrl of [
    "http://127.0.0.1:8080/v1",
    "https://127.0.0.1/v1",
    "https://169.254.169.254/latest/meta-data",
    "http://api.deepseek.com/v1",
    "https://user:pass@api.deepseek.com/v1",
  ]) {
    const cfg = readReportLlmConfig({
      source: "database",
      enabled: true,
      baseUrl: unsafeUrl,
      apiKey: "sk-test-1234567890",
      model: "deepseek-flash",
    }, {} as NodeJS.ProcessEnv);
    assert.equal(cfg.enabled, false, `Expected ${unsafeUrl} to be rejected`);
  }
});

test("probeReportLlm verifies JSON object output and reports disabled/non-JSON cleanly", async () => {
  const disabled = await probeReportLlm({
    override: { source: "disabled", enabled: false, baseUrl: "https://api.deepseek.com/v1", model: "deepseek-flash" },
  });
  assert.equal(disabled.configured, false);
  assert.equal(disabled.reachable, false);
  assert.equal(disabled.source, "disabled");

  const ok = await probeReportLlm({
    override: {
      source: "database",
      enabled: true,
      baseUrl: "https://api.deepseek.com/v1",
      apiKey: "sk-test-1234567890",
      model: "deepseek-flash",
    },
    fetcher: (async () =>
      new Response(
        JSON.stringify({
          id: "req-1",
          model: "deepseek-flash",
          choices: [{ message: { content: '{"ok":true}' } }],
          usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as typeof fetch,
  });
  assert.equal(ok.configured, true);
  assert.equal(ok.reachable, true);
  assert.equal(ok.jsonVerified, true);
  assert.equal(ok.source, "database");
  assert.equal(ok.baseUrlHost, "api.deepseek.com");

  const badJson = await probeReportLlm({
    override: {
      source: "database",
      enabled: true,
      baseUrl: "https://api.deepseek.com/v1",
      apiKey: "sk-test-1234567890",
      model: "deepseek-flash",
    },
    fetcher: (async () =>
      new Response(
        JSON.stringify({
          id: "req-2",
          model: "deepseek-flash",
          choices: [{ message: { content: "plain text not json" } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as typeof fetch,
  });
  assert.equal(badJson.reachable, false);
  assert.equal(badJson.jsonVerified, false);
});
